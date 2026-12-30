// SPDX-License-Identifier: GPL-3.0-or-later

package nodeconfig

import (
	"context"
	"errors"
	"path/filepath"
	"strings"
	"sync"
	"testing"

	"github.com/rehuony/sing-box-panel/internal/sing-box-panel/store"
	"github.com/rehuony/sing-box-panel/internal/sing-box-panel/testutil"
)

func TestConfigurationFilePreservesInvalidTextAndRuntimeSnapshots(t *testing.T) {
	ctx := context.Background()
	path := filepath.Join(t.TempDir(), "panel.db")
	db, err := store.Open(ctx, path)
	if err != nil {
		t.Fatal(err)
	}
	nodeID := testutil.CreateNode(t, db, "edge")
	defer db.Close()
	app := New(db, nil, nil)
	initial, err := app.SaveConfigurationFile(ctx, nodeID, ConfigurationFileWrite{Content: `{"x":9007199254740993}`})
	if err != nil {
		t.Fatal(err)
	}
	file, err := app.ConfigurationFile(ctx, nodeID)
	if err != nil || file.CanonicalRevisionID != initial.CanonicalRevisionID || file.Revision != 1 {
		t.Fatalf("initial: %+v %v", file, err)
	}
	raw := "{\n  \"x\": 9007199254740993,\n"
	saved, err := app.SaveConfigurationFile(ctx, nodeID, ConfigurationFileWrite{Revision: file.Revision, Content: raw})
	if err != nil || saved.Content != raw || saved.SyntaxValid || saved.CanonicalRevisionID != "" {
		t.Fatalf("invalid save: %+v %v", saved, err)
	}
	head, err := db.Head(ctx, nodeID)
	if err != nil || head.ID != initial.CanonicalRevisionID {
		t.Fatalf("immutable history changed: %+v %v", head, err)
	}
	if _, err := app.SaveConfigurationFile(ctx, nodeID, ConfigurationFileWrite{Revision: file.Revision, Content: "{}"}); !errors.Is(err, store.ErrConfigurationFileConflict) {
		t.Fatalf("CAS: %v", err)
	}
	db2, err := store.Open(ctx, path)
	if err != nil {
		t.Fatal(err)
	}
	defer db2.Close()
	reloaded, err := New(db2, nil, nil).ConfigurationFile(ctx, nodeID)
	if err != nil || reloaded.Content != raw || reloaded.Revision != saved.Revision {
		t.Fatalf("reload: %+v %v", reloaded, err)
	}
	corrected := "{\n  \"x\": 9007199254740993\n}\n"
	fixed, err := app.SaveConfigurationFile(ctx, nodeID, ConfigurationFileWrite{Revision: saved.Revision, Content: corrected})
	if err != nil || !fixed.SyntaxValid || fixed.Content != corrected || fixed.CanonicalRevisionID != initial.CanonicalRevisionID {
		t.Fatalf("correction: %+v %v", fixed, err)
	}
	noChange, err := app.SaveConfigurationFile(ctx, nodeID, ConfigurationFileWrite{Revision: fixed.Revision, Content: corrected})
	if err != nil || noChange.Revision != fixed.Revision {
		t.Fatalf("no change: %+v %v", noChange, err)
	}
	replaced, err := app.SaveConfigurationFile(ctx, nodeID, ConfigurationFileWrite{Revision: fixed.Revision, Content: `{"x":9007199254740994}`})
	if err != nil {
		t.Fatal(err)
	}
	file, err = app.ConfigurationFile(ctx, nodeID)
	if err != nil || file.CanonicalRevisionID != replaced.CanonicalRevisionID || file.Revision != fixed.Revision+1 {
		t.Fatalf("saved snapshot: %+v %v", file, err)
	}
}

func TestConfigurationFileConcurrentSavesHaveOneWinner(t *testing.T) {
	ctx := context.Background()
	db, err := store.Open(ctx, filepath.Join(t.TempDir(), "panel.db"))
	if err != nil {
		t.Fatal(err)
	}
	nodeID := testutil.CreateNode(t, db, "edge")
	defer db.Close()
	app := New(db, nil, nil)
	var wg sync.WaitGroup
	errorsByWriter := make([]error, 2)
	for i := range 2 {
		wg.Go(func() {
			_, errorsByWriter[i] = app.SaveConfigurationFile(ctx, nodeID, ConfigurationFileWrite{Content: []string{"{", "["}[i]})
		})
	}
	wg.Wait()
	successes, conflicts := 0, 0
	for _, err := range errorsByWriter {
		if err == nil {
			successes++
		} else if errors.Is(err, store.ErrConfigurationFileConflict) {
			conflicts++
		} else {
			t.Fatal(err)
		}
	}
	if successes != 1 || conflicts != 1 {
		t.Fatalf("successes=%d conflicts=%d", successes, conflicts)
	}
}

func TestSeedConfigurationFileKeepsAFreeReportedRevisionID(t *testing.T) {
	ctx := context.Background()
	db, err := store.Open(ctx, filepath.Join(t.TempDir(), "panel.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	app := New(db, nil, nil)
	used, err := app.SaveConfigurationFile(ctx, testutil.CreateNode(t, db, "other"), ConfigurationFileWrite{Content: `{"log":{}}`})
	if err != nil {
		t.Fatal(err)
	}
	const free = "rev_0123456789abcdef0123456789abcdef"
	for _, test := range []struct {
		node, reported string
		kept           bool
	}{
		{node: "free", reported: free, kept: true},
		{node: "taken", reported: used.CanonicalRevisionID},
		{node: "malformed", reported: "rev_not-a-panel-id"},
	} {
		seeded, err := app.SeedConfigurationFile(ctx, testutil.CreateNode(t, db, test.node), 0, test.reported, `{"inbounds":[]}`)
		if err != nil || (seeded.CanonicalRevisionID == test.reported) != test.kept || seeded.CanonicalRevisionID == "" {
			t.Fatalf("%s: seeded=%+v err=%v", test.node, seeded, err)
		}
	}
}

// testNetwork adds an outbound to every configuration while add holds.
type testNetwork struct{ add bool }

func (network *testNetwork) ComposeNetwork(_ context.Context, _ string, document []byte) ([]byte, error) {
	if !network.add {
		return document, nil
	}
	return []byte(strings.Replace(string(document), `"outbounds":[`, `"outbounds":[{"tag":"sbp:exit","type":"direct"},`, 1)), nil
}

func (*testNetwork) StripNetwork(document []byte) ([]byte, bool, error) {
	stripped := strings.Replace(string(document), `{"tag":"sbp:exit","type":"direct"},`, "", 1)
	return []byte(stripped), stripped != string(document), nil
}

// TestEffectiveRevisionCarriesTheNetwork sends a node its saved revision
// with the network's part under one revision ID, tells which nodes run
// another revision, and seeds a file without the network's part.
func TestEffectiveRevisionCarriesTheNetwork(t *testing.T) {
	ctx := t.Context()
	db, err := store.Open(ctx, filepath.Join(t.TempDir(), "panel.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	document := `{"outbounds":[{"tag":"direct","type":"direct"}]}`
	nodeID := testutil.PublishNode(t, db, "edge", document, "", "203.0.113.1")
	network := &testNetwork{}
	app := New(db, nil, nil)
	app.SetNetwork(network)
	saved, err := app.ConfigurationFile(ctx, nodeID)
	if err != nil || saved.EffectiveRevisionID != saved.CanonicalRevisionID {
		t.Fatalf("without the network: %+v, %v", saved, err)
	}

	network.add = true
	preview, err := app.EffectiveDraft(ctx, nodeID, `{"outbounds": [{"type":"direct","tag":"draft"}]}`)
	if err != nil || string(preview) != `{"outbounds":[{"tag":"sbp:exit","type":"direct"},{"tag":"draft","type":"direct"}]}` {
		t.Fatalf("effective draft = %s, %v", preview, err)
	}
	file, err := app.ConfigurationFile(ctx, nodeID)
	if err != nil || file.EffectiveRevisionID == file.CanonicalRevisionID {
		t.Fatalf("with the network: %+v, %v", file, err)
	}
	effective, _, err := app.EffectiveRevision(ctx, nodeID)
	if err != nil || effective.ID != file.EffectiveRevisionID || effective.ParentID != file.CanonicalRevisionID ||
		!strings.Contains(string(effective.Document), "sbp:exit") {
		t.Fatalf("effective = %+v, %v", effective, err)
	}
	again, _, err := app.EffectiveRevision(ctx, nodeID)
	if err != nil || again.ID != effective.ID || again.Sequence != effective.Sequence {
		t.Fatalf("recorded twice: %+v, %v", again, err)
	}
	if head, err := db.Head(ctx, nodeID); err != nil || head.ID != file.CanonicalRevisionID {
		t.Fatalf("head = %+v, %v", head, err)
	}
	nodes, err := db.NetworkNodes(ctx)
	if err != nil || len(nodes) != 1 {
		t.Fatalf("nodes: %v, %v", nodes, err)
	}
	draft, err := app.SaveConfigurationFile(ctx, nodeID, ConfigurationFileWrite{Revision: saved.Revision, Content: "{}"})
	if err != nil {
		t.Fatal(err)
	}
	compose := func(id string, doc []byte) ([]byte, error) { return network.ComposeNetwork(ctx, id, doc) }
	target, err := app.NetworkRevision(ctx, nodes[0], compose)
	if err != nil || target.ID != effective.ID {
		t.Fatalf("automatic update included draft: %v, %v", target, err)
	}
	nodes[0].AppliedRevisionID = target.ID
	network.add = false
	target, err = app.NetworkRevision(ctx, nodes[0], compose)
	if err != nil || target.ID != saved.CanonicalRevisionID {
		t.Fatalf("removal did not restore the running base: %v, %v", target, err)
	}
	if head, err := db.Head(ctx, nodeID); err != nil || head.ID != draft.CanonicalRevisionID {
		t.Fatalf("automatic update changed head: %v, %v", head, err)
	}

	other := testutil.CreateNode(t, db, "other")
	empty, err := app.ConfigurationFile(ctx, other)
	if err != nil {
		t.Fatal(err)
	}
	seeded, err := app.SeedConfigurationFile(ctx, other, empty.Revision, effective.ID, string(effective.Document))
	if err != nil || strings.Contains(seeded.Content, "sbp:") || seeded.CanonicalRevisionID == effective.ID {
		t.Fatalf("seeded = %+v, %v", seeded, err)
	}
}

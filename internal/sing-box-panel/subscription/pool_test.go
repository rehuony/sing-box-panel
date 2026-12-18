// SPDX-License-Identifier: GPL-3.0-or-later

package subscription

import (
	"context"
	"database/sql"
	"errors"
	"path/filepath"
	"slices"
	"testing"
	"time"

	"github.com/rehuony/sing-box-panel/internal/sing-box-panel/store"
	"github.com/rehuony/sing-box-panel/internal/sing-box-panel/testutil"
)

func newPoolTestApplication(t *testing.T) (*store.Store, *Service) {
	t.Helper()
	db, err := store.Open(t.Context(), filepath.Join(t.TempDir(), "panel.db"))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = db.Close() })
	app := newSubscriptionTestApplication(db)
	clock := time.Date(2026, time.August, 26, 12, 0, 0, 0, time.UTC)
	app.now = func() time.Time { clock = clock.Add(time.Second); return clock }
	return db, app
}

func createFileSource(t *testing.T, app *Service, name, content string) SubscriptionSource {
	t.Helper()
	source, err := app.CreateSubscriptionSource(t.Context(), CreateSubscriptionSourceRequest{
		Name: name, Kind: store.SubscriptionSourceFile, Filter: &SourceFilter{}, Content: &content,
	})
	if err != nil {
		t.Fatal(err)
	}
	return source
}

func replaceContent(t *testing.T, app *Service, sourceID, content string) {
	t.Helper()
	if err := giveContent(t, app, sourceID, content); err != nil {
		t.Fatal(err)
	}
}

// giveContent saves a file source with new content and its settings unchanged.
func giveContent(t *testing.T, app *Service, sourceID, content string) error {
	t.Helper()
	current, err := app.SubscriptionSource(t.Context(), sourceID)
	if err != nil {
		t.Fatal(err)
	}
	_, err = app.UpdateSubscriptionSource(t.Context(), sourceID, UpdateSubscriptionSourceRequest{
		Name: current.Name, Format: current.Format, Filter: &current.Filter, Content: &content,
	}, current.UpdatedAt)
	return err
}

// poolSummary is the pool's display names in order, and each node's ID by
// display name.
func poolSummary(t *testing.T, app *Service) ([]string, map[string]SubscriptionNode) {
	t.Helper()
	list, err := app.SubscriptionNodes(t.Context())
	if err != nil {
		t.Fatal(err)
	}
	names := []string{}
	nodes := map[string]SubscriptionNode{}
	for _, node := range list.Items {
		names = append(names, node.DisplayName)
		nodes[node.DisplayName] = node
	}
	return names, nodes
}

func TestPoolSynchronizationKeepsIdentityAndAppendsNewNodes(t *testing.T) {
	ctx := t.Context()
	db, app := newPoolTestApplication(t)
	testutil.PublishNode(t, db, "tokyo", testutil.InboundDocument, "tokyo.example", "")
	if err := app.SyncPool(ctx); err != nil {
		t.Fatal(err)
	}
	first := createFileSource(t, app, "first", "socks5://hk.example:1080#HK\nsocks5://jp.example:1080#JP\n")
	createFileSource(t, app, "second", "socks5://other-hk.example:1080#hk\nsocks5://sg.example:1080#TOKYO · VLESS-IN\n")
	names, nodes := poolSummary(t, app)
	// Display names stay unique ignoring case.
	if want := []string{"tokyo · vless-in", "HK", "JP", "hk 2", "TOKYO · VLESS-IN 2"}; !slices.Equal(names, want) {
		t.Fatalf("pool = %v, want %v", names, want)
	}
	hk, jp := nodes["HK"], nodes["JP"]
	if hk.ID != poolNodeID(originSource, first.ID, "HK") || len(hk.ID) != 3+poolNodeIDLength || hk.Server != "hk.example" {
		t.Fatalf("source node = %+v", hk)
	}

	// The same content, reordered, keeps every node's ID, name and position;
	// a new node joins the end of the order and new content replaces old.
	renamed, err := app.UpdateSubscriptionNode(ctx, jp.ID, "Japan", jp.UpdatedAt)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := app.UpdateSubscriptionNode(ctx, jp.ID, "Japan 2", jp.UpdatedAt); !errors.Is(err, store.ErrSubscriptionConflict) {
		t.Fatalf("stale rename error = %v", err)
	}
	if _, err := app.UpdateSubscriptionNode(ctx, jp.ID, "hk", renamed.UpdatedAt); !errors.Is(err, store.ErrSubscriptionNodeNameTaken) {
		t.Fatalf("taken name error = %v", err)
	}
	replaceContent(t, app, first.ID, "socks5://kr.example:1080#KR\nsocks5://jp.example:2080#JP\nsocks5://hk.example:1080#HK\n")
	if err := app.SyncPool(ctx); err != nil {
		t.Fatal(err)
	}
	names, nodes = poolSummary(t, app)
	if want := []string{"tokyo · vless-in", "HK", "Japan", "hk 2", "TOKYO · VLESS-IN 2", "KR"}; !slices.Equal(names, want) {
		t.Fatalf("pool = %v, want %v", names, want)
	}
	if nodes["HK"].ID != hk.ID || nodes["Japan"].ID != jp.ID || nodes["Japan"].Port != 2080 || !nodes["Japan"].UpdatedAt.Equal(renamed.UpdatedAt) {
		t.Fatalf("synchronization changed identity, name or version: %+v", nodes["Japan"])
	}

	// A saved order holds across synchronizations; an order that does not
	// name exactly the current nodes is refused.
	list, err := app.SubscriptionNodes(ctx)
	if err != nil {
		t.Fatal(err)
	}
	ids := []string{}
	for _, node := range list.Items {
		ids = append(ids, node.ID)
	}
	slices.Reverse(ids)
	for _, stale := range [][]string{ids[1:], append(slices.Clone(ids), "sn_gone"), append(slices.Clone(ids[1:]), ids[1])} {
		if _, err := app.SetSubscriptionNodeOrder(ctx, stale); !errors.Is(err, store.ErrSubscriptionPoolChanged) {
			t.Fatalf("stale order error = %v", err)
		}
	}
	if _, err := app.SetSubscriptionNodeOrder(ctx, ids); err != nil {
		t.Fatal(err)
	}
	if err := app.SyncPool(ctx); err != nil {
		t.Fatal(err)
	}
	names, _ = poolSummary(t, app)
	if want := []string{"KR", "TOKYO · VLESS-IN 2", "hk 2", "Japan", "HK", "tokyo · vless-in"}; !slices.Equal(names, want) {
		t.Fatalf("saved order lost: %v", names)
	}
}

func TestPoolFollowsRenamedNodesAndNormalizesNames(t *testing.T) {
	ctx := t.Context()
	_, app := newPoolTestApplication(t)
	source := createFileSource(t, app, "provider", "socks5://a.example:1080#Left,%201x\n"+
		"socks5://b.example:1080#Twin\nsocks5://c.example:1080#Twin\nsocks5://d.example:1080#Kept\n")
	names, before := poolSummary(t, app)
	// A comma, which no client can publish, gives way to a space.
	if want := []string{"Left 1x", "Twin", "Twin 2", "Kept"}; !slices.Equal(names, want) {
		t.Fatalf("pool = %v, want %v", names, want)
	}
	if _, err := app.UpdateSubscriptionNode(ctx, before["Kept"].ID, "Mine", before["Kept"].UpdatedAt); err != nil {
		t.Fatal(err)
	}
	// The provider renames two nodes and drops the first twin: each node
	// keeps its ID by its outbound, a default name follows the new one and a
	// chosen name stays.
	replaceContent(t, app, source.ID, "socks5://a.example:1080#Left%202x\nsocks5://c.example:1080#Twin\nsocks5://d.example:1080#Kept%20now\n")
	names, after := poolSummary(t, app)
	if want := []string{"Left 2x", "Twin 2", "Mine"}; !slices.Equal(names, want) {
		t.Fatalf("pool = %v, want %v", names, want)
	}
	if after["Left 2x"].ID != before["Left 1x"].ID || after["Twin 2"].ID != before["Twin 2"].ID || after["Mine"].ID != before["Kept"].ID ||
		after["Twin 2"].Server != "c.example" {
		t.Fatalf("identities moved: before %+v, after %+v", before, after)
	}
}

func TestPoolRemovalReleasesRuleTargets(t *testing.T) {
	ctx := t.Context()
	_, app := newPoolTestApplication(t)
	source := createFileSource(t, app, "source", "socks5://a.example:1080#A\nsocks5://b.example:1080#B\n")
	_, nodes := poolSummary(t, app)
	a, b := nodes["A"].ID, nodes["B"].ID
	current, err := app.Rules(ctx)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := app.SaveRules(ctx, SaveRulesRequest{Sets: []RuleSet{{Name: "Unknown", Icon: "layers", Target: RuleTarget{Kind: TargetNode, NodeID: "sn_unknown"}}},
		Final: RuleTarget{Kind: TargetAuto}, ExpectedUpdatedAt: current.UpdatedAt}); !errors.As(err, new(*store.SubscriptionReferenceError)) {
		t.Fatalf("a rule set named a node outside the pool: %v", err)
	}
	saved, err := app.SaveRules(ctx, SaveRulesRequest{Sets: []RuleSet{
		{Name: "To A", Icon: "layers", Lines: []RuleLine{{LineDomain, "example.org"}}, Target: RuleTarget{Kind: TargetNode, NodeID: a, BackupNodeID: b}},
		{Name: "To B", Icon: "layers", Lines: []RuleLine{{LineDomain, "example.net"}}, Target: RuleTarget{Kind: TargetNode, NodeID: b, BackupNodeID: a}},
	}, Final: RuleTarget{Kind: TargetNode, NodeID: a}, ExpectedUpdatedAt: current.UpdatedAt})
	if err != nil {
		t.Fatal(err)
	}

	replaceContent(t, app, source.ID, "socks5://b.example:1080#B\n")
	rules, err := app.Rules(ctx)
	if err != nil {
		t.Fatal(err)
	}
	if rules.Sets[0].ID != saved.Sets[0].ID || rules.Sets[0].Target != (RuleTarget{Kind: TargetBlock}) ||
		rules.Sets[1].Target != (RuleTarget{Kind: TargetNode, NodeID: b}) || rules.Final != (RuleTarget{Kind: TargetDirect}) {
		t.Fatalf("rules after removal = %+v, final %+v", rules.Sets, rules.Final)
	}

	// Deleting the source releases the targets that name its nodes the same way.
	source, err = app.SubscriptionSource(ctx, source.ID)
	if err != nil {
		t.Fatal(err)
	}
	if err := app.DeleteSubscriptionSource(ctx, source.ID, source.UpdatedAt); err != nil {
		t.Fatal(err)
	}
	if rules, err = app.Rules(ctx); err != nil || rules.Sets[1].Target != (RuleTarget{Kind: TargetBlock}) {
		t.Fatalf("rules after source deletion = %+v, %v", rules.Sets, err)
	}
}

func TestPoolKeepsNodesOfContentThatNoLongerReads(t *testing.T) {
	ctx := t.Context()
	db, app := newPoolTestApplication(t)
	broken := createFileSource(t, app, "broken", "socks5://a.example:1080#A\n")
	createFileSource(t, app, "working", "socks5://b.example:1080#B\n")
	// Stored content a later release cannot read.
	if err := db.WithTx(ctx, func(tx *sql.Tx) error {
		_, err := tx.ExecContext(ctx, `UPDATE subscription_sources SET content = CAST('not a link' AS BLOB) WHERE id = ?`, broken.ID)
		return err
	}); err != nil {
		t.Fatal(err)
	}
	// The release that cannot read it starts with the panel.
	if err := newSubscriptionTestApplication(db).SyncPool(ctx); err != nil {
		t.Fatal(err)
	}
	names, _ := poolSummary(t, app)
	source, err := app.SubscriptionSource(ctx, broken.ID)
	if err != nil || !slices.Equal(names, []string{"A", "B"}) || source.LastError != SourceErrorInvalidContent || source.NodeCount != 1 {
		t.Fatalf("pool = %v, source = %+v, %v", names, source, err)
	}
	// Its filter can still change, and the nodes stay until content reads.
	if _, err := app.UpdateSubscriptionSource(ctx, broken.ID, UpdateSubscriptionSourceRequest{Name: "broken", Filter: &SourceFilter{Exclude: []string{"A"}}}, source.UpdatedAt); err != nil {
		t.Fatal(err)
	}
	if names, _ := poolSummary(t, app); !slices.Equal(names, []string{"A", "B"}) {
		t.Fatalf("pool = %v", names)
	}
	// Under a release that reads the content again, the synchronization
	// applies the filter and clears the error it recorded.
	if err := db.WithTx(ctx, func(tx *sql.Tx) error {
		_, err := tx.ExecContext(ctx, `UPDATE subscription_sources SET content = CAST('socks5://a.example:1080#A' AS BLOB) WHERE id = ?`, broken.ID)
		return err
	}); err != nil {
		t.Fatal(err)
	}
	if err := newSubscriptionTestApplication(db).SyncPool(ctx); err != nil {
		t.Fatal(err)
	}
	names, _ = poolSummary(t, app)
	if source, err = app.SubscriptionSource(ctx, broken.ID); err != nil || !slices.Equal(names, []string{"B"}) || source.LastError != "" {
		t.Fatalf("pool = %v, source = %+v, %v", names, source, err)
	}
}

func TestFileSourceSettingsAndContentSaveTogether(t *testing.T) {
	ctx := t.Context()
	_, app := newPoolTestApplication(t)
	source := createFileSource(t, app, "source", "socks5://a.example:1080#A\n")
	// The new filter reads the new content, not the stored one.
	updated, err := app.UpdateSubscriptionSource(ctx, source.ID, UpdateSubscriptionSourceRequest{
		Name: "renamed", Filter: &SourceFilter{Include: []string{"B"}},
		Content: new("socks5://a.example:1080#A\nsocks5://b.example:1080#B\n"),
	}, source.UpdatedAt)
	if err != nil || updated.Name != "renamed" || updated.NodeCount != 1 {
		t.Fatalf("updated = %+v, %v", updated, err)
	}
	if names, _ := poolSummary(t, app); !slices.Equal(names, []string{"B"}) {
		t.Fatalf("pool = %v", names)
	}
}

func TestStrictContentFailuresChangeNothing(t *testing.T) {
	ctx := t.Context()
	_, app := newPoolTestApplication(t)
	source := createFileSource(t, app, "source", "socks5://a.example:1080#A\n")
	for _, content := range []string{"socks5://a.example:1080#A\ntrojan://no-password.example:443#Broken\n", "not links at all"} {
		err := giveContent(t, app, source.ID, content)
		var parseErr *SourceParseError
		if !errors.As(err, &parseErr) {
			t.Fatalf("content %q error = %v", content, err)
		}
	}
	_, err := app.CreateSubscriptionSource(ctx, CreateSubscriptionSourceRequest{
		Name: "rejected", Kind: store.SubscriptionSourceFile, Filter: &SourceFilter{},
		Content: new("trojan://broken.example:443#Broken\n"),
	})
	var parseErr *SourceParseError
	if !errors.As(err, &parseErr) || parseErr.Location != "line 1" || parseErr.Name != "Broken" {
		t.Fatalf("create error = %#v", err)
	}
	if _, err := app.UpdateSubscriptionSource(ctx, source.ID, UpdateSubscriptionSourceRequest{Name: "source", Filter: &SourceFilter{Include: []string{"nothing"}}}, source.UpdatedAt.Add(-time.Second)); !errors.Is(err, store.ErrSubscriptionConflict) {
		t.Fatalf("stale settings update error = %v", err)
	}
	stored, err := app.SubscriptionSource(ctx, source.ID)
	names, _ := poolSummary(t, app)
	sources, listErr := app.ListSubscriptionSources(ctx)
	if err != nil || listErr != nil || !stored.UpdatedAt.Equal(source.UpdatedAt) || stored.ContentAt != source.ContentAt ||
		!slices.Equal(names, []string{"A"}) || len(sources.Items) != 1 {
		t.Fatalf("a failed change saved something: %+v %v %v", stored, names, err)
	}
}

func TestFleetChangesSynchronizeThePool(t *testing.T) {
	ctx := t.Context()
	db, app := newPoolTestApplication(t)
	id := testutil.PublishNode(t, db, "edge", testutil.InboundDocument, "edge.example", "")
	app.PoolInputsChanged(ctx)
	_, nodes := poolSummary(t, app)
	if nodes["edge · vless-in"].Server != "edge.example" {
		t.Fatalf("pool = %+v", nodes)
	}
	node, err := db.Node(ctx, id)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := db.SaveNodeSettings(ctx, id, node.Settings.Revision, store.NodeSettings{
		PublicHost: "moved.example", Traffic: store.NodeTrafficSettings{PeriodMonths: 1, ResetDay: 1},
	}); err != nil {
		t.Fatal(err)
	}
	app.PoolInputsChanged(context.Background())
	_, moved := poolSummary(t, app)
	if moved["edge · vless-in"].Server != "moved.example" || moved["edge · vless-in"].ID != nodes["edge · vless-in"].ID {
		t.Fatalf("pool = %+v", moved)
	}
	if err := db.DeleteNode(ctx, id); err != nil {
		t.Fatal(err)
	}
	if names, _ := poolSummary(t, app); len(names) != 0 {
		t.Fatalf("a deleted node's inbounds stayed: %v", names)
	}
}

func TestPoolKeepsNodesOfAFleetNodeThatCannotPublish(t *testing.T) {
	ctx := t.Context()
	db, app := newPoolTestApplication(t)
	id := testutil.PublishNode(t, db, "edge", testutil.InboundDocument, "edge.example", "")
	app.PoolInputsChanged(ctx)
	_, nodes := poolSummary(t, app)
	edge := nodes["edge · vless-in"]
	profile, err := app.SubscriptionProfile(ctx)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := app.SaveSubscriptionProfile(ctx, SaveSubscriptionProfileRequest{Name: profile.Name, Entries: []string{edge.ID}, EntrySelection: "auto",
		UpdateHours: 24, DirectDNS: "alidns", ExpectedUpdatedAt: profile.UpdatedAt}); err != nil {
		t.Fatal(err)
	}
	moveHost := func(host string) {
		t.Helper()
		node, err := db.Node(ctx, id)
		if err != nil {
			t.Fatal(err)
		}
		if _, err := db.SaveNodeSettings(ctx, id, node.Settings.Revision, store.NodeSettings{
			PublicHost: host, Traffic: store.NodeTrafficSettings{PeriodMonths: 1, ResetDay: 1},
		}); err != nil {
			t.Fatal(err)
		}
		app.PoolInputsChanged(ctx)
	}
	entries := func() []string {
		t.Helper()
		profile, err := app.SubscriptionProfile(ctx)
		if err != nil {
			t.Fatal(err)
		}
		return profile.Entries
	}

	// With neither a public host nor a reported IP the node cannot publish: its pool node stays, an entry.
	moveHost("")
	_, kept := poolSummary(t, app)
	if kept["edge · vless-in"].ID != edge.ID || kept["edge · vless-in"].Server != "edge.example" || !slices.Equal(entries(), []string{edge.ID}) {
		t.Fatalf("pool = %+v, entries = %v", kept, entries())
	}
	moveHost("moved.example")
	_, moved := poolSummary(t, app)
	if moved["edge · vless-in"].ID != edge.ID || moved["edge · vless-in"].Server != "moved.example" || !slices.Equal(entries(), []string{edge.ID}) {
		t.Fatalf("pool = %+v, entries = %v", moved, entries())
	}
}

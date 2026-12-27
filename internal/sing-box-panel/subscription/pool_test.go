// SPDX-License-Identifier: GPL-3.0-or-later

package subscription

import (
	"context"
	"database/sql"
	"errors"
	"path/filepath"
	"reflect"
	"slices"
	"strings"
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
	if !strings.HasPrefix(hk.ID, "sn_") || len(hk.ID) != 3+poolNodeIDLength || hk.Server != "hk.example" {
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

// TestPoolRemovalLetsTheRoutingGo refuses a routing that names a node
// outside the pool, and reads one that names a removed node without it: its
// lines and default reject, and its group loses it.
func TestPoolRemovalLetsTheRoutingGo(t *testing.T) {
	ctx := t.Context()
	_, app := newPoolTestApplication(t)
	source := createFileSource(t, app, "source", "socks5://a.example:1080#A\nsocks5://b.example:1080#B\n")
	_, nodes := poolSummary(t, app)
	a, b := nodes["A"].ID, nodes["B"].ID
	current, err := app.Rules(ctx)
	if err != nil {
		t.Fatal(err)
	}
	rules, err := app.SaveRules(ctx, SaveRulesRequest{Sets: []RuleSet{
		{Name: "To A", Icon: "layers", Lines: []RuleLine{{LineDomain, "example.org"}}},
		{Name: "To both", Icon: "layers", Lines: []RuleLine{{LineDomain, "example.net"}}},
	}, ExpectedUpdatedAt: current.UpdatedAt})
	if err != nil {
		t.Fatal(err)
	}
	routing, err := app.Routing(ctx)
	if err != nil {
		t.Fatal(err)
	}
	var policy *PolicyError
	unknown := RoutingTable{Unit: UnitClient, Lines: []RoutingLine{}, Rest: "sn_unknown"}
	if _, err := app.SaveRouting(ctx, SaveRoutingRequest{Groups: []RoutingGroup{}, Tables: []RoutingTable{unknown},
		ExpectedUpdatedAt: routing.UpdatedAt}); !errors.As(err, &policy) || policy.Code != "unknown_target" {
		t.Fatalf("a routing named a node outside the pool: %v", err)
	}
	group := RoutingGroup{ID: "group_both", Name: "Both", Kind: GroupImported, Mode: GroupSelect, Members: []string{a, b}}
	client := RoutingTable{Unit: UnitClient, Lines: []RoutingLine{
		{a, []string{rules.Sets[0].ID}}, {group.ID, []string{rules.Sets[1].ID}},
	}, Rest: a}
	// A member is reached only through its group.
	if _, err := app.SaveRouting(ctx, SaveRoutingRequest{Groups: []RoutingGroup{group}, Tables: []RoutingTable{client},
		ExpectedUpdatedAt: routing.UpdatedAt}); !errors.As(err, &policy) || policy.Code != "node_grouped" {
		t.Fatalf("a member was named outside its group: %v", err)
	}
	group.Members = []string{b}
	if _, err := app.SaveRouting(ctx, SaveRoutingRequest{Groups: []RoutingGroup{group}, Tables: []RoutingTable{client},
		ExpectedUpdatedAt: routing.UpdatedAt}); err != nil {
		t.Fatal(err)
	}

	replaceContent(t, app, source.ID, "socks5://b.example:1080#B\n")
	routing, err = app.Routing(ctx)
	if err != nil {
		t.Fatal(err)
	}
	want := RoutingTable{Unit: UnitClient, Lines: []RoutingLine{
		{TargetReject, []string{rules.Sets[0].ID}}, {group.ID, []string{rules.Sets[1].ID}},
	}, Rest: TargetReject}
	if len(routing.Tables) != 1 || !reflect.DeepEqual(routing.Tables[0], want) || len(routing.Groups) != 1 {
		t.Fatalf("routing after removal = %+v", routing)
	}

	// Deleting the source lets the group go, and its line rejects with the other.
	source, err = app.SubscriptionSource(ctx, source.ID)
	if err != nil {
		t.Fatal(err)
	}
	if err := app.DeleteSubscriptionSource(ctx, source.ID, source.UpdatedAt); err != nil {
		t.Fatal(err)
	}
	want.Lines = []RoutingLine{{TargetReject, []string{rules.Sets[0].ID, rules.Sets[1].ID}}}
	if routing, err = app.Routing(ctx); err != nil || len(routing.Groups) != 0 || !reflect.DeepEqual(routing.Tables[0], want) {
		t.Fatalf("routing after source deletion = %+v, %v", routing, err)
	}
	refs := routing.Unresolved
	if refs == nil || len(refs.MissingNodes) != 2 || !slices.Contains(refs.MissingNodes, a) || !slices.Contains(refs.MissingNodes, b) ||
		!reflect.DeepEqual(refs.Tables[0], client) || !reflect.DeepEqual(refs.Groups[0], group) {
		t.Fatalf("lost the original routing before cleanup: %+v", refs)
	}
	cleaned, err := app.SaveRouting(ctx, SaveRoutingRequest{ExpectedUpdatedAt: routing.UpdatedAt,
		Groups: routing.Groups, Tables: routing.Tables, Cleanup: refs.MissingNodes})
	if err != nil || cleaned.Unresolved != nil || !reflect.DeepEqual(cleaned.Tables[0], want) {
		t.Fatalf("cleanup changed effective routing: %+v, %v", cleaned, err)
	}
	key, err := app.CreateSubscriptionToken(ctx, CreateSubscriptionTokenRequest{Label: "phone"})
	if err != nil {
		t.Fatal(err)
	}
	for client, reject := range map[string]string{"sing-box": `"action": "reject"`, "mihomo": "MATCH,REJECT", "loon": "FINAL,REJECT"} {
		result, err := app.PublicSubscription(ctx, PublicSubscriptionRequest{Token: key.Token, Client: client, Origin: "https://panel.example"})
		if err != nil || !strings.Contains(string(result.Body), reject) {
			t.Errorf("%s did not reject after deletion of the last exit: %v", client, err)
		}
	}
}

// A deleted imported node's ID can still be named by stored routes. A new
// node from the same source must not revive those routes by reusing a name.
func TestPoolReplacementCannotInheritRoutesByName(t *testing.T) {
	ctx := t.Context()
	_, app := newPoolTestApplication(t)
	const other = "socks5://stay.example:1080#JP\n"
	source := createFileSource(t, app, "provider", other+"socks5://old.example:1080#HK\n")
	_, before := poolSummary(t, app)
	version, err := app.Routing(ctx)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := app.SaveRouting(ctx, SaveRoutingRequest{ExpectedUpdatedAt: version.UpdatedAt,
		Tables: []RoutingTable{{Unit: UnitClient, Rest: before["HK"].ID}}}); err != nil {
		t.Fatal(err)
	}
	replaceContent(t, app, source.ID, other)
	replaceContent(t, app, source.ID, other+"socks5://new.example:3333#HK\n")
	_, after := poolSummary(t, app)
	routing, err := app.Routing(ctx)
	if err != nil {
		t.Fatal(err)
	}
	if after["HK"].ID == "" || before["HK"].ID == after["HK"].ID || routing.Tables[0].Rest != TargetReject {
		t.Fatalf("replacement inherited an old route: %q -> %q, routing = %+v", before["HK"].ID, after["HK"].ID, routing)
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

	// With neither a public host nor a reported IP the node cannot publish: its pool node stays.
	moveHost("")
	_, kept := poolSummary(t, app)
	if kept["edge · vless-in"].ID != edge.ID || kept["edge · vless-in"].Server != "edge.example" {
		t.Fatalf("pool = %+v", kept)
	}
	moveHost("moved.example")
	_, moved := poolSummary(t, app)
	if moved["edge · vless-in"].ID != edge.ID || moved["edge · vless-in"].Server != "moved.example" {
		t.Fatalf("pool = %+v", moved)
	}
}

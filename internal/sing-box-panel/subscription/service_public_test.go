// SPDX-License-Identifier: GPL-3.0-or-later

package subscription

import (
	"database/sql"
	"errors"
	"math"
	"path/filepath"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/rehuony/sing-box-panel/internal/sing-box-panel/store"
	"github.com/rehuony/sing-box-panel/internal/sing-box-panel/telemetry"
	"github.com/rehuony/sing-box-panel/internal/sing-box-panel/testutil"
)

func TestCanvasPublishesOnlyPlacedProxiesWithoutRouting(t *testing.T) {
	ctx := t.Context()
	db, app := newPoolTestApplication(t)
	host := testutil.PublishNode(t, db, "edge", `{"inbounds":[
		{"type":"socks","tag":"one","listen":"::","listen_port":1080},
		{"type":"socks","tag":"two","listen":"::","listen_port":1081},
		{"type":"socks","tag":"private","listen":"::","listen_port":1082}]}`, "edge.example", "")
	if _, err := db.SaveNodeSettings(ctx, host, 2, store.NodeSettings{
		PublicHost: "edge.example", Traffic: store.NodeTrafficSettings{QuotaGiB: new(int64(5)), PeriodMonths: 1, ResetDay: 1},
	}); err != nil {
		t.Fatal(err)
	}
	createFileSource(t, app, "import", "socks5://imported.example:1080#Exit\nsocks5://single.example:1080#Single\nsocks5://unused.example:1080#Unused")
	_, pool := poolSummary(t, app)
	key, err := app.CreateSubscriptionToken(ctx, CreateSubscriptionTokenRequest{Label: "phone"})
	if err != nil {
		t.Fatal(err)
	}
	group := RoutingGroup{ID: "group_choice", Name: "Choice", Kind: GroupImported, Mode: GroupSelect,
		Members: []string{pool["edge · one"].ID, pool["Exit"].ID}}
	initial, err := app.Routing(ctx)
	if err != nil {
		t.Fatal(err)
	}
	request := SaveRoutingRequest{ExpectedUpdatedAt: initial.UpdatedAt, Groups: []RoutingGroup{group},
		Nodes: []string{host, group.ID, pool["edge · two"].ID, pool["Single"].ID}}
	if _, err := app.SaveRouting(ctx, request); err != nil {
		t.Fatal(err)
	}
	current, err := app.Routing(ctx)
	if err != nil || !slices.Equal(current.Nodes, request.Nodes) || current.Tables[0].Rest != TargetDirect {
		t.Fatalf("reloaded routing = %+v, %v", current, err)
	}
	for client, final := range map[store.SubscriptionFormat]string{
		"sing-box": `"final": "direct"`, "mihomo": "MATCH,DIRECT", "loon": "FINAL,DIRECT",
	} {
		preview, err := app.PreviewSubscription(ctx, client, "https://panel.example")
		if err != nil {
			t.Fatal(err)
		}
		download, err := app.PublicSubscription(ctx, PublicSubscriptionRequest{Token: key.Token, Client: string(client), Origin: "https://panel.example"})
		if err != nil || string(download.Body) != preview.Content || download.NodeCount != 4 {
			t.Fatalf("%s: preview %d, download %d, %v", client, preview.NodeCount, download.NodeCount, err)
		}
		if download.Traffic.TotalBytes != 5<<30 {
			t.Errorf("%s: two inbounds share one host quota, got %d", client, download.Traffic.TotalBytes)
		}
		for _, want := range []string{"edge · one", "edge · two", "imported.example", "single.example", "Choice", final} {
			if !strings.Contains(preview.Content, want) {
				t.Errorf("%s missing %q", client, want)
			}
		}
		if strings.Contains(preview.Content, "edge · private") || strings.Contains(preview.Content, "unused.example") {
			t.Errorf("%s exposed an unplaced node", client)
		}
	}
	// Removing the cards alone leaves the library and routing intact.
	request.ExpectedUpdatedAt, request.Nodes = current.UpdatedAt, []string{host}
	if _, err := app.SaveRouting(ctx, request); err != nil {
		t.Fatal(err)
	}
	removed, err := app.PreviewSubscription(ctx, "sing-box", "https://panel.example")
	if err != nil || removed.NodeCount != 0 || strings.Contains(removed.Content, "Choice") {
		t.Fatalf("removed proxies still published: %d, %v", removed.NodeCount, err)
	}
}

func TestPlacedBuiltinGroupNeedsNoProxy(t *testing.T) {
	ctx := t.Context()
	_, app := newPoolTestApplication(t)
	key, err := app.CreateSubscriptionToken(ctx, CreateSubscriptionTokenRequest{Label: "phone"})
	if err != nil {
		t.Fatal(err)
	}
	current, err := app.Routing(ctx)
	if err != nil {
		t.Fatal(err)
	}
	group := RoutingGroup{ID: "group_policy", Name: "Policy", Kind: GroupFleet, Mode: GroupSelect, Members: []string{TargetDirect, TargetReject}}
	if _, err := app.SaveRouting(ctx, SaveRoutingRequest{ExpectedUpdatedAt: current.UpdatedAt,
		Nodes: []string{group.ID}, Groups: []RoutingGroup{group}}); err != nil {
		t.Fatal(err)
	}
	result, err := app.PublicSubscription(ctx, PublicSubscriptionRequest{Token: key.Token, Client: "loon"})
	if err != nil || result.NodeCount != 0 || !strings.Contains(string(result.Body), "Policy = select,DIRECT,REJECT") {
		t.Fatalf("pure policy group: %s, %v", result.Body, err)
	}
}

func TestPublicSubscriptionTrafficSumsEveryNodesOwnPeriod(t *testing.T) {
	ctx := t.Context()
	db, err := store.Open(ctx, filepath.Join(t.TempDir(), "panel.db"))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = db.Close() })
	app := newSubscriptionTestApplication(db)
	if _, err := app.CreateSubscriptionSource(ctx, CreateSubscriptionSourceRequest{
		Name: "manual", Kind: store.SubscriptionSourceFile, Filter: &SourceFilter{},
		Content: new("socks5://manual.example:1080#manual"),
	}); err != nil {
		t.Fatal(err)
	}
	// Seed durable daily totals of two nodes without live samples. Node b
	// resets on the 15th and has a quota, but node a has none, so the
	// subscription's total stays unlimited. The client reaches no third
	// node, so its traffic is not counted.
	nodes := []string{
		testutil.PublishNode(t, db, "edge-a", testutil.InboundDocument, "", "203.0.113.1"),
		testutil.PublishNode(t, db, "edge-b", testutil.InboundDocument, "", "203.0.113.2"),
	}
	unpublished := testutil.PublishNode(t, db, "edge-c", testutil.InboundDocument, "", "203.0.113.3")
	if err := app.SyncPool(ctx); err != nil {
		t.Fatal(err)
	}
	pool, err := db.SubscriptionPool(ctx)
	if err != nil || len(pool) != 4 {
		t.Fatalf("pool = %+v, %v", pool, err)
	}
	routing, err := app.Routing(ctx)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := app.SaveRouting(ctx, SaveRoutingRequest{
		Groups: []RoutingGroup{{ID: "group_entry", Name: "Entry", Kind: GroupFleet, Mode: GroupSelect, Members: nodes}},
		Tables: []RoutingTable{{Unit: UnitClient, Lines: []RoutingLine{}, Rest: "group_entry"}}, ExpectedUpdatedAt: routing.UpdatedAt,
	}); err != nil {
		t.Fatal(err)
	}
	key, err := app.CreateSubscriptionToken(ctx, CreateSubscriptionTokenRequest{Label: "traffic"})
	if err != nil {
		t.Fatal(err)
	}
	quota := int64(100)
	if _, err := db.SaveNodeSettings(ctx, nodes[1], 2, store.NodeSettings{Traffic: store.NodeTrafficSettings{QuotaGiB: &quota, PeriodMonths: 1, ResetDay: 15}}); err != nil {
		t.Fatal(err)
	}
	recordDay := func(node, day string, upload, download int64) {
		t.Helper()
		err := db.WithTx(ctx, func(tx *sql.Tx) error {
			_, err := tx.ExecContext(ctx, `INSERT INTO traffic_days
				(node_id,day_start,inbound_bytes,outbound_bytes,first_observed_at,last_sample_at)
				VALUES(?,?,?,?,?,?)`, node, day, download, upload, day, day)
			return err
		})
		if err != nil {
			t.Fatal(err)
		}
	}
	recordDay(nodes[0], "2026-07-31T00:00:00.000000000Z", 20, 40)
	recordDay(nodes[0], "2026-08-10T00:00:00.000000000Z", 100, 400)
	recordDay(nodes[1], "2026-08-14T00:00:00.000000000Z", 5, 6)
	recordDay(nodes[1], "2026-08-20T00:00:00.000000000Z", 23, 56)
	recordDay(unpublished, "2026-08-20T00:00:00.000000000Z", 1000, 1000)
	original, err := app.PublicSubscription(ctx, PublicSubscriptionRequest{Token: key.Token, Client: "mihomo", Origin: "https://panel.example"})
	if err != nil {
		t.Fatal(err)
	}

	for _, test := range []struct {
		name     string
		at       string
		resetDay int
		want     PublicSubscriptionTraffic
	}{
		{"each node's own period", "2026-08-31T23:59:59Z", 15, PublicSubscriptionTraffic{UploadBytes: 123, DownloadBytes: 456}},
		{"one node starts a new UTC period", "2026-09-01T08:00:00+08:00", 15, PublicSubscriptionTraffic{UploadBytes: 23, DownloadBytes: 56}},
		{"before the reset day", "2026-08-14T12:00:00Z", 15, PublicSubscriptionTraffic{UploadBytes: 105, DownloadBytes: 406}},
		{"a changed reset day applies at once", "2026-08-31T23:59:59Z", 1, PublicSubscriptionTraffic{UploadBytes: 128, DownloadBytes: 462}},
	} {
		t.Run(test.name, func(t *testing.T) {
			settings, err := db.Node(ctx, nodes[1])
			if err != nil {
				t.Fatal(err)
			}
			if _, err := db.SaveNodeSettings(ctx, nodes[1], settings.Settings.Revision, store.NodeSettings{
				Traffic: store.NodeTrafficSettings{QuotaGiB: &quota, PeriodMonths: 1, ResetDay: test.resetDay},
			}); err != nil {
				t.Fatal(err)
			}
			at, err := time.Parse(time.RFC3339, test.at)
			if err != nil {
				t.Fatal(err)
			}
			app.now = func() time.Time { return at }
			got, err := app.PublicSubscription(ctx, PublicSubscriptionRequest{Token: key.Token, Client: "mihomo", Origin: "https://panel.example"})
			if err != nil {
				t.Fatal(err)
			}
			if got.Traffic != test.want {
				t.Fatalf("traffic = %+v, want %+v", got.Traffic, test.want)
			}
			if string(got.Body) != string(original.Body) || got.ETag != original.ETag {
				t.Fatal("traffic changes altered subscription content or ETag")
			}
		})
	}

	// Preview renders configuration only and must not depend on traffic storage.
	if err := db.WithTx(ctx, func(tx *sql.Tx) error {
		_, err := tx.ExecContext(ctx, "DROP TABLE traffic_days")
		return err
	}); err != nil {
		t.Fatal(err)
	}
	if _, err := app.PreviewSubscription(ctx, store.SubscriptionFormatMihomo, "https://panel.example"); err != nil {
		t.Fatalf("preview unexpectedly depends on traffic storage: %v", err)
	}
	// A new telemetry service has read no traffic yet, so the header reads
	// the dropped ledger.
	app.telemetry = telemetry.New(db, app.settings, telemetry.Options{})
	if _, err := app.PublicSubscription(ctx, PublicSubscriptionRequest{Token: key.Token, Client: "mihomo", Origin: "https://panel.example"}); err == nil {
		t.Fatal("traffic storage failure returned a successful subscription")
	}
}

// TestQuotaSumIsUnlimitedUnlessEveryNodeHasAQuota: the header's total adds
// the nodes' quotas, reads as unlimited when any node has none and never
// wraps around.
func TestQuotaSumIsUnlimitedUnlessEveryNodeHasAQuota(t *testing.T) {
	limited := func(bytes int64) telemetry.NodeTrafficUsage { return telemetry.NodeTrafficUsage{QuotaBytes: &bytes} }
	for _, test := range []struct {
		name  string
		nodes []telemetry.NodeTrafficUsage
		want  int64
	}{
		{"every node limited", []telemetry.NodeTrafficUsage{limited(100 << 30), limited(50 << 30)}, 150 << 30},
		{"one node unlimited", []telemetry.NodeTrafficUsage{limited(100 << 30), {}}, 0},
		{"no node", nil, 0},
		{"too large to add", []telemetry.NodeTrafficUsage{limited(math.MaxInt64 - 1), limited(2), limited(3)}, math.MaxInt64},
	} {
		if got := quotaSum(test.nodes); got != test.want {
			t.Errorf("%s: quotaSum = %d, want %d", test.name, got, test.want)
		}
	}
}

// TestPublicSubscriptionFollowsTheClientAndServesRuleSets recognizes the
// client, serves a key's rule sets without counting a download, and records
// where each download came from.
func TestPublicSubscriptionFollowsTheClientAndServesRuleSets(t *testing.T) {
	ctx := t.Context()
	db, err := store.Open(ctx, filepath.Join(t.TempDir(), "panel.db"))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = db.Close() })
	app := newSubscriptionTestApplication(db)
	if _, err := app.CreateSubscriptionSource(ctx, CreateSubscriptionSourceRequest{
		Name: "manual", Kind: store.SubscriptionSourceFile, Filter: &SourceFilter{},
		Content: new("socks5://manual.example:1080#manual"),
	}); err != nil {
		t.Fatal(err)
	}
	current, err := app.Rules(ctx)
	if err != nil {
		t.Fatal(err)
	}
	rules, err := app.SaveRules(ctx, SaveRulesRequest{Sets: []RuleSet{{Name: "AI", Icon: "sparkles",
		Lines: []RuleLine{{LineDomain, "chat.example"}, {LineList, "geosite:openai"}}}}, ExpectedUpdatedAt: current.UpdatedAt})
	if err != nil {
		t.Fatal(err)
	}
	pool, err := db.SubscriptionPool(ctx)
	if err != nil || len(pool) != 1 {
		t.Fatalf("pool = %+v, %v", pool, err)
	}
	routing, err := app.Routing(ctx)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := db.SaveRuleListContent(ctx, "geosite:openai", encodeRuleList([]RuleLine{{LineDomainSuffix, "openai.com"}}), 1, time.Now(), time.Now().Add(time.Hour)); err != nil {
		t.Fatal(err)
	}
	if _, err := app.SaveRouting(ctx, SaveRoutingRequest{Groups: []RoutingGroup{}, Tables: []RoutingTable{{Unit: UnitClient,
		Lines: []RoutingLine{{TargetDirect, []string{rules.Sets[0].ID}}}, Rest: pool[0].ID}}, ExpectedUpdatedAt: routing.UpdatedAt}); err != nil {
		t.Fatal(err)
	}
	key, err := app.CreateSubscriptionToken(ctx, CreateSubscriptionTokenRequest{Label: "phone"})
	if err != nil {
		t.Fatal(err)
	}
	for agent, want := range map[string]store.SubscriptionFormat{"clash.meta/1.19": "mihomo", "Loon/3.2.4": "loon", "SFI/1.11": "sing-box", "sing-box 1.14.0": "sing-box"} {
		result, err := app.PublicSubscription(ctx, PublicSubscriptionRequest{Token: key.Token, UserAgent: agent, Origin: "https://panel.example/base"})
		if err != nil || result.Format != want {
			t.Fatalf("%s: %s, %v", agent, result.Format, err)
		}
		if !strings.Contains(string(result.Body), "https://panel.example/base/sub/"+key.Token+"/rules/"+rules.Sets[0].ID) {
			t.Fatalf("%s: rule set URL missing:\n%s", agent, result.Body)
		}
	}
	if _, err := app.PublicSubscription(ctx, PublicSubscriptionRequest{Token: key.Token, UserAgent: "Mozilla/5.0"}); !errors.Is(err, ErrPublicSubscriptionClientUnknown) {
		t.Fatalf("unknown client: %v", err)
	}

	list, err := app.PublicRuleSet(ctx, key.Token, rules.Sets[0].ID+".list")
	if err != nil || string(list.Body) != "DOMAIN,chat.example\nDOMAIN-SUFFIX,openai.com\n" {
		t.Fatalf("list = %q, %v", list.Body, err)
	}
	source, err := app.PublicRuleSet(ctx, key.Token, rules.Sets[0].ID+".json")
	if err != nil || list.ETag == source.ETag || !strings.Contains(string(source.Body), `"domain_suffix":["openai.com"]`) {
		t.Fatalf("source = %s, %v", source.Body, err)
	}
	for _, file := range []string{"missing.json", rules.Sets[0].ID + ".yaml", rules.Sets[0].ID} {
		if _, err := app.PublicRuleSet(ctx, key.Token, file); !errors.Is(err, ErrPublicSubscriptionAccessDenied) {
			t.Fatalf("%s: %v", file, err)
		}
	}
	if _, err := app.PublicRuleSet(ctx, "not-a-key", rules.Sets[0].ID+".json"); !errors.Is(err, ErrPublicSubscriptionAccessDenied) {
		t.Fatalf("unknown key: %v", err)
	}

	if err := app.RecordPublicSubscriptionUse(ctx, key.Metadata.ID, 10, "198.51.100.4", store.SubscriptionFormatLoon); err != nil {
		t.Fatal(err)
	}
	used, err := app.SubscriptionToken(ctx, key.Metadata.ID)
	if err != nil || used.LastAddress != "198.51.100.4" || used.LastClient != "loon" || used.BodyResponseCount != 1 {
		t.Fatalf("key after use = %+v, %v", used, err)
	}
}

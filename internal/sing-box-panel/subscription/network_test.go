// SPDX-License-Identifier: GPL-3.0-or-later

package subscription

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/netip"
	"path/filepath"
	"slices"
	"strings"
	"testing"
	"time"

	"google.golang.org/protobuf/proto"

	"github.com/rehuony/sing-box-panel/internal/configuration"
	"github.com/rehuony/sing-box-panel/internal/geo"
	"github.com/rehuony/sing-box-panel/internal/nodeapi"
	"github.com/rehuony/sing-box-panel/internal/sing-box-panel/schema"
	"github.com/rehuony/sing-box-panel/internal/sing-box-panel/store"
	"github.com/rehuony/sing-box-panel/internal/sing-box-panel/testutil"
)

// TestNetworkRoutesByEachUnitsTable has the client reject one set and hand
// the rest to a fleet node, which keeps one set, sends one to another fleet
// node over a link and one to an imported node; a group stands for its
// members, and a loop is refused.
func TestNetworkRoutesByEachUnitsTable(t *testing.T) {
	ctx := t.Context()
	db, err := store.Open(ctx, filepath.Join(t.TempDir(), "panel.db"))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = db.Close() })
	app := newSubscriptionTestApplication(db)
	entry := testutil.PublishNode(t, db, "hk", testutil.InboundDocument, "", "203.0.113.1")
	exit := testutil.PublishNode(t, db, "us", testutil.InboundDocument, "us.example", "203.0.113.2")
	if _, err := app.CreateSubscriptionSource(ctx, CreateSubscriptionSourceRequest{
		Name: "imported", Kind: store.SubscriptionSourceFile, Filter: &SourceFilter{},
		Content: new("socks5://imported.example:1080#imported"),
	}); err != nil {
		t.Fatal(err)
	}
	if err := app.SyncPool(ctx); err != nil {
		t.Fatal(err)
	}
	pool, err := app.SubscriptionNodes(ctx)
	if err != nil {
		t.Fatal(err)
	}
	var imported, manual string
	for _, node := range pool.Items {
		if node.Origin.Kind == originInbound {
			manual = node.ID
		} else {
			imported = node.ID
		}
	}
	set := func(name, value string) RuleSet {
		return RuleSet{Name: name, Icon: "layers", Lines: []RuleLine{{LineDomainSuffix, value}}}
	}
	current, err := app.Rules(ctx)
	if err != nil {
		t.Fatal(err)
	}
	// An exit referenced only by a draft can be placed without publishing it.
	app.SetLocator(testLocator{})
	preview, err := app.NetworkPlaces(ctx, imported, imported, manual, "not-in-the-pool")
	if err != nil || len(preview.Nodes) != 1 || preview.Nodes[0].NodeID != imported || preview.Nodes[0].Address != "192.0.2.7" || len(preview.Users) != 0 {
		t.Fatalf("draft places = %+v, %v", preview, err)
	}
	rules, err := app.SaveRules(ctx, SaveRulesRequest{Sets: []RuleSet{
		set("Ads", "ads.example"), set("Local", "local.example"), set("Video", "video.example"), set("Chat", "chat.example"),
	}, ExpectedUpdatedAt: current.UpdatedAt})
	if err != nil {
		t.Fatal(err)
	}
	ads, local, video, chat := rules.Sets[0].ID, rules.Sets[1].ID, rules.Sets[2].ID, rules.Sets[3].ID
	routing, err := app.Routing(ctx)
	if err != nil {
		t.Fatal(err)
	}
	client := RoutingTable{Unit: UnitClient, Lines: []RoutingLine{{TargetReject, []string{ads}}}, Rest: entry}
	hk := RoutingTable{Unit: entry, Lines: []RoutingLine{{TargetDirect, []string{local}}, {exit, []string{video}}, {imported, []string{chat}}}, Rest: TargetDirect}
	if routing, err = app.SaveRouting(ctx, SaveRoutingRequest{Groups: []RoutingGroup{}, Tables: []RoutingTable{client, hk},
		ExpectedUpdatedAt: routing.UpdatedAt}); err != nil {
		t.Fatal(err)
	}
	// Traffic that comes back to where it was is refused.
	loop := RoutingTable{Unit: exit, Lines: []RoutingLine{}, Rest: entry}
	var policy *PolicyError
	if _, err := app.SaveRouting(ctx, SaveRoutingRequest{Groups: []RoutingGroup{}, Tables: []RoutingTable{client, hk, loop},
		ExpectedUpdatedAt: routing.UpdatedAt}); !errors.As(err, &policy) || policy.Code != "routing_loop" {
		t.Fatalf("loop: %v", err)
	}

	network, err := app.Network(ctx)
	if err != nil {
		t.Fatal(err)
	}
	if len(network.Links) != 2 || network.Links[0] != (NetworkLink{From: entry, To: exit}) || network.Links[1] != (NetworkLink{From: entry, To: imported}) {
		t.Fatalf("links = %+v", network.Links)
	}
	if len(network.Inbounds) != 1 || network.Inbounds[0].NodeID != exit || network.Inbounds[0].Host != "us.example" || !network.Inbounds[0].InUse ||
		network.Inbounds[0].Port < networkPortFirst {
		t.Fatalf("inbounds = %+v", network.Inbounds)
	}
	inbound, err := db.NetworkInbound(ctx, exit)
	if err != nil {
		t.Fatal(err)
	}

	if _, err := app.UpdateNetworkInbound(ctx, exit, UpdateNetworkInboundRequest{Port: 443, ServerName: inbound.ServerName}); err == nil {
		t.Fatal("network port overlaps the proxy inbound")
	}
	plan, err := app.NetworkPlan(ctx)
	if err != nil {
		t.Fatal(err)
	}
	if batches := plan.Batches(); len(batches) != 2 || len(batches[0]) != 1 || len(batches[1]) != 1 ||
		batches[0][0].ID != exit || batches[1][0].ID != entry {
		t.Fatalf("expected receiver before sender, got %v", batches)
	}
	contract, err := schema.Reviewed113()
	if err != nil {
		t.Fatal(err)
	}
	compose := func(node string) map[string]any {
		t.Helper()
		composed, err := app.ComposeNetwork(ctx, node, []byte(testutil.InboundDocument))
		if err != nil {
			t.Fatal(err)
		}
		if err := contract.Validate(composed); err != nil {
			t.Fatalf("%s's configuration: %v", node, err)
		}
		parsed, err := configuration.Parse(composed)
		if err != nil {
			t.Fatal(err)
		}
		return parsed.Configuration()
	}
	encoded := func(value any) string {
		content, _ := json.Marshal(value)
		return string(content)
	}
	renamed := strings.Replace(testutil.InboundDocument, "vless-in", "renamed-in", 1)
	updated, err := app.ComposeNetwork(ctx, entry, []byte(renamed))
	if err != nil || strings.Contains(string(updated), "vless-in") || strings.Count(string(updated), "renamed-in") < 2 {
		t.Fatalf("network rules do not follow the new inbound tag: %v", err)
	}
	root := compose(entry)
	route := root["route"].(map[string]any)
	setTag := func(id string) string { return networkTagPrefix + "set:" + id }
	for _, want := range []string{
		`{"action":"sniff","inbound":["vless-in","sbp:network"]}`,
		`{"action":"route","mode":"and","outbound":"sbp:` + exit + `","rules":[{"inbound":["vless-in","sbp:network"],"rule_set":["` + setTag(video) + `"]},{"invert":true,"rule_set":["` + setTag(local) + `"]}],"type":"logical"}`,
		`"outbound":"sbp:` + imported + `"`,
	} {
		if !strings.Contains(encoded(route["rules"]), want) {
			t.Errorf("entry rules lack %s: %s", want, encoded(route["rules"]))
		}
	}
	outbounds := encoded(root["outbounds"])
	for _, want := range []string{`"server":"us.example"`, `"public_key":"` + inbound.PublicKey + `"`, `"server_port":1080`} {
		if !strings.Contains(outbounds, want) {
			t.Errorf("entry outbounds lack %s: %s", want, outbounds)
		}
	}
	if sets := encoded(route["rule_set"]); strings.Contains(sets, setTag(ads)) || !strings.Contains(sets, `"domain_suffix":["video.example"]`) {
		t.Errorf("entry rule sets = %s", sets)
	}
	if inbounds := encoded(compose(exit)["inbounds"]); !strings.Contains(inbounds, `"tag":"sbp:network"`) || !strings.Contains(inbounds, inbound.PrivateKey) {
		t.Errorf("exit inbounds = %s", inbounds)
	}

	stripped, removed, err := StripNetwork(mustMarshal(t, root))
	if err != nil || !removed || strings.Contains(string(stripped), networkTagPrefix) {
		t.Fatalf("stripped = %s, %v, %v", stripped, removed, err)
	}
	if _, err := app.ComposeNetwork(ctx, entry, []byte(`{"outbounds":[{"type":"direct","tag":"sbp:mine"}]}`)); !errors.Is(err, ErrNetworkTagTaken) {
		t.Fatalf("reserved tag: %v", err)
	}

	// The map places the fleet nodes, the imported node and the key's last
	// download; a trace follows a domain from the client until it leaves.
	key, err := app.CreateSubscriptionToken(ctx, CreateSubscriptionTokenRequest{Label: "phone"})
	if err != nil {
		t.Fatal(err)
	}
	if err := db.RecordSubscriptionTokenUse(ctx, key.Metadata.ID, time.Now(), 1, "198.51.100.9", store.SubscriptionFormatSingBox); err != nil {
		t.Fatal(err)
	}
	places, err := app.NetworkPlaces(ctx)
	if err != nil {
		t.Fatal(err)
	}
	placed := []string{}
	for _, node := range places.Nodes {
		placed = append(placed, node.NodeID+"@"+node.Address+":"+testPlaceName(node.Place))
	}
	if strings.Join(placed, " ") != entry+"@203.0.113.1:203.0.113.1 "+exit+"@203.0.113.2:203.0.113.2 "+imported+"@192.0.2.7:192.0.2.7" ||
		len(places.Users) != 1 || places.Users[0].KeyID != key.Metadata.ID || testPlaceName(places.Users[0].Place) != "198.51.100.9" {
		t.Fatalf("places = %v, users %+v", placed, places.Users)
	}
	trace, err := app.TraceNetwork(ctx, "www.video.example")
	if err != nil {
		t.Fatal(err)
	}
	wantSteps := []NetworkTraceStep{{Unit: UnitClient, Target: entry}, {Unit: entry, SetID: video, Target: exit}, {Unit: exit, Target: TargetDirect}}
	if len(trace.Matches) != 1 || trace.Matches[0].SetID != video || testPlaceName(trace.Place) != trace.Address || trace.Address != "192.0.2.80" || !slices.Equal(trace.Steps, wantSteps) {
		t.Fatalf("trace = %+v", trace)
	}
	// Out, the entry traces to the server it dials; back, only a fleet exit can trace to the entry.
	for _, link := range []struct {
		exit         string
		back         bool
		tracer, host string
		err          error
	}{
		{exit, false, entry, "us.example", nil},
		{exit, true, exit, "203.0.113.1", nil},
		{imported, false, entry, "imported.example", nil},
		{imported, true, "", "", ErrLinkUntraced},
		{entry, false, "", "", ErrLinkNotFound},
	} {
		tracer, host, err := app.LinkRoute(ctx, entry, link.exit, link.back)
		if tracer != link.tracer || host != link.host || !errors.Is(err, link.err) {
			t.Errorf("LinkRoute(%s, back %t) = %s, %s, %v", link.exit, link.back, tracer, host, err)
		}
	}

	// A group stands for its members, and traffic that leaves at the entry
	// itself needs no link to the exit.
	group := RoutingGroup{ID: "group_imported", Name: "Imported", Kind: GroupImported, Mode: GroupURLTest, Members: []string{imported}}
	hk.Lines = []RoutingLine{{TargetDirect, []string{local, video}}, {group.ID, []string{chat}}}
	if _, err := app.SaveRouting(ctx, SaveRoutingRequest{Groups: []RoutingGroup{group}, Tables: []RoutingTable{client, hk},
		ExpectedUpdatedAt: routing.UpdatedAt}); err != nil {
		t.Fatal(err)
	}
	if network, err = app.Network(ctx); err != nil || network.Inbounds[0].InUse || len(network.Links) != 1 || network.Links[0].To != imported {
		t.Fatalf("after the group: %+v, %v", network, err)
	}
	composed := encoded(compose(entry))
	if strings.Contains(composed, "sbp:"+exit) || strings.Contains(encoded(compose(exit)), networkTagPrefix) ||
		!strings.Contains(composed, `"outbounds":["sbp:`+imported+`"],"tag":"sbp:group_imported","tolerance":50,"type":"urltest"`) {
		t.Fatalf("after the group: entry = %s", composed)
	}
}

func TestNetworkGroupsShareLocalPoliciesWithoutCreatingLinks(t *testing.T) {
	ctx := t.Context()
	db, app := newPoolTestApplication(t)
	entry := testutil.PublishNode(t, db, "entry", testutil.InboundDocument, "entry.example", "")
	current, err := app.Routing(ctx)
	if err != nil {
		t.Fatal(err)
	}
	local := RoutingGroup{ID: "group_local", Name: "Local", Kind: GroupImported, Mode: GroupSelect, Members: []string{TargetReject, TargetDirect}}
	for _, invalid := range []RoutingGroup{
		{ID: local.ID, Name: local.Name, Kind: local.Kind, Mode: GroupURLTest, Members: local.Members},
		{ID: local.ID, Name: local.Name, Kind: local.Kind, Mode: GroupSelect, Members: []string{TargetDirect, TargetDirect}},
	} {
		var policy *PolicyError
		if _, err := app.SaveRouting(ctx, SaveRoutingRequest{ExpectedUpdatedAt: current.UpdatedAt,
			Groups: []RoutingGroup{invalid}}); !errors.As(err, &policy) || policy.Code != "invalid_members" {
			t.Fatalf("invalid group %+v: %v", invalid, err)
		}
	}
	fleet := RoutingGroup{ID: "group_entry", Name: "Entry", Kind: GroupFleet, Mode: GroupURLTest, Members: []string{entry, TargetDirect}}
	if _, err := app.SaveRouting(ctx, SaveRoutingRequest{ExpectedUpdatedAt: current.UpdatedAt,
		Groups: []RoutingGroup{fleet, local}, Tables: []RoutingTable{{Unit: UnitClient, Rest: fleet.ID}, {Unit: fleet.ID, Rest: local.ID}}}); err != nil {
		t.Fatal(err)
	}
	network, err := app.Network(ctx)
	if err != nil || len(network.Links) != 0 || len(network.Inbounds) != 0 {
		t.Fatalf("unexpected network: %+v, %v", network, err)
	}
	composed, err := app.ComposeNetwork(ctx, entry, []byte(`{"outbounds":[{"type":"direct","tag":"manual"}]}`))
	if err != nil || !strings.Contains(string(composed), `"outbounds":["sbp:reject","sbp:direct"]`) ||
		!strings.Contains(string(composed), `"tag":"sbp:reject","type":"block"`) || !strings.Contains(string(composed), `"tag":"sbp:direct","type":"direct"`) {
		t.Fatalf("group on node: %s, %v", composed, err)
	}
}

func TestNetworkPlacesKeepsTheNodesAddressAndLocationTogether(t *testing.T) {
	ctx := t.Context()
	db, app := newPoolTestApplication(t)
	app.SetLocator(testLocator{})
	id := testutil.PublishNode(t, db, "edge", testutil.InboundDocument, "imported.example", "")
	node, err := db.Node(ctx, id)
	if err != nil {
		t.Fatal(err)
	}
	connect := func(minor int) {
		t.Helper()
		if err := db.RecordNodeSession(ctx, id, node.PublicKey, store.NodeSession{
			ID: node.SessionID, InstanceID: node.InstanceID, ProtocolMinor: minor, SeenAt: time.Now(),
		}); err != nil {
			t.Fatal(err)
		}
	}
	report := func(ip string, location *nodeapi.PublicLocation) *geo.Place {
		t.Helper()
		data, err := proto.Marshal(&nodeapi.StateReport{Host: &nodeapi.Host{PublicIp: ip, PublicLocation: location}})
		if err != nil {
			t.Fatal(err)
		}
		node.Report.PublicIP = ip
		if _, err := db.RecordNodeStateReport(ctx, id, node.SessionID, data, node.Report, time.Now()); err != nil {
			t.Fatal(err)
		}
		places, err := app.NetworkPlaces(ctx)
		if err != nil || len(places.Nodes) != 1 || places.Nodes[0].NodeID != id || places.Nodes[0].Address != ip {
			t.Fatalf("places for %q = %+v, %v", ip, places.Nodes, err)
		}
		return places.Nodes[0].Place
	}
	connect(8)
	if place := report("1.1.1.1", nil); testPlaceName(place) != "1.1.1.1" {
		t.Fatalf("missing IP.SB lookup for older node: %+v", place)
	}
	if place := report("", nil); place != nil {
		t.Fatalf("used a host override instead of the reported IP: %+v", place)
	}
	connect(9)
	// On reconnect the saved location may be from the previous node version.
	if place := report("1.1.1.1", &nodeapi.PublicLocation{CityEn: "Old city"}); testPlaceName(place) != "1.1.1.1" {
		t.Fatalf("used a location from a previous provider: %+v", place)
	}
	place := report("1.1.1.1", &nodeapi.PublicLocation{
		Provider:    nodeapi.LocationProvider_LOCATION_PROVIDER_IP_SB,
		CountryCode: "AU", CountryEn: "Australia", CityZh: "悉尼", Latitude: -33.86, Longitude: 151.2,
		Asn: 13335, Organization: "Cloudflare",
	})
	if place == nil || place.CountryCode != "AU" || place.Country["en"] != "Australia" || place.City["zh-CN"] != "悉尼" ||
		place.Latitude != -33.86 || place.Longitude != 151.2 || place.ASN != 13335 || place.Organization != "Cloudflare" {
		t.Fatalf("reported place = %+v", place)
	}
	for _, ip := range []string{"2606:4700:4700::1111", ""} {
		if place := report(ip, nil); place != nil {
			t.Fatalf("missing location for %q was replaced with %+v", ip, place)
		}
	}
}

func mustMarshal(t *testing.T, value any) []byte {
	t.Helper()
	content, err := json.Marshal(value)
	if err != nil {
		t.Fatal(err)
	}
	return content
}

// testLocator resolves imported.example and anything under video.example,
// and names each place after its address.
type testLocator struct{}

func (testLocator) Address(_ context.Context, host string) (netip.Addr, bool) {
	switch {
	case host == "imported.example":
		return netip.MustParseAddr("192.0.2.7"), true
	case strings.HasSuffix(host, "video.example"):
		return netip.MustParseAddr("192.0.2.80"), true
	}
	address, err := netip.ParseAddr(host)
	return address, err == nil
}

func (testLocator) Locate(_ context.Context, address netip.Addr) (*geo.Place, error) {
	return &geo.Place{City: geo.Names{"en": address.String()}}, nil
}

func testPlaceName(place *geo.Place) string {
	if place == nil {
		return ""
	}
	return place.City["en"]
}

func TestOnlyClientEntriesRequirePublishedManualInbounds(t *testing.T) {
	ctx := t.Context()
	db, app := newPoolTestApplication(t)
	entry := testutil.PublishNode(t, db, "entry", testutil.InboundDocument, "edge.example", "")
	empty := testutil.PublishNode(t, db, "empty", "{}", "empty.example", "")
	hostless := testutil.PublishNode(t, db, "hostless", testutil.InboundDocument, "", "")
	listener, err := app.newNetworkInbound(ctx, entry)
	if err != nil {
		t.Fatal(err)
	}
	onlyLink := testutil.PublishNode(t, db, "link", string(mustMarshal(t, map[string]any{
		"inbounds": []any{networkInboundValue(listener)},
	})), "internal.example", "")
	createFileSource(t, app, "import", "socks5://exit.example:1080#Exit")
	_, pool := poolSummary(t, app)
	network, err := app.Network(ctx)
	if err != nil || !slices.Equal(network.Eligible, []string{empty, entry, onlyLink}) || !slices.Equal(network.ClientEntries, []string{entry}) || len(network.Inbounds) != 0 {
		t.Fatalf("eligible = %v, %v", network.Eligible, err)
	}
	routing, err := app.Routing(ctx)
	if err != nil {
		t.Fatal(err)
	}
	for _, id := range []string{empty, onlyLink} {
		group := RoutingGroup{ID: "group_relay", Name: "Relay", Kind: GroupFleet, Mode: GroupSelect, Members: []string{entry, id}}
		for _, req := range []SaveRoutingRequest{
			{Tables: []RoutingTable{{Unit: UnitClient, Rest: id}}},
			{Groups: []RoutingGroup{group}, Tables: []RoutingTable{{Unit: UnitClient, Rest: group.ID}}},
		} {
			req.ExpectedUpdatedAt = routing.UpdatedAt
			var policy *PolicyError
			if _, err := app.SaveRouting(ctx, req); !errors.As(err, &policy) || policy.Code != "entry_required" {
				t.Fatalf("accepted a receiver as client entry: %v", err)
			}
		}
	}
	for _, id := range []string{hostless} {
		for _, request := range []SaveRoutingRequest{
			{Tables: []RoutingTable{{Unit: UnitClient, Rest: id}}},
			{Tables: []RoutingTable{{Unit: entry, Rest: id}}},
			{Tables: []RoutingTable{{Unit: id, Rest: TargetReject}}},
			{Groups: []RoutingGroup{{ID: "group_test", Name: "Group", Kind: GroupFleet, Mode: GroupSelect, Members: []string{id}}}},
		} {
			request.ExpectedUpdatedAt = routing.UpdatedAt
			var policy *PolicyError
			if _, err := app.SaveRouting(ctx, request); !errors.As(err, &policy) ||
				!slices.Contains([]string{"unknown_target", "unknown_node", "invalid_unit"}, policy.Code) {
				t.Fatalf("invalid managed node %s: %v", id, err)
			}
		}
	}
	exit := pool["Exit"].ID
	if exit == "" {
		t.Fatal("missing imported node")
	}
	if _, err := app.SaveRouting(ctx, SaveRoutingRequest{Tables: []RoutingTable{{Unit: exit, Rest: entry}}, ExpectedUpdatedAt: routing.UpdatedAt}); err == nil {
		t.Fatal("imported exit cannot route")
	}
	if _, err := app.SaveRouting(ctx, SaveRoutingRequest{Tables: []RoutingTable{{Unit: UnitClient, Rest: exit}}, ExpectedUpdatedAt: routing.UpdatedAt}); err != nil {
		t.Fatal(err)
	}
	plan, err := app.NetworkPlan(ctx)
	if err != nil || len(plan.Batches()) != 0 {
		t.Fatalf("client-only change scheduled a managed node: %v", err)
	}
}

func TestManualInboundRoutesAtItsOwner(t *testing.T) {
	ctx := t.Context()
	db, app := newPoolTestApplication(t)
	host := testutil.PublishNode(t, db, "edge", testutil.InboundDocument, "edge.example", "")
	if err := app.SyncPool(ctx); err != nil {
		t.Fatal(err)
	}
	_, pool := poolSummary(t, app)
	id := pool["edge · vless-in"].ID
	current, err := app.Routing(ctx)
	if err != nil {
		t.Fatal(err)
	}
	// Only clients can dial a manual inbound, even through a group.
	proxies := RoutingGroup{ID: "group_proxy", Name: "Proxy", Kind: GroupImported, Mode: GroupSelect, Members: []string{id}}
	for _, request := range []SaveRoutingRequest{
		{Tables: []RoutingTable{{Unit: host, Rest: id}}},
		{Tables: []RoutingTable{{Unit: host, Rest: proxies.ID}}, Groups: []RoutingGroup{proxies}},
	} {
		request.ExpectedUpdatedAt = current.UpdatedAt
		var policy *PolicyError
		if _, err := app.SaveRouting(ctx, request); !errors.As(err, &policy) || policy.Code != "unknown_target" {
			t.Fatalf("manual inbound used for peer traffic: %v", err)
		}
	}
	group := RoutingGroup{ID: "group_entry", Name: "Entry", Kind: GroupFleet, Mode: GroupSelect, Members: []string{host}}
	if _, err := app.SaveRouting(ctx, SaveRoutingRequest{ExpectedUpdatedAt: current.UpdatedAt,
		Nodes: []string{id, group.ID}, Groups: []RoutingGroup{group},
		Tables: []RoutingTable{{Unit: UnitClient, Rest: id}, {Unit: group.ID, Rest: TargetReject}}}); err != nil {
		t.Fatal(err)
	}
	trace, err := app.TraceNetwork(ctx, "example.org")
	want := []NetworkTraceStep{{Unit: UnitClient, Target: id}, {Unit: group.ID, Target: TargetReject}}
	if err != nil || !slices.Equal(trace.Steps, want) {
		t.Fatalf("manual inbound trace = %+v, %v", trace.Steps, err)
	}
}

func TestManagedDefaultRejectsWhenTheExitDisappears(t *testing.T) {
	ctx := t.Context()
	db, app := newPoolTestApplication(t)
	entry := testutil.PublishNode(t, db, "entry", testutil.InboundDocument, "entry.example", "")
	exit := testutil.PublishNode(t, db, "exit", testutil.InboundDocument, "exit.example", "")
	version, err := app.Routing(ctx)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := app.SaveRouting(ctx, SaveRoutingRequest{ExpectedUpdatedAt: version.UpdatedAt, Tables: []RoutingTable{
		{Unit: UnitClient, Rest: entry}, {Unit: entry, Rest: exit},
	}}); err != nil {
		t.Fatal(err)
	}
	if err := db.DeleteNode(ctx, exit); err != nil {
		t.Fatal(err)
	}
	if err := app.SyncPool(ctx); err != nil {
		t.Fatal(err)
	}
	plan, err := app.NetworkPlan(ctx)
	if err != nil {
		t.Fatal(err)
	}
	steps := plan.input.trace(nil)
	if len(steps) != 2 || steps[0].Target != entry || steps[1].Target != TargetReject {
		t.Fatalf("trace after removing exit: %v", steps)
	}
	config, err := plan.Compose(entry, []byte(testutil.InboundDocument))
	if err != nil || !strings.Contains(string(config), `"action":"reject","inbound":["vless-in","sbp:network"]`) || strings.Contains(string(config), exit) {
		t.Fatalf("missing rejection of the managed default: %s, %v", config, err)
	}
}

func TestRoutingCleanupProtectsAnUnavailableHost(t *testing.T) {
	ctx := t.Context()
	db, app := newPoolTestApplication(t)
	id := testutil.PublishNode(t, db, "edge", testutil.InboundDocument, "edge.example", "")
	if err := app.SyncPool(ctx); err != nil {
		t.Fatal(err)
	}
	_, pool := poolSummary(t, app)
	entry := pool["edge · vless-in"].ID
	version, err := app.Routing(ctx)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := app.SaveRouting(ctx, SaveRoutingRequest{ExpectedUpdatedAt: version.UpdatedAt,
		Nodes: []string{entry}, Tables: []RoutingTable{{Unit: UnitClient, Rest: id}}}); err != nil {
		t.Fatal(err)
	}
	host := func(value string) {
		t.Helper()
		node, err := db.Node(ctx, id)
		if err != nil {
			t.Fatal(err)
		}
		node.Settings.PublicHost = value
		if _, err := db.SaveNodeSettings(ctx, id, node.Settings.Revision, node.Settings); err != nil {
			t.Fatal(err)
		}
		app.PoolInputsChanged(ctx)
	}
	host("")
	view, err := app.Routing(ctx)
	if err != nil || view.Tables[0].Rest != TargetReject || view.Unresolved == nil ||
		!slices.Equal(view.Unresolved.Unavailable, []string{id, entry}) || len(view.Unresolved.MissingNodes) != 0 ||
		len(view.Nodes) != 0 || !slices.Equal(view.Unresolved.Nodes, []string{entry}) {
		t.Fatalf("temporary loss: %+v, %v", view, err)
	}
	preview, err := app.PreviewSubscription(ctx, "sing-box", "https://panel.example")
	if err != nil || preview.NodeCount != 0 || strings.Contains(preview.Content, "edge.example") {
		t.Fatalf("unavailable entry published: %d, %v", preview.NodeCount, err)
	}
	// Saving an unrelated edit must not turn a temporary failure into a permanent rejection.
	saved, err := app.SaveRouting(ctx, SaveRoutingRequest{ExpectedUpdatedAt: view.UpdatedAt, Nodes: view.Unresolved.Nodes, Tables: view.Unresolved.Tables})
	if err != nil || saved.Tables[0].Rest != TargetReject {
		t.Fatalf("while unavailable: %+v, %v", saved, err)
	}
	host("back.example")
	if _, err := app.SaveRouting(ctx, SaveRoutingRequest{ExpectedUpdatedAt: saved.UpdatedAt,
		Tables: view.Tables, Cleanup: []string{id}}); !errors.Is(err, store.ErrSubscriptionPoolChanged) {
		t.Fatalf("stale cleanup: %v", err)
	}
	live, err := app.Routing(ctx)
	if err != nil || live.Unresolved != nil || live.Tables[0].Rest != id || !slices.Equal(live.Nodes, []string{entry}) {
		t.Fatalf("after recovery: %+v, %v", live, err)
	}
}

func TestNetworkPreservesImplicitAndExplicitRouting(t *testing.T) {
	for _, tc := range []struct {
		document, first, final string
	}{
		{`{}`, "sbp:direct", ""},
		{`{"outbounds":[]}`, "sbp:direct", ""},
		{`{"outbounds":[{"type":"direct","tag":"manual"}]}`, "manual", ""},
		{`{"outbounds":[{"type":"direct","tag":"one"},{"type":"direct","tag":"two"}],"route":{"final":"two"}}`, "one", "two"},
	} {
		composed, err := composeNetwork([]byte(tc.document), networkOverlay{outbounds: []any{
			map[string]any{"type": "socks", "tag": "sbp:exit", "server": "exit.example", "server_port": 1080},
		}})
		if err != nil {
			t.Fatal(err)
		}
		var got struct {
			Outbounds []struct{ Tag, Type string }
			Route     struct{ Final string }
		}
		if err := json.Unmarshal(composed, &got); err != nil {
			t.Fatal(err)
		}
		if len(got.Outbounds) < 2 || got.Outbounds[0].Tag != tc.first || got.Outbounds[0].Type != "direct" || got.Route.Final != tc.final {
			t.Errorf("changed default for %s: %s", tc.document, composed)
		}
		base, removed, err := StripNetwork(composed)
		if err != nil || !removed || strings.Contains(string(base), "sbp:") {
			t.Fatalf("strip: %s %v", base, err)
		}
	}
}

func TestNetworkResolvesOnlyGeneratedDials(t *testing.T) {
	base := []byte(`{"dns":{"servers":[{"type":"local","tag":"one"},{"type":"local","tag":"two"}],"final":"two"},"outbounds":[{"type":"direct","tag":"manual","domain_resolver":"one"}]}`)
	inbound := networkInboundValue(store.NetworkInbound{Protocol: networkVLESS, ServerName: "example.org", Port: 12345})
	overlay := networkOverlay{inbounds: []any{inbound}, outbounds: []any{
		map[string]any{"type": "vless", "tag": "sbp:exit", "server": "node.example", "server_port": 1080},
		map[string]any{"type": "socks", "tag": "sbp:ip", "server": "192.0.2.1", "server_port": 1080},
	}}
	composed, err := composeNetwork(base, overlay)
	if err != nil || strings.Count(string(composed), `"domain_resolver":"two"`) != 2 || strings.Count(string(composed), `"domain_resolver":"one"`) != 1 {
		t.Fatalf("generated resolver: %s %v", composed, err)
	}
}

func TestNetworkRequiresCompleteRulesWithinTheComposedLimit(t *testing.T) {
	ctx := t.Context()
	db, app := newPoolTestApplication(t)
	id := testutil.PublishNode(t, db, "entry", testutil.InboundDocument, "edge.example", "")
	current, err := app.Rules(ctx)
	if err != nil {
		t.Fatal(err)
	}
	const source = "geosite:openai"
	rules, err := app.SaveRules(ctx, SaveRulesRequest{ExpectedUpdatedAt: current.UpdatedAt, Sets: []RuleSet{
		{Name: "Deny", Icon: "layers", Lines: []RuleLine{{LineDomain, "blocked.example"}, {LineList, source}}},
	}})
	if err != nil {
		t.Fatal(err)
	}
	version, err := app.Routing(ctx)
	if err != nil {
		t.Fatal(err)
	}
	table := RoutingTable{Unit: id, Lines: []RoutingLine{{TargetReject, []string{rules.Sets[0].ID}}}, Rest: TargetDirect}
	save := func(unit, code string) {
		t.Helper()
		table.Unit = unit
		_, err := app.SaveRouting(ctx, SaveRoutingRequest{ExpectedUpdatedAt: version.UpdatedAt, Tables: []RoutingTable{table}})
		var policy *PolicyError
		if code == "" && err == nil {
			return
		}
		if !errors.As(err, &policy) || policy.Code != code {
			t.Fatalf("save %s: %v, want %q", unit, err, code)
		}
	}
	save(UnitClient, "rule_list_unavailable")
	save(id, "rule_list_unavailable")
	var large strings.Builder
	for i := range 15000 {
		fmt.Fprintf(&large, "DOMAIN,%d.%s.%s.%s.example\n", i, strings.Repeat("a", 55), strings.Repeat("b", 55), strings.Repeat("c", 55))
	}
	content := []byte(large.String())
	seed := func(data []byte, entries int) {
		t.Helper()
		if _, err := db.SaveRuleListContent(ctx, source, data, entries, time.Now(), time.Now().Add(time.Hour)); err != nil {
			t.Fatal(err)
		}
	}
	seed(content, 15000)
	save(id, "network_configuration_too_large")
	seed([]byte("DOMAIN,old.example\n"), 1)
	save(id, "")
	if err := app.preflightRuleList(ctx, source, content); !errors.Is(err, ErrNetworkConfigurationTooLarge) {
		t.Fatalf("oversized refresh: %v", err)
	}
	rules.Sets[0].Lines = append(rules.Sets[0].Lines, RuleLine{LineList, "geosite:empty"})
	var policy *PolicyError
	if _, err := app.SaveRules(ctx, SaveRulesRequest{ExpectedUpdatedAt: rules.UpdatedAt, Sets: rules.Sets}); !errors.As(err, &policy) || policy.Code != "rule_list_unavailable" {
		t.Fatalf("replacing active rule set: %v", err)
	}
	composed, err := app.ComposeNetwork(ctx, id, []byte(testutil.InboundDocument))
	if err != nil || !strings.Contains(string(composed), "old.example") {
		t.Fatalf("previous policy lost: %s %v", composed, err)
	}
}

func TestMissingAddressNeverRemovesARestriction(t *testing.T) {
	ctx := t.Context()
	db, app := newPoolTestApplication(t)
	id := testutil.PublishNode(t, db, "entry", testutil.InboundDocument, "", "203.0.113.1")
	v, err := app.Routing(ctx)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := app.SaveRouting(ctx, SaveRoutingRequest{ExpectedUpdatedAt: v.UpdatedAt, Tables: []RoutingTable{{Unit: id, Rest: TargetReject}}}); err != nil {
		t.Fatal(err)
	}
	node, err := db.Node(ctx, id)
	if err != nil {
		t.Fatal(err)
	}
	for _, ip := range []string{"", "203.0.113.2"} {
		node.Report.PublicIP = ip
		if _, err := db.RecordNodeStateReport(ctx, id, "session_entry", []byte{}, node.Report, time.Now()); err != nil {
			t.Fatal(err)
		}
		if err := app.SyncPool(ctx); err != nil {
			t.Fatal(err)
		}
		cfg, err := app.ComposeNetwork(ctx, id, []byte(testutil.InboundDocument))
		if ip == "" {
			if !errors.Is(err, ErrNetworkNodeUnavailable) || cfg != nil {
				t.Fatalf("address loss stripped restriction: %s %v", cfg, err)
			}
		} else if err != nil || !strings.Contains(string(cfg), `"action":"reject"`) {
			t.Fatalf("lost restriction: %s %v", cfg, err)
		}
	}
}

func TestLocalProxyRequiresExplicitPortMapping(t *testing.T) {
	ctx := t.Context()
	db, app := newPoolTestApplication(t)
	document := strings.Replace(testutil.InboundDocument, `"listen":"::"`, `"listen":"127.0.0.1"`, 1)
	id := testutil.PublishNode(t, db, "private", document, "proxy.example", "")
	for _, external := range []int{0, 8443, 443, 0} {
		node, err := db.Node(ctx, id)
		if err != nil {
			t.Fatal(err)
		}
		node.Settings.PublicPorts = map[int]int{}
		if external != 0 {
			node.Settings.PublicPorts[443] = external
		}
		if _, err := db.SaveNodeSettings(ctx, id, node.Settings.Revision, node.Settings); err != nil {
			t.Fatal(err)
		}
		if err := app.SyncPool(ctx); err != nil {
			t.Fatal(err)
		}
		pool, err := db.SubscriptionPool(ctx)
		if err != nil {
			t.Fatal(err)
		}
		if external == 0 {
			if len(pool) != 0 {
				t.Fatal("loopback was published")
			}
		} else if len(pool) != 1 || !strings.Contains(string(pool[0].Outbound), fmt.Sprintf(`"server_port":%d`, external)) {
			t.Fatalf("wrong forwarding port %d", external)
		}
	}
}

func TestLostClientEntryDoesNotEraseItsSavedRouteOrStopRelaying(t *testing.T) {
	previous := routingDocument{Tables: []RoutingTable{
		{Unit: UnitClient, Rest: "entry"},
		{Unit: "other", Rest: "entry"},
		{Unit: "entry", Rest: TargetReject},
	}}
	world := routingWorld{
		fleet:     map[string]bool{"entry": true, "other": true, "new": true},
		relayOnly: map[string]bool{"entry": true, "new": true},
	}
	effective := previous.resolve(world, time.Now())
	r := newRouter(effective.document(), world)
	if r.table(UnitClient).Rest != TargetReject || r.table("other").Rest != "entry" || r.table("entry").Rest != TargetReject {
		t.Fatal("loss of the client entry must not affect inter-node forwarding")
	}
	refs := previous.references(world, nil)
	if refs == nil || len(refs.Unavailable) != 0 || refs.Tables[0].Rest != "entry" {
		t.Fatal("original client target must remain editable")
	}
	allowed, err := previous.editWorld(world, nil, previous)
	if err != nil || allowed.relayOnly["entry"] || !allowed.relayOnly["new"] || !world.relayOnly["entry"] {
		t.Fatal("only the existing entry may be preserved on save", err)
	}
}

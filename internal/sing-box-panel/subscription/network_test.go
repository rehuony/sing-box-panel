// SPDX-License-Identifier: GPL-3.0-or-later

package subscription

import (
	"encoding/json"
	"errors"
	"path/filepath"
	"strings"
	"testing"

	"github.com/rehuony/sing-box-panel/internal/configuration"
	"github.com/rehuony/sing-box-panel/internal/sing-box-panel/schema"
	"github.com/rehuony/sing-box-panel/internal/sing-box-panel/store"
	"github.com/rehuony/sing-box-panel/internal/sing-box-panel/testutil"
)

// TestNetworkSendsEachSetOutOfItsNode routes an entry's rule sets out of
// itself, another fleet node and an imported node, gives the fleet node a
// network inbound, and follows an exception.
func TestNetworkSendsEachSetOutOfItsNode(t *testing.T) {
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
	var entryInbound, imported string
	for _, node := range pool.Items {
		switch {
		case node.Origin.NodeID == entry:
			entryInbound = node.ID
		case node.Origin.Kind != originInbound:
			imported = node.ID
		}
	}
	profile, err := app.SubscriptionProfile(ctx)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := app.SaveSubscriptionProfile(ctx, SaveSubscriptionProfileRequest{Name: "network", Entries: []string{entryInbound},
		EntrySelection: "auto", UpdateHours: 24, DirectDNS: "alidns", ExpectedUpdatedAt: profile.UpdatedAt}); err != nil {
		t.Fatal(err)
	}
	set := func(name, value string, target RuleTarget) RuleSet {
		return RuleSet{Name: name, Icon: "layers", Lines: []RuleLine{{LineDomainSuffix, value}}, Target: target}
	}
	current, err := app.Rules(ctx)
	if err != nil {
		t.Fatal(err)
	}
	rules, err := app.SaveRules(ctx, SaveRulesRequest{Sets: []RuleSet{
		set("Ads", "ads.example", RuleTarget{Kind: TargetBlock}),
		set("Local", "local.example", RuleTarget{Kind: TargetAuto}),
		set("Video", "video.example", RuleTarget{Kind: TargetNode, NodeID: exit}),
		set("Chat", "chat.example", RuleTarget{Kind: TargetNode, NodeID: imported}),
	}, Final: RuleTarget{Kind: TargetAuto}, ExpectedUpdatedAt: current.UpdatedAt})
	if err != nil {
		t.Fatal(err)
	}

	network, err := app.Network(ctx)
	if err != nil {
		t.Fatal(err)
	}
	kinds := []string{}
	for _, route := range network.Entries[0].Routes {
		kinds = append(kinds, route.Kind+":"+route.NodeID)
	}
	if len(network.Entries) != 1 || network.Entries[0].NodeID != entry || strings.Join(network.Entries[0].InboundTags, ",") != "vless-in" ||
		strings.Join(kinds, " ") != "client: self: node:"+exit+" node:"+imported+" self:" {
		t.Fatalf("entries = %+v", network.Entries)
	}
	if len(network.Inbounds) != 1 || network.Inbounds[0].NodeID != exit || network.Inbounds[0].Host != "us.example" || !network.Inbounds[0].InUse ||
		network.Inbounds[0].Port < networkPortFirst {
		t.Fatalf("inbounds = %+v", network.Inbounds)
	}
	inbound, err := db.NetworkInbound(ctx, exit)
	if err != nil {
		t.Fatal(err)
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
	root := compose(entry)
	route := root["route"].(map[string]any)
	setTag := func(index int) string { return networkTagPrefix + "set:" + rules.Sets[index].ID }
	for _, want := range []string{
		`{"action":"sniff","inbound":["vless-in"]}`,
		`{"action":"route","mode":"and","outbound":"sbp:` + exit + `","rules":[{"inbound":["vless-in"],"rule_set":["` + setTag(2) + `"]},{"invert":true,"rule_set":["` + setTag(1) + `"]}],"type":"logical"}`,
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
	if sets := encoded(route["rule_set"]); strings.Contains(sets, setTag(0)) || !strings.Contains(sets, `"domain_suffix":["video.example"]`) {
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

	// Traffic that leaves at the entry itself needs no link to the exit.
	rules.Sets[2].Exceptions = []RuleException{{EntryNodeID: entry, Target: RuleTarget{Kind: TargetAuto}}}
	if _, err := app.SaveRules(ctx, SaveRulesRequest{Sets: rules.Sets, Final: rules.Final, ExpectedUpdatedAt: rules.UpdatedAt}); err != nil {
		t.Fatal(err)
	}
	if network, err = app.Network(ctx); err != nil || network.Inbounds[0].InUse || network.Entries[0].Routes[2].Kind != RouteSelf {
		t.Fatalf("after the exception: %+v, %v", network, err)
	}
	if strings.Contains(encoded(compose(entry)), "sbp:"+exit) || strings.Contains(encoded(compose(exit)), networkTagPrefix) {
		t.Fatal("an unused link stayed in the configurations")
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

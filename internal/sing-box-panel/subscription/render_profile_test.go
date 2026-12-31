// SPDX-License-Identifier: GPL-3.0-or-later

package subscription

import (
	"encoding/json"
	"slices"
	"strings"
	"testing"

	"go.yaml.in/yaml/v3"
)

// testRenderNodes reads content as a sing-box source and returns its nodes
// as the pool holds them, named by their names in the source.
func testRenderNodes(t *testing.T, sourceID, content string) []RenderNode {
	t.Helper()
	reading, err := ReadSource([]byte(content), SourceFormatSingBox, SourceFilter{})
	if err != nil {
		t.Fatal(err)
	}
	nodes := []RenderNode{}
	for _, item := range reading.Kept() {
		outbound, err := json.Marshal(item.Outbound)
		if err != nil {
			t.Fatal(err)
		}
		nodes = append(nodes, RenderNode{
			ID: poolNodeID(originSource, sourceID, item.OriginKey), Name: item.Name, Protocol: item.Protocol,
			SourceID: sourceID, OriginName: item.Name, Outbound: outbound,
		})
	}
	return nodes
}

// testProfilePool is two fleet entries and two imported nodes.
func testProfilePool(t *testing.T) []RenderNode {
	t.Helper()
	nodes := testRenderNodes(t, "fleet", `{"outbounds":[
		{"type":"socks","tag":"Tokyo","server":"tokyo.example","server_port":1080},
		{"type":"socks","tag":"Osaka","server":"osaka.example","server_port":1080}]}`)
	for index := range nodes {
		nodes[index].FleetNodeID, nodes[index].SourceID = "node-"+nodes[index].Name, ""
	}
	return append(nodes, testRenderNodes(t, "imported", `{"outbounds":[
		{"type":"socks","tag":"US","server":"us.example","server_port":1080},
		{"type":"socks","tag":"UK","server":"uk.example","server_port":1080}]}`)...)
}

// testProfileInput rejects ads, sends AI to a group of the imported nodes,
// keeps home addresses direct, and sends the rest to a group of the fleet
// nodes, which also takes a line the client need not write.
func testProfileInput(nodes []RenderNode) ProfileInput {
	return ProfileInput{
		DirectDNS: "alidns", LANDirect: true, BlockSTUN: true,
		Sets: []RuleSet{
			{ID: "ads", Name: "Ads", Icon: "shield", Lines: []RuleLine{{LineDomainSuffix, "ads.example"}, {LineDomainSuffix, "track.example"}}},
			{ID: "ai", Name: "AI, chat", Icon: "sparkles", Lines: []RuleLine{{LineList, "geosite:openai"}, {LineDomainKeyword, "openai"}}},
			{ID: "home", Name: "Home", Icon: "house", Lines: []RuleLine{{LineIPCIDR, "10.1.0.0/16"}}},
			{ID: "late", Name: "Late", Icon: "layers", Lines: []RuleLine{{LineDomain, "late.example"}}},
		},
		Groups: []RoutingGroup{
			{ID: "group_exits", Name: "Exits", Kind: GroupImported, Mode: GroupURLTest, Members: []string{nodes[2].ID, nodes[3].ID}},
			{ID: "group_entry", Name: "Entry", Kind: GroupFleet, Mode: GroupURLTest, Members: []string{"node-Tokyo", "node-Osaka"}},
		},
		Table: RoutingTable{Unit: UnitClient, Lines: []RoutingLine{
			{TargetReject, []string{"ads"}}, {"group_exits", []string{"ai"}}, {TargetDirect, []string{"home"}}, {"group_entry", []string{"late"}},
		}, Rest: "group_entry"},
		NodeNames: map[string]string{"node-Tokyo": "Tokyo", "node-Osaka": "Osaka"},
		RuleBase:  "https://panel.example/sub/KEY/rules/",
	}
}

// TestProfileRoutesEveryClientByItsTable renders the client's table for each
// client: each group it names, a set with a list as a rule set the client
// downloads from the panel, other sets as rules, and no line after the last
// one that sends traffic elsewhere than the rest.
func TestProfileRoutesEveryClientByItsTable(t *testing.T) {
	nodes := testProfilePool(t)
	input := testProfileInput(nodes)
	input.Groups[0].Mode = GroupSelect
	input.Groups[0].Members = []string{TargetReject, nodes[2].ID, TargetDirect, nodes[3].ID}

	result, err := RenderProfile(nodes, RenderFormatSingBox, input)
	if err != nil {
		t.Fatal(err)
	}
	var singBox struct {
		Outbounds []map[string]any `json:"outbounds"`
		Route     struct {
			Rules   []map[string]any `json:"rules"`
			RuleSet []map[string]any `json:"rule_set"`
			Final   string           `json:"final"`
		} `json:"route"`
	}
	if err := json.Unmarshal(result.Content, &singBox); err != nil {
		t.Fatal(err)
	}
	groups := map[string][]any{}
	block := false
	for _, outbound := range singBox.Outbounds {
		switch outbound["type"] {
		case "block":
			block = outbound["tag"] == "REJECT"
		case "urltest", "selector":
			groups[outbound["tag"].(string)] = outbound["outbounds"].([]any)
		}
	}
	if !block || len(groups) != 2 || len(groups["Entry"]) != 2 || !slices.Equal(groups["Exits"], []any{"REJECT", "US", "direct", "UK"}) || singBox.Route.Final != "Entry" {
		t.Fatalf("sing-box groups = %v, final %q", groups, singBox.Route.Final)
	}
	if len(singBox.Route.RuleSet) != 1 || singBox.Route.RuleSet[0]["download_detour"] != "direct" || singBox.Route.RuleSet[0]["http_client"] != nil ||
		singBox.Route.RuleSet[0]["url"] != "https://panel.example/sub/KEY/rules/ai.json" || singBox.Route.RuleSet[0]["format"] != "source" {
		t.Fatalf("sing-box rule sets = %v", singBox.Route.RuleSet)
	}
	rules, _ := json.Marshal(singBox.Route.Rules)
	for _, want := range []string{
		`{"action":"reject","domain_suffix":["ads.example","track.example"]}`,
		`{"action":"route","outbound":"Exits","rule_set":["AI  chat"]}`,
		`{"action":"route","ip_cidr":["10.1.0.0/16"],"outbound":"direct"}`,
		`{"action":"reject","protocol":["stun"]}`,
	} {
		if !strings.Contains(string(rules), want) {
			t.Errorf("sing-box rules lack %s: %s", want, rules)
		}
	}
	if strings.Contains(string(rules), "late.example") {
		t.Errorf("sing-box wrote a set the rest of the traffic takes anyway: %s", rules)
	}
	if result.NodeCount != 4 || !result.Carries(nodes[1].ID) || !result.Carries(nodes[3].ID) {
		t.Fatalf("sing-box carries %d nodes", result.NodeCount)
	}

	result, err = RenderProfile(nodes, RenderFormatMihomo, input)
	if err != nil {
		t.Fatal(err)
	}
	var mihomo struct {
		Groups    []map[string]any          `yaml:"proxy-groups"`
		Providers map[string]map[string]any `yaml:"rule-providers"`
		Rules     []string                  `yaml:"rules"`
	}
	if err := yaml.Unmarshal(result.Content, &mihomo); err != nil {
		t.Fatal(err)
	}
	if len(mihomo.Groups) != 2 || mihomo.Groups[0]["name"] != "Exits" || mihomo.Groups[1]["type"] != "url-test" ||
		!slices.Equal(mihomo.Groups[0]["proxies"].([]any), []any{"REJECT", "US", "DIRECT", "UK"}) {
		t.Fatalf("mihomo groups = %v", mihomo.Groups)
	}
	if provider := mihomo.Providers["AI  chat"]; provider["behavior"] != "classical" || provider["url"] != "https://panel.example/sub/KEY/rules/ai.list" {
		t.Fatalf("mihomo providers = %v", mihomo.Providers)
	}
	for _, want := range []string{"DOMAIN-SUFFIX,ads.example,REJECT", "RULE-SET,AI  chat,Exits,no-resolve", "IP-CIDR,10.1.0.0/16,DIRECT,no-resolve",
		"IP-CIDR,192.168.0.0/16,DIRECT,no-resolve", "MATCH,Entry"} {
		if !slices.Contains(mihomo.Rules, want) {
			t.Errorf("mihomo rules lack %s: %v", want, mihomo.Rules)
		}
	}

	result, err = RenderProfile(nodes, RenderFormatLoon, input)
	if err != nil {
		t.Fatal(err)
	}
	loon := string(result.Content)
	for _, want := range []string{"Entry = url-test,", "Exits = select,REJECT,US,DIRECT,UK", "https://panel.example/sub/KEY/rules/ai.list,policy=Exits,tag=AI  chat,enabled=true",
		"DOMAIN-KEYWORD", "FINAL,Entry", "disable-stun = true", "bypass-tun = "} {
		if want == "DOMAIN-KEYWORD" {
			if strings.Contains(loon, want) {
				t.Error("Loon wrote a list set's own line beside its remote rule")
			}
			continue
		}
		if !strings.Contains(loon, want) {
			t.Errorf("Loon lacks %q:\n%s", want, loon)
		}
	}
}

// TestProfileChoicesShapeEachClient follows a group's mode, a fleet node
// with one inbound, and the configuration's DNS, local address and STUN
// choices.
func TestProfileChoicesShapeEachClient(t *testing.T) {
	nodes := testProfilePool(t)
	input := testProfileInput(nodes)
	input.DirectDNS, input.LANDirect, input.BlockSTUN = "system", false, false
	input.Nodes = []string{"group_speed"}
	input.Groups = []RoutingGroup{
		{ID: "group_entry", Name: "Entry", Kind: GroupFleet, Mode: GroupSelect, Members: []string{"node-Osaka"}},
		{ID: "group_speed", Name: "Speed", Kind: GroupImported, Mode: GroupURLTest, Members: []string{nodes[2].ID}},
	}
	input.Table = RoutingTable{Unit: UnitClient, Lines: []RoutingLine{{"node-Tokyo", []string{"ai"}}}, Rest: "group_entry"}

	result, err := RenderProfile(nodes, RenderFormatSingBox, input)
	if err != nil {
		t.Fatal(err)
	}
	content := string(result.Content)
	if !strings.Contains(content, `"type": "local"`) || strings.Contains(content, "stun") || strings.Contains(content, "ip_is_private") ||
		!strings.Contains(content, `"type": "selector"`) || !strings.Contains(content, `"outbound": "Tokyo"`) {
		t.Fatalf("sing-box ignored the choices:\n%s", content)
	}
	result, err = RenderProfile(nodes, RenderFormatMihomo, input)
	if err != nil {
		t.Fatal(err)
	}
	var mihomo struct {
		DNS    map[string]any   `yaml:"dns"`
		Groups []map[string]any `yaml:"proxy-groups"`
		Rules  []string         `yaml:"rules"`
	}
	if err := yaml.Unmarshal(result.Content, &mihomo); err != nil {
		t.Fatal(err)
	}
	if direct, _ := mihomo.DNS["direct-nameserver"].([]any); len(direct) != 1 || direct[0] != "system" {
		t.Fatalf("mihomo direct DNS = %v", mihomo.DNS["direct-nameserver"])
	}
	if len(mihomo.Groups) != 2 || mihomo.Groups[0]["type"] != "select" || len(mihomo.Groups[0]["proxies"].([]any)) != 1 ||
		mihomo.Groups[1]["name"] != "Speed" || mihomo.Groups[1]["type"] != "url-test" || strings.Contains(strings.Join(mihomo.Rules, "\n"), "192.168.0.0/16") {
		t.Fatalf("mihomo = %v, %v", mihomo.Groups, mihomo.Rules)
	}
	result, err = RenderProfile(nodes, RenderFormatLoon, input)
	if err != nil {
		t.Fatal(err)
	}
	loon := string(result.Content)
	if !strings.Contains(loon, "dns-server = system") || strings.Contains(loon, "doh-server") || !strings.Contains(loon, "disable-stun = false") || strings.Contains(loon, "bypass-tun") {
		t.Fatalf("Loon ignored the choices:\n%s", loon)
	}
}

func TestPreviewDiagnosticsFollowSelectedNodeIdentity(t *testing.T) {
	bad := testRenderNodes(t, "bad-source", `{"outbounds":[{"type":"anytls","tag":"Shared","server":"sensitive.example","server_port":443,"password":"secret-value","tls":{"enabled":true,"fragment":true}}]}`)
	good := testRenderNodes(t, "good-source", `{"outbounds":[{"type":"socks","tag":"Shared","server":"good.example","server_port":1080}]}`)
	excluded := testRenderNodes(t, "excluded-source", `{"outbounds":[{"type":"anytls","tag":"Excluded","server":"excluded.example","server_port":443,"password":"secret","tls":{"enabled":true,"fragment":true}}]}`)
	good[0].Name = "Shared 2"
	badID, goodID := bad[0].ID, good[0].ID
	for _, nodes := range [][]RenderNode{{excluded[0], good[0], bad[0]}, {excluded[0], bad[0], good[0]}} {
		input := ProfileInput{DirectDNS: "alidns", Table: RoutingTable{Unit: UnitClient, Rest: "group_shared"},
			Groups: []RoutingGroup{{ID: "group_shared", Name: "Shared group", Kind: GroupImported, Mode: GroupSelect, Members: []string{goodID, badID}}}}
		result, err := RenderProfile(nodes, RenderFormatLoon, input)
		if err != nil || result.NodeCount != 1 || len(result.PreviewDiagnostics) != 1 {
			t.Fatalf("render: %v, %+v", err, result.PreviewDiagnostics)
		}
		issue := result.PreviewDiagnostics[0]
		position := 0
		if nodes[1].ID == goodID {
			position = 1
		}
		if issue.NodeID != badID || issue.NodeName != "Shared" || issue.NodeType != "anytls" || issue.Reason != "unsupported_tls_option" || !strings.HasSuffix(issue.FieldPath, ".tls.fragment") || issue.ItemIndex != position {
			t.Fatalf("diagnostic points to wrong node: %+v", issue)
		}
		public, _ := json.Marshal(result.Diagnostics)
		preview, _ := json.Marshal(result.PreviewDiagnostics)
		for _, value := range []string{"sensitive.example", "secret-value"} {
			if strings.Contains(string(public), value) || strings.Contains(string(preview), value) {
				t.Fatal("diagnostic reflected a configuration value")
			}
		}
		if strings.Contains(string(public), "Shared") || strings.Contains(string(public), badID) {
			t.Fatal("public diagnostics included preview identity")
		}
	}
}

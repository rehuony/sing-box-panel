// SPDX-License-Identifier: GPL-3.0-or-later

package subscription

import (
	"errors"
	"slices"
	"strings"
	"testing"
)

// TestRuleListsReadEveryCommonForm reads the forms rule lists come in into
// the same matches, and writes them for each client.
func TestRuleListsReadEveryCommonForm(t *testing.T) {
	want := []RuleLine{{LineDomainSuffix, "example.com"}, {LineDomain, "exact.example"}, {LineDomainKeyword, "track"}, {LineIPCIDR, "10.0.0.0/8"}, {LineIPCIDR, "2001:db8::/32"}}
	for name, content := range map[string]string{
		"classical": "# comment\nDOMAIN-SUFFIX,example.com\nDOMAIN,exact.example,extended\nDOMAIN-KEYWORD,track\nPROCESS-NAME,app\nIP-CIDR,10.0.0.0/8,no-resolve\nIP-CIDR6,2001:db8::/32",
		"mihomo":    "+.example.com\nexact.example\nkeyword:track\n10.0.0.0/8\n2001:db8::/32\n",
		"v2ray":     "domain:example.com @cn\nfull:exact.example\nkeyword:track\nregexp:^ad\\.\n10.0.0.0/8\n2001:db8::/32",
		"yaml":      "payload:\n  - '+.example.com'\n  - 'exact.example'\n  - 'DOMAIN-KEYWORD,track'\n  - '10.0.0.0/8'\n  - '2001:db8::/32'\n",
		"sing-box": `{"version":3,"rules":[{"domain_suffix":["example.com"],"domain":"exact.example","domain_keyword":["track"]},
			{"ip_cidr":["10.0.0.0/8","2001:db8::/32"]},{"domain":["port.example"],"port":[443]},{"domain":["mixed.example"],"ip_cidr":["1.1.1.1/32"]}]}`,
	} {
		lines, err := parseRuleList([]byte(content))
		if err != nil {
			t.Fatalf("%s: %v", name, err)
		}
		slices.SortFunc(lines, compareRuleLines)
		sorted := slices.Clone(want)
		slices.SortFunc(sorted, compareRuleLines)
		if !slices.Equal(lines, sorted) {
			t.Errorf("%s = %v", name, lines)
		}
	}
	for content, wantErr := range map[string]error{"SRS\x01\x02": ErrRuleListFormat, "# nothing here\n": ErrRuleListEmpty} {
		if _, err := parseRuleList([]byte(content)); !errors.Is(err, wantErr) {
			t.Errorf("parse %q = %v, want %v", content, err, wantErr)
		}
	}
	if got := string(encodeRuleList(want)); got != "DOMAIN-SUFFIX,example.com\nDOMAIN,exact.example\nDOMAIN-KEYWORD,track\nIP-CIDR,10.0.0.0/8,no-resolve\nIP-CIDR6,2001:db8::/32,no-resolve\n" {
		t.Errorf("classical = %q", got)
	}
	if got := string(singBoxRuleList(want)); got != `{"rules":[{"domain":["exact.example"],"domain_keyword":["track"],"domain_suffix":["example.com"]},{"ip_cidr":["10.0.0.0/8","2001:db8::/32"]}],"version":3}`+"\n" {
		t.Errorf("sing-box = %s", got)
	}
}

func compareRuleLines(a, b RuleLine) int {
	return strings.Compare(a.Kind+" "+a.Value, b.Kind+" "+b.Value)
}

// TestRulesNormalizeAndRefuseWhatNoClientTakes normalizes what it can and
// refuses lines a client could not read.
func TestRulesNormalizeAndRefuseWhatNoClientTakes(t *testing.T) {
	sets, sources, err := prepareRules([]RuleSet{{Name: "Mixed", Icon: "layers", Lines: []RuleLine{
		{LineDomainSuffix, ".Example.COM"}, {LineIPCIDR, "192.0.2.7"}, {LineList, "geosite:OpenAI"}, {LineList, "https://lists.example/a.list"},
	}, Target: RuleTarget{Kind: TargetAuto}}}, RuleTarget{Kind: TargetDirect})
	if err != nil {
		t.Fatal(err)
	}
	if want := []RuleLine{{LineDomainSuffix, "example.com"}, {LineIPCIDR, "192.0.2.7/32"}, {LineList, "geosite:openai"}, {LineList, "https://lists.example/a.list"}}; !slices.Equal(sets[0].Lines, want) {
		t.Fatalf("lines = %v", sets[0].Lines)
	}
	if !slices.Equal(sources, []string{"geosite:openai", "https://lists.example/a.list"}) || ruleListURL(sources[0]) != "https://raw.githubusercontent.com/MetaCubeX/meta-rules-dat/meta/geo/geosite/openai.list" {
		t.Fatalf("sources = %v", sources)
	}
	for _, bad := range []RuleSet{
		{Name: "a", Icon: "layers", Lines: []RuleLine{{LineDomain, "a,b"}}, Target: RuleTarget{Kind: TargetAuto}},
		{Name: "a", Icon: "layers", Lines: []RuleLine{{LineList, "ftp://lists.example/a"}}, Target: RuleTarget{Kind: TargetAuto}},
		{Name: "a", Icon: "layers", Lines: []RuleLine{{LineDomain, "a.example"}, {LineDomain, "A.example"}}, Target: RuleTarget{Kind: TargetAuto}},
		{Name: "a", Icon: "layers", Target: RuleTarget{Kind: TargetNode, NodeID: "sn_a", BackupNodeID: "sn_a"}},
		{Name: "a", Icon: "Bad Icon", Target: RuleTarget{Kind: TargetAuto}},
	} {
		if _, _, err := prepareRules([]RuleSet{bad}, RuleTarget{Kind: TargetAuto}); !errors.Is(err, ErrInvalidSubscription) {
			t.Errorf("accepted %+v: %v", bad, err)
		}
	}
}

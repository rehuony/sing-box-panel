// SPDX-License-Identifier: GPL-3.0-or-later

package subscription

import (
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"strings"
)

// RenderNode is a pool node as a subscription renders it.
type RenderNode struct {
	ID string
	// FleetNodeID is the fleet node whose inbound it is, empty for a node of
	// a source.
	FleetNodeID string
	// Name is the node's display name.
	Name     string
	Protocol string
	// SourceID and OriginName let a source node's detour name another node
	// of its source.
	SourceID   string
	OriginName string
	// Outbound is the node's sing-box outbound without its tag.
	Outbound json.RawMessage
}

// ProfileInput is what a subscription routes by: the configuration's
// choices, the rule list, where clients download rule sets, and the names
// the clients show for the groups the panel makes.
type ProfileInput struct {
	EntrySelection string `json:"entry_selection"`
	DirectDNS      string `json:"direct_dns"`
	LANDirect      bool   `json:"lan_direct"`
	BlockSTUN      bool   `json:"block_stun"`
	// Entries are the pool nodes clients enter at; none means every fleet
	// node, or every node without fleet nodes.
	Entries []string   `json:"entries"`
	Sets    []RuleSet  `json:"sets"`
	Final   RuleTarget `json:"final"`
	// RuleBase is the URL a rule set's ID and its extension follow to name
	// where clients download its matches.
	RuleBase string `json:"rule_base"`
	// EntryName names the entry group and RestName the group of the rest of
	// the traffic when it has a backup.
	EntryName string `json:"entry_name"`
	RestName  string `json:"rest_name"`
}

// ruleFileExtension is the extension of a rule set file a client reads.
func ruleFileExtension(format RenderFormat) string {
	if format == RenderFormatSingBox {
		return ".json"
	}
	return ".list"
}

// defaultHealthCheck is how a group tests its nodes.
var defaultHealthCheck = struct {
	url                 string
	interval, tolerance int
}{"https://www.gstatic.com/generate_204", 300, 50}

// RenderProfile renders a subscription for a client from the pool, in pool
// order. It publishes only the nodes the entries, rule sets and the rest of
// the traffic name. It performs no I/O; a target whose node the client
// cannot take blocks rather than silently taking another path.
func RenderProfile(nodes []RenderNode, format RenderFormat, input ProfileInput) (RenderResult, error) {
	if format != RenderFormatSingBox && format != RenderFormatMihomo && format != RenderFormatLoon {
		return RenderResult{}, policyError("client", "unsupported_client")
	}
	if len(nodes) > MaximumNodes {
		return RenderResult{}, policyError("pool", "too_many_nodes")
	}
	template, err := profileTemplate(format, input)
	if err != nil {
		return RenderResult{}, err
	}
	b := profileBuilder{format: format, used: map[string]bool{"direct": true, "DIRECT": true, "REJECT": true, "GLOBAL": true, "PROXY": true},
		tags: map[string]bool{}, seen: map[RuleLine]bool{}, providers: map[string]any{}, sets: []any{}, rules: []any{}}
	entries := entryNodes(nodes, input.Entries)
	published := map[string]bool{}
	for _, id := range entries {
		published[id] = true
	}
	// Group names come first, so a node never takes one.
	entryName := b.claim(input.EntryName, "Entry")
	backupNames := make([]string, len(input.Sets))
	for index, set := range input.Sets {
		published[set.Target.NodeID], published[set.Target.BackupNodeID] = true, true
		if set.Target.BackupNodeID != "" {
			backupNames[index] = b.claim(set.Name, "Rules")
		}
	}
	published[input.Final.NodeID], published[input.Final.BackupNodeID] = true, true
	restName := ""
	if input.Final.BackupNodeID != "" {
		restName = b.claim(input.RestName, "Rest")
	}
	values, ids, skipped, err := prepareNodes(nodes, format, published, b.used)
	if err != nil {
		return RenderResult{}, err
	}
	native, endpoints, loonNodes, diagnostics, err := convertNodes(format, values, skipped)
	if err != nil {
		return RenderResult{}, err
	}
	nameKey := "tag"
	if format == RenderFormatMihomo {
		nameKey = "name"
	}
	survivors := map[string]bool{}
	for _, node := range append(append([]map[string]any{}, native...), endpoints...) {
		survivors[node[nameKey].(string)] = true
	}
	for _, node := range loonNodes {
		survivors[node.name] = true
	}
	b.names = map[string]string{}
	for id, name := range ids {
		if survivors[name] {
			b.names[id] = name
		}
	}

	entryType := "url-test"
	if input.EntrySelection == "manual" {
		entryType = "select"
	}
	entryMembers := []string{}
	for _, id := range entries {
		if name := b.names[id]; name != "" {
			entryMembers = append(entryMembers, name)
		}
	}
	b.entry = b.group(entryName, entryType, entryMembers)
	b.rules = append(b.rules, leadingRules(format, input)...)
	for index, set := range input.Sets {
		b.addSet(set, b.exit(set.Target, backupNames[index]), input.RuleBase)
	}
	final := b.exit(input.Final, restName)

	generated := map[string]any{}
	switch format {
	case RenderFormatSingBox:
		outbounds := append([]map[string]any{}, native...)
		outbounds = append(outbounds, map[string]any{"type": "direct", "tag": "direct"})
		outbounds = append(outbounds, b.groups...)
		if final == "REJECT" {
			b.rules = append(b.rules, map[string]any{"action": "reject"})
			final = "direct"
		}
		generated["outbounds"] = outbounds
		if len(endpoints) > 0 {
			generated["endpoints"] = endpoints
		}
		generated["route"] = map[string]any{"rules": b.rules, "rule_set": b.sets, "final": final}
	case RenderFormatMihomo:
		b.rules = append(b.rules, "MATCH,"+final)
		generated = map[string]any{"proxies": native, "proxy-groups": b.groups, "rule-providers": b.providers, "rules": b.rules}
	}
	var content []byte
	if format == RenderFormatLoon {
		content = renderLoonProfile(template.loon, loonNodes, b.groups, b.rules, b.loonRemote, final)
	} else if content, err = template.render(format, generated); err != nil {
		return RenderResult{}, err
	}
	if len(content) > MaximumDocumentBytes {
		return RenderResult{}, policyError("pool", "output_too_large")
	}
	media := "application/json"
	if format == RenderFormatMihomo {
		media = "application/yaml; charset=utf-8"
	} else if format == RenderFormatLoon {
		media = "text/plain; charset=utf-8"
	}
	carried := make(map[string]bool, len(b.names))
	for id := range b.names {
		carried[id] = true
	}
	return RenderResult{Format: format, MediaType: media, Content: content, NodeCount: len(native) + len(endpoints) + len(loonNodes),
		Diagnostics: diagnostics, PreviewDiagnostics: previewDiagnostics(diagnostics, append(append([]outbound{}, values...), skipped...)), carried: carried}, nil
}

// entryNodes returns the pool nodes clients enter at: the chosen ones the
// pool holds, or every fleet node when none is chosen, or every node when
// the pool holds no fleet node.
func entryNodes(nodes []RenderNode, chosen []string) []string {
	held := map[string]bool{}
	fleet, all := []string{}, []string{}
	for _, node := range nodes {
		held[node.ID] = true
		all = append(all, node.ID)
		if node.FleetNodeID != "" {
			fleet = append(fleet, node.ID)
		}
	}
	entries := []string{}
	for _, id := range chosen {
		if held[id] {
			entries = append(entries, id)
		}
	}
	switch {
	case len(chosen) > 0:
		return entries
	case len(fleet) > 0:
		return fleet
	}
	return all
}

// prepareNodes returns the outbounds of the published nodes, the names they
// publish under, and the nodes it leaves out because the client cannot take
// their names, such as one holding a comma, so one such node never takes the
// whole subscription down. used holds the names already taken.
func prepareNodes(nodes []RenderNode, format RenderFormat, published map[string]bool, used map[string]bool) ([]outbound, map[string]string, []outbound, error) {
	names := map[string]string{}
	originNames := map[string]string{}
	values := []outbound{}
	skipped := []outbound{}
	chosen := []RenderNode{}
	for _, node := range nodes {
		if !published[node.ID] || !publishableOutbound(node.Protocol) {
			continue
		}
		value, err := DecodeDocumentObject(node.Outbound)
		if err != nil {
			return nil, nil, nil, err
		}
		delete(value, "tag")
		name := node.Name
		collection := CollectionOutbounds
		if node.Protocol == "wireguard" && publishableEndpoint(node.Protocol) && value["peers"] != nil {
			collection = CollectionEndpoints
		}
		// Skipped nodes take positions too, so a diagnostic names the node it is about.
		index := len(values) + len(skipped)
		if strings.ContainsAny(name, "\r\n,\x00") || len(name) > 512 || format == RenderFormatLoon && !validLoonPolicyName(name) {
			skipped = append(skipped, outbound{collection: collection, index: index, nodeID: node.ID, tag: name, typeID: node.Protocol, value: value})
			continue
		}
		if used[name] {
			sum := sha256.Sum256([]byte(node.ID))
			name += " · " + hex.EncodeToString(sum[:4])
			for used[name] {
				name += "_"
			}
		}
		used[name] = true
		names[node.ID] = name
		if node.SourceID != "" {
			key := node.SourceID + "\x00" + node.OriginName
			if _, taken := originNames[key]; !taken {
				originNames[key] = name
			}
		}
		value["tag"] = name
		values = append(values, outbound{collection: collection, index: index, nodeID: node.ID, tag: name, typeID: node.Protocol, value: value})
		chosen = append(chosen, node)
	}
	for i, value := range values {
		if detour, ok := value.value["detour"].(string); ok {
			if name := originNames[chosen[i].SourceID+"\x00"+detour]; name != "" && chosen[i].SourceID != "" {
				value.value["detour"] = name
			} else {
				value.value["detour"] = "\x00unresolved-detour"
			}
		}
	}
	return values, names, skipped, nil
}

// convertNodes converts outbounds to the client's own form, leaving out
// with a diagnostic each one the client cannot take.
func convertNodes(format RenderFormat, values, skipped []outbound) ([]map[string]any, []map[string]any, []loonNode, []RenderDiagnostic, error) {
	diagnostics := []RenderDiagnostic{}
	for _, value := range skipped {
		diagnostics = append(diagnostics, diagnostic(format, value.collection, value.index, DiagnosticInvalidMetadata))
	}
	native := []map[string]any{}
	endpoints := []map[string]any{}
	loonNodes := []loonNode{}
	switch format {
	case RenderFormatSingBox:
		result, issues := renderSingBox(startupNodes{values: values}, nil)
		diagnostics = append(diagnostics, issues...)
		root, err := DecodeDocumentObject(result.Content)
		if err != nil {
			return nil, nil, nil, nil, err
		}
		for _, value := range root["outbounds"].([]any) {
			native = append(native, value.(map[string]any))
		}
		if values, ok := root["endpoints"].([]any); ok {
			for _, value := range values {
				endpoints = append(endpoints, value.(map[string]any))
			}
		}
	case RenderFormatLoon:
		for _, value := range values {
			converted, code := convertLoon(value)
			if code != "" {
				diagnostics = append(diagnostics, diagnostic(format, value.collection, value.index, code))
				continue
			}
			loonNodes = append(loonNodes, converted)
		}
	default:
		for _, value := range values {
			converted, code := convertMihomo(value)
			if code != "" {
				diagnostics = append(diagnostics, diagnostic(format, value.collection, value.index, code))
				continue
			}
			item := map[string]any{}
			for _, field := range converted {
				item[field.name] = field.value
			}
			native = append(native, item)
		}
	}
	return native, endpoints, loonNodes, diagnostics, nil
}

type profileBuilder struct {
	format RenderFormat
	// used holds the names nodes and groups took; tags the names of rule
	// sets clients download.
	used, tags map[string]bool
	// names holds the name of each node the output carries.
	names  map[string]string
	entry  string
	groups []map[string]any
	rules  []any
	// providers and sets are mihomo's and sing-box's rule sets, loonRemote
	// Loon's.
	providers  map[string]any
	sets       []any
	loonRemote []string
	// seen holds each match emitted so far: a later identical one never
	// matches, since the earlier one takes all its traffic.
	seen map[RuleLine]bool
	// merging is the last sing-box rule while later matches with its exit
	// can join it.
	merging map[string]any
}

// claim takes a group name every client can show, derived from name, and
// not taken yet.
func (b *profileBuilder) claim(name, fallback string) string {
	name = clientName(name, fallback)
	claimed := name
	for suffix := 2; b.used[claimed]; suffix++ {
		claimed = fmt.Sprintf("%s %d", name, suffix)
	}
	b.used[claimed] = true
	return claimed
}

// tag takes a rule set name every client can show, derived from name, and
// not taken by another rule set yet.
func (b *profileBuilder) tag(name string) string {
	name = clientName(name, "Rules")
	tagged := name
	for suffix := 2; b.tags[tagged]; suffix++ {
		tagged = fmt.Sprintf("%s %d", name, suffix)
	}
	b.tags[tagged] = true
	return tagged
}

// clientName drops what a client cannot take in a name: commas, quotes,
// equals signs, line breaks and leading marks of a comment or section.
func clientName(name, fallback string) string {
	name = strings.Map(func(r rune) rune {
		if r == ',' || r == '"' || r == '=' || r < ' ' || r == 0x7f {
			return ' '
		}
		return r
	}, name)
	name = strings.TrimLeft(strings.TrimSpace(name), "#;[ ")
	if name == "" || len(name) > 128 {
		return fallback
	}
	return name
}

// group emits a group of the members that the output carries and returns
// its name, the only member's name when it has one, or REJECT when it has
// none.
func (b *profileBuilder) group(name, kind string, members []string) string {
	switch len(members) {
	case 0:
		return "REJECT"
	case 1:
		if kind != "select" {
			return members[0]
		}
	}
	var result map[string]any
	if b.format == RenderFormatSingBox {
		result = map[string]any{"tag": name, "outbounds": members}
		if kind == "select" {
			result["type"] = "selector"
			result["default"] = members[0]
		} else {
			// sing-box has no fallback group; it takes the faster member.
			result["type"] = "urltest"
		}
	} else {
		result = map[string]any{"name": name, "type": kind, "proxies": members}
	}
	if kind != "select" {
		result["url"] = defaultHealthCheck.url
		if b.format == RenderFormatSingBox {
			result["interval"] = fmt.Sprintf("%ds", defaultHealthCheck.interval)
		} else {
			result["interval"] = defaultHealthCheck.interval
		}
		if kind == "url-test" || b.format == RenderFormatSingBox {
			result["tolerance"] = defaultHealthCheck.tolerance
		}
	}
	b.groups = append(b.groups, result)
	return name
}

// exit is the name traffic to target takes. A node target with a backup
// takes a fallback group of the two under groupName.
func (b *profileBuilder) exit(target RuleTarget, groupName string) string {
	switch target.Kind {
	case TargetAuto:
		return b.entry
	case TargetDirect:
		if b.format == RenderFormatSingBox {
			return "direct"
		}
		return "DIRECT"
	case TargetNode:
		members := []string{}
		for _, id := range []string{target.NodeID, target.BackupNodeID} {
			if name := b.names[id]; id != "" && name != "" {
				members = append(members, name)
			}
		}
		if len(members) == 2 {
			return b.group(groupName, "fallback", members)
		}
		if len(members) == 1 {
			return members[0]
		}
	}
	return "REJECT"
}

// addSet emits a rule set's matches with exit. A set that names a remote
// list is one rule set the client downloads from the panel; another is
// written out match by match.
func (b *profileBuilder) addSet(set RuleSet, exit, ruleBase string) {
	remote := false
	for _, line := range set.Lines {
		remote = remote || line.Kind == LineList
	}
	if !remote {
		for _, line := range set.Lines {
			b.addLine(line, exit)
		}
		return
	}
	tag := b.tag(set.Name)
	url := ruleBase + set.ID + ruleFileExtension(b.format)
	switch b.format {
	case RenderFormatLoon:
		// A Loon remote rule carries its own policy.
		b.loonRemote = append(b.loonRemote, url+",policy="+exit+",tag="+loonOptionValue(tag)+",enabled=true")
	case RenderFormatSingBox:
		b.sets = append(b.sets, map[string]any{"type": "remote", "tag": tag, "format": "source", "url": url, "http_client": map[string]any{"detour": "direct"}})
		b.merging = nil
		b.rules = append(b.rules, singBoxRule("rule_set", tag, exit))
	default:
		b.providers[tag] = map[string]any{"type": "http", "behavior": "classical", "format": "text", "url": url, "interval": 86400}
		b.rules = append(b.rules, "RULE-SET,"+tag+","+exit+",no-resolve")
	}
}

func (b *profileBuilder) addLine(line RuleLine, exit string) {
	if b.seen[line] {
		return
	}
	b.seen[line] = true
	if b.format != RenderFormatSingBox {
		rule := classicalLine(line) + "," + exit
		if line.Kind == LineIPCIDR {
			// Matched by the connection's own address: the client never
			// resolves a domain only to test this rule.
			rule += ",no-resolve"
		}
		b.rules = append(b.rules, rule)
		return
	}
	// Matches in a row with one exit join one rule, which sing-box takes
	// when any of them matches, so a large set is one rule rather than many
	// the client tries in turn.
	rule := singBoxRule(line.Kind, line.Value, exit)
	if b.merging != nil && b.merging["action"] == rule["action"] && b.merging["outbound"] == rule["outbound"] {
		values, _ := b.merging[line.Kind].([]string)
		b.merging[line.Kind] = append(values, line.Value)
		return
	}
	b.merging = rule
	b.rules = append(b.rules, rule)
}

func singBoxRule(field, value, exit string) map[string]any {
	if exit == "REJECT" {
		return map[string]any{field: []string{value}, "action": "reject"}
	}
	return map[string]any{field: []string{value}, "action": "route", "outbound": exit}
}

// stunPorts are the UDP ports WebRTC reaches STUN servers on: the standard
// port and Google's range.
const stunPorts = "3478/19302-19309"

// privateRanges are the local and private address ranges kept direct.
var privateRanges = []string{"10.0.0.0/8", "100.64.0.0/10", "127.0.0.0/8", "169.254.0.0/16", "172.16.0.0/12", "192.168.0.0/16", "fc00::/7", "fe80::/10", "::1/128"}

// leadingRules come before the rule sets. sing-box sniffs each connection
// so one to an address still matches by its domain and answers DNS from its
// DNS module. Blocking STUN keeps WebRTC from learning the device's own
// address: sing-box recognizes STUN, mihomo blocks its UDP ports and Loon
// refuses it by its own setting. Local addresses go direct; Loon keeps them
// out of its tunnel by its own settings.
func leadingRules(format RenderFormat, input ProfileInput) []any {
	rules := []any{}
	switch format {
	case RenderFormatSingBox:
		rules = append(rules, map[string]any{"action": "sniff"}, map[string]any{"protocol": []string{"dns"}, "action": "hijack-dns"})
		if input.BlockSTUN {
			rules = append(rules, map[string]any{"protocol": []string{"stun"}, "action": "reject"})
		}
		if input.LANDirect {
			rules = append(rules, map[string]any{"ip_is_private": true, "action": "route", "outbound": "direct"})
		}
	case RenderFormatMihomo:
		if input.BlockSTUN {
			rules = append(rules, "AND,((NETWORK,UDP),(DST-PORT,"+stunPorts+")),REJECT")
		}
		if input.LANDirect {
			for _, prefix := range privateRanges {
				kind := "IP-CIDR,"
				if strings.Contains(prefix, ":") {
					kind = "IP-CIDR6,"
				}
				rules = append(rules, kind+prefix+",DIRECT,no-resolve")
			}
		}
	}
	return rules
}

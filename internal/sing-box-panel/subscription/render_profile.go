// SPDX-License-Identifier: GPL-3.0-or-later

package subscription

import (
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"slices"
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
// choices, the rule sets, the client's table with the groups it may name,
// and where clients download rule sets.
type ProfileInput struct {
	DirectDNS string    `json:"direct_dns"`
	LANDirect bool      `json:"lan_direct"`
	BlockSTUN bool      `json:"block_stun"`
	Sets      []RuleSet `json:"sets"`
	// Nodes holds the canvas placements, independent of the client's table.
	Nodes  []string       `json:"nodes,omitempty"`
	Table  RoutingTable   `json:"table"`
	Groups []RoutingGroup `json:"groups"`
	// NodeNames names the fleet nodes: a client reaches one through a group
	// of its inbounds when it publishes several.
	NodeNames map[string]string `json:"node_names"`
	// RuleBase is the URL a rule set's ID and its extension follow to name
	// where clients download its matches.
	RuleBase string `json:"rule_base"`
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
// order. It publishes placed proxies and groups as well as the destinations
// of the client's table. Only the table routes traffic. It performs no I/O.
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
	places := clientPlaces(nodes, input)
	// The group names come first, so a node never takes one.
	for index, place := range places {
		if place.group {
			places[index].name = b.claim(place.name, "Group")
		}
	}
	values, ids, skipped, err := prepareNodes(nodes, format, clientPublished(nodes, places), b.used)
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

	exits := map[string]string{TargetDirect: "direct", TargetReject: "REJECT"}
	if format != RenderFormatSingBox {
		exits[TargetDirect] = "DIRECT"
	}
	needsBlock := false
	for _, place := range places {
		members := []string{}
		for _, id := range place.members {
			if builtinTarget(id) {
				members = append(members, exits[id])
				needsBlock = needsBlock || id == TargetReject
			} else if name := b.names[id]; name != "" {
				members = append(members, name)
			}
		}
		switch {
		case len(members) == 1 && !strings.HasPrefix(place.target, groupIDPrefix):
			// Only an implicit group of a node's inbounds may collapse.
			exits[place.target] = members[0]
		case place.group:
			exits[place.target] = b.group(place.name, place.mode, members)
		default:
			exits[place.target] = "REJECT"
		}
	}
	b.rules = append(b.rules, leadingRules(format, input)...)
	final := exits[input.Table.Rest]
	sets := make(map[string]RuleSet, len(input.Sets))
	for _, set := range input.Sets {
		sets[set.ID] = set
	}
	// The lines after the last one that sends traffic elsewhere than the
	// rest goes add nothing a client would act on.
	last := -1
	for index, line := range input.Table.Lines {
		if exits[line.Target] != final {
			last = index
		}
	}
	for _, line := range input.Table.Lines[:last+1] {
		for _, id := range line.Sets {
			if set, found := sets[id]; found {
				b.addSet(set, exits[line.Target], input.RuleBase)
			}
		}
	}

	generated := map[string]any{}
	switch format {
	case RenderFormatSingBox:
		outbounds := append([]map[string]any{}, native...)
		outbounds = append(outbounds, map[string]any{"type": "direct", "tag": "direct"})
		if needsBlock {
			// A selector needs a tagged outbound, unlike a reject rule.
			outbounds = append(outbounds, map[string]any{"type": "block", "tag": exits[TargetReject]})
		}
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

// clientPlace records the published nodes and, when they form a group,
// its name and mode.
type clientPlace struct {
	target  string
	members []string
	group   bool
	name    string
	mode    string
}

// clientPlaces puts routed destinations first, preserving their names and
// order. A direct route to a fleet node still reaches all its inbounds.
// Placing a fleet node or fleet group alone publishes none of them.
func clientPlaces(nodes []RenderNode, input ProfileInput) []clientPlace {
	inbounds := map[string][]string{}
	pool := map[string]bool{}
	for _, node := range nodes {
		pool[node.ID] = true
		if node.FleetNodeID != "" && publishableOutbound(node.Protocol) {
			inbounds[node.FleetNodeID] = append(inbounds[node.FleetNodeID], node.ID)
		}
	}
	reach := func(id string) []string {
		if pool[id] || builtinTarget(id) {
			return []string{id}
		}
		return inbounds[id]
	}
	groups := make(map[string]RoutingGroup, len(input.Groups))
	for _, group := range input.Groups {
		groups[group.ID] = group
	}
	targets := input.Table.targets()
	routed := make(map[string]bool, len(targets))
	for _, id := range targets {
		routed[id] = true
	}
	for _, id := range input.Nodes {
		group, grouped := groups[id]
		if routed[id] || !grouped && !pool[id] {
			continue
		}
		// A fleet group may retain only built-ins after its last host leaves.
		if group.Kind == GroupFleet && slices.ContainsFunc(group.Members, func(member string) bool { return !builtinTarget(member) }) {
			continue
		}
		targets = append(targets, id)
	}
	places := []clientPlace{}
	for _, target := range targets {
		if builtinTarget(target) {
			continue
		}
		place := clientPlace{target: target}
		if group, found := groups[target]; found {
			place.group, place.name, place.mode = true, group.Name, "url-test"
			if group.Mode == GroupSelect {
				place.mode = "select"
			}
			for _, member := range group.Members {
				place.members = append(place.members, reach(member)...)
			}
		} else {
			place.members = reach(target)
			if len(place.members) > 1 {
				place.group, place.name, place.mode = true, input.NodeNames[target], "url-test"
			}
		}
		places = append(places, place)
	}
	return places
}

// clientPublished is the pool nodes a client takes: those of each place, and
// the nodes of its source an imported node dials through.
func clientPublished(nodes []RenderNode, places []clientPlace) map[string]bool {
	published := map[string]bool{}
	byOrigin := map[string]string{}
	byID := map[string]RenderNode{}
	for _, node := range nodes {
		byID[node.ID] = node
		if node.SourceID != "" {
			byOrigin[node.SourceID+"\x00"+node.OriginName] = node.ID
		}
	}
	for _, place := range places {
		for _, id := range place.members {
			if builtinTarget(id) {
				continue
			}
			for id != "" && !published[id] {
				published[id] = true
				node := byID[id]
				id = ""
				if value, err := DecodeDocumentObject(node.Outbound); err == nil && node.SourceID != "" {
					if detour, _ := value["detour"].(string); detour != "" {
						id = byOrigin[node.SourceID+"\x00"+detour]
					}
				}
			}
		}
	}
	return published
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

// group emits a group of the members the output carries and returns its
// name, or REJECT when none survived conversion.
func (b *profileBuilder) group(name, kind string, members []string) string {
	if len(members) == 0 {
		return "REJECT"
	}
	var result map[string]any
	if b.format == RenderFormatSingBox {
		result = map[string]any{"tag": name, "outbounds": members}
		if kind == "select" {
			result["type"] = "selector"
			result["default"] = members[0]
		} else {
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
		// 1.13 cannot parse http_client. Both reviewed cores support
		// download_detour, including an otherwise empty direct outbound.
		b.sets = append(b.sets, map[string]any{"type": "remote", "tag": tag, "format": "source", "url": url, "download_detour": "direct"})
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

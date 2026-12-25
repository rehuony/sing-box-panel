// SPDX-License-Identifier: GPL-3.0-or-later

package subscription

import (
	"encoding/json"
	"errors"
	"fmt"
	"slices"
	"strings"
	"sync"

	"github.com/rehuony/sing-box-panel/internal/configuration"
	"github.com/rehuony/sing-box-panel/internal/nodeapi"
	"github.com/rehuony/sing-box-panel/internal/sing-box-panel/store"
)

// The network: a client sends what its table does not send direct or
// reject to a fleet node's inbound, an imported node, or a group of either.
// A fleet node routes what it takes, from clients on its published inbounds
// and from other nodes on its network inbound, by its own table or its
// group's: on to another fleet node over a link to that node's network
// inbound, to an imported node it connects to, or out by its own
// configuration's routing. What the network adds to a fleet node's
// configuration carries tags that start with networkTagPrefix, and the
// node's own configuration may use none of them. A node's outbound to another
// node is tagged with the prefix and that node's ID, which is how the node
// finds the links it measures.
const (
	networkTagPrefix  = nodeapi.NetworkTagPrefix
	networkInboundTag = networkTagPrefix + "network"
	// networkFlow and networkFingerprint are how a link speaks VLESS Reality.
	networkFlow        = "xtls-rprx-vision"
	networkFingerprint = "chrome"
)

// ErrNetworkTagTaken is a node configuration that already uses a tag the
// network reserves.
var ErrNetworkTagTaken = errors.New("the node's configuration uses a tag that starts with " + networkTagPrefix)

// NetworkTag reports whether tag names something the network adds to a
// node's configuration.
func NetworkTag(tag string) bool {
	return strings.HasPrefix(tag, networkTagPrefix)
}

// Why a node cannot reach another.
const (
	// UnreachableAddress: the fleet node has no public host and reports no
	// public IP.
	UnreachableAddress = "address_unavailable"
	// UnreachableProtocol: sing-box cannot dial the imported node as an
	// outbound.
	UnreachableProtocol = "protocol_unsupported"
	// UnreachableDetour: the imported node dials through another node of its
	// source that the pool does not hold.
	UnreachableDetour = "detour_unavailable"
)

// networkLink is a fleet node's way to another node its table sends traffic
// to, and why it has none when Problem is set.
type networkLink struct {
	From    string
	To      string
	Problem string
}

// networkInput is everything the network derives from, read at one point.
type networkInput struct {
	// Build an inline rule set once even when several nodes use it.
	inline  map[string]func() []any
	links   []networkLink
	routing Routing
	router  router
	// nodes holds the fleet nodes in name order.
	nodes    []store.NetworkNode
	targets  map[string]bool
	versions map[string]string
	hosts    map[string]string
	// imported holds the pool's imported nodes by ID.
	imported map[string]store.SubscriptionPoolNode
}

// newNetworkInput derives the network from what the panel holds.
func newNetworkInput(state store.PublicSubscriptionState) (networkInput, error) {
	rules, err := applicationRules(state.Rules, nil)
	if err != nil {
		return networkInput{}, err
	}
	world := stateWorld(state, rules.Sets)
	routing, err := resolveRouting(state.Routing, world)
	if err != nil {
		return networkInput{}, err
	}
	return buildNetworkInput(state, rules.Sets, routing, world), nil
}

func buildNetworkInput(state store.PublicSubscriptionState, sets []RuleSet, routing Routing, world routingWorld) networkInput {
	input := networkInput{
		routing: routing, router: newRouter(routing.document(), world), nodes: state.Nodes,
		versions: map[string]string{}, hosts: map[string]string{}, imported: map[string]store.SubscriptionPoolNode{},
		inline: make(map[string]func() []any, len(sets)),
	}
	lists := sync.OnceValue(func() map[string][]RuleLine { return decodeRuleLists(state.Lists) })
	for _, set := range sets {
		input.inline[set.ID] = sync.OnceValue(func() []any {
			return singBoxHeadlessRules(setMatches(set, lists()))
		})
	}
	for _, node := range state.Nodes {
		input.hosts[node.ID] = networkHost(node)
		input.versions[node.ID] = node.CoreVersion
	}
	for _, node := range state.Pool {
		if node.SourceID != "" {
			input.imported[node.ID] = node
		}
	}
	input.links = input.buildLinks()
	input.targets = input.linkTargets()
	return input
}

// networkHost is the host a fleet node is reached at: its public host, or
// the public IP it reports.
func networkHost(node store.NetworkNode) string {
	if node.PublicHost != "" {
		return node.PublicHost
	}
	if host, err := store.NormalizePublishedHost(node.ReportedPublicIP); err == nil {
		return host
	}
	return ""
}

// table is the table node follows: its group's, or its own.
func (input networkInput) table(node string) RoutingTable {
	return input.router.table(input.router.unitOf(node))
}

// buildLinks returns each fleet node's links, in fleet order: one to every node
// its table sends traffic to, a group standing for its members.
func (input networkInput) buildLinks() []networkLink {
	links := []networkLink{}
	for _, node := range input.nodes {
		seen := map[string]bool{}
		for _, target := range input.table(node.ID).targets() {
			for _, member := range input.router.members(target) {
				if member == node.ID || seen[member] {
					continue
				}
				seen[member] = true
				links = append(links, networkLink{From: node.ID, To: member, Problem: input.unreachable(member)})
			}
		}
	}
	return links
}

// unreachable is why a node has no way to node, empty when it has one.
func (input networkInput) unreachable(node string) string {
	if host, fleet := input.hosts[node]; fleet {
		if host == "" {
			return UnreachableAddress
		}
		return ""
	}
	_, problem := input.importedChain(node)
	return problem
}

// importedChain returns an imported node and the nodes of its source it
// dials through, outermost last, or why sing-box cannot dial it.
func (input networkInput) importedChain(id string) ([]store.SubscriptionPoolNode, string) {
	chain := []store.SubscriptionPoolNode{}
	seen := map[string]bool{}
	for id != "" {
		node, found := input.imported[id]
		if !found || seen[id] {
			return nil, UnreachableDetour
		}
		seen[id] = true
		if node.Protocol == "wireguard" || !publishableOutbound(node.Protocol) {
			return nil, UnreachableProtocol
		}
		chain = append(chain, node)
		value, err := DecodeDocumentObject(node.Outbound)
		if err != nil {
			return nil, UnreachableProtocol
		}
		detour, _ := value["detour"].(string)
		id = ""
		if detour != "" {
			id = UnreachableDetour
			for _, other := range input.imported {
				if other.SourceID == node.SourceID && other.OriginName == detour {
					id = other.ID
					break
				}
			}
		}
	}
	return chain, ""
}

// linkTargets returns the fleet nodes some fleet node sends traffic to over
// a link.
func (input networkInput) linkTargets() map[string]bool {
	targets := map[string]bool{}
	for _, link := range input.links {
		if _, fleet := input.hosts[link.To]; fleet && link.Problem == "" {
			targets[link.To] = true
		}
	}
	return targets
}

// networkOverlay is what the network adds to one fleet node's
// configuration.
type networkOverlay struct {
	inbounds  []any
	outbounds []any
	rules     []any
	ruleSets  []any
}

func (overlay networkOverlay) empty() bool {
	return len(overlay.inbounds)+len(overlay.outbounds)+len(overlay.rules)+len(overlay.ruleSets) == 0
}

// overlay builds what node takes: its network inbound when another node
// sends traffic to it, and its table's routing of what reaches it on its
// manual inbounds and its network inbound. An unavailable destination
// rejects, even for the default route.
func (input networkInput) overlay(node string, tags []string, inbounds map[string]store.NetworkInbound) networkOverlay {
	var overlay networkOverlay
	if len(tags) == 0 {
		return overlay
	}
	if inbound, found := inbounds[node]; found && input.targets[node] {
		overlay.inbounds = append(overlay.inbounds, networkInboundValue(inbound))
	}
	table := input.table(node)
	// The network inbound's tag is always named: it marks every rule as the
	// network's, and names no inbound where the node has none.
	tags = append(tags, networkInboundTag)
	var sets []any
	outbounds := map[string]bool{}
	// direct holds the sets of earlier lines that leave at the node: their
	// traffic follows the node's own routing, so no later line may take it.
	direct := []string{}
	rules := []any{}
	add := func(match map[string]any, outbound string) {
		rule := match
		if len(direct) > 0 {
			rule = map[string]any{"type": "logical", "mode": "and",
				"rules": []any{match, map[string]any{"rule_set": slices.Clone(direct), "invert": true}}}
		}
		if outbound == "" {
			rule["action"] = "reject"
		} else {
			rule["action"], rule["outbound"] = "route", outbound
		}
		rules = append(rules, rule)
	}
	place := func(target string) (string, bool) {
		switch target {
		case TargetDirect:
			return "", false
		case TargetReject:
			return "", true
		}
		return input.outboundTag(target, node, outbounds, inbounds, &overlay), true
	}
	for _, line := range table.Lines {
		matched := []string{}
		for _, id := range line.Sets {
			if rules := input.inline[id](); len(rules) > 0 {
				tag := networkTagPrefix + "set:" + id
				matched = append(matched, tag)
				sets = append(sets, map[string]any{"type": "inline", "tag": tag, "rules": rules})
			}
		}
		if len(matched) == 0 {
			continue
		}
		if outbound, taken := place(line.Target); taken {
			add(map[string]any{"inbound": tags, "rule_set": matched}, outbound)
		} else {
			direct = append(direct, matched...)
		}
	}
	if outbound, taken := place(table.Rest); taken {
		add(map[string]any{"inbound": tags}, outbound)
	}
	if len(rules) == 0 {
		return overlay
	}
	overlay.rules = append([]any{map[string]any{"inbound": tags, "action": "sniff"}}, rules...)
	overlay.ruleSets = sets
	return overlay
}

// outboundTag adds the outbound from node to target, once, and returns its
// tag: a group's tag names a selector of its members, which takes the first
// one, or a URL test of them. An empty tag means reject.
func (input networkInput) outboundTag(target, node string, added map[string]bool, inbounds map[string]store.NetworkInbound, overlay *networkOverlay) string {
	group, isGroup := input.router.groups[target]
	if !isGroup {
		return input.nodeOutbound(target, added, inbounds, overlay)
	}
	tag := networkTagPrefix + target
	if added[target] {
		return tag
	}
	members := []string{}
	for _, member := range group.Members {
		if member == node {
			continue
		}
		if memberTag := input.nodeOutbound(member, added, inbounds, overlay); memberTag != "" {
			members = append(members, memberTag)
		}
	}
	if len(members) == 0 {
		return ""
	}
	added[target] = true
	value := map[string]any{"type": "selector", "tag": tag, "outbounds": members, "default": members[0]}
	if group.Mode == GroupURLTest {
		value = map[string]any{"type": "urltest", "tag": tag, "outbounds": members, "url": defaultHealthCheck.url,
			"interval": fmt.Sprintf("%ds", defaultHealthCheck.interval), "tolerance": defaultHealthCheck.tolerance}
	}
	overlay.outbounds = append(overlay.outbounds, value)
	return tag
}

// nodeOutbound adds the outbound that leaves at node, once, and returns its
// tag.
func (input networkInput) nodeOutbound(node string, added map[string]bool, inbounds map[string]store.NetworkInbound, overlay *networkOverlay) string {
	tag := networkTagPrefix + node
	if added[node] {
		return tag
	}
	if host, fleet := input.hosts[node]; fleet {
		inbound, found := inbounds[node]
		if !found || host == "" {
			return ""
		}
		added[node] = true
		overlay.outbounds = append(overlay.outbounds, map[string]any{
			"type": "vless", "tag": tag, "server": host, "server_port": inbound.Port, "uuid": inbound.UserID, "flow": networkFlow,
			"tls": map[string]any{"enabled": true, "server_name": inbound.ServerName,
				"utls":    map[string]any{"enabled": true, "fingerprint": networkFingerprint},
				"reality": map[string]any{"enabled": true, "public_key": inbound.PublicKey, "short_id": inbound.ShortID}},
		})
		return tag
	}
	chain, problem := input.importedChain(node)
	if problem != "" {
		return ""
	}
	for index, link := range chain {
		if added[link.ID] {
			continue
		}
		value, err := DecodeDocumentObject(link.Outbound)
		if err != nil {
			return ""
		}
		value["tag"] = networkTagPrefix + link.ID
		delete(value, "detour")
		if index+1 < len(chain) {
			value["detour"] = networkTagPrefix + chain[index+1].ID
		}
		added[link.ID] = true
		overlay.outbounds = append(overlay.outbounds, value)
	}
	return tag
}

// networkInboundValue is the inbound through which other nodes reach a
// node's exit.
func networkInboundValue(inbound store.NetworkInbound) map[string]any {
	return map[string]any{
		"type": "vless", "tag": networkInboundTag, "listen": "::", "listen_port": inbound.Port,
		"users": []any{map[string]any{"name": "network", "uuid": inbound.UserID, "flow": networkFlow}},
		"tls": map[string]any{"enabled": true, "server_name": inbound.ServerName, "reality": map[string]any{
			"enabled": true, "handshake": map[string]any{"server": inbound.ServerName, "server_port": 443},
			"private_key": inbound.PrivateKey, "short_id": []string{inbound.ShortID},
		}},
	}
}

// composeNetwork adds overlay to a node's configuration: its inbounds,
// outbounds and rule sets after the node's own, its rules before them. The
// result is canonical.
func composeNetwork(document []byte, overlay networkOverlay) ([]byte, error) {
	parsed, err := configuration.Parse(document)
	if err != nil {
		return nil, err
	}
	root := parsed.Configuration()
	route, _ := root["route"].(map[string]any)
	if route == nil {
		route = map[string]any{}
	}
	for _, collection := range []struct {
		parent map[string]any
		key    string
	}{{root, "inbounds"}, {root, "outbounds"}, {root, "endpoints"}, {route, "rule_set"}} {
		values, _ := collection.parent[collection.key].([]any)
		for _, value := range values {
			object, _ := value.(map[string]any)
			if tag, _ := object["tag"].(string); NetworkTag(tag) {
				return nil, ErrNetworkTagTaken
			}
		}
	}
	if overlay.empty() {
		return parsed.CanonicalJSON(), nil
	}
	appendTo := func(parent map[string]any, key string, values []any) {
		if len(values) > 0 {
			existing, _ := parent[key].([]any)
			parent[key] = append(existing, values...)
		}
	}
	appendTo(root, "inbounds", overlay.inbounds)
	appendTo(root, "outbounds", overlay.outbounds)
	appendTo(route, "rule_set", overlay.ruleSets)
	if len(overlay.rules) > 0 {
		existing, _ := route["rules"].([]any)
		route["rules"] = append(append([]any{}, overlay.rules...), existing...)
	}
	if len(route) > 0 {
		root["route"] = route
	}
	encoded, err := json.Marshal(root)
	if err != nil {
		return nil, err
	}
	composed, err := configuration.Parse(encoded)
	if err != nil {
		return nil, fmt.Errorf("%w: %v", ErrNetworkConfigurationTooLarge, err)
	}
	return composed.CanonicalJSON(), nil
}

// ErrNetworkConfigurationTooLarge is a node configuration that the
// network's additions take past the size a configuration may have.
var ErrNetworkConfigurationTooLarge = errors.New("the node's configuration with the network's rules is too large")

// StripNetwork removes what the network added from a configuration a node
// reports running, so that it can seed the node's own file: the network's
// inbounds, outbounds and rule sets, and the rules that name them. It reports
// whether it removed anything.
func StripNetwork(document []byte) ([]byte, bool, error) {
	parsed, err := configuration.Parse(document)
	if err != nil {
		return nil, false, err
	}
	root := parsed.Configuration()
	removed := false
	keep := func(parent map[string]any, key string, drop func(any) bool) {
		values, ok := parent[key].([]any)
		if !ok {
			return
		}
		kept := []any{}
		for _, value := range values {
			if drop(value) {
				removed = true
				continue
			}
			kept = append(kept, value)
		}
		parent[key] = kept
	}
	tagged := func(value any) bool {
		object, _ := value.(map[string]any)
		tag, _ := object["tag"].(string)
		return NetworkTag(tag)
	}
	keep(root, "inbounds", tagged)
	keep(root, "outbounds", tagged)
	if route, _ := root["route"].(map[string]any); route != nil {
		keep(route, "rule_set", tagged)
		keep(route, "rules", func(value any) bool {
			encoded, _ := json.Marshal(value)
			return strings.Contains(string(encoded), `"`+networkTagPrefix)
		})
	}
	if !removed {
		return parsed.CanonicalJSON(), false, nil
	}
	encoded, err := json.Marshal(root)
	if err != nil {
		return nil, false, err
	}
	stripped, err := configuration.Parse(encoded)
	if err != nil {
		return nil, false, err
	}
	return stripped.CanonicalJSON(), true, nil
}

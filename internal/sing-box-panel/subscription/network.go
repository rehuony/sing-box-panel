// SPDX-License-Identifier: GPL-3.0-or-later

package subscription

import (
	"encoding/json"
	"errors"
	"fmt"
	"slices"
	"strings"

	"github.com/rehuony/sing-box-panel/internal/configuration"
	"github.com/rehuony/sing-box-panel/internal/nodeapi"
	"github.com/rehuony/sing-box-panel/internal/sing-box-panel/store"
)

// The network: a client decides only what goes direct and what it blocks,
// and hands everything else to its entry, a fleet node. The entry sends it
// out of the node the rules name: itself, another fleet node over a link to
// that node's network inbound, or an imported node it connects to. What the
// network adds to a fleet node's configuration carries tags that start with
// networkTagPrefix, and the node's own configuration may use none of them.
// An entry's outbound to an exit is tagged with the prefix and the exit's ID,
// which is how the entry finds the exits it measures.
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

// The ways an entry treats one kind of traffic.
const (
	// RouteClient is traffic the client sends direct or blocks; it never
	// reaches the entry.
	RouteClient = "client"
	// RouteSelf leaves the network at the entry, as the entry's own
	// configuration routes it.
	RouteSelf = "self"
	// RouteNode leaves the network at another node.
	RouteNode = "node"
	// RouteUnreachable is traffic for a node the entry has no way to: it
	// leaves at the entry like the traffic no rule set matches.
	RouteUnreachable = "unreachable"
)

// Why an entry cannot reach a node.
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

// NetworkRoute is where one entry sends the traffic of one rule set, or of
// the rest when SetID is empty.
type NetworkRoute struct {
	SetID string `json:"set_id,omitempty"`
	Kind  string `json:"kind"`
	// NodeID is the node the traffic leaves at for RouteNode, and the node
	// the entry cannot reach for RouteUnreachable.
	NodeID string `json:"node_id,omitempty"`
	// Backup tells a route to the target's backup, the target being out of
	// reach.
	Backup  bool   `json:"backup,omitempty"`
	Problem string `json:"problem,omitempty"`
}

// networkInput is everything the network derives from, read at one point.
type networkInput struct {
	sets  []RuleSet
	final RuleTarget
	lists map[string][]RuleLine
	// entries holds each entry's inbound tags by fleet node ID, and
	// entryOrder the entries in fleet order.
	entries    map[string][]string
	entryOrder []string
	// hosts holds the host each fleet node is reached at, empty when none
	// is known.
	hosts map[string]string
	// imported holds the pool's imported nodes by ID.
	imported map[string]store.SubscriptionPoolNode
}

// newNetworkInput derives the entries and the targets from what the panel
// holds.
func newNetworkInput(state store.PublicSubscriptionState, nodes []store.NetworkNode) (networkInput, error) {
	rules, err := applicationRules(state.Rules, nil)
	if err != nil {
		return networkInput{}, err
	}
	input := networkInput{sets: rules.Sets, final: rules.Final, lists: decodeRuleLists(state.Lists),
		entries: map[string][]string{}, hosts: map[string]string{}, imported: map[string]store.SubscriptionPoolNode{}}
	order := map[string]int{}
	for index, node := range nodes {
		order[node.ID] = index
		input.hosts[node.ID] = networkHost(node)
	}
	byID := map[string]store.SubscriptionPoolNode{}
	for _, node := range state.Pool {
		byID[node.ID] = node
		if node.SourceID != "" {
			input.imported[node.ID] = node
		}
	}
	for _, id := range entryNodes(renderNodes(state.Pool), state.Profile.Entries) {
		node := byID[id]
		if _, known := order[node.NodeID]; !known {
			continue
		}
		tag := inboundTag(node.OriginKey)
		if _, entered := input.entries[node.NodeID]; !entered {
			input.entryOrder = append(input.entryOrder, node.NodeID)
		}
		if !slices.Contains(input.entries[node.NodeID], tag) {
			input.entries[node.NodeID] = append(input.entries[node.NodeID], tag)
		}
	}
	slices.SortStableFunc(input.entryOrder, func(a, b string) int { return order[a] - order[b] })
	return input, nil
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

// routes returns where entry sends each set's traffic, in order, then the
// rest's.
func (input networkInput) routes(entry string) []NetworkRoute {
	routes := make([]NetworkRoute, 0, len(input.sets)+1)
	for _, set := range input.sets {
		route := input.route(entry, set.TargetAt(entry))
		route.SetID = set.ID
		routes = append(routes, route)
	}
	return append(routes, input.route(entry, input.final))
}

func (input networkInput) route(entry string, target RuleTarget) NetworkRoute {
	switch target.Kind {
	case TargetDirect, TargetBlock:
		return NetworkRoute{Kind: RouteClient}
	case TargetAuto:
		return NetworkRoute{Kind: RouteSelf}
	}
	problem := input.unreachable(entry, target.NodeID)
	if problem == "" {
		return input.leave(entry, target.NodeID, false)
	}
	if target.BackupNodeID != "" && input.unreachable(entry, target.BackupNodeID) == "" {
		return input.leave(entry, target.BackupNodeID, true)
	}
	return NetworkRoute{Kind: RouteUnreachable, NodeID: target.NodeID, Problem: problem}
}

func (input networkInput) leave(entry, node string, backup bool) NetworkRoute {
	if node == entry {
		return NetworkRoute{Kind: RouteSelf, Backup: backup}
	}
	return NetworkRoute{Kind: RouteNode, NodeID: node, Backup: backup}
}

// unreachable is why entry has no way to node, empty when it has one.
func (input networkInput) unreachable(entry, node string) string {
	if node == entry {
		return ""
	}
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

// linkTargets returns the fleet nodes some entry sends traffic to over a
// link.
func (input networkInput) linkTargets() map[string]bool {
	targets := map[string]bool{}
	for _, entry := range input.entryOrder {
		for _, route := range input.routes(entry) {
			if _, fleet := input.hosts[route.NodeID]; route.Kind == RouteNode && fleet {
				targets[route.NodeID] = true
			}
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

// overlay builds what node takes: its network inbound when an entry sends
// traffic to it, and its entry's routing when it is an entry. inbounds
// holds the network inbound of every link target.
func (input networkInput) overlay(node string, inbounds map[string]store.NetworkInbound) networkOverlay {
	var overlay networkOverlay
	if inbound, found := inbounds[node]; found && input.linkTargets()[node] {
		overlay.inbounds = append(overlay.inbounds, networkInboundValue(inbound))
	}
	tags := input.entries[node]
	if len(tags) == 0 {
		return overlay
	}
	routes := input.routes(node)
	setTags := map[string]string{}
	ruleSets := map[string]bool{}
	outbounds := map[string]bool{}
	// self holds the sets earlier than the one at hand that leave at the
	// entry: their traffic follows the entry's own routing, so no later
	// set may take it.
	self := []string{}
	rules := []any{}
	for index, route := range routes {
		set, isSet := RuleSet{}, index < len(input.sets)
		if isSet {
			set = input.sets[index]
		}
		matches := []RuleLine{}
		if isSet {
			matches = setMatches(set, input.lists)
			if len(matches) == 0 {
				continue
			}
			setTags[set.ID] = networkTagPrefix + "set:" + set.ID
		}
		switch {
		case route.Kind == RouteSelf && isSet:
			self = append(self, set.ID)
		case route.Kind == RouteNode:
			outbound, ok := input.outboundTag(route.NodeID, outbounds, inbounds, &overlay)
			if !ok {
				continue
			}
			match := map[string]any{"inbound": tags}
			if isSet {
				match["rule_set"] = []string{setTags[set.ID]}
				ruleSets[set.ID] = true
			}
			rule := match
			if len(self) > 0 {
				excluded := make([]string, len(self))
				for position, id := range self {
					excluded[position] = setTags[id]
					ruleSets[id] = true
				}
				rule = map[string]any{"type": "logical", "mode": "and",
					"rules": []any{match, map[string]any{"rule_set": excluded, "invert": true}}}
			}
			rule["action"], rule["outbound"] = "route", outbound
			rules = append(rules, rule)
		}
	}
	if len(rules) == 0 {
		return overlay
	}
	overlay.rules = append([]any{map[string]any{"inbound": tags, "action": "sniff"}}, rules...)
	for index, set := range input.sets {
		if ruleSets[set.ID] {
			overlay.ruleSets = append(overlay.ruleSets, map[string]any{"type": "inline", "tag": setTags[set.ID],
				"rules": singBoxHeadlessRules(setMatches(input.sets[index], input.lists))})
		}
	}
	return overlay
}

// outboundTag adds the outbound that leaves at node, once, and returns its
// tag.
func (input networkInput) outboundTag(node string, added map[string]bool, inbounds map[string]store.NetworkInbound, overlay *networkOverlay) (string, bool) {
	tag := networkTagPrefix + node
	if added[node] {
		return tag, true
	}
	if host, fleet := input.hosts[node]; fleet {
		inbound, found := inbounds[node]
		if !found {
			return "", false
		}
		added[node] = true
		overlay.outbounds = append(overlay.outbounds, map[string]any{
			"type": "vless", "tag": tag, "server": host, "server_port": inbound.Port, "uuid": inbound.UserID, "flow": networkFlow,
			"tls": map[string]any{"enabled": true, "server_name": inbound.ServerName,
				"utls":    map[string]any{"enabled": true, "fingerprint": networkFingerprint},
				"reality": map[string]any{"enabled": true, "public_key": inbound.PublicKey, "short_id": inbound.ShortID}},
		})
		return tag, true
	}
	chain, problem := input.importedChain(node)
	if problem != "" {
		return "", false
	}
	for index, link := range chain {
		if added[link.ID] {
			continue
		}
		value, err := DecodeDocumentObject(link.Outbound)
		if err != nil {
			return "", false
		}
		value["tag"] = networkTagPrefix + link.ID
		delete(value, "detour")
		if index+1 < len(chain) {
			value["detour"] = networkTagPrefix + chain[index+1].ID
		}
		added[link.ID] = true
		overlay.outbounds = append(overlay.outbounds, value)
	}
	return tag, true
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

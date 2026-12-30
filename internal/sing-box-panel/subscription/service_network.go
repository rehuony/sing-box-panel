// SPDX-License-Identifier: GPL-3.0-or-later

package subscription

import (
	"context"
	"encoding/json"
	"errors"
	"net/netip"
	"slices"
	"strings"

	"github.com/rehuony/sing-box-panel/internal/configuration"
	"github.com/rehuony/sing-box-panel/internal/nodeapi"
	"github.com/rehuony/sing-box-panel/internal/sing-box-panel/store"
)

const (
	// defaultNetworkServerName is the site whose TLS handshake a network
	// inbound borrows until it is changed.
	defaultNetworkServerName = "www.microsoft.com"
	// A new network inbound listens on a port in this range the node's own
	// inbounds leave free.
	networkPortFirst = 20000
	networkPortCount = 40000
)

// Network is what the routing makes of the fleet: each link from a fleet
// node to a node its table sends traffic to, and the network inbounds of the
// fleet nodes links reach.
type Network struct {
	Paused          []string             `json:"paused_nodes"`
	ClientEntries   []string             `json:"client_entries"`
	RestartRequired []string             `json:"restart_required"`
	Eligible        []string             `json:"eligible_nodes"`
	Links           []NetworkLink        `json:"links"`
	Inbounds        []NetworkInboundView `json:"inbounds"`
}

// NetworkLink is a fleet node's way to a fleet or imported node. Problem
// names why the node has none: traffic for that node is rejected.
type NetworkLink struct {
	From    string `json:"from"`
	To      string `json:"to"`
	Problem string `json:"problem,omitempty"`
}

// NetworkInboundView is a fleet node's network inbound: where other nodes
// reach it and the site whose handshake it borrows. Host is empty while the
// node has no public host and reports no public IP. InUse tells whether a
// node sends traffic to it now.
type NetworkInboundView struct {
	Protocol       string `json:"protocol"`
	RetiringPort   int    `json:"retiring_port,omitempty"`
	AdvertisedHost string `json:"advertised_host"`
	AdvertisedPort int    `json:"advertised_port"`
	NodeID         string `json:"node_id"`
	Host           string `json:"host"`
	Port           int    `json:"port"`
	ServerName     string `json:"server_name"`
	InUse          bool   `json:"in_use"`
}

// UpdateNetworkInboundRequest changes where a node's network inbound
// listens and whose handshake it borrows.
type UpdateNetworkInboundRequest struct {
	Protocol       string  `json:"protocol,omitempty"`
	AdvertisedHost *string `json:"advertised_host,omitempty"`
	AdvertisedPort *int    `json:"advertised_port,omitempty"`
	Rotate         bool    `json:"rotate,omitempty"`
	RotatePeer     string  `json:"rotate_peer,omitempty"`
	Port           int     `json:"port"`
	ServerName     string  `json:"server_name"`
}

// Network reads the routing without allocating identities or loading rule bodies.
func (application *Service) Network(ctx context.Context) (Network, error) {
	state, err := application.database.LoadNetworkState(ctx, false)
	if err != nil {
		return Network{}, err
	}
	input, err := newNetworkInput(state)
	if err != nil {
		return Network{}, err
	}
	network := Network{Paused: []string{}, ClientEntries: []string{}, RestartRequired: []string{}, Eligible: []string{}, Links: []NetworkLink{}, Inbounds: []NetworkInboundView{}}
	for _, node := range input.nodes {
		if node.NetworkPaused {
			network.Paused = append(network.Paused, node.ID)
		}
		if node.SavedRevisionID != "" && node.AppliedRevisionID != "" && node.SavedRevisionID != node.AppliedRevisionID && node.SavedRevisionID != node.AppliedParentID {
			network.RestartRequired = append(network.RestartRequired, node.ID)
		}
		if input.router.fleet[node.ID] {
			network.Eligible = append(network.Eligible, node.ID)
			if !input.router.relayOnly[node.ID] {
				network.ClientEntries = append(network.ClientEntries, node.ID)
			}
		}
	}
	for _, link := range input.links {
		network.Links = append(network.Links, NetworkLink(link))
	}
	for _, inbound := range state.Inbounds {
		network.Inbounds = append(network.Inbounds, NetworkInboundView{NodeID: inbound.NodeID, Host: input.hosts[inbound.NodeID],
			Protocol: inbound.Protocol, AdvertisedHost: inbound.AdvertisedHost, AdvertisedPort: inbound.AdvertisedPort,
			Port: inbound.Port, RetiringPort: inbound.RetiringPort, ServerName: inbound.ServerName, InUse: input.targets[inbound.NodeID]})
	}
	return network, nil
}

// UpdateNetworkInbound changes a node's network inbound.
func (application *Service) UpdateNetworkInbound(ctx context.Context, nodeID string, request UpdateNetworkInboundRequest) (NetworkInboundView, error) {
	if request.Port < 1 || request.Port > 65535 {
		return NetworkInboundView{}, policyError("port", "invalid_value")
	}
	application.policyMu.Lock()
	defer application.policyMu.Unlock()
	current, err := application.database.NetworkInbound(ctx, nodeID)
	if err != nil {
		return NetworkInboundView{}, err
	}
	if request.Protocol == "" {
		request.Protocol = current.Protocol
	}
	if request.Protocol != networkVLESS && request.Protocol != networkShadowsocks {
		return NetworkInboundView{}, policyError("protocol", "invalid_value")
	}
	if request.Protocol == networkShadowsocks && request.ServerName == "" {
		request.ServerName = current.ServerName
	} else {
		request.ServerName, err = store.NormalizePublishedHost(request.ServerName)
		_, ipErr := netip.ParseAddr(request.ServerName)
		if err != nil || !strings.Contains(request.ServerName, ".") || ipErr == nil {
			return NetworkInboundView{}, policyError("server_name", "invalid_value")
		}
	}
	if request.AdvertisedHost != nil {
		current.AdvertisedHost, err = store.NormalizePublishedHost(*request.AdvertisedHost)
		if err != nil {
			return NetworkInboundView{}, policyError("advertised_host", "invalid_value")
		}
	}
	previous := current
	if request.AdvertisedPort != nil {
		if *request.AdvertisedPort < 0 || *request.AdvertisedPort > 65535 {
			return NetworkInboundView{}, policyError("advertised_port", "invalid_value")
		}
		current.AdvertisedPort = *request.AdvertisedPort
	}
	if current.Port != request.Port {
		taken, err := application.listenPorts(ctx, nodeID)
		if err != nil {
			return NetworkInboundView{}, err
		}
		if taken[request.Port] {
			return NetworkInboundView{}, policyError("port", "invalid_value")
		}
	}
	current.Port, current.ServerName = request.Port, request.ServerName
	// Only keep a port for existing senders that must move. Never open
	// an old listener with a different protocol or revoked credentials.
	if current.Port != previous.Port && len(current.Peers) > 0 && current.Protocol == request.Protocol && !request.Rotate {
		if previous.RetiringPort != 0 && current.Port != previous.RetiringPort {
			return NetworkInboundView{}, policyError("port", "network_port_migrating")
		}
		current.RetiringPort = 0
		if current.PeerPort() != previous.PeerPort() && current.ServerName == previous.ServerName {
			current.RetiringPort = previous.Port
		}
	}
	if request.RotatePeer != "" {
		if request.Rotate || current.Protocol != request.Protocol || current.Peers[request.RotatePeer] == "" {
			return NetworkInboundView{}, policyError("rotate_peer", "invalid_value")
		}
		current.LegacyUserID = ""
		current.Peers[request.RotatePeer], err = application.peerSecret(current.Protocol)
		if err != nil {
			return NetworkInboundView{}, err
		}
	} else if request.Rotate || current.Protocol != request.Protocol {
		current.Protocol = request.Protocol
		if err := application.rotateReceiver(&current); err != nil {
			return NetworkInboundView{}, err
		}
	}
	state, err := application.database.LoadNetworkState(ctx, true)
	if err != nil {
		return NetworkInboundView{}, err
	}
	for i, node := range state.Nodes {
		if node.ID == nodeID {
			state.Nodes[i].PeerHost = current.AdvertisedHost
			if networkHost(state.Nodes[i]) == "" && len(current.Peers) > 0 {
				return NetworkInboundView{}, policyError("advertised_host", UnreachableAddress)
			}
		}
	}
	input, err := newNetworkInput(state)
	if err != nil {
		return NetworkInboundView{}, err
	}
	plan := newNetworkPlan(input, state.Inbounds)
	plan.inbounds[nodeID] = current
	// A listener edit affects the receiver and its direct senders.
	// An unrelated branch waiting for a rule list must not block it.
	for _, node := range input.nodes {
		if node.ID == nodeID || slices.Contains(plan.Receivers(node.ID), nodeID) {
			if err := application.preflightNode(ctx, plan, node); err != nil {
				return NetworkInboundView{}, networkPolicyError("inbound", err)
			}
		}
	}
	if err := application.database.SaveNetworkInbounds(ctx, []store.NetworkInbound{current}); err != nil {
		return NetworkInboundView{}, err
	}
	application.RequestNetworkSync()
	return NetworkInboundView{NodeID: nodeID, Host: input.hosts[nodeID], Port: current.Port, RetiringPort: current.RetiringPort,
		AdvertisedHost: current.AdvertisedHost, AdvertisedPort: current.AdvertisedPort,
		Protocol: current.Protocol, ServerName: current.ServerName, InUse: input.targets[nodeID]}, nil
}

// ResumeNetwork releases an explicit runtime rollback. The next pass
// recomposes against the rolled-back base, leaving manual drafts untouched.
func (application *Service) ResumeNetwork(ctx context.Context, nodeID string) error {
	if err := application.database.SetNetworkPaused(ctx, nodeID, false); err != nil {
		return err
	}
	application.RequestNetworkSync()
	return nil
}

// RequestNetworkSync coalesces changes without blocking a save or a node session.
func (application *Service) RequestNetworkSync() {
	select {
	case application.networkChanges <- struct{}{}:
	default:
	}
}

func (application *Service) NetworkChanges() <-chan struct{} { return application.networkChanges }

// NetworkPlan is immutable. One rollout shares the routing, rule lists and link identities.
type NetworkPlan struct {
	receivers map[string][]string
	input     networkInput
	inbounds  map[string]store.NetworkInbound
}

func (application *Service) NetworkPlan(ctx context.Context) (*NetworkPlan, error) {
	application.policyMu.Lock()
	defer application.policyMu.Unlock()
	state, err := application.database.LoadNetworkState(ctx, true)
	if err != nil {
		return nil, err
	}
	input, err := newNetworkInput(state)
	if err != nil {
		return nil, err
	}
	updates, err := application.reserveInbounds(ctx, input, state.Inbounds)
	if err != nil {
		return nil, err
	}
	if len(updates) > 0 {
		if err := application.database.SaveNetworkInbounds(ctx, updates); err != nil {
			return nil, err
		}
	}
	return newNetworkPlan(input, append(state.Inbounds, updates...)), nil
}

func newNetworkPlan(input networkInput, inbounds []store.NetworkInbound) *NetworkPlan {
	plan := &NetworkPlan{receivers: map[string][]string{}, input: input, inbounds: make(map[string]store.NetworkInbound, len(inbounds))}
	for _, link := range input.links {
		if input.targets[link.To] {
			plan.receivers[link.From] = append(plan.receivers[link.From], link.To)
		}
	}
	for _, inbound := range inbounds {
		plan.inbounds[inbound.NodeID] = inbound
	}
	return plan
}

// Receivers are the next hops whose running configuration this node relies on.
func (plan *NetworkPlan) Receivers(id string) []string { return plan.receivers[id] }

func (plan *NetworkPlan) IsReceiver(id string) bool { return plan.input.targets[id] }

// Batches groups independent nodes, receivers before senders. Saving
// routing rejects cycles. A former participant may still need its overlay
// removed, even when the new graph has no edges.
func (plan *NetworkPlan) Batches() [][]store.NetworkNode {
	input := plan.input
	levels := make(map[string]int)
	var level func(string) int
	level = func(id string) int {
		if index, ok := levels[id]; ok {
			return index
		}
		index := 0
		for _, target := range plan.receivers[id] {
			index = max(index, level(target)+1)
		}
		levels[id] = index
		return index
	}
	var batches [][]store.NetworkNode
	for _, node := range input.nodes {
		if node.AppliedRevisionID == "" {
			continue
		}
		if !plan.managed(node.ID) && (node.AppliedParentID == "" || node.AppliedRevisionID == node.SavedRevisionID) {
			continue
		}
		index := level(node.ID)
		for len(batches) <= index {
			batches = append(batches, nil)
		}
		batches[index] = append(batches[index], node)
	}
	return batches
}

var ErrNetworkNodeUnavailable = errors.New("the node's address or applied configuration is temporarily unavailable")

func (plan *NetworkPlan) unavailable(nodeID string) bool {
	refs := plan.input.routing.Unresolved
	return refs != nil && slices.Contains(refs.Unavailable, nodeID)
}

func (plan *NetworkPlan) managed(nodeID string) bool {
	table := plan.input.table(nodeID)
	return plan.unavailable(nodeID) || plan.input.targets[nodeID] || len(table.Lines) != 0 || table.Rest != TargetDirect
}

func (application *Service) ComposeNetwork(ctx context.Context, nodeID string, document []byte) ([]byte, error) {
	plan, err := application.NetworkPlan(ctx)
	if err != nil {
		return nil, err
	}
	return plan.Compose(nodeID, document)
}

// Select tags from this exact base, never the pool of the previous running revision.
// The selected core checks version-specific support before installing the candidate.
func (plan *NetworkPlan) Compose(nodeID string, document []byte) ([]byte, error) {
	input := plan.input
	// A temporary loss of the source address must never turn a managed
	// policy into the bare manual configuration, even on a manual restart.
	if plan.unavailable(nodeID) {
		return nil, ErrNetworkNodeUnavailable
	}
	if !plan.managed(nodeID) {
		return composeNetwork(document, networkOverlay{})
	}
	result, err := convertInbounds(input.versions[nodeID], InboundRequest{PublicHost: input.hosts[nodeID], FinalStartupJSON: document, IncludeLocal: true})
	if err != nil {
		return nil, err
	}
	var tags []string
	for _, item := range result.Nodes {
		if !slices.Contains(tags, item.OriginTag) {
			tags = append(tags, item.OriginTag)
		}
	}
	overlay, err := input.overlay(nodeID, tags, plan.inbounds)
	if err != nil {
		return nil, err
	}
	return composeNetwork(document, overlay)
}

// StripNetwork removes the network's part from a configuration a node runs.
func (application *Service) StripNetwork(document []byte) ([]byte, bool, error) {
	return StripNetwork(document)
}

func (application *Service) networkInput(ctx context.Context) (networkInput, error) {
	state, err := application.database.LoadSubscriptionPreviewState(ctx)
	if err != nil {
		return networkInput{}, err
	}
	return newNetworkInput(state)
}

// Check both bases: automatic updates use the running revision and the
// next manual restart uses the saved file. Neither may reuse a proxy port.
func (application *Service) listenPorts(ctx context.Context, node string) (map[int]bool, error) {
	taken := map[int]bool{}
	file, err := application.database.ConfigurationFile(ctx, node)
	if err != nil {
		return nil, err
	}
	collect := func(document []byte) {
		parsed, err := configuration.Parse(document)
		if err != nil {
			return // A draft may still be incomplete.
		}
		inbounds, _ := parsed.Configuration()["inbounds"].([]any)
		for _, value := range inbounds {
			object, _ := value.(map[string]any)
			if object["tag"] == networkInboundTag || object["tag"] == nodeapi.RetiringInboundTag {
				continue
			}
			if port, ok := object["listen_port"].(json.Number); ok {
				if number, err := port.Int64(); err == nil {
					taken[int(number)] = true
				}
			}
		}
	}
	collect([]byte(file.Content))
	record, err := application.database.Node(ctx, node)
	if err != nil {
		return nil, err
	}
	if id := record.Report.Applied.RevisionID; id != "" && id != file.CanonicalRevisionID {
		applied, err := application.database.NodeRevision(ctx, node, id)
		if err != nil {
			return nil, err
		}
		collect(applied.Document)
	}
	return taken, nil
}

// randomReader reads from a function that fills a buffer.
type randomReader func([]byte) (int, error)

func (read randomReader) Read(buffer []byte) (int, error) {
	return read(buffer)
}

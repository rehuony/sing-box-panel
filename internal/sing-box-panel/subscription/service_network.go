// SPDX-License-Identifier: GPL-3.0-or-later

package subscription

import (
	"context"
	"crypto/ecdh"
	"encoding/base64"
	"encoding/binary"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"slices"

	"github.com/rehuony/sing-box-panel/internal/configuration"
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
	NodeID     string `json:"node_id"`
	Host       string `json:"host"`
	Port       int    `json:"port"`
	ServerName string `json:"server_name"`
	InUse      bool   `json:"in_use"`
}

// UpdateNetworkInboundRequest changes where a node's network inbound
// listens and whose handshake it borrows.
type UpdateNetworkInboundRequest struct {
	Port       int    `json:"port"`
	ServerName string `json:"server_name"`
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
	network := Network{RestartRequired: []string{}, Eligible: []string{}, Links: []NetworkLink{}, Inbounds: []NetworkInboundView{}}
	for _, node := range input.nodes {
		if node.SavedRevisionID != "" && node.AppliedRevisionID != "" && node.SavedRevisionID != node.AppliedRevisionID && node.SavedRevisionID != node.AppliedParentID {
			network.RestartRequired = append(network.RestartRequired, node.ID)
		}
		if input.router.fleet[node.ID] {
			network.Eligible = append(network.Eligible, node.ID)
		}
	}
	for _, link := range input.links {
		network.Links = append(network.Links, NetworkLink(link))
	}
	for _, inbound := range state.Inbounds {
		network.Inbounds = append(network.Inbounds, NetworkInboundView{NodeID: inbound.NodeID, Host: input.hosts[inbound.NodeID],
			Port: inbound.Port, ServerName: inbound.ServerName, InUse: input.targets[inbound.NodeID]})
	}
	return network, nil
}

// UpdateNetworkInbound changes a node's network inbound.
func (application *Service) UpdateNetworkInbound(ctx context.Context, nodeID string, request UpdateNetworkInboundRequest) (NetworkInboundView, error) {
	if request.Port < 1 || request.Port > 65535 {
		return NetworkInboundView{}, policyError("port", "invalid_value")
	}
	if !validRuleDomain(request.ServerName) || !validHost(request.ServerName) {
		return NetworkInboundView{}, policyError("server_name", "invalid_value")
	}
	current, err := application.database.NetworkInbound(ctx, nodeID)
	if err != nil {
		return NetworkInboundView{}, err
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
	updated, err := application.database.UpdateNetworkInbound(ctx, nodeID, request.Port, request.ServerName)
	if err != nil {
		return NetworkInboundView{}, err
	}
	application.RequestNetworkSync()
	network, err := application.Network(ctx)
	if err != nil {
		return NetworkInboundView{}, err
	}
	for _, inbound := range network.Inbounds {
		if inbound.NodeID == updated.NodeID {
			return inbound, nil
		}
	}
	return NetworkInboundView{NodeID: updated.NodeID, Port: updated.Port, ServerName: updated.ServerName}, nil
}

// validHost accepts a domain of labels joined by dots.
func validHost(value string) bool {
	_, err := store.NormalizePublishedHost(value)
	return err == nil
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
	input    networkInput
	inbounds map[string]store.NetworkInbound
}

func (application *Service) NetworkPlan(ctx context.Context) (*NetworkPlan, error) {
	state, err := application.database.LoadNetworkState(ctx, true)
	if err != nil {
		return nil, err
	}
	input, err := newNetworkInput(state)
	if err != nil {
		return nil, err
	}
	plan := &NetworkPlan{input: input, inbounds: make(map[string]store.NetworkInbound, len(state.Inbounds))}
	for _, inbound := range state.Inbounds {
		plan.inbounds[inbound.NodeID] = inbound
	}
	return plan, nil
}

// Batches groups independent nodes, receivers before senders. Saving
// routing rejects cycles. A former participant may still need its overlay
// removed, even when the new graph has no edges.
func (plan *NetworkPlan) Batches() [][]store.NetworkNode {
	input := plan.input
	next := make(map[string][]string)
	for _, link := range input.links {
		if input.targets[link.To] {
			next[link.From] = append(next[link.From], link.To)
		}
	}
	levels := make(map[string]int)
	var level func(string) int
	level = func(id string) int {
		if index, ok := levels[id]; ok {
			return index
		}
		index := 0
		for _, target := range next[id] {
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

func (plan *NetworkPlan) managed(nodeID string) bool {
	table := plan.input.table(nodeID)
	return plan.input.targets[nodeID] || len(table.Lines) != 0 || table.Rest != TargetDirect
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
	if !plan.managed(nodeID) {
		return composeNetwork(document, networkOverlay{})
	}
	result, err := convertInbounds(input.versions[nodeID], InboundRequest{PublicHost: input.hosts[nodeID], FinalStartupJSON: document})
	if err != nil {
		return nil, err
	}
	var tags []string
	for _, item := range result.Nodes {
		if !slices.Contains(tags, item.OriginTag) {
			tags = append(tags, item.OriginTag)
		}
	}
	return composeNetwork(document, input.overlay(nodeID, tags, plan.inbounds))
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

// reserveInbounds prepares only the new identities. A failed routing CAS never persists them.
func (application *Service) reserveInbounds(ctx context.Context, targets map[string]bool, existing []store.NetworkInbound) ([]store.NetworkInbound, error) {
	var reserved []store.NetworkInbound
	for _, inbound := range existing {
		delete(targets, inbound.NodeID)
	}
	for node := range targets {
		candidate, err := application.newNetworkInbound(ctx, node)
		if err != nil {
			return nil, err
		}
		reserved = append(reserved, candidate)
	}
	return reserved, nil
}

// newNetworkInbound draws a network inbound for node: a port its own
// configuration does not listen on and a fresh VLESS Reality identity.
func (application *Service) newNetworkInbound(ctx context.Context, node string) (store.NetworkInbound, error) {
	taken, err := application.listenPorts(ctx, node)
	if err != nil {
		return store.NetworkInbound{}, err
	}
	random := make([]byte, 2+8+16)
	if _, err := application.random(random); err != nil {
		return store.NetworkInbound{}, err
	}
	port := networkPortFirst + int(binary.BigEndian.Uint16(random[:2]))%networkPortCount
	for scanned := 0; taken[port]; scanned++ {
		if scanned >= networkPortCount {
			return store.NetworkInbound{}, policyError("port", "invalid_value")
		}
		port = networkPortFirst + (port-networkPortFirst+1)%networkPortCount
	}
	key, err := ecdh.X25519().GenerateKey(randomReader(application.random))
	if err != nil {
		return store.NetworkInbound{}, err
	}
	user := random[10:]
	user[6] = user[6]&0x0f | 0x40
	user[8] = user[8]&0x3f | 0x80
	encoded := hex.EncodeToString(user)
	return store.NetworkInbound{
		NodeID: node, Port: port, ServerName: defaultNetworkServerName,
		PrivateKey: base64.RawURLEncoding.EncodeToString(key.Bytes()),
		PublicKey:  base64.RawURLEncoding.EncodeToString(key.PublicKey().Bytes()),
		ShortID:    hex.EncodeToString(random[2:10]),
		UserID:     fmt.Sprintf("%s-%s-%s-%s-%s", encoded[:8], encoded[8:12], encoded[12:16], encoded[16:20], encoded[20:]),
		CreatedAt:  application.now().UTC(),
	}, nil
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
			if object["tag"] == networkInboundTag {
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

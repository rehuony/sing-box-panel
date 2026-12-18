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

// Network is the network the rules and the subscription configuration make:
// the entries and where each sends each kind of traffic, and the network
// inbounds of the fleet nodes entries send traffic to.
type Network struct {
	Entries  []NetworkEntry       `json:"entries"`
	Inbounds []NetworkInboundView `json:"inbounds"`
}

// NetworkEntry is one entry: the fleet node, the inbounds clients enter at,
// and where it sends the traffic of each rule set, in order, then the rest.
type NetworkEntry struct {
	NodeID      string         `json:"node_id"`
	InboundTags []string       `json:"inbound_tags"`
	Routes      []NetworkRoute `json:"routes"`
}

// NetworkInboundView is a fleet node's network inbound: where entries reach
// it and the site whose handshake it borrows. Host is empty while the node
// has no public host and reports no public IP. InUse tells whether an entry
// sends traffic to it now.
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

// Network reads the network, adding the network inbound each node entries
// send traffic to needs.
func (application *Service) Network(ctx context.Context) (Network, error) {
	input, err := application.networkInput(ctx)
	if err != nil {
		return Network{}, err
	}
	inbounds, err := application.networkInbounds(ctx, input)
	if err != nil {
		return Network{}, err
	}
	network := Network{Entries: []NetworkEntry{}, Inbounds: []NetworkInboundView{}}
	for _, entry := range input.entryOrder {
		network.Entries = append(network.Entries, NetworkEntry{NodeID: entry, InboundTags: input.entries[entry], Routes: input.routes(entry)})
	}
	targets := input.linkTargets()
	for _, inbound := range inbounds {
		network.Inbounds = append(network.Inbounds, NetworkInboundView{NodeID: inbound.NodeID, Host: input.hosts[inbound.NodeID],
			Port: inbound.Port, ServerName: inbound.ServerName, InUse: targets[inbound.NodeID]})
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
	updated, err := application.database.UpdateNetworkInbound(ctx, nodeID, request.Port, request.ServerName)
	if err != nil {
		return NetworkInboundView{}, err
	}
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

// ComposeNetwork returns a fleet node's configuration document with what
// the network adds to it, canonical, and the same document when it adds
// nothing.
func (application *Service) ComposeNetwork(ctx context.Context, nodeID string, document []byte) ([]byte, error) {
	input, err := application.networkInput(ctx)
	if err != nil {
		return nil, err
	}
	inbounds, err := application.networkInbounds(ctx, input)
	if err != nil {
		return nil, err
	}
	byNode := make(map[string]store.NetworkInbound, len(inbounds))
	for _, inbound := range inbounds {
		byNode[inbound.NodeID] = inbound
	}
	return composeNetwork(document, input.overlay(nodeID, byNode))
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
	nodes, err := application.database.NetworkNodes(ctx)
	if err != nil {
		return networkInput{}, err
	}
	return newNetworkInput(state, nodes)
}

// networkInbounds reads every network inbound after adding one to each
// node entries send traffic to that has none.
func (application *Service) networkInbounds(ctx context.Context, input networkInput) ([]store.NetworkInbound, error) {
	inbounds, err := application.database.NetworkInbounds(ctx)
	if err != nil {
		return nil, err
	}
	held := map[string]bool{}
	for _, inbound := range inbounds {
		held[inbound.NodeID] = true
	}
	added := false
	for node := range input.linkTargets() {
		if held[node] {
			continue
		}
		candidate, err := application.newNetworkInbound(ctx, node)
		if err != nil {
			return nil, err
		}
		if _, err := application.database.AddNetworkInbound(ctx, candidate); err != nil {
			return nil, err
		}
		added = true
	}
	if !added {
		return inbounds, nil
	}
	return application.database.NetworkInbounds(ctx)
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
	for taken[port] {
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

// listenPorts returns the ports a node's saved configuration listens on.
func (application *Service) listenPorts(ctx context.Context, node string) (map[int]bool, error) {
	taken := map[int]bool{}
	file, err := application.database.ConfigurationFile(ctx, node)
	if err != nil {
		return nil, err
	}
	parsed, err := configuration.Parse([]byte(file.Content))
	if err != nil {
		return taken, nil
	}
	inbounds, _ := parsed.Configuration()["inbounds"].([]any)
	for _, value := range inbounds {
		object, _ := value.(map[string]any)
		if port, ok := object["listen_port"].(json.Number); ok {
			if number, err := port.Int64(); err == nil {
				taken[int(number)] = true
			}
		}
	}
	return taken, nil
}

// randomReader reads from a function that fills a buffer.
type randomReader func([]byte) (int, error)

func (read randomReader) Read(buffer []byte) (int, error) {
	return read(buffer)
}

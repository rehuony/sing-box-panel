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
	"maps"
	"slices"

	"github.com/rehuony/sing-box-panel/internal/sing-box-panel/store"
)

const (
	networkVLESS       = "vless"
	networkShadowsocks = "shadowsocks"
	networkMethod      = "2022-blake3-aes-128-gcm"
)

// Allocate one independent credential per authorized sender. Derive the
// allowlist from the saved edges, including temporarily unavailable nodes,
// so losing an address does not destroy an identity. Never grant a peer
// through a group merely because the client can use that group.
func (application *Service) reserveInbounds(ctx context.Context, input networkInput, existing []store.NetworkInbound) ([]store.NetworkInbound, error) {
	r := input.router
	if refs := input.routing.Unresolved; refs != nil {
		r = newRouter(routingDocument{Groups: refs.Groups, Tables: refs.Tables}, routingWorld{})
	}
	senders := map[string][]store.NetworkNode{}
	for _, node := range input.nodes {
		for _, target := range r.table(r.unitOf(node.ID)).targets() {
			for _, id := range r.members(target) {
				if _, fleet := input.hosts[id]; fleet && node.ID != id {
					senders[id] = append(senders[id], node)
				}
			}
		}
	}
	current := map[string]store.NetworkInbound{}
	for _, inbound := range existing {
		current[inbound.NodeID] = inbound
	}
	var updates []store.NetworkInbound
	for _, node := range input.nodes {
		id := node.ID
		before, found := current[id]
		if !found && len(senders[id]) == 0 {
			continue
		}
		inbound := before
		if !found {
			var err error
			inbound, err = application.newNetworkInbound(ctx, id)
			if err != nil {
				return nil, err
			}
		}
		inbound.Peers = make(map[string]string, len(senders[id]))
		legacy, retiring := false, false
		for _, sender := range senders[id] {
			secret := before.Peers[sender.ID]
			if secret == "" {
				var err error
				secret, err = application.peerSecret(inbound.Protocol)
				if err != nil {
					return nil, err
				}
			}
			inbound.Peers[sender.ID] = secret
			// Without a verified report the sender may still need the old
			// listener. A missing revision is not a completed migration.
			if sender.AppliedRevisionID == "" {
				legacy = legacy || before.LegacyUserID != ""
				retiring = retiring || before.RetiringPort != 0
				continue
			}
			if before.LegacyUserID != "" && !legacy || before.RetiringPort != 0 && !retiring {
				running, err := application.database.NodeRevision(ctx, sender.ID, sender.AppliedRevisionID)
				if err != nil {
					return nil, err
				}
				var config struct {
					Outbounds []struct {
						Tag  string `json:"tag"`
						UUID string `json:"uuid"`
						Port int    `json:"server_port"`
					} `json:"outbounds"`
				}
				if err := json.Unmarshal(running.Document, &config); err != nil {
					return nil, err
				}
				for _, outbound := range config.Outbounds {
					if outbound.Tag != networkTagPrefix+id {
						continue
					}
					legacy = legacy || (before.LegacyUserID != "" && outbound.UUID == before.LegacyUserID)
					retiring = retiring || outbound.Port != inbound.PeerPort()
				}
			}
		}
		if !retiring {
			inbound.RetiringPort = 0
		}
		if !legacy {
			inbound.LegacyUserID = ""
		}
		for id := range before.Peers {
			if inbound.Peers[id] == "" {
				// Revocation takes precedence over upgrade continuity.
				inbound.LegacyUserID = ""
			}
		}
		if !found || !maps.Equal(before.Peers, inbound.Peers) || before.LegacyUserID != inbound.LegacyUserID || before.RetiringPort != inbound.RetiringPort {
			updates = append(updates, inbound)
		}
	}
	return updates, nil
}

func (application *Service) peerSecret(protocol string) (string, error) {
	var raw [16]byte
	if _, err := application.random(raw[:]); err != nil {
		return "", err
	}
	if protocol == networkShadowsocks {
		return base64.StdEncoding.EncodeToString(raw[:]), nil
	}
	raw[6] = raw[6]&0x0f | 0x40
	raw[8] = raw[8]&0x3f | 0x80
	return fmt.Sprintf("%x-%x-%x-%x-%x", raw[:4], raw[4:6], raw[6:8], raw[8:10], raw[10:]), nil
}

// Each receiver owns the REALITY key pair. Switching protocols or explicitly
// rotating the receiver also replaces all of its sender credentials.
func (application *Service) rotateReceiver(inbound *store.NetworkInbound) error {
	inbound.RetiringPort = 0
	inbound.LegacyUserID = ""
	inbound.Password = ""
	if inbound.Protocol == networkShadowsocks {
		password, err := application.peerSecret(networkShadowsocks)
		if err != nil {
			return err
		}
		inbound.PrivateKey, inbound.PublicKey, inbound.ShortID = "", "", ""
		inbound.Password = password
	} else {
		key, err := ecdh.X25519().GenerateKey(randomReader(application.random))
		if err != nil {
			return err
		}
		var short [8]byte
		if _, err := application.random(short[:]); err != nil {
			return err
		}
		inbound.PrivateKey = base64.RawURLEncoding.EncodeToString(key.Bytes())
		inbound.PublicKey = base64.RawURLEncoding.EncodeToString(key.PublicKey().Bytes())
		inbound.ShortID = hex.EncodeToString(short[:])
	}
	for _, id := range slices.Sorted(maps.Keys(inbound.Peers)) {
		secret, err := application.peerSecret(inbound.Protocol)
		if err != nil {
			return err
		}
		inbound.Peers[id] = secret
	}
	return nil
}

func (application *Service) newNetworkInbound(ctx context.Context, node string) (store.NetworkInbound, error) {
	taken, err := application.listenPorts(ctx, node)
	if err != nil {
		return store.NetworkInbound{}, err
	}
	var random [2]byte
	if _, err := application.random(random[:]); err != nil {
		return store.NetworkInbound{}, err
	}
	port := networkPortFirst + int(binary.BigEndian.Uint16(random[:]))%networkPortCount
	for scanned := 0; taken[port]; scanned++ {
		if scanned >= networkPortCount {
			return store.NetworkInbound{}, policyError("port", "invalid_value")
		}
		port = networkPortFirst + (port-networkPortFirst+1)%networkPortCount
	}
	inbound := store.NetworkInbound{
		NodeID: node, Port: port, Protocol: networkVLESS, ServerName: defaultNetworkServerName,
		Peers: map[string]string{}, CreatedAt: application.now().UTC(),
	}
	if err := application.rotateReceiver(&inbound); err != nil {
		return store.NetworkInbound{}, err
	}
	return inbound, nil
}

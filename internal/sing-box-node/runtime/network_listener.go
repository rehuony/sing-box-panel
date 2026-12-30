// SPDX-License-Identifier: GPL-3.0-or-later

package runtime

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net"
	"slices"
	"strconv"

	"github.com/rehuony/sing-box-panel/internal/nodeapi"
)

var ErrNetworkPortUnavailable = errors.New("network listener port unavailable")

type networkListener struct {
	network, address string
}

// Only panel-owned listeners have a known binding contract. The exact core
// still checks the user's protocol-specific options.
func networkListeners(config []byte) []networkListener {
	var doc struct {
		Inbounds []struct {
			Tag    string `json:"tag"`
			Type   string `json:"type"`
			Listen string `json:"listen"`
			Port   uint16 `json:"listen_port"`
		} `json:"inbounds"`
	}
	if json.Unmarshal(config, &doc) != nil {
		return nil
	}
	var listeners []networkListener
	for _, in := range doc.Inbounds {
		if in.Port == 0 || (in.Tag != nodeapi.NetworkInboundTag && in.Tag != nodeapi.RetiringInboundTag) {
			continue
		}
		addr := net.JoinHostPort(in.Listen, strconv.Itoa(int(in.Port)))
		listeners = append(listeners, networkListener{"tcp", addr})
		if in.Type == "shadowsocks" {
			listeners = append(listeners, networkListener{"udp", addr})
		}
	}
	return listeners
}

// Actually bind new sockets while the old process can still be left alone.
// Do not probe a live socket already owned by that process.
func (manager *Manager) checkListeners(ctx context.Context, config []byte) error {
	var owned []networkListener
	manager.mu.Lock()
	if manager.process != nil {
		owned = manager.process.listeners
	}
	manager.mu.Unlock()
	var lc net.ListenConfig
	for _, listener := range networkListeners(config) {
		if slices.Contains(owned, listener) {
			continue
		}
		var err error
		if listener.network == "tcp" {
			var socket net.Listener
			socket, err = lc.Listen(ctx, listener.network, listener.address)
			if err == nil {
				err = socket.Close()
			}
		} else {
			var socket net.PacketConn
			socket, err = lc.ListenPacket(ctx, listener.network, listener.address)
			if err == nil {
				err = socket.Close()
			}
		}
		if err != nil {
			return fmt.Errorf("%w: %s %s: %w", ErrNetworkPortUnavailable, listener.network, listener.address, err)
		}
	}
	return nil
}

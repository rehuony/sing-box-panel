// SPDX-License-Identifier: GPL-3.0-or-later

package hostnetwork

import (
	"context"
	"errors"
	"net"
	"os"
	"time"
)

// DirectDialer keeps control and measurement traffic independent of the
// installed routing graph. DNS uses separate sockets, so mark those too.
func DirectDialer(timeout time.Duration) *net.Dialer {
	d := &net.Dialer{Timeout: timeout, Resolver: net.DefaultResolver}
	if os.Getenv("SING_BOX_SYSTEMD_SCOPE") == "system" {
		d.Control = directSocket
		dns := &net.Dialer{Timeout: timeout, Control: directSocket}
		d.Resolver = &net.Resolver{PreferGo: true, Dial: dns.DialContext}
	}
	return d
}

// A native TUN clears the virtual device on close. nftables and routing
// policy rules survive SIGKILL, so remember the exact objects the core made.
// This record is meaningful only within the same boot and net namespace.
type reservation struct {
	Handle   uint64 `json:"nft_handle,omitempty"`
	Redirect uint32 `json:"redirect_table,omitempty"`
}

func (m *Manager) Active() bool {
	if !m.Tun() || m.state.Network == nil {
		return false
	}
	iface, err := net.InterfaceByName(Interface)
	return err == nil && iface.Flags&net.FlagUp != 0
}

// Preflight makes no changes to the namespace or the stored policy.
func (m *Manager) Preflight(ctx context.Context) error {
	if m.unavailable != "" {
		return errors.New(m.unavailable)
	}
	return preflight(ctx)
}

func (m *Manager) Prepare(ctx context.Context, running bool) error {
	if m.unavailable != "" {
		return errors.New(m.unavailable)
	}
	if reason := m.device(); reason != "" {
		return errors.New(reason)
	}
	if !running {
		if err := m.Cleanup(ctx); err != nil {
			return err
		}
	}
	if m.state.Network != nil {
		if err := checkTunIPv6(); err != nil {
			return err
		}
		if !m.Active() {
			return errors.New("the managed TUN interface is missing")
		}
		return verifyNetwork(ctx, m.state.Network)
	}
	if err := preflight(ctx); err != nil {
		return err
	}
	s := m.state
	s.Network = &reservation{}
	return m.save(s)
}

var errPolicyPending = errors.New("TUN routing policy is not ready")

// Track runs after the core's process health window. A live process can
// still be initializing its device and policy, especially on a cold start.
// Wait only for those objects, never for a conflicting policy to disappear.
func (m *Manager) Track(ctx context.Context) error {
	ctx, cancel := context.WithTimeout(ctx, 3*time.Second)
	defer cancel()
	tick := time.NewTicker(50 * time.Millisecond)
	defer tick.Stop()
	for {
		if m.Active() {
			owned, err := inspectNetwork(ctx)
			if err == nil {
				s := m.state
				s.Network = owned
				return m.save(s)
			}
			if !errors.Is(err, errPolicyPending) {
				return err
			}
		}
		select {
		case <-ctx.Done():
			return errors.Join(errPolicyPending, ctx.Err())
		case <-tick.C:
		}
	}
}

// Cleanup is only called after the previous core has exited. Never sweep
// unrelated network state or remove a live interface.
func (m *Manager) Cleanup(ctx context.Context) error {
	if m.state.Network == nil {
		return nil
	}
	if m.unavailable != "" {
		return errors.New(m.unavailable)
	}
	ctx, cancel := context.WithTimeout(ctx, 5*time.Second)
	defer cancel()
	if err := cleanNetwork(ctx, m.state.Network); err != nil {
		return err
	}
	s := m.state
	s.Network = nil
	return m.save(s)
}

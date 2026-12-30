// SPDX-License-Identifier: GPL-3.0-or-later

// The public IP detector resolves a bounded, cached public endpoint hint. The
// hint is never used to change a listener or an explicit operator override.

package host

import (
	"context"
	"net"
	"net/http"
	"net/netip"
	"sync"
	"time"

	"github.com/rehuony/sing-box-panel/internal/geo"
	"github.com/rehuony/sing-box-panel/internal/nodeapi"
	"github.com/rehuony/sing-box-panel/internal/sing-box-node/hostnetwork"
)

// publicIPRefreshInterval is how often Run refreshes the hint, and how long
// before the hint expires it replaces it, so Cached has no gap between
// refreshes.
const publicIPRefreshInterval = 30 * time.Second

const publicIPTimeout = 3 * time.Second

// PublicEndpoint holds one IP.SB response. Location is read-only and can
// be absent even when the public IP is known.
type PublicEndpoint struct {
	IP       string
	Location *nodeapi.PublicLocation
}

type PublicIPDetector struct {
	mu       sync.Mutex
	client   *http.Client
	now      func() time.Time
	value    PublicEndpoint
	expires  time.Time
	inflight chan struct{}
}

func NewPublicIPDetector() *PublicIPDetector {
	transport := http.DefaultTransport.(*http.Transport).Clone()
	// A proxy from the environment would report its own exit instead of this host's.
	transport.Proxy = nil
	transport.DialContext = preferIPv4(hostnetwork.DirectDialer(publicIPTimeout).DialContext)
	return &PublicIPDetector{client: &http.Client{
		Transport:     transport,
		Timeout:       publicIPTimeout,
		CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse },
	}, now: time.Now}
}

type dialFunc func(context.Context, string, string) (net.Conn, error)

// The exit can become a published subscription host. Prefer IPv4 for existing
// clients, reserving time for an IPv6-only route without sending two requests.
func preferIPv4(dial dialFunc) dialFunc {
	return func(ctx context.Context, _, address string) (net.Conn, error) {
		ctx, cancel := context.WithTimeout(ctx, publicIPTimeout)
		defer cancel()
		v4, stop := context.WithTimeout(ctx, publicIPTimeout/2)
		conn, err := dial(v4, "tcp4", address)
		stop()
		if err == nil || ctx.Err() != nil {
			return conn, err
		}
		return dial(ctx, "tcp6", address)
	}
}

// Resolve coalesces simultaneous requests and negatively caches failures. No
// credentials, panel URL, node information or user-supplied URL are sent.
func (d *PublicIPDetector) Resolve(ctx context.Context) string {
	return d.resolve(ctx, 0).IP
}

// resolve detects again once the hint expires within margin. A detection
// that fails while the hint has not expired keeps it, to be retried later.
func (d *PublicIPDetector) resolve(ctx context.Context, margin time.Duration) PublicEndpoint {
	for {
		d.mu.Lock()
		if ctx.Err() != nil {
			d.mu.Unlock()
			return PublicEndpoint{}
		}
		if d.now().Add(margin).Before(d.expires) {
			value := d.value
			d.mu.Unlock()
			return value
		}
		if pending := d.inflight; pending != nil {
			d.mu.Unlock()
			select {
			case <-ctx.Done():
				return PublicEndpoint{}
			case <-pending:
				continue
			}
		}
		d.inflight = make(chan struct{})
		d.mu.Unlock()
		// Even a malformed location can accompany a valid new IP. Replace
		// both fields together so the previous exit's city never follows it.
		ip, location, _ := geo.Lookup(ctx, d.client, netip.Addr{})
		d.mu.Lock()
		if ip.IsValid() {
			d.value = PublicEndpoint{IP: ip.String(), Location: location}
			d.expires = d.now().Add(5 * time.Minute)
		} else if !d.now().Before(d.expires) {
			d.value = PublicEndpoint{}
			d.expires = d.now().Add(publicIPRefreshInterval)
		}
		value := d.value
		close(d.inflight)
		d.inflight = nil
		d.mu.Unlock()
		return value
	}
}

// Cached never waits for network I/O and never returns expired evidence.
func (d *PublicIPDetector) Cached() PublicEndpoint {
	d.mu.Lock()
	defer d.mu.Unlock()
	if d.now().Before(d.expires) {
		return d.value
	}
	return PublicEndpoint{}
}

// Run owns proactive refreshes for the server lifetime, replacing the hint
// before it expires so a node never reports an empty one between refreshes.
func (d *PublicIPDetector) Run(ctx context.Context) {
	ticker := time.NewTicker(publicIPRefreshInterval)
	defer ticker.Stop()
	for {
		d.resolve(ctx, publicIPRefreshInterval)
		select {
		case <-ctx.Done():
			return
		case <-ticker.C:
		}
	}
}

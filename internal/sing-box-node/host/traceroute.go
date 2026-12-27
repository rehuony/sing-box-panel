// SPDX-License-Identifier: GPL-3.0-or-later

package host

import (
	"context"
	"errors"
	"net/netip"
	"time"

	"github.com/rehuony/sing-box-panel/internal/sing-box-node/hostnetwork"
)

// A trace sends traceAttempts datagrams with each time to live up to
// maximumHops, every time to live at once, and waits traceTimeout for each
// answer, so a whole trace takes a few seconds.
const (
	maximumHops   = 30
	traceAttempts = 3
	traceTimeout  = time.Second
	// tracePort is the first destination port, as traceroute's; each time to
	// live and attempt takes the next, so an answer names its datagram.
	tracePort = 33434
)

var (
	ErrTraceUnsupported = errors.New("route tracing is not supported on this system")
	ErrTraceFailed      = errors.New("route tracing failed")
	ErrTraceHost        = errors.New("the host to trace does not resolve to a unicast address")
)

// Hop is what one time to live found.
type Hop struct {
	TTL      int
	Address  netip.Addr
	Sent     int
	Received int
	// RoundTrip is the median time an answer took; zero when none came.
	RoundTrip time.Duration
}

// Route is a trace to Address.
type Route struct {
	Address netip.Addr
	Hops    []Hop
	Reached bool
}

// TraceRoute resolves host once and traces the way to it.
func TraceRoute(ctx context.Context, host string) (Route, error) {
	resolving, cancel := context.WithTimeout(ctx, 3*time.Second)
	addresses, err := hostnetwork.DirectDialer(3*time.Second).Resolver.LookupNetIP(resolving, "ip", host)
	cancel()
	if err != nil || len(addresses) == 0 {
		return Route{}, ErrTraceHost
	}
	address := addresses[0].Unmap()
	if !address.IsGlobalUnicast() && !address.IsLoopback() {
		return Route{}, ErrTraceHost
	}
	hops, reached, err := trace(ctx, address)
	if err != nil {
		return Route{}, err
	}
	return Route{Address: address, Hops: hops, Reached: reached}, nil
}

// trim keeps the hops up to the one the destination answered, or up to the
// last hop that answered at all.
func trim(hops []Hop, reachedAt int) []Hop {
	if reachedAt > 0 {
		return hops[:reachedAt]
	}
	last := 0
	for index, hop := range hops {
		if hop.Received > 0 {
			last = index + 1
		}
	}
	return hops[:last]
}

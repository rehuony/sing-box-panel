// SPDX-License-Identifier: GPL-3.0-or-later

//go:build linux

package host

import (
	"net/netip"
	"testing"
)

func TestTraceRouteReachesALoopbackHostInOneHop(t *testing.T) {
	for _, host := range []string{"127.0.0.1", "::1"} {
		route, err := TraceRoute(t.Context(), host)
		if host == "::1" && err == ErrTraceFailed {
			t.Log("no IPv6 loopback here")
			continue
		}
		if err != nil {
			t.Fatalf("TraceRoute(%s) error = %v", host, err)
		}
		want := netip.MustParseAddr(host)
		if route.Address != want || !route.Reached || len(route.Hops) != 1 || route.Hops[0].Address != want ||
			route.Hops[0].Received != traceAttempts || route.Hops[0].RoundTrip <= 0 {
			t.Fatalf("TraceRoute(%s) = %+v", host, route)
		}
	}
}

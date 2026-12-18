// SPDX-License-Identifier: GPL-3.0-or-later

//go:build !linux

package host

import (
	"context"
	"net/netip"
)

// Only Linux reports ICMP errors to an unprivileged UDP socket.
func trace(context.Context, netip.Addr) ([]Hop, bool, error) {
	return nil, false, ErrTraceUnsupported
}

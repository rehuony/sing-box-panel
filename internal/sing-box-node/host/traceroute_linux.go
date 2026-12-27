// SPDX-License-Identifier: GPL-3.0-or-later

//go:build linux

package host

import (
	"context"
	"encoding/binary"
	"errors"
	"net/netip"
	"slices"
	"sync"
	"time"

	"github.com/rehuony/sing-box-panel/internal/sing-box-node/hostnetwork"
	"golang.org/x/sys/unix"
)

// ICMP answers, by origin: a hop's time to live ran out, or the destination
// has no listener on the port.
const (
	icmpTimeExceeded     = 11
	icmpUnreachable      = 3
	icmpPortUnreachable  = 3
	icmp6TimeExceeded    = 3
	icmp6Unreachable     = 1
	icmp6PortUnreachable = 4
	// pollSlice bounds one wait, so a cancelled trace ends soon.
	pollSlice = 200 * time.Millisecond
	// extendedErrorSize is the size of struct sock_extended_err, which the
	// offender's address follows.
	extendedErrorSize = 16
)

// answer is the ICMP error one datagram drew.
type answer struct {
	from    netip.Addr
	took    time.Duration
	reached bool
}

// trace sends every time to live at once over its own UDP socket, which
// reports the ICMP errors its datagrams draw on its error queue; this needs
// no privilege.
func trace(ctx context.Context, address netip.Addr) ([]Hop, bool, error) {
	hops := make([]Hop, maximumHops)
	reached := make([]bool, maximumHops)
	failures := make([]error, maximumHops)
	var wait sync.WaitGroup
	for index := range maximumHops {
		wait.Go(func() { hops[index], reached[index], failures[index] = traceHop(ctx, address, index+1) })
	}
	wait.Wait()
	if err := ctx.Err(); err != nil {
		return nil, false, err
	}
	if err := errors.Join(failures...); err != nil {
		return nil, false, err
	}
	reachedAt := slices.Index(reached, true) + 1
	return trim(hops, reachedAt), reachedAt > 0, nil
}

func traceHop(ctx context.Context, address netip.Addr, ttl int) (Hop, bool, error) {
	hop := Hop{TTL: ttl, Sent: traceAttempts}
	family, level, hopsOption, errorsOption := unix.AF_INET, unix.IPPROTO_IP, unix.IP_TTL, unix.IP_RECVERR
	if address.Is6() {
		family, level, hopsOption, errorsOption = unix.AF_INET6, unix.IPPROTO_IPV6, unix.IPV6_UNICAST_HOPS, unix.IPV6_RECVERR
	}
	fd, err := unix.Socket(family, unix.SOCK_DGRAM|unix.SOCK_CLOEXEC|unix.SOCK_NONBLOCK, unix.IPPROTO_UDP)
	if err != nil {
		return hop, false, ErrTraceFailed
	}
	defer func() { _ = unix.Close(fd) }()
	if hostnetwork.MarkDirect(fd) != nil || unix.SetsockoptInt(fd, level, hopsOption, ttl) != nil || unix.SetsockoptInt(fd, level, errorsOption, 1) != nil {
		return hop, false, ErrTraceUnsupported
	}
	var times []time.Duration
	reached := false
	for attempt := range traceAttempts {
		port := tracePort + (ttl-1)*traceAttempts + attempt
		start := time.Now()
		// A datagram the host refuses at once, such as one it has no route for, draws no answer.
		if unix.Sendto(fd, []byte("sing-box-node"), 0, sockaddr(address, port)) != nil {
			continue
		}
		got, ok := await(ctx, fd, port, start)
		if ctx.Err() != nil {
			return hop, false, ctx.Err()
		}
		if !ok {
			continue
		}
		times = append(times, got.took)
		if !hop.Address.IsValid() {
			hop.Address = got.from
		}
		reached = reached || got.reached || got.from == address
	}
	hop.Received = len(times)
	if len(times) > 0 {
		slices.Sort(times)
		hop.RoundTrip = times[len(times)/2]
	}
	return hop, reached, nil
}

func sockaddr(address netip.Addr, port int) unix.Sockaddr {
	if address.Is4() {
		return &unix.SockaddrInet4{Port: port, Addr: address.As4()}
	}
	return &unix.SockaddrInet6{Port: port, Addr: address.As16()}
}

// await reads the socket's error queue until the datagram sent to port is
// answered or traceTimeout passes; answers to earlier datagrams are dropped.
func await(ctx context.Context, fd, port int, start time.Time) (answer, bool) {
	deadline := start.Add(traceTimeout)
	buffer := make([]byte, 64)
	control := make([]byte, 512)
	for ctx.Err() == nil {
		left := time.Until(deadline)
		if left <= 0 {
			return answer{}, false
		}
		polled := []unix.PollFd{{Fd: int32(fd)}}
		ready, err := unix.Poll(polled, int(min(left, pollSlice).Milliseconds())+1)
		if errors.Is(err, unix.EINTR) || (err == nil && ready == 0) {
			continue
		}
		if err != nil || polled[0].Revents&unix.POLLERR == 0 {
			return answer{}, false
		}
		_, controlLength, _, destination, err := unix.Recvmsg(fd, buffer, control, unix.MSG_ERRQUEUE)
		if err != nil {
			continue
		}
		took := time.Since(start)
		if destinationPort(destination) != port {
			continue
		}
		if got, ok := parseError(control[:controlLength]); ok {
			got.took = took
			return got, true
		}
	}
	return answer{}, false
}

func destinationPort(destination unix.Sockaddr) int {
	switch value := destination.(type) {
	case *unix.SockaddrInet4:
		return value.Port
	case *unix.SockaddrInet6:
		return value.Port
	}
	return -1
}

// parseError reads the extended error the kernel queued: the ICMP type and
// code, then the address of the hop that sent it.
func parseError(control []byte) (answer, bool) {
	messages, err := unix.ParseSocketControlMessage(control)
	if err != nil {
		return answer{}, false
	}
	for _, message := range messages {
		data := message.Data
		ipv4 := message.Header.Level == unix.IPPROTO_IP && message.Header.Type == unix.IP_RECVERR
		ipv6 := message.Header.Level == unix.IPPROTO_IPV6 && message.Header.Type == unix.IPV6_RECVERR
		if (!ipv4 && !ipv6) || len(data) < extendedErrorSize+4 {
			continue
		}
		origin, kind, code := data[4], data[5], data[6]
		offender := data[extendedErrorSize:]
		var from netip.Addr
		switch binary.NativeEndian.Uint16(offender) {
		case unix.AF_INET:
			if len(offender) >= 8 {
				from = netip.AddrFrom4([4]byte(offender[4:8]))
			}
		case unix.AF_INET6:
			if len(offender) >= 24 {
				from = netip.AddrFrom16([16]byte(offender[8:24])).Unmap()
			}
		}
		switch {
		case origin == unix.SO_EE_ORIGIN_ICMP && kind == icmpTimeExceeded,
			origin == unix.SO_EE_ORIGIN_ICMP6 && kind == icmp6TimeExceeded:
			return answer{from: from}, from.IsValid()
		case origin == unix.SO_EE_ORIGIN_ICMP && kind == icmpUnreachable,
			origin == unix.SO_EE_ORIGIN_ICMP6 && kind == icmp6Unreachable:
			port := (origin == unix.SO_EE_ORIGIN_ICMP && code == icmpPortUnreachable) ||
				(origin == unix.SO_EE_ORIGIN_ICMP6 && code == icmp6PortUnreachable)
			return answer{from: from, reached: port}, from.IsValid()
		}
	}
	return answer{}, false
}

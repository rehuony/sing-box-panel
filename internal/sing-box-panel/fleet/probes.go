// SPDX-License-Identifier: GPL-3.0-or-later

package fleet

import (
	"context"
	"errors"
	"net/netip"
	"slices"
	"strings"
	"sync"
	"time"

	"github.com/rehuony/sing-box-panel/internal/nodeapi"
)

// The bounds of one probe report: a node measures at most this many exits,
// with at most this many connections to each, none of them slower than its
// timeout.
const (
	maximumProbeResults  = nodeapi.MaximumExits
	maximumProbeAttempts = 100
	maximumProbeTime     = time.Minute
	// staleProbeAge is three of the nodes' rounds: a reading older than it
	// is the entry's last, kept and marked.
	staleProbeAge = 3 * nodeapi.ProbeInterval
)

var errInvalidProbeReport = errors.New("invalid probe report")

// LinkProbe is how an entry last reached one of its exits. The panel keeps
// the latest round of each node in memory and times it by its arrival, so a
// node's clock does not decide whether it is current.
type LinkProbe struct {
	ProxyTCP    *bool          `json:"proxy_tcp,omitempty"`
	ProxyUDP    *bool          `json:"proxy_udp,omitempty"`
	EntryNodeID string         `json:"entry_node_id"`
	ExitID      string         `json:"exit_id"`
	Sent        uint32         `json:"sent"`
	Received    uint32         `json:"received"`
	RoundTrip   *time.Duration `json:"-"`
	MeasuredAt  time.Time      `json:"measured_at"`
	Stale       bool           `json:"stale"`
}

// A link's history is kept in memory for a day, as the rounds of each five
// minutes summed into one bucket; a restart of the panel starts it again.
const (
	ProbeBucketSpan = 5 * time.Minute
	probeHistory    = 24 * time.Hour
)

// ProbeBucket sums the rounds an entry measured one exit in during five
// minutes.
type ProbeBucket struct {
	Start    time.Time `json:"start"`
	Rounds   uint32    `json:"rounds"`
	Sent     uint32    `json:"sent"`
	Received uint32    `json:"received"`
	// RoundTrip is the mean of the rounds' median times, over the rounds in
	// which a connection opened; nil when none did.
	RoundTrip *time.Duration `json:"-"`
	// opened counts the rounds RoundTrip averages, total their sum.
	opened uint32
	total  time.Duration
}

type probes struct {
	mu      sync.Mutex
	byEntry map[string][]LinkProbe
	// history holds each entry's buckets by exit, oldest first.
	history map[string]map[string][]ProbeBucket
}

// keep adds a round to the entry's history and drops what is older than a
// day, so an exit the entry stopped measuring leaves it within a day.
func (probes *probes) keep(nodeID string, round []LinkProbe, now time.Time) {
	if probes.history == nil {
		probes.history = map[string]map[string][]ProbeBucket{}
	}
	exits := probes.history[nodeID]
	if exits == nil {
		exits = map[string][]ProbeBucket{}
		probes.history[nodeID] = exits
	}
	start := now.Truncate(ProbeBucketSpan)
	for _, probe := range round {
		buckets := exits[probe.ExitID]
		if len(buckets) == 0 || !buckets[len(buckets)-1].Start.Equal(start) {
			buckets = append(buckets, ProbeBucket{Start: start})
		}
		bucket := &buckets[len(buckets)-1]
		bucket.Rounds++
		bucket.Sent += probe.Sent
		bucket.Received += probe.Received
		if probe.RoundTrip != nil {
			bucket.opened++
			bucket.total += *probe.RoundTrip
		}
		exits[probe.ExitID] = buckets
	}
	cutoff := now.Add(-probeHistory)
	for exit, buckets := range exits {
		first := 0
		for first < len(buckets) && !buckets[first].Start.After(cutoff) {
			first++
		}
		if first == len(buckets) {
			delete(exits, exit)
			continue
		}
		exits[exit] = slices.Clip(buckets[first:])
	}
}

// Discard current measurements in both directions when either end
// changes bundle or reconnects. The historical samples remain valid.
func (probes *probes) invalidate(nodeID string) {
	probes.mu.Lock()
	defer probes.mu.Unlock()
	delete(probes.byEntry, nodeID)
	for entry, round := range probes.byEntry {
		probes.byEntry[entry] = slices.DeleteFunc(round, func(probe LinkProbe) bool { return probe.ExitID == nodeID })
	}
}

// recordProbes keeps a node's latest round of measurements.
func (service *Service) recordProbes(nodeID string, report *nodeapi.ProbeReport) error {
	results := report.GetResults()
	if len(results) > maximumProbeResults {
		return errInvalidProbeReport
	}
	now := service.now().UTC()
	round := make([]LinkProbe, 0, len(results))
	for _, result := range results {
		sent, received := result.GetSent(), result.GetReceived()
		if !nodeapi.BoundedText(result.GetExitId(), nodeapi.MaximumExitIDBytes) || result.GetExitId() == "" || sent == 0 || sent > maximumProbeAttempts ||
			received > sent || (received > 0) != (result.GetRoundTrip() != nil) {
			return errInvalidProbeReport
		}
		probe := LinkProbe{EntryNodeID: nodeID, ProxyTCP: result.ProxyTcp, ProxyUDP: result.ProxyUdp, ExitID: result.GetExitId(), Sent: sent, Received: received, MeasuredAt: now}
		if received > 0 {
			roundTrip := result.GetRoundTrip().AsDuration()
			if !result.GetRoundTrip().IsValid() || roundTrip < 0 || roundTrip > maximumProbeTime {
				return errInvalidProbeReport
			}
			probe.RoundTrip = &roundTrip
		}
		round = append(round, probe)
	}
	service.probes.mu.Lock()
	defer service.probes.mu.Unlock()
	if service.probes.byEntry == nil {
		service.probes.byEntry = map[string][]LinkProbe{}
	}
	service.probes.byEntry[nodeID] = round
	service.probes.keep(nodeID, round, now)
	return nil
}

// ProbeHistory returns the last day of how entry reached exit, oldest first.
func (service *Service) ProbeHistory(entry, exit string) []ProbeBucket {
	cutoff := service.now().Add(-probeHistory)
	service.probes.mu.Lock()
	defer service.probes.mu.Unlock()
	var history []ProbeBucket
	for _, bucket := range service.probes.history[entry][exit] {
		if !bucket.Start.After(cutoff) {
			continue
		}
		if bucket.opened > 0 {
			mean := bucket.total / time.Duration(bucket.opened)
			bucket.RoundTrip = &mean
		}
		history = append(history, bucket)
	}
	return history
}

// The bounds of a route a node traces.
const maximumRouteHops = 30

// RouteHop is what one time to live of a trace found.
type RouteHop struct {
	TTL      uint32 `json:"ttl"`
	Address  string `json:"address,omitempty"`
	Sent     uint32 `json:"sent"`
	Received uint32 `json:"received"`
	// RoundTrip is the median time an answer took; nil when none came.
	RoundTrip *time.Duration `json:"-"`
}

// Route is the way from a node to an address, hop by hop.
type Route struct {
	Address string     `json:"address"`
	Reached bool       `json:"reached"`
	Hops    []RouteHop `json:"hops"`
}

// TraceRoute has nodeID trace the way to host.
func (service *Service) TraceRoute(ctx context.Context, nodeID, host string) (Route, error) {
	outcome, err := service.run(ctx, nodeID, &nodeapi.Command_TraceRoute{TraceRoute: &nodeapi.TraceRoute{Host: host}})
	if err != nil {
		return Route{}, err
	}
	traced := outcome.GetRoute()
	if traced == nil || len(traced.GetHops()) > maximumRouteHops {
		return Route{}, errUnexpectedResult
	}
	address, err := netip.ParseAddr(traced.GetAddress())
	if err != nil {
		return Route{}, errUnexpectedResult
	}
	route := Route{Address: address.String(), Reached: traced.GetReached(), Hops: []RouteHop{}}
	for index, hop := range traced.GetHops() {
		sent, received := hop.GetSent(), hop.GetReceived()
		if hop.GetTtl() != uint32(index+1) || sent == 0 || sent > maximumProbeAttempts || received > sent ||
			(received > 0) != (hop.GetRoundTrip() != nil) || (received > 0) != (hop.GetAddress() != "") {
			return Route{}, errUnexpectedResult
		}
		value := RouteHop{TTL: hop.GetTtl(), Sent: sent, Received: received}
		if received > 0 {
			from, err := netip.ParseAddr(hop.GetAddress())
			roundTrip := hop.GetRoundTrip().AsDuration()
			if err != nil || !hop.GetRoundTrip().IsValid() || roundTrip < 0 || roundTrip > maximumProbeTime {
				return Route{}, errUnexpectedResult
			}
			value.Address, value.RoundTrip = from.String(), &roundTrip
		}
		route.Hops = append(route.Hops, value)
	}
	return route, nil
}

// Probes returns every entry's latest measurements, by entry and exit.
func (service *Service) Probes() []LinkProbe {
	now := service.now()
	service.probes.mu.Lock()
	defer service.probes.mu.Unlock()
	var all []LinkProbe
	for _, round := range service.probes.byEntry {
		for _, probe := range round {
			probe.Stale = now.Sub(probe.MeasuredAt) > staleProbeAge
			all = append(all, probe)
		}
	}
	slices.SortFunc(all, func(a, b LinkProbe) int {
		if order := strings.Compare(a.EntryNodeID, b.EntryNodeID); order != 0 {
			return order
		}
		return strings.Compare(a.ExitID, b.ExitID)
	})
	return all
}

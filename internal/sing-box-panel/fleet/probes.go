// SPDX-License-Identifier: GPL-3.0-or-later

package fleet

import (
	"errors"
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
	maximumProbeResults  = 256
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
	EntryNodeID string         `json:"entry_node_id"`
	ExitID      string         `json:"exit_id"`
	Sent        uint32         `json:"sent"`
	Received    uint32         `json:"received"`
	RoundTrip   *time.Duration `json:"-"`
	MeasuredAt  time.Time      `json:"measured_at"`
	Stale       bool           `json:"stale"`
}

type probes struct {
	mu      sync.Mutex
	byEntry map[string][]LinkProbe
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
		if !boundedText(result.GetExitId(), 128) || result.GetExitId() == "" || sent == 0 || sent > maximumProbeAttempts ||
			received > sent || (received > 0) != (result.GetRoundTrip() != nil) {
			return errInvalidProbeReport
		}
		probe := LinkProbe{EntryNodeID: nodeID, ExitID: result.GetExitId(), Sent: sent, Received: received, MeasuredAt: now}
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
	return nil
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

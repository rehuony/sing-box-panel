// SPDX-License-Identifier: GPL-3.0-or-later

package agent

import (
	"context"
	"encoding/json"
	"net"
	"slices"
	"strconv"
	"strings"
	"sync"
	"time"

	"google.golang.org/protobuf/types/known/durationpb"
	"google.golang.org/protobuf/types/known/timestamppb"

	"github.com/rehuony/sing-box-panel/internal/nodeapi"
	"github.com/rehuony/sing-box-panel/internal/sing-box-node/hostnetwork"
)

// The node measures how it reaches its network exits: every round it opens a
// few TCP connections to each exit its applied configuration dials itself,
// and reports how many opened and how long the median one took. An exit
// reached over UDP, or through another outbound, is not measured: a TCP
// connection would not stand for the way the traffic goes.
const (
	probeAttempts = 4
	probeSpacing  = 250 * time.Millisecond
	probeTimeout  = 2 * time.Second
	// probeParallel exits are measured at once, and a round measures at most
	// maximumProbeTargets.
	probeParallel       = 16
	maximumProbeTargets = nodeapi.MaximumExits
)

// udpOutbounds are the outbound types that carry their traffic over UDP.
var udpOutbounds = []string{"hysteria", "hysteria2", "tuic", "wireguard"}

type probeTarget struct {
	exitID string
	host   string
	port   uint16
}

// probeTargets reads the exits a configuration dials over TCP itself.
func probeTargets(document []byte) []probeTarget {
	var parsed struct {
		Outbounds []json.RawMessage `json:"outbounds"`
	}
	if json.Unmarshal(document, &parsed) != nil {
		return nil
	}
	var targets []probeTarget
	for _, raw := range parsed.Outbounds {
		var outbound struct {
			Tag        string `json:"tag"`
			Type       string `json:"type"`
			Server     string `json:"server"`
			ServerPort uint16 `json:"server_port"`
			Detour     string `json:"detour"`
			QUIC       bool   `json:"quic"`
			Transport  struct {
				Type string `json:"type"`
			} `json:"transport"`
		}
		if json.Unmarshal(raw, &outbound) != nil {
			continue
		}
		exitID, network := strings.CutPrefix(outbound.Tag, nodeapi.NetworkTagPrefix)
		if !network || exitID == "" || outbound.Server == "" || outbound.ServerPort == 0 || outbound.Detour != "" ||
			slices.Contains(udpOutbounds, outbound.Type) || outbound.QUIC || outbound.Transport.Type == "quic" {
			continue
		}
		targets = append(targets, probeTarget{exitID: exitID, host: outbound.Server, port: outbound.ServerPort})
		if len(targets) == maximumProbeTargets {
			break
		}
	}
	return targets
}

// probe measures the node's exits every round until ctx ends or a report
// cannot be sent.
func (reporter *reporter) probe(ctx context.Context) {
	ticker := time.NewTicker(nodeapi.ProbeInterval)
	defer ticker.Stop()
	for {
		report := reporter.probeRound(ctx)
		if ctx.Err() != nil {
			return
		}
		if report != nil && reporter.sendEvent(&nodeapi.Event{Body: &nodeapi.Event_ProbeReport{ProbeReport: report}}) != nil {
			return
		}
		select {
		case <-ctx.Done():
			return
		case <-ticker.C:
		}
	}
}

// probeRound measures the exits of the applied configuration; it has nothing
// to report while the node has no applied configuration it can read.
func (reporter *reporter) probeRound(ctx context.Context) *nodeapi.ProbeReport {
	hub, err := reporter.database.RuntimeHubState(ctx)
	if err != nil || hub.AppliedBundleID == "" {
		return nil
	}
	bundle, err := reporter.bundle(ctx, hub.AppliedBundleID, nil)
	if err != nil {
		return nil
	}
	revision, err := reporter.database.GetCanonicalRevision(ctx, bundle.GetRevisionId())
	if err != nil {
		return nil
	}
	targets := probeTargets(revision.Document)
	report := &nodeapi.ProbeReport{MeasuredAt: timestamppb.Now(), Results: make([]*nodeapi.ProbeResult, len(targets))}
	slots := make(chan struct{}, probeParallel)
	var wait sync.WaitGroup
	for index, target := range targets {
		slots <- struct{}{}
		wait.Go(func() {
			defer func() { <-slots }()
			report.Results[index] = measure(ctx, target)
		})
	}
	wait.Wait()
	// Bound process creation on large fleets. Rotate the subset on each
	// round and leave skipped checks absent instead of claiming success.
	peers, _ := nodeapi.NetworkLinks(revision.Document)
	const perRound = 8
	if len(peers) > perRound {
		start := reporter.probeCursor % len(peers)
		peers = append(slices.Clone(peers[start:]), peers[:start]...)[:perRound]
		reporter.probeCursor = start + perRound
	}
	checks := reporter.node.ProbeNetwork(ctx, hub.AppliedBundleID, peers)
	// A long round can span a restart. Do not report the previous
	// bundle's measurements against the new links.
	current, err := reporter.database.RuntimeHubState(ctx)
	if err != nil || current.AppliedBundleID != hub.AppliedBundleID {
		return nil
	}
	for _, result := range report.Results {
		if check, ok := checks[result.ExitId]; ok {
			result.ProxyTcp = new(check.TCP)
			result.ProxyUdp = new(check.UDP)
		}
	}
	return report
}

// measure connects to one exit probeAttempts times.
func measure(ctx context.Context, target probeTarget) *nodeapi.ProbeResult {
	result := &nodeapi.ProbeResult{ExitId: target.exitID, Sent: probeAttempts}
	// Let the marked dialer race both address families and try additional
	// addresses instead of declaring the peer down after the first IP.
	dialer := hostnetwork.DirectDialer(probeTimeout)
	address := net.JoinHostPort(target.host, strconv.Itoa(int(target.port)))
	var times []time.Duration
	for attempt := range probeAttempts {
		if attempt > 0 && !sleep(ctx, probeSpacing) {
			break
		}
		start := time.Now()
		connection, err := dialer.DialContext(ctx, "tcp", address)
		if err != nil {
			continue
		}
		times = append(times, time.Since(start))
		_ = connection.Close()
	}
	result.Received = uint32(len(times))
	if len(times) > 0 {
		slices.Sort(times)
		result.RoundTrip = durationpb.New(times[len(times)/2])
	}
	return result
}

func sleep(ctx context.Context, duration time.Duration) bool {
	timer := time.NewTimer(duration)
	defer timer.Stop()
	select {
	case <-ctx.Done():
		return false
	case <-timer.C:
		return true
	}
}

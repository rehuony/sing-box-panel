// SPDX-License-Identifier: GPL-3.0-or-later

package fleet

import (
	"testing"
	"time"

	"google.golang.org/protobuf/types/known/durationpb"

	"github.com/rehuony/sing-box-panel/internal/nodeapi"
)

func TestRecordProbesKeepsEachEntrysLatestRound(t *testing.T) {
	now := time.Date(2026, 12, 18, 8, 0, 0, 0, time.UTC)
	service := &Service{now: func() time.Time { return now }}
	result := func(exit string, received uint32, roundTrip time.Duration) *nodeapi.ProbeResult {
		value := &nodeapi.ProbeResult{ExitId: exit, Sent: 4, Received: received}
		if received > 0 {
			value.RoundTrip = durationpb.New(roundTrip)
		}
		return value
	}
	if err := service.recordProbes("hk", &nodeapi.ProbeReport{Results: []*nodeapi.ProbeResult{
		result("de", 4, 180*time.Millisecond), result("imported", 0, 0),
	}}); err != nil {
		t.Fatal(err)
	}
	if err := service.recordProbes("jp", &nodeapi.ProbeReport{Results: []*nodeapi.ProbeResult{result("de", 3, 210*time.Millisecond)}}); err != nil {
		t.Fatal(err)
	}
	// A later round replaces the entry's last one; a report that makes no sense changes nothing.
	measured := result("de", 2, 190*time.Millisecond)
	measured.ProxyTcp, measured.ProxyUdp = new(true), new(false)
	if err := service.recordProbes("hk", &nodeapi.ProbeReport{Results: []*nodeapi.ProbeResult{measured}}); err != nil {
		t.Fatal(err)
	}
	for _, bad := range []*nodeapi.ProbeResult{
		{ExitId: "de", Sent: 4, Received: 5, RoundTrip: durationpb.New(time.Millisecond)},
		{ExitId: "de", Sent: 4, Received: 2},
		{ExitId: "de", Sent: 4, Received: 0, RoundTrip: durationpb.New(time.Millisecond)},
		{ExitId: "", Sent: 4},
	} {
		if err := service.recordProbes("hk", &nodeapi.ProbeReport{Results: []*nodeapi.ProbeResult{bad}}); err == nil {
			t.Fatalf("recordProbes(%v) succeeded", bad)
		}
	}
	probes := service.Probes()
	if len(probes) != 2 || probes[0].EntryNodeID != "hk" || probes[0].Received != 2 || *probes[0].RoundTrip != 190*time.Millisecond ||
		!probes[0].MeasuredAt.Equal(now) || probes[0].Stale || probes[1].EntryNodeID != "jp" || probes[1].Received != 3 {
		t.Fatalf("Probes() = %+v", probes)
	}
	if probes[0].ProxyTCP == nil || !*probes[0].ProxyTCP || probes[0].ProxyUDP == nil || *probes[0].ProxyUDP || probes[1].ProxyUDP != nil {
		t.Fatal("missing probes and negative probes must remain distinguishable")
	}
	// hk measured de in two rounds of the same five minutes: one bucket, its time their mean.
	history := service.ProbeHistory("hk", "de")
	if len(history) != 1 || history[0].Rounds != 2 || history[0].Sent != 8 || history[0].Received != 6 ||
		*history[0].RoundTrip != 185*time.Millisecond || service.ProbeHistory("hk", "imported")[0].RoundTrip != nil {
		t.Fatalf("ProbeHistory() = %+v", history)
	}
	// An entry that stops reporting keeps its last round, marked once three rounds pass.
	now = now.Add(3*nodeapi.ProbeInterval + time.Second)
	if probes := service.Probes(); len(probes) != 2 || !probes[0].Stale || !probes[1].Stale {
		t.Fatalf("Probes() later = %+v", probes)
	}
	// A bundle change invalidates both directions, without erasing history.
	if err := service.recordProbes("de", &nodeapi.ProbeReport{Results: []*nodeapi.ProbeResult{result("hk", 4, 20*time.Millisecond)}}); err != nil {
		t.Fatal(err)
	}
	service.probes.invalidate("hk")
	if remaining := service.Probes(); len(remaining) != 1 || remaining[0].EntryNodeID != "jp" || len(service.ProbeHistory("hk", "de")) != 1 {
		t.Fatalf("current probes after a bundle change = %+v", remaining)
	}
	// A day later the history is gone, and the next round starts it again.
	now = now.Add(24 * time.Hour)
	if history := service.ProbeHistory("hk", "de"); len(history) != 0 {
		t.Fatalf("ProbeHistory() a day later = %+v", history)
	}
	if err := service.recordProbes("hk", &nodeapi.ProbeReport{Results: []*nodeapi.ProbeResult{result("de", 4, 170*time.Millisecond)}}); err != nil {
		t.Fatal(err)
	}
	if history := service.ProbeHistory("hk", "de"); len(history) != 1 || history[0].Rounds != 1 || service.probes.history["hk"]["imported"] != nil {
		t.Fatalf("ProbeHistory() after a new round = %+v", history)
	}
}

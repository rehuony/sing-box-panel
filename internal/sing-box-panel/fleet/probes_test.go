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
	if err := service.recordProbes("hk", &nodeapi.ProbeReport{Results: []*nodeapi.ProbeResult{result("de", 2, 190*time.Millisecond)}}); err != nil {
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
	// An entry that stops reporting keeps its last round, marked once three rounds pass.
	now = now.Add(3*nodeapi.ProbeInterval + time.Second)
	if probes := service.Probes(); len(probes) != 2 || !probes[0].Stale || !probes[1].Stale {
		t.Fatalf("Probes() later = %+v", probes)
	}
}

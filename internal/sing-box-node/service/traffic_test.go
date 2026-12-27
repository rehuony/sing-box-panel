// SPDX-License-Identifier: GPL-3.0-or-later

package service

import (
	"maps"
	"testing"
	"time"

	coreruntime "github.com/rehuony/sing-box-panel/internal/sing-box-node/runtime"
	"github.com/rehuony/sing-box-panel/internal/sing-box-node/store"
)

func TestTrafficAccumulatesAcrossCoreRestartsWithoutGuessing(t *testing.T) {
	start := time.Date(2026, time.November, 5, 12, 0, 0, 0, time.UTC)
	reading := func(pid int, token string, seconds int, upload, download int64) coreTraffic {
		return coreTraffic{
			identity:  RuntimeIdentity{PID: pid, ProcessStartToken: token, ActivationBundleID: "bundle_a"},
			sampledAt: start.Add(time.Duration(seconds) * time.Second), upload: upload, download: download,
		}
	}
	steps := []struct {
		name             string
		reading          coreTraffic
		upload, download int64
		decreased        bool
	}{
		// The first reading of a process is its baseline.
		{"baseline", reading(10, "a", 0, 500, 900), 0, 0, false},
		{"growth", reading(10, "a", 1, 700, 1000), 200, 100, false},
		// A restarted core's first reading is its baseline: traffic before it is not guessed.
		{"restart", reading(11, "b", 2, 50, 60), 200, 100, false},
		{"after restart", reading(11, "b", 3, 80, 100), 230, 140, false},
		// A decrease within one process rebases it without lowering the totals.
		{"decrease", reading(11, "b", 4, 10, 20), 230, 140, true},
		{"after decrease", reading(11, "b", 5, 15, 30), 235, 150, false},
	}
	var checkpoint store.TrafficCheckpoint
	sampled := false
	for _, step := range steps {
		var decreased bool
		checkpoint, decreased = advanceTraffic(checkpoint, sampled, step.reading)
		sampled = true
		if checkpoint.UploadTotal != step.upload || checkpoint.DownloadTotal != step.download || decreased != step.decreased {
			t.Fatalf("%s: totals = %d/%d decreased=%v, want %d/%d decreased=%v", step.name,
				checkpoint.UploadTotal, checkpoint.DownloadTotal, decreased, step.upload, step.download, step.decreased)
		}
	}
}

func TestOutboundTrafficCountsGrowthFromTheBaseline(t *testing.T) {
	flow := func(id, outbound string, upload, download int64) coreruntime.ClashFlow {
		return coreruntime.ClashFlow{ID: id, Outbound: outbound, Upload: upload, Download: download}
	}
	var collector trafficCollector
	// The first reading of a process only sets the baseline.
	collector.countOutbounds([]coreruntime.ClashFlow{flow("a", "sbp:de", 100, 1000)}, true)
	// a grows, b is new and counts in full, a connection that closed in between loses its last growth.
	collector.countOutbounds([]coreruntime.ClashFlow{flow("a", "sbp:de", 150, 1600), flow("b", "direct", 7, 9)}, false)
	collector.countOutbounds([]coreruntime.ClashFlow{flow("b", "direct", 10, 9)}, false)
	want := map[string]OutboundBytes{"sbp:de": {Upload: 50, Download: 600}, "direct": {Upload: 10, Download: 9}}
	if !maps.Equal(collector.outbounds, want) {
		t.Fatalf("outbounds = %v, want %v", collector.outbounds, want)
	}
	// A new process starts again from its own baseline.
	collector.countOutbounds([]coreruntime.ClashFlow{flow("c", "sbp:de", 5, 5)}, true)
	if len(collector.outbounds) != 0 {
		t.Fatalf("outbounds after a new process = %v", collector.outbounds)
	}
}

// SPDX-License-Identifier: GPL-3.0-or-later

package app

import (
	"maps"
	"path/filepath"
	"testing"

	"github.com/rehuony/sing-box-panel/internal/sing-box-panel/settings"
	"github.com/rehuony/sing-box-panel/internal/sing-box-panel/store"
	"github.com/rehuony/sing-box-panel/internal/sing-box-panel/subscription"
	"github.com/rehuony/sing-box-panel/internal/sing-box-panel/testutil"
)

func TestNetworkBlocksOnlyDependenciesAndHonorsRollback(t *testing.T) {
	ctx := t.Context()
	options := settings.Defaults()
	options.DataDir = t.TempDir()
	db, err := store.Open(ctx, filepath.Join(options.DataDir, "panel.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	services := New(db, options, Options{})
	defer services.Geo.Close()
	add := func(name string) string {
		return testutil.PublishNode(t, db, name, testutil.InboundDocument, name+".example", "")
	}
	a, b, c, other := add("a"), add("b"), add("c"), add("other")
	policy, err := services.Subscriptions.Routing(ctx)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := services.Subscriptions.SaveRouting(ctx, subscription.SaveRoutingRequest{ExpectedUpdatedAt: policy.UpdatedAt, Tables: []subscription.RoutingTable{
		{Unit: a, Rest: b}, {Unit: b, Rest: c}, {Unit: other, Rest: subscription.TargetReject},
	}}); err != nil {
		t.Fatal(err)
	}
	// No live command stream exists. Only C and the independent branch
	// can attempt an update. Neither A nor B may issue a restart.
	for _, reason := range []string{"offline", "paused", "offline"} {
		switch reason {
		case "paused":
			if err := db.SetNetworkPaused(ctx, c, true); err != nil {
				t.Fatal(err)
			}
		case "offline":
			if err := services.Subscriptions.ResumeNetwork(ctx, c); err != nil {
				t.Fatal(err)
			}
		}
		got, err := services.applyNetwork(ctx)
		want := map[string]string{a: "dependency", b: "dependency", c: reason, other: "offline"}
		if err != nil || !maps.Equal(got, want) {
			t.Fatalf("rollout %v %v, want %v", got, err, want)
		}
	}
}

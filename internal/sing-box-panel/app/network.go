// SPDX-License-Identifier: GPL-3.0-or-later

package app

import (
	"context"
	"errors"
	"sync"
	"time"

	"github.com/rehuony/sing-box-panel/internal/sing-box-panel/fleet"
	"github.com/rehuony/sing-box-panel/internal/sing-box-panel/telemetry"
)

// NetworkSync tracks only work in progress and exceptions. After a restart
// the saved routing and each node's applied revision reconstruct the work.
type NetworkSync struct {
	mu      sync.Mutex
	active  bool
	failed  bool
	pending map[string]string
}

func (services Services) NetworkStatus() (bool, bool, map[string]string) {
	state := services.NetworkSync
	state.mu.Lock()
	defer state.mu.Unlock()
	return state.active || len(services.Subscriptions.NetworkChanges()) != 0, state.failed, state.pending
}

// RunNetworkSync coalesces bursts of reports and rule downloads. There is
// only one writer. A change during a pass queues a fresh snapshot.
func (services Services) RunNetworkSync(ctx context.Context) {
	changes := services.Subscriptions.NetworkChanges()
	state := services.NetworkSync
	for {
		select {
		case <-ctx.Done():
			return
		case <-changes:
		}
		state.mu.Lock()
		state.active = true
		state.mu.Unlock()
		select {
		case <-ctx.Done():
			return
		case <-time.After(100 * time.Millisecond):
		}
		select {
		case <-changes:
		default:
		}
		pending, err := services.applyNetwork(ctx)
		if err != nil && ctx.Err() == nil {
			services.Telemetry.RecordOperation(ctx, "network.plan", "Network configuration planning", err, telemetry.OperationLogContext{})
		}
		state.mu.Lock()
		state.active, state.failed, state.pending = false, err != nil, pending
		state.mu.Unlock()
	}
}

func (services Services) applyNetwork(ctx context.Context) (map[string]string, error) {
	pending := map[string]string{}
	plan, err := services.Subscriptions.NetworkPlan(ctx)
	if err != nil {
		return pending, err
	}
	slots := make(chan struct{}, fleet.BatchConcurrency)
	var mu sync.Mutex
	for _, batch := range plan.Batches() {
		var wait sync.WaitGroup
		for _, node := range batch {
			if ctx.Err() != nil {
				break
			}
			slots <- struct{}{}
			wait.Go(func() {
				defer func() { <-slots }()
				target, err := services.Configs.NetworkRevision(ctx, node, plan.Compose)
				if err != nil {
					services.Telemetry.RecordOperation(ctx, "network.compose", "Network configuration generation", err, telemetry.OperationLogContext{NodeID: node.ID})
				} else if target.ID != node.AppliedRevisionID {
					err = services.Fleet.ApplyNetwork(ctx, node, target)
				}
				if err == nil {
					return
				}
				mu.Lock()
				defer mu.Unlock()
				switch {
				case errors.Is(err, fleet.ErrNodeOffline):
					pending[node.ID] = "offline"
				case errors.Is(err, fleet.ErrCoreStopped):
					pending[node.ID] = "stopped"
				default:
					pending[node.ID] = "failed"
				}
			})
		}
		wait.Wait()
	}
	return pending, ctx.Err()
}

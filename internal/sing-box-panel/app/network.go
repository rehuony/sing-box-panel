// SPDX-License-Identifier: GPL-3.0-or-later

package app

import (
	"context"
	"errors"
	"sync"
	"time"

	"github.com/rehuony/sing-box-panel/internal/sing-box-panel/fleet"
	"github.com/rehuony/sing-box-panel/internal/sing-box-panel/subscription"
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
	var retry <-chan time.Time
	const firstRetry = 15 * time.Second
	delay := firstRetry
	for {
		select {
		case <-ctx.Done():
			return
		case <-changes:
			delay = firstRetry
		case <-retry:
		}
		retry = nil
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
		failed := err != nil
		for _, reason := range pending {
			if reason != "paused" && reason != "dependency" {
				failed = true
			}
		}
		if failed {
			retry = time.After(delay)
			delay = min(2*delay, 2*time.Minute)
		}
		state.active, state.failed, state.pending = false, failed, pending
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
	for _, batch := range plan.Batches() {
		var wait sync.WaitGroup
		// Only read earlier batches during this one. Each worker owns one
		// slot, so an independent branch can finish even after a failure.
		reasons := make([]string, len(batch))
		for index, node := range batch {
			if ctx.Err() != nil {
				break
			}
			if node.NetworkPaused {
				reasons[index] = "paused"
				continue
			}
			for _, receiver := range plan.Receivers(node.ID) {
				if pending[receiver] != "" {
					reasons[index] = "dependency"
					break
				}
			}
			if reasons[index] != "" {
				continue
			}
			slots <- struct{}{}
			wait.Go(func() {
				defer func() { <-slots }()
				target, err := services.Configs.NetworkRevision(ctx, node, plan.Compose)
				if err != nil {
					services.Telemetry.RecordOperation(ctx, "network.compose", "Network configuration generation", err, telemetry.OperationLogContext{NodeID: node.ID})
				} else if target.ID != node.AppliedRevisionID || plan.IsReceiver(node.ID) {
					// Even an unchanged inbound must still be running.
					err = services.Fleet.ApplyNetwork(ctx, node, target)
				}
				reasons[index] = pendingReason(err)
			})
		}
		wait.Wait()
		for index, reason := range reasons {
			if reason != "" {
				pending[batch[index].ID] = reason
			}
		}
	}
	return pending, ctx.Err()
}

func pendingReason(err error) string {
	switch {
	case err == nil:
		return ""
	case errors.Is(err, fleet.ErrNetworkPaused):
		return "paused"
	case errors.Is(err, fleet.ErrNodeOffline):
		return "offline"
	case errors.Is(err, fleet.ErrCoreStopped):
		return "stopped"
	case errors.Is(err, fleet.ErrNodeUpgradeRequired):
		return "upgrade_required"
	case errors.Is(err, subscription.ErrNetworkNodeUnavailable):
		return "address_unavailable"
	case errors.Is(err, subscription.ErrRuleListUnavailable):
		return "rule_list_unavailable"
	case errors.Is(err, subscription.ErrNetworkConfigurationTooLarge):
		return "network_configuration_too_large"
	case errors.Is(err, subscription.ErrNetworkResolver):
		return "network_resolver_required"
	case fleet.IsProblem(err, "network_probe_failed"):
		return "probe_failed"
	case fleet.IsProblem(err, "network_port_unavailable"):
		return "port_unavailable"
	default:
		return "failed"
	}
}

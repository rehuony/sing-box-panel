// SPDX-License-Identifier: GPL-3.0-or-later

package fleet

import (
	"context"
	"errors"

	"github.com/rehuony/sing-box-panel/internal/nodeapi"
	"github.com/rehuony/sing-box-panel/internal/sing-box-panel/store"
)

var ErrNetworkPaused = errors.New("automatic network changes are paused after rollback")

var ErrCoreStopped = errors.New("the core is stopped")

// ApplyNetwork restarts only the checked, running core. The revision comes
// from its applied base, never from the editable configuration file.
func (service *Service) ApplyNetwork(ctx context.Context, node store.NetworkNode, target store.CanonicalRevision) (err error) {
	current := service.sessions.get(node.ID)
	if current == nil {
		return ErrNodeOffline
	}
	current.runtimeMu.Lock()
	defer current.runtimeMu.Unlock()
	paused, err := service.database.NetworkPaused(ctx, node.ID)
	if err != nil {
		return err
	}
	if paused {
		return ErrNetworkPaused
	}
	status, err := service.RuntimeStatus(ctx, node.ID)
	if err != nil {
		return err
	}
	if !status.DesiredRunning || status.Running == nil {
		return ErrCoreStopped
	}
	if status.AppliedBundleID == "" || status.DesiredBundleID != status.AppliedBundleID || status.Running.ActivationBundleID != status.AppliedBundleID {
		return errors.New("the running bundle does not match the applied configuration")
	}
	// A command can finish before its state report reaches the panel.
	if status.LoadedCanonicalRevisionID == target.ID {
		return nil
	}
	defer service.recordCommand(ctx, "network.apply", "Network configuration restart", node.ID, &err)
	if status.EnabledCore == nil || status.LoadedCanonicalRevisionID != node.AppliedRevisionID {
		return errors.New("runtime changed while preparing the network configuration")
	}
	if err := service.validateEnabled(ctx, node.ID, status.EnabledCore, target); err != nil {
		return err
	}
	if err := ctx.Err(); err != nil {
		return err
	}
	target, err = service.configs.RecordComposition(ctx, node.ID, target)
	if err != nil {
		return err
	}
	config := commandRevision(target, 0)
	outcome, err := service.runOn(ctx, node.ID, &nodeapi.Command_RestartRuntime{
		RestartRuntime: &nodeapi.RestartRuntime{Configuration: config},
	}, current)
	if err != nil {
		return err
	}
	applied := outcome.GetRuntime().GetStatus()
	if !applied.GetDesiredRunning() || applied.GetRunning() == nil || applied.GetLoadedRevisionId() != target.ID ||
		applied.GetAppliedBundleId() == "" || applied.GetRunning().GetActivationBundleId() != applied.GetAppliedBundleId() || applied.GetDesiredBundleId() != applied.GetAppliedBundleId() {
		return errors.New("the node did not confirm the network configuration")
	}
	return nil
}

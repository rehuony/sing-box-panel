// SPDX-License-Identifier: GPL-3.0-or-later

package service

import (
	"context"
	"crypto/sha256"
	"errors"
	"fmt"
	"time"

	"github.com/rehuony/sing-box-panel/internal/coreartifact"
	"github.com/rehuony/sing-box-panel/internal/nodeapi"
	"github.com/rehuony/sing-box-panel/internal/sing-box-node/hostnetwork"
	coreruntime "github.com/rehuony/sing-box-panel/internal/sing-box-node/runtime"
	"github.com/rehuony/sing-box-panel/internal/sing-box-node/store"
	"github.com/rehuony/sing-box-panel/internal/singbox"
)

// PanelLink is the currently enrolled controller, independent of whether
// the existing WebSocket is still alive.
type PanelLink interface {
	NetworkOwner() string
	CheckConnection(context.Context, string) error
}

// HostNetworkStatus is the source of both live replies and offline reports.
func (node *Node) HostNetworkStatus() *nodeapi.HostNetworkStatus {
	s, ok := node.runtimeControl.(*runtimeServices)
	if !ok || s.network == nil {
		return nil
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.networkStatus()
}

func (s *runtimeServices) networkStatus() *nodeapi.HostNetworkStatus {
	status := s.network.Status()
	if s.networkError != "" {
		status.Warning = s.networkError
	}
	if !status.TunEnabled && status.TunUnavailable == "" {
		live := s.manager.ObserveLiveIdentity()
		if !live.Running {
			status.TunUnavailable = "core_stopped"
		} else if _, supported := singbox.LineOf(live.ExactVersion.String()); !supported {
			status.TunUnavailable = "core_unsupported"
		}
	}
	return status
}

// HostNetwork uses the same mutex as all runtime lifecycle commands and
// crash recovery. An old in-flight session cannot apply another pairing's plan.
func (node *Node) HostNetwork(ctx context.Context, owner string, body nodeapi.CommandBody) (*nodeapi.HostNetworkStatus, error) {
	s, ok := node.runtimeControl.(*runtimeServices)
	if !ok || s.network == nil {
		return nil, ErrRuntimeNotStarted
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	if err := ctx.Err(); err != nil {
		return nil, err
	}
	if owner == "" || s.commands.panel == nil || s.commands.panel.NetworkOwner() != owner {
		return nil, hostnetwork.ErrStale
	}
	hub, err := s.database.RuntimeHubState(ctx)
	if err != nil {
		return nil, err
	}
	live := s.manager.ObserveLiveIdentity()
	// Bundle IDs bind immutable revision and artifact evidence. A new
	// generation, including a stop/start of the same bundle, expires a plan.
	fingerprint := fmt.Sprintf("%s/%d/%d", hub.AppliedBundleID, hub.TargetGeneration, live.PID)
	var preview *nodeapi.HostNetworkPlan
	switch cmd := body.(type) {
	case *nodeapi.Command_GetHostNetwork:
	case *nodeapi.Command_PreviewHostNetwork:
		preview, err = s.network.Preview(owner, fingerprint, cmd.PreviewHostNetwork)
		if err == nil && preview.Tun != nil && preview.GetTun() {
			if !live.Running || live.BundleID != hub.AppliedBundleID {
				return nil, errors.New("start the applied core before enabling TUN")
			}
			material, loadErr := node.LoadRuntimeMaterial(ctx, hub.AppliedBundleID)
			if loadErr != nil {
				return nil, loadErr
			}
			if err = s.network.Preflight(ctx); err == nil {
				err = s.checkBundle(ctx, material.Bundle, true)
			}
		}
	case *nodeapi.Command_ApplyHostNetwork:
		err = s.network.Apply(owner, fingerprint, cmd.ApplyHostNetwork.GetPlanId())
		if err == nil && s.network.Pending() {
			if live.Running {
				err = s.restartApplied(ctx)
			} else if s.network.Tun() {
				err = errors.New("the core stopped before the TUN trial")
			} else {
				// Disabling a stopped core cannot disrupt connectivity.
				err = s.network.Resolve(owner, cmd.ApplyHostNetwork.GetPlanId(), true)
			}
			if err != nil {
				return nil, errors.Join(err, s.revertTrial(context.WithoutCancel(ctx), live.Running))
			}
		}
	case *nodeapi.Command_ResolveHostNetwork:
		target := cmd.ResolveHostNetwork
		if target.GetPlanId() == "" || s.network.Status().GetPending().GetId() != target.GetPlanId() {
			return nil, hostnetwork.ErrStale
		}
		if !target.GetConfirm() {
			err = s.revertTrial(ctx, live.Running)
		} else {
			if s.network.Tun() && (!live.Running || !s.network.Active()) {
				return nil, errors.New("TUN is no longer active")
			}
			err = s.network.Resolve(owner, target.GetPlanId(), true)
		}
	default:
		return nil, errors.New("unrecognized host network operation")
	}
	if err != nil {
		return nil, err
	}
	status := s.networkStatus()
	status.Preview = preview
	return status, nil
}

func (s *runtimeServices) restartApplied(ctx context.Context) error {
	intent, err := s.database.RequestRuntimeIntent(ctx, store.RuntimeIntentInput{
		Kind: store.RuntimeIntentRestart, AppliedOnly: true, CreatedAt: time.Now().UTC(),
	})
	if err != nil {
		return err
	}
	return s.executeIntent(ctx, &intent, false)
}

func (s *runtimeServices) revertTrial(ctx context.Context, restart bool) error {
	id := s.network.Status().GetPending().GetId()
	if err := s.network.Resolve("", id, false); err != nil {
		return err
	}
	ctx, cancel := context.WithTimeout(context.WithoutCancel(ctx), shutdownTimeout)
	defer cancel()
	var err error
	if restart {
		err = s.restartApplied(ctx)
	} else {
		err = s.network.Cleanup(ctx)
	}
	s.networkError = ""
	if err != nil {
		s.networkError = "host network rollback failed: " + err.Error()
	}
	s.commands.record(Event{Source: SourceNode, Level: LevelWarn, Code: "host_network.rolled_back", Message: "Host network trial reverted", Metadata: map[string]any{"plan_id": id, "error": s.networkError}})
	return err
}

// The base digest remains the immutable activation evidence. Only the
// materialized child gets a different digest when host routing is active.
func executableBundle(bundle coreruntime.AppliedBundle, tun bool) (coreruntime.AppliedBundle, error) {
	digest := coreartifact.NewSHA256(sha256.Sum256(bundle.StartupConfig))
	if digest != bundle.StartupConfigDigest {
		return bundle, coreruntime.ErrStartupConfigDigest
	}
	data, err := hostnetwork.Compose(bundle.StartupConfig, bundle.ExactVersion.String(), tun)
	if err != nil {
		return bundle, err
	}
	bundle.StartupConfig = data
	bundle.StartupConfigDigest = coreartifact.NewSHA256(sha256.Sum256(data))
	return bundle, nil
}

func (s *runtimeServices) checkBundle(ctx context.Context, bundle coreruntime.AppliedBundle, tun bool) error {
	prepared, err := executableBundle(bundle, tun)
	if err != nil {
		return err
	}
	return s.manager.Check(ctx, prepared)
}

func (s *runtimeServices) tunEnabled() bool { return s.network != nil && s.network.Tun() }

// beginChild is reached from normal start, config apply, version selection,
// rollback, and automatic runtime recovery. The state is local to the node.
func (s *runtimeServices) beginChild(ctx context.Context, base coreruntime.AppliedBundle, live coreruntime.LiveIdentity) error {
	enabled := s.tunEnabled()
	bundle, err := executableBundle(base, enabled)
	if err != nil {
		return err
	}
	if enabled {
		if err := s.network.Prepare(ctx, live.Running); err != nil {
			return err
		}
	}
	if live.Running {
		err = s.manager.Restart(ctx, bundle)
	} else {
		err = s.manager.Start(ctx, bundle)
	}
	if s.network == nil {
		return err
	}
	if err == nil && enabled {
		err = s.network.Track(ctx)
	}
	if err == nil && !enabled {
		err = s.network.Cleanup(ctx)
	}
	// Validate a fresh management channel for a remote route change. A
	// confirmed node can still start normally when its panel is offline.
	if err == nil && enabled && (s.network.Pending() || live.Running && live.BundleID != bundle.ID) {
		if s.commands.panel == nil {
			err = errors.New("the node no longer has a panel")
		} else {
			probe, cancel := context.WithTimeout(ctx, 5*time.Second)
			var instance string
			if instance, err = s.database.InstanceID(probe); err == nil {
				err = s.commands.panel.CheckConnection(probe, instance)
			}
			cancel()
		}
	}
	if err == nil {
		s.networkError = ""
		return nil
	}
	if enabled {
		cleanup, cancel := context.WithTimeout(context.WithoutCancel(ctx), shutdownTimeout)
		defer cancel()
		err = errors.Join(err, s.manager.Stop(cleanup), s.network.Cleanup(cleanup))
		s.networkError = err.Error()
	}
	return err
}

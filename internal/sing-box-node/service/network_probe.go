// SPDX-License-Identifier: GPL-3.0-or-later

package service

import (
	"context"
	"errors"
	"time"

	"github.com/rehuony/sing-box-panel/internal/nodeapi"
	coreruntime "github.com/rehuony/sing-box-panel/internal/sing-box-node/runtime"
)

// ProbeNetwork checks the exact applied core and a requested subset of
// its managed links. Stopped nodes report no protocol measurements.
func (node *Node) ProbeNetwork(ctx context.Context, bundleID string, peers []string) map[string]coreruntime.LinkCheck {
	services, ok := node.runtimeControl.(*runtimeServices)
	if !ok || len(peers) == 0 {
		return nil
	}
	live := services.manager.ObserveLiveIdentity()
	if !live.Running || live.BundleID != bundleID {
		return nil
	}
	material, err := node.LoadRuntimeMaterial(ctx, bundleID)
	if err != nil {
		return nil
	}
	round, cancel := context.WithTimeout(ctx, 15*time.Second)
	defer cancel()
	checks, _ := services.manager.ProbeNetwork(round, material.Bundle, peers)
	return checks
}

// Probe the selected candidate core, after its exact configuration passed
// static checks but before binding a new desired bundle or stopping a process.
func (s *runtimeServices) verifyNetwork(ctx context.Context, bundle coreruntime.AppliedBundle) error {
	peers, _ := nodeapi.NetworkLinks(bundle.StartupConfig)
	if len(peers) == 0 {
		return nil
	}
	checks, err := s.manager.ProbeNetwork(ctx, bundle, peers)
	if err != nil {
		return errors.Join(coreruntime.ErrNetworkProbe, err)
	}
	for _, peer := range peers {
		if !checks[peer].TCP || !checks[peer].UDP {
			return coreruntime.ErrNetworkProbe
		}
	}
	return nil
}

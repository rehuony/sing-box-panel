// SPDX-License-Identifier: GPL-3.0-or-later

package fleet

import (
	"context"
	"errors"
	"time"

	"github.com/rehuony/sing-box-panel/internal/nodeapi"
)

// HostNetwork is a live reading or the last state report. Plans are
// ephemeral: a cached report cannot authorize an apply after reconnecting.
type HostNetwork struct {
	Online         bool                       `json:"online"`
	ReportedAt     time.Time                  `json:"reported_at"`
	TunEnabled     bool                       `json:"tun_enabled"`
	TunActive      bool                       `json:"tun_active"`
	TunUnavailable string                     `json:"tun_unavailable,omitempty"`
	Parameters     []*nodeapi.KernelParameter `json:"parameters"`
	LegacySysctl   bool                       `json:"legacy_sysctl"`
	Warning        string                     `json:"warning,omitempty"`
	Preview        *HostPlan                  `json:"preview,omitempty"`
	Pending        *HostPlan                  `json:"pending,omitempty"`
	LastPlanID     string                     `json:"last_plan_id,omitempty"`
	LastResult     string                     `json:"last_result,omitempty"`
}

type HostPlan struct {
	ID        string                  `json:"id"`
	ExpiresAt time.Time               `json:"expires_at"`
	Tun       *bool                   `json:"tun,omitempty"`
	Changes   []*nodeapi.KernelChange `json:"changes,omitempty"`
}

func hostPlan(plan *nodeapi.HostNetworkPlan) *HostPlan {
	if plan == nil {
		return nil
	}
	return &HostPlan{ID: plan.Id, ExpiresAt: plan.ExpiresAt.AsTime(), Tun: plan.Tun, Changes: plan.Changes}
}

func (service *Service) HostNetwork(ctx context.Context, id string, command nodeapi.CommandBody) (view HostNetwork, err error) {
	_, read := command.(*nodeapi.Command_GetHostNetwork)
	if !read {
		defer service.lockRuntime(id)()
	}
	if nodeapi.ChangesState(command) {
		defer service.recordCommand(ctx, "host_network.change", "Host network change", id, &err)
	}
	result, err := service.run(ctx, id, command)
	status := result.GetHostNetwork()
	if read && errors.Is(err, ErrNodeOffline) {
		record, loadErr := service.database.Node(ctx, id)
		if loadErr != nil {
			return view, loadErr
		}
		report := nodeState(record)
		if report == nil || report.Report.GetHostNetwork() == nil {
			return view, err
		}
		status = report.Report.GetHostNetwork()
		view.ReportedAt = report.ReportedAt
		err = nil
	} else if err != nil {
		return view, err
	} else {
		view.Online = true
		view.ReportedAt = service.now().UTC()
	}
	if status == nil || len(status.Parameters) == 0 {
		return view, errors.New("node omitted host network readings")
	}
	view.TunEnabled, view.TunActive, view.TunUnavailable = status.TunEnabled, status.TunActive, status.TunUnavailable
	view.Parameters, view.LegacySysctl, view.Warning = status.Parameters, status.LegacySysctl, status.Warning
	view.Preview, view.Pending = hostPlan(status.Preview), hostPlan(status.Pending)
	view.LastPlanID, view.LastResult = status.LastPlanId, status.LastResult
	return view, nil
}

// SPDX-License-Identifier: GPL-3.0-or-later
package service

import (
	"context"
	"crypto/sha256"
	"errors"

	"github.com/rehuony/sing-box-panel/internal/coreartifact"
	coreruntime "github.com/rehuony/sing-box-panel/internal/sing-box-node/runtime"
)

// RuntimeController serializes runtime changes; Start installs it.
type RuntimeController interface {
	ExecuteRuntime(context.Context, RuntimeRequest) (RuntimeResponse, error)
}
type RuntimeRequest struct {
	// Negotiated with the panel for a new candidate, never for recovery.
	VerifyNetwork     bool   `json:"-"`
	Action            string `json:"action"`
	CoreID            string `json:"core_id,omitempty"`
	BundleID          string `json:"bundle_id,omitempty"`
	StartupArtifactID string `json:"startup_artifact_id,omitempty"`
	draft             *coreruntime.AppliedBundle
}
type RuntimeResponse struct {
	Status  RuntimeStatus           `json:"status"`
	Startup *StartupArtifactSummary `json:"startup_artifact,omitempty"`
}

func (a *Node) ExecuteRuntime(ctx context.Context, input RuntimeRequest) (RuntimeResponse, error) {
	if a.runtimeControl == nil {
		return RuntimeResponse{}, ErrRuntimeNotStarted
	}
	return a.runtimeControl.ExecuteRuntime(ctx, input)
}

// ErrRuntimeNotStarted rejects runtime commands before Start.
var ErrRuntimeNotStarted = errors.New("the node runtime has not started")

func (a *Node) EnableCore(ctx context.Context, id string, verifyNetwork bool) (RuntimeStatus, error) {
	if _, err := a.database.GetCoreArtifact(ctx, id); err != nil {
		return RuntimeStatus{}, err
	}
	r, err := a.ExecuteRuntime(ctx, RuntimeRequest{VerifyNetwork: verifyNetwork, Action: "enable", CoreID: id})
	return r.Status, err
}
func (a *Node) DisableCore(ctx context.Context, id string) (RuntimeStatus, error) {
	r, err := a.ExecuteRuntime(ctx, RuntimeRequest{Action: "disable", CoreID: id})
	return r.Status, err
}
func (a *Node) StartRuntime(ctx context.Context, verifyNetwork bool) (RuntimeStatus, error) {
	r, err := a.ExecuteRuntime(ctx, RuntimeRequest{VerifyNetwork: verifyNetwork, Action: "start"})
	return r.Status, err
}
func (a *Node) StopRuntime(ctx context.Context) (RuntimeStatus, error) {
	r, err := a.ExecuteRuntime(ctx, RuntimeRequest{Action: "stop"})
	return r.Status, err
}
func (a *Node) RestartRuntime(ctx context.Context, verifyNetwork bool) (RuntimeStatus, error) {
	r, err := a.ExecuteRuntime(ctx, RuntimeRequest{VerifyNetwork: verifyNetwork, Action: "restart"})
	return r.Status, err
}
func (a *Node) RollbackRuntime(ctx context.Context, id string) (RuntimeStatus, error) {
	r, err := a.ExecuteRuntime(ctx, RuntimeRequest{Action: "rollback", BundleID: id})
	return r.Status, err
}

// CheckDraft runs the selected core's check without recording a revision
// or creating a startup artifact that could later be activated.
func (a *Node) CheckDraft(ctx context.Context, coreID string, content []byte) error {
	core, err := a.database.GetCoreArtifact(ctx, coreID)
	if err != nil {
		return err
	}
	bundle, err := runtimeBundle("draft", core, content, coreartifact.NewSHA256(sha256.Sum256(content)))
	if err != nil {
		return err
	}
	_, err = a.ExecuteRuntime(ctx, RuntimeRequest{Action: "check", CoreID: coreID, draft: &bundle})
	return err
}

func (a *Node) CheckStartup(ctx context.Context, id string) (StartupArtifactSummary, error) {
	r, err := a.ExecuteRuntime(ctx, RuntimeRequest{Action: "check", StartupArtifactID: id})
	if err != nil {
		return StartupArtifactSummary{}, err
	}
	if r.Startup == nil {
		return StartupArtifactSummary{}, errors.New("runtime check returned no result")
	}
	return *r.Startup, nil
}

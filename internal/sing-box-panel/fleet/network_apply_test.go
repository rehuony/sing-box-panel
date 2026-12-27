// SPDX-License-Identifier: GPL-3.0-or-later

package fleet_test

import (
	"bytes"
	"context"
	"errors"
	"testing"
	"time"

	"github.com/rehuony/sing-box-panel/internal/nodeapi"
	"github.com/rehuony/sing-box-panel/internal/sing-box-panel/app"
	"github.com/rehuony/sing-box-panel/internal/sing-box-panel/fleet"
	"github.com/rehuony/sing-box-panel/internal/sing-box-panel/nodeconfig"
	"github.com/rehuony/sing-box-panel/internal/sing-box-panel/store"
	"github.com/rehuony/sing-box-panel/internal/sing-box-panel/subscription"
	"github.com/rehuony/sing-box-panel/internal/sing-box-panel/testutil"
)

// Exercise the real save, planner and command stream. Only the remote core
// is simulated. The editable file has an unrelated unpublished change.
func TestNetworkSaveRestartsOnlyTheRunningBase(t *testing.T) {
	ctx, cancel := context.WithTimeout(t.Context(), 10*time.Second)
	defer cancel()
	served := startFleet(t, nil)
	node := enrolledRawNode(t, served, "edge", nodeapi.ProtocolMinor, "test")
	subs := subscription.New(served.database, nil, served.records, subscription.Options{})
	services := app.Services{Fleet: served.service, Configs: served.configs, Subscriptions: subs, Telemetry: served.records, NetworkSync: &app.NetworkSync{}}
	served.configs.SetNetwork(subs)
	file, err := served.configs.ConfigurationFile(ctx, node.id)
	if err != nil {
		t.Fatal(err)
	}
	file, err = served.configs.SaveConfigurationFile(ctx, node.id, nodeconfig.ConfigurationFileWrite{Revision: file.Revision, Content: testutil.InboundDocument})
	if err != nil {
		t.Fatal(err)
	}
	base, _, err := served.configs.CurrentRevision(ctx, node.id)
	if err != nil {
		t.Fatal(err)
	}
	stream, _, err := node.handshake(t, node.key)
	if err != nil {
		t.Fatal(err)
	}
	sendEvent(t, stream, &nodeapi.Event{Body: &nodeapi.Event_StateReport{StateReport: &nodeapi.StateReport{
		Host:    &nodeapi.Host{PublicIp: "203.0.113.22"},
		Applied: &nodeapi.Bundle{BundleId: "old", RevisionId: base.ID, ConfigurationSha256: base.SHA256, ExactCoreVersion: "1.13.19"},
	}}})
	for {
		current, err := served.database.Node(ctx, node.id)
		if err != nil {
			t.Fatal(err)
		}
		if current.Report.Applied.RevisionID == base.ID {
			break
		}
		time.Sleep(5 * time.Millisecond)
	}
	draft, err := served.configs.SaveConfigurationFile(ctx, node.id, nodeconfig.ConfigurationFileWrite{Revision: file.Revision, Content: "{}"})
	if err != nil {
		t.Fatal(err)
	}
	if err := subs.SyncPool(ctx); err != nil {
		t.Fatal(err)
	}
	<-subs.NetworkChanges()
	routing, err := subs.Routing(ctx)
	if err != nil {
		t.Fatal(err)
	}
	done := make(chan struct{})
	go func() {
		defer close(done)
		services.RunNetworkSync(ctx)
	}()
	defer func() {
		cancel()
		<-done
	}()
	if _, err := subs.SaveRouting(ctx, subscription.SaveRoutingRequest{ExpectedUpdatedAt: routing.UpdatedAt, Tables: []subscription.RoutingTable{
		{Unit: subscription.UnitClient, Rest: node.id}, {Unit: node.id, Rest: subscription.TargetReject},
	}}); err != nil {
		t.Fatal(err)
	}
	receive := func() *nodeapi.Command {
		in := make(chan *nodeapi.ConnectResponse, 1)
		go func() {
			frame, _ := stream.Recv()
			in <- frame
		}()
		select {
		case response := <-in:
			return response.GetCommand()
		case <-ctx.Done():
			t.Fatal("no command after saving network")
			return nil
		}
	}
	check := receive()
	if check.GetGetRuntimeStatus() == nil {
		t.Fatal("missing runtime check")
	}
	status := &nodeapi.RuntimeStatus{DesiredRunning: true, LoadedRevisionId: base.ID, DesiredBundleId: "old", AppliedBundleId: "old",
		EnabledCoreArtifactId: "core_unknown", Running: &nodeapi.RunningCore{ActivationBundleId: "old"}}
	answerCommand(t, stream, check.RequestId, &nodeapi.Result_Runtime{Runtime: &nodeapi.RuntimeOutcome{Status: status}})
	restart := receive()
	config := restart.GetRestartRuntime().GetConfiguration()
	if config.GetRevisionId() == draft.CanonicalRevisionID || !bytes.Contains(config.GetContent(), []byte("vless-in")) ||
		!bytes.Contains(config.GetContent(), []byte(`"action":"reject"`)) {
		t.Fatal("restart must carry the original inbound and the new reject rule")
	}
	status.LoadedRevisionId = config.RevisionId
	answerCommand(t, stream, restart.RequestId, &nodeapi.Result_Runtime{Runtime: &nodeapi.RuntimeOutcome{Status: status}})
	for {
		busy, failed, pending := services.NetworkStatus()
		if !busy {
			if failed || len(pending) != 0 {
				t.Fatalf("unexpected sync failure: %v, %v", failed, pending)
			}
			break
		}
		select {
		case <-ctx.Done():
			t.Fatal(ctx.Err())
		case <-time.After(5 * time.Millisecond):
		}
	}
	if head, err := served.database.Head(ctx, node.id); err != nil || head.ID != draft.CanonicalRevisionID {
		t.Fatal("automatic restart replaced the editable file")
	}

	// A manual stop or newer running revision invalidates a queued restart.
	for _, stopped := range []bool{true, false} {
		result := make(chan error, 1)
		go func() {
			result <- served.service.ApplyNetwork(ctx, store.NetworkNode{ID: node.id, AppliedRevisionID: base.ID}, store.CanonicalRevision{ID: "next"})
		}()
		check := receive()
		status.DesiredRunning = !stopped
		answerCommand(t, stream, check.RequestId, &nodeapi.Result_Runtime{Runtime: &nodeapi.RuntimeOutcome{Status: status}})
		select {
		case err := <-result:
			if err == nil || errors.Is(err, fleet.ErrCoreStopped) != stopped {
				t.Fatalf("stopped %v: %v", stopped, err)
			}
		case <-ctx.Done():
			t.Fatal("unexpected restart")
		}
	}
}

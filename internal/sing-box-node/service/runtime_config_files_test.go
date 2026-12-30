// SPDX-License-Identifier: GPL-3.0-or-later

package service

import (
	"context"
	"errors"
	"os"
	"path/filepath"
	"reflect"
	"testing"

	coreruntime "github.com/rehuony/sing-box-panel/internal/sing-box-node/runtime"
	"github.com/rehuony/sing-box-panel/internal/sing-box-node/store"
)

// Install a second core for checks while the node runs its original one.
func seedRuntimeCheck(t *testing.T) (*store.Store, *Node, store.CoreArtifact) {
	t.Helper()
	ctx := t.Context()
	database, node, observation := seedRuntimeObservation(t, ctx)
	core, err := database.GetCoreArtifact(ctx, observation.CoreArtifactID)
	if err != nil {
		t.Fatal(err)
	}
	core.ID = "disposable-config-core"
	core.BinaryPath = filepath.Join(t.TempDir(), "sing-box")
	if err := os.WriteFile(core.BinaryPath, []byte("fake executable"), 0o700); err != nil {
		t.Fatal(err)
	}
	if _, err := database.UpsertCoreArtifact(ctx, core); err != nil {
		t.Fatal(err)
	}
	return database, node, core
}

func TestCheckDraftUsesSelectedCoreWithoutReplacingSavedConfiguration(t *testing.T) {
	ctx := t.Context()
	database, node, core := seedRuntimeCheck(t)
	before, err := database.Bootstrap(ctx)
	if err != nil {
		t.Fatal(err)
	}
	draft := []byte(`{"log":{"level":"debug"}}`)
	executor := &configSnapshotExecutor{t: t, expected: draft}
	dir := filepath.Join(t.TempDir(), "runtime")
	manager, err := coreruntime.NewManager(coreruntime.Options{RuntimeDir: dir, Executor: executor})
	if err != nil {
		t.Fatal(err)
	}
	defer manager.Close(ctx)
	node.runtimeControl = &runtimeServices{database: database, commands: node, manager: manager}
	if err := node.CheckDraft(ctx, core.ID, draft); err != nil {
		t.Fatal(err)
	}
	if err := node.CheckDraft(ctx, "missing", draft); !errors.Is(err, store.ErrCoreArtifactNotFound) {
		t.Fatalf("absent core: %v", err)
	}
	if err := node.CheckDraft(ctx, core.ID, []byte(`{"inbounds":[{"type":"tun"}]}`)); err == nil {
		t.Fatal("accepted a reserved host inbound")
	}
	if err := node.CheckDraft(ctx, core.ID, []byte(`{"log":{"output":"../outside"}}`)); !errors.Is(err, coreruntime.ErrMaterialization) {
		t.Fatalf("external log: %v", err)
	}
	if executor.checks != 1 {
		t.Fatalf("core checked %d drafts, want only the valid candidate", executor.checks)
	}
	if files, err := os.ReadDir(filepath.Join(dir, "configs")); err != nil || len(files) != 0 {
		t.Fatalf("draft files after checking: %v, %v", files, err)
	}
	if after, err := database.Bootstrap(ctx); err != nil || !reflect.DeepEqual(after, before) {
		t.Fatalf("checking a draft changed the saved or applied configuration: %+v, %v", after, err)
	}
}

func TestRuntimeConfigCleanupPreservesSQLiteEvidenceAcrossReopen(t *testing.T) {
	ctx := t.Context()
	database, _, core := seedRuntimeCheck(t)
	startup, err := database.GetStartupArtifact(ctx, "startup-runtime-test")
	if err != nil {
		t.Fatal(err)
	}
	startup.ID, startup.CoreArtifactID, startup.State = "disposable-config-startup", core.ID, store.StartupArtifactPending
	startup.CheckedAt = nil
	startup, err = database.CreateCompiledStartupArtifact(ctx, startup, store.CompiledStartupEvidence{ExpectedCanonicalHeadID: startup.CanonicalRevisionID})
	if err != nil {
		t.Fatal(err)
	}
	startup, err = database.CompleteStartupArtifactCheck(ctx, startup.ID, true, startup.CreatedAt)
	if err != nil {
		t.Fatal(err)
	}
	bundle, err := database.SaveActivationBundle(ctx, store.ActivationBundle{
		ID: "disposable-config-bundle", StartupArtifactID: startup.ID,
		MonitoringTier: store.MonitoringProcessOnly, CreatedAt: startup.CreatedAt,
	})
	if err != nil {
		t.Fatal(err)
	}
	saved, err := database.Head(ctx)
	if err != nil {
		t.Fatal(err)
	}
	runtimeDir := filepath.Join(t.TempDir(), "runtime")
	path := filepath.Join(runtimeDir, "configs", startup.ConfigSHA256+".json")
	for attempt := range 2 {
		material, err := FromStore(database).LoadRuntimeMaterial(ctx, bundle.ID)
		if err != nil {
			t.Fatal(err)
		}
		executor := &configSnapshotExecutor{t: t, expected: startup.ConfigBytes}
		manager, err := coreruntime.NewManager(coreruntime.Options{RuntimeDir: runtimeDir, Executor: executor})
		if err != nil {
			t.Fatal(err)
		}
		if err := manager.Check(ctx, material.Bundle); err != nil {
			t.Fatal(err)
		}
		if executor.checks != 1 {
			t.Fatal("snapshot was not reconstructed for a binary check")
		}
		if _, err := os.Lstat(path); !errors.Is(err, os.ErrNotExist) {
			t.Fatalf("check did not release snapshot: %v", err)
		}
		if err := manager.Close(ctx); err != nil {
			t.Fatal(err)
		}
		if err := manager.Wait(); err != nil {
			t.Fatal(err)
		}
		if actual, err := database.GetStartupArtifact(ctx, startup.ID); err != nil || !reflect.DeepEqual(actual, startup) {
			t.Fatalf("cleanup changed startup evidence: %+v, %v", actual, err)
		}
		if actual, err := database.Head(ctx); err != nil || !reflect.DeepEqual(actual, saved) {
			t.Fatalf("cleanup changed the received configuration: %+v, %v", actual, err)
		}
		if attempt == 0 {
			databasePath := database.Path()
			if err := database.Close(); err != nil {
				t.Fatal(err)
			}
			database, err = store.Open(ctx, databasePath)
			if err != nil {
				t.Fatal(err)
			}
			defer database.Close()
		}
	}
}

type configSnapshotExecutor struct {
	t        *testing.T
	expected []byte
	checks   int
}

func (executor *configSnapshotExecutor) Run(_ context.Context, command coreruntime.Command, _ int64) ([]byte, error) {
	if command.Args[0] == "version" {
		return []byte("sing-box version 1.13.19\n"), nil
	}
	if command.Args[0] != "check" || len(command.Args) != 3 {
		executor.t.Fatalf("unexpected command: %+v", command)
	}
	actual, err := os.ReadFile(command.Args[2])
	if err != nil || string(actual) != string(executor.expected) {
		executor.t.Fatalf("reconstructed config = %q, %v; want %q", actual, err, executor.expected)
	}
	executor.checks++
	return nil, nil
}

func (*configSnapshotExecutor) Start(coreruntime.Command) (coreruntime.ChildProcess, error) {
	return nil, errors.New("check must not start a core")
}

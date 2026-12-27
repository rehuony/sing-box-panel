// SPDX-License-Identifier: GPL-3.0-or-later

package cli

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"

	"github.com/rehuony/sing-box-panel/internal/cliui"
	"github.com/rehuony/sing-box-panel/internal/sing-box-panel/installation"
	"github.com/rehuony/sing-box-panel/internal/sing-box-panel/settings"
	panelSystemd "github.com/rehuony/sing-box-panel/internal/sing-box-panel/systemd"
	"github.com/rehuony/sing-box-panel/internal/systemd"
)

func TestPruneFailureDiagnosticsAcrossStreams(t *testing.T) {
	for _, format := range []string{"text", "json", "jsonl"} {
		t.Run(format, func(t *testing.T) {
			config := commandSettingsFixture(t)
			unit := filepath.Join(t.TempDir(), panelSystemd.UnitName)
			if err := os.WriteFile(unit, []byte("fixture"), 0600); err != nil {
				t.Fatal(err)
			}
			service := &fakeSystemdService{
				filesResult: systemd.FilesResult{Scope: systemd.ScopeSystem, StatePath: config,
					Files: []systemd.FileStatus{{Path: unit, State: "managed", Managed: true}}},
				statusResult: systemd.Status{Scope: systemd.ScopeSystem, LoadState: "loaded", UnitFileStatePath: config, NeedDaemonReload: true},
			}
			var stdout, stderr bytes.Buffer
			root := NewRootCommand(Dependencies{Stdout: &stdout, Stderr: &stderr, Systemd: service, CleanupHistoryPath: testHistoryPath(t)})
			root.SetArgs([]string{"system", "prune", "--yes", "-c", config, "-f", format})
			err := root.ExecuteContext(t.Context())
			if !errors.Is(err, systemd.ErrConflict) || cliui.ExitCode(err) != 4 {
				t.Fatalf("lost failure classification: %v", err)
			}
			if writeErr := cliui.WriteError(&stderr, root, err); writeErr != nil {
				t.Fatal(writeErr)
			}
			if format == "text" {
				if strings.Contains(stdout.String(), "NeedDaemonReload") || strings.Count(stderr.String(), "NeedDaemonReload=yes") != 1 ||
					!strings.Contains(stdout.String(), "Files  0 removed") ||
					!strings.Contains(stderr.String(), "\n  - Inspect: systemctl cat") ||
					!strings.Contains(stderr.String(), "`systemctl daemon-reload`") {
					t.Fatalf("unclear or repeated diagnostics:\nstdout=%s\nstderr=%s", stdout.String(), stderr.String())
				}
			} else {
				var result installation.CleanupResult
				var problem struct {
					Code     string `json:"code"`
					Message  string `json:"message"`
					ExitCode int    `json:"exit_code"`
				}
				if err := json.Unmarshal(stdout.Bytes(), &result); err != nil || len(result.Remaining) == 0 || len(result.Warnings) == 0 {
					t.Fatalf("lost structured partial result: %s", stdout.String())
				}
				if err := json.Unmarshal(stderr.Bytes(), &problem); err != nil || problem.Code != "instance_cleanup_failed" || problem.ExitCode != 4 || !strings.Contains(problem.Message, "NeedDaemonReload=yes") {
					t.Fatalf("lost structured failure: %s", stderr.String())
				}
			}
			if _, err := os.Stat(config); err != nil {
				t.Fatal("cleanup removed settings despite stale service")
			}
		})
	}
}

func TestPruneDFRepeatAndReappearingHistory(t *testing.T) {
	config := commandSettingsFixture(t)
	data, err := settings.LoadDataDir(config)
	if err != nil {
		t.Fatal(err)
	}
	service := &fakeSystemdService{err: systemd.ErrUnsupportedOS}
	run := func(args ...string) string {
		t.Helper()
		args = append(args, "-c", config, "-f", "json")
		out, _, err := executeSystemCommand(t, service, args...)
		if err != nil {
			t.Fatal(err)
		}
		return out
	}
	run("system", "prune", "--yes")
	history := testHistoryPath(t)
	before, _ := os.ReadFile(history)
	info, _ := os.Stat(history)
	for _, args := range [][]string{{"system", "df"}, {"system", "prune"}, {"system", "prune", "--yes"}, {"system", "df"}} {
		run(args...)
	}
	after, _ := os.ReadFile(history)
	latest, _ := os.Stat(history)
	if !bytes.Equal(before, after) || !info.ModTime().Equal(latest.ModTime()) {
		t.Fatal("read-only/no-op changed history")
	}
	if err := os.MkdirAll(data, 0700); err != nil {
		t.Fatal(err)
	}
	foreign := filepath.Join(data, "new-owner")
	if err := os.WriteFile(foreign, []byte("keep"), 0600); err != nil {
		t.Fatal(err)
	}
	var report instanceFilesReport
	if err := json.Unmarshal([]byte(run("system", "df")), &report); err != nil {
		t.Fatal(err)
	}
	if report.History == nil || report.History.Outcome != "completed" || report.DataDir != "" {
		t.Fatalf("post-prune report: %+v", report)
	}
	var found bool
	for _, entry := range report.Entries {
		if entry.Path == data {
			found = entry.Cleanup == "retain" && strings.Contains(entry.Role, "historical")
		}
	}
	if !found {
		t.Fatal("historical path not visible")
	}
	var result installation.CleanupResult
	if err := json.Unmarshal([]byte(run("system", "prune", "--yes")), &result); err != nil {
		t.Fatal(err)
	}
	if len(result.Removed) != 0 || !slices.Contains(result.Retained, data) {
		t.Fatalf("historical deletion authorized: %+v", result)
	}
	if _, err := os.Stat(foreign); err != nil {
		t.Fatal(err)
	}
}

func TestPruneHistoryWriteFailurePrecedesServiceMutation(t *testing.T) {
	config := commandSettingsFixture(t)
	history := testHistoryPath(t)
	if err := os.MkdirAll(filepath.Dir(history), 0700); err != nil {
		t.Fatal(err)
	}
	if err := os.Symlink(config, history); err != nil {
		t.Fatal(err)
	}
	service := &fakeSystemdService{}
	_, _, err := executeSystemCommand(t, service, "system", "prune", "--yes", "-c", config)
	if err == nil {
		t.Fatal("unsafe history accepted")
	}
	if service.uninstallRequest.Scope != "" {
		t.Fatal("service mutated before validating history")
	}
	if _, err := os.Stat(config); err != nil {
		t.Fatal(err)
	}
}

type historyFailureService struct {
	fakeSystemdService
	afterUninstall func()
}

func (service *historyFailureService) Uninstall(ctx context.Context, request systemd.UninstallRequest) (systemd.UninstallResult, error) {
	service.afterUninstall()
	return service.fakeSystemdService.Uninstall(ctx, request)
}

func TestFinalHistoryFailurePreservesCompletedResult(t *testing.T) {
	config := commandSettingsFixture(t)
	history := testHistoryPath(t)
	service := &historyFailureService{fakeSystemdService: fakeSystemdService{
		filesResult:  systemd.FilesResult{Scope: systemd.ScopeUser, StatePath: config},
		statusResult: systemd.Status{UnitFileStatePath: config},
	}, afterUninstall: func() {
		// A concurrent replacement makes the final history write fail without
		// adding deletion authority or losing the already completed file removals.
		if err := os.Remove(history); err != nil {
			t.Fatal(err)
		}
		if err := os.Symlink(filepath.Join(t.TempDir(), "foreign"), history); err != nil {
			t.Fatal(err)
		}
	}}
	out, _, err := executeSystemCommand(t, service, "system", "prune", "--yes", "-c", config, "-f", "json")
	if err == nil {
		t.Fatal("final history failure reported success")
	}
	var result installation.CleanupResult
	if err := json.Unmarshal([]byte(out), &result); err != nil {
		t.Fatal(err)
	}
	if !slices.Contains(result.Removed, config) || len(result.Warnings) == 0 {
		t.Fatalf("lost completed cleanup: %+v", result)
	}
	if _, err := os.Stat(config); !os.IsNotExist(err) {
		t.Fatal("instance cleanup did not finish")
	}
}

// SPDX-License-Identifier: GPL-3.0-or-later

package cli

import (
	"context"
	"errors"
	"fmt"
	"io"
	"path/filepath"
	"time"

	"github.com/rehuony/sing-box-panel/internal/buildinfo"
	"github.com/rehuony/sing-box-panel/internal/cliui"
	"github.com/rehuony/sing-box-panel/internal/pathguard"
	"github.com/rehuony/sing-box-panel/internal/procctl"
	"github.com/rehuony/sing-box-panel/internal/sing-box-panel/installation"
	"github.com/rehuony/sing-box-panel/internal/sing-box-panel/settings"
	"github.com/rehuony/sing-box-panel/internal/systemd"
	"github.com/spf13/cobra"
)

func newSystemCommand(state *options, service systemdService, build buildinfo.Info) *cobra.Command {
	root := cliui.Group("system", "Inspect, back up, restore or prune the selected instance's files and data")
	root.AddCommand(newSystemDFCommand(state, service), newSystemPruneCommand(state, service),
		newSystemBackupCommand(state, build), newSystemRestoreCommand(state, build))
	return root
}

type instanceFilesReport struct {
	installation.Report
	Service          systemd.FilesResult `json:"service"`
	ServiceState     string              `json:"service_state"`
	ServiceMatches   bool                `json:"service_matches_instance"`
	ServiceDataDir   string              `json:"service_data_dir,omitempty"`
	ServiceDataKnown bool                `json:"service_data_known"`
	Preview          bool                `json:"preview"`
}

func inspectInstanceFiles(ctx context.Context, path string, scope systemd.Scope, service systemdService, historyPaths ...string) (instanceFilesReport, error) {
	historyPath := installation.DefaultHistoryPath()
	if len(historyPaths) > 0 {
		historyPath = historyPaths[0]
	}
	files, inspectErr := installation.InspectWithHistory(ctx, path, historyPath)
	var err error
	result := instanceFilesReport{Report: files, ServiceState: "unavailable"}
	if service == nil {
		return result, inspectErr
	}
	result.Service, err = service.Files(ctx, scope)
	if errors.Is(err, systemd.ErrUnsupportedOS) {
		result.ServiceState = "unsupported"
		return result, inspectErr
	}
	if err != nil {
		result.Warnings = append(result.Warnings, err.Error())
		return result, errors.Join(inspectErr, err)
	}
	result.ServiceState = "inspected"
	result.ServiceMatches = result.Service.StatePath != "" && filepath.Clean(result.Service.StatePath) == files.SettingsPath
	if result.Service.StatePath != "" {
		dataDir, err := settings.LoadDataDir(result.Service.StatePath)
		if err == nil {
			result.ServiceDataDir = dataDir
			result.ServiceDataKnown = true
		}
	}
	return result, inspectErr
}

func newSystemDFCommand(state *options, service systemdService) *cobra.Command {
	var rawScope string
	command := &cobra.Command{Use: "df", Short: "List selected instance files, storage paths and cleanup scope", Args: cobra.NoArgs,
		RunE: func(cmd *cobra.Command, _ []string) error {
			scope, err := cliui.ParseScope(rawScope)
			if err != nil {
				return err
			}
			report, err := inspectInstanceFiles(cmd.Context(), state.settingsPath, scope, service, state.historyPath)
			return cliui.WriteInventory(cmd.OutOrStdout(), state.format, report, err)
		},
	}
	cliui.AddScopeFlag(command, &rawScope)
	return command
}

func newSystemPruneCommand(state *options, service systemdService) *cobra.Command {
	var rawScope string
	var yes bool
	command := &cobra.Command{Use: "prune", Short: "Preview cleanup; --yes stops the instance and removes its settings and entire data directory", Args: cobra.NoArgs,
		RunE: func(cmd *cobra.Command, _ []string) error {
			scope, err := cliui.ParseScope(rawScope)
			if err != nil {
				return err
			}
			report, err := inspectInstanceFiles(cmd.Context(), state.settingsPath, scope, service, state.historyPath)
			if err != nil || !yes {
				report.Preview = err == nil
				return cliui.WriteInventory(cmd.OutOrStdout(), state.format, report, err)
			}
			style := cliui.NewStyle(cmd.OutOrStdout(), state.format)
			result, cleanupErr := pruneInstance(cmd.Context(), report, service)
			if err := cliui.Write(cmd.OutOrStdout(), state.format, result, cleanupText(result, cleanupErr, style)); err != nil {
				return err
			}
			if err := writeCleanupWarnings(cmd.ErrOrStderr(), state.format, result, cleanupErr); err != nil {
				cleanupErr = errors.Join(cleanupErr, err)
			}
			if cleanupErr != nil {
				return classifyCleanupError(cleanupErr)
			}
			return nil
		},
	}
	cliui.AddScopeFlag(command, &rawScope)
	command.Flags().BoolVar(&yes, "yes", false, "permanently remove the selected settings, all data-directory contents and matching managed service")
	return command
}

func stopInstanceForCleanup(ctx context.Context, report instanceFilesReport, service systemdService) (*systemd.UninstallResult, error) {
	var uninstalled *systemd.UninstallResult
	if report.ServiceState == "unavailable" {
		return nil, errors.New("system service ownership could not be inspected")
	}
	if !report.ServiceMatches && len(report.Service.Files) > 0 && report.Service.Files[0].State != "missing" {
		if !report.ServiceDataKnown {
			return nil, errors.New("installed service settings are unknown; resolve its ownership before cleanup")
		}
		overlap, err := pathguard.Overlap(report.DataDir, report.ServiceDataDir)
		if err != nil {
			return nil, err
		}
		if overlap {
			return nil, errors.New("another service configuration shares or overlaps this data directory; select that service's settings before cleanup")
		}
		for _, path := range []string{report.Service.StatePath, report.ServiceDataDir} {
			contained, err := pathguard.Contains(report.DataDir, path)
			if err != nil {
				return nil, err
			}
			if contained {
				return nil, errors.New("another service depends on a settings or data path inside this data directory; relocate it before cleanup")
			}
		}
	}
	if report.ServiceMatches {
		for _, file := range report.Service.Files {
			if file.State != "missing" && !file.Retained && !file.Managed {
				return nil, fmt.Errorf("refusing cleanup of unmanaged service file %s", file.Path)
			}
		}
		status, err := service.Status(ctx, report.Service.Scope)
		if err != nil && !errors.Is(err, systemd.ErrNotInstalled) {
			return nil, err
		}
		if err == nil && status.LoadState == "loaded" {
			if err := status.ValidateStatePath(report.SettingsPath, "settings"); err != nil {
				return nil, err
			}
		}
		result, err := service.Uninstall(ctx, systemd.UninstallRequest{Scope: report.Service.Scope})
		uninstalled = &result
		if err != nil && !errors.Is(err, systemd.ErrNotInstalled) {
			return uninstalled, err
		}
	}
	if report.DataDir == "" {
		return uninstalled, nil
	}
	for _, entry := range report.Entries {
		if entry.Path == filepath.Join(report.DataDir, procctl.SocketName) && entry.State != "socket" && entry.State != "missing" {
			// A leftover non-socket cannot answer stop requests. Clean still must
			// acquire the runtime lease, so a live owner cannot be bypassed.
			return uninstalled, nil
		}
	}
	stopCtx, cancel := context.WithTimeout(ctx, 30*time.Second)
	defer cancel()
	_, err := procctl.Stop(stopCtx, report.DataDir)
	return uninstalled, err
}

func classifyCleanupError(err error) error {
	return &cliui.Error{Kind: cliui.ErrorConflict, Code: "instance_cleanup_failed", Message: err.Error(), Cause: err}
}

func (report instanceFilesReport) InventoryText(style cliui.Style) string {
	view := cliui.Inventory{
		Config: style.Path(report.SettingsPath), Service: instanceServiceText(report),
		Preview: report.Preview, Removable: hasCleanupTargets(report), Warnings: report.Warnings,
		Entries: make([]cliui.TreeEntry, 0, len(report.Entries)+len(report.Service.Files)),
	}
	for _, entry := range report.Entries {
		switch {
		case entry.Role == "panel settings" && entry.State == "missing":
			view.Config += " (missing)"
		case entry.Role == "panel executable":
			view.Executable = entry.Path
		}
		if entry.State != "missing" {
			view.Entries = append(view.Entries, cliui.InstanceEntry(entry))
		}
	}
	for _, file := range report.Service.Files {
		if file.State != "missing" {
			view.Entries = append(view.Entries, cliui.ServiceEntry(file, report.Service.Scope, report.ServiceMatches))
		}
	}
	return style.Inventory(view)
}

// instanceServiceText reports the inspected service and whether its unit
// runs the selected settings.
func instanceServiceText(report instanceFilesReport) string {
	switch report.ServiceState {
	case "unsupported":
		return "unsupported on this platform"
	case "unavailable":
		return "inspection unavailable"
	}
	if report.ServiceMatches {
		return string(report.Service.Scope) + ", uses these settings"
	}
	for _, file := range report.Service.Files {
		if file.State != "missing" {
			return string(report.Service.Scope) + ", uses other settings"
		}
	}
	return "not installed"
}

func cleanupText(result installation.CleanupResult, cleanupErr error, style cliui.Style) string {
	heading := style.Success("Cleanup results")
	if cleanupErr != nil {
		heading = style.Failure("Cleanup interrupted; confirmed results only")
	}
	entries := make([]cliui.TreeEntry, 0, len(result.Removed)+len(result.Retained)+len(result.Remaining))
	for _, path := range result.Removed {
		entries = append(entries, cliui.TreeEntry{Path: path, Label: "removed"})
	}
	for _, path := range result.Retained {
		entries = append(entries, cliui.TreeEntry{Path: path, Label: "retained"})
	}
	for _, path := range result.Remaining {
		entries = append(entries, cliui.TreeEntry{Path: path, Label: "remaining"})
	}
	fields := []cliui.Field{{Label: "Files", Value: fmt.Sprintf("%d removed, %d remaining, %d retained",
		len(result.Removed), len(result.Remaining), len(result.Retained))}}
	var notes []string
	if cleanupErr == nil && len(result.Removed) == 0 {
		notes = append(notes, "No removable resources remain for this instance.")
	}
	return cliui.Section(heading, cliui.Fields(fields...), style.Tree(entries), cliui.Lines(notes...))
}

// writeCleanupWarnings omits diagnostics already reported by the final error.
func writeCleanupWarnings(writer io.Writer, format cliui.Format, result installation.CleanupResult, cleanupErr error) error {
	if format != cliui.Text {
		return nil
	}
	excluded := make(map[string]bool)
	if cleanupErr != nil {
		for _, line := range cliui.DiagnosticLines([]string{cleanupErr.Error()}) {
			excluded[line] = true
		}
	}
	var warnings []string
	for _, line := range cliui.DiagnosticLines(result.Warnings) {
		if !excluded[line] {
			warnings = append(warnings, line)
		}
	}
	if len(warnings) == 0 {
		return nil
	}
	style := cliui.NewStyle(writer, format)
	_, err := fmt.Fprintln(writer, "\n"+style.Diagnostic(style.Warning("Warnings"), warnings))
	return err
}

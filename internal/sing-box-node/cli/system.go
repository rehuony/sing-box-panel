// SPDX-License-Identifier: GPL-3.0-or-later

package cli

import (
	"context"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"slices"
	"time"

	"github.com/rehuony/sing-box-panel/internal/cliui"
	"github.com/rehuony/sing-box-panel/internal/instancefiles"
	"github.com/rehuony/sing-box-panel/internal/pathguard"
	"github.com/rehuony/sing-box-panel/internal/procctl"
	"github.com/rehuony/sing-box-panel/internal/sing-box-node/hostnetwork"
	"github.com/rehuony/sing-box-panel/internal/sing-box-node/settings"
	"github.com/rehuony/sing-box-panel/internal/systemd"
	"github.com/spf13/cobra"
)

// stopTimeout bounds how long prune waits for a manually started node.
const stopTimeout = 30 * time.Second

// instanceReport is everything the selected settings own: the settings
// file, its data directory with every entry in it, the service whose unit
// names the settings, and the executable, which prune keeps.
type instanceReport struct {
	SettingsPath string          `json:"settings_path"`
	Executable   string          `json:"executable"`
	DataDir      string          `json:"data_dir"`
	Service      *systemd.Status `json:"service,omitempty"`
	// ServiceState is how the service was found: inspected (its unit names
	// these settings), other_settings, unknown_settings (its unit file or a
	// drop-in hides them), not_installed, unsupported or unavailable.
	ServiceState string                `json:"service_state"`
	Entries      []instancefiles.Entry `json:"entries"`
	Warnings     []string              `json:"warnings,omitempty"`
	preview      bool
}

func newSystemCommand(state *options, service systemdService) *cobra.Command {
	root := cliui.Group("system", "Inspect or remove this node's files")
	df := &cobra.Command{
		Use:   "df",
		Short: "Show the settings, data and service files of the selected node and their sizes",
		Args:  cobra.NoArgs,
		RunE: func(cmd *cobra.Command, _ []string) error {
			report, err := inspectInstance(cmd.Context(), state.settingsPath, service)
			return cliui.WriteInventory(cmd.OutOrStdout(), state.format, report, err)
		},
	}

	var yes bool
	prune := &cobra.Command{
		Use:   "prune",
		Short: "Preview, or with --yes remove, the selected node's service, settings and data",
		Long: "Without --yes, list what would be removed. With --yes, stop the node, uninstall the service whose unit names " +
			"these settings, then delete the settings file and the whole data directory, including the enrollment, installed " +
			"cores and logs. The executable is kept. This cannot be undone.",
		Args: cobra.NoArgs,
		RunE: func(cmd *cobra.Command, _ []string) error {
			report, err := inspectInstance(cmd.Context(), state.settingsPath, service)
			if err != nil || !yes {
				report.preview = err == nil
				return cliui.WriteInventory(cmd.OutOrStdout(), state.format, report, err)
			}
			style := cliui.NewStyle(cmd.OutOrStdout(), state.format)
			removed, err := pruneInstance(cmd.Context(), report, service)
			if outputErr := cliui.Write(cmd.OutOrStdout(), state.format, map[string]any{"removed": removed}, pruneText(removed, err, style)); outputErr != nil {
				return errors.Join(err, outputErr)
			}
			return cliui.Fail(cliui.ErrorConflict, "instance_cleanup_failed", err)
		},
	}
	prune.Flags().BoolVar(&yes, "yes", false, "stop the node and permanently delete its service, settings and data")
	reset := &cobra.Command{
		Use: "reset-network", Short: "Disable host TUN and release managed kernel settings on a stopped node",
		Long: "Stop the node first. Disable host traffic capture, undo any pending trial and restore kernel values that this node still controls. Local changes and legacy sysctl.d files are preserved.",
		Args: cobra.NoArgs,
		RunE: func(cmd *cobra.Command, _ []string) error {
			if err := systemd.CheckRootStart("sing-box-node", state.settingsPath); err != nil {
				return cliui.Fail(cliui.ErrorPermission, "root_start_refused", err)
			}
			dir, err := settings.LoadDataDir(state.settingsPath)
			if err != nil {
				return cliui.Fail(cliui.ErrorValidation, "settings_invalid", err)
			}
			if err := hostnetwork.Reset(cmd.Context(), dir); err != nil {
				return cliui.Fail(cliui.ErrorConflict, "network_reset_failed", err)
			}
			return cliui.Write(cmd.OutOrStdout(), state.format, map[string]bool{"reset": true}, "Host networking disabled. Locally changed values were preserved.")
		},
	}
	root.AddCommand(df, prune, reset)
	return root
}

// inspectInstance reports the selected node's files without changing any.
func inspectInstance(ctx context.Context, settingsPath string, service systemdService) (instanceReport, error) {
	path, err := filepath.Abs(filepath.Clean(settingsPath))
	if err != nil {
		return instanceReport{}, err
	}
	report := instanceReport{SettingsPath: path, ServiceState: "unavailable"}
	err = report.inspectFiles(ctx)
	// Preserve the node's "link" spelling in structured output.
	for i := range report.Entries {
		if report.Entries[i].State == "symlink" {
			report.Entries[i].State = "link"
		}
	}
	if err != nil {
		report.Warnings = append(report.Warnings, err.Error())
		return report, err
	}
	if service != nil {
		status, err := service.Status(ctx, systemd.ScopeAuto)
		switch {
		case errors.Is(err, systemd.ErrUnsupportedOS):
			report.ServiceState = "unsupported"
		case errors.Is(err, systemd.ErrNotInstalled):
			report.ServiceState = "not_installed"
		case err != nil:
		case status.UnitFileStatePath == "":
			report.ServiceState = "unknown_settings"
		case status.UnitFileStatePath != path:
			report.ServiceState = "other_settings"
		default:
			report.ServiceState = "inspected"
			report.Service = &status
			files, err := service.Files(ctx, status.Scope)
			if err != nil {
				report.Warnings = append(report.Warnings, err.Error())
			}
			for _, file := range files.Files {
				if file.State != "missing" {
					entry := instancefiles.Entry{Path: file.Path, Role: "service", State: file.State}
					if file.Retained {
						entry.Cleanup = "retain"
					}
					report.Entries = append(report.Entries, entry)
				}
			}
			return report, err
		}
	}
	return report, nil
}

func (report *instanceReport) inspectFiles(ctx context.Context) error {
	executable, err := os.Executable()
	if err != nil {
		return err
	}
	report.Executable = executable
	path := report.SettingsPath
	defer func() { instancefiles.SumDirectories(report.Entries) }()
	for _, file := range []struct{ path, role string }{
		{executable, "executable"}, {path, "settings"}, {path + ".lock", "settings lock"},
	} {
		entry, err := instancefiles.Inspect(file.path)
		if err != nil {
			return err
		}
		if entry.State == "missing" && file.role != "settings" {
			continue
		}
		entry.Role = file.role
		report.Entries = append(report.Entries, entry)
		if file.role == "settings" && entry.State != "missing" {
			if entry.State != "file" {
				return errors.New("settings path must be a regular file")
			}
			report.DataDir, err = settings.LoadDataDir(path)
			if err != nil {
				return err
			}
		}
	}
	var root *os.Root
	if report.DataDir != "" {
		var entry instancefiles.Entry
		entry, root, err = instancefiles.OpenDataDir(report.DataDir)
		if entry.State != "missing" {
			entry.Role = "data directory"
			report.Entries = append(report.Entries, entry)
		}
		if err != nil {
			return err
		}
		if root != nil {
			defer root.Close()
		}
	}
	report.Entries, err = instancefiles.AppendSettingsDir(report.Entries, path, report.DataDir, "sing-box-node")
	if err != nil || root == nil {
		return err
	}
	report.Entries, err = instancefiles.AppendData(ctx, root, report.Entries, func(_ string, entry *instancefiles.Entry) {
		entry.Role = "data"
	})
	return err
}

// InventoryText lists the selected node's files as a tree, or, for a preview of
// prune, what prune would delete.
func (report instanceReport) InventoryText(style cliui.Style) string {
	service := map[string]string{
		"other_settings": "installed for other settings", "unknown_settings": "installed with unknown settings (check drop-ins)",
		"not_installed": "not installed",
		"unsupported":   "unsupported on this platform", "unavailable": "inspection unavailable",
	}[report.ServiceState]
	if report.Service != nil {
		service = string(report.Service.Scope) + ", uses these settings"
	}
	view := cliui.Inventory{
		Config: style.Path(report.SettingsPath), Executable: report.Executable, Service: service,
		Preview: report.preview, Warnings: report.Warnings, Entries: make([]cliui.TreeEntry, 0, len(report.Entries)),
	}
	for _, entry := range report.Entries {
		if entry.State == "missing" {
			if entry.Role == "settings" {
				view.Config += " (missing)"
			}
			continue
		}
		if entry.Role == "service" {
			file := systemd.FileStatus{Path: entry.Path, State: entry.State, Managed: entry.State == "managed", Retained: entry.Cleanup == "retain"}
			view.Entries = append(view.Entries, cliui.ServiceEntry(file, report.Service.Scope, true))
			view.Removable = view.Removable || file.Managed
			continue
		}
		view.Entries = append(view.Entries, cliui.InstanceEntry(entry))
		if entry.Role != "executable" && entry.Cleanup != "retain" && (entry.Role != "settings directory" || *entry.Empty) {
			view.Removable = true
		}
	}
	return style.Inventory(view)
}

// pruneText lists what prune removed, which is everything it confirmed even
// when it failed.
func pruneText(removed []string, err error, style cliui.Style) string {
	heading := style.Success("Cleanup results")
	if err != nil {
		heading = style.Failure("Cleanup interrupted; confirmed results only")
	}
	entries := make([]cliui.TreeEntry, 0, len(removed))
	for _, path := range removed {
		entries = append(entries, cliui.TreeEntry{Path: path, Label: "removed"})
	}
	note := ""
	if err == nil && len(removed) == 0 {
		note = "No files remain for these settings."
	}
	return cliui.Section(heading, cliui.Fields(cliui.Field{Label: "Files", Value: fmt.Sprintf("%d removed", len(removed))}),
		style.Tree(entries), note)
}

// pruneInstance stops the node, uninstalls its service and deletes its
// settings and data directory, refusing roots, homes and shared system
// directories. It returns what it removed, even after a failure.
func pruneInstance(ctx context.Context, report instanceReport, service systemdService) ([]string, error) {
	var removed []string
	if report.DataDir != "" {
		if err := pathguard.RejectShared(report.DataDir); err != nil {
			return nil, fmt.Errorf("refusing to delete the data directory %s: %w", report.DataDir, err)
		}
		if info, err := os.Lstat(report.DataDir); err == nil && info.Mode()&os.ModeSymlink != 0 {
			return nil, fmt.Errorf("refusing to delete the data directory %s: it is a symbolic link", report.DataDir)
		}
		containsExecutable, err := pathguard.Contains(report.DataDir, report.Executable)
		if err != nil {
			return nil, err
		}
		if containsExecutable {
			return nil, fmt.Errorf("refusing to delete the data directory %s: it holds the running executable", report.DataDir)
		}
	}
	if report.Service != nil {
		result, err := service.Uninstall(ctx, systemd.UninstallRequest{Scope: report.Service.Scope})
		removed = append(removed, result.RemovedPaths...)
		if err != nil {
			return removed, fmt.Errorf("uninstall the service: %w", err)
		}
	}
	if report.DataDir != "" {
		if running, err := procctl.LeaseHeld(report.DataDir); err == nil && running {
			stopCtx, cancel := context.WithTimeout(ctx, stopTimeout)
			_, err := procctl.Stop(stopCtx, report.DataDir)
			cancel()
			if err != nil {
				return removed, fmt.Errorf("stop the running node: %w", err)
			}
		}
		if _, err := os.Lstat(report.DataDir); err == nil {
			if err := hostnetwork.Reset(ctx, report.DataDir); err != nil {
				return removed, err
			}
			if err := os.RemoveAll(report.DataDir); err != nil {
				return removed, fmt.Errorf("delete the data directory: %w", err)
			}
			removed = append(removed, report.DataDir)
		}
	}
	for _, path := range []string{report.SettingsPath, report.SettingsPath + ".lock"} {
		if err := os.Remove(path); err == nil {
			removed = append(removed, path)
		} else if !errors.Is(err, os.ErrNotExist) {
			return removed, fmt.Errorf("delete %s: %w", path, err)
		}
	}
	// The settings directory goes only when nothing else is in it.
	directory := filepath.Dir(report.SettingsPath)
	if entries, err := os.ReadDir(directory); err == nil && len(entries) == 0 && filepath.Base(directory) == "sing-box-node" {
		if err := os.Remove(directory); err == nil {
			removed = append(removed, directory)
		}
	}
	slices.Sort(removed)
	return slices.Compact(removed), nil
}

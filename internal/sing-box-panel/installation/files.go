// SPDX-License-Identifier: GPL-3.0-or-later

// Package installation inspects and removes the persistent files of one panel instance.
package installation

import (
	"context"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"strings"

	"github.com/rehuony/sing-box-panel/internal/database"
	"github.com/rehuony/sing-box-panel/internal/instancefiles"
	"github.com/rehuony/sing-box-panel/internal/pathguard"
	"github.com/rehuony/sing-box-panel/internal/procctl"
	"github.com/rehuony/sing-box-panel/internal/selfupdate"
	"github.com/rehuony/sing-box-panel/internal/sing-box-panel/backup"
	"github.com/rehuony/sing-box-panel/internal/sing-box-panel/releases"
	"github.com/rehuony/sing-box-panel/internal/sing-box-panel/settings"
	"github.com/rehuony/sing-box-panel/internal/sing-box-panel/store"
)

// Entry reports a selected instance path without reading secrets into output.
type Entry = instancefiles.Entry

type Report struct {
	SettingsPath string `json:"settings_path"`
	// DataDir is empty when the selected settings file is missing.
	DataDir          string          `json:"data_dir"`
	DatabaseIdentity string          `json:"database_identity"`
	Entries          []Entry         `json:"entries"`
	HistoryPath      string          `json:"history_path,omitempty"`
	History          *CleanupHistory `json:"history,omitempty"`
	Warnings         []string        `json:"warnings,omitempty"`
}

// Known names provide descriptive roles; every entry inside DataDir is in scope.
var knownDataPaths = []struct{ name, role string }{
	{"artifact-cache", "verified core archives that nodes install from"},
	{backup.DirectoryName, "panel backups: scheduled, manual and made before each restore, and a restore staged to apply at the next start"},
	{"imports", "staged core uploads"},
	{releases.CacheDir, "verified node release of the panel's version that nodes update from"},
	{selfupdate.UpdatesDir, "panel updates being received or staged, and the last update's outcome"},
	{procctl.SocketName, "local process control"},
	{"panel.db-shm", "database shared memory"},
	{"panel.db-wal", "database write-ahead log"},
	{"panel.db", "database (nodes and their configurations, runtime history and product state)"},
	{procctl.LeaseFileName, "process ownership lock"},
}

// Inspect never initializes settings or databases and never runs migrations.
func Inspect(ctx context.Context, settingsPath string) (Report, error) {
	if err := ctx.Err(); err != nil {
		return Report{}, err
	}
	abs, err := filepath.Abs(settingsPath)
	if err != nil {
		return Report{}, err
	}
	report := Report{SettingsPath: abs, Entries: []Entry{}, DatabaseIdentity: "unknown"}
	defer func() { instancefiles.SumDirectories(report.Entries) }()
	executable, err := os.Executable()
	if err != nil {
		return report, err
	}
	executableEntry, err := inspectEntry(executable, "panel executable", "retain")
	if err != nil {
		return report, err
	}
	report.Entries = append(report.Entries, executableEntry)
	settingsEntry, err := inspectEntry(abs, "panel settings", "remove")
	if err != nil {
		settingsEntry.State = "unreadable"
	}
	report.Entries = append(report.Entries, settingsEntry)
	if err != nil {
		return report, err
	}
	for _, sidecar := range []struct{ suffix, role string }{{".lock", "settings write lock"}, {".pending", "settings recovery journal"}, {".location", "data location and migration state"}} {
		entry, err := inspectEntry(abs+sidecar.suffix, sidecar.role, "remove")
		if err != nil {
			return report, err
		}
		if entry.State != "missing" {
			report.Entries = append(report.Entries, entry)
		}
	}
	report.DataDir, err = selectedDataDir(abs)
	if err != nil {
		return report, err
	}
	var root *os.Root
	if report.DataDir != "" {
		report.DatabaseIdentity = "missing"
		var entry Entry
		entry, root, err = instancefiles.OpenDataDir(report.DataDir)
		entry.Role, entry.Cleanup = "instance data directory", "remove"
		if entry.State == "symlink" {
			entry.Cleanup = "remove_link"
		}
		report.Entries = append(report.Entries, entry)
		if err != nil {
			return report, err
		}
		if root != nil {
			defer root.Close()
		}
	}
	report.Entries, err = instancefiles.AppendSettingsDir(report.Entries, abs, report.DataDir, "sing-box-panel")
	if err != nil || root == nil {
		return report, err
	}
	report.DatabaseIdentity, err = databaseIdentity(ctx, root)
	if err != nil {
		return report, err
	}
	report.Entries, err = instancefiles.AppendData(ctx, root, report.Entries, func(name string, entry *Entry) {
		entry.Role = "instance data"
		for _, item := range knownDataPaths {
			if name == item.name || strings.HasPrefix(name, item.name+"/") {
				entry.Role = item.role
				break
			}
		}
		entry.Cleanup = "remove"
		if entry.State == "symlink" {
			entry.Cleanup = "remove_link"
		}
	})
	return report, err
}

func inspectEntry(path, role, cleanup string) (Entry, error) {
	entry, err := instancefiles.Inspect(path)
	entry.Role, entry.Cleanup = role, cleanup
	if entry.State == "symlink" && cleanup != "retain" {
		entry.Cleanup = "remove_link"
	}
	return entry, err
}

func databaseIdentity(ctx context.Context, root *os.Root) (string, error) {
	info, err := root.Lstat("panel.db")
	if errors.Is(err, os.ErrNotExist) {
		return "missing", nil
	}
	if err != nil {
		return "unknown", err
	}
	if !info.Mode().IsRegular() {
		return "unrecognized", nil
	}
	// Include committed WAL identity without initializing a database. Incomplete
	// recovery state remains unknown; identity is diagnostic, not cleanup permission.
	id, err := database.ReadApplicationID(ctx, filepath.Join(root.Name(), "panel.db"))
	if err != nil {
		if ctx.Err() != nil {
			return "unknown", ctx.Err()
		}
		return "unknown", nil
	}
	if id == store.ApplicationID {
		return "sing-box-panel", nil
	}

	return "unrecognized", nil
}

// ValidateCleanup limits complete removal to the selected instance directory.
// Content identity is irrelevant; shared paths, linked roots and the executable
// remain protected even when the user confirms removal of all instance data.
func ValidateCleanup(report Report) error {
	if report.DataDir == "" {
		for _, entry := range report.Entries {
			if entry.Role == "panel settings" && entry.State != "missing" {
				return errors.New("cannot determine the data directory for cleanup")
			}
		}
		return nil
	}
	if !filepath.IsAbs(report.DataDir) || strings.TrimSpace(report.SettingsPath) == "" {
		return errors.New("absolute data directory and settings path are required")
	}
	if len(report.Entries) == 0 {
		return errors.New("instance inventory is required")
	}
	dataDir, err := pathguard.Resolve(report.DataDir)
	if err != nil {
		return err
	}
	// Migration also uses this boundary, without an inventory from df. Protect
	// the fixed history location even when the caller has no history to report.
	historyPath := report.HistoryPath
	if historyPath == "" {
		historyPath = DefaultHistoryPath()
	}
	contains, err := pathguard.Contains(dataDir, filepath.Dir(historyPath))
	if err != nil {
		return err
	}
	if contains {
		return errors.New("data directory contains the retained cleanup history directory; keep history outside the data directory before cleanup or migration")
	}
	if err := pathguard.RejectShared(dataDir); errors.Is(err, pathguard.ErrShared) {
		return fmt.Errorf("refusing to clean %w", err)
	} else if err != nil {
		return err
	}
	executable, err := pathguard.Resolve(report.Entries[0].Path)
	if err != nil {
		return err
	}
	if pathguard.Within(dataDir, executable) {
		return errors.New("panel executable is inside the data directory; move it outside before cleanup")
	}
	for _, entry := range report.Entries {
		switch entry.Role {
		case "panel settings":
			if entry.State != "file" && entry.State != "missing" {
				return errors.New("settings path must be a regular file")
			}
		case "instance data directory":
			if entry.State != "directory" && entry.State != "missing" {
				return errors.New("data directory must be a physical directory")
			}
		}
	}
	return nil
}

func selectedDataDir(path string) (string, error) {
	if info, err := os.Lstat(path); err == nil {
		if !info.Mode().IsRegular() {
			return "", errors.New("settings path must be a regular file")
		}
		return settings.LoadDataDir(path)
	} else if !errors.Is(err, os.ErrNotExist) {
		return "", err
	}
	if err := settings.CheckPending(path); err != nil {
		return "", err
	}
	location, err := settings.ReadDataLocation(path)
	if errors.Is(err, os.ErrNotExist) {
		return "", nil
	}
	if err != nil {
		return "", err
	}
	if location.Move != nil {
		return "", errors.New("restore settings to finish the data directory migration before cleanup")
	}
	return location.DataDir, nil
}

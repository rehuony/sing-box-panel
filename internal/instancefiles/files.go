// SPDX-License-Identifier: GPL-3.0-or-later

// Package instancefiles inventories the paths reported by both system df commands.
package instancefiles

import (
	"context"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"os"
	"path/filepath"
	"slices"

	"github.com/rehuony/sing-box-panel/internal/pathguard"
)

// Entry describes one path. Bytes counts regular file content, including
// the reported descendants of a directory. Cleanup records any explicit removal policy.
type Entry struct {
	Path    string `json:"path"`
	Role    string `json:"role"`
	State   string `json:"state"`
	Bytes   int64  `json:"bytes"`
	Cleanup string `json:"cleanup,omitempty"`
	Empty   *bool  `json:"empty,omitempty"`
}

func describe(path string, info fs.FileInfo) Entry {
	entry := Entry{Path: path}
	switch {
	case info.Mode().IsRegular():
		entry.State, entry.Bytes = "file", info.Size()
	case info.IsDir():
		entry.State = "directory"
	case info.Mode()&os.ModeSymlink != 0:
		entry.State = "symlink"
	case info.Mode()&os.ModeSocket != 0:
		entry.State = "socket"
	default:
		entry.State = "special"
	}
	return entry
}

func stat(path string) (Entry, error) {
	info, err := os.Lstat(path)
	if errors.Is(err, os.ErrNotExist) {
		return Entry{Path: path, State: "missing"}, nil
	}
	if err != nil {
		return Entry{Path: path}, fmt.Errorf("inspect %s: %w", path, err)
	}
	return describe(path, info), nil
}

// Inspect checks a single path without following a link. Only a directory
// that was read successfully can be marked empty.
func Inspect(path string) (Entry, error) {
	entry, err := stat(path)
	if err != nil {
		return entry, err
	}
	if entry.State == "directory" {
		directory, err := os.Open(path)
		if err != nil {
			return entry, err
		}
		_, readErr := directory.ReadDir(1)
		_ = directory.Close()
		if readErr != nil && !errors.Is(readErr, io.EOF) {
			return entry, readErr
		}
		entry.Empty = new(errors.Is(readErr, io.EOF))
	}
	return entry, nil
}

// OpenDataDir reports an absent data root without creating it. A link at
// the root must not turn the inventory into a walk of some other directory.
func OpenDataDir(path string) (Entry, *os.Root, error) {
	entry, err := stat(path)
	if err != nil || entry.State == "missing" {
		return entry, nil, err
	}
	if entry.State != "directory" {
		return entry, nil, errors.New("data directory must be a physical directory")
	}
	root, err := os.OpenRoot(path)
	return entry, root, err
}

// AppendSettingsDir lists the installer-owned directory and its direct
// children. A custom settings path does not grant scope over its neighbours.
func AppendSettingsDir(entries []Entry, settingsPath, dataDir, component string) ([]Entry, error) {
	dir := filepath.Dir(settingsPath)
	if filepath.Base(dir) != component || (dataDir != "" && pathguard.Within(dataDir, dir)) {
		return entries, nil
	}
	entry, err := Inspect(dir)
	if err != nil {
		return entries, err
	}
	entry.Role, entry.Cleanup = "settings directory", "remove_if_empty"
	if entry.State != "directory" {
		entry.Cleanup = "retain"
		return append(entries, entry), nil
	}
	known := entries
	entries = append(entries, entry)
	children, err := os.ReadDir(dir)
	if err != nil {
		return entries, err
	}
	for _, child := range children {
		path := filepath.Join(dir, child.Name())
		if slices.ContainsFunc(known, func(item Entry) bool { return item.Path == path }) {
			continue
		}
		item, err := Inspect(path)
		if err != nil {
			return entries, err
		}
		item.Role, item.Cleanup = "other configuration directory content", "retain"
		entries = append(entries, item)
	}
	return entries, nil
}

// AppendData walks the open data root once in name order. Paths already
// reported (such as settings and their lock) retain their original roles.
func AppendData(ctx context.Context, root *os.Root, entries []Entry, describeData func(string, *Entry)) ([]Entry, error) {
	known := make(map[string]int, len(entries))
	for i, entry := range entries {
		known[entry.Path] = i
	}
	var walk func(string, int) error
	walk = func(name string, index int) error {
		if err := ctx.Err(); err != nil {
			return err
		}
		children, err := fs.ReadDir(root.FS(), name)
		if err != nil {
			return fmt.Errorf("read %s: %w", filepath.Join(root.Name(), name), err)
		}
		entries[index].Empty = new(len(children) == 0)
		for _, child := range children {
			if err := ctx.Err(); err != nil {
				return err
			}
			relative := filepath.Join(name, child.Name())
			path := filepath.Join(root.Name(), relative)
			info, err := child.Info()
			if err != nil {
				return fmt.Errorf("inspect %s: %w", path, err)
			}
			childIndex, exists := known[path]
			if !exists {
				entry := describe(path, info)
				describeData(relative, &entry)
				childIndex = len(entries)
				entries = append(entries, entry)
			}
			if info.IsDir() {
				if err := walk(relative, childIndex); err != nil {
					return err
				}
			}
		}
		return nil
	}
	err := walk(".", known[root.Name()])
	return entries, err
}

// SumDirectories counts only listed files, never directory metadata, link
// targets or directory subtotals. Settings can precede their parent in the report.
func SumDirectories(entries []Entry) {
	dirs := make(map[string]*Entry)
	for i := range entries {
		if entries[i].State == "directory" {
			entries[i].Bytes = 0
			dirs[entries[i].Path] = &entries[i]
		}
	}
	for _, entry := range entries {
		if entry.State != "file" {
			continue
		}
		for path := entry.Path; ; {
			parent := filepath.Dir(path)
			if parent == path {
				break
			}
			if dir := dirs[parent]; dir != nil {
				dir.Bytes += entry.Bytes
			}
			path = parent
		}
	}
}

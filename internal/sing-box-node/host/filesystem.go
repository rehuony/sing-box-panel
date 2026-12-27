// SPDX-License-Identifier: GPL-3.0-or-later

// Filesystem selection is read-only and rooted in the core's resource directory.

package host

import (
	"context"
	"errors"
	"io"
	"io/fs"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"syscall"
	"unicode/utf8"
)

var (
	ErrInvalidPath       = errors.New("invalid filesystem selection")
	ErrPathType          = errors.New("filesystem target has the wrong type")
	ErrBrokenLink        = errors.New("filesystem target is a broken symbolic link")
	ErrDirectoryTooLarge = errors.New("directory contains too many entries")
)

type PathMode string

const (
	PathFile                PathMode = "file"
	PathDirectory           PathMode = "directory"
	PathOutputFile          PathMode = "output-file"
	PathSocket              PathMode = "socket"
	maximumDirectoryEntries          = 20000
)

func (mode PathMode) Valid() bool {
	return mode == PathFile || mode == PathDirectory || mode == PathOutputFile || mode == PathSocket
}

type PathEntry struct {
	Name      string `json:"name"`
	Path      string `json:"path"`
	Kind      string `json:"kind"`
	Symlink   bool   `json:"symlink"`
	Available bool   `json:"available"`
}

type PathQuery struct {
	Path       string
	Search     string
	ShowHidden bool
	Offset     int
	Limit      int
}

type PathPage struct {
	Root          string      `json:"root,omitempty"`
	Path          string      `json:"path"`
	Parent        string      `json:"parent"`
	RequestedPath string      `json:"requested_path"`
	Fallback      bool        `json:"fallback"`
	Items         []PathEntry `json:"items"`
	Total         int         `json:"total"`
	Offset        int         `json:"offset"`
	Limit         int         `json:"limit"`
}

type PathSelection struct {
	Path    string `json:"path"`
	Parent  string `json:"parent"`
	Kind    string `json:"kind"`
	Exists  bool   `json:"exists"`
	Symlink bool   `json:"symlink"`
}

// Resource paths use the core working directory. Never clean ".." across
// links, ascend above the root on a missing path, or follow an alias.
func relative(base, path string) (string, error) {
	if !filepath.IsAbs(base) || len(path) > 4096 || !utf8.ValidString(path) || strings.ContainsRune(path, 0) {
		return "", ErrInvalidPath
	}
	for _, part := range strings.Split(path, string(filepath.Separator)) {
		if part == ".." {
			return "", ErrInvalidPath
		}
	}
	if filepath.IsAbs(path) {
		var err error
		path, err = filepath.Rel(base, path)
		if err != nil || !filepath.IsLocal(path) {
			return "", ErrInvalidPath
		}
	}
	return filepath.Clean(path), nil
}

func openResources(base string) (*os.Root, error) {
	info, err := os.Lstat(base)
	if err != nil {
		return nil, err
	}
	if !info.IsDir() {
		return nil, ErrInvalidPath
	}
	return os.OpenRoot(base)
}

func kind(info fs.FileInfo) string {
	switch {
	case info.IsDir():
		return "directory"
	case info.Mode().IsRegular():
		return "file"
	case info.Mode()&fs.ModeSocket != 0:
		return "socket"
	default:
		return "other"
	}
}

// inspect rejects aliases for both reads and writes. os.Root also fences
// every lookup and directory open if a name changes during a request.
func inspect(root *os.Root, name string) (fs.FileInfo, bool, error) {
	var info fs.FileInfo
	path := "."
	for _, part := range strings.Split(name, string(filepath.Separator)) {
		path = filepath.Join(path, part)
		var err error
		info, err = root.Lstat(path)
		if err != nil {
			return nil, false, err
		}
		if info.Mode()&fs.ModeSymlink != 0 {
			return nil, true, ErrInvalidPath
		}
		if info.Mode().IsRegular() && info.Sys().(*syscall.Stat_t).Nlink != 1 {
			return nil, false, ErrInvalidPath
		}
	}
	return info, false, nil
}

// ListPaths locates an existing directory from a current field value. Missing paths
// ascend to their nearest existing ancestor; permission failures never do.
func ListPaths(ctx context.Context, base string, query PathQuery) (PathPage, error) {
	if query.Offset < 0 || query.Limit < 0 || query.Limit > 200 || len(query.Search) > 256 {
		return PathPage{}, ErrInvalidPath
	}
	if query.Limit == 0 {
		query.Limit = 50
	}
	requested, err := relative(base, query.Path)
	if err != nil {
		return PathPage{}, err
	}
	root, err := openResources(base)
	if err != nil {
		return PathPage{}, err
	}
	defer root.Close()
	directory := requested
	fallback := false
	for {
		if err := ctx.Err(); err != nil {
			return PathPage{}, err
		}
		info, _, err := inspect(root, directory)
		if err == nil && info.IsDir() {
			break
		}
		if err != nil && !errors.Is(err, fs.ErrNotExist) && !errors.Is(err, ErrBrokenLink) {
			return PathPage{}, err
		}
		fallback = fallback || err != nil
		parent := filepath.Dir(directory)
		if parent == directory {
			return PathPage{}, err
		}
		directory = parent
	}
	handle, err := root.Open(directory)
	if err != nil {
		return PathPage{}, err
	}
	defer handle.Close()
	items := make([]PathEntry, 0)
	search := strings.ToLower(query.Search)
	count := 0
	for {
		if err := ctx.Err(); err != nil {
			return PathPage{}, err
		}
		entries, err := handle.ReadDir(256)
		if err != nil && !errors.Is(err, io.EOF) {
			return PathPage{}, err
		}
		count += len(entries)
		if count > maximumDirectoryEntries {
			return PathPage{}, ErrDirectoryTooLarge
		}
		for _, entry := range entries {
			if err := ctx.Err(); err != nil {
				return PathPage{}, err
			}
			name := entry.Name()
			// JSON cannot round-trip Unix filenames containing invalid UTF-8.
			if !utf8.ValidString(name) || (!query.ShowHidden && strings.HasPrefix(name, ".")) || !strings.Contains(strings.ToLower(name), search) {
				continue
			}
			path := filepath.Join(directory, name)
			info, link, inspectErr := inspect(root, path)
			item := PathEntry{Name: name, Path: filepath.Join(base, path), Kind: "other", Symlink: link, Available: inspectErr == nil}
			if inspectErr == nil {
				item.Kind = kind(info)
			}
			items = append(items, item)
		}
		if errors.Is(err, io.EOF) {
			break
		}
	}
	slices.SortFunc(items, func(a, b PathEntry) int {
		if (a.Kind == "directory") != (b.Kind == "directory") {
			if a.Kind == "directory" {
				return -1
			}
			return 1
		}
		return strings.Compare(a.Name, b.Name)
	})
	total := len(items)
	if query.Offset >= total {
		query.Offset = max(0, (total-1)/query.Limit*query.Limit)
	}
	return PathPage{Root: base, Path: filepath.Join(base, directory), Parent: filepath.Join(base, filepath.Dir(directory)), RequestedPath: filepath.Join(base, requested), Fallback: fallback,
		Items: items[query.Offset:min(total, query.Offset+query.Limit)], Total: total, Offset: query.Offset, Limit: query.Limit}, nil
}

// ResolvePath checks only existence and target type. It does not read contents,
// create output files, or promise the path will still be valid at core startup.
func ResolvePath(ctx context.Context, base, path string, mode PathMode) (PathSelection, error) {
	if err := ctx.Err(); err != nil {
		return PathSelection{}, err
	}
	if !mode.Valid() || path == "" {
		return PathSelection{}, ErrInvalidPath
	}
	if mode == PathOutputFile && (strings.HasSuffix(path, string(filepath.Separator)) || filepath.Base(path) == "." || filepath.Base(path) == "..") {
		return PathSelection{}, ErrInvalidPath
	}
	name, err := relative(base, path)
	if err != nil {
		return PathSelection{}, err
	}
	root, err := openResources(base)
	if err != nil {
		return PathSelection{}, err
	}
	defer root.Close()
	info, link, err := inspect(root, name)
	result := PathSelection{Path: filepath.Join(base, name), Parent: filepath.Join(base, filepath.Dir(name)), Symlink: link, Exists: err == nil, Kind: "file"}
	if mode == PathOutputFile && errors.Is(err, fs.ErrNotExist) {
		parent, _, parentErr := inspect(root, filepath.Dir(name))
		if parentErr != nil {
			return PathSelection{}, parentErr
		}
		if !parent.IsDir() {
			return PathSelection{}, ErrPathType
		}
		return result, ctx.Err()
	}
	if err != nil {
		return PathSelection{}, err
	}
	result.Kind = kind(info)
	expected := string(mode)
	if mode == PathOutputFile {
		expected = "file"
	}
	if result.Kind != expected {
		return PathSelection{}, ErrPathType
	}
	return result, ctx.Err()
}

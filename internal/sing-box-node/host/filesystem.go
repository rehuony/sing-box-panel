// SPDX-License-Identifier: GPL-3.0-or-later

// The picker reports metadata only. Output paths stay in the core resource directory.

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
	PathOutputDirectory     PathMode = "output-directory"
	PathSocket              PathMode = "socket"
	maximumDirectoryEntries          = 20000
)

func (mode PathMode) Valid() bool {
	return mode == PathFile || mode == PathDirectory || mode == PathOutputFile || mode == PathOutputDirectory || mode == PathSocket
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

// Resolve relative inputs against the core's working directory. Do not
// clean a symlink or a following ".." out of the path the core will use.
func absolute(base, path string) (string, error) {
	if !filepath.IsAbs(base) || len(path) > 4096 || !utf8.ValidString(path) || strings.ContainsRune(path, 0) {
		return "", ErrInvalidPath
	}
	if path == "" {
		return base, nil
	}
	if filepath.IsAbs(path) {
		return path, nil
	}
	return appendPath(base, path), nil
}

func appendPath(directory, name string) string {
	return strings.TrimRight(directory, "/") + "/" + name
}

func parentPath(path string) string {
	directory, _ := filepath.Split(strings.TrimRight(path, "/"))
	if parent := strings.TrimRight(directory, "/"); parent != "" {
		return parent
	}
	return "/"
}

// Follow input links only to check the type. Keep the selected name so a
// certificate renewed by replacing a symlink stays current.
func inspectInput(path string) (fs.FileInfo, bool, error) {
	info, err := os.Lstat(path)
	if err != nil || info.Mode()&fs.ModeSymlink == 0 {
		return info, false, err
	}
	info, err = os.Stat(path)
	if errors.Is(err, fs.ErrNotExist) {
		err = ErrBrokenLink
	}
	return info, true, err
}

func resourceName(base, path string) (string, error) {
	full, err := absolute(base, path)
	if err != nil || slices.Contains(strings.Split(path, "/"), "..") {
		return "", ErrInvalidPath
	}
	name, err := filepath.Rel(base, full)
	if err != nil || !filepath.IsLocal(name) {
		return "", ErrInvalidPath
	}
	return name, nil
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

// Reject aliases in every component of an output path, including a link
// to a missing file. os.Root confines the lookup even during a rename.
func inspectResource(root *os.Root, name string) (fs.FileInfo, error) {
	var info fs.FileInfo
	path := "."
	for _, part := range strings.Split(name, "/") {
		path = filepath.Join(path, part)
		var err error
		info, err = root.Lstat(path)
		if err != nil {
			return nil, err
		}
		if info.Mode()&fs.ModeSymlink != 0 || info.Mode().IsRegular() && info.Sys().(*syscall.Stat_t).Nlink != 1 {
			return nil, ErrInvalidPath
		}
	}
	return info, nil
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
	requested, err := absolute(base, query.Path)
	if err != nil {
		return PathPage{}, err
	}
	directory := requested
	fallback := false
	for {
		if err := ctx.Err(); err != nil {
			return PathPage{}, err
		}
		info, _, err := inspectInput(directory)
		if err == nil && info.IsDir() {
			break
		}
		if err != nil && !errors.Is(err, fs.ErrNotExist) && !errors.Is(err, ErrBrokenLink) {
			return PathPage{}, err
		}
		fallback = fallback || err != nil
		parent := parentPath(directory)
		if parent == directory {
			return PathPage{}, err
		}
		directory = parent
	}
	handle, err := os.OpenFile(directory, os.O_RDONLY|syscall.O_DIRECTORY, 0)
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
			path := appendPath(directory, name)
			info, link, inspectErr := inspectInput(path)
			item := PathEntry{Name: name, Path: path, Kind: "other", Symlink: link, Available: inspectErr == nil}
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
	return PathPage{Root: "/", Path: directory, Parent: parentPath(directory), RequestedPath: requested, Fallback: fallback,
		Items: items[query.Offset:min(total, query.Offset+query.Limit)], Total: total, Offset: query.Offset, Limit: query.Limit}, nil
}

func resolveInput(base, path string, mode PathMode) (PathSelection, error) {
	full, err := absolute(base, path)
	if err != nil {
		return PathSelection{}, err
	}
	info, link, err := inspectInput(full)
	if err != nil {
		return PathSelection{}, err
	}
	if kind(info) != string(mode) {
		return PathSelection{}, ErrPathType
	}
	return PathSelection{Path: full, Parent: parentPath(full), Symlink: link, Exists: true, Kind: string(mode)}, nil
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
	if mode == PathFile || mode == PathDirectory {
		return resolveInput(base, path, mode)
	}
	if mode == PathOutputFile && (strings.HasSuffix(path, string(filepath.Separator)) || filepath.Base(path) == "." || filepath.Base(path) == "..") {
		return PathSelection{}, ErrInvalidPath
	}
	name, err := resourceName(base, path)
	if err != nil {
		return PathSelection{}, err
	}
	root, err := openResources(base)
	if err != nil {
		return PathSelection{}, err
	}
	defer root.Close()
	info, err := inspectResource(root, name)
	result := PathSelection{Path: filepath.Join(base, name), Parent: filepath.Join(base, filepath.Dir(name)), Exists: err == nil, Kind: "file"}
	if mode == PathOutputFile && errors.Is(err, fs.ErrNotExist) {
		parent, parentErr := inspectResource(root, filepath.Dir(name))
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
	} else if mode == PathOutputDirectory {
		expected = "directory"
	}
	if result.Kind != expected {
		return PathSelection{}, ErrPathType
	}
	return result, ctx.Err()
}

// SPDX-License-Identifier: GPL-3.0-or-later

//go:build linux || darwin

package systemd

import (
	"errors"
	"fmt"
	"io/fs"
	"os"
	"os/user"
	"path/filepath"
	"strconv"
	"syscall"
)

// CheckRootStart prevents root from trusting a writable installation
// controlled by another user. Migrate old service files only via install.
func CheckRootStart(name string, paths ...string) error {
	if os.Geteuid() != 0 {
		return nil
	}
	for _, path := range paths {
		absolute, err := filepath.Abs(path)
		if err != nil {
			return err
		}
		for parent := filepath.Dir(absolute); ; parent = filepath.Dir(parent) {
			info, err := os.Lstat(parent)
			if err != nil && !errors.Is(err, os.ErrNotExist) {
				return err
			}
			if err == nil && (!info.IsDir() || info.Sys().(*syscall.Stat_t).Uid != 0 || info.Mode().Perm()&0022 != 0 && info.Mode()&os.ModeSticky == 0) {
				return fmt.Errorf("unsafe parent for %s: %s", name, parent)
			}
			if parent == filepath.Dir(parent) {
				break
			}
		}
		info, err := os.Lstat(absolute)
		if errors.Is(err, os.ErrNotExist) {
			continue
		}
		if err != nil {
			return err
		}
		stat := info.Sys().(*syscall.Stat_t)
		if info.Mode()&os.ModeSymlink != 0 || info.Mode().Perm()&0o022 != 0 || (!info.IsDir() && (!info.Mode().IsRegular() || stat.Nlink != 1)) {
			return fmt.Errorf("unsafe path for %s: %s", name, path)
		}
		if stat.Uid == 0 {
			continue
		}
		account := "uid " + strconv.FormatUint(uint64(stat.Uid), 10)
		if found, err := user.LookupId(strconv.FormatUint(uint64(stat.Uid), 10)); err == nil {
			account = found.Username
		}
		return fmt.Errorf("%s belongs to %s. Run sudo %s service install --scope=system to migrate a previous installation", path, account, name)
	}
	return nil
}

// takeOwnership walks only the directory named by the verified, stopped
// system unit. Do not follow links or change ownership across filesystems.
func takeOwnership(path string, uid int, recursive, apply bool) error {
	head, err := os.Lstat(path)
	if errors.Is(err, os.ErrNotExist) {
		return nil
	}
	if err != nil {
		return err
	}
	if recursive && !head.IsDir() || head.Mode()&os.ModeSymlink != 0 {
		return accountConflict("invalid migration path " + path)
	}
	device := head.Sys().(*syscall.Stat_t).Dev
	parent, leaf := filepath.Dir(path), filepath.Base(path)
	if recursive {
		parent, leaf = path, "."
	}
	root, err := os.OpenRoot(parent)
	if err != nil {
		return err
	}
	defer root.Close()
	visit := func(name string, info fs.FileInfo) error {
		stat := info.Sys().(*syscall.Stat_t)
		if stat.Dev != device || (stat.Uid != 0 && int(stat.Uid) != uid) || (info.Mode().IsRegular() && stat.Nlink != 1) {
			return accountConflict("unrecognized file ownership or link at " + filepath.Join(parent, name))
		}
		if info.Mode()&os.ModeSymlink != 0 {
			if _, err := root.Stat(name); err != nil {
				return fmt.Errorf("unsafe link %q: %w", name, err)
			}
		} else if !info.IsDir() && !info.Mode().IsRegular() || info.Mode().Perm()&0o022 != 0 {
			return accountConflict("unsafe file during migration: " + filepath.Join(parent, name))
		}
		if apply && stat.Uid != 0 {
			return root.Lchown(name, 0, 0)
		}
		return nil
	}
	if !recursive {
		return visit(leaf, head)
	}
	return fs.WalkDir(root.FS(), ".", func(name string, entry fs.DirEntry, err error) error {
		if err != nil {
			return err
		}
		info, err := entry.Info()
		if err != nil {
			return err
		}
		return visit(name, info)
	})
}

// SPDX-License-Identifier: GPL-3.0-or-later

package systemd

import (
	"bytes"
	"context"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"strconv"
)

// migrateSystemState runs only during a local system installation. A settings
// file alone must never be able to request a recursive ownership change.
func (manager *Manager[T]) migrateSystemState(ctx context.Context, request InstallRequest) error {
	path := manager.layout.SystemUnitPath
	name := manager.definition.Name
	unit, err := os.ReadFile(path)
	if err != nil && !errors.Is(err, os.ErrNotExist) {
		return err
	}
	user, _ := effectiveDirective(string(unit), "User")
	if user != name {
		return CheckRootStart(name, filepath.Dir(request.StatePath), request.StatePath, request.DataDir)
	}
	group, _ := effectiveDirective(string(unit), "Group")
	dir, _ := effectiveDirective(string(unit), "WorkingDirectory")
	expected, err := workingDirectoryValue(request.DataDir)
	if err != nil {
		return err
	}
	if group != name || dir != expected || !bytes.Contains(unit, []byte(manager.managedMark())) {
		return accountConflict("the previous unit does not own the configured paths")
	}
	status, err := manager.queryStatus(ctx, ScopeSystem)
	if err != nil {
		return err
	}
	if status.UnitPath != path || status.UnitFileStatePath != request.StatePath || status.NeedDaemonReload {
		return accountConflict("cannot verify the previous system unit")
	}
	// These declarations can recreate the old account or revert permissions
	// on reboot. Retire only declarations marked by this installation.
	var declarations []string
	for _, file := range []string{manager.layout.SystemSysusersPath, manager.layout.SystemTmpfilesPath} {
		info, err := os.Lstat(file)
		if errors.Is(err, os.ErrNotExist) {
			continue
		}
		if err != nil {
			return err
		}
		if !info.Mode().IsRegular() {
			return accountConflict("unexpected system declaration at " + file)
		}
		content, err := os.ReadFile(file)
		if err != nil {
			return err
		}
		if !bytes.Contains(content, []byte(manager.managedMark())) {
			return accountConflict("unmanaged system declaration at " + file)
		}
		declarations = append(declarations, file)
	}
	if err := CheckRootStart(name, filepath.Dir(filepath.Dir(request.StatePath)), filepath.Dir(request.DataDir)); err != nil {
		return err
	}
	account, err := manager.inspectSystemAccount(ctx)
	if err != nil {
		return err
	}
	if account.uid == "" || account.gid == "" {
		return accountConflict("previous service identity is missing")
	}
	uid, err := strconv.Atoi(account.uid)
	if err != nil {
		return err
	}
	if !unitStopped(status) {
		if err := manager.runSystemctl(ctx, ScopeSystem, "stop", manager.unitName); err != nil {
			return err
		}
		status, err = manager.queryStatus(ctx, ScopeSystem)
		if err != nil {
			return err
		}
		if !unitStopped(status) || status.UnitPath != path || status.UnitFileStatePath != request.StatePath || status.NeedDaemonReload {
			return accountConflict("failed to stop the previous service safely")
		}
	}
	if err := manager.requireAccountIdle(ctx, account); err != nil {
		return err
	}
	lock, err := manager.definition.State.Lock(ctx, request.StatePath)
	if err != nil {
		return err
	}
	if lock != nil {
		defer lock.Close()
	}
	if err := manager.definition.State.Validate(manager.layout.SystemExecutablePath, request.StatePath, request.DataDir); err != nil {
		return err
	}
	confirmed, err := manager.resolveInstall(ScopeSystem, request)
	if err != nil {
		return err
	}
	if confirmed.DataDir != request.DataDir {
		return accountConflict("data directory changed during the transition")
	}
	for _, apply := range []bool{false, true} {
		for _, owned := range manager.definition.State.Owned(request.StatePath) {
			if err := takeOwnership(owned.Path, uid, false, apply); err != nil {
				return err
			}
		}
		if err := takeOwnership(request.DataDir, uid, true, apply); err != nil {
			return err
		}
	}
	for _, file := range declarations {
		if err := os.Remove(file); err != nil {
			return fmt.Errorf("remove retired declaration: %w", err)
		}
	}
	return nil
}

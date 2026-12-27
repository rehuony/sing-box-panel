// SPDX-License-Identifier: GPL-3.0-or-later

package hostnetwork

import (
	"context"
	"errors"
	"fmt"
	"os"
	"path/filepath"

	"github.com/rehuony/sing-box-panel/internal/atomicfile"
	"github.com/rehuony/sing-box-panel/internal/procctl"
	"github.com/rehuony/sing-box-panel/internal/systemd"
)

// Reset is local-only. In particular, never reapply a policy from a
// previous boot as a side effect of uninstalling or disabling it.
func Reset(ctx context.Context, dataDir string) (result error) {
	path := filepath.Join(dataDir, stateFile)
	if _, err := os.Lstat(path); errors.Is(err, os.ErrNotExist) {
		return nil
	} else if err != nil {
		return err
	}
	if err := systemd.CheckRootStart("sing-box-node", dataDir, path); err != nil {
		return err
	}
	lease, err := procctl.AcquireLease(dataDir)
	if err != nil {
		return fmt.Errorf("stop sing-box-node before restoring host networking: %w", err)
	}
	defer func() { result = errors.Join(result, lease.Close()) }()
	m, boot := platform(true)
	defer func() { result = errors.Join(result, m.Close()) }()
	if m.unavailable != "" {
		return fmt.Errorf("cannot restore host network: %s", m.unavailable)
	}
	m.path = path
	if err := m.readState(boot); err != nil {
		return err
	}
	if m.state.Boot == boot {
		if err := m.Cleanup(ctx); err != nil {
			return err
		}
		if err := m.restoreKernel(); err != nil {
			return err
		}
	}
	if err := os.Remove(path); err != nil {
		return err
	}
	return atomicfile.SyncDir(dataDir)
}

func (m *Manager) restoreKernel() error {
	// Complete the rollback of an interrupted write before releasing the
	// previous confirmed policy. Never roll over a different current value.
	var failures error
	for i := len(m.state.Journal) - 1; i >= 0; i-- {
		c := m.state.Journal[i]
		failures = errors.Join(failures, m.releaseSetting(c.Key, c.After, c.Before))
	}
	for _, key := range keys {
		if setting := m.state.Managed[key]; setting.Baseline != "" {
			failures = errors.Join(failures, m.releaseSetting(key, setting.Value, setting.Baseline))
		}
	}
	return failures
}

func (m *Manager) releaseSetting(key, owned, previous string) error {
	current, err := m.sys.read(key)
	if err != nil {
		return err
	}
	if current != owned {
		return nil
	}
	return m.replace(change{Key: key, Before: owned, After: previous})
}

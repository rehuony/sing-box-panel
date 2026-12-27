// SPDX-License-Identifier: GPL-3.0-or-later

package systemd

import (
	"os"
	"path/filepath"
	"slices"
	"strings"
	"syscall"
	"testing"

	"github.com/rehuony/sing-box-panel/internal/systemd"
)

// Exercise real ownership changes only on disposable fixture paths. Stub
// systemctl and NSS so that no account or host unit can be modified.
func TestMigrateDedicatedInstallation(t *testing.T) {
	if os.Geteuid() != 0 {
		t.Skip("requires ownership changes inside a disposable Linux container")
	}
	if _, err := os.Stat("/.dockerenv"); err != nil {
		t.Skip("requires Docker")
	}
	f := newManagerFixture(t, 0)
	unit, err := f.manager.Render(systemd.ScopeSystem, f.executable, f.settings, f.data)
	if err != nil {
		t.Fatal(err)
	}
	previous := strings.NewReplacer("User=root", "User="+Name, "Group=root", "Group="+Name).Replace(string(unit))
	for _, path := range []string{f.layout.SystemUnitPath, f.layout.SystemTmpfilesPath, f.layout.SystemSysusersPath} {
		if err := os.MkdirAll(filepath.Dir(path), 0755); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(path, []byte(previous), 0644); err != nil {
			t.Fatal(err)
		}
	}
	payload := filepath.Join(f.data, "example")
	if err := os.WriteFile(payload, []byte("unchanged"), 0600); err != nil {
		t.Fatal(err)
	}
	owned := []string{filepath.Dir(f.settings), f.settings, f.data, payload}
	for _, path := range owned {
		if err := os.Chown(path, 991, 992); err != nil {
			t.Fatal(err)
		}
	}
	f.runner.run = func(name string, args []string) (systemd.CommandResult, error) {
		var output string
		switch name {
		case "getent":
			output = "sing-box-panel:x:991:992:Sing-Box Panel service account:/var/lib/sing-box-panel:/usr/sbin/nologin\n"
			if args[0] == "group" {
				output = "sing-box-panel:x:992:\n"
			}
		case "systemctl":
			if slices.Contains(args, "--property=LoadState") {
				output = "LoadState=loaded\nActiveState=inactive\nSubState=dead\nUnitFileState=enabled\nMainPID=0\nFragmentPath=" + f.layout.SystemUnitPath + "\nDropInPaths=\nNeedDaemonReload=no\n"
			}
		default:
			t.Fatalf("unexpected host command %s", name)
		}
		return systemd.CommandResult{Stdout: []byte(output)}, nil
	}
	req := systemd.InstallRequest{Scope: systemd.ScopeSystem, StatePath: f.settings}
	outside := filepath.Join(t.TempDir(), "external")
	if err := os.Link(payload, outside); err != nil {
		t.Fatal(err)
	}
	if _, err := f.manager.Install(t.Context(), req); err == nil {
		t.Fatal("adopted an externally linked file")
	}
	if err := os.Remove(outside); err != nil {
		t.Fatal(err)
	}
	if _, err := f.manager.Install(t.Context(), req); err != nil {
		t.Fatal(err)
	}
	for _, path := range owned {
		info, err := os.Stat(path)
		if err != nil || info.Sys().(*syscall.Stat_t).Uid != 0 {
			t.Fatalf("ownership of %s: %v, %v", path, info, err)
		}
	}
	if mustRead(t, payload) != "unchanged" || mustRead(t, f.layout.SystemUnitPath) != string(unit) ||
		fileExists(f.layout.SystemTmpfilesPath) || fileExists(f.layout.SystemSysusersPath) {
		t.Fatal("incomplete account migration")
	}
}

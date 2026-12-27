// SPDX-License-Identifier: GPL-3.0-or-later

package systemd

import (
	"strings"
	"testing"

	"github.com/rehuony/sing-box-panel/internal/systemd"
)

// The panel runs no sing-box, so its units keep no capability.
func TestUnitsGrantNoCapabilities(t *testing.T) {
	for _, scope := range []systemd.Scope{systemd.ScopeSystem, systemd.ScopeUser} {
		unit, err := renderUnit(scope, "/usr/local/bin/sing-box-panel", "/etc/sing-box-panel/setting.json", "/var/lib/sing-box-panel")
		if err != nil {
			t.Fatal(err)
		}
		for _, directive := range []string{"CapabilityBoundingSet=", "AmbientCapabilities="} {
			if !strings.Contains(string(unit), "\n"+directive+"\n") {
				t.Fatalf("%s: unexpected %s", scope, directive)
			}
		}
		for _, protection := range []string{"NoNewPrivileges=true", "ProtectSystem=strict", "ProtectHome=true", "User=root", "Group=root"} {
			if scope == systemd.ScopeSystem && !strings.Contains(string(unit), protection+"\n") {
				t.Fatalf("lost protection: %s", protection)
			}
		}
	}
}

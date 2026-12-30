// SPDX-License-Identifier: GPL-3.0-or-later

package cli

import (
	"bytes"
	"encoding/json"
	"maps"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/rehuony/sing-box-panel/internal/cliui"
)

func TestSystemDFAndPrunePreviewExpandNodeData(t *testing.T) {
	root := filepath.Join(t.TempDir(), "sing-box-node")
	data := filepath.Join(root, "data")
	if err := os.MkdirAll(filepath.Join(data, "artifacts/v1/empty"), 0o700); err != nil {
		t.Fatal(err)
	}
	for name, content := range map[string]string{
		"setting.json": `{"data_dir":"data"}`, "data/node.db": "db",
		"data/artifacts/v1/core": "binary", "data/artifacts/index": "idx",
	} {
		if err := os.WriteFile(filepath.Join(root, name), []byte(content), 0o600); err != nil {
			t.Fatal(err)
		}
	}
	outside := t.TempDir()
	if err := os.WriteFile(filepath.Join(outside, "external.bin"), []byte("external"), 0o600); err != nil {
		t.Fatal(err)
	}
	if err := os.Symlink(outside, filepath.Join(data, "artifacts/v1/linked")); err != nil {
		t.Fatal(err)
	}
	run := func(verb string, format cliui.Format) string {
		t.Helper()
		cmd := newSystemCommand(&options{settingsPath: filepath.Join(root, "setting.json"), format: format}, nil)
		var out bytes.Buffer
		cmd.SetOut(&out)
		cmd.SetArgs([]string{verb})
		if err := cmd.ExecuteContext(t.Context()); err != nil {
			t.Fatal(err)
		}
		return out.String()
	}
	for _, verb := range []string{"df", "prune"} {
		text := run(verb, cliui.Text)
		for _, want := range []string{"artifacts/", "v1/", "core", "empty/ [empty]", "linked [link]"} {
			if !strings.Contains(text, want) {
				t.Fatalf("%s missing %q:\n%s", verb, want, text)
			}
		}
	}
	var report instanceReport
	if err := json.Unmarshal([]byte(run("df", cliui.JSON)), &report); err != nil {
		t.Fatal(err)
	}
	got := map[string]int64{}
	for _, entry := range report.Entries {
		if entry.Path == root || entry.Path == data || strings.HasPrefix(entry.Path, data+"/") {
			got[entry.Path] = entry.Bytes
		}
	}
	want := map[string]int64{
		root: int64(len(`{"data_dir":"data"}`)) + 11,
		data: 11, data + "/node.db": 2, data + "/artifacts": 9, data + "/artifacts/index": 3,
		data + "/artifacts/v1": 6, data + "/artifacts/v1/core": 6,
		data + "/artifacts/v1/empty": 0, data + "/artifacts/v1/linked": 0,
	}
	if !maps.Equal(got, want) {
		t.Fatalf("data sizes = %v, want %v", got, want)
	}
}

func TestInspectNodeRejectsLinkedDataRoot(t *testing.T) {
	root := t.TempDir()
	path := filepath.Join(root, "setting.json")
	if err := os.WriteFile(path, []byte(`{"data_dir":"data"}`), 0o600); err != nil {
		t.Fatal(err)
	}
	if err := os.Symlink(root, filepath.Join(root, "data")); err != nil {
		t.Fatal(err)
	}
	report, err := inspectInstance(t.Context(), path, nil)
	if err == nil || !strings.Contains(err.Error(), "physical directory") {
		t.Fatalf("linked data directory: %v", err)
	}
	for _, entry := range report.Entries {
		if entry.Role == "data" {
			t.Fatalf("followed a linked root to %s", entry.Path)
		}
	}
}

func TestPruneRefusesDataDirectoryContainingRetainedExecutable(t *testing.T) {
	dir := t.TempDir()
	executable := filepath.Join(dir, "sing-box-node")
	if err := os.WriteFile(executable, []byte("fixture"), 0o700); err != nil {
		t.Fatal(err)
	}
	report := instanceReport{DataDir: dir, Executable: executable, SettingsPath: filepath.Join(dir, "setting.json")}
	removed, err := pruneInstance(t.Context(), report, nil)
	if err == nil || !strings.Contains(err.Error(), "holds the running executable") || len(removed) != 0 {
		t.Fatalf("prune removed=%v err=%v", removed, err)
	}
	if _, err := os.Stat(executable); err != nil {
		t.Fatal(err)
	}
}

// SPDX-License-Identifier: GPL-3.0-or-later

package host

import (
	"context"
	"errors"
	"fmt"
	"io/fs"
	"net"
	"os"
	"path/filepath"
	"reflect"
	"testing"
)

func fixtureFile(t *testing.T, path string) {
	t.Helper()
	if err := os.WriteFile(path, []byte("never returned by the browser"), 0600); err != nil {
		t.Fatal(err)
	}
}

func TestListAndResolvePaths(t *testing.T) {
	ctx := t.Context()
	base := t.TempDir()
	if err := os.Mkdir(filepath.Join(base, "z-dir"), 0700); err != nil {
		t.Fatal(err)
	}
	for _, name := range []string{".hidden", "a #证书.pem", "b.key", "A.pem"} {
		fixtureFile(t, filepath.Join(base, name))
	}
	if err := os.Symlink("a #证书.pem", filepath.Join(base, "link.pem")); err != nil {
		t.Fatal(err)
	}
	if err := os.Symlink("missing", filepath.Join(base, "broken")); err != nil {
		t.Fatal(err)
	}
	if err := os.Symlink("z-dir", filepath.Join(base, "dir-link")); err != nil {
		t.Fatal(err)
	}
	page, err := ListPaths(ctx, base, PathQuery{Limit: 2})
	if err != nil {
		t.Fatal(err)
	}
	if page.Root != "/" || page.Path != base || page.Parent != filepath.Dir(base) || page.Fallback {
		t.Fatalf("default directory: %+v", page)
	}
	if page.Total != 7 || len(page.Items) != 2 || page.Items[0].Name != "dir-link" || page.Items[1].Name != "z-dir" {
		t.Fatalf("directory-first listing: %+v", page)
	}
	root, err := ListPaths(ctx, base, PathQuery{Path: "/"})
	if err != nil || root.Path != "/" || root.Parent != "/" {
		t.Fatalf("filesystem root: %q, parent %q: %v", root.Path, root.Parent, err)
	}
	filtered, err := ListPaths(ctx, base, PathQuery{Search: ".PEM", Limit: 1, Offset: 99})
	if err != nil || filtered.Total != 3 || filtered.Offset != 2 || len(filtered.Items) != 1 {
		t.Fatalf("filtered/clamped page: %+v %v", filtered, err)
	}
	hidden, err := ListPaths(ctx, base, PathQuery{ShowHidden: true})
	if err != nil || hidden.Total != 8 {
		t.Fatalf("hidden: %+v %v", hidden, err)
	}
	for _, item := range hidden.Items {
		if item.Name == "broken" && (item.Available || !item.Symlink) {
			t.Fatalf("broken link selectable: %+v", item)
		}
	}
	for _, path := range []string{"a #证书.pem", "A.pem"} {
		selected, err := ResolvePath(ctx, base, path, PathFile)
		if err != nil || !selected.Exists || selected.Path != filepath.Join(base, path) {
			t.Fatalf("resolve %q: %+v %v", path, selected, err)
		}
	}
	for _, path := range []string{"z-dir/new.log", "b.key"} {
		selected, err := ResolvePath(ctx, base, path, PathOutputFile)
		if err != nil || selected.Kind != "file" || selected.Exists != (path == "b.key") {
			t.Fatalf("output %q: %+v %v", path, selected, err)
		}
	}
	if _, err := os.Stat(filepath.Join(base, "z-dir/new.log")); !errors.Is(err, fs.ErrNotExist) {
		t.Fatalf("selection created output: %v", err)
	}
	output, err := ResolvePath(ctx, base, "z-dir", PathOutputDirectory)
	if err != nil || output.Path != filepath.Join(base, "z-dir") || output.Kind != "directory" || !output.Exists {
		t.Fatalf("output directory: %+v %v", output, err)
	}
	if _, err := ResolvePath(ctx, base, "dir-link", PathOutputDirectory); !errors.Is(err, ErrInvalidPath) {
		t.Fatalf("linked output directory: %v", err)
	}
}

func TestSelectionFailuresAndFallback(t *testing.T) {
	base := t.TempDir()
	fixtureFile(t, filepath.Join(base, "file"))
	if err := os.Symlink("absent", filepath.Join(base, "broken")); err != nil {
		t.Fatal(err)
	}
	if err := ValidateResources(base, []byte(`{"certificate":{"certificate_path":"broken"}}`)); !errors.Is(err, ErrBrokenLink) {
		t.Fatalf("broken certificate link: %v", err)
	}
	for _, tc := range []struct {
		path string
		mode PathMode
		want error
	}{
		{"file", PathDirectory, ErrPathType}, {".", PathFile, ErrPathType}, {"missing", PathFile, fs.ErrNotExist},
		{"broken", PathFile, ErrBrokenLink},
		{"file", PathOutputDirectory, ErrPathType}, {"missing", PathOutputDirectory, fs.ErrNotExist},
		{"missing/new", PathOutputFile, fs.ErrNotExist}, {"broken", PathOutputFile, ErrInvalidPath},
		{".", PathOutputFile, ErrInvalidPath}, {"..", PathOutputFile, ErrInvalidPath}, {"file/", PathOutputFile, ErrInvalidPath},
		{"", PathFile, ErrInvalidPath}, {"x\x00y", PathFile, ErrInvalidPath}, {"file", "wrong", ErrInvalidPath},
	} {
		t.Run(tc.path+string(tc.mode), func(t *testing.T) {
			if _, err := ResolvePath(t.Context(), base, tc.path, tc.mode); !errors.Is(err, tc.want) {
				t.Fatalf("got %v, want %v", err, tc.want)
			}
		})
	}
	for _, path := range []string{"missing/nested/file", "broken", "file"} {
		page, err := ListPaths(t.Context(), base, PathQuery{Path: path})
		if err != nil || page.Path != base || page.Fallback != (path != "file") {
			t.Fatalf("fallback %q: %+v %v", path, page, err)
		}
	}
	page, err := ListPaths(t.Context(), filepath.Join(base, "missing/runtime"), PathQuery{})
	if err != nil || page.Path != base || !page.Fallback {
		t.Fatalf("uninitialized runtime: %+v %v", page, err)
	}
	for _, q := range []PathQuery{{Limit: 201}, {Offset: -1}, {Path: "bad\x00path"}} {
		if _, err := ListPaths(t.Context(), base, q); !errors.Is(err, ErrInvalidPath) {
			t.Fatalf("invalid query: %v", err)
		}
	}
	ctx, cancel := context.WithCancel(t.Context())
	cancel()
	if _, err := ListPaths(ctx, base, PathQuery{}); !errors.Is(err, context.Canceled) {
		t.Fatal(err)
	}
	if _, err := ResolvePath(ctx, base, "file", PathFile); !errors.Is(err, context.Canceled) {
		t.Fatal(err)
	}
	empty := t.TempDir()
	page, err = ListPaths(t.Context(), empty, PathQuery{Offset: 100})
	if err != nil || !reflect.DeepEqual(page.Items, []PathEntry{}) || page.Offset != 0 {
		t.Fatalf("empty listing: %+v %v", page, err)
	}
}

func TestPermissionErrorsDoNotAscend(t *testing.T) {
	if os.Geteuid() == 0 {
		t.Skip("root bypasses directory permissions")
	}
	base := t.TempDir()
	denied := filepath.Join(base, "denied")
	if err := os.Mkdir(denied, 0000); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = os.Chmod(denied, 0700) })
	for _, path := range []string{denied, filepath.Join(denied, "file")} {
		if _, err := ListPaths(t.Context(), base, PathQuery{Path: path}); !errors.Is(err, fs.ErrPermission) {
			t.Fatalf("permission error: %v", err)
		}
	}
}

func TestSocketSelection(t *testing.T) {
	// Unix socket paths have a smaller limit than ordinary paths on macOS.
	base, err := os.MkdirTemp("/tmp", "sbp-path-")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = os.RemoveAll(base) })
	listener, err := net.Listen("unix", filepath.Join(base, "socket"))
	if err != nil {
		t.Fatal(err)
	}
	defer listener.Close()
	selected, err := ResolvePath(t.Context(), base, "socket", PathSocket)
	if err != nil || selected.Kind != "socket" {
		t.Fatalf("socket: %+v %v", selected, err)
	}
	if _, err := ResolvePath(t.Context(), base, "socket", PathFile); !errors.Is(err, ErrPathType) {
		t.Fatal(err)
	}
	if err := ValidateResources(base, []byte(`{"certificate":{"certificate_path":"socket"}}`)); err == nil {
		t.Fatal("accepted a socket as a certificate")
	}
}

func TestReadOnlyInputsPreserveCertificateLinks(t *testing.T) {
	base, outside := t.TempDir(), t.TempDir()
	live := filepath.Join(outside, "live")
	if err := os.Mkdir(live, 0700); err != nil {
		t.Fatal(err)
	}
	fixtureFile(t, filepath.Join(outside, "fullchain1.pem"))
	if err := os.Symlink("../fullchain1.pem", filepath.Join(live, "fullchain.pem")); err != nil {
		t.Fatal(err)
	}
	dir := filepath.Join(base, "certs")
	if err := os.Symlink(live, dir); err != nil {
		t.Fatal(err)
	}
	for _, directory := range []string{live, dir} {
		cert := filepath.Join(directory, "fullchain.pem")
		page, err := ListPaths(t.Context(), base, PathQuery{Path: cert})
		if err != nil || page.Path != directory || page.Fallback || len(page.Items) != 1 ||
			page.Items[0] != (PathEntry{Name: "fullchain.pem", Path: cert, Kind: "file", Symlink: true, Available: true}) {
			t.Fatalf("certificate listing: %+v %v", page, err)
		}
		selected, err := ResolvePath(t.Context(), base, directory, PathDirectory)
		if err != nil || selected.Path != directory || selected.Symlink != (directory == dir) {
			t.Fatalf("directory: %+v %v", selected, err)
		}
		selected, err = ResolvePath(t.Context(), base, cert, PathFile)
		if err != nil || !selected.Symlink || selected.Path != cert {
			t.Fatalf("certificate: %+v %v", selected, err)
		}
		config := fmt.Sprintf(`{"inbounds":[{"tls":{"certificate_path":%q,"key_path":%q}}]}`, cert, cert)
		if err := ValidateResources(base, []byte(config)); err != nil {
			t.Fatal(err)
		}
	}
}

func TestResourceRootIsTheLimitForOutputs(t *testing.T) {
	base, outside := t.TempDir(), t.TempDir()
	fixtureFile(t, filepath.Join(outside, "key"))
	if err := os.Symlink(outside, filepath.Join(base, "link")); err != nil {
		t.Fatal(err)
	}
	if err := os.Link(filepath.Join(outside, "key"), filepath.Join(base, "duplicate")); err != nil {
		t.Fatal(err)
	}
	for _, path := range []string{"..", "../key", filepath.Join(outside, "key"), "link", "link/key", "link/../key", "duplicate"} {
		if _, err := ResolvePath(t.Context(), base, path, PathOutputFile); !errors.Is(err, ErrInvalidPath) {
			t.Fatalf("output %q: %v", path, err)
		}
	}
	for _, path := range []string{"..", outside, "link"} {
		if _, err := ResolvePath(t.Context(), base, path, PathOutputDirectory); !errors.Is(err, ErrInvalidPath) {
			t.Fatalf("output directory %q: %v", path, err)
		}
	}
}

func TestNativeConfigAllowsExternalInputs(t *testing.T) {
	base, outside := t.TempDir(), t.TempDir()
	file := filepath.Join(outside, "input")
	fixtureFile(t, file)
	config := fmt.Sprintf(`{
		"certificate":{"certificate_path":[%[1]q,"missing.pem"],"certificate_directory_path":[%[2]q]},
		"dns":{"servers":[{"type":"hosts","path":[%[1]q]}]},
		"route":{"dhcp_lease_files":%[1]q,"rule_set":[{"type":"local","path":%[1]q},{"type":"remote","initial_path":%[1]q}]},
		"outbounds":[
			{"type":"ssh","private_key_path":%[1]q},
			{"type":"http","tls":{"client_certificate_path":%[1]q,"client_key_path":%[1]q,"ech":{"config_path":%[1]q}}}
		],
		"endpoints":[
			{"type":"openvpn","static_key_path":%[1]q,"tls":{"crl_path":%[1]q}},
			{"type":"openconnect","token":{"secret_path":%[1]q},"tls":{"certificate_authority_path":%[1]q,"mca_certificate_path":%[1]q,"mca_key_path":%[1]q}}
		],
		"services":[{"type":"derp","mesh_psk_file":%[1]q}]
	}`, file, outside)
	if err := ValidateResources(base, []byte(config)); err != nil {
		t.Fatal(err)
	}
	if err := ValidateResources(base, []byte(`{"inbounds":[{"tls":{"key_path":"."}}]}`)); err == nil {
		t.Fatal("accepted a directory as a private key")
	}
}

func TestNativeConfigRestrictsWritesAndHostChanges(t *testing.T) {
	base := t.TempDir()
	if err := os.Symlink(t.TempDir(), filepath.Join(base, "link")); err != nil {
		t.Fatal(err)
	}
	for _, config := range []string{
		`{"log":{"output":"../../node.db"}}`,
		`{"experimental":{"cache_file":{"path":"link/subdir/cache.db"}}}`,
		`{"services":[{"type":"api","dashboard":"/outside"}]}`,
		`{"services":[{"type":"api","dashboard":{"path":"../outside"}}]}`,
		`{"experimental":{"clash_api":{"external_ui":"/outside"}}}`,
		`{"services":[{"type":"derp","config_path":"/outside"}]}`,
		`{"services":[{"type":"ccm","credential_path":"/outside"}]}`,
		`{"endpoints":[{"type":"tailscale","state_directory":"/outside"}]}`,
		`{"inbounds":[{"tls":{"acme":{"data_directory":"/outside"}}}]}`,
		`{"inbounds":[{"type":"hysteria2","masquerade":"file:///outside"}]}`,
		`{"inbounds":[{"type":"hysteria2","masquerade":{"type":"file","directory":"/outside"}}]}`,
		`{"future_path":"/outside"}`,
		`{"path":"/outside"}`,
		`{"outbounds":[{"type":"tor","executable_path":"local"}]}`,
		`{"experimental":{"clash_api":{"external_controller":"unix:///run/control.sock"}}}`,
		`{"endpoints":[{"type":"wireguard","system":true}]}`,
		`{"inbounds":[{"type":"mixed","set_system_proxy":true}]}`,
		`{"network_namespaces":[{"type":"unshare","pid_file":"namespace.pid"}]}`,
	} {
		if err := ValidateResources(base, []byte(config)); !errors.Is(err, ErrInvalidPath) {
			t.Fatalf("accepted %s: %v", config, err)
		}
	}
	if err := ValidateResources(base, []byte(`{"log":{"output":"proxy.log"},"inbounds":[{"transport":{"type":"ws","path":"/websocket"}}],"dns":{"servers":[{"type":"https","path":"/dns-query"}]},"route":{"rules":[{"process_path":["/usr/bin/curl"]}]}}`)); err != nil {
		t.Fatal(err)
	}
}

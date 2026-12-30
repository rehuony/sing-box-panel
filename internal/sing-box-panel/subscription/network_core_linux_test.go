// SPDX-License-Identifier: GPL-3.0-or-later

package subscription

import (
	"bytes"
	"crypto/sha256"
	"crypto/tls"
	"encoding/json"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"os/exec"
	"path/filepath"
	"sync/atomic"
	"testing"
	"time"

	"github.com/rehuony/sing-box-panel/internal/coreartifact"
	coreruntime "github.com/rehuony/sing-box-panel/internal/sing-box-node/runtime"
	"github.com/rehuony/sing-box-panel/internal/sing-box-panel/testutil"
)

// Run only in the networkless container described in docs/testing.md.
// All destinations, the REALITY handshake and rule downloads are local.
func TestIsolatedNetwork(t *testing.T) {
	if os.Getenv("SBP_ISOLATED_NETWORK_TEST") != "1" {
		t.Skip("requires the isolated Linux core fixture")
	}
	ifaces, err := net.Interfaces()
	if _, docker := os.Stat("/.dockerenv"); docker != nil || err != nil || len(ifaces) != 1 || ifaces[0].Name != "lo" {
		t.Fatal("requires a Docker container with only the loopback interface")
	}
	handshake := httptest.NewUnstartedServer(http.NotFoundHandler())
	handshake.Listener.Close()
	handshake.Listener, err = net.Listen("tcp4", "127.0.0.1:443")
	if err != nil {
		t.Fatal(err)
	}
	handshake.EnableHTTP2 = true
	handshake.TLS = &tls.Config{MinVersion: tls.VersionTLS13, CurvePreferences: []tls.CurveID{tls.X25519}}
	handshake.StartTLS()
	defer handshake.Close()

	// The same requested name resolves to a distinct origin at each hop.
	for i := 1; i <= 2; i++ {
		ln, err := net.Listen("tcp4", fmt.Sprintf("127.0.0.%d:11870", i))
		if err != nil {
			t.Fatal(err)
		}
		origin := &http.Server{Handler: http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { fmt.Fprint(w, i) })}
		go origin.Serve(ln)
		defer origin.Close()
	}
	versions := []string{"1.13.19", "1.14.0"}
	for _, receiver := range versions {
		t.Run("cold-"+receiver, func(t *testing.T) { checkColdDownload(t, receiver) })
		for _, sender := range versions {
			for _, protocol := range []string{networkVLESS, networkShadowsocks} {
				t.Run(protocol+"-"+sender+"-"+receiver, func(t *testing.T) { checkManagedLink(t, sender, receiver, protocol) })
			}
		}
	}
}

func checkManagedLink(t *testing.T, sender, receiver, protocol string) {
	ctx := t.Context()
	db, app := newPoolTestApplication(t)
	document := func(index int, listener string) string {
		return fmt.Sprintf(`{%s"dns":{"servers":[{"type":"hosts","tag":"lab","predefined":{
			"exit.test":"127.0.0.1","handshake.test":"127.0.0.1","forward.test":"127.0.0.%[2]d",
			"block.test":"127.0.0.%[2]d","local.test":"127.0.0.%[2]d"
		}},{"type":"local","tag":"system"}],"final":"lab"}}`, listener, index)
	}
	entry := document(1, `"inbounds":[{"type":"socks","tag":"local","listen":"127.0.0.1","listen_port":1080}],`)
	exit := document(2, "")
	a := testutil.PublishNode(t, db, "a", entry, "entry.test", "")
	b := testutil.PublishNode(t, db, "b", exit, "exit.test", "")
	rules, err := app.Rules(ctx)
	if err != nil {
		t.Fatal(err)
	}
	rules, err = app.SaveRules(ctx, SaveRulesRequest{ExpectedUpdatedAt: rules.UpdatedAt, Sets: []RuleSet{
		{Name: "block", Icon: "layers", Lines: []RuleLine{{LineDomain, "block.test"}}},
		{Name: "send", Icon: "layers", Lines: []RuleLine{{LineDomain, "forward.test"}}},
	}})
	if err != nil {
		t.Fatal(err)
	}
	routing, err := app.Routing(ctx)
	if err != nil {
		t.Fatal(err)
	}
	_, err = app.SaveRouting(ctx, SaveRoutingRequest{ExpectedUpdatedAt: routing.UpdatedAt, Tables: []RoutingTable{
		{Unit: a, Lines: []RoutingLine{{TargetReject, []string{rules.Sets[0].ID}}, {b, []string{rules.Sets[1].ID}}}, Rest: TargetDirect},
	}})
	if err != nil {
		t.Fatal(err)
	}
	settings := UpdateNetworkInboundRequest{Protocol: protocol, Port: 24222, ServerName: "handshake.test"}
	if _, err = app.UpdateNetworkInbound(ctx, b, settings); err != nil {
		t.Fatal(err)
	}
	compose := func(id, base string) []byte {
		t.Helper()
		data, err := app.ComposeNetwork(ctx, id, []byte(base))
		if err != nil {
			t.Fatal(err)
		}
		return data
	}
	runIsolatedCore(t, receiver, compose(b, exit), 24222)
	manager, err := coreruntime.NewManager(coreruntime.Options{RuntimeDir: filepath.Join(t.TempDir(), "runtime")})
	if err != nil {
		t.Fatal(err)
	}
	defer manager.Close(ctx)
	version, err := coreartifact.ParseExactVersion(sender)
	if err != nil {
		t.Fatal(err)
	}
	probe := func(data []byte, want bool) {
		t.Helper()
		bundle := coreruntime.AppliedBundle{BinaryPath: "/test/sing-box-" + sender, ExactVersion: version,
			StartupConfig: data, StartupConfigDigest: coreartifact.NewSHA256(sha256.Sum256(data))}
		checks, err := manager.ProbeNetwork(ctx, bundle, []string{b})
		check, found := checks[b]
		if err != nil || !found || check.TCP != want || check.UDP != want {
			t.Fatalf("authenticated request %v, want %t: %v", checks, want, err)
		}
	}
	out := compose(a, entry)
	probe(out, true)
	runIsolatedCore(t, sender, out, 1080)
	proxy, _ := url.Parse("socks5://127.0.0.1:1080")
	client := &http.Client{Transport: &http.Transport{Proxy: http.ProxyURL(proxy), DisableKeepAlives: true}, Timeout: 4 * time.Second}
	for name, want := range map[string]string{"forward": "2", "local": "1", "block": ""} {
		resp, err := client.Get("http://" + name + ".test:11870/")
		if err != nil && want == "" {
			continue
		}
		if err != nil {
			t.Fatalf("%s: %v", name, err)
		}
		body, err := io.ReadAll(resp.Body)
		resp.Body.Close()
		if err != nil || want == "" || string(body) != want {
			t.Fatalf("%s reached %q, want %q: %v", name, body, want, err)
		}
	}
	if sender == "1.14.0" && sender == receiver {
		// Keep the receiver on its previous credentials. Its TCP port
		// still opens but the new identity cannot complete either request.
		settings.RotatePeer = a
		if _, err := app.UpdateNetworkInbound(ctx, b, settings); err != nil {
			t.Fatal(err)
		}
		probe(compose(a, entry), false)
	}
}

func checkColdDownload(t *testing.T, version string) {
	var hits atomic.Int64
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		hits.Add(1)
		w.Header().Set("Content-Type", "application/json")
		w.Write(singBoxRuleList([]RuleLine{{LineDomain, "remote.example"}}))
	}))
	defer server.Close()
	nodes := testProfilePool(t)
	input := testProfileInput(nodes)
	input.DirectDNS, input.RuleBase = "system", server.URL+"/rules/"
	rendered, err := RenderProfile(nodes, RenderFormatSingBox, input)
	if err != nil {
		t.Fatal(err)
	}
	checkIsolatedConfig(t, version, rendered.Content)
	// Only the cold run omits TUN and uplink detection, unavailable in
	// this network namespace. The unmodified profile must pass check.
	var cfg map[string]any
	if err := json.Unmarshal(rendered.Content, &cfg); err != nil {
		t.Fatal(err)
	}
	cfg["inbounds"] = cfg["inbounds"].([]any)[1:]
	delete(cfg["route"].(map[string]any), "auto_detect_interface")
	before := hits.Load()
	runIsolatedCore(t, version, mustMarshal(t, cfg), 7893)
	if hits.Load() == before {
		t.Fatal("no initial rule download")
	}
}

func checkIsolatedConfig(t *testing.T, version string, config []byte) string {
	t.Helper()
	file := filepath.Join(t.TempDir(), "config.json")
	if err := os.WriteFile(file, config, 0600); err != nil {
		t.Fatal(err)
	}
	cmd := exec.CommandContext(t.Context(), "/test/sing-box-"+version, "check", "-c", file)
	cmd.Dir = filepath.Dir(file)
	if out, err := cmd.CombinedOutput(); err != nil {
		t.Fatalf("check %s: %v %s", version, err, out)
	}
	return file
}

func runIsolatedCore(t *testing.T, version string, config []byte, port int) {
	t.Helper()
	file := checkIsolatedConfig(t, version, config)
	cmd := exec.CommandContext(t.Context(), "/test/sing-box-"+version, "run", "-c", file)
	cmd.Dir = filepath.Dir(file)
	var logs bytes.Buffer
	cmd.Stdout, cmd.Stderr = &logs, &logs
	if err := cmd.Start(); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		_ = cmd.Process.Kill()
		_ = cmd.Wait()
		if t.Failed() {
			t.Logf("core %s: %s", version, logs.String())
		}
	})
	for range 100 {
		conn, err := net.DialTimeout("tcp", fmt.Sprintf("127.0.0.1:%d", port), 50*time.Millisecond)
		if err == nil {
			conn.Close()
			return
		}
		time.Sleep(25 * time.Millisecond)
	}
	t.Fatalf("no listener on %d for %s", port, version)
}

// SPDX-License-Identifier: GPL-3.0-or-later

package hostnetwork

import (
	"bytes"
	"context"
	"fmt"
	"net"
	"net/http"
	"net/http/httptest"
	"os"
	"os/exec"
	"path/filepath"
	"strconv"
	"strings"
	"syscall"
	"testing"
	"time"
)

// Opt in only in the disposable, networkless Linux test container. Both
// versions run against a dummy uplink. No real sysctl is written.
func TestIsolatedTunLifecycle(t *testing.T) {
	if os.Getenv("SBP_ISOLATED_TUN_TEST") != "1" {
		t.Skip("requires isolated Linux TUN fixture")
	}
	if _, err := os.Stat("/.dockerenv"); err != nil {
		t.Fatal("requires Docker")
	}
	ifaces, err := net.Interfaces()
	if err != nil || len(ifaces) != 2 || ifaces[0].Name != "lo" || ifaces[1].Name != "uplink" {
		t.Fatalf("not the isolated fixture: %v %v", ifaces, err)
	}
	// The simulated second node accepts only the test socks connection
	// and forwards to this local HTTP origin. No external network is used.
	origin := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		fmt.Fprint(w, "through node B: "+r.Host)
	}))
	defer origin.Close()
	port := origin.Listener.Addr().(*net.TCPAddr).Port
	chain := strings.Replace(routed, `"inbounds":[`, `"inbounds":[{"type":"socks","tag":"node-b","listen":"127.0.0.1","listen_port":10991},`, 1)
	chain = strings.Replace(chain, `"route":{"rules":[`, fmt.Sprintf(`"route":{"rules":[{"inbound":"node-b","action":"route","outbound":"direct","override_address":"127.0.0.1","override_port":%d},`, port), 1)
	for _, version := range []string{"1.13.19", "1.14.0"} {
		t.Run(version, func(t *testing.T) {
			for _, signal := range []os.Signal{syscall.SIGTERM, syscall.SIGKILL} {
				m, err := Open(t.TempDir())
				if err != nil {
					t.Fatal(err)
				}
				ctx, cancel := context.WithTimeout(t.Context(), 15*time.Second)
				defer cancel()
				if err := m.Prepare(ctx, false); err != nil {
					t.Fatal(err)
				}
				m.state.Tun = true
				data, err := Compose([]byte(chain), version, true)
				if err != nil {
					t.Fatal(err)
				}
				config := filepath.Join(t.TempDir(), "runtime.json")
				if err = os.WriteFile(config, data, 0600); err != nil {
					t.Fatal(err)
				}
				var output bytes.Buffer
				proc := exec.CommandContext(ctx, "/test/sing-box-"+version, "run", "-c", config)
				proc.Stdout = &output
				proc.Stderr = &output
				if err = proc.Start(); err != nil {
					t.Fatal(err)
				}
				defer proc.Process.Kill()
				if err = m.Track(ctx); err != nil {
					_ = proc.Process.Kill()
					_ = proc.Wait()
					t.Fatalf("tracking: %v, %s", err, output.String())
				}
				if err = m.Prepare(ctx, true); err != nil {
					t.Fatal(err)
				}
				// Both a root CLI request and a connection on the original
				// proxy port must reach the same graph-selected outbound.
				for _, args := range [][]string{
					{"--resolve", "dev.example.org:80:198.51.100.91"},
					{"-x", "http://127.0.0.1:10990"},
				} {
					args = append(args, "--fail", "--silent", "--show-error", "--max-time", "3", "http://dev.example.org/")
					response, requestErr := exec.CommandContext(ctx, "curl", args...).CombinedOutput()
					if requestErr != nil || string(response) != "through node B: dev.example.org" {
						_ = proc.Process.Kill()
						_ = proc.Wait()
						t.Fatalf("%v: %q %v\n%s", args, response, requestErr, output.String())
					}
				}
				if err = proc.Process.Signal(signal); err != nil {
					t.Fatal(err)
				}
				if err = proc.Wait(); err != nil && signal != syscall.SIGKILL {
					t.Fatal(err)
				}
				if strings.Count(output.String(), "outbound/socks[sbp:node-b]") < 2 || !strings.Contains(output.String(), "inbound/tun[sbp:host-tun]: inbound connection") {
					t.Fatal(output.String())
				}
				if signal == syscall.SIGKILL {
					// A local rule added while running must not be swept on
					// recovery, even when its priority and table match ours.
					policy := []string{"-4", "rule", "add", "priority", strconv.Itoa(Fallback), "from", "198.51.100.254", "lookup", strconv.Itoa(Table)}
					if _, err = run(ctx, "ip", policy...); err != nil {
						t.Fatal(err)
					}
					if err = m.Cleanup(ctx); err == nil {
						t.Fatal("removed conflicting routing policy")
					}
					if handle, err := nftHandle(ctx); err != nil || handle != m.state.Network.Handle {
						t.Fatal("partially cleaned policy on conflict", handle, err)
					}
					policy[2] = "del"
					if _, err = run(ctx, "ip", policy...); err != nil {
						t.Fatal(err)
					}
				}
				if err = m.Cleanup(ctx); err != nil {
					t.Fatal(err)
				}
				if err = preflight(ctx); err != nil {
					t.Fatal(err)
				}
				if err = m.Close(); err != nil {
					t.Fatal(err)
				}
			}
		})
	}
}

// This read-only check runs on hosts and isolated fixtures that prohibit
// IPv6 on newly created interfaces. No TUN may be created before it fails.
func TestTunRejectsDisabledIPv6(t *testing.T) {
	value, err := os.ReadFile("/proc/sys/net/ipv6/conf/default/disable_ipv6")
	if err != nil || strings.TrimSpace(string(value)) != "1" {
		t.Skip("requires IPv6 disabled for new interfaces")
	}
	if err := preflight(t.Context()); err == nil || !strings.Contains(err.Error(), "net.ipv6.conf.default.disable_ipv6") {
		t.Fatalf("expected IPv6 preflight refusal, got %v", err)
	}
}

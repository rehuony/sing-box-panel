// SPDX-License-Identifier: GPL-3.0-or-later

package runtime

import (
	"bytes"
	"errors"
	"fmt"
	"net"
	"testing"
)

func TestNetworkListenerConflictKeepsRunningCore(t *testing.T) {
	tcp, err := net.Listen("tcp4", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	defer tcp.Close()
	udp, err := net.ListenPacket("udp4", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	defer udp.Close()
	fixture := newRuntimeFixture(t, "1.13.19", []byte("{}"))
	process := newFakeProcess(4321, true)
	executor := newFakeExecutor(process)
	executor.versions[fixture.bundle.BinaryPath] = fixture.bundle.ExactVersion.String()
	manager := newTestManager(t, fixture.runtimeDir, executor, newFakeClock(), immediateProbe())
	defer closeManager(t, manager)
	if err := manager.Start(t.Context(), fixture.bundle); err != nil {
		t.Fatal(err)
	}
	candidate := fixture.bundle
	candidate.ID = "candidate"
	for _, test := range []struct {
		protocol string
		port     int
	}{
		{"vless", tcp.Addr().(*net.TCPAddr).Port},
		{"shadowsocks", udp.LocalAddr().(*net.UDPAddr).Port},
	} {
		candidate.StartupConfig = []byte(fmt.Sprintf(`{"inbounds":[{"tag":"sbp:network","type":%q,"listen":"127.0.0.1","listen_port":%d}]}`, test.protocol, test.port))
		candidate.StartupConfigDigest = digestOf(candidate.StartupConfig)
		if err := manager.Check(t.Context(), candidate); !errors.Is(err, ErrNetworkPortUnavailable) {
			t.Fatalf("checking %s: %v", test.protocol, err)
		}
		if err := manager.Restart(t.Context(), candidate); !errors.Is(err, ErrNetworkPortUnavailable) {
			t.Fatalf("restarting %s: %v", test.protocol, err)
		}
		if status := manager.Status(); status.PID != process.PID() || status.State != StateRunning || executor.StartCalls() != 1 {
			t.Fatalf("listener preflight replaced running process: %+v", status)
		}
	}
}

func TestProbeUsesPeerAndDNSDependenciesOnly(t *testing.T) {
	config, err := probeConfiguration([]byte(`{
		"experimental":{"clash_api":{"secret":"unrelated"}},
		"inbounds":[{"type":"tun"}],
		"dns":{"servers":[{"type":"tls","server":"192.0.2.9","detour":"choose"}]},
		"route":{"rules":[{"action":"reject"}]},
		"outbounds":[
			{"type":"direct","tag":"d"},
			{"type":"selector","tag":"choose","outbounds":["d"]},
			{"type":"shadowsocks","tag":"sbp:node_a","password":"wanted"},
			{"type":"vless","tag":"sbp:node_b","uuid":"unrelated"}
		]
	}`), []string{"node_a"})
	if err != nil {
		t.Fatal(err)
	}
	for _, unwanted := range []string{"unrelated", "clash_api", "inbounds", "reject", "sbp:node_b"} {
		if bytes.Contains(config, []byte(unwanted)) {
			t.Fatalf("unnecessary %s in probe", unwanted)
		}
	}
	for _, wanted := range []string{"sbp:node_a", "wanted", `"tag":"choose"`, `"tag":"d"`} {
		if !bytes.Contains(config, []byte(wanted)) {
			t.Fatalf("probe omitted %s", wanted)
		}
	}
}

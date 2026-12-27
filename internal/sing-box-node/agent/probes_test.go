// SPDX-License-Identifier: GPL-3.0-or-later

package agent

import (
	"net"
	"slices"
	"testing"
)

func TestProbeTargetsAreTheExitsTheNodeDialsOverTCP(t *testing.T) {
	document := []byte(`{"outbounds":[
		{"type":"direct","tag":"direct"},
		{"type":"vless","tag":"sbp:node_de","server":"de.example.net","server_port":443},
		{"type":"trojan","tag":"sbp:imported_1","server":"192.0.2.7","server_port":8443},
		{"type":"hysteria2","tag":"sbp:imported_2","server":"192.0.2.8","server_port":443},
		{"type":"vmess","tag":"sbp:imported_3","server":"192.0.2.9","server_port":443,"transport":{"type":"quic"}},
		{"type":"shadowsocks","tag":"sbp:imported_4","server":"192.0.2.10","server_port":8388,"detour":"sbp:imported_1"},
		{"type":"vless","tag":"own","server":"own.example.net","server_port":443}
	]}`)
	want := []probeTarget{{exitID: "node_de", host: "de.example.net", port: 443}, {exitID: "imported_1", host: "192.0.2.7", port: 8443}}
	if got := probeTargets(document); !slices.Equal(got, want) {
		t.Fatalf("probeTargets() = %+v, want %+v", got, want)
	}
}

func TestMeasureCountsTheConnectionsThatOpen(t *testing.T) {
	listener, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	go func() {
		for {
			connection, err := listener.Accept()
			if err != nil {
				return
			}
			_ = connection.Close()
		}
	}()
	open := uint16(listener.Addr().(*net.TCPAddr).Port)
	result := measure(t.Context(), probeTarget{exitID: "open", host: "127.0.0.1", port: open})
	if result.GetSent() != probeAttempts || result.GetReceived() != probeAttempts || result.GetRoundTrip().AsDuration() <= 0 {
		t.Fatalf("open exit = %v", result)
	}
	_ = listener.Close()
	result = measure(t.Context(), probeTarget{exitID: "closed", host: "127.0.0.1", port: open})
	if result.GetSent() != probeAttempts || result.GetReceived() != 0 || result.RoundTrip != nil {
		t.Fatalf("closed exit = %v", result)
	}
}

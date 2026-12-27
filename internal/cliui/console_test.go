// SPDX-License-Identifier: GPL-3.0-or-later
package cliui

import (
	"bytes"
	"context"
	"encoding/json"
	"strings"
	"testing"
	"time"
)

func TestForegroundOutputUsesCompactReadyBanner(t *testing.T) {
	var buffer bytes.Buffer
	output := ConsoleFrom(WithConsole(context.Background(), &buffer, false))
	output.Ready("sing-box-panel is running", []Field{
		{Label: "Panel URL", Value: "http://127.0.0.1:32123/panel/"},
		{Label: "Settings", Value: "/config/setting.json"},
		{Label: "Data directory", Value: "/data/panel"},
	}, "Press Ctrl+C to stop.", nil)
	want := "\nsing-box-panel is running\n\n" +
		"  Panel URL       http://127.0.0.1:32123/panel/\n" +
		"  Settings        /config/setting.json\n" +
		"  Data directory  /data/panel\n\n" +
		"  Press Ctrl+C to stop.\n\n"
	if buffer.String() != want {
		t.Fatalf("ready banner mismatch:\nwant %q\n got %q", want, buffer.String())
	}
	if strings.Contains(buffer.String(), "\x1b") {
		t.Fatal("redirected output has ANSI escapes")
	}
}

func TestStructuredOutputStaysMachineReadable(t *testing.T) {
	var buffer bytes.Buffer
	output := ConsoleFrom(WithConsole(context.Background(), &buffer, true))
	output.Ready("sing-box-panel is running", nil, "", map[string]string{"event": "server_ready", "data_dir": "/data"})
	output.Event(time.Now(), "warn", "example", "Example warning", json.RawMessage(`{"node_id":"node-a"}`))
	decoder := json.NewDecoder(&buffer)
	var ready, event map[string]any
	if err := decoder.Decode(&ready); err != nil {
		t.Fatal(err)
	}
	if err := decoder.Decode(&event); err != nil {
		t.Fatal(err)
	}
	metadata, _ := event["metadata"].(map[string]any)
	if ready["event"] != "server_ready" || ready["data_dir"] != "/data" || event["level"] != "warn" || metadata["node_id"] != "node-a" {
		t.Fatalf("ready=%v event=%v", ready, event)
	}
}

// The service manager keeps only this output, so an event's text line says
// what its metadata records.
func TestEventLineCarriesItsMetadata(t *testing.T) {
	var buffer bytes.Buffer
	output := ConsoleFrom(WithConsole(context.Background(), &buffer, false))
	output.Event(time.Date(2026, 1, 2, 3, 4, 5, 0, time.Local), "error", "core.cache.failed", "Core download failed",
		json.RawMessage(`{"node_id":"node-a","duration_ms":12,"error":"The operation failed; no safe diagnostic is available."}`))
	want := `03:04:05  ERROR  Core download failed  duration_ms=12  error="The operation failed; no safe diagnostic is available."  node_id=node-a` + "\n"
	if buffer.String() != want {
		t.Fatalf("event line mismatch:\nwant %q\n got %q", want, buffer.String())
	}
}

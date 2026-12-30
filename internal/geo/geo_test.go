// SPDX-License-Identifier: GPL-3.0-or-later

package geo

import (
	"bytes"
	"compress/gzip"
	"context"
	"encoding/binary"
	"fmt"
	"math"
	"net/http"
	"net/http/httptest"
	"net/netip"
	"sort"
	"strings"
	"sync"
	"testing"
	"time"
)

// TestRefreshLocatesAndKeepsWhatItHolds downloads both databases, falls back
// to last month's while this month's is not out, locates a public address
// and not a private one, keeps the databases through a corrupt download and
// opens them again from the directory.
func TestRefreshLocatesAndKeepsWhatItHolds(t *testing.T) {
	cityDB := testDatabase(t, "DBIP-City-Lite", map[string]map[string]any{
		"1.1.1.0/24": {
			"city":     map[string]any{"names": map[string]any{"en": "Sydney", "zh-CN": "悉尼", "fr": "Sydney"}},
			"country":  map[string]any{"iso_code": "AU", "names": map[string]any{"en": "Australia"}},
			"location": map[string]any{"latitude": -33.86, "longitude": 151.2},
		},
	})
	asnDB := testDatabase(t, "DBIP-ASN-Lite (compat=GeoLite2-ASN)", map[string]map[string]any{
		"1.1.1.0/24": {"autonomous_system_number": uint32(13335), "autonomous_system_organization": "Cloudflare"},
	})
	var mu sync.Mutex
	served := map[string][]byte{"/dbip-city-lite-2026-11.mmdb.gz": cityDB, "/dbip-asn-lite-2026-12.mmdb.gz": asnDB}
	requests := []string{}
	server := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, request *http.Request) {
		mu.Lock()
		defer mu.Unlock()
		requests = append(requests, request.URL.Path)
		body, ok := served[request.URL.Path]
		if !ok {
			http.NotFound(w, request)
			return
		}
		_, _ = w.Write(body)
	}))
	defer server.Close()
	now := time.Date(2026, time.December, 18, 8, 0, 0, 0, time.UTC)
	dir := t.TempDir()
	options := Options{BaseURL: server.URL, Client: server.Client(), Now: func() time.Time { return now }}
	service := New(dir, options)
	defer service.Close()

	if err := service.Refresh(t.Context()); err != nil {
		t.Fatal(err)
	}
	if status := service.Status(); status.CityRelease != "2026-11" || status.ASNRelease != "2026-12" || status.LastError != "" {
		t.Fatalf("status = %+v, requests %v", status, requests)
	}
	place, ok := service.Locate(netip.MustParseAddr("1.1.1.1"))
	if !ok || place.CountryCode != "AU" || place.City["zh-CN"] != "悉尼" || place.City["fr"] != "" || place.Latitude != -33.86 || place.ASN != 13335 || place.Organization != "Cloudflare" {
		t.Fatalf("place = %+v, %v", place, ok)
	}
	if _, ok := service.Locate(netip.MustParseAddr("192.168.1.1")); ok {
		t.Fatal("a private address was located")
	}

	// This month's city database comes out corrupt: the one held stays.
	mu.Lock()
	served["/dbip-city-lite-2026-12.mmdb.gz"] = []byte("not a database")
	mu.Unlock()
	now = now.Add(7 * time.Hour)
	if err := service.Refresh(t.Context()); err == nil || service.Status().CityRelease != "2026-11" || service.Status().LastError == "" {
		t.Fatalf("corrupt download: %v, %+v", err, service.Status())
	}
	if _, ok := service.Locate(netip.MustParseAddr("1.1.1.1")); !ok {
		t.Fatal("the held database was dropped")
	}
	// Within six hours of a failure nothing is downloaded again, and why it failed stands.
	before := len(requests)
	if err := service.Refresh(t.Context()); err != nil || len(requests) != before || service.Status().LastError == "" {
		t.Fatalf("retried at once: %v, %v, %+v", err, requests[before:], service.Status())
	}

	again := New(dir, options)
	defer again.Close()
	if status := again.Status(); status.CityRelease != "2026-11" || status.ASNRelease != "2026-12" {
		t.Fatalf("reopened = %+v", status)
	}
}

func TestAddressResolvesHostsOnceAnHour(t *testing.T) {
	lookups := 0
	now := time.Date(2026, time.December, 18, 8, 0, 0, 0, time.UTC)
	service := New(t.TempDir(), Options{Now: func() time.Time { return now }, Resolve: func(_ context.Context, host string) ([]netip.Addr, error) {
		lookups++
		return []netip.Addr{netip.MustParseAddr("::ffff:1.1.1.1")}, nil
	}})
	defer service.Close()
	for range 2 {
		if address, ok := service.Address(t.Context(), "Node.Example."); !ok || address != netip.MustParseAddr("1.1.1.1") {
			t.Fatalf("address = %v, %v", address, ok)
		}
	}
	if address, ok := service.Address(t.Context(), "[2606:4700::1111]"); !ok || !address.Is6() || lookups != 1 {
		t.Fatalf("literal = %v, %v, %d lookups", address, ok, lookups)
	}
	now = now.Add(2 * time.Hour)
	service.Address(t.Context(), "node.example")
	if lookups != 2 {
		t.Fatalf("%d lookups after an hour", lookups)
	}
}

// testDatabase builds a gzipped IPv4 MaxMind database of the given type that
// maps each network to its record.
func testDatabase(t *testing.T, kind string, records map[string]map[string]any) []byte {
	t.Helper()
	type node struct{ records [2]int }
	const empty = -1
	nodes := []node{{records: [2]int{empty, empty}}}
	var data bytes.Buffer
	data.Write(make([]byte, 16))
	type target struct {
		node, side int
		offset     int
	}
	targets := []target{}
	networks := make([]string, 0, len(records))
	for network := range records {
		networks = append(networks, network)
	}
	sort.Strings(networks)
	for _, network := range networks {
		prefix := netip.MustParsePrefix(network)
		bits := prefix.Addr().As4()
		offset := data.Len() - 16
		writeValue(&data, records[network])
		current := 0
		for bit := range prefix.Bits() {
			side := int(bits[bit/8]>>(7-bit%8)) & 1
			if bit == prefix.Bits()-1 {
				targets = append(targets, target{node: current, side: side, offset: offset})
				break
			}
			if nodes[current].records[side] == empty {
				nodes = append(nodes, node{records: [2]int{empty, empty}})
				nodes[current].records[side] = len(nodes) - 1
			}
			current = nodes[current].records[side]
		}
	}
	count := len(nodes)
	for _, each := range targets {
		nodes[each.node].records[each.side] = count + 16 + each.offset
	}
	var file bytes.Buffer
	for _, each := range nodes {
		for _, record := range each.records {
			if record == empty {
				record = count
			}
			file.Write([]byte{byte(record >> 16), byte(record >> 8), byte(record)})
		}
	}
	file.Write(data.Bytes())
	file.WriteString("\xab\xcd\xefMaxMind.com")
	writeValue(&file, map[string]any{
		"binary_format_major_version": uint16(2), "binary_format_minor_version": uint16(0),
		"build_epoch":   uint64(time.Date(2026, time.November, 30, 0, 0, 0, 0, time.UTC).Unix()),
		"database_type": kind, "description": map[string]any{"en": "test"}, "ip_version": uint16(4),
		"languages": []any{"en", "zh-CN"}, "node_count": uint32(count), "record_size": uint16(24),
	})
	var compressed bytes.Buffer
	writer := gzip.NewWriter(&compressed)
	if _, err := writer.Write(file.Bytes()); err != nil {
		t.Fatal(err)
	}
	if err := writer.Close(); err != nil {
		t.Fatal(err)
	}
	return compressed.Bytes()
}

// writeValue encodes value in the MaxMind DB data format.
func writeValue(buffer *bytes.Buffer, value any) {
	// Sizes from 29 to 284 take a byte after the type, which this writer needs
	// for long keys such as autonomous_system_organization.
	control := func(kind, size int) {
		short, extra := size, -1
		if size >= 29 {
			short, extra = 29, size-29
		}
		if kind > 7 {
			buffer.WriteByte(byte(short))
			buffer.WriteByte(byte(kind - 7))
		} else {
			buffer.WriteByte(byte(kind<<5 | short))
		}
		if extra >= 0 {
			buffer.WriteByte(byte(extra))
		}
	}
	unsigned := func(kind int, number uint64, width int) {
		raw := make([]byte, 8)
		binary.BigEndian.PutUint64(raw, number)
		raw = bytes.TrimLeft(raw[8-width:], "\x00")
		control(kind, len(raw))
		buffer.Write(raw)
	}
	switch typed := value.(type) {
	case string:
		control(2, len(typed))
		buffer.WriteString(typed)
	case float64:
		control(3, 8)
		_ = binary.Write(buffer, binary.BigEndian, math.Float64bits(typed))
	case uint16:
		unsigned(5, uint64(typed), 2)
	case uint32:
		unsigned(6, uint64(typed), 4)
	case uint64:
		unsigned(9, typed, 8)
	case map[string]any:
		control(7, len(typed))
		keys := make([]string, 0, len(typed))
		for key := range typed {
			keys = append(keys, key)
		}
		sort.Strings(keys)
		for _, key := range keys {
			writeValue(buffer, key)
			writeValue(buffer, typed[key])
		}
	case []any:
		control(11, len(typed))
		for _, each := range typed {
			writeValue(buffer, each)
		}
	default:
		panic("unsupported value " + strings.TrimSpace(fmt.Sprint(value)))
	}
}

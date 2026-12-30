// SPDX-License-Identifier: GPL-3.0-or-later

package geo

import (
	"context"
	"errors"
	"io"
	"net/http"
	"net/netip"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/rehuony/sing-box-panel/internal/nodeapi"
)

type transport func(*http.Request) (*http.Response, error)

func (f transport) RoundTrip(r *http.Request) (*http.Response, error) { return f(r) }

func response(body string) *http.Response {
	return &http.Response{StatusCode: http.StatusOK, Body: io.NopCloser(strings.NewReader(body))}
}

func TestPublicClientRejectsPrivateDialTargets(t *testing.T) {
	dial := publicClient().Transport.(*http.Transport).DialContext
	for _, address := range []string{"127.0.0.1:443", "[::1]:443", "[::ffff:10.0.0.1]:443"} {
		conn, err := dial(t.Context(), "tcp", address)
		if err == nil {
			conn.Close()
			t.Fatalf("connected to %s", address)
		}
		if !strings.Contains(err.Error(), "IP.SB address is not public") {
			t.Fatalf("expected address rejection for %s, got %v", address, err)
		}
	}
}

func TestLookupMatchesPublicIPAndCoordinates(t *testing.T) {
	ip := netip.MustParseAddr("2606:4700:4700::1111")
	var body string
	client := publicClient()
	client.Transport = transport(func(r *http.Request) (*http.Response, error) {
		if r.URL.String() != "https://api.ip.sb/geoip/"+ip.String() || r.Header.Get("Authorization") != "" || r.UserAgent() == "" {
			t.Fatalf("unexpected lookup %v", r)
		}
		return response(body), nil
	})
	for _, invalid := range []string{
		`{"ip":"1.1.1.1","latitude":1,"longitude":2}`,
		`{"ip":"2606:4700:4700::1111","latitude":0,"longitude":181}`,
		`{"ip":"2606:4700:4700::1111","latitude":1,"longitude":2,"city":"A\nB"}`,
		`{"ip":"2606:4700:4700::1111"}` + strings.Repeat(" ", 16<<10),
		`{"ip":"2606:4700:4700::1111"}{}`,
	} {
		body = invalid
		if _, place, err := Lookup(t.Context(), client, ip); err == nil || place != nil {
			t.Fatalf("accepted invalid response %v, %v", place, err)
		}
	}
	body = `{"ip":"2606:4700:4700::1111","latitude":0}`
	if address, place, err := Lookup(t.Context(), client, ip); err != nil || address != ip || place != nil {
		t.Fatalf("missing longitude = %v, %v, %v", address, place, err)
	}
	body = `{"ip":"2606:4700:4700::1111","latitude":0,"longitude":1,"organization":"Network","isp":"ISP"}`
	if _, place, err := Lookup(t.Context(), client, ip); err != nil || place == nil || place.Organization != "Network" || place.Provider != nodeapi.LocationProvider_LOCATION_PROVIDER_IP_SB {
		t.Fatalf("equator = %v, %v", place, err)
	}
}

func TestPanelSharesOnlyPublicLookupsAndRefreshes(t *testing.T) {
	s := New()
	now := time.Now()
	s.now = func() time.Time { return now }
	var requests atomic.Int32
	s.client.Transport = transport(func(r *http.Request) (*http.Response, error) {
		if r.URL.String() != "https://api.ip.sb/geoip/1.1.1.1" {
			t.Errorf("unexpected request %s", r.URL)
		}
		if requests.Add(1) == 2 {
			return nil, errors.New("offline")
		}
		return response(`{"ip":"1.1.1.1","city":"Sydney","country_code":"AU","latitude":-33.86,"longitude":151.2,"asn":13335,"asn_organization":"Cloudflare","organization":"Example"}`), nil
	})
	for _, address := range []string{"127.0.0.1", "::ffff:10.0.0.1", "::1", "2001:db8::2", "2606:4700:4700::1111%eth0"} {
		if place, err := s.Locate(t.Context(), netip.MustParseAddr(address)); place != nil || err != nil || requests.Load() != 0 {
			t.Fatalf("sent non-public address %s", address)
		}
	}
	ip := netip.MustParseAddr("1.1.1.1")
	var wg sync.WaitGroup
	for range 16 {
		wg.Go(func() {
			place, err := s.Locate(t.Context(), ip)
			if err != nil || place == nil || place.City["en"] != "Sydney" || place.CountryCode != "AU" || place.ASN != 13335 || place.Organization != "Cloudflare" {
				t.Errorf("unexpected place %+v, %v", place, err)
			}
		})
	}
	wg.Wait()
	if requests.Load() != 1 {
		t.Fatalf("%d lookups", requests.Load())
	}
	now = now.Add(time.Hour)
	for range 2 {
		place, err := s.Locate(t.Context(), netip.MustParseAddr("::ffff:1.1.1.1"))
		if place != nil || err == nil || strings.Contains(err.Error(), ip.String()) || requests.Load() != 2 {
			t.Fatalf("expected a cached failure without the IP: %v, %v", place, err)
		}
	}
	now = now.Add(time.Minute)
	if place, err := s.Locate(t.Context(), ip); err != nil || place == nil || requests.Load() != 3 {
		t.Fatalf("recovery = %v, %v", place, err)
	}
}

func TestDeferredLookupCanResumeOnTheNextRead(t *testing.T) {
	s := New()
	s.client.Transport = transport(func(*http.Request) (*http.Response, error) {
		return response(`{"ip":"1.1.1.1","latitude":0,"longitude":1}`), nil
	})
	ip := netip.MustParseAddr("1.1.1.1")
	cancelled, cancel := context.WithCancel(t.Context())
	cancel()
	if place, err := s.Locate(cancelled, ip); place != nil || !errors.Is(err, ErrPending) {
		t.Fatalf("cancelled lookup = %v, %v", place, err)
	}
	if place, err := s.Locate(t.Context(), ip); place == nil || err != nil {
		t.Fatalf("later lookup = %v, %v", place, err)
	}
}

func TestAddressResolvesHostsOnceAnHour(t *testing.T) {
	lookups := 0
	now := time.Date(2026, time.December, 18, 8, 0, 0, 0, time.UTC)
	service := New()
	service.now = func() time.Time { return now }
	service.resolve = func(_ context.Context, host string) ([]netip.Addr, error) {
		lookups++
		return []netip.Addr{netip.MustParseAddr("::ffff:1.1.1.1")}, nil
	}
	cancelled, cancel := context.WithCancel(t.Context())
	cancel()
	service.Address(cancelled, "node.example")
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

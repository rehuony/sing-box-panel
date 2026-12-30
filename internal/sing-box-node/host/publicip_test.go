// SPDX-License-Identifier: GPL-3.0-or-later

package host

import (
	"context"
	"io"
	"net"
	"net/http"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"testing/synctest"
	"time"
)

type transportFunc func(*http.Request) (*http.Response, error)

func (f transportFunc) RoundTrip(r *http.Request) (*http.Response, error) { return f(r) }

func TestDetectionUsesTheNodesOwnExit(t *testing.T) {
	t.Setenv("HTTPS_PROXY", "http://proxy.example:8080")
	t.Setenv("NO_PROXY", "")
	d := NewPublicIPDetector()
	var target string
	d.client.Transport.(*http.Transport).DialContext = func(_ context.Context, _, address string) (net.Conn, error) {
		target = address
		return nil, net.ErrClosed
	}
	d.Resolve(t.Context())
	if target != "api.ip.sb:443" {
		t.Fatalf("public IP detection dialed %q", target)
	}
}

func TestDetectionPrefersIPv4AndLeavesTimeForIPv6(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		conn, peer := net.Pipe()
		defer conn.Close()
		defer peer.Close()
		for _, want := range []string{"tcp4", "tcp4 tcp6"} {
			var attempts []string
			dial := preferIPv4(func(ctx context.Context, network, address string) (net.Conn, error) {
				attempts = append(attempts, network)
				if want == "tcp4 tcp6" && network == "tcp4" {
					<-ctx.Done() // A blackholed IPv4 route.
					return nil, ctx.Err()
				}
				return conn, ctx.Err()
			})
			start := time.Now()
			got, err := dial(t.Context(), "tcp", "api.ip.sb:443")
			if err != nil || got != conn || strings.Join(attempts, " ") != want || time.Since(start) >= publicIPTimeout {
				t.Fatalf("want %s, got %v after %s: %v", want, attempts, time.Since(start), err)
			}
		}
	})
}

func TestDetectionIsBoundedAndCached(t *testing.T) {
	var requests atomic.Int32
	now := time.Now()
	value := `{"ip":"1.1.1.1","latitude":-33.86,"longitude":151.2,"city":"Sydney"}`
	d := NewPublicIPDetector()
	d.now = func() time.Time { return now }
	d.client.Transport = transportFunc(func(r *http.Request) (*http.Response, error) {
		requests.Add(1)
		if r.URL.String() != "https://api.ip.sb/geoip" || r.Header.Get("Authorization") != "" || r.UserAgent() == "" {
			t.Errorf("unexpected request %s", r.URL)
		}
		return &http.Response{StatusCode: 200, Body: io.NopCloser(strings.NewReader(value)), Header: make(http.Header)}, nil
	})
	var wg sync.WaitGroup
	for range 20 {
		wg.Go(func() {
			if got := d.Resolve(context.Background()); got != "1.1.1.1" {
				t.Errorf("got %q", got)
			}
		})
	}
	wg.Wait()
	if requests.Load() != 1 {
		t.Fatalf("cache misses: %d", requests.Load())
	}
	now = now.Add(6 * time.Minute)
	for _, invalid := range []string{"127.0.0.1", "0.0.0.0", "10.0.0.1", "::1", "100.64.0.1", "203.0.113.1", "https://example.com"} {
		value = `{"ip":"` + invalid + `","latitude":-33.86,"longitude":151.2}`
		if got := d.Resolve(context.Background()); got != "" || d.Cached() != (PublicEndpoint{}) {
			t.Fatalf("invalid address or stale location accepted: %q, %+v", got, d.Cached())
		}
		before := requests.Load()
		_ = d.Resolve(context.Background())
		if requests.Load() != before {
			t.Fatal("failure not cached")
		}
		now = now.Add(time.Minute)
	}
}

func TestRefreshReplacesTheHintBeforeItExpires(t *testing.T) {
	now := time.Now()
	value, fail := `{"ip":"2606:4700:4700::1111","latitude":-33.86,"longitude":151.2,"city":"Sydney","country":"Australia","country_code":"AU","asn":13335,"asn_organization":"Cloudflare"}`, false
	d := NewPublicIPDetector()
	d.now = func() time.Time { return now }
	d.client.Transport = transportFunc(func(*http.Request) (*http.Response, error) {
		if fail {
			return &http.Response{StatusCode: 503, Body: io.NopCloser(strings.NewReader("")), Header: make(http.Header)}, nil
		}
		return &http.Response{StatusCode: 200, Body: io.NopCloser(strings.NewReader(value)), Header: make(http.Header)}, nil
	})
	first := d.resolve(t.Context(), publicIPRefreshInterval)
	place := first.Location
	if first.IP != "2606:4700:4700::1111" || place == nil || place.CountryCode != "AU" || place.CountryEn != "Australia" ||
		place.CityEn != "Sydney" || place.Latitude != -33.86 || place.Longitude != 151.2 ||
		place.Asn != 13335 || place.Organization != "Cloudflare" {
		t.Fatalf("first detection = %+v", first)
	}
	// The last refresh before expiry fails: the hint stays until it expires.
	now = now.Add(5*time.Minute - publicIPRefreshInterval/2)
	fail = true
	if got := d.resolve(t.Context(), publicIPRefreshInterval); got != first || d.Cached() != first {
		t.Fatalf("a failed early refresh dropped the hint: %+v", got)
	}
	// The retry succeeds before the hint expires, so Cached never runs dry.
	fail, value = false, `{"ip":"8.8.8.8","latitude":91,"longitude":0}`
	now = now.Add(publicIPRefreshInterval / 4)
	if got := d.resolve(t.Context(), publicIPRefreshInterval); got.IP != "8.8.8.8" || got.Location != nil {
		t.Fatalf("location leaked across a change of IP: %+v", got)
	}
	now = now.Add(publicIPRefreshInterval)
	if got := d.Cached(); got.IP != "8.8.8.8" || got.Location != nil {
		t.Fatalf("incorrect hint between refreshes: %+v", got)
	}
}

func TestCachedDoesNotWaitForPublicNetwork(t *testing.T) {
	d := NewPublicIPDetector()
	entered, release := make(chan struct{}), make(chan struct{})
	d.client.Transport = transportFunc(func(r *http.Request) (*http.Response, error) {
		close(entered)
		select {
		case <-release:
		case <-r.Context().Done():
			return nil, r.Context().Err()
		}
		return &http.Response{StatusCode: 200, Body: io.NopCloser(strings.NewReader(`{"ip":"1.1.1.1"}`)), Header: make(http.Header)}, nil
	})
	done := make(chan struct{})
	go func() { defer close(done); d.Resolve(t.Context()) }()
	<-entered
	cached := make(chan PublicEndpoint, 1)
	go func() { cached <- d.Cached() }()
	select {
	case value := <-cached:
		if value != (PublicEndpoint{}) {
			t.Fatal(value)
		}
	case <-time.After(time.Second):
		close(release)
		<-done
		t.Fatal("management cache blocked behind detection")
	}
	close(release)
	<-done
	if got := d.Cached(); got.IP != "1.1.1.1" {
		t.Fatal(got)
	}
}

// SPDX-License-Identifier: GPL-3.0-or-later

// Package geo resolves host names locally and locates public addresses with IP.SB.
package geo

import (
	"context"
	"errors"
	"maps"
	"net"
	"net/http"
	"net/netip"
	"strings"
	"sync"
	"syscall"
	"time"

	"golang.org/x/time/rate"

	"github.com/rehuony/sing-box-panel/internal/netguard"
	"github.com/rehuony/sing-box-panel/internal/nodeapi"
)

// Names holds a place's available names by language.
type Names map[string]string

// Place describes the approximate location and network of a public IP.
type Place struct {
	CountryCode  string  `json:"country_code,omitempty"`
	Country      Names   `json:"country,omitempty"`
	City         Names   `json:"city,omitempty"`
	Latitude     float64 `json:"latitude"`
	Longitude    float64 `json:"longitude"`
	ASN          uint    `json:"asn,omitempty"`
	Organization string  `json:"organization,omitempty"`
}

// Status describes the lookups needed for one network view.
type Status struct {
	Pending   bool   `json:"pending,omitempty"`
	LastError string `json:"last_error,omitempty"`
}

// ErrPending leaves a place for the next read when this request cannot
// complete another lookup within the provider's rate limit.
var ErrPending = errors.New("IP.SB lookup pending")

type resolvedHost struct {
	address netip.Addr
	at      time.Time
}

type entry struct {
	done    chan struct{}
	place   *Place
	err     error
	expires time.Time
}

// Service shares the panel's lookups between views, traces and route hops.
type Service struct {
	client    *http.Client
	now       func() time.Time
	resolve   func(context.Context, string) ([]netip.Addr, error)
	perMinute *rate.Limiter
	perSecond *rate.Limiter

	mu        sync.Mutex
	hosts     map[string]resolvedHost
	places    map[netip.Addr]*entry
	nextSweep time.Time
}

func New() *Service {
	return &Service{
		client: publicClient(), now: time.Now,
		resolve: func(ctx context.Context, host string) ([]netip.Addr, error) {
			return net.DefaultResolver.LookupNetIP(ctx, "ip", host)
		},
		// A cold 30-hop trace needs a short burst. Pace individual calls below
		// 5/s and allow 24 up front plus 75 refills per minute (limit 100).
		perMinute: rate.NewLimiter(rate.Every(800*time.Millisecond), 24),
		perSecond: rate.NewLimiter(rate.Every(210*time.Millisecond), 1),
		hosts:     map[string]resolvedHost{}, places: map[netip.Addr]*entry{},
	}
}

// FromReport keeps the same fields for a node's report and a panel lookup.
func FromReport(location *nodeapi.PublicLocation) *Place {
	return &Place{
		Latitude: location.Latitude, Longitude: location.Longitude, CountryCode: location.CountryCode,
		Country: LocalizedNames(location.CountryEn, location.CountryZh),
		City:    LocalizedNames(location.CityEn, location.CityZh),
		ASN:     uint(location.Asn), Organization: location.Organization,
	}
}

// Locate shares an in-flight lookup and caches the result for one hour.
// Transient failures are kept only briefly. Cancellation lets a later
// request try again immediately.
func (s *Service) Locate(ctx context.Context, address netip.Addr) (*Place, error) {
	address = address.Unmap()
	if address.Zone() != "" || !netguard.Public(address) {
		return nil, nil
	}
	s.mu.Lock()
	now := s.now()
	if !now.Before(s.nextSweep) {
		maps.DeleteFunc(s.places, func(_ netip.Addr, e *entry) bool { return !e.expires.IsZero() && !now.Before(e.expires) })
		maps.DeleteFunc(s.hosts, func(_ string, h resolvedHost) bool { return now.Sub(h.at) >= time.Hour })
		s.nextSweep = now.Add(time.Hour)
	}
	if cached := s.places[address]; cached != nil {
		if cached.expires.IsZero() {
			s.mu.Unlock()
			select {
			case <-cached.done:
				return cached.place, cached.err
			case <-ctx.Done():
				return nil, ErrPending
			}
		}
		if now.Before(cached.expires) {
			s.mu.Unlock()
			return cached.place, cached.err
		}
	}
	e := &entry{done: make(chan struct{})}
	s.places[address] = e
	s.mu.Unlock()

	if s.perMinute.Wait(ctx) != nil || s.perSecond.Wait(ctx) != nil {
		e.err = ErrPending
	} else {
		_, location, err := Lookup(ctx, s.client, address)
		e.err = err
		if location != nil {
			e.place = FromReport(location)
		}
	}

	s.mu.Lock()
	switch {
	case e.err == nil:
		e.expires = s.now().Add(time.Hour)
	case ctx.Err() != nil || errors.Is(e.err, ErrPending):
		delete(s.places, address)
		e.err = ErrPending
	default:
		e.expires = s.now().Add(time.Minute)
	}
	close(e.done)
	s.mu.Unlock()
	return e.place, e.err
}

// LocalizedNames keeps only the translations available for a place.
func LocalizedNames(english, chinese string) Names {
	kept := Names{}
	if english != "" {
		kept["en"] = english
	}
	if chinese != "" {
		kept["zh-CN"] = chinese
	}
	if len(kept) == 0 {
		return nil
	}
	return kept
}

// Address is a host as an address: itself when it is one, otherwise its first
// address as resolved within the last hour. A host that does not resolve has
// none.
func (service *Service) Address(ctx context.Context, host string) (netip.Addr, bool) {
	host = strings.TrimSuffix(strings.Trim(host, "[]"), ".")
	if address, err := netip.ParseAddr(host); err == nil {
		return address.Unmap(), true
	}
	if host == "" {
		return netip.Addr{}, false
	}
	key := strings.ToLower(host)
	service.mu.Lock()
	cached, ok := service.hosts[key]
	service.mu.Unlock()
	if ok && service.now().Sub(cached.at) < time.Hour {
		return cached.address, cached.address.IsValid()
	}
	if ctx.Err() != nil {
		return netip.Addr{}, false
	}
	lookup, cancel := context.WithTimeout(ctx, 3*time.Second)
	defer cancel()
	addresses, err := service.resolve(lookup, host)
	if ctx.Err() != nil {
		return netip.Addr{}, false
	}
	var address netip.Addr
	if err == nil && len(addresses) > 0 {
		address = addresses[0].Unmap()
	}
	service.mu.Lock()
	service.hosts[key] = resolvedHost{address: address, at: service.now()}
	service.mu.Unlock()
	return address, address.IsValid()
}

// publicClient reaches only public addresses, without a proxy.
func publicClient() *http.Client {
	dialer := &net.Dialer{
		Timeout:   3 * time.Second,
		KeepAlive: 30 * time.Second,
		// Check each resolved address before connect so the dialer can
		// still race IPv4 and IPv6 when one family is unreachable.
		Control: func(_, address string, _ syscall.RawConn) error {
			target, err := netip.ParseAddrPort(address)
			if err != nil || target.Addr().Zone() != "" || !netguard.Public(target.Addr()) {
				return errors.New("IP.SB address is not public")
			}
			return nil
		},
	}
	transport := &http.Transport{
		Proxy:               nil,
		ForceAttemptHTTP2:   true,
		TLSHandshakeTimeout: 3 * time.Second,
		DialContext:         dialer.DialContext,
	}
	return &http.Client{
		Transport:     transport,
		Timeout:       3 * time.Second,
		CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse },
	}
}

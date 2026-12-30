// SPDX-License-Identifier: GPL-3.0-or-later

// Package geo keeps DB-IP's free city and ASN databases in the service's data
// directory and answers where a public address is and which network holds
// it. The databases are downloaded once a month; until the first download
// succeeds, nothing is located.
package geo

import (
	"compress/gzip"
	"context"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/netip"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"sync"
	"time"

	"github.com/oschwald/maxminddb-golang/v2"

	"github.com/rehuony/sing-box-panel/internal/netguard"
)

const (
	// maximumCompressedBytes and maximumDatabaseBytes bound one download.
	maximumCompressedBytes = 256 << 20
	maximumDatabaseBytes   = 512 << 20
	// retry is how long a failed download waits before the next attempt.
	retry = 6 * time.Hour
	// hostTTL is how long a resolved host name is kept.
	hostTTL = time.Hour
	// downloadTimeout bounds one database's download.
	downloadTimeout = 15 * time.Minute
)

// DirectoryName is the geolocation databases' folder in the data directory.
const DirectoryName = "geo"

// Attribution is the notice DB-IP's license asks for wherever its data shows.
const Attribution = "IP Geolocation by DB-IP"

// AttributionURL is where the notice links to.
const AttributionURL = "https://db-ip.com"

// ErrDatabaseInvalid is a download that is no database of the kind expected.
var ErrDatabaseInvalid = errors.New("geolocation database is not valid")

// database is one of DB-IP's free databases.
type database struct {
	name string
	// kind is what its type in the metadata names, such as "City".
	kind string
}

var (
	city = database{name: "city", kind: "City"}
	asn  = database{name: "asn", kind: "ASN"}
)

// Names are a place's name by language: English and, when the database has
// it, simplified Chinese.
type Names map[string]string

// Place is where an address is and the network that holds it, as far as the
// databases know.
type Place struct {
	CountryCode  string  `json:"country_code,omitempty"`
	Country      Names   `json:"country,omitempty"`
	City         Names   `json:"city,omitempty"`
	Latitude     float64 `json:"latitude"`
	Longitude    float64 `json:"longitude"`
	ASN          uint    `json:"asn,omitempty"`
	Organization string  `json:"organization,omitempty"`
}

// Status is the databases' state: the month each was built in, and why the
// last download failed.
type Status struct {
	CityRelease string `json:"city_release,omitempty"`
	ASNRelease  string `json:"asn_release,omitempty"`
	LastError   string `json:"last_error,omitempty"`
}

// Options adjust a Service.
type Options struct {
	// BaseURL replaces DB-IP's download location, for tests.
	BaseURL string
	// Client replaces the HTTP client, for tests.
	Client *http.Client
	// Now replaces the clock.
	Now func() time.Time
	// Resolve replaces host name resolution.
	Resolve func(ctx context.Context, host string) ([]netip.Addr, error)
}

// Service locates addresses with the databases in its directory.
type Service struct {
	dir     string
	baseURL string
	client  *http.Client
	now     func() time.Time
	resolve func(ctx context.Context, host string) ([]netip.Addr, error)

	mu        sync.RWMutex
	readers   map[string]held
	attempted map[string]time.Time
	// failed is why each database's last download failed, until its next attempt.
	failed map[string]error

	hostsMu sync.Mutex
	hosts   map[string]resolvedHost
	// refreshing keeps downloads one at a time.
	refreshing sync.Mutex
}

// held is an open database and the month DB-IP published it for.
type held struct {
	reader *maxminddb.Reader
	month  string
}

type resolvedHost struct {
	address netip.Addr
	at      time.Time
}

// New opens the databases dir already holds, if any.
func New(dir string, options Options) *Service {
	service := &Service{
		dir: dir, baseURL: options.BaseURL, client: options.Client, now: options.Now, resolve: options.Resolve,
		readers: map[string]held{}, attempted: map[string]time.Time{}, failed: map[string]error{}, hosts: map[string]resolvedHost{},
	}
	if service.baseURL == "" {
		service.baseURL = "https://download.db-ip.com/free"
	}
	if service.client == nil {
		service.client = publicClient()
	}
	if service.now == nil {
		service.now = time.Now
	}
	if service.resolve == nil {
		service.resolve = func(ctx context.Context, host string) ([]netip.Addr, error) {
			return net.DefaultResolver.LookupNetIP(ctx, "ip", host)
		}
	}
	for _, each := range []database{city, asn} {
		paths, _ := filepath.Glob(filepath.Join(dir, "dbip-"+each.name+"-lite-*.mmdb"))
		slices.Sort(paths)
		for index := len(paths) - 1; index >= 0; index-- {
			if reader, err := open(paths[index], each); err == nil {
				service.readers[each.name] = held{reader: reader, month: monthOf(paths[index], each)}
				break
			}
		}
	}
	return service
}

// monthOf is the month a database file is named after.
func monthOf(path string, each database) string {
	return strings.TrimSuffix(strings.TrimPrefix(filepath.Base(path), "dbip-"+each.name+"-lite-"), ".mmdb")
}

// Close releases the databases.
func (service *Service) Close() error {
	service.mu.Lock()
	defer service.mu.Unlock()
	var err error
	for name, current := range service.readers {
		err = errors.Join(err, current.reader.Close())
		delete(service.readers, name)
	}
	return err
}

func (service *Service) path(each database, month string) string {
	return filepath.Join(service.dir, "dbip-"+each.name+"-lite-"+month+".mmdb")
}

func open(path string, each database) (*maxminddb.Reader, error) {
	reader, err := maxminddb.Open(path)
	if err != nil {
		return nil, err
	}
	if !strings.Contains(reader.Metadata.DatabaseType, each.kind) {
		_ = reader.Close()
		return nil, ErrDatabaseInvalid
	}
	return reader, nil
}

// Status reports the databases' state.
func (service *Service) Status() Status {
	service.mu.RLock()
	defer service.mu.RUnlock()
	status := Status{CityRelease: service.readers[city.name].month, ASNRelease: service.readers[asn.name].month}
	if err := errors.Join(service.failed[city.name], service.failed[asn.name]); err != nil {
		status.LastError = err.Error()
	}
	return status
}

// Locate answers where a public address is; an address the databases do not
// place, or a private one, is not located.
func (service *Service) Locate(address netip.Addr) (Place, bool) {
	address = address.Unmap()
	if !address.IsValid() || !netguard.Public(address) {
		return Place{}, false
	}
	service.mu.RLock()
	defer service.mu.RUnlock()
	var place Place
	located := false
	if reader := service.readers[city.name].reader; reader != nil {
		var record struct {
			City struct {
				Names map[string]string `maxminddb:"names"`
			} `maxminddb:"city"`
			Country struct {
				ISOCode string            `maxminddb:"iso_code"`
				Names   map[string]string `maxminddb:"names"`
			} `maxminddb:"country"`
			Location struct {
				Latitude  *float64 `maxminddb:"latitude"`
				Longitude *float64 `maxminddb:"longitude"`
			} `maxminddb:"location"`
		}
		if result := reader.Lookup(address); result.Found() && result.Decode(&record) == nil && record.Location.Latitude != nil && record.Location.Longitude != nil {
			place.CountryCode = record.Country.ISOCode
			place.Country = LocalizedNames(record.Country.Names["en"], record.Country.Names["zh-CN"])
			place.City = LocalizedNames(record.City.Names["en"], record.City.Names["zh-CN"])
			place.Latitude, place.Longitude = *record.Location.Latitude, *record.Location.Longitude
			located = true
		}
	}
	if reader := service.readers[asn.name].reader; reader != nil {
		var record struct {
			Number       uint   `maxminddb:"autonomous_system_number"`
			Organization string `maxminddb:"autonomous_system_organization"`
		}
		if result := reader.Lookup(address); result.Found() && result.Decode(&record) == nil {
			place.ASN, place.Organization = record.Number, record.Organization
		}
	}
	return place, located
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
	service.hostsMu.Lock()
	cached, ok := service.hosts[key]
	service.hostsMu.Unlock()
	if ok && service.now().Sub(cached.at) < hostTTL {
		return cached.address, cached.address.IsValid()
	}
	lookup, cancel := context.WithTimeout(ctx, 3*time.Second)
	defer cancel()
	addresses, err := service.resolve(lookup, host)
	var address netip.Addr
	if err == nil && len(addresses) > 0 {
		address = addresses[0].Unmap()
	}
	service.hostsMu.Lock()
	service.hosts[key] = resolvedHost{address: address, at: service.now()}
	service.hostsMu.Unlock()
	return address, address.IsValid()
}

// Run checks for new databases at startup and hourly until ctx is cancelled.
func (service *Service) Run(ctx context.Context, failed func(error)) {
	ticker := time.NewTicker(time.Hour)
	defer ticker.Stop()
	for {
		if err := service.Refresh(ctx); err != nil && ctx.Err() == nil {
			failed(err)
		}
		select {
		case <-ctx.Done():
			return
		case <-ticker.C:
		}
	}
}

// Refresh downloads the month's databases where the one held is older or
// missing, at most once in six hours after a failure. A month DB-IP has not
// published yet keeps the last one, or takes the previous month's when none
// is held.
func (service *Service) Refresh(ctx context.Context) error {
	service.refreshing.Lock()
	defer service.refreshing.Unlock()
	now := service.now().UTC()
	month := now.Format("2006-01")
	var failures error
	for _, each := range []database{city, asn} {
		service.mu.RLock()
		current, attempted := service.readers[each.name], service.attempted[each.name]
		service.mu.RUnlock()
		if current.month >= month {
			continue
		}
		if !attempted.IsZero() && now.Sub(attempted) < retry {
			continue
		}
		service.mu.Lock()
		service.attempted[each.name] = now
		service.mu.Unlock()
		err := service.download(ctx, each, month)
		var status *statusError
		if errors.As(err, &status) && status.code == http.StatusNotFound && current.reader == nil {
			err = service.download(ctx, each, now.AddDate(0, -1, 0).Format("2006-01"))
		} else if errors.As(err, &status) && status.code == http.StatusNotFound {
			err = nil
		}
		service.mu.Lock()
		service.failed[each.name] = err
		service.mu.Unlock()
		failures = errors.Join(failures, err)
	}
	return failures
}

type statusError struct{ code int }

func (err *statusError) Error() string {
	return fmt.Sprintf("geolocation download answered %d", err.code)
}

// download fetches one month of a database, checks it and puts it in place
// of the one held.
func (service *Service) download(ctx context.Context, each database, month string) error {
	if err := os.MkdirAll(service.dir, 0o700); err != nil {
		return err
	}
	ctx, cancel := context.WithTimeout(ctx, downloadTimeout)
	defer cancel()
	url := fmt.Sprintf("%s/dbip-%s-lite-%s.mmdb.gz", service.baseURL, each.name, month)
	request, err := http.NewRequestWithContext(ctx, http.MethodGet, url, nil)
	if err != nil {
		return err
	}
	request.Header.Set("User-Agent", "sing-box-panel/geolocation")
	response, err := service.client.Do(request)
	if err != nil {
		return fmt.Errorf("download %s database: %w", each.name, err)
	}
	defer response.Body.Close()
	if response.StatusCode != http.StatusOK {
		return &statusError{code: response.StatusCode}
	}
	temporary, err := os.CreateTemp(service.dir, each.name+"-*.mmdb")
	if err != nil {
		return err
	}
	defer os.Remove(temporary.Name())
	err = decompress(temporary, response.Body)
	if closeErr := temporary.Close(); err == nil {
		err = closeErr
	}
	if err != nil {
		return fmt.Errorf("download %s database: %w", each.name, err)
	}
	checked, err := open(temporary.Name(), each)
	if err != nil {
		return fmt.Errorf("%w: %s", ErrDatabaseInvalid, each.name)
	}
	err = checked.Verify()
	_ = checked.Close()
	if err != nil {
		return fmt.Errorf("%w: %s", ErrDatabaseInvalid, each.name)
	}
	path := service.path(each, month)
	if err := os.Rename(temporary.Name(), path); err != nil {
		return err
	}
	reader, err := open(path, each)
	if err != nil {
		return err
	}
	service.mu.Lock()
	previous := service.readers[each.name]
	service.readers[each.name] = held{reader: reader, month: month}
	service.mu.Unlock()
	if previous.reader != nil {
		_ = previous.reader.Close()
		if previous.month != month {
			_ = os.Remove(service.path(each, previous.month))
		}
	}
	return nil
}

func decompress(destination io.Writer, compressed io.Reader) error {
	body := &limitedReader{reader: compressed, left: maximumCompressedBytes}
	unzipped, err := gzip.NewReader(body)
	if err != nil {
		return ErrDatabaseInvalid
	}
	defer unzipped.Close()
	written, err := io.Copy(destination, io.LimitReader(unzipped, maximumDatabaseBytes+1))
	if err != nil {
		return err
	}
	if written > maximumDatabaseBytes {
		return fmt.Errorf("%w: larger than %d bytes", ErrDatabaseInvalid, maximumDatabaseBytes)
	}
	return nil
}

// limitedReader fails, rather than ending, past its limit.
type limitedReader struct {
	reader io.Reader
	left   int64
}

func (reader *limitedReader) Read(buffer []byte) (int, error) {
	if reader.left <= 0 {
		return 0, fmt.Errorf("%w: download larger than %d bytes", ErrDatabaseInvalid, maximumCompressedBytes)
	}
	if int64(len(buffer)) > reader.left {
		buffer = buffer[:reader.left]
	}
	count, err := reader.reader.Read(buffer)
	reader.left -= int64(count)
	return count, err
}

// publicClient reaches only public addresses, without a proxy.
func publicClient() *http.Client {
	dialer := &net.Dialer{Timeout: 15 * time.Second, KeepAlive: 30 * time.Second}
	transport := &http.Transport{
		Proxy:                 nil,
		ForceAttemptHTTP2:     true,
		TLSHandshakeTimeout:   15 * time.Second,
		ResponseHeaderTimeout: 30 * time.Second,
		DialContext: func(ctx context.Context, network, address string) (net.Conn, error) {
			host, port, err := net.SplitHostPort(address)
			if err != nil {
				return nil, err
			}
			addresses, err := net.DefaultResolver.LookupNetIP(ctx, "ip", host)
			if err != nil {
				return nil, err
			}
			for _, candidate := range addresses {
				if !netguard.Public(candidate.Unmap()) {
					return nil, errors.New("geolocation download address is not public")
				}
			}
			var lastErr error = errors.New("geolocation download host has no address")
			for _, candidate := range addresses {
				connection, err := dialer.DialContext(ctx, network, net.JoinHostPort(candidate.Unmap().String(), port))
				if err == nil {
					return connection, nil
				}
				lastErr = err
			}
			return nil, lastErr
		},
	}
	return &http.Client{
		Transport: transport,
		CheckRedirect: func(request *http.Request, via []*http.Request) error {
			if len(via) >= 3 || request.URL.Scheme != "https" {
				return errors.New("geolocation download redirected away")
			}
			return nil
		},
	}
}

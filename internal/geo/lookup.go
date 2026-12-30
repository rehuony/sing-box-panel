// SPDX-License-Identifier: GPL-3.0-or-later

package geo

import (
	"cmp"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/netip"

	"github.com/rehuony/sing-box-panel/internal/netguard"
	"github.com/rehuony/sing-box-panel/internal/nodeapi"
)

// Lookup requests one IP.SB record. Only a node uses the zero address, to
// discover its own exit and location together. The panel sends a public IP,
// never a host name, token or other part of the request it is serving.
func Lookup(ctx context.Context, client *http.Client, address netip.Addr) (netip.Addr, *nodeapi.PublicLocation, error) {
	const limit = 16 << 10
	url := "https://api.ip.sb/geoip"
	if address.IsValid() {
		address = address.Unmap()
		if address.Zone() != "" || !netguard.Public(address) {
			return netip.Addr{}, nil, errors.New("IP.SB requires a public address")
		}
		url += "/" + address.String()
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, url, nil)
	if err != nil {
		return netip.Addr{}, nil, err
	}
	req.Header.Set("Accept", "application/json")
	req.Header.Set("User-Agent", "sing-box-panel/geolocation")
	resp, err := client.Do(req)
	if err != nil {
		// A transport error can include the full URL, including a user's IP.
		return netip.Addr{}, nil, errors.New("IP.SB request failed")
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return netip.Addr{}, nil, fmt.Errorf("IP.SB returned HTTP %d", resp.StatusCode)
	}
	data, err := io.ReadAll(io.LimitReader(resp.Body, limit+1))
	var record struct {
		IP              netip.Addr `json:"ip"`
		Latitude        *float64   `json:"latitude"`
		Longitude       *float64   `json:"longitude"`
		CountryCode     string     `json:"country_code"`
		Country         string     `json:"country"`
		City            string     `json:"city"`
		ASN             uint32     `json:"asn"`
		ASNOrganization string     `json:"asn_organization"`
		Organization    string     `json:"organization"`
		ISP             string     `json:"isp"`
	}
	if err != nil || len(data) > limit || json.Unmarshal(data, &record) != nil {
		return netip.Addr{}, nil, errors.New("invalid IP.SB response")
	}
	ip := record.IP.Unmap()
	if ip.Zone() != "" || !netguard.Public(ip) || (address.IsValid() && ip != address) {
		return netip.Addr{}, nil, errors.New("invalid or mismatched IP.SB address")
	}
	if record.Latitude == nil || record.Longitude == nil {
		return ip, nil, nil
	}
	location := &nodeapi.PublicLocation{
		Provider: nodeapi.LocationProvider_LOCATION_PROVIDER_IP_SB,
		Latitude: *record.Latitude, Longitude: *record.Longitude, CountryCode: record.CountryCode,
		CountryEn: record.Country, CityEn: record.City, Asn: record.ASN,
		Organization: cmp.Or(record.ASNOrganization, record.Organization, record.ISP),
	}
	if !location.Valid() {
		return ip, nil, errors.New("invalid IP.SB location")
	}
	return ip, location, nil
}

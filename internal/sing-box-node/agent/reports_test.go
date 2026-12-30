// SPDX-License-Identifier: GPL-3.0-or-later

package agent

import (
	"net/netip"
	"testing"

	"github.com/rehuony/sing-box-panel/internal/geo"
)

func TestHostReportLocatesOnlyItsCurrentPublicIP(t *testing.T) {
	ip := netip.MustParseAddr("2606:4700:4700::1111")
	r := reporter{locate: func(address netip.Addr) (geo.Place, bool) {
		return geo.Place{
			CountryCode: "AU", Country: geo.Names{"en": "Australia", "zh-CN": "澳大利亚"},
			City: geo.Names{"en": "Sydney", "zh-CN": "悉尼"}, Latitude: -33.86, Longitude: 151.2,
			ASN: 13335, Organization: "Cloudflare",
		}, address == ip
	}}
	got := r.hostReport(ip.String())
	place := got.PublicLocation
	if got.PublicIp != ip.String() || place == nil || place.CountryCode != "AU" ||
		place.CountryEn != "Australia" || place.CountryZh != "澳大利亚" || place.CityEn != "Sydney" || place.CityZh != "悉尼" ||
		place.Latitude != -33.86 || place.Longitude != 151.2 || place.Asn != 13335 || place.Organization != "Cloudflare" {
		t.Fatalf("located host = %v", got)
	}
	for _, next := range []string{"8.8.8.8", ""} {
		if got := r.hostReport(next); got.PublicIp != next || got.PublicLocation != nil {
			t.Fatalf("host after IP changed to %q = %v", next, got)
		}
	}
}

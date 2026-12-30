// SPDX-License-Identifier: GPL-3.0-or-later

package fleet

import (
	"math"
	"testing"

	"github.com/rehuony/sing-box-panel/internal/nodeapi"
)

func TestReportedLocationRequiresPublicIPAndValidCoordinates(t *testing.T) {
	location := &nodeapi.PublicLocation{Latitude: -33.86, Longitude: 151.2, CityZh: "悉尼"}
	if !validPublicLocation(&nodeapi.Host{PublicIp: "2606:4700:4700::1111", PublicLocation: location}) {
		t.Fatal("rejected a location for a public IPv6 address")
	}
	for _, host := range []*nodeapi.Host{
		{PublicLocation: location},
		{PublicIp: "192.168.1.1", PublicLocation: location},
		{PublicIp: "1.1.1.1", PublicLocation: &nodeapi.PublicLocation{Latitude: math.NaN()}},
		{PublicIp: "1.1.1.1", PublicLocation: &nodeapi.PublicLocation{Longitude: -181}},
		{PublicIp: "1.1.1.1", PublicLocation: &nodeapi.PublicLocation{CityEn: "a\nb"}},
	} {
		if validPublicLocation(host) {
			t.Errorf("accepted %v", host)
		}
	}
}

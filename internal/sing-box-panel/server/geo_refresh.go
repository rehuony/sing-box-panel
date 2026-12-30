// SPDX-License-Identifier: GPL-3.0-or-later

package server

import (
	"context"

	"github.com/rehuony/sing-box-panel/internal/geo"
	"github.com/rehuony/sing-box-panel/internal/sing-box-panel/telemetry"
)

// startGeoRefresh downloads the month's geolocation databases when the panel
// starts and checks every hour whether a newer month is due; the service
// decides when a download runs.
func startGeoRefresh(ctx context.Context, locator *geo.Service, records *telemetry.Service) <-chan struct{} {
	done := make(chan struct{})
	go func() {
		defer close(done)
		locator.Run(ctx, func(err error) {
			records.RecordOperation(ctx, "geo.refresh", "Geolocation database download", err, telemetry.OperationLogContext{})
		})
	}()
	return done
}

// SPDX-License-Identifier: GPL-3.0-or-later

package server

import (
	"context"
	"time"

	"github.com/rehuony/sing-box-panel/internal/sing-box-panel/geo"
	"github.com/rehuony/sing-box-panel/internal/sing-box-panel/telemetry"
)

// startGeoRefresh downloads the month's geolocation databases when the panel
// starts and checks every hour whether a newer month is due; the service
// decides when a download runs.
func startGeoRefresh(ctx context.Context, locator *geo.Service, records *telemetry.Service) <-chan struct{} {
	done := make(chan struct{})
	go func() {
		defer close(done)
		ticker := time.NewTicker(time.Hour)
		defer ticker.Stop()
		for {
			if err := locator.Refresh(ctx); err != nil && ctx.Err() == nil {
				records.RecordOperation(ctx, "geo.refresh", "Geolocation database download", err, telemetry.OperationLogContext{})
			}
			select {
			case <-ctx.Done():
				return
			case <-ticker.C:
			}
		}
	}()
	return done
}

// SPDX-License-Identifier: GPL-3.0-or-later

package httpapi

import (
	"net/http"
	"strconv"
	"strings"
	"time"

	"github.com/rehuony/sing-box-panel/internal/sing-box-panel/store"
	"github.com/rehuony/sing-box-panel/internal/sing-box-panel/telemetry"
)

func (handler *Handler) currentMetrics(w http.ResponseWriter, request *http.Request) {
	if _, ok := strictCoreQuery(w, request); !ok {
		return
	}
	result, err := handler.services.Fleet.NodeMetrics(request.Context(), requestNodeID(request))
	if err != nil {
		writeProblem(w, request, http.StatusServiceUnavailable, "metrics_unavailable", "Metrics unavailable", "The node's metrics could not be read.")
		return
	}
	writeJSON(w, http.StatusOK, result)
}

func (handler *Handler) metricsHistory(w http.ResponseWriter, request *http.Request) {
	query, ok := strictCoreQuery(w, request, "from", "to", "bucket_seconds", "activation_bundle_id")
	if !ok {
		return
	}
	from, ok := optionalHTTPTime(w, request, query.Get("from"), "from")
	if !ok {
		return
	}
	to, ok := optionalHTTPTime(w, request, query.Get("to"), "to")
	if !ok {
		return
	}
	bucketSeconds, err := strconv.ParseInt(query.Get("bucket_seconds"), 10, 64)
	if from == nil || to == nil || err != nil || bucketSeconds < 1 {
		writeProblem(w, request, http.StatusBadRequest, "metrics_history_filter_invalid", "Metrics history filter invalid", "from, to, and a positive integer bucket_seconds are required.")
		return
	}
	bundleID := query.Get("activation_bundle_id")
	if bundleID != "" && !store.ValidIdentifier(bundleID) {
		writeProblem(w, request, http.StatusBadRequest, "metrics_history_filter_invalid", "Metrics history filter invalid", "activation_bundle_id is invalid.")
		return
	}
	result, err := handler.services.Telemetry.MetricsHistory(request.Context(), store.MetricsHistoryFilter{
		NodeID: requestNodeID(request), From: *from, To: *to, BucketSeconds: bucketSeconds, ActivationBundleID: bundleID,
	})
	if err != nil {
		writeQueryProblem(w, request, "metrics_history_filter_invalid", "Metrics history filter invalid", err)
		return
	}
	writeJSON(w, http.StatusOK, result)
}

// recentMetrics returns the node's stored samples of the last two minutes,
// which a live chart opens with.
func (handler *Handler) recentMetrics(w http.ResponseWriter, request *http.Request) {
	if _, ok := strictCoreQuery(w, request); !ok {
		return
	}
	result, err := handler.services.Telemetry.RecentMetrics(request.Context(), requestNodeID(request))
	if err != nil {
		writeProblem(w, request, http.StatusServiceUnavailable, "recent_metrics_unavailable", "Recent metrics unavailable", "The node's recent samples could not be read.")
		return
	}
	writeJSON(w, http.StatusOK, result)
}

func (handler *Handler) trafficStatus(w http.ResponseWriter, request *http.Request) {
	if _, ok := strictCoreQuery(w, request); !ok {
		return
	}
	status, err := handler.services.Telemetry.TrafficStatus(request.Context(), time.Now().UTC(), nil)
	if err != nil {
		writeProblem(w, request, http.StatusServiceUnavailable, "traffic_status_unavailable", "Traffic status unavailable", "The recorded traffic could not be read.")
		return
	}
	writeJSON(w, http.StatusOK, status)
}

func (handler *Handler) listTrafficPeriods(w http.ResponseWriter, request *http.Request) {
	query, ok := strictCoreQuery(w, request, "from", "to", "before_time", "before_id", "limit")
	if !ok {
		return
	}
	limit, ok := optionalLimit(w, request)
	if !ok {
		return
	}
	from, ok := optionalHTTPTime(w, request, query.Get("from"), "from")
	if !ok {
		return
	}
	to, ok := optionalHTTPTime(w, request, query.Get("to"), "to")
	if !ok {
		return
	}
	if from != nil && to != nil && !to.After(*from) {
		writeProblem(w, request, http.StatusBadRequest, "traffic_range_invalid", "Traffic range invalid", "to must be later than from.")
		return
	}
	cursor, ok := optionalTrafficPeriodCursor(
		w, request, query.Get("before_time"), query.Get("before_id"),
	)
	if !ok {
		return
	}
	page, err := handler.services.Telemetry.ListTrafficPeriodPage(request.Context(), store.TrafficPeriodFilter{
		NodeID: requestNodeID(request), OverlapsStart: from, OverlapsEnd: to, Cursor: cursor, Limit: limit,
	})
	if err != nil {
		writeQueryProblem(w, request, "traffic_filter_invalid", "Traffic filter invalid", err)
		return
	}
	writeJSON(w, http.StatusOK, page)
}

func optionalTrafficPeriodCursor(
	w http.ResponseWriter,
	request *http.Request,
	rawTime, identifier string,
) (*store.TrafficPeriodCursor, bool) {
	if rawTime == "" && identifier == "" {
		return nil, true
	}
	if rawTime == "" || identifier == "" || !store.ValidIdentifier(identifier) {
		writeProblem(w, request, http.StatusBadRequest, "traffic_cursor_invalid", "Traffic cursor invalid", "before_time and before_id must be supplied together.")
		return nil, false
	}
	value, err := time.Parse(time.RFC3339Nano, strings.TrimSpace(rawTime))
	if err != nil {
		writeProblem(w, request, http.StatusBadRequest, "traffic_cursor_invalid", "Traffic cursor invalid", "before_time must be an RFC3339 instant.")
		return nil, false
	}
	return &store.TrafficPeriodCursor{PeriodStart: value.UTC(), ID: identifier}, true
}

func (handler *Handler) getTrafficPeriod(w http.ResponseWriter, request *http.Request, identifier string) {
	if _, ok := strictCoreQuery(w, request); !ok {
		return
	}
	period, err := handler.services.Telemetry.TrafficPeriod(request.Context(), requestNodeID(request), identifier)
	if err != nil {
		if telemetry.IsTrafficPeriodNotFound(err) {
			writeProblem(w, request, http.StatusNotFound, "traffic_period_not_found", "Traffic period not found", "The requested traffic period does not exist.")
			return
		}
		writeProblem(w, request, http.StatusBadRequest, "traffic_period_id_invalid", "Traffic period ID invalid", "The traffic period ID is invalid.")
		return
	}
	writeJSON(w, http.StatusOK, period)
}

func optionalHTTPTime(w http.ResponseWriter, request *http.Request, raw, field string) (*time.Time, bool) {
	if raw == "" {
		return nil, true
	}
	value, err := time.Parse(time.RFC3339Nano, raw)
	if err != nil {
		writeProblem(w, request, http.StatusBadRequest, "time_invalid", "Time invalid", field+" must be an RFC3339 instant.")
		return nil, false
	}
	value = value.UTC()
	return &value, true
}

// SPDX-License-Identifier: GPL-3.0-or-later

package httpapi

import (
	"errors"
	"net/http"

	"github.com/rehuony/sing-box-panel/internal/sing-box-panel/fleet"
	"github.com/rehuony/sing-box-panel/internal/sing-box-panel/store"
	"github.com/rehuony/sing-box-panel/internal/sing-box-panel/subscription"
)

// networkView is the network with the fleet nodes that run a revision other
// than the one the panel would send them now.
type networkView struct {
	subscription.Network
	RestartRequired []string `json:"restart_required"`
}

func (handler *Handler) getNetwork(w http.ResponseWriter, request *http.Request) {
	if !handler.subscriptionReadRequest(w, request) {
		return
	}
	network, err := handler.services.Subscriptions.Network(request.Context())
	if err != nil {
		writeSubscriptionProblem(w, request, "network_read_failed", err)
		return
	}
	pending, err := handler.services.Configs.RestartRequired(request.Context())
	if err != nil {
		writeSubscriptionProblem(w, request, "network_read_failed", err)
		return
	}
	writeJSON(w, http.StatusOK, networkView{Network: network, RestartRequired: pending})
}

func (handler *Handler) updateNetworkInbound(w http.ResponseWriter, request *http.Request, nodeID string) {
	if !handler.subscriptionMutationRequest(w, request) {
		return
	}
	var input subscription.UpdateNetworkInboundRequest
	if !decodeStrictRequest(w, request, 4<<10, &input) {
		return
	}
	inbound, err := handler.services.Subscriptions.UpdateNetworkInbound(request.Context(), nodeID, input)
	if errors.Is(err, store.ErrNetworkInboundNotFound) {
		writeProblem(w, request, http.StatusNotFound, "network_inbound_not_found", "Network inbound not found", "No entry sends traffic to this node.")
		return
	}
	if err != nil {
		writeSubscriptionProblem(w, request, "network_inbound_update_failed", err)
		return
	}
	writeJSON(w, http.StatusOK, inbound)
}

// linkProbeView is a probe with its round trip in milliseconds.
type linkProbeView struct {
	fleet.LinkProbe
	RoundTripMS *float64 `json:"round_trip_ms,omitempty"`
}

func (handler *Handler) getNetworkProbes(w http.ResponseWriter, request *http.Request) {
	if !handler.subscriptionReadRequest(w, request) {
		return
	}
	items := []linkProbeView{}
	for _, probe := range handler.services.Fleet.Probes() {
		view := linkProbeView{LinkProbe: probe}
		if probe.RoundTrip != nil {
			view.RoundTripMS = new(float64(probe.RoundTrip.Microseconds()) / 1000)
		}
		items = append(items, view)
	}
	writeJSON(w, http.StatusOK, map[string]any{"items": items})
}

func (handler *Handler) getNetworkPlaces(w http.ResponseWriter, request *http.Request) {
	if !handler.subscriptionReadRequest(w, request) {
		return
	}
	places, err := handler.services.Subscriptions.NetworkPlaces(request.Context())
	if err != nil {
		writeSubscriptionProblem(w, request, "network_read_failed", err)
		return
	}
	writeJSON(w, http.StatusOK, places)
}

func (handler *Handler) traceNetwork(w http.ResponseWriter, request *http.Request) {
	query, ok := strictCoreQuery(w, request, "target")
	if !ok {
		return
	}
	trace, err := handler.services.Subscriptions.TraceNetwork(request.Context(), query.Get("target"))
	if err != nil {
		writeSubscriptionProblem(w, request, "network_trace_failed", err)
		return
	}
	writeJSON(w, http.StatusOK, trace)
}

// SPDX-License-Identifier: GPL-3.0-or-later

package httpapi

import (
	"context"
	"errors"
	"net/http"
	"slices"
	"strings"
	"time"

	"github.com/rehuony/sing-box-panel/internal/geo"
	"github.com/rehuony/sing-box-panel/internal/sing-box-panel/fleet"
	"github.com/rehuony/sing-box-panel/internal/sing-box-panel/store"
	"github.com/rehuony/sing-box-panel/internal/sing-box-panel/subscription"
)

type networkView struct {
	subscription.Network
	Syncing    bool              `json:"syncing"`
	SyncFailed bool              `json:"sync_failed"`
	Pending    map[string]string `json:"pending"`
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
	syncing, failed, pending := handler.services.NetworkStatus()
	writeJSON(w, http.StatusOK, networkView{Network: network, Syncing: syncing, SyncFailed: failed, Pending: pending})
}

func (handler *Handler) resumeNetwork(w http.ResponseWriter, request *http.Request, nodeID string) {
	if !handler.subscriptionMutationRequest(w, request) {
		return
	}
	if err := handler.services.Subscriptions.ResumeNetwork(request.Context(), nodeID); err != nil {
		if errors.Is(err, store.ErrNodeNotFound) {
			writeProblem(w, request, http.StatusNotFound, "node_not_found", "Node not found", "The requested node is no longer available.")
			return
		}
		writeSubscriptionProblem(w, request, "network_resume_failed", err)
		return
	}
	w.WriteHeader(http.StatusNoContent)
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
		writeProblem(w, request, http.StatusNotFound, "network_inbound_not_found", "Network inbound not found", "No node sends traffic to this node.")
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

// probeBucketView is a bucket with its round trip in milliseconds.
type probeBucketView struct {
	fleet.ProbeBucket
	RoundTripMS *float64 `json:"round_trip_ms,omitempty"`
}

func (handler *Handler) getNetworkProbeHistory(w http.ResponseWriter, request *http.Request) {
	query, ok := strictCoreQuery(w, request, "entry_node_id", "exit_id")
	if !ok {
		return
	}
	entry, exit := query.Get("entry_node_id"), query.Get("exit_id")
	if entry == "" || exit == "" {
		writeProblem(w, request, http.StatusBadRequest, "query_invalid", "Query invalid", "Name the entry and the exit.")
		return
	}
	items := []probeBucketView{}
	for _, bucket := range handler.services.Fleet.ProbeHistory(entry, exit) {
		view := probeBucketView{ProbeBucket: bucket}
		if bucket.RoundTrip != nil {
			view.RoundTripMS = new(float64(bucket.RoundTrip.Microseconds()) / 1000)
		}
		items = append(items, view)
	}
	writeJSON(w, http.StatusOK, map[string]any{"bucket_seconds": int(fleet.ProbeBucketSpan.Seconds()), "items": items})
}

// linkRouteView is one way of a link traced hop by hop: the node that traced
// it, the host it traced to, and where each hop that answered is.
type linkRouteView struct {
	NodeID  string         `json:"node_id"`
	Host    string         `json:"host"`
	Address string         `json:"address"`
	Place   *geo.Place     `json:"place,omitempty"`
	Geo     geo.Status     `json:"geo,omitzero"`
	Reached bool           `json:"reached"`
	Hops    []routeHopView `json:"hops"`
}

type routeHopView struct {
	fleet.RouteHop
	RoundTripMS *float64   `json:"round_trip_ms,omitempty"`
	Place       *geo.Place `json:"place,omitempty"`
}

func (handler *Handler) traceNetworkLink(w http.ResponseWriter, request *http.Request) {
	query, ok := strictCoreQuery(w, request, "entry_node_id", "exit_id", "direction")
	if !ok {
		return
	}
	entry, exit, direction := query.Get("entry_node_id"), query.Get("exit_id"), query.Get("direction")
	if entry == "" || exit == "" || (direction != "" && direction != "out" && direction != "back") {
		writeProblem(w, request, http.StatusBadRequest, "query_invalid", "Query invalid", "Name the entry and the exit, and a direction of out or back.")
		return
	}
	nodeID, host, err := handler.services.Subscriptions.LinkRoute(request.Context(), entry, exit, direction == "back")
	switch {
	case errors.Is(err, subscription.ErrLinkNotFound):
		writeProblem(w, request, http.StatusNotFound, "network_link_not_found", "Link not found", "This node sends no traffic to that node.")
		return
	case errors.Is(err, subscription.ErrLinkUntraced):
		writeProblem(w, request, http.StatusConflict, "network_link_untraced", "Link cannot be traced", err.Error())
		return
	case err != nil:
		writeSubscriptionProblem(w, request, "network_trace_failed", err)
		return
	}
	// Leave time to return the route even if IP.SB cannot locate all hops.
	lookup, cancel := context.WithTimeout(request.Context(), 12*time.Second)
	defer cancel()
	route, err := handler.services.Fleet.TraceRoute(lookup, nodeID, host)
	if err != nil {
		writeNodeProblem(w, request, "route_trace_failed", err)
		return
	}
	view := linkRouteView{NodeID: nodeID, Host: host, Address: route.Address, Reached: route.Reached, Hops: []routeHopView{}}
	addresses := []string{route.Address}
	for _, hop := range route.Hops {
		addresses = append(addresses, hop.Address)
	}
	locations, status := handler.services.Subscriptions.LocateAddresses(lookup, addresses)
	view.Geo = status
	view.Place = locations[route.Address]
	for _, hop := range route.Hops {
		hopView := routeHopView{RouteHop: hop, Place: locations[hop.Address]}
		if hop.RoundTrip != nil {
			hopView.RoundTripMS = new(float64(hop.RoundTrip.Microseconds()) / 1000)
		}
		view.Hops = append(view.Hops, hopView)
	}
	writeJSON(w, http.StatusOK, view)
}

func (handler *Handler) getNetworkPlaces(w http.ResponseWriter, request *http.Request) {
	query, ok := strictCoreQuery(w, request, "exits")
	if !ok {
		return
	}
	var exits []string
	if ids := query.Get("exits"); ids != "" {
		exits = strings.Split(ids, ",")
		if len(exits) > 128 || slices.Contains(exits, "") {
			writeProblem(w, request, http.StatusBadRequest, "query_invalid", "Query invalid", "Provide between 1 and 128 imported node IDs.")
			return
		}
	}
	places, err := handler.services.Subscriptions.NetworkPlaces(request.Context(), exits...)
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

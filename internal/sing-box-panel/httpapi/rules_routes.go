// SPDX-License-Identifier: GPL-3.0-or-later

package httpapi

import (
	"compress/gzip"
	"encoding/json"
	"errors"
	"net/http"
	"strings"

	"github.com/rehuony/sing-box-panel/internal/sing-box-panel/store"
	"github.com/rehuony/sing-box-panel/internal/sing-box-panel/subscription"
)

// maximumRulesRequestBytes carries the largest rule sets with their JSON
// envelope, and maximumRoutingRequestBytes the largest routing.
const (
	maximumRulesRequestBytes   = 8 << 20
	maximumRoutingRequestBytes = 2 << 20
)

func (handler *Handler) getRules(w http.ResponseWriter, request *http.Request) {
	if !handler.subscriptionReadRequest(w, request) {
		return
	}
	rules, err := handler.services.Subscriptions.Rules(request.Context())
	if err != nil {
		writeSubscriptionProblem(w, request, "rules_read_failed", err)
		return
	}
	writeSubscriptionResource(w, http.StatusOK, rules.UpdatedAt, rules)
}

func (handler *Handler) saveRules(w http.ResponseWriter, request *http.Request) {
	if !handler.subscriptionMutationRequest(w, request) {
		return
	}
	expected, ok := subscriptionIfMatch(w, request)
	if !ok {
		return
	}
	var input subscription.SaveRulesRequest
	if !decodeStrictRequest(w, request, maximumRulesRequestBytes, &input) {
		return
	}
	if input.Sets == nil {
		writeSubscriptionInvalid(w, request)
		return
	}
	input.ExpectedUpdatedAt = expected
	rules, err := handler.services.Subscriptions.SaveRules(request.Context(), input)
	if err != nil {
		writeSubscriptionProblem(w, request, "rules_save_failed", err)
		return
	}
	writeSubscriptionResource(w, http.StatusOK, rules.UpdatedAt, rules)
}

func (handler *Handler) matchRule(w http.ResponseWriter, request *http.Request) {
	query, ok := strictCoreQuery(w, request, "target")
	if !ok {
		return
	}
	match, err := handler.services.Subscriptions.MatchRule(request.Context(), query.Get("target"))
	if err != nil {
		writeSubscriptionProblem(w, request, "rules_match_failed", err)
		return
	}
	writeJSON(w, http.StatusOK, match)
}

func (handler *Handler) getRouting(w http.ResponseWriter, request *http.Request) {
	if !handler.subscriptionReadRequest(w, request) {
		return
	}
	routing, err := handler.services.Subscriptions.Routing(request.Context())
	if err != nil {
		writeSubscriptionProblem(w, request, "routing_read_failed", err)
		return
	}
	writeSubscriptionResource(w, http.StatusOK, routing.UpdatedAt, routing)
}

func (handler *Handler) saveRouting(w http.ResponseWriter, request *http.Request) {
	if !handler.subscriptionMutationRequest(w, request) {
		return
	}
	expected, ok := subscriptionIfMatch(w, request)
	if !ok {
		return
	}
	var input subscription.SaveRoutingRequest
	if !decodeStrictRequest(w, request, maximumRoutingRequestBytes, &input) {
		return
	}
	if input.Groups == nil || input.Tables == nil {
		writeSubscriptionInvalid(w, request)
		return
	}
	input.ExpectedUpdatedAt = expected
	routing, err := handler.services.Subscriptions.SaveRouting(request.Context(), input)
	if err != nil {
		writeSubscriptionProblem(w, request, "routing_save_failed", err)
		return
	}
	writeSubscriptionResource(w, http.StatusOK, routing.UpdatedAt, routing)
}

func (handler *Handler) getRuleListEntries(w http.ResponseWriter, request *http.Request) {
	query, ok := strictCoreQuery(w, request, "source")
	if !ok {
		return
	}
	entries, err := handler.services.Subscriptions.RuleListEntries(request.Context(), query.Get("source"))
	if errors.Is(err, store.ErrRuleListNotFound) {
		writeProblem(w, request, http.StatusNotFound, "rule_list_not_found", "Rule list not found", "No saved rule set names this list.")
		return
	}
	if err != nil {
		writeSubscriptionProblem(w, request, "rules_read_failed", err)
		return
	}
	// A list can hold hundreds of thousands of matches; a browser takes them compressed.
	if !acceptsGzip(request) {
		writeJSON(w, http.StatusOK, entries)
		return
	}
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.Header().Set("Cache-Control", "no-store")
	w.Header().Set("Content-Encoding", "gzip")
	w.Header().Add("Vary", "Accept-Encoding")
	w.WriteHeader(http.StatusOK)
	compressed := gzip.NewWriter(w)
	_ = json.NewEncoder(compressed).Encode(entries)
	_ = compressed.Close()
}

// acceptsGzip reports whether the request takes a gzip-encoded body.
func acceptsGzip(request *http.Request) bool {
	for _, field := range strings.Split(request.Header.Get("Accept-Encoding"), ",") {
		coding, parameters, _ := strings.Cut(strings.TrimSpace(field), ";")
		if strings.EqualFold(strings.TrimSpace(coding), "gzip") && strings.ReplaceAll(parameters, " ", "") != "q=0" {
			return true
		}
	}
	return false
}

// refreshRuleListsRequest names the remote lists to download now; none
// names them all.
type refreshRuleListsRequest struct {
	Sources []string `json:"sources"`
}

func (handler *Handler) refreshRuleLists(w http.ResponseWriter, request *http.Request) {
	if !handler.subscriptionMutationRequest(w, request) {
		return
	}
	var input refreshRuleListsRequest
	if !decodeStrictRequest(w, request, 64<<10, &input) {
		return
	}
	lists, err := handler.services.Subscriptions.RefreshRuleLists(request.Context(), input.Sources)
	if err != nil {
		writeSubscriptionProblem(w, request, "rules_refresh_failed", err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"lists": lists})
}

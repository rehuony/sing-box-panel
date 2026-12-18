// SPDX-License-Identifier: GPL-3.0-or-later

package httpapi

import (
	"net/http"

	"github.com/rehuony/sing-box-panel/internal/sing-box-panel/subscription"
)

// maximumRulesRequestBytes carries the largest rule list with its JSON
// envelope.
const maximumRulesRequestBytes = 8 << 20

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

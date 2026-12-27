// SPDX-License-Identifier: GPL-3.0-or-later

package httpapi

import (
	"net/http"

	"github.com/rehuony/sing-box-panel/internal/sing-box-panel/store"
	"github.com/rehuony/sing-box-panel/internal/sing-box-panel/subscription"
)

func (handler *Handler) getSubscriptionProfile(w http.ResponseWriter, request *http.Request) {
	if !handler.subscriptionReadRequest(w, request) {
		return
	}
	profile, err := handler.services.Subscriptions.SubscriptionProfile(request.Context())
	if err != nil {
		writeSubscriptionProblem(w, request, "subscription_profile_read_failed", err)
		return
	}
	writeSubscriptionResource(w, http.StatusOK, profile.UpdatedAt, profile)
}

func (handler *Handler) saveSubscriptionProfile(w http.ResponseWriter, request *http.Request) {
	if !handler.subscriptionMutationRequest(w, request) {
		return
	}
	expected, ok := subscriptionIfMatch(w, request)
	if !ok {
		return
	}
	var input subscription.SaveSubscriptionProfileRequest
	if !decodeStrictRequest(w, request, maximumSubscriptionRequestBytes, &input) {
		return
	}
	input.ExpectedUpdatedAt = expected
	profile, err := handler.services.Subscriptions.SaveSubscriptionProfile(request.Context(), input)
	if err != nil {
		writeSubscriptionProblem(w, request, "subscription_profile_save_failed", err)
		return
	}
	writeSubscriptionResource(w, http.StatusOK, profile.UpdatedAt, profile)
}

func (handler *Handler) previewSubscription(w http.ResponseWriter, request *http.Request) {
	query, ok := strictCoreQuery(w, request, "client")
	if !ok {
		return
	}
	preview, err := handler.services.Subscriptions.PreviewSubscription(request.Context(), store.SubscriptionFormat(query.Get("client")), handler.publicOrigin(request))
	if err != nil {
		writeSubscriptionProblem(w, request, "subscription_preview_failed", err)
		return
	}
	writeJSON(w, http.StatusOK, preview)
}

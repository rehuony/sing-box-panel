// SPDX-License-Identifier: GPL-3.0-or-later

package httpapi

import (
	"errors"
	"fmt"
	"net"
	"net/http"
	"net/netip"
	"net/url"
	"strconv"
	"strings"

	"github.com/rehuony/sing-box-panel/internal/sing-box-panel/store"
	"github.com/rehuony/sing-box-panel/internal/sing-box-panel/subscription"
)

// maximumSubscriptionRequestBytes bounds management requests other than
// source content and the rule list, without weakening the stricter
// per-field limits.
const maximumSubscriptionRequestBytes = (4 << 20) + (64 << 10)

func (handler *Handler) publicSubscription(w http.ResponseWriter, request *http.Request, path string) {
	if request.Method != http.MethodGet {
		methodNotAllowed(w, request)
		return
	}
	if handler.services.Subscriptions == nil {
		writePublicSubscriptionProblem(w, request, errPublicSubscriptionUnavailable)
		return
	}
	parts := strings.Split(strings.TrimPrefix(path, "/sub/"), "/")
	if len(parts) == 3 && parts[1] == "rules" {
		handler.publicRuleSet(w, request, parts[0], parts[2])
		return
	}
	query, ok := strictCoreQuery(w, request, "client")
	if !ok {
		return
	}
	if len(parts) != 1 || parts[0] == "" || len(parts[0]) > 512 {
		writePublicSubscriptionProblem(w, request, subscription.ErrPublicSubscriptionAccessDenied)
		return
	}
	result, err := handler.services.Subscriptions.PublicSubscription(request.Context(), subscription.PublicSubscriptionRequest{
		Token: parts[0], Client: query.Get("client"), UserAgent: request.UserAgent(), Origin: handler.publicOrigin(request),
	})
	if err != nil {
		writePublicSubscriptionProblem(w, request, err)
		return
	}
	etag := quoteETag(result.ETag)
	notModified := noneMatchHits(request.Header.Get("If-None-Match"), etag)
	bodyBytes := int64(len(result.Body))
	if notModified {
		bodyBytes = 0
	}
	if err := handler.services.Subscriptions.RecordPublicSubscriptionUse(request.Context(), result.TokenID, bodyBytes, clientAddress(request), result.Format); err != nil {
		writePublicSubscriptionProblem(w, request, err)
		return
	}
	w.Header().Set("ETag", etag)
	w.Header().Set("Cache-Control", "no-store")
	w.Header().Set("Subscription-Userinfo", subscriptionUserinfo(result.Traffic))
	w.Header().Set("Profile-Update-Interval", strconv.Itoa(result.UpdateHours))
	w.Header().Set("Content-Disposition", "attachment; filename*=UTF-8''"+url.PathEscape(result.Name))
	if notModified {
		w.WriteHeader(http.StatusNotModified)
		return
	}
	w.Header().Set("Content-Type", result.MediaType)
	w.WriteHeader(http.StatusOK)
	_, _ = w.Write(result.Body)
}

// publicRuleSet serves one rule set of a key without counting a download.
func (handler *Handler) publicRuleSet(w http.ResponseWriter, request *http.Request, token, file string) {
	if _, ok := strictCoreQuery(w, request); !ok {
		return
	}
	result, err := handler.services.Subscriptions.PublicRuleSet(request.Context(), token, file)
	if err != nil {
		writePublicSubscriptionProblem(w, request, err)
		return
	}
	etag := quoteETag(result.ETag)
	w.Header().Set("ETag", etag)
	w.Header().Set("Cache-Control", "no-store")
	if noneMatchHits(request.Header.Get("If-None-Match"), etag) {
		w.WriteHeader(http.StatusNotModified)
		return
	}
	w.Header().Set("Content-Type", result.MediaType)
	w.WriteHeader(http.StatusOK)
	_, _ = w.Write(result.Body)
}

// publicOrigin is the panel's public address with its base path: the
// external origin when one is set, else the address the request came to.
// Forwarded headers never count.
func (handler *Handler) publicOrigin(request *http.Request) string {
	origin := handler.settings.Server.ExternalOrigin
	if origin == "" {
		scheme := "http"
		if request.TLS != nil {
			scheme = "https"
		}
		origin = scheme + "://" + request.Host
	}
	return strings.TrimSuffix(origin, "/") + handler.settings.Server.BasePath
}

// clientAddress is where a download came from: the peer's address, or,
// when the peer is a reverse proxy on this host, the address it forwarded
// in X-Forwarded-For's last entry or X-Real-IP. It is recorded, never
// trusted.
func clientAddress(request *http.Request) string {
	host, _, err := net.SplitHostPort(request.RemoteAddr)
	if err != nil {
		host = request.RemoteAddr
	}
	peer, err := netip.ParseAddr(host)
	if err != nil {
		return ""
	}
	if peer.Unmap().IsLoopback() {
		forwarded := strings.Split(request.Header.Get("X-Forwarded-For"), ",")
		for _, candidate := range []string{strings.TrimSpace(forwarded[len(forwarded)-1]), strings.TrimSpace(request.Header.Get("X-Real-IP"))} {
			if address, err := netip.ParseAddr(candidate); err == nil {
				return address.Unmap().WithZone("").String()
			}
		}
	}
	return peer.Unmap().WithZone("").String()
}

// subscriptionUserinfo formats the Subscription-Userinfo header: byte counts,
// and the key's expiry in Unix seconds when it has one.
func subscriptionUserinfo(traffic subscription.PublicSubscriptionTraffic) string {
	value := fmt.Sprintf("upload=%d; download=%d; total=%d", traffic.UploadBytes, traffic.DownloadBytes, traffic.TotalBytes)
	if traffic.ExpiresAt != nil {
		value += fmt.Sprintf("; expire=%d", traffic.ExpiresAt.Unix())
	}
	return value
}

var errPublicSubscriptionUnavailable = errors.New("public subscription service unavailable")

func writePublicSubscriptionProblem(w http.ResponseWriter, request *http.Request, err error) {
	switch {
	case errors.Is(err, store.ErrNoAppliedBundle):
		writeProblem(w, request, http.StatusServiceUnavailable, "not_applied", "Subscription unavailable", "No applied subscription bundle is available.")
	case errors.Is(err, subscription.ErrPublicSubscriptionClientUnknown):
		writeProblem(w, request, http.StatusBadRequest, "subscription_client_unknown", "Client unknown", "Name the client with ?client=sing-box, mihomo or loon.")
	case errors.Is(err, subscription.ErrPublicSubscriptionAccessDenied):
		writeProblem(w, request, http.StatusNotFound, "subscription_not_found", "Subscription not found", "The requested subscription is unavailable.")
	default:
		writeProblem(w, request, http.StatusServiceUnavailable, "subscription_unavailable", "Subscription unavailable", "The subscription could not be served.")
	}
}

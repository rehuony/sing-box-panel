// SPDX-License-Identifier: GPL-3.0-or-later

package httpapi

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"maps"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/rehuony/sing-box-panel/internal/buildinfo"
	"github.com/rehuony/sing-box-panel/internal/sing-box-panel/app"
	"github.com/rehuony/sing-box-panel/internal/sing-box-panel/settings"
	"github.com/rehuony/sing-box-panel/internal/sing-box-panel/store"
	"github.com/rehuony/sing-box-panel/internal/sing-box-panel/subscription"
	"github.com/rehuony/sing-box-panel/internal/sing-box-panel/testutil"
)

func TestSubscriptionKeyHTTPStrictnessAndSecrets(t *testing.T) {
	_, _, handler := newSubscriptionHTTPServices(t, "")

	unauthenticated := httptest.NewRecorder()
	handler.ServeHTTP(unauthenticated, httptest.NewRequest(http.MethodGet, "/api/v1/subscription/tokens", nil))
	if unauthenticated.Code != http.StatusUnauthorized {
		t.Fatalf("unauthenticated status=%d body=%s", unauthenticated.Code, unauthenticated.Body.String())
	}
	for _, body := range []string{`{"label":"a","label":"b"}`, `{"label":"a","future":true}`, `{"label":"a","user_id":"u1"}`} {
		if refused := authenticatedRequest(t, handler, http.MethodPost, "/api/v1/subscription/tokens", body, ""); refused.Code != http.StatusUnprocessableEntity {
			t.Fatalf("create %s status=%d body=%s", body, refused.Code, refused.Body.String())
		}
	}
	if invalidQuery := authenticatedRequest(t, handler, http.MethodGet, "/api/v1/subscription/tokens?future=true", "", ""); invalidQuery.Code != http.StatusBadRequest {
		t.Fatalf("invalid query status=%d body=%s", invalidQuery.Code, invalidQuery.Body.String())
	}

	tokenResponse := authenticatedRequest(t, handler, http.MethodPost, "/api/v1/subscription/tokens", `{"label":"primary"}`, "")
	if tokenResponse.Code != http.StatusCreated {
		t.Fatalf("token create status=%d body=%s", tokenResponse.Code, tokenResponse.Body.String())
	}
	var token subscription.CreatedSubscriptionToken
	if err := json.Unmarshal(tokenResponse.Body.Bytes(), &token); err != nil {
		t.Fatal(err)
	}
	if token.Token == "" {
		t.Fatal("token plaintext missing from one-time create response")
	}
	secretPath := "/api/v1/subscription/tokens/" + token.Metadata.ID + "/secret"
	secret := authenticatedRequest(t, handler, http.MethodGet, secretPath, "", "")
	var revealed subscription.SubscriptionTokenSecret
	if secret.Code != http.StatusOK || secret.Header().Get("Cache-Control") != "no-store" {
		t.Fatalf("secret response status=%d cache=%q", secret.Code, secret.Header().Get("Cache-Control"))
	}
	if err := json.Unmarshal(secret.Body.Bytes(), &revealed); err != nil || revealed.Token != token.Token {
		t.Fatal("secret did not match issued token")
	}
	unauthorizedSecret := httptest.NewRecorder()
	request := httptest.NewRequest(http.MethodGet, secretPath, nil)
	request.Header.Set("Authorization", "Bearer "+token.Token)
	handler.ServeHTTP(unauthorizedSecret, request)
	if unauthorizedSecret.Code != http.StatusUnauthorized || bytes.Contains(unauthorizedSecret.Body.Bytes(), []byte(token.Token)) {
		t.Fatal("subscription token must not authorize secret reads")
	}
	metadata := authenticatedRequest(t, handler, http.MethodGet, "/api/v1/subscription/tokens/"+token.Metadata.ID, "", "")
	if metadata.Code != http.StatusOK || bytes.Contains(metadata.Body.Bytes(), []byte(token.Token)) {
		t.Fatal("ordinary token read leaked its secret")
	}
	tokens := authenticatedRequest(t, handler, http.MethodGet, "/api/v1/subscription/tokens", "", "")
	if tokens.Code != http.StatusOK || bytes.Contains(tokens.Body.Bytes(), []byte(token.Token)) {
		t.Fatalf("token list status=%d body=%s", tokens.Code, tokens.Body.String())
	}
	// Cookie-authenticated writes are covered by the same CSRF/Origin boundary.
	login := httptest.NewRequest(http.MethodPost, "/api/v1/auth/session", strings.NewReader(`{"email":"admin@example.com","password":"test-administrator-password"}`))
	login.Header.Set("Content-Type", "application/json")
	login.Header.Set("Origin", "http://example.com")
	loginResponse := httptest.NewRecorder()
	handler.ServeHTTP(loginResponse, login)
	cookies := loginResponse.Result().Cookies()
	withoutCSRF := httptest.NewRequest(http.MethodPost, "/api/v1/subscription/sources", strings.NewReader(`{"name":"blocked","kind":"file","filter":{"include":[],"exclude":[]},"content":"socks5://a.example:1080"}`))
	for _, cookie := range cookies {
		withoutCSRF.AddCookie(cookie)
	}
	withoutCSRFResponse := httptest.NewRecorder()
	handler.ServeHTTP(withoutCSRFResponse, withoutCSRF)
	if withoutCSRFResponse.Code != http.StatusForbidden {
		t.Fatalf("write without CSRF status=%d body=%s", withoutCSRFResponse.Code, withoutCSRFResponse.Body.String())
	}
}

func TestSubscriptionSourceAndKeyOrders(t *testing.T) {
	_, _, handler := newSubscriptionHTTPServices(t, "")
	for _, resource := range []struct {
		list, order, changed string
		create               func(name string) string
	}{
		{"/api/v1/subscription/sources", "/api/v1/subscription/source-order", "subscription_sources_changed", func(name string) string {
			body := `{"name":"` + name + `","kind":"file","filter":{"include":[],"exclude":[]},"content":"socks5://` + strings.ToLower(name) + `.example:1080#` + name + `"}`
			return createdID(t, authenticatedRequest(t, handler, http.MethodPost, "/api/v1/subscription/sources", body, ""), "id")
		}},
		{"/api/v1/subscription/tokens", "/api/v1/subscription/token-order", "subscription_tokens_changed", func(name string) string {
			return createdID(t, authenticatedRequest(t, handler, http.MethodPost, "/api/v1/subscription/tokens", `{"label":"`+name+`"}`, ""), "metadata", "id")
		}},
	} {
		t.Run(strings.TrimPrefix(resource.list, "/api/v1/subscription/"), func(t *testing.T) {
			list := func() ([]string, map[string]string) {
				t.Helper()
				response := authenticatedRequest(t, handler, http.MethodGet, resource.list, "", "")
				var body struct{ Items []json.RawMessage }
				if response.Code != http.StatusOK || json.Unmarshal(response.Body.Bytes(), &body) != nil {
					t.Fatalf("list status=%d body=%s", response.Code, response.Body.String())
				}
				ids, items := []string{}, map[string]string{}
				for _, raw := range body.Items {
					var item struct{ ID string }
					if err := json.Unmarshal(raw, &item); err != nil {
						t.Fatal(err)
					}
					ids, items[item.ID] = append(ids, item.ID), string(raw)
				}
				return ids, items
			}
			zeta, alpha := resource.create("Zeta"), resource.create("Alpha")
			// A new item joins the end of the order, not its place by name or time.
			created, before := list()
			if !slices.Equal(created, []string{zeta, alpha}) {
				t.Fatalf("order after creating = %v", created)
			}
			saved := authenticatedRequest(t, handler, http.MethodPut, resource.order, `{"ids":["`+alpha+`","`+zeta+`"]}`, "")
			reordered, after := list()
			if saved.Code != http.StatusNoContent || !slices.Equal(reordered, []string{alpha, zeta}) {
				t.Fatalf("save order status=%d body=%s order=%v", saved.Code, saved.Body.String(), reordered)
			}
			// Saving the order changes nothing else, updated_at included.
			if !maps.Equal(before, after) {
				t.Fatalf("items changed with their order: %v, %v", before, after)
			}
			// An order that misses an item, names an unknown one or repeats one is stale.
			for _, ids := range []string{`["` + alpha + `"]`, `["` + alpha + `","` + zeta + `","missing"]`, `["` + alpha + `","` + alpha + `"]`} {
				stale := authenticatedRequest(t, handler, http.MethodPut, resource.order, `{"ids":`+ids+`}`, "")
				if stale.Code != http.StatusConflict || !strings.Contains(stale.Body.String(), resource.changed) {
					t.Fatalf("stale order %s status=%d body=%s", ids, stale.Code, stale.Body.String())
				}
			}
			if missing := authenticatedRequest(t, handler, http.MethodPut, resource.order, `{}`, ""); missing.Code != http.StatusUnprocessableEntity {
				t.Fatalf("order without ids status=%d body=%s", missing.Code, missing.Body.String())
			}
		})
	}
}

// createdID reads the ID at path in a created resource's response.
func createdID(t *testing.T, response *httptest.ResponseRecorder, path ...string) string {
	t.Helper()
	var value any
	if response.Code != http.StatusCreated || json.Unmarshal(response.Body.Bytes(), &value) != nil {
		t.Fatalf("create status=%d body=%s", response.Code, response.Body.String())
	}
	for _, key := range path {
		object, _ := value.(map[string]any)
		value = object[key]
	}
	id, _ := value.(string)
	if id == "" {
		t.Fatalf("created response has no %v: %s", path, response.Body.String())
	}
	return id
}

func TestPublicSubscriptionHTTPLiveRulesClientsAndKeyLifecycle(t *testing.T) {
	ctx := context.Background()
	database, app, handler, publish := newSubscriptionPublicationHTTPFixture(t, "/panel")
	created, err := app.Subscriptions.CreateSubscriptionToken(ctx, subscription.CreateSubscriptionTokenRequest{Label: "primary"})
	if err != nil {
		t.Fatal(err)
	}
	publicPath := "/panel/sub/" + created.Token + "?client=sing-box"
	beforeApply := publicSubscriptionRequest(handler, publicPath)
	if beforeApply.Code != http.StatusServiceUnavailable || !strings.Contains(beforeApply.Body.String(), `"code":"not_applied"`) ||
		strings.Contains(beforeApply.Body.String(), created.Token) {
		t.Fatalf("before apply status=%d body=%s", beforeApply.Code, beforeApply.Body.String())
	}

	published := publish()
	served := publicSubscriptionRequest(handler, publicPath)
	if got := served.Header().Get("Subscription-Userinfo"); got != "upload=0; download=0; total=0" {
		t.Fatalf("subscription traffic header = %q", got)
	}
	if served.Code != http.StatusOK || served.Header().Get("Content-Type") != "application/json" ||
		!strings.Contains(served.Body.String(), "publish.example") || served.Header().Get("Cache-Control") != "no-store" ||
		served.Header().Get("ETag") == "" || served.Header().Get("Profile-Update-Interval") != "24" ||
		served.Header().Get("Content-Disposition") != "attachment; filename*=UTF-8''sing-box-panel" {
		t.Fatalf("served status=%d headers=%v body=%s", served.Code, served.Header(), served.Body.String())
	}
	notModified := publicSubscriptionConditionalRequest(handler, publicPath, served.Header().Get("ETag"))
	if notModified.Code != http.StatusNotModified || notModified.Body.Len() != 0 ||
		notModified.Header().Get("ETag") != served.Header().Get("ETag") || notModified.Header().Get("Subscription-Userinfo") == "" {
		t.Fatalf("not modified status=%d etag=%q body=%s", notModified.Code, notModified.Header().Get("ETag"), notModified.Body.String())
	}
	usage, err := app.Subscriptions.SubscriptionToken(ctx, created.Metadata.ID)
	if err != nil || usage.SuccessfulRequestCount != 2 || usage.BodyResponseCount != 1 ||
		usage.BytesServed != int64(served.Body.Len()) || usage.LastUsedAt == nil || usage.LastAddress != "192.0.2.1" || usage.LastClient != "sing-box" {
		t.Fatalf("token usage=%+v err=%v", usage, err)
	}
	// A reverse proxy on this host forwards the client's address; another peer's header is not taken.
	for _, peer := range []struct{ remote, want string }{{"127.0.0.1:4000", "198.51.100.9"}, {"203.0.113.7:4000", "203.0.113.7"}} {
		request := httptest.NewRequest(http.MethodGet, "/panel/sub/"+created.Token, nil)
		request.RemoteAddr = peer.remote
		request.Header.Set("User-Agent", "clash.meta/1.19.0")
		request.Header.Set("X-Forwarded-For", "203.0.113.5, 198.51.100.9")
		response := httptest.NewRecorder()
		handler.ServeHTTP(response, request)
		usage, err := app.Subscriptions.SubscriptionToken(ctx, created.Metadata.ID)
		if response.Code != http.StatusOK || response.Header().Get("Content-Type") != "application/yaml; charset=utf-8" ||
			err != nil || usage.LastAddress != peer.want || usage.LastClient != "mihomo" {
			t.Fatalf("from %s: status=%d usage=%+v err=%v", peer.remote, response.Code, usage, err)
		}
	}
	for _, target := range []string{
		"/panel/sub/" + created.Token + "/extra",
		"/panel/sub/" + created.Token + "?client=sing-box&unexpected=true",
		"/panel/sub/" + created.Token,
		"/panel/sub/" + created.Token + "?client=surge",
	} {
		response := publicSubscriptionRequest(handler, target)
		if response.Code != http.StatusNotFound && response.Code != http.StatusBadRequest {
			t.Fatalf("strict public path %q status=%d body=%s", target, response.Code, response.Body.String())
		}
		if strings.Contains(response.Body.String(), created.Token) {
			t.Fatalf("strict public path leaked token %q body=%s", target, response.Body.String())
		}
	}

	// The rules are read live, and a rule set naming a list is a file the
	// key downloads without counting a download.
	rules := saveRules(t, app, []subscription.RuleSet{{Name: "Media", Icon: "film",
		Lines: []subscription.RuleLine{{Kind: subscription.LineDomain, Value: "media.example"}, {Kind: subscription.LineList, Value: "geosite:netflix"}}}})
	ruleFile := "/panel/sub/" + created.Token + "/rules/" + rules.Sets[0].ID
	for _, suffix := range []string{".list", ".json"} {
		if response := publicSubscriptionRequest(handler, ruleFile+suffix); response.Code != http.StatusServiceUnavailable {
			t.Fatalf("incomplete rules returned %d", response.Code)
		}
	}
	if _, err := database.SaveRuleListContent(ctx, "geosite:netflix", []byte("DOMAIN,stream.example\n"), 1, time.Now(), time.Now().Add(time.Hour)); err != nil {
		t.Fatal(err)
	}
	routeClient(t, app, []subscription.RoutingLine{{Target: subscription.TargetDirect, Sets: []string{rules.Sets[0].ID}}}, published)
	live := publicSubscriptionRequest(handler, publicPath)
	if live.Code != http.StatusOK || bytes.Equal(live.Body.Bytes(), served.Body.Bytes()) || !strings.Contains(live.Body.String(), "http://example.com"+ruleFile+".json") {
		t.Fatalf("live rules were not applied: status=%d body=%s", live.Code, live.Body.String())
	}
	before, err := app.Subscriptions.SubscriptionToken(ctx, created.Metadata.ID)
	if err != nil {
		t.Fatal(err)
	}
	list := publicSubscriptionRequest(handler, ruleFile+".list")
	if list.Code != http.StatusOK || list.Body.String() != "DOMAIN,media.example\nDOMAIN,stream.example\n" || list.Header().Get("Content-Type") != "text/plain; charset=utf-8" {
		t.Fatalf("rule file status=%d body=%q", list.Code, list.Body.String())
	}
	if after, err := app.Subscriptions.SubscriptionToken(ctx, created.Metadata.ID); err != nil || after.SuccessfulRequestCount != before.SuccessfulRequestCount {
		t.Fatalf("a rule file counted as a download: %+v, %v", after, err)
	}

	rotationResponse := authenticatedRequest(t, handler, http.MethodPost,
		"/panel/api/v1/subscription/tokens/"+created.Metadata.ID+"/rotate", `{}`, "")
	if rotationResponse.Code != http.StatusCreated {
		t.Fatalf("rotate status=%d body=%s", rotationResponse.Code, rotationResponse.Body.String())
	}
	var rotation subscription.SubscriptionTokenRotation
	if err := json.Unmarshal(rotationResponse.Body.Bytes(), &rotation); err != nil {
		t.Fatal(err)
	}
	oldAfterRotate := publicSubscriptionRequest(handler, publicPath)
	unknown := publicSubscriptionRequest(handler, "/panel/sub/unknown-public-token?client=sing-box")
	if oldAfterRotate.Code != http.StatusNotFound || unknown.Code != http.StatusNotFound ||
		!sameSafePublicProblem(oldAfterRotate.Body.Bytes(), unknown.Body.Bytes()) ||
		bytes.Contains(oldAfterRotate.Body.Bytes(), []byte(created.Token)) {
		t.Fatalf("old=%s unknown=%s", oldAfterRotate.Body.String(), unknown.Body.String())
	}
	if oldFile := publicSubscriptionRequest(handler, ruleFile+".json"); oldFile.Code != http.StatusNotFound {
		t.Fatalf("a rotated key read a rule file: %d", oldFile.Code)
	}
	newToken := publicSubscriptionRequest(handler, "/panel/sub/"+rotation.Token+"?client=sing-box")
	if newToken.Code != http.StatusOK {
		t.Fatalf("replacement token status=%d body=%s", newToken.Code, newToken.Body.String())
	}
	revokedResponse := authenticatedRequest(t, handler, http.MethodPost,
		"/panel/api/v1/subscription/tokens/"+rotation.Created.ID+"/revoke", "", "")
	if revokedResponse.Code != http.StatusOK {
		t.Fatalf("revoke status=%d body=%s", revokedResponse.Code, revokedResponse.Body.String())
	}
	revoked := publicSubscriptionRequest(handler, "/panel/sub/"+rotation.Token+"?client=sing-box")
	if revoked.Code != http.StatusNotFound || !sameSafePublicProblem(revoked.Body.Bytes(), unknown.Body.Bytes()) ||
		bytes.Contains(revoked.Body.Bytes(), []byte(rotation.Token)) {
		t.Fatalf("revoked=%s unknown=%s", revoked.Body.String(), unknown.Body.String())
	}

	const expiredPlaintext = "expired-public-token"
	expiredDigest := sha256.Sum256([]byte(expiredPlaintext))
	expiresAt := time.Now().UTC().Add(-time.Minute)
	if _, err := database.CreateSubscriptionToken(ctx, store.SubscriptionToken{
		ID: "token_http_expired", Label: "expired", Enabled: true,
		TokenSHA256: hex.EncodeToString(expiredDigest[:]),
		ExpiresAt:   &expiresAt, CreatedAt: expiresAt.Add(-time.Hour),
	}); err != nil {
		t.Fatal(err)
	}
	expired := publicSubscriptionRequest(handler, "/panel/sub/"+expiredPlaintext+"?client=sing-box")
	if expired.Code != http.StatusNotFound || !sameSafePublicProblem(expired.Body.Bytes(), unknown.Body.Bytes()) ||
		bytes.Contains(expired.Body.Bytes(), []byte(expiredPlaintext)) {
		t.Fatalf("expired=%s unknown=%s", expired.Body.String(), unknown.Body.String())
	}

	outsideBase := publicSubscriptionRequest(handler, "/sub/"+rotation.Token+"?client=sing-box")
	if outsideBase.Code != http.StatusNotFound {
		t.Fatalf("outside base path status=%d body=%s", outsideBase.Code, outsideBase.Body.String())
	}
}

func newSubscriptionHTTPServices(t *testing.T, basePath string) (*store.Store, app.Services, *Handler) {
	t.Helper()
	ctx := context.Background()
	database, err := store.Open(ctx, filepath.Join(t.TempDir(), "panel.db"))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = database.Close() })
	value := settings.Defaults()
	value.DataDir = t.TempDir()
	value.Auth.Email = testutil.AdminEmail
	value.Auth.PasswordHash = testutil.PasswordHash
	value.Server.BasePath = basePath
	if err := value.Validate(); err != nil {
		t.Fatal(err)
	}
	value = settingsFileFixture(t, value)
	app := newTestServices(t, database, value)
	handler := newTestHandler(t, HandlerOptions{
		Settings: value, Build: buildinfo.Info{Version: "test"}, Services: app,
	})
	return database, app, handler
}

// newSubscriptionPublicationHTTPFixture returns publish, which adds a node
// the subscription publishes and returns its pool ID; until then the panel
// has nothing to publish.
func newSubscriptionPublicationHTTPFixture(t *testing.T, basePath string) (*store.Store, app.Services, *Handler, func() string) {
	t.Helper()
	database, services, handler := newSubscriptionHTTPServices(t, basePath)
	// publish adds a node the client sends everything to.
	publish := func() string {
		t.Helper()
		node := createSourceNodes(t, services, "publish", "ss://YWVzLTI1Ni1nY206c2VjcmV0@publish.example:443#publish\n")[0]
		routeClient(t, services, nil, node)
		return node
	}
	return database, services, handler, publish
}

func publicSubscriptionRequest(handler http.Handler, target string) *httptest.ResponseRecorder {
	request := httptest.NewRequest(http.MethodGet, target, nil)
	response := httptest.NewRecorder()
	handler.ServeHTTP(response, request)
	return response
}

func publicSubscriptionConditionalRequest(handler http.Handler, target string, etag string) *httptest.ResponseRecorder {
	request := httptest.NewRequest(http.MethodGet, target, nil)
	request.Header.Set("If-None-Match", etag)
	response := httptest.NewRecorder()
	handler.ServeHTTP(response, request)
	return response
}

func sameSafePublicProblem(left, right []byte) bool {
	var leftProblem, rightProblem Problem
	if json.Unmarshal(left, &leftProblem) != nil || json.Unmarshal(right, &rightProblem) != nil {
		return false
	}
	leftProblem.RequestID = ""
	rightProblem.RequestID = ""
	leftEncoded, _ := json.Marshal(leftProblem)
	rightEncoded, _ := json.Marshal(rightProblem)
	return bytes.Equal(leftEncoded, rightEncoded)
}

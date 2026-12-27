// SPDX-License-Identifier: GPL-3.0-or-later

package httpapi

import (
	"bytes"
	"encoding/json"
	"net/http"
	"strings"
	"testing"

	"github.com/rehuony/sing-box-panel/internal/sing-box-panel/app"
	"github.com/rehuony/sing-box-panel/internal/sing-box-panel/store"
	"github.com/rehuony/sing-box-panel/internal/sing-box-panel/subscription"
)

// createSourceNodes adds a file source and returns the pool IDs of its nodes.
func createSourceNodes(t *testing.T, services app.Services, name, content string) []string {
	t.Helper()
	ctx := t.Context()
	source, err := services.Subscriptions.CreateSubscriptionSource(ctx, subscription.CreateSubscriptionSourceRequest{
		Name: name, Kind: store.SubscriptionSourceFile, Filter: &subscription.SourceFilter{}, Content: &content,
	})
	if err != nil {
		t.Fatal(err)
	}
	pool, err := services.Subscriptions.SubscriptionNodes(ctx)
	if err != nil {
		t.Fatal(err)
	}
	ids := []string{}
	for _, node := range pool.Items {
		if node.Origin.SourceID == source.ID {
			ids = append(ids, node.ID)
		}
	}
	return ids
}

// saveRules replaces the rule sets.
func saveRules(t *testing.T, services app.Services, sets []subscription.RuleSet) subscription.Rules {
	t.Helper()
	current, err := services.Subscriptions.Rules(t.Context())
	if err != nil {
		t.Fatal(err)
	}
	saved, err := services.Subscriptions.SaveRules(t.Context(), subscription.SaveRulesRequest{Sets: sets, ExpectedUpdatedAt: current.UpdatedAt})
	if err != nil {
		t.Fatal(err)
	}
	return saved
}

// routeClient replaces the routing with the client's table alone: lines,
// then the rest to rest.
func routeClient(t *testing.T, services app.Services, lines []subscription.RoutingLine, rest string) {
	t.Helper()
	current, err := services.Subscriptions.Routing(t.Context())
	if err != nil {
		t.Fatal(err)
	}
	if lines == nil {
		lines = []subscription.RoutingLine{}
	}
	if _, err := services.Subscriptions.SaveRouting(t.Context(), subscription.SaveRoutingRequest{Groups: []subscription.RoutingGroup{},
		Tables: []subscription.RoutingTable{{Unit: subscription.UnitClient, Lines: lines, Rest: rest}}, ExpectedUpdatedAt: current.UpdatedAt}); err != nil {
		t.Fatal(err)
	}
}

func TestRulesRoutingAndProfileHTTPStrictnessAndCAS(t *testing.T) {
	_, services, handler := newSubscriptionHTTPServices(t, "")
	node := createSourceNodes(t, services, "nodes", "socks5://a.example:1080#A\n")[0]
	for _, resource := range []struct {
		path, body, unknown string
	}{
		{"/api/v1/rules", `{"sets":[{"name":"AI","icon":"sparkles","lines":[{"kind":"domain_suffix","value":".OpenAI.com"},{"kind":"list","value":"geosite:openai"}]}]}`,
			`{"sets":[],"future":true}`},
		{"/api/v1/routing", `{"groups":[],"tables":[{"unit":"client","lines":[],"rest":"` + node + `"}]}`, `{"groups":[],"tables":[],"future":true}`},
		{"/api/v1/subscription/profile", `{"name":"Home","update_hours":12,"direct_dns":"dnspod","lan_direct":true,"block_stun":false}`,
			`{"name":"Home","update_hours":12,"direct_dns":"dnspod","lan_direct":true,"block_stun":false,"future":1}`},
	} {
		t.Run(resource.path, func(t *testing.T) {
			read := authenticatedRequest(t, handler, http.MethodGet, resource.path, "", "")
			if read.Code != http.StatusOK || read.Header().Get("ETag") == "" {
				t.Fatalf("read status=%d body=%s", read.Code, read.Body.String())
			}
			etag := read.Header().Get("ETag")
			if missing := authenticatedRequest(t, handler, http.MethodPut, resource.path, resource.body, ""); missing.Code != http.StatusPreconditionRequired {
				t.Fatalf("missing If-Match status=%d body=%s", missing.Code, missing.Body.String())
			}
			if unknown := authenticatedRequest(t, handler, http.MethodPut, resource.path, resource.unknown, etag); unknown.Code != http.StatusUnprocessableEntity {
				t.Fatalf("unknown field status=%d body=%s", unknown.Code, unknown.Body.String())
			}
			saved := authenticatedRequest(t, handler, http.MethodPut, resource.path, resource.body, etag)
			if saved.Code != http.StatusOK || saved.Header().Get("ETag") == etag {
				t.Fatalf("save status=%d body=%s", saved.Code, saved.Body.String())
			}
			if stale := authenticatedRequest(t, handler, http.MethodPut, resource.path, resource.body, etag); stale.Code != http.StatusPreconditionFailed {
				t.Fatalf("stale status=%d body=%s", stale.Code, stale.Body.String())
			}
		})
	}
	rules, err := services.Subscriptions.Rules(t.Context())
	if err != nil || len(rules.Sets) != 1 || rules.Sets[0].Lines[0].Value != "openai.com" || len(rules.Lists) != 1 || rules.Lists[0].Source != "geosite:openai" {
		t.Fatalf("saved rules = %+v, %v", rules, err)
	}
	invalid := authenticatedRequest(t, handler, http.MethodPut, "/api/v1/rules",
		`{"sets":[{"name":"Bad","icon":"layers","lines":[{"kind":"domain","value":"a,b"}]}]}`,
		subscriptionETag(rules.UpdatedAt))
	if invalid.Code != http.StatusUnprocessableEntity || !strings.Contains(invalid.Body.String(), `"sets[0].lines[0].value":"invalid_domain"`) {
		t.Fatalf("invalid line status=%d body=%s", invalid.Code, invalid.Body.String())
	}
	routing, err := services.Subscriptions.Routing(t.Context())
	if err != nil || routing.Tables[0].Rest != node {
		t.Fatalf("saved routing = %+v, %v", routing, err)
	}
	missingNode := authenticatedRequest(t, handler, http.MethodPut, "/api/v1/routing",
		`{"groups":[],"tables":[{"unit":"client","lines":[],"rest":"sn_missing"}]}`, subscriptionETag(routing.UpdatedAt))
	if missingNode.Code != http.StatusUnprocessableEntity || !strings.Contains(missingNode.Body.String(), `"tables[0].rest":"unknown_target"`) {
		t.Fatalf("missing node status=%d body=%s", missingNode.Code, missingNode.Body.String())
	}
	match := authenticatedRequest(t, handler, http.MethodGet, "/api/v1/rules/match?target=chat.openai.com", "", "")
	if match.Code != http.StatusOK || !strings.Contains(match.Body.String(), `"set_id":"`+rules.Sets[0].ID+`"`) {
		t.Fatalf("match status=%d body=%s", match.Code, match.Body.String())
	}
	if rest := authenticatedRequest(t, handler, http.MethodGet, "/api/v1/rules/match?target=192.0.2.1", "", ""); rest.Code != http.StatusOK ||
		strings.Contains(rest.Body.String(), "set_id") {
		t.Fatalf("rest match status=%d body=%s", rest.Code, rest.Body.String())
	}
}

func TestSubscriptionProfileChoicesReachClientDownloads(t *testing.T) {
	_, services, handler := newSubscriptionHTTPServices(t, "")
	node := createSourceNodes(t, services, "nodes", "socks5://a.example:1080#A\n")[0]
	routeClient(t, services, nil, node)
	key, err := services.Subscriptions.CreateSubscriptionToken(t.Context(), subscription.CreateSubscriptionTokenRequest{Label: "Shared"})
	if err != nil {
		t.Fatal(err)
	}
	const path = "/api/v1/subscription/profile"
	for _, choice := range []struct{ hours, dns, primary, secondary string }{
		{"1", "cloudflare", "1.1.1.1", "1.0.0.1"},
		{"3", "google", "8.8.8.8", "8.8.4.4"},
		{"48", "cloudflare", "1.1.1.1", "1.0.0.1"},
	} {
		read := authenticatedRequest(t, handler, http.MethodGet, path, "", "")
		body := `{"name":"Home","update_hours":` + choice.hours + `,"direct_dns":"` + choice.dns + `","lan_direct":true,"block_stun":false}`
		saved := authenticatedRequest(t, handler, http.MethodPut, path, body, read.Header().Get("ETag"))
		if saved.Code != http.StatusOK {
			t.Fatalf("save %s: %d %s", body, saved.Code, saved.Body.String())
		}
		for client, want := range map[string]string{
			"sing-box": `"server": "` + choice.primary + `"`,
			"mihomo":   "direct-nameserver:\n    - https://" + choice.primary + "/dns-query\n    - https://" + choice.secondary + "/dns-query",
			"loon":     "dns-server = " + choice.primary + "," + choice.secondary,
		} {
			res := publicSubscriptionRequest(handler, "/sub/"+key.Token+"?client="+client)
			if res.Code != http.StatusOK || res.Header().Get("Profile-Update-Interval") != choice.hours || !strings.Contains(res.Body.String(), want) {
				t.Errorf("%s did not receive %s hours and %s DNS: status %d, interval %q", client, choice.hours, choice.dns, res.Code, res.Header().Get("Profile-Update-Interval"))
			}
		}
	}
}

// TestPreviewMatchesDeliveryForLoon previews what a key downloads, names
// the node a client cannot take, and keeps it out of the public response.
func TestPreviewMatchesDeliveryForLoon(t *testing.T) {
	ctx := t.Context()
	_, services, handler := newSubscriptionHTTPServices(t, "")
	ids := createSourceNodes(t, services, "nodes", `{"outbounds":[{"type":"anytls","tag":"AnyTLS good","server":"good.example","server_port":443,"password":"good-secret","tls":{"enabled":true,"alpn":["h2","http/1.1"]}},
		{"type":"anytls","tag":"AnyTLS unsupported","server":"private.example","server_port":443,"password":"private-secret","tls":{"enabled":true,"fragment":true}}]}`)
	bad := ids[1]
	current, err := services.Subscriptions.Routing(ctx)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := services.Subscriptions.SaveRouting(ctx, subscription.SaveRoutingRequest{
		Groups: []subscription.RoutingGroup{{ID: "group_entry", Name: "入口", Kind: subscription.GroupImported, Mode: subscription.GroupSelect, Members: ids}},
		Tables: []subscription.RoutingTable{{Unit: subscription.UnitClient, Lines: []subscription.RoutingLine{}, Rest: "group_entry"}}, ExpectedUpdatedAt: current.UpdatedAt,
	}); err != nil {
		t.Fatal(err)
	}
	response := authenticatedRequest(t, handler, http.MethodGet, "/api/v1/subscription/preview?client=loon", "", "")
	var preview subscription.SubscriptionPreview
	if response.Code != http.StatusOK || json.Unmarshal(response.Body.Bytes(), &preview) != nil {
		t.Fatalf("preview status=%d body=%s", response.Code, response.Body.String())
	}
	if preview.NodeCount != 1 || len(preview.Diagnostics) != 1 {
		t.Fatalf("preview = %+v", preview)
	}
	issue := preview.Diagnostics[0]
	if issue.NodeID != bad || issue.NodeName != "AnyTLS unsupported" || issue.NodeType != "anytls" || issue.FieldPath != "outbounds[1].tls.fragment" || issue.Reason != "unsupported_tls_option" {
		t.Fatalf("wrong preview diagnostic: %+v", issue)
	}
	if unknown := authenticatedRequest(t, handler, http.MethodGet, "/api/v1/subscription/preview?client=surge", "", ""); unknown.Code != http.StatusUnprocessableEntity {
		t.Fatalf("unknown client status=%d body=%s", unknown.Code, unknown.Body.String())
	}
	key, err := services.Subscriptions.CreateSubscriptionToken(ctx, subscription.CreateSubscriptionTokenRequest{Label: "Loon"})
	if err != nil {
		t.Fatal(err)
	}
	public := publicSubscriptionRequest(handler, "/sub/"+key.Token+"?client=loon")
	if public.Code != http.StatusOK || !bytes.Equal(public.Body.Bytes(), []byte(strings.ReplaceAll(preview.Content, "/sub/KEY/", "/sub/"+key.Token+"/"))) {
		t.Fatalf("preview and delivery differ: %d\n%s", public.Code, public.Body.String())
	}
	for _, expected := range []string{`alpn="h2,http/1.1"`, "入口 = select,AnyTLS good", "FINAL,入口"} {
		if !strings.Contains(public.Body.String(), expected) {
			t.Fatalf("missing generated behavior %q:\n%s", expected, public.Body.String())
		}
	}
	for _, value := range []string{bad, "AnyTLS unsupported", "private.example", "private-secret"} {
		if strings.Contains(public.Body.String(), value) {
			t.Fatal("omitted node leaked into public response")
		}
	}
}

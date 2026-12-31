// SPDX-License-Identifier: GPL-3.0-or-later

package subscription

import (
	"context"
	"net/http"
	"net/http/httptest"
	"sync/atomic"
	"testing"
	"time"

	"github.com/rehuony/sing-box-panel/internal/sing-box-panel/settings"
)

func TestRuleListDownloadsAfterSaveAndRefreshAll(t *testing.T) {
	db, app := newPoolTestApplication(t)
	value := settings.Defaults()
	value.Subscription.PrivateSourceCIDRs = []string{"127.0.0.1/32"}
	app.useSettings(testSettings(db, "", value))

	var slow, fast atomic.Int32
	started := make(chan struct{})
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/a-slow":
			// The first list in the queue must not block the second.
			slow.Add(1)
			select {
			case <-started:
			case <-r.Context().Done():
				return
			}
		case "/b-fast":
			if fast.Add(1) > 1 {
				w.WriteHeader(http.StatusBadGateway)
				return
			}
			close(started)
		}
		_, _ = w.Write([]byte("DOMAIN,first.example\n"))
	}))
	t.Cleanup(server.Close)

	ctx, cancel := context.WithTimeout(t.Context(), 3*time.Second)
	defer cancel()
	current, err := app.Rules(ctx)
	if err != nil {
		t.Fatal(err)
	}
	shared := RuleLine{LineList, server.URL + "/a-slow"}
	other := RuleLine{LineList, server.URL + "/b-fast"}
	if _, err := app.SaveRules(ctx, SaveRulesRequest{ExpectedUpdatedAt: current.UpdatedAt, Sets: []RuleSet{
		{Name: "First", Icon: "layers", Lines: []RuleLine{shared}},
		{Name: "Second", Icon: "layers", Lines: []RuleLine{shared, other}},
	}}); err != nil {
		t.Fatal(err)
	}
	select {
	case <-app.RuleListRefreshRequests():
	default:
		t.Fatal("saving new lists did not request a download")
	}
	// The requested pass downloads each source once. Nothing is due on the next pass.
	for range 2 {
		if err := app.RefreshDueRuleLists(ctx); err != nil {
			t.Fatal(err)
		}
	}
	if slow.Load() != 1 || fast.Load() != 1 {
		t.Fatalf("automatic requests: slow=%d fast=%d", slow.Load(), fast.Load())
	}

	lists, err := app.RefreshRuleLists(ctx, nil)
	if err != nil {
		t.Fatal(err)
	}
	if slow.Load() != 2 || fast.Load() != 2 || len(lists) != 2 || lists[0].EntryCount != 1 ||
		lists[1].LastError != "http_status_502" || lists[1].EntryCount != 1 {
		t.Fatalf("refresh all: slow=%d fast=%d lists=%+v", slow.Load(), fast.Load(), lists)
	}
}

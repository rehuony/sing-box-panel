// SPDX-License-Identifier: GPL-3.0-or-later

package store

import (
	"encoding/json"
	"errors"
	"testing"
	"time"
)

// TestRulesAndRoutingSaveAtTheirVersion replaces the rule sets and the
// routing only at the version read, and keeps the remote lists the sets name.
func TestRulesAndRoutingSaveAtTheirVersion(t *testing.T) {
	ctx := testContext(t)
	db := openTestStore(t, ctx)
	now := time.Date(2026, time.December, 21, 8, 0, 0, 0, time.UTC)
	current, err := db.Rules(ctx)
	if err != nil || len(current.Sets) != 0 {
		t.Fatalf("initial rules = %+v, %v", current, err)
	}
	wanted := Rules{Sets: []RuleSet{{ID: "streaming", Name: "Streaming", Icon: "film", Lines: json.RawMessage(`[]`)}}}
	saved, err := db.ReplaceRules(ctx, wanted, current.UpdatedAt, []string{"geosite:netflix"}, now)
	if err != nil || len(saved.Sets) != 1 || !saved.UpdatedAt.After(current.UpdatedAt) {
		t.Fatalf("saved = %+v, %v", saved, err)
	}
	if _, err := db.ReplaceRules(ctx, wanted, current.UpdatedAt, nil, now); !errors.Is(err, ErrSubscriptionConflict) {
		t.Fatalf("stale save: %v", err)
	}
	if lists, err := db.RuleListStatuses(ctx); err != nil || len(lists) != 1 || lists[0].Source != "geosite:netflix" || lists[0].FetchedAt != nil {
		t.Fatalf("lists = %+v, %v", lists, err)
	}
	if _, err := db.ReplaceRules(ctx, Rules{}, saved.UpdatedAt, nil, now); err != nil {
		t.Fatal(err)
	}
	if lists, err := db.RuleListStatuses(ctx); err != nil || len(lists) != 0 {
		t.Fatalf("dropped list kept: %+v, %v", lists, err)
	}

	routing, err := db.Routing(ctx)
	if err != nil {
		t.Fatal(err)
	}
	document := json.RawMessage(`{"groups":[],"tables":[{"unit":"client","lines":[],"rest":"reject"}]}`)
	replaced, err := db.ReplaceRouting(ctx, document, nil, routing.UpdatedAt, now, nil)
	if err != nil || string(replaced.Document) != string(document) {
		t.Fatalf("routing = %s, %v", replaced.Document, err)
	}
	if _, err := db.ReplaceRouting(ctx, document, nil, routing.UpdatedAt, now, nil); !errors.Is(err, ErrSubscriptionConflict) {
		t.Fatalf("stale routing save: %v", err)
	}
}

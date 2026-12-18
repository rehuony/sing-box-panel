// SPDX-License-Identifier: GPL-3.0-or-later

package store

import (
	"encoding/json"
	"errors"
	"testing"
	"time"
)

// TestRulesFollowTheFleetAndThePool saves rules that name fleet nodes and
// imported nodes, refuses a fleet inbound's pool node as a target, and
// releases every target and exception of a node that leaves.
func TestRulesFollowTheFleetAndThePool(t *testing.T) {
	ctx := testContext(t)
	db := openTestStore(t, ctx)
	now := time.Date(2026, time.December, 17, 8, 0, 0, 0, time.UTC)
	for _, statement := range []string{
		`INSERT INTO subscription_sources (id, name, kind, content, content_sha256, content_format, content_at, created_at, updated_at)
		 VALUES ('source', 'Imported', 'file', X'78', '` + testTokenDigest("x") + `', 'share-links', 'now', 'now', 'now')`,
		`INSERT INTO subscription_nodes (id, node_id, origin_key, origin_name, display_name, protocol, outbound_json, position, created_at, updated_at)
		 VALUES ('fleet-a', '` + testNodeID + `', 'a', 'in', 'Tokyo', 'vless', '{}', 0, 'now', 'now'),
		        ('fleet-b', '` + testNodeID + `', 'b', 'in', 'Osaka', 'vless', '{}', 1, 'now', 'now')`,
		`INSERT INTO subscription_nodes (id, source_id, origin_key, origin_name, display_name, protocol, outbound_json, position, created_at, updated_at)
		 VALUES ('imported', 'source', 'c', 'US', 'US', 'trojan', '{}', 2, 'now', 'now')`,
	} {
		if _, err := db.db.ExecContext(ctx, statement); err != nil {
			t.Fatal(err)
		}
	}
	current, err := db.Rules(ctx)
	if err != nil {
		t.Fatal(err)
	}
	if current.Final.Kind != "auto" || len(current.Sets) != 0 {
		t.Fatalf("initial rules = %+v", current)
	}
	set := func(id, kind, node, backup string) RuleSet {
		return RuleSet{ID: id, Name: id, Icon: "layers", Lines: json.RawMessage(`[]`), Target: RuleTarget{Kind: kind, NodeID: node, BackupNodeID: backup}}
	}
	ai := set("ai", "node", testNodeID, "")
	ai.Exceptions = []RuleException{{EntryNodeID: testNodeID, Target: RuleTarget{Kind: "node", NodeID: "imported"}}}
	wanted := Rules{
		Sets:  []RuleSet{set("streaming", "node", "imported", testNodeID), ai, set("ads", "block", "", "")},
		Final: RuleTarget{Kind: "node", NodeID: testNodeID, BackupNodeID: "imported"},
	}
	saved, err := db.ReplaceRules(ctx, wanted, current.UpdatedAt, []string{"geosite:netflix"}, now)
	if err != nil {
		t.Fatal(err)
	}
	if got := saved.Sets[1].Exceptions; len(got) != 1 || got[0].Target.NodeID != "imported" {
		t.Fatalf("exceptions = %+v", got)
	}
	if _, err := db.ReplaceRules(ctx, wanted, current.UpdatedAt, nil, now); !errors.Is(err, ErrSubscriptionConflict) {
		t.Fatalf("stale save: %v", err)
	}
	var reference *SubscriptionReferenceError
	for path, sets := range map[string][]RuleSet{
		"sets[0].target.node_id": {set("lost", "node", "nowhere", "")},
		// A fleet inbound's pool node stands for nothing a target can name.
		"sets[0].target.backup_node_id": {set("inbound", "node", testNodeID, "fleet-a")},
	} {
		missing := wanted
		missing.Sets = sets
		if _, err := db.ReplaceRules(ctx, missing, saved.UpdatedAt, nil, now); !errors.As(err, &reference) || reference.Path != path {
			t.Fatalf("%s: %v", path, err)
		}
	}
	if lists, err := db.RuleListStatuses(ctx); err != nil || len(lists) != 1 || lists[0].Source != "geosite:netflix" || lists[0].FetchedAt != nil {
		t.Fatalf("lists = %+v, %v", lists, err)
	}

	profile, err := db.SubscriptionProfile(ctx)
	if err != nil {
		t.Fatal(err)
	}
	profile.Entries = []string{"fleet-b", "imported"}
	if _, err := db.SaveSubscriptionProfile(ctx, profile, profile.UpdatedAt, now); !errors.As(err, &reference) || reference.Code != "entry_not_fleet_node" {
		t.Fatalf("imported entry: %v", err)
	}
	profile.Entries = []string{"fleet-b", "fleet-a"}
	if profile, err = db.SaveSubscriptionProfile(ctx, profile, profile.UpdatedAt, now); err != nil {
		t.Fatal(err)
	}

	if _, err := db.db.ExecContext(ctx, `DELETE FROM subscription_nodes WHERE id IN ('fleet-a', 'imported')`); err != nil {
		t.Fatal(err)
	}
	after, err := db.Rules(ctx)
	if err != nil {
		t.Fatal(err)
	}
	if got := after.Sets[0].Target; got.Kind != "block" || got.NodeID != "" || got.BackupNodeID != "" {
		t.Fatalf("streaming = %+v, want block", got)
	}
	if got := after.Sets[1]; got.Target.NodeID != testNodeID || len(got.Exceptions) != 0 {
		t.Fatalf("ai = %+v, want its fleet node without the exception", got)
	}
	if after.Final.NodeID != testNodeID || after.Final.BackupNodeID != "" {
		t.Fatalf("final = %+v, want the fleet node alone", after.Final)
	}
	if profile, err = db.SubscriptionProfile(ctx); err != nil || len(profile.Entries) != 1 || profile.Entries[0] != "fleet-b" {
		t.Fatalf("entries = %v, %v", profile.Entries, err)
	}
	if _, err := db.db.ExecContext(ctx, `DELETE FROM nodes WHERE id = ?`, testNodeID); err != nil {
		t.Fatal(err)
	}
	if after, err = db.Rules(ctx); err != nil || after.Sets[1].Target.Kind != "block" || after.Final.Kind != "direct" {
		t.Fatalf("after the fleet node left: %+v, %v", after, err)
	}
	if _, err := db.ReplaceRules(ctx, Rules{Final: RuleTarget{Kind: "direct"}}, after.UpdatedAt, nil, now); err != nil {
		t.Fatal(err)
	}
	if lists, err := db.RuleListStatuses(ctx); err != nil || len(lists) != 0 {
		t.Fatalf("dropped list kept: %+v, %v", lists, err)
	}
}

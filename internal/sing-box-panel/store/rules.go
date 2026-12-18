// SPDX-License-Identifier: GPL-3.0-or-later

package store

import (
	"context"
	"crypto/sha256"
	"database/sql"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"time"
)

// MaximumRuleSets bounds the rule list.
const MaximumRuleSets = 256

// ErrRuleSetNotFound means no rule set has the ID.
var ErrRuleSetNotFound = errors.New("rule set not found")

// RuleTarget is where traffic goes: out of the entry it came in at
// ("auto"), straight from the client ("direct"), nowhere ("block"), or out of
// one node, a fleet node or an imported pool node, with an optional backup.
type RuleTarget struct {
	Kind         string
	NodeID       string
	BackupNodeID string
}

// RuleException sends what one rule set matches at one entry, a fleet node,
// out of that entry ("auto") or out of one node, in place of the set's
// target.
type RuleException struct {
	EntryNodeID string
	Target      RuleTarget
}

// RuleSet is one entry of the rule list. Lines is the JSON array the
// subscription service validated.
type RuleSet struct {
	ID         string
	Name       string
	Icon       string
	Lines      json.RawMessage
	Target     RuleTarget
	Exceptions []RuleException
}

// Rules is the rule list in matching order, where the traffic no set
// matches goes, and when the list last changed.
type Rules struct {
	Sets      []RuleSet
	Final     RuleTarget
	UpdatedAt time.Time
}

// RuleList is a remote list as the panel last downloaded it. Content holds
// one match per line in the classical form; it is nil until a download reads.
type RuleList struct {
	Source        string
	Content       []byte
	EntryCount    int
	FetchedAt     *time.Time
	LastAttemptAt *time.Time
	LastError     string
	NextRefreshAt time.Time
}

// Rules reads the rule list.
func (s *Store) Rules(ctx context.Context) (Rules, error) {
	return readRules(ctx, s.db)
}

// rulesReader reads in or outside a transaction.
type rulesReader interface {
	queryer
	queryRower
}

func readRules(ctx context.Context, q rulesReader) (Rules, error) {
	rules := Rules{Sets: []RuleSet{}}
	rows, err := q.QueryContext(ctx, `SELECT id, name, icon, lines, target_kind, target_node_id, backup_node_id
	    FROM rule_sets ORDER BY position`)
	if err != nil {
		return Rules{}, fmt.Errorf("list rule sets: %w", err)
	}
	defer rows.Close()
	index := map[string]int{}
	for rows.Next() {
		set := RuleSet{Exceptions: []RuleException{}}
		var lines string
		var node, backup sql.NullString
		if err := rows.Scan(&set.ID, &set.Name, &set.Icon, &lines, &set.Target.Kind, &node, &backup); err != nil {
			return Rules{}, fmt.Errorf("scan rule set: %w", err)
		}
		set.Lines = json.RawMessage(lines)
		set.Target.NodeID, set.Target.BackupNodeID = node.String, backup.String
		index[set.ID] = len(rules.Sets)
		rules.Sets = append(rules.Sets, set)
	}
	if err := rows.Err(); err != nil {
		return Rules{}, fmt.Errorf("iterate rule sets: %w", err)
	}
	rows.Close()
	exceptions, err := q.QueryContext(ctx, `SELECT rule_set_id, entry_node_id, target_kind, target_node_id
	    FROM rule_set_exceptions ORDER BY rule_set_id, position`)
	if err != nil {
		return Rules{}, fmt.Errorf("list rule set exceptions: %w", err)
	}
	defer exceptions.Close()
	for exceptions.Next() {
		var setID string
		var exception RuleException
		var node sql.NullString
		if err := exceptions.Scan(&setID, &exception.EntryNodeID, &exception.Target.Kind, &node); err != nil {
			return Rules{}, fmt.Errorf("scan rule set exception: %w", err)
		}
		exception.Target.NodeID = node.String
		position := index[setID]
		rules.Sets[position].Exceptions = append(rules.Sets[position].Exceptions, exception)
	}
	if err := exceptions.Err(); err != nil {
		return Rules{}, fmt.Errorf("iterate rule set exceptions: %w", err)
	}
	var node, backup sql.NullString
	var updated string
	if err := q.QueryRowContext(ctx, `SELECT target_kind, target_node_id, backup_node_id, updated_at FROM rule_final WHERE id = 1`).
		Scan(&rules.Final.Kind, &node, &backup, &updated); err != nil {
		return Rules{}, fmt.Errorf("read rule final: %w", err)
	}
	rules.Final.NodeID, rules.Final.BackupNodeID = node.String, backup.String
	if rules.UpdatedAt, err = parseTime(updated); err != nil {
		return Rules{}, fmt.Errorf("parse rule list time: %w", err)
	}
	return rules, nil
}

// ReplaceRules saves the whole rule list in place of the one read at
// expected, and keeps exactly the remote lists sources names: a new source
// is due at once, a dropped one is deleted with what it downloaded. A target
// naming neither a fleet node nor an imported node, or an exception naming
// an entry that is no fleet node, is a SubscriptionReferenceError.
func (s *Store) ReplaceRules(ctx context.Context, rules Rules, expected time.Time, sources []string, at time.Time) (Rules, error) {
	if len(rules.Sets) > MaximumRuleSets {
		return Rules{}, fmt.Errorf("%w: more than %d rule sets", ErrSubscriptionLimitExceeded, MaximumRuleSets)
	}
	at, err := requiredUTC(at, "rule list time")
	if err != nil {
		return Rules{}, err
	}
	var saved Rules
	err = s.WithTx(ctx, func(tx *sql.Tx) error {
		current, err := readRules(ctx, tx)
		if err != nil {
			return err
		}
		if !current.UpdatedAt.Equal(expected.UTC()) {
			return subscriptionConflict("rules", "", expected, current.UpdatedAt)
		}
		updated := at
		if !updated.After(current.UpdatedAt) {
			updated = current.UpdatedAt.Add(time.Microsecond)
		}
		if err := checkRuleTarget(ctx, tx, rules.Final, "final"); err != nil {
			return err
		}
		if _, err := tx.ExecContext(ctx, `DELETE FROM rule_sets`); err != nil {
			return fmt.Errorf("clear rule sets: %w", err)
		}
		for index, set := range rules.Sets {
			if err := checkRuleTarget(ctx, tx, set.Target, fmt.Sprintf("sets[%d].target", index)); err != nil {
				return err
			}
			if _, err := tx.ExecContext(ctx, `INSERT INTO rule_sets (id, position, name, icon, lines, target_kind, target_node_id, backup_node_id)
			    VALUES (?, ?, ?, ?, ?, ?, ?, ?)`, set.ID, index, set.Name, set.Icon, string(set.Lines),
				set.Target.Kind, nullableString(set.Target.NodeID), nullableString(set.Target.BackupNodeID)); err != nil {
				return fmt.Errorf("insert rule set: %w", err)
			}
			for position, exception := range set.Exceptions {
				path := fmt.Sprintf("sets[%d].exceptions[%d]", index, position)
				if err := checkFleetNode(ctx, tx, exception.EntryNodeID, path+".entry_node_id"); err != nil {
					return err
				}
				if err := checkRuleTarget(ctx, tx, exception.Target, path+".target"); err != nil {
					return err
				}
				if _, err := tx.ExecContext(ctx, `INSERT INTO rule_set_exceptions (rule_set_id, entry_node_id, position, target_kind, target_node_id)
				    VALUES (?, ?, ?, ?, ?)`, set.ID, exception.EntryNodeID, position, exception.Target.Kind,
					nullableString(exception.Target.NodeID)); err != nil {
					return fmt.Errorf("insert rule set exception: %w", err)
				}
			}
		}
		if _, err := tx.ExecContext(ctx, `UPDATE rule_final SET target_kind = ?, target_node_id = ?, backup_node_id = ?, updated_at = ? WHERE id = 1`,
			rules.Final.Kind, nullableString(rules.Final.NodeID), nullableString(rules.Final.BackupNodeID), formatTime(updated)); err != nil {
			return fmt.Errorf("update rule final: %w", err)
		}
		if err := keepRuleLists(ctx, tx, sources, at); err != nil {
			return err
		}
		saved, err = readRules(ctx, tx)
		return err
	})
	return saved, err
}

// checkRuleTarget refuses a target naming neither a fleet node nor an
// imported pool node.
func checkRuleTarget(ctx context.Context, tx *sql.Tx, target RuleTarget, path string) error {
	for field, id := range map[string]string{".node_id": target.NodeID, ".backup_node_id": target.BackupNodeID} {
		if id == "" {
			continue
		}
		var exists int
		err := tx.QueryRowContext(ctx, `SELECT 1 FROM nodes WHERE id = ?1
		    UNION ALL SELECT 1 FROM subscription_nodes WHERE id = ?1 AND source_id IS NOT NULL`, id).Scan(&exists)
		if errors.Is(err, sql.ErrNoRows) {
			return &SubscriptionReferenceError{Path: path + field, Code: "node_not_found"}
		}
		if err != nil {
			return fmt.Errorf("check rule target node: %w", err)
		}
	}
	return nil
}

// checkFleetNode refuses an ID that names no fleet node.
func checkFleetNode(ctx context.Context, tx *sql.Tx, id, path string) error {
	var exists int
	err := tx.QueryRowContext(ctx, `SELECT 1 FROM nodes WHERE id = ?`, id).Scan(&exists)
	if errors.Is(err, sql.ErrNoRows) {
		return &SubscriptionReferenceError{Path: path, Code: "node_not_found"}
	}
	if err != nil {
		return fmt.Errorf("check fleet node: %w", err)
	}
	return nil
}

func keepRuleLists(ctx context.Context, tx *sql.Tx, sources []string, at time.Time) error {
	keep := map[string]bool{}
	for _, source := range sources {
		keep[source] = true
		if _, err := tx.ExecContext(ctx, `INSERT INTO rule_lists (source, next_refresh_at) VALUES (?, ?) ON CONFLICT (source) DO NOTHING`,
			source, formatTime(at)); err != nil {
			return fmt.Errorf("add rule list: %w", err)
		}
	}
	rows, err := tx.QueryContext(ctx, `SELECT source FROM rule_lists`)
	if err != nil {
		return fmt.Errorf("list rule lists: %w", err)
	}
	dropped := []string{}
	for rows.Next() {
		var source string
		if err := rows.Scan(&source); err != nil {
			rows.Close()
			return fmt.Errorf("scan rule list: %w", err)
		}
		if !keep[source] {
			dropped = append(dropped, source)
		}
	}
	rows.Close()
	if err := rows.Err(); err != nil {
		return fmt.Errorf("iterate rule lists: %w", err)
	}
	for _, source := range dropped {
		if _, err := tx.ExecContext(ctx, `DELETE FROM rule_lists WHERE source = ?`, source); err != nil {
			return fmt.Errorf("delete rule list: %w", err)
		}
	}
	return nil
}

// RuleListStatuses reads every remote list without its content.
func (s *Store) RuleListStatuses(ctx context.Context) ([]RuleList, error) {
	return s.readRuleLists(ctx, false, `SELECT source, NULL, entry_count, fetched_at, last_attempt_at, last_error, next_refresh_at FROM rule_lists ORDER BY source`)
}

// DueRuleLists reads the remote lists due for a download at at, without
// their content.
func (s *Store) DueRuleLists(ctx context.Context, at time.Time) ([]RuleList, error) {
	return s.readRuleLists(ctx, false, `SELECT source, NULL, entry_count, fetched_at, last_attempt_at, last_error, next_refresh_at
	    FROM rule_lists WHERE next_refresh_at <= ? ORDER BY next_refresh_at, source`, formatTime(at))
}

// RuleListContents reads the remote lists with their content.
func (s *Store) RuleListContents(ctx context.Context) ([]RuleList, error) {
	return readRuleListContents(ctx, s.db)
}

func readRuleListContents(ctx context.Context, q queryer) ([]RuleList, error) {
	return readRuleLists(ctx, q, true, `SELECT source, content, entry_count, fetched_at, last_attempt_at, last_error, next_refresh_at FROM rule_lists ORDER BY source`)
}

func (s *Store) readRuleLists(ctx context.Context, content bool, query string, args ...any) ([]RuleList, error) {
	return readRuleLists(ctx, s.db, content, query, args...)
}

func readRuleLists(ctx context.Context, q queryer, content bool, query string, args ...any) ([]RuleList, error) {
	rows, err := q.QueryContext(ctx, query, args...)
	if err != nil {
		return nil, fmt.Errorf("list rule lists: %w", err)
	}
	defer rows.Close()
	lists := []RuleList{}
	for rows.Next() {
		var list RuleList
		var body []byte
		var fetched, attempted, failure sql.NullString
		var next string
		if err := rows.Scan(&list.Source, &body, &list.EntryCount, &fetched, &attempted, &failure, &next); err != nil {
			return nil, fmt.Errorf("scan rule list: %w", err)
		}
		if content {
			list.Content = body
		}
		list.LastError = failure.String
		if list.FetchedAt, err = parseOptionalTime(fetched); err != nil {
			return nil, err
		}
		if list.LastAttemptAt, err = parseOptionalTime(attempted); err != nil {
			return nil, err
		}
		if list.NextRefreshAt, err = parseTime(next); err != nil {
			return nil, fmt.Errorf("parse rule list refresh time: %w", err)
		}
		lists = append(lists, list)
	}
	if err := rows.Err(); err != nil {
		return nil, fmt.Errorf("iterate rule lists: %w", err)
	}
	return lists, nil
}

// SaveRuleListContent records a download that read content, when the list
// is still named. It reports whether the content changed.
func (s *Store) SaveRuleListContent(ctx context.Context, source string, content []byte, entries int, at, next time.Time) (bool, error) {
	digest := sha256.Sum256(content)
	sum := hex.EncodeToString(digest[:])
	var previous sql.NullString
	err := s.db.QueryRowContext(ctx, `SELECT content_sha256 FROM rule_lists WHERE source = ?`, source).Scan(&previous)
	if errors.Is(err, sql.ErrNoRows) {
		return false, nil
	}
	if err != nil {
		return false, fmt.Errorf("read rule list digest: %w", err)
	}
	if _, err := s.db.ExecContext(ctx, `UPDATE rule_lists SET content = ?, entry_count = ?, content_sha256 = ?, fetched_at = ?,
	    last_attempt_at = ?, last_error = NULL, next_refresh_at = ? WHERE source = ?`,
		content, entries, sum, formatTime(at), formatTime(at), formatTime(next), source); err != nil {
		return false, fmt.Errorf("save rule list: %w", err)
	}
	return previous.String != sum, nil
}

// RecordRuleListFailure records a download that failed with code, keeping
// what the list last read.
func (s *Store) RecordRuleListFailure(ctx context.Context, source, code string, at, next time.Time) error {
	if _, err := s.db.ExecContext(ctx, `UPDATE rule_lists SET last_attempt_at = ?, last_error = ?, next_refresh_at = ? WHERE source = ?`,
		formatTime(at), code, formatTime(next), source); err != nil {
		return fmt.Errorf("record rule list failure: %w", err)
	}
	return nil
}

func nullableString(value string) any {
	if value == "" {
		return nil
	}
	return value
}

func parseOptionalTime(value sql.NullString) (*time.Time, error) {
	if !value.Valid {
		return nil, nil
	}
	parsed, err := parseTime(value.String)
	if err != nil {
		return nil, fmt.Errorf("parse time: %w", err)
	}
	return &parsed, nil
}

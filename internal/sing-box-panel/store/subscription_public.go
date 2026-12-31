// SPDX-License-Identifier: GPL-3.0-or-later

package store

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"time"
)

// PublicSubscriptionState is one point-in-time view of what a key
// receives: the key, the configuration, the rule sets, the remote lists'
// contents, the routing, the fleet and the pool, read in one transaction.
type PublicSubscriptionState struct {
	TokenID string
	// TokenExpiresAt is when the key expires, nil when it never does.
	TokenExpiresAt *time.Time
	Profile        SubscriptionProfile
	Rules          Rules
	// Lists are the remote lists the rule sets name, with their content.
	Lists   []RuleList
	Routing Routing
	// Nodes is every fleet node, ordered by name.
	Nodes []NetworkNode
	Pool  []SubscriptionPoolNode
	// Link credentials are loaded only for network planning, never for public downloads.
	Inbounds []NetworkInbound
}

// ErrNoAppliedBundle means the empty pool has no policy to publish.
var ErrNoAppliedBundle = errors.New("no applied configuration is available")

// NodePublication is one node's applied configuration, the input of its
// inbounds in the pool. Document is the panel's revision the node reports
// running, nil when the panel no longer holds it.
type NodePublication struct {
	NodeID           string
	NodeName         string
	PublicHost       string
	PublicPorts      map[int]int
	ReportedPublicIP string
	BundleID         string
	ExactCoreVersion string
	ConfigSHA256     string
	RevisionID       string
	Document         []byte
}

// LoadNodePublications reads every node that reports an applied bundle, with
// the revision it runs, ordered by name.
func (s *Store) LoadNodePublications(ctx context.Context) ([]NodePublication, error) {
	tx, err := s.db.BeginTx(ctx, &sql.TxOptions{ReadOnly: true})
	if err != nil {
		return nil, err
	}
	defer func() { _ = tx.Rollback() }()
	publications, err := loadNodePublications(ctx, tx)
	if err != nil {
		return nil, err
	}
	return publications, tx.Commit()
}

func loadNodePublications(ctx context.Context, tx *sql.Tx) ([]NodePublication, error) {
	rows, err := tx.QueryContext(ctx, `SELECT n.id, n.name, n.public_host, n.public_ports, n.reported_public_ip, n.applied_bundle_id,
           coalesce(n.applied_core_version, ''), coalesce(n.applied_config_sha256, ''), coalesce(n.applied_revision_id, ''), r.document_json
         FROM nodes AS n
         LEFT JOIN canonical_revisions AS r ON r.id = n.applied_revision_id AND r.node_id = n.id
         WHERE n.applied_bundle_id IS NOT NULL
         ORDER BY n.name COLLATE NOCASE, n.id`)
	if err != nil {
		return nil, fmt.Errorf("read node publications: %w", err)
	}
	defer rows.Close()
	publications := []NodePublication{}
	for rows.Next() {
		var value NodePublication
		var document sql.NullString
		var ports string
		if err := rows.Scan(&value.NodeID, &value.NodeName, &value.PublicHost, &ports, &value.ReportedPublicIP, &value.BundleID,
			&value.ExactCoreVersion, &value.ConfigSHA256, &value.RevisionID, &document); err != nil {
			return nil, err
		}
		if err := json.Unmarshal([]byte(ports), &value.PublicPorts); err != nil {
			return nil, fmt.Errorf("decode published ports: %w", err)
		}
		if document.Valid {
			value.Document = []byte(document.String)
		}
		publications = append(publications, value)
	}
	return publications, rows.Err()
}

// LoadPublicSubscriptionState authenticates the key and reads what it
// receives in one consistent SQLite read.
func (s *Store) LoadPublicSubscriptionState(ctx context.Context, tokenSHA256 string, at time.Time) (PublicSubscriptionState, error) {
	digest, err := normalizeTokenDigest(tokenSHA256)
	if err != nil {
		return PublicSubscriptionState{}, err
	}
	at, err = requiredUTC(at, "token validation time")
	if err != nil {
		return PublicSubscriptionState{}, err
	}
	tx, err := s.db.BeginTx(ctx, &sql.TxOptions{ReadOnly: true})
	if err != nil {
		return PublicSubscriptionState{}, fmt.Errorf("begin public subscription read: %w", err)
	}
	defer func() { _ = tx.Rollback() }()
	token, err := scanSubscriptionToken(tx.QueryRowContext(ctx, `SELECT `+subscriptionTokenColumns+` FROM subscription_tokens WHERE token_sha256 = ?`, digest))
	if errors.Is(err, sql.ErrNoRows) {
		return PublicSubscriptionState{}, ErrSubscriptionTokenNotFound
	}
	if err != nil {
		return PublicSubscriptionState{}, fmt.Errorf("authenticate public subscription token: %w", err)
	}
	if !token.Active(at) {
		return PublicSubscriptionState{}, ErrSubscriptionTokenInactive
	}
	state := PublicSubscriptionState{TokenID: token.ID, TokenExpiresAt: token.ExpiresAt}
	if err := loadPublicationState(ctx, tx, &state); err != nil {
		return PublicSubscriptionState{}, err
	}
	if err := tx.Commit(); err != nil {
		return PublicSubscriptionState{}, fmt.Errorf("commit public subscription read: %w", err)
	}
	return state, nil
}

// LoadSubscriptionPreviewState reads the same view as a key's download,
// without a key.
func (s *Store) LoadSubscriptionPreviewState(ctx context.Context) (PublicSubscriptionState, error) {
	return s.loadPreview(ctx, false, false)
}

// LoadNetworkState includes the node-only inputs in the same read as the routing.
func (s *Store) LoadNetworkState(ctx context.Context, withLists bool) (PublicSubscriptionState, error) {
	return s.loadPreview(ctx, true, withLists)
}

func (s *Store) loadPreview(ctx context.Context, network, withLists bool) (PublicSubscriptionState, error) {
	tx, err := s.db.BeginTx(ctx, &sql.TxOptions{ReadOnly: true})
	if err != nil {
		return PublicSubscriptionState{}, fmt.Errorf("begin subscription preview read: %w", err)
	}
	defer func() { _ = tx.Rollback() }()
	var state PublicSubscriptionState
	if err := loadPublicationState(ctx, tx, &state); err != nil {
		return PublicSubscriptionState{}, err
	}
	if network {
		if state.Inbounds, err = readNetworkInbounds(ctx, tx); err != nil {
			return PublicSubscriptionState{}, err
		}
	}
	if withLists {
		if state.Lists, err = readRuleListContents(ctx, tx); err != nil {
			return PublicSubscriptionState{}, err
		}
	}
	if err := tx.Commit(); err != nil {
		return PublicSubscriptionState{}, fmt.Errorf("commit subscription preview read: %w", err)
	}
	return state, nil
}

// PublicRuleSetState is what a key's rule set download needs: the set and
// the remote lists' contents.
type PublicRuleSetState struct {
	Set   RuleSet
	Lists []RuleList
}

// LoadPublicRuleSet authenticates the key without counting a download and
// reads one rule set with the remote lists it names.
func (s *Store) LoadPublicRuleSet(ctx context.Context, tokenSHA256, ruleSetID string, at time.Time) (PublicRuleSetState, error) {
	if _, err := s.FindActiveSubscriptionToken(ctx, tokenSHA256, at); err != nil {
		return PublicRuleSetState{}, err
	}
	tx, err := s.db.BeginTx(ctx, &sql.TxOptions{ReadOnly: true})
	if err != nil {
		return PublicRuleSetState{}, fmt.Errorf("begin rule set read: %w", err)
	}
	defer func() { _ = tx.Rollback() }()
	var state PublicRuleSetState
	var lines string
	err = tx.QueryRowContext(ctx, `SELECT id, name, icon, lines FROM rule_sets WHERE id = ?`, ruleSetID).
		Scan(&state.Set.ID, &state.Set.Name, &state.Set.Icon, &lines)
	if errors.Is(err, sql.ErrNoRows) {
		return PublicRuleSetState{}, ErrRuleSetNotFound
	}
	if err != nil {
		return PublicRuleSetState{}, fmt.Errorf("read public rule set: %w", err)
	}
	state.Set.Lines = json.RawMessage(lines)
	state.Lists, err = readRuleLists(ctx, tx, true, `SELECT `+ruleListContentColumns+` FROM rule_lists
	    WHERE source IN (SELECT json_extract(value, '$.value') FROM json_each(?) WHERE json_extract(value, '$.kind') = 'list')
	    ORDER BY source`, lines)
	if err != nil {
		return PublicRuleSetState{}, err
	}
	return state, tx.Commit()
}

func loadPublicationState(ctx context.Context, tx *sql.Tx, state *PublicSubscriptionState) error {
	var err error
	if state.Profile, err = readSubscriptionProfile(ctx, tx); err != nil {
		return err
	}
	if state.Rules, err = readRules(ctx, tx); err != nil {
		return err
	}
	if state.Routing, err = readRouting(ctx, tx); err != nil {
		return err
	}
	if state.Nodes, err = readNetworkNodes(ctx, tx); err != nil {
		return err
	}
	state.Pool, err = loadSubscriptionPool(ctx, tx)
	return err
}

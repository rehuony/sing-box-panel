// SPDX-License-Identifier: GPL-3.0-or-later

package store

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"time"
)

// MaximumSubscriptionEntries bounds the nodes a client may enter at.
const MaximumSubscriptionEntries = 64

// SubscriptionProfile is the one configuration every key receives.
type SubscriptionProfile struct {
	Name string
	// Entries are the fleet's pool nodes a client enters at, in order.
	Entries        []string
	EntrySelection string
	UpdateHours    int
	DirectDNS      string
	LANDirect      bool
	BlockSTUN      bool
	UpdatedAt      time.Time
}

// SubscriptionProfile reads the subscription configuration.
func (s *Store) SubscriptionProfile(ctx context.Context) (SubscriptionProfile, error) {
	return readSubscriptionProfile(ctx, s.db)
}

func readSubscriptionProfile(ctx context.Context, q rulesReader) (SubscriptionProfile, error) {
	var profile SubscriptionProfile
	var lan, stun int
	var updated string
	if err := q.QueryRowContext(ctx, `SELECT name, entry_selection, update_hours, direct_dns, lan_direct, block_stun, updated_at
	    FROM subscription_profile WHERE id = 1`).Scan(&profile.Name, &profile.EntrySelection, &profile.UpdateHours,
		&profile.DirectDNS, &lan, &stun, &updated); err != nil {
		return SubscriptionProfile{}, fmt.Errorf("read subscription profile: %w", err)
	}
	profile.LANDirect, profile.BlockSTUN = lan == 1, stun == 1
	var err error
	if profile.UpdatedAt, err = parseTime(updated); err != nil {
		return SubscriptionProfile{}, fmt.Errorf("parse subscription profile time: %w", err)
	}
	rows, err := q.QueryContext(ctx, `SELECT node_id FROM subscription_entries ORDER BY position`)
	if err != nil {
		return SubscriptionProfile{}, fmt.Errorf("list subscription entries: %w", err)
	}
	defer rows.Close()
	profile.Entries = []string{}
	for rows.Next() {
		var id string
		if err := rows.Scan(&id); err != nil {
			return SubscriptionProfile{}, fmt.Errorf("scan subscription entry: %w", err)
		}
		profile.Entries = append(profile.Entries, id)
	}
	if err := rows.Err(); err != nil {
		return SubscriptionProfile{}, fmt.Errorf("iterate subscription entries: %w", err)
	}
	return profile, nil
}

// SaveSubscriptionProfile saves the configuration in place of the one read
// at expected. Each entry must be a pool node of the fleet; one that is not
// is a SubscriptionReferenceError.
func (s *Store) SaveSubscriptionProfile(ctx context.Context, profile SubscriptionProfile, expected, at time.Time) (SubscriptionProfile, error) {
	if len(profile.Entries) > MaximumSubscriptionEntries {
		return SubscriptionProfile{}, fmt.Errorf("%w: more than %d entries", ErrSubscriptionLimitExceeded, MaximumSubscriptionEntries)
	}
	at, err := requiredUTC(at, "subscription profile time")
	if err != nil {
		return SubscriptionProfile{}, err
	}
	var saved SubscriptionProfile
	err = s.WithTx(ctx, func(tx *sql.Tx) error {
		current, err := readSubscriptionProfile(ctx, tx)
		if err != nil {
			return err
		}
		if !current.UpdatedAt.Equal(expected.UTC()) {
			return subscriptionConflict("subscription_profile", "", expected, current.UpdatedAt)
		}
		updated := at
		if !updated.After(current.UpdatedAt) {
			updated = current.UpdatedAt.Add(time.Microsecond)
		}
		if _, err := tx.ExecContext(ctx, `UPDATE subscription_profile SET name = ?, entry_selection = ?, update_hours = ?, direct_dns = ?,
		    lan_direct = ?, block_stun = ?, updated_at = ? WHERE id = 1`, profile.Name, profile.EntrySelection, profile.UpdateHours,
			profile.DirectDNS, boolInt(profile.LANDirect), boolInt(profile.BlockSTUN), formatTime(updated)); err != nil {
			return fmt.Errorf("update subscription profile: %w", err)
		}
		if _, err := tx.ExecContext(ctx, `DELETE FROM subscription_entries`); err != nil {
			return fmt.Errorf("clear subscription entries: %w", err)
		}
		for index, id := range profile.Entries {
			var fleet sql.NullString
			err := tx.QueryRowContext(ctx, `SELECT node_id FROM subscription_nodes WHERE id = ?`, id).Scan(&fleet)
			if errors.Is(err, sql.ErrNoRows) || err == nil && !fleet.Valid {
				return &SubscriptionReferenceError{Path: fmt.Sprintf("entries[%d]", index), Code: "entry_not_fleet_node"}
			}
			if err != nil {
				return fmt.Errorf("check subscription entry: %w", err)
			}
			if _, err := tx.ExecContext(ctx, `INSERT INTO subscription_entries (node_id, position) VALUES (?, ?)`, id, index); err != nil {
				return fmt.Errorf("insert subscription entry: %w", err)
			}
		}
		saved, err = readSubscriptionProfile(ctx, tx)
		return err
	})
	return saved, err
}

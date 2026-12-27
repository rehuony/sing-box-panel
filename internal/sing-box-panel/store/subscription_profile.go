// SPDX-License-Identifier: GPL-3.0-or-later

package store

import (
	"context"
	"database/sql"
	"fmt"
	"time"
)

// SubscriptionProfile is the one configuration every key receives.
type SubscriptionProfile struct {
	Name        string
	UpdateHours int
	DirectDNS   string
	LANDirect   bool
	BlockSTUN   bool
	UpdatedAt   time.Time
}

// SubscriptionProfile reads the subscription configuration.
func (s *Store) SubscriptionProfile(ctx context.Context) (SubscriptionProfile, error) {
	return readSubscriptionProfile(ctx, s.db)
}

func readSubscriptionProfile(ctx context.Context, q rulesReader) (SubscriptionProfile, error) {
	var profile SubscriptionProfile
	var lan, stun int
	var updated string
	if err := q.QueryRowContext(ctx, `SELECT name, update_hours, direct_dns, lan_direct, block_stun, updated_at
	    FROM subscription_profile WHERE id = 1`).Scan(&profile.Name, &profile.UpdateHours,
		&profile.DirectDNS, &lan, &stun, &updated); err != nil {
		return SubscriptionProfile{}, fmt.Errorf("read subscription profile: %w", err)
	}
	profile.LANDirect, profile.BlockSTUN = lan == 1, stun == 1
	var err error
	if profile.UpdatedAt, err = parseTime(updated); err != nil {
		return SubscriptionProfile{}, fmt.Errorf("parse subscription profile time: %w", err)
	}
	return profile, nil
}

// SaveSubscriptionProfile saves the configuration in place of the one read
// at expected.
func (s *Store) SaveSubscriptionProfile(ctx context.Context, profile SubscriptionProfile, expected, at time.Time) (SubscriptionProfile, error) {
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
		if _, err := tx.ExecContext(ctx, `UPDATE subscription_profile SET name = ?, update_hours = ?, direct_dns = ?,
		    lan_direct = ?, block_stun = ?, updated_at = ? WHERE id = 1`, profile.Name, profile.UpdateHours,
			profile.DirectDNS, boolInt(profile.LANDirect), boolInt(profile.BlockSTUN), formatTime(updated)); err != nil {
			return fmt.Errorf("update subscription profile: %w", err)
		}
		saved, err = readSubscriptionProfile(ctx, tx)
		return err
	})
	return saved, err
}

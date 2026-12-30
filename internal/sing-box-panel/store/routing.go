// SPDX-License-Identifier: GPL-3.0-or-later

package store

import (
	"context"
	"database/sql"
	"encoding/json"
	"fmt"
	"time"
)

// MaximumRoutingBytes bounds the routing document.
const MaximumRoutingBytes = 1 << 20

// Routing is the network's routing: a JSON document of the policy groups
// and of each table, as the subscription service validated it, and when it
// last changed. It names nodes, groups and rule sets by ID; one that is gone
// is the reader's to drop.
type Routing struct {
	Document  json.RawMessage
	UpdatedAt time.Time
}

// Routing reads the network's routing.
func (s *Store) Routing(ctx context.Context) (Routing, error) {
	return readRouting(ctx, s.db)
}

func readRouting(ctx context.Context, q queryRower) (Routing, error) {
	var document, updated string
	if err := q.QueryRowContext(ctx, `SELECT document, updated_at FROM routing WHERE id = 1`).Scan(&document, &updated); err != nil {
		return Routing{}, fmt.Errorf("read routing: %w", err)
	}
	at, err := parseTime(updated)
	if err != nil {
		return Routing{}, fmt.Errorf("parse routing time: %w", err)
	}
	return Routing{Document: json.RawMessage(document), UpdatedAt: at}, nil
}

// ReplaceRouting saves document in place of the routing read at expected.
func (s *Store) ReplaceRouting(ctx context.Context, document json.RawMessage, inbounds []NetworkInbound, expected, at time.Time, verify func(PublicSubscriptionState) error) (Routing, error) {
	if len(document) > MaximumRoutingBytes {
		return Routing{}, fmt.Errorf("%w: routing larger than %d bytes", ErrSubscriptionLimitExceeded, MaximumRoutingBytes)
	}
	at, err := requiredUTC(at, "routing time")
	if err != nil {
		return Routing{}, err
	}
	var saved Routing
	err = s.WithTx(ctx, func(tx *sql.Tx) error {
		current, err := readRouting(ctx, tx)
		if err != nil {
			return err
		}
		if !current.UpdatedAt.Equal(expected.UTC()) {
			return subscriptionConflict("routing", "", expected, current.UpdatedAt)
		}
		if verify != nil {
			var state PublicSubscriptionState
			if err := loadPublicationState(ctx, tx, &state); err != nil {
				return err
			}
			if err := verify(state); err != nil {
				return err
			}
		}
		for _, inbound := range inbounds {
			if err := putNetworkInbound(ctx, tx, inbound); err != nil {
				return err
			}
		}
		updated := at
		if !updated.After(current.UpdatedAt) {
			updated = current.UpdatedAt.Add(time.Microsecond)
		}
		if _, err := tx.ExecContext(ctx, `UPDATE routing SET document = ?, updated_at = ? WHERE id = 1`, string(document), formatTime(updated)); err != nil {
			return fmt.Errorf("update routing: %w", err)
		}
		saved, err = readRouting(ctx, tx)
		return err
	})
	return saved, err
}

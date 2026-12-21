// SPDX-License-Identifier: GPL-3.0-or-later

package store

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"time"
)

// ErrNetworkInboundNotFound means the node has no network inbound.
var ErrNetworkInboundNotFound = errors.New("network inbound not found")

// NetworkInbound is the listener through which other nodes reach a fleet
// node's exit: its port, the site whose TLS handshake it borrows, and its
// VLESS Reality identity.
type NetworkInbound struct {
	NodeID     string
	Port       int
	ServerName string
	PrivateKey string
	PublicKey  string
	ShortID    string
	UserID     string
	CreatedAt  time.Time
}

const networkInboundColumns = `node_id, port, server_name, private_key, public_key, short_id, user_id, created_at`

// NetworkInbounds reads every node's network inbound.
func (s *Store) NetworkInbounds(ctx context.Context) ([]NetworkInbound, error) {
	rows, err := s.db.QueryContext(ctx, `SELECT `+networkInboundColumns+` FROM network_inbounds ORDER BY node_id`)
	if err != nil {
		return nil, fmt.Errorf("list network inbounds: %w", err)
	}
	defer rows.Close()
	inbounds := []NetworkInbound{}
	for rows.Next() {
		inbound, err := scanNetworkInbound(rows)
		if err != nil {
			return nil, err
		}
		inbounds = append(inbounds, inbound)
	}
	if err := rows.Err(); err != nil {
		return nil, fmt.Errorf("iterate network inbounds: %w", err)
	}
	return inbounds, nil
}

// AddNetworkInbound records candidate as its node's network inbound unless
// the node has one, and returns the one the node keeps.
func (s *Store) AddNetworkInbound(ctx context.Context, candidate NetworkInbound) (NetworkInbound, error) {
	created, err := requiredUTC(candidate.CreatedAt, "network inbound time")
	if err != nil {
		return NetworkInbound{}, err
	}
	if _, err := s.db.ExecContext(ctx, `INSERT INTO network_inbounds (`+networkInboundColumns+`)
	    VALUES (?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT (node_id) DO NOTHING`,
		candidate.NodeID, candidate.Port, candidate.ServerName, candidate.PrivateKey, candidate.PublicKey,
		candidate.ShortID, candidate.UserID, formatTime(created)); err != nil {
		return NetworkInbound{}, fmt.Errorf("add network inbound: %w", err)
	}
	return s.NetworkInbound(ctx, candidate.NodeID)
}

// NetworkInbound reads one node's network inbound.
func (s *Store) NetworkInbound(ctx context.Context, nodeID string) (NetworkInbound, error) {
	inbound, err := scanNetworkInbound(s.db.QueryRowContext(ctx, `SELECT `+networkInboundColumns+` FROM network_inbounds WHERE node_id = ?`, nodeID))
	if errors.Is(err, sql.ErrNoRows) {
		return NetworkInbound{}, ErrNetworkInboundNotFound
	}
	return inbound, err
}

// UpdateNetworkInbound changes the port and handshake site of a node's
// network inbound; its identity stays.
func (s *Store) UpdateNetworkInbound(ctx context.Context, nodeID string, port int, serverName string) (NetworkInbound, error) {
	result, err := s.db.ExecContext(ctx, `UPDATE network_inbounds SET port = ?, server_name = ? WHERE node_id = ?`, port, serverName, nodeID)
	if err != nil {
		return NetworkInbound{}, fmt.Errorf("update network inbound: %w", err)
	}
	if changed, err := result.RowsAffected(); err != nil {
		return NetworkInbound{}, fmt.Errorf("update network inbound: %w", err)
	} else if changed == 0 {
		return NetworkInbound{}, ErrNetworkInboundNotFound
	}
	return s.NetworkInbound(ctx, nodeID)
}

func scanNetworkInbound(row rowScanner) (NetworkInbound, error) {
	var inbound NetworkInbound
	var created string
	if err := row.Scan(&inbound.NodeID, &inbound.Port, &inbound.ServerName, &inbound.PrivateKey, &inbound.PublicKey,
		&inbound.ShortID, &inbound.UserID, &created); err != nil {
		if errors.Is(err, sql.ErrNoRows) {
			return NetworkInbound{}, err
		}
		return NetworkInbound{}, fmt.Errorf("scan network inbound: %w", err)
	}
	var err error
	if inbound.CreatedAt, err = parseTime(created); err != nil {
		return NetworkInbound{}, fmt.Errorf("parse network inbound time: %w", err)
	}
	return inbound, nil
}

// NetworkNode is a fleet node as the network reaches it: its name and the
// host subscriptions publish for it, an override or the IP it reports.
type NetworkNode struct {
	ID               string
	Name             string
	PublicHost       string
	ReportedPublicIP string
	// AppliedRevisionID is the revision the node reports running, empty
	// before it runs one.
	AppliedRevisionID string
}

// NetworkNodes reads every fleet node, ordered by name.
func (s *Store) NetworkNodes(ctx context.Context) ([]NetworkNode, error) {
	return readNetworkNodes(ctx, s.db)
}

func readNetworkNodes(ctx context.Context, q queryer) ([]NetworkNode, error) {
	rows, err := q.QueryContext(ctx, `SELECT id, name, public_host, coalesce(reported_public_ip, ''), coalesce(applied_revision_id, '')
	    FROM nodes ORDER BY name COLLATE NOCASE, id`)
	if err != nil {
		return nil, fmt.Errorf("list network nodes: %w", err)
	}
	defer rows.Close()
	nodes := []NetworkNode{}
	for rows.Next() {
		var node NetworkNode
		if err := rows.Scan(&node.ID, &node.Name, &node.PublicHost, &node.ReportedPublicIP, &node.AppliedRevisionID); err != nil {
			return nil, fmt.Errorf("scan network node: %w", err)
		}
		nodes = append(nodes, node)
	}
	if err := rows.Err(); err != nil {
		return nil, fmt.Errorf("iterate network nodes: %w", err)
	}
	return nodes, nil
}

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

// ErrNetworkInboundNotFound means the node has no network inbound.
var ErrNetworkInboundNotFound = errors.New("network inbound not found")

// NetworkInbound is one receiver and its authorized peer credentials by
// source node ID. Only non-secret settings are exposed by the HTTP API.
type NetworkInbound struct {
	NodeID         string
	Port           int
	RetiringPort   int
	AdvertisedHost string
	AdvertisedPort int
	Protocol       string
	ServerName     string
	PrivateKey     string
	PublicKey      string
	ShortID        string
	Password       string
	Peers          map[string]string
	LegacyUserID   string
	CreatedAt      time.Time
}

func (inbound NetworkInbound) PeerPort() int {
	if inbound.AdvertisedPort != 0 {
		return inbound.AdvertisedPort
	}
	return inbound.Port
}

const networkInboundColumns = `node_id, port, retiring_port, advertised_host, advertised_port, protocol, server_name,
	private_key, public_key, short_id, password, peers, legacy_user_id, created_at`

func readNetworkInbounds(ctx context.Context, q queryer) ([]NetworkInbound, error) {
	rows, err := q.QueryContext(ctx, `SELECT `+networkInboundColumns+` FROM network_inbounds ORDER BY node_id`)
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

// Persist a listener and its complete allowlist as a unit. Saving routing
// calls this inside the same transaction as the graph compare-and-swap.
func putNetworkInbound(ctx context.Context, tx *sql.Tx, candidate NetworkInbound) error {
	created, err := requiredUTC(candidate.CreatedAt, "network inbound time")
	if err != nil {
		return err
	}
	peers, err := json.Marshal(candidate.Peers)
	if err != nil {
		return err
	}
	if _, err := tx.ExecContext(ctx, `INSERT INTO network_inbounds (`+networkInboundColumns+`)
	    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT (node_id) DO UPDATE SET
	    port = excluded.port, retiring_port = excluded.retiring_port, advertised_host = excluded.advertised_host, advertised_port = excluded.advertised_port,
	    protocol = excluded.protocol, server_name = excluded.server_name, private_key = excluded.private_key,
	    public_key = excluded.public_key, short_id = excluded.short_id, password = excluded.password,
	    peers = excluded.peers, legacy_user_id = excluded.legacy_user_id`,
		candidate.NodeID, candidate.Port, candidate.RetiringPort, candidate.AdvertisedHost, candidate.AdvertisedPort, candidate.Protocol,
		candidate.ServerName, candidate.PrivateKey, candidate.PublicKey, candidate.ShortID, candidate.Password,
		string(peers), candidate.LegacyUserID, formatTime(created)); err != nil {
		return fmt.Errorf("save network inbound: %w", err)
	}
	return nil
}

// NetworkInbound reads one node's network inbound.
func (s *Store) NetworkInbound(ctx context.Context, nodeID string) (NetworkInbound, error) {
	inbound, err := scanNetworkInbound(s.db.QueryRowContext(ctx, `SELECT `+networkInboundColumns+` FROM network_inbounds WHERE node_id = ?`, nodeID))
	if errors.Is(err, sql.ErrNoRows) {
		return NetworkInbound{}, ErrNetworkInboundNotFound
	}
	return inbound, err
}

// SaveNetworkInbounds also provisions identities for restored or upgraded
// routing without changing its editor revision.
func (s *Store) SaveNetworkInbounds(ctx context.Context, inbounds []NetworkInbound) error {
	return s.WithTx(ctx, func(tx *sql.Tx) error {
		for _, inbound := range inbounds {
			if err := putNetworkInbound(ctx, tx, inbound); err != nil {
				return err
			}
		}
		return nil
	})
}

func scanNetworkInbound(row rowScanner) (NetworkInbound, error) {
	var inbound NetworkInbound
	var created, peers string
	if err := row.Scan(&inbound.NodeID, &inbound.Port, &inbound.RetiringPort, &inbound.AdvertisedHost, &inbound.AdvertisedPort, &inbound.Protocol,
		&inbound.ServerName, &inbound.PrivateKey, &inbound.PublicKey,
		&inbound.ShortID, &inbound.Password, &peers, &inbound.LegacyUserID, &created); err != nil {
		if errors.Is(err, sql.ErrNoRows) {
			return NetworkInbound{}, err
		}
		return NetworkInbound{}, fmt.Errorf("scan network inbound: %w", err)
	}
	if err := json.Unmarshal([]byte(peers), &inbound.Peers); err != nil {
		return NetworkInbound{}, fmt.Errorf("decode network peers: %w", err)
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
	PeerHost         string
	NetworkPaused    bool
	// Applied revisions must belong to this node and match its reported digest.
	AppliedRevisionID string
	AppliedParentID   string
	CoreVersion       string
	SavedRevisionID   string
}

// NetworkNodes reads every fleet node, ordered by name.
func (s *Store) NetworkNodes(ctx context.Context) ([]NetworkNode, error) {
	return readNetworkNodes(ctx, s.db)
}

func readNetworkNodes(ctx context.Context, q queryer) ([]NetworkNode, error) {
	rows, err := q.QueryContext(ctx, `SELECT n.id, n.name, n.public_host, coalesce(n.reported_public_ip, ''), coalesce(i.advertised_host, ''), n.network_paused,
	        coalesce(r.id, ''), coalesce(r.parent_id, ''), coalesce(n.applied_core_version, ''), coalesce(f.canonical_revision_id, '')
	    FROM nodes n
	    LEFT JOIN network_inbounds i ON i.node_id = n.id
	    LEFT JOIN canonical_revisions r ON r.node_id = n.id AND r.id = n.applied_revision_id AND r.sha256 = lower(n.applied_config_sha256)
	    LEFT JOIN node_configurations f ON f.node_id = n.id
	    ORDER BY n.name COLLATE NOCASE, n.id`)
	if err != nil {
		return nil, fmt.Errorf("list network nodes: %w", err)
	}
	defer rows.Close()
	nodes := []NetworkNode{}
	for rows.Next() {
		var node NetworkNode
		if err := rows.Scan(&node.ID, &node.Name, &node.PublicHost, &node.ReportedPublicIP, &node.PeerHost, &node.NetworkPaused, &node.AppliedRevisionID, &node.AppliedParentID, &node.CoreVersion, &node.SavedRevisionID); err != nil {
			return nil, fmt.Errorf("scan network node: %w", err)
		}
		nodes = append(nodes, node)
	}
	if err := rows.Err(); err != nil {
		return nil, fmt.Errorf("iterate network nodes: %w", err)
	}
	return nodes, nil
}

// NetworkPaused survives panel restarts. Read it again under the session
// runtime lock so an older queued rollout cannot undo an operator rollback.
func (s *Store) NetworkPaused(ctx context.Context, id string) (bool, error) {
	var paused bool
	err := s.db.QueryRowContext(ctx, `SELECT network_paused FROM nodes WHERE id = ?`, id).Scan(&paused)
	if errors.Is(err, sql.ErrNoRows) {
		return false, ErrNodeNotFound
	}
	return paused, err
}

func (s *Store) SetNetworkPaused(ctx context.Context, id string, paused bool) error {
	return expectOneNode(s.db.ExecContext(ctx, `UPDATE nodes SET network_paused = ? WHERE id = ?`, paused, id))
}

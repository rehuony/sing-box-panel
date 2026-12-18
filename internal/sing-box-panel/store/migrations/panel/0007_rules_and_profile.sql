-- One rule list for every client replaces each client's rule sets and the
-- channels that routed by them, and one subscription configuration replaces
-- the channels. Keys no longer belong to users: every key receives the one
-- configuration, and a key records where and with which client it was last
-- used.
DROP TRIGGER subscription_nodes_release_exits;
-- Channels and their groups name each other; their rows go first so no
-- reference is left when the tables are dropped.
DELETE FROM subscription_channel_routes;
DELETE FROM subscription_channel_members;
UPDATE subscription_channels SET default_exit_kind = 'direct', default_exit_node_id = NULL, default_exit_group_id = NULL;
DELETE FROM subscription_channel_groups;
DELETE FROM subscription_channels;
DROP TABLE subscription_channel_routes;
DROP TABLE subscription_channel_members;
DROP TABLE subscription_channel_groups;
DROP TABLE subscription_channels;
DROP TABLE subscription_rule_sets;
DROP TABLE subscription_user_grants;

CREATE TABLE subscription_keys (
    id TEXT PRIMARY KEY CHECK (id <> ''),
    download_limit INTEGER CHECK (download_limit BETWEEN 1 AND 1000000000),
    label TEXT NOT NULL CHECK (label <> ''),
    token_sha256 TEXT NOT NULL UNIQUE
        CHECK (length(token_sha256) = 64 AND token_sha256 NOT GLOB '*[^0-9a-f]*'),
    enabled INTEGER NOT NULL DEFAULT 1 CHECK (enabled IN (0, 1)),
    expires_at TEXT,
    revoked_at TEXT,
    successful_request_count INTEGER NOT NULL DEFAULT 0 CHECK (successful_request_count >= 0),
    body_response_count INTEGER NOT NULL DEFAULT 0 CHECK (body_response_count >= 0),
    bytes_served INTEGER NOT NULL DEFAULT 0 CHECK (bytes_served >= 0),
    last_used_at TEXT,
    -- The address and the client of the last download.
    last_address TEXT CHECK (last_address IS NULL OR length(last_address) BETWEEN 1 AND 64),
    last_client TEXT CHECK (last_client IS NULL OR last_client IN ('sing-box', 'mihomo', 'loon')),
    created_at TEXT NOT NULL CHECK (created_at <> ''),
    position INTEGER NOT NULL DEFAULT 0 CHECK (position >= 0)
) STRICT;

INSERT INTO subscription_keys (
    id, download_limit, label, token_sha256, enabled, expires_at, revoked_at,
    successful_request_count, body_response_count, bytes_served, last_used_at, created_at, position
)
SELECT id, download_limit, label, token_sha256, enabled, expires_at, revoked_at,
       successful_request_count, body_response_count, bytes_served, last_used_at, created_at, position
  FROM subscription_tokens;

CREATE TABLE subscription_key_secrets (
    token_id TEXT PRIMARY KEY REFERENCES subscription_keys(id) ON DELETE CASCADE,
    secret TEXT NOT NULL CHECK (length(secret) BETWEEN 1 AND 512)
) STRICT;

INSERT INTO subscription_key_secrets (token_id, secret)
SELECT token_id, secret FROM subscription_token_secrets;

DROP TABLE subscription_token_secrets;
DROP TABLE subscription_tokens;
DROP TABLE subscription_users;

ALTER TABLE subscription_keys RENAME TO subscription_tokens;
ALTER TABLE subscription_key_secrets RENAME TO subscription_token_secrets;
CREATE INDEX subscription_tokens_order ON subscription_tokens(position, id);

-- Rule sets in matching order: the first that matches takes the traffic to
-- its target. A set's lines are a JSON array the subscription service
-- validates: domains, parts of domains, address ranges and remote lists.
CREATE TABLE rule_sets (
    id TEXT PRIMARY KEY CHECK (length(id) BETWEEN 1 AND 128),
    position INTEGER NOT NULL UNIQUE CHECK (position >= 0),
    name TEXT NOT NULL UNIQUE COLLATE NOCASE CHECK (length(name) BETWEEN 1 AND 128),
    icon TEXT NOT NULL CHECK (length(icon) BETWEEN 1 AND 32),
    lines TEXT NOT NULL CHECK (
        json_valid(lines) AND json_type(lines) = 'array' AND length(CAST(lines AS BLOB)) <= 655360
    ),
    target_kind TEXT NOT NULL CHECK (target_kind IN ('auto', 'direct', 'block', 'node')),
    target_node_id TEXT REFERENCES subscription_nodes(id),
    backup_node_id TEXT REFERENCES subscription_nodes(id),
    CHECK ((target_kind = 'node') = (target_node_id IS NOT NULL)),
    CHECK (backup_node_id IS NULL OR (target_kind = 'node' AND backup_node_id <> target_node_id))
) STRICT;

CREATE INDEX rule_sets_target ON rule_sets(target_node_id);
CREATE INDEX rule_sets_backup ON rule_sets(backup_node_id);

-- Where the traffic no rule set matches goes, and when the rule list last
-- changed.
CREATE TABLE rule_final (
    id INTEGER PRIMARY KEY CHECK (id = 1),
    target_kind TEXT NOT NULL CHECK (target_kind IN ('auto', 'direct', 'block', 'node')),
    target_node_id TEXT REFERENCES subscription_nodes(id),
    backup_node_id TEXT REFERENCES subscription_nodes(id),
    updated_at TEXT NOT NULL CHECK (updated_at <> ''),
    CHECK ((target_kind = 'node') = (target_node_id IS NOT NULL)),
    CHECK (backup_node_id IS NULL OR (target_kind = 'node' AND backup_node_id <> target_node_id))
) STRICT;

INSERT INTO rule_final (id, target_kind, updated_at) VALUES (1, 'auto', strftime('%Y-%m-%dT%H:%M:%fZ', 'now'));

-- The remote lists rule sets name, as the panel last downloaded them: the
-- matches it read, one per line in the classical form, kept until the next
-- download that reads. A list no rule set names is deleted with the save
-- that dropped it.
CREATE TABLE rule_lists (
    source TEXT PRIMARY KEY CHECK (length(source) BETWEEN 1 AND 4096),
    content BLOB CHECK (content IS NULL OR length(content) <= 33554432),
    entry_count INTEGER NOT NULL DEFAULT 0 CHECK (entry_count >= 0),
    content_sha256 TEXT CHECK (content_sha256 IS NULL OR
        (length(content_sha256) = 64 AND content_sha256 NOT GLOB '*[^0-9a-f]*')),
    fetched_at TEXT,
    last_attempt_at TEXT,
    -- The code of the last failed download or read; cleared by the next success.
    last_error TEXT CHECK (last_error IS NULL OR length(last_error) BETWEEN 1 AND 128),
    next_refresh_at TEXT NOT NULL CHECK (next_refresh_at <> ''),
    CHECK ((content IS NULL) = (content_sha256 IS NULL)),
    CHECK ((content IS NULL) = (fetched_at IS NULL))
) STRICT;

-- The one subscription configuration every key receives.
CREATE TABLE subscription_profile (
    id INTEGER PRIMARY KEY CHECK (id = 1),
    name TEXT NOT NULL CHECK (length(name) BETWEEN 1 AND 128),
    -- How a client picks its entry: the fastest, or the one chosen in the client.
    entry_selection TEXT NOT NULL CHECK (entry_selection IN ('auto', 'manual')),
    update_hours INTEGER NOT NULL CHECK (update_hours IN (6, 12, 24, 72)),
    -- The DNS server that resolves domains the client reaches directly.
    direct_dns TEXT NOT NULL CHECK (direct_dns IN ('alidns', 'dnspod', 'system')),
    lan_direct INTEGER NOT NULL CHECK (lan_direct IN (0, 1)),
    block_stun INTEGER NOT NULL CHECK (block_stun IN (0, 1)),
    updated_at TEXT NOT NULL CHECK (updated_at <> '')
) STRICT;

INSERT INTO subscription_profile (id, name, entry_selection, update_hours, direct_dns, lan_direct, block_stun, updated_at)
VALUES (1, 'sing-box-panel', 'auto', 24, 'alidns', 1, 1, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'));

-- The fleet's pool nodes a client enters the network at, in order.
CREATE TABLE subscription_entries (
    node_id TEXT PRIMARY KEY REFERENCES subscription_nodes(id) ON DELETE CASCADE,
    position INTEGER NOT NULL UNIQUE CHECK (position >= 0)
) STRICT;

-- A node that leaves the pool releases every target that named it: a rule
-- set's falls back to blocking and the rest of the traffic to going direct,
-- so traffic never silently takes another node; a backup is dropped.
CREATE TRIGGER subscription_nodes_release_rules BEFORE DELETE ON subscription_nodes
BEGIN
    UPDATE rule_sets SET backup_node_id = NULL WHERE backup_node_id = OLD.id;
    UPDATE rule_sets SET target_kind = 'block', target_node_id = NULL, backup_node_id = NULL
     WHERE target_node_id = OLD.id;
    UPDATE rule_final SET backup_node_id = NULL WHERE backup_node_id = OLD.id;
    UPDATE rule_final SET target_kind = 'direct', target_node_id = NULL, backup_node_id = NULL
     WHERE target_node_id = OLD.id;
END;

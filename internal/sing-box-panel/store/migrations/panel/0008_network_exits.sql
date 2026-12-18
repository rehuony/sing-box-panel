-- Traffic a client hands to an entry leaves the network where the rules
-- send it: at a fleet node, which entries reach over a link to its network
-- inbound, or at an imported node an entry connects to. A target names a
-- fleet node or an imported pool node; a fleet inbound's pool node now stands
-- for its fleet node.
DROP TRIGGER subscription_nodes_release_rules;

CREATE TABLE rule_sets_next (
    id TEXT PRIMARY KEY CHECK (length(id) BETWEEN 1 AND 128),
    position INTEGER NOT NULL UNIQUE CHECK (position >= 0),
    name TEXT NOT NULL UNIQUE COLLATE NOCASE CHECK (length(name) BETWEEN 1 AND 128),
    icon TEXT NOT NULL CHECK (length(icon) BETWEEN 1 AND 32),
    lines TEXT NOT NULL CHECK (
        json_valid(lines) AND json_type(lines) = 'array' AND length(CAST(lines AS BLOB)) <= 655360
    ),
    target_kind TEXT NOT NULL CHECK (target_kind IN ('auto', 'direct', 'block', 'node')),
    -- A fleet node's ID or an imported pool node's ID.
    target_node_id TEXT CHECK (target_node_id IS NULL OR length(target_node_id) BETWEEN 1 AND 128),
    backup_node_id TEXT CHECK (backup_node_id IS NULL OR length(backup_node_id) BETWEEN 1 AND 128),
    CHECK ((target_kind = 'node') = (target_node_id IS NOT NULL)),
    CHECK (backup_node_id IS NULL OR (target_kind = 'node' AND backup_node_id <> target_node_id))
) STRICT;

INSERT INTO rule_sets_next (id, position, name, icon, lines, target_kind, target_node_id, backup_node_id)
SELECT id, position, name, icon, lines, target_kind, target, CASE WHEN backup = target THEN NULL ELSE backup END
  FROM (SELECT id, position, name, icon, lines, target_kind,
               coalesce((SELECT node_id FROM subscription_nodes WHERE subscription_nodes.id = target_node_id), target_node_id) AS target,
               coalesce((SELECT node_id FROM subscription_nodes WHERE subscription_nodes.id = backup_node_id), backup_node_id) AS backup
          FROM rule_sets);

DROP TABLE rule_sets;
ALTER TABLE rule_sets_next RENAME TO rule_sets;
CREATE INDEX rule_sets_target ON rule_sets(target_node_id);
CREATE INDEX rule_sets_backup ON rule_sets(backup_node_id);

CREATE TABLE rule_final_next (
    id INTEGER PRIMARY KEY CHECK (id = 1),
    target_kind TEXT NOT NULL CHECK (target_kind IN ('auto', 'direct', 'block', 'node')),
    target_node_id TEXT CHECK (target_node_id IS NULL OR length(target_node_id) BETWEEN 1 AND 128),
    backup_node_id TEXT CHECK (backup_node_id IS NULL OR length(backup_node_id) BETWEEN 1 AND 128),
    updated_at TEXT NOT NULL CHECK (updated_at <> ''),
    CHECK ((target_kind = 'node') = (target_node_id IS NOT NULL)),
    CHECK (backup_node_id IS NULL OR (target_kind = 'node' AND backup_node_id <> target_node_id))
) STRICT;

INSERT INTO rule_final_next (id, target_kind, target_node_id, backup_node_id, updated_at)
SELECT id, target_kind, target, CASE WHEN backup = target THEN NULL ELSE backup END, updated_at
  FROM (SELECT id, target_kind, updated_at,
               coalesce((SELECT node_id FROM subscription_nodes WHERE subscription_nodes.id = target_node_id), target_node_id) AS target,
               coalesce((SELECT node_id FROM subscription_nodes WHERE subscription_nodes.id = backup_node_id), backup_node_id) AS backup
          FROM rule_final);

DROP TABLE rule_final;
ALTER TABLE rule_final_next RENAME TO rule_final;

-- Where a rule set sends what enters at one entry, in place of its target.
CREATE TABLE rule_set_exceptions (
    rule_set_id TEXT NOT NULL REFERENCES rule_sets(id) ON DELETE CASCADE,
    entry_node_id TEXT NOT NULL REFERENCES nodes(id) ON DELETE CASCADE,
    position INTEGER NOT NULL CHECK (position >= 0),
    target_kind TEXT NOT NULL CHECK (target_kind IN ('auto', 'node')),
    target_node_id TEXT CHECK (target_node_id IS NULL OR length(target_node_id) BETWEEN 1 AND 128),
    CHECK ((target_kind = 'node') = (target_node_id IS NOT NULL)),
    PRIMARY KEY (rule_set_id, entry_node_id),
    UNIQUE (rule_set_id, position)
) STRICT;

CREATE INDEX rule_set_exceptions_target ON rule_set_exceptions(target_node_id);

-- The inbound other nodes reach a fleet node's exit through: its port and
-- the identity of its VLESS Reality listener. A node gains one when an entry
-- first sends traffic to it.
CREATE TABLE network_inbounds (
    node_id TEXT PRIMARY KEY REFERENCES nodes(id) ON DELETE CASCADE,
    port INTEGER NOT NULL CHECK (port BETWEEN 1 AND 65535),
    -- The site whose TLS handshake the listener borrows.
    server_name TEXT NOT NULL CHECK (length(server_name) BETWEEN 1 AND 253),
    private_key TEXT NOT NULL CHECK (length(private_key) = 43),
    public_key TEXT NOT NULL CHECK (length(public_key) = 43),
    short_id TEXT NOT NULL CHECK (length(short_id) = 16 AND short_id NOT GLOB '*[^0-9a-f]*'),
    user_id TEXT NOT NULL CHECK (length(user_id) = 36),
    created_at TEXT NOT NULL CHECK (created_at <> '')
) STRICT;

-- A node that leaves releases every target that named it: a rule set's
-- falls back to blocking and the rest of the traffic to going direct, so
-- traffic never silently takes another node; a backup and an exception are
-- dropped.
CREATE TRIGGER subscription_nodes_release_rules BEFORE DELETE ON subscription_nodes
BEGIN
    UPDATE rule_sets SET backup_node_id = NULL WHERE backup_node_id = OLD.id;
    UPDATE rule_sets SET target_kind = 'block', target_node_id = NULL, backup_node_id = NULL
     WHERE target_node_id = OLD.id;
    UPDATE rule_final SET backup_node_id = NULL WHERE backup_node_id = OLD.id;
    UPDATE rule_final SET target_kind = 'direct', target_node_id = NULL, backup_node_id = NULL
     WHERE target_node_id = OLD.id;
    DELETE FROM rule_set_exceptions WHERE target_node_id = OLD.id;
END;

CREATE TRIGGER nodes_release_rules BEFORE DELETE ON nodes
BEGIN
    UPDATE rule_sets SET backup_node_id = NULL WHERE backup_node_id = OLD.id;
    UPDATE rule_sets SET target_kind = 'block', target_node_id = NULL, backup_node_id = NULL
     WHERE target_node_id = OLD.id;
    UPDATE rule_final SET backup_node_id = NULL WHERE backup_node_id = OLD.id;
    UPDATE rule_final SET target_kind = 'direct', target_node_id = NULL, backup_node_id = NULL
     WHERE target_node_id = OLD.id;
    DELETE FROM rule_set_exceptions WHERE target_node_id = OLD.id;
END;

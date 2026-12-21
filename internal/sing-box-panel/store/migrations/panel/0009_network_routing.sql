-- Rule sets name matches only. Where traffic goes moves to the network's
-- routing: one document of policy groups, and of what the client, each fleet
-- node and each group of fleet nodes does with the traffic it takes: its
-- lines in the order they are tried, each to one place with the rule sets it
-- carries, and where the rest goes. The subscription configuration's entries
-- become the client's routing: the rule sets clients sent direct or blocked
-- keep doing so, and the rest goes to the entries, a group when there are
-- several. The entries send the rule sets that named a node out of it and the
-- rest where it went; a backup and an exception are dropped.
DROP TRIGGER subscription_nodes_release_rules;
DROP TRIGGER nodes_release_rules;

-- The fleet nodes clients entered at: the chosen entries, or every fleet node
-- when none was chosen.
CREATE TEMP TABLE migrate_entries AS
SELECT n.id AS node_id, n.name AS name, min(coalesce(e.position, 0)) AS position
  FROM nodes AS n
  LEFT JOIN subscription_nodes AS s ON s.node_id = n.id
  LEFT JOIN subscription_entries AS e ON e.node_id = s.id
 WHERE e.node_id IS NOT NULL OR NOT EXISTS (SELECT 1 FROM subscription_entries)
 GROUP BY n.id;

CREATE TEMP TABLE migrate_entry AS
SELECT CASE (SELECT count(*) FROM temp.migrate_entries)
           WHEN 0 THEN NULL
           WHEN 1 THEN (SELECT node_id FROM temp.migrate_entries)
           ELSE 'group_entry'
       END AS unit;

CREATE TEMP TABLE migrate_routing AS
WITH client_kinds(target, kind) AS (VALUES ('reject', 'block'), ('direct', 'direct')),
client_lines AS (
    SELECT target, min(position) AS first, json_group_array(id ORDER BY position) AS sets
      FROM rule_sets JOIN client_kinds ON client_kinds.kind = rule_sets.target_kind
     GROUP BY target
),
entry_targets AS (
    SELECT id, position,
           CASE WHEN target_kind = 'auto' OR target_node_id IN (SELECT node_id FROM temp.migrate_entries)
                THEN 'direct' ELSE target_node_id END AS target
      FROM rule_sets
     WHERE target_kind IN ('auto', 'node')
),
entry_lines AS (
    SELECT target, min(position) AS first, json_group_array(id ORDER BY position) AS sets
      FROM entry_targets GROUP BY target
),
final AS (
    SELECT target_kind, target_node_id, updated_at FROM rule_final WHERE id = 1
)
SELECT json_object(
    'groups', CASE WHEN (SELECT unit FROM temp.migrate_entry) = 'group_entry' THEN json_array(json_object(
        'id', 'group_entry', 'name', 'Entry', 'kind', 'fleet',
        'mode', CASE (SELECT entry_selection FROM subscription_profile WHERE id = 1) WHEN 'manual' THEN 'select' ELSE 'urltest' END,
        'members', json((SELECT json_group_array(node_id ORDER BY position, name COLLATE NOCASE, node_id) FROM temp.migrate_entries))
    )) ELSE json_array() END,
    'tables', json_array(
        json_object(
            'unit', 'client',
            'lines', json((SELECT json_group_array(json_object('target', target, 'sets', json(sets)) ORDER BY first) FROM client_lines)),
            'rest', CASE (SELECT target_kind FROM final)
                        WHEN 'direct' THEN 'direct'
                        WHEN 'block' THEN 'reject'
                        ELSE coalesce((SELECT unit FROM temp.migrate_entry), 'direct')
                    END
        )
    )
) AS document, (SELECT updated_at FROM final) AS updated_at,
(SELECT CASE WHEN (SELECT unit FROM temp.migrate_entry) IS NULL THEN NULL ELSE json_object(
    'unit', (SELECT unit FROM temp.migrate_entry),
    'lines', json((SELECT json_group_array(json_object('target', target, 'sets', json(sets)) ORDER BY first) FROM entry_lines)),
    'rest', CASE WHEN (SELECT target_kind FROM final) = 'node'
                  AND (SELECT target_node_id FROM final) NOT IN (SELECT node_id FROM temp.migrate_entries)
                 THEN (SELECT target_node_id FROM final) ELSE 'direct' END
) END) AS entry_table;

CREATE TABLE routing (
    id INTEGER PRIMARY KEY CHECK (id = 1),
    -- The groups and the tables as the subscription service validated them.
    document TEXT NOT NULL CHECK (
        json_valid(document) AND json_type(document) = 'object' AND length(CAST(document AS BLOB)) <= 1048576
    ),
    updated_at TEXT NOT NULL CHECK (updated_at <> '')
) STRICT;

INSERT INTO routing (id, document, updated_at)
SELECT 1,
       CASE WHEN entry_table IS NULL THEN json(document)
            ELSE json_set(document, '$.tables[#]', json(entry_table)) END,
       updated_at
  FROM temp.migrate_routing;

DROP TABLE temp.migrate_routing;
DROP TABLE temp.migrate_entry;
DROP TABLE temp.migrate_entries;

-- When the rule sets last changed.
CREATE TABLE rule_sets_state (
    id INTEGER PRIMARY KEY CHECK (id = 1),
    updated_at TEXT NOT NULL CHECK (updated_at <> '')
) STRICT;

INSERT INTO rule_sets_state (id, updated_at) SELECT 1, updated_at FROM rule_final WHERE id = 1;

DROP TABLE rule_set_exceptions;
DROP TABLE rule_final;

CREATE TABLE rule_sets_next (
    id TEXT PRIMARY KEY CHECK (length(id) BETWEEN 1 AND 128),
    position INTEGER NOT NULL UNIQUE CHECK (position >= 0),
    name TEXT NOT NULL UNIQUE COLLATE NOCASE CHECK (length(name) BETWEEN 1 AND 128),
    icon TEXT NOT NULL CHECK (length(icon) BETWEEN 1 AND 32),
    lines TEXT NOT NULL CHECK (
        json_valid(lines) AND json_type(lines) = 'array' AND length(CAST(lines AS BLOB)) <= 655360
    )
) STRICT;

INSERT INTO rule_sets_next (id, position, name, icon, lines) SELECT id, position, name, icon, lines FROM rule_sets;

DROP TABLE rule_sets;
ALTER TABLE rule_sets_next RENAME TO rule_sets;

DROP TABLE subscription_entries;

CREATE TABLE subscription_profile_next (
    id INTEGER PRIMARY KEY CHECK (id = 1),
    name TEXT NOT NULL CHECK (length(name) BETWEEN 1 AND 128),
    update_hours INTEGER NOT NULL CHECK (update_hours IN (6, 12, 24, 72)),
    -- The DNS server that resolves domains the client reaches directly.
    direct_dns TEXT NOT NULL CHECK (direct_dns IN ('alidns', 'dnspod', 'system')),
    lan_direct INTEGER NOT NULL CHECK (lan_direct IN (0, 1)),
    block_stun INTEGER NOT NULL CHECK (block_stun IN (0, 1)),
    updated_at TEXT NOT NULL CHECK (updated_at <> '')
) STRICT;

INSERT INTO subscription_profile_next (id, name, update_hours, direct_dns, lan_direct, block_stun, updated_at)
SELECT id, name, update_hours, direct_dns, lan_direct, block_stun, updated_at FROM subscription_profile;

DROP TABLE subscription_profile;
ALTER TABLE subscription_profile_next RENAME TO subscription_profile;

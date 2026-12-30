-- Public mappings are opt-in per local proxy port. Network listener addresses
-- and credentials belong only to the node-to-node path.
ALTER TABLE nodes ADD COLUMN public_ports TEXT NOT NULL DEFAULT '{}'
    CHECK (json_valid(public_ports) AND json_type(public_ports) = 'object');
ALTER TABLE nodes ADD COLUMN network_paused INTEGER NOT NULL DEFAULT 0 CHECK (network_paused IN (0, 1));

CREATE TABLE network_inbounds_next (
    node_id TEXT PRIMARY KEY REFERENCES nodes(id) ON DELETE CASCADE,
    port INTEGER NOT NULL CHECK (port BETWEEN 1 AND 65535),
    retiring_port INTEGER NOT NULL DEFAULT 0 CHECK (retiring_port BETWEEN 0 AND 65535 AND retiring_port <> port),
    advertised_host TEXT NOT NULL DEFAULT '' CHECK (length(advertised_host) <= 253),
    advertised_port INTEGER NOT NULL DEFAULT 0 CHECK (advertised_port BETWEEN 0 AND 65535),
    protocol TEXT NOT NULL DEFAULT 'vless' CHECK (protocol IN ('vless', 'shadowsocks')),
    server_name TEXT NOT NULL CHECK (length(server_name) BETWEEN 1 AND 253),
    private_key TEXT NOT NULL,
    public_key TEXT NOT NULL,
    short_id TEXT NOT NULL,
    password TEXT NOT NULL DEFAULT '',
    peers TEXT NOT NULL DEFAULT '{}' CHECK (json_valid(peers) AND json_type(peers) = 'object'),
    legacy_user_id TEXT NOT NULL DEFAULT '' CHECK (length(legacy_user_id) IN (0, 36)),
    created_at TEXT NOT NULL CHECK (created_at <> ''),
    CHECK (
        (protocol = 'vless' AND length(private_key) = 43 AND length(public_key) = 43
          AND length(short_id) = 16 AND short_id NOT GLOB '*[^0-9a-f]*' AND password = '')
        OR
        (protocol = 'shadowsocks' AND length(password) = 24 AND private_key = ''
          AND public_key = '' AND short_id = '' AND legacy_user_id = '')
    )
) STRICT;

-- The old shared UUID is accepted only during the upgrade of existing senders.
INSERT INTO network_inbounds_next (node_id, port, server_name, private_key, public_key, short_id, legacy_user_id, created_at)
SELECT node_id, port, server_name, private_key, public_key, short_id, user_id, created_at FROM network_inbounds;

DROP TABLE network_inbounds;
ALTER TABLE network_inbounds_next RENAME TO network_inbounds;

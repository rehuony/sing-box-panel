-- Widen the two choice constraints without changing the saved profile or its version.
CREATE TABLE subscription_profile_next (
    id INTEGER PRIMARY KEY CHECK (id = 1),
    name TEXT NOT NULL CHECK (length(name) BETWEEN 1 AND 128),
    update_hours INTEGER NOT NULL CHECK (update_hours IN (1, 3, 6, 12, 24, 48, 72)),
    direct_dns TEXT NOT NULL CHECK (direct_dns IN ('alidns', 'dnspod', 'cloudflare', 'google', 'system')),
    lan_direct INTEGER NOT NULL CHECK (lan_direct IN (0, 1)),
    block_stun INTEGER NOT NULL CHECK (block_stun IN (0, 1)),
    updated_at TEXT NOT NULL CHECK (updated_at <> '')
) STRICT;

INSERT INTO subscription_profile_next (id, name, update_hours, direct_dns, lan_direct, block_stun, updated_at)
SELECT id, name, update_hours, direct_dns, lan_direct, block_stun, updated_at FROM subscription_profile;

DROP TABLE subscription_profile;
ALTER TABLE subscription_profile_next RENAME TO subscription_profile;

package store

import (
	"database/sql"
	"errors"
	"fmt"
	"path/filepath"
	"testing"
	"time"

	"github.com/rehuony/sing-box-panel/internal/database"
)

func TestOpenRejectsForeignAndPreBaselineDatabasesWithoutConvertingData(t *testing.T) {
	cases := []struct {
		name        string
		id, version int
		want        error
	}{
		{"unidentified", 0, 0, database.ErrUnexpectedApplicationID},
		{"foreign", 123, 1, database.ErrUnexpectedApplicationID},
		// Written before the migration baseline: the same application, no migration history.
		{"pre-baseline", ApplicationID, 27, database.ErrSchemaUnsupported},
		{"pre-baseline-empty", ApplicationID, 0, database.ErrSchemaUnsupported},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			ctx := t.Context()
			path := filepath.Join(t.TempDir(), "panel.db")
			db, err := sql.Open("sqlite", path)
			if err != nil {
				t.Fatal(err)
			}
			defer db.Close()
			_, err = db.ExecContext(ctx, fmt.Sprintf("PRAGMA application_id=%d; PRAGMA user_version=%d; CREATE TABLE preserved(value TEXT); INSERT INTO preserved VALUES('untouched');", tc.id, tc.version))
			if err != nil {
				t.Fatal(err)
			}
			opened, err := Open(ctx, path)
			if opened != nil {
				opened.Close()
				t.Fatal("unsupported database opened")
			}
			if !errors.Is(err, tc.want) {
				t.Fatalf("Open: %v, want %v", err, tc.want)
			}
			var content string
			if err := db.QueryRowContext(ctx, "SELECT value FROM preserved").Scan(&content); err != nil || content != "untouched" {
				t.Fatalf("data changed: %q %v", content, err)
			}
			var count int
			if err := db.QueryRowContext(ctx, "SELECT count(*) FROM sqlite_schema WHERE name NOT LIKE 'sqlite_%'").Scan(&count); err != nil || count != 1 {
				t.Fatalf("schema changed: %d %v", count, err)
			}
			assertPragmaInt(t, ctx, db, 0, "user_version", tc.version)
			assertPragmaInt(t, ctx, db, 0, "application_id", tc.id)
		})
	}
}

func TestSubscriptionProfileChoiceMigrationKeepsSavedSettings(t *testing.T) {
	ctx := t.Context()
	path := filepath.Join(t.TempDir(), "panel.db")
	schema, err := Schema()
	if err != nil {
		t.Fatal(err)
	}
	schema.Migrations = schema.Migrations[:9]
	previous, err := database.Open(ctx, path, schema, false)
	if err != nil {
		t.Fatal(err)
	}
	_, err = previous.ExecContext(ctx, `UPDATE subscription_profile SET name = 'Travel', update_hours = 72,
		direct_dns = 'dnspod', lan_direct = 0, block_stun = 1, updated_at = '2026-01-01T00:00:00Z'`)
	if err := errors.Join(err, previous.Close()); err != nil {
		t.Fatal(err)
	}
	current, err := Open(ctx, path)
	if err != nil {
		t.Fatal(err)
	}
	defer current.Close()
	got, err := current.SubscriptionProfile(ctx)
	if err != nil || got.Name != "Travel" || got.UpdateHours != 72 || got.DirectDNS != "dnspod" || got.LANDirect || !got.BlockSTUN || got.UpdatedAt.Format(time.RFC3339) != "2026-01-01T00:00:00Z" {
		t.Fatalf("migrated profile: %+v, %v", got, err)
	}
}

func TestFreshSchemaContainsOnlyCurrentStorage(t *testing.T) {
	db := openTestStore(t, t.Context())
	var obsolete int
	if err := db.db.QueryRowContext(t.Context(), `SELECT count(*) FROM sqlite_schema WHERE name IN ('schema_migrations', 'panel_settings', 'tasks')`).Scan(&obsolete); err != nil || obsolete != 0 {
		t.Fatalf("obsolete storage objects: %d %v", obsolete, err)
	}
	// The CLI reports this name to operators as the configuration's storage.
	var reported int
	if err := db.db.QueryRowContext(t.Context(), `SELECT count(*) FROM sqlite_schema WHERE type = 'table' AND name = ?`, ConfigurationFileTable).Scan(&reported); err != nil || reported != 1 {
		t.Fatalf("configuration file table %q: %d %v", ConfigurationFileTable, reported, err)
	}
	var violations int
	rows, err := db.db.QueryContext(t.Context(), "PRAGMA foreign_key_check")
	if err != nil {
		t.Fatal(err)
	}
	defer rows.Close()
	for rows.Next() {
		violations++
	}
	if err := rows.Err(); err != nil || violations != 0 {
		t.Fatalf("foreign key violations: %d %v", violations, err)
	}
}

func TestNetworkLinkMigrationKeepsListenerAndLegacyCredential(t *testing.T) {
	ctx := t.Context()
	path := filepath.Join(t.TempDir(), "panel.db")
	schema, err := Schema()
	if err != nil {
		t.Fatal(err)
	}
	schema.Migrations = schema.Migrations[:10]
	old, err := database.Open(ctx, path, schema, false)
	if err != nil {
		t.Fatal(err)
	}
	_, err = old.ExecContext(ctx, `INSERT INTO nodes (id,name,public_key,created_at,enrolled_at) VALUES
	('node_exit','exit',zeroblob(32),'2026-01-01T00:00:00Z','2026-01-01T00:00:00Z');
	INSERT INTO network_inbounds VALUES('node_exit',24444,'site.example',printf('%043d',1),printf('%043d',2),
	'0123456789abcdef','00112233-4455-4667-8899-aabbccddeeff','2026-01-01T00:00:00Z')`)
	if err := errors.Join(err, old.Close()); err != nil {
		t.Fatal(err)
	}
	current, err := Open(ctx, path)
	if err != nil {
		t.Fatal(err)
	}
	defer current.Close()
	got, err := current.NetworkInbound(ctx, "node_exit")
	if err != nil || got.LegacyUserID != "00112233-4455-4667-8899-aabbccddeeff" || got.Port != 24444 || got.Protocol != "vless" ||
		got.ServerName != "site.example" || got.ShortID != "0123456789abcdef" || got.PrivateKey != fmt.Sprintf("%043d", 1) || got.PublicKey != fmt.Sprintf("%043d", 2) || len(got.Peers) != 0 {
		t.Fatalf("migration changed identity: %v", err)
	}
}

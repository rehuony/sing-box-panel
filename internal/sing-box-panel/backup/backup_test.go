// SPDX-License-Identifier: GPL-3.0-or-later

package backup

import (
	"archive/tar"
	"bytes"
	"compress/gzip"
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"io"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/rehuony/sing-box-panel/internal/sing-box-panel/settings"
	"github.com/rehuony/sing-box-panel/internal/sing-box-panel/store"
	"github.com/rehuony/sing-box-panel/internal/sing-box-panel/testutil"
)

// panel is one panel installation in a test: its settings file and data
// directory.
type panel struct {
	settingsPath, dataDir string
}

func newPanel(t *testing.T, port int, prepare func(*store.Store)) panel {
	t.Helper()
	root := t.TempDir()
	installation := panel{settingsPath: filepath.Join(root, "setting.json"), dataDir: filepath.Join(root, "data")}
	if err := os.Mkdir(installation.dataDir, 0o700); err != nil {
		t.Fatal(err)
	}
	value := settings.Defaults()
	value.DataDir, value.Server.Port = installation.dataDir, port
	value.Auth = settings.Auth{Email: testutil.AdminEmail, PasswordHash: testutil.ChangedPasswordHash}
	raw, err := json.MarshalIndent(value, "", "  ")
	if err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(installation.settingsPath, raw, 0o600); err != nil {
		t.Fatal(err)
	}
	database, err := store.Open(t.Context(), filepath.Join(installation.dataDir, store.PanelFile))
	if err != nil {
		t.Fatal(err)
	}
	if prepare != nil {
		prepare(database)
	}
	if err := database.Close(); err != nil {
		t.Fatal(err)
	}
	return installation
}

func (installation panel) service(now time.Time) *Service {
	return New(Options{
		DataDir: installation.dataDir, SettingsPath: installation.settingsPath, PanelVersion: "v1.2.3",
		Document: func(context.Context) ([]byte, error) { return settings.Read(installation.settingsPath) },
		Now:      func() time.Time { return now },
	})
}

// TestBackupRestoresAnotherPanelAtStartup moves a panel to another host:
// an encrypted backup of its database and settings is verified, staged and
// applied before the target opens its databases, keeping the target's
// listener and data directory and backing the target up first.
func TestBackupRestoresAnotherPanelAtStartup(t *testing.T) {
	ctx := t.Context()
	now := time.Date(2026, time.November, 27, 10, 0, 0, 0, time.UTC)
	source := newPanel(t, 3100, func(database *store.Store) {
		node := testutil.CreateNode(t, database, "edge")
		execute(t, database,
			`INSERT INTO subscription_sources (id, name, kind, content, content_sha256, content_format, content_at, created_at, updated_at)
             VALUES ('source', 'Imported', 'file', X'78', '`+strings.Repeat("0", 64)+`', 'share-links', 'now', 'now', 'now')`,
			`INSERT INTO subscription_nodes (id, source_id, origin_key, origin_name, display_name, protocol, outbound_json, position, created_at, updated_at)
             VALUES ('imported', 'source', 'us', 'US', 'US', 'trojan', '{}', 0, 'now', 'now')`,
			`INSERT INTO rule_sets (id, position, name, icon, lines) VALUES ('rs-a', 0, 'Streaming', 'film', '[]')`,
			`UPDATE routing SET document = '{"groups":[],"tables":[{"unit":"client","lines":[{"target":"imported","sets":["rs-a"]}],"rest":"`+node+`"}]}'`)
	})
	target := newPanel(t, 3200, func(database *store.Store) {
		node := testutil.CreateNode(t, database, "home")
		execute(t, database,
			`INSERT INTO rule_sets (id, position, name, icon, lines) VALUES ('rs-b', 0, 'Office', 'layers', '[]')`,
			`INSERT INTO subscription_nodes (id, node_id, origin_key, origin_name, display_name, protocol, outbound_json, position, created_at, updated_at)
             VALUES ('p1', '`+node+`', 'in', 'in', 'Home', 'vless', '{}', 0, 'now', 'now')`,
			`INSERT INTO traffic_days (node_id, day_start, inbound_bytes, outbound_bytes, first_observed_at, last_sample_at)
             VALUES ('`+node+`', '2026-11-26', 1, 1, 'a', 'b')`,
		)
	})
	partial := []Category{CategoryRuleSets, CategoryNodes}
	info, err := source.service(now).Create(ctx, CreateOptions{Kind: KindManual, Categories: partial})
	if err != nil {
		t.Fatalf("Create: %v", err)
	}
	if !slices.Equal(info.Categories, []Category{CategoryNodes, CategoryRuleSets}) || info.Counts.RuleSets != 1 {
		t.Fatalf("backup = %+v", info)
	}
	restore := target.service(now.Add(time.Hour))
	file, err := os.Open(filepath.Join(source.dataDir, DirectoryName, info.Name))
	if err != nil {
		t.Fatal(err)
	}
	staged, err := restore.Stage(ctx, file, "")
	_ = file.Close()
	if err != nil || staged.Server != nil {
		t.Fatalf("Stage = %+v, %v", staged, err)
	}
	if _, err := restore.Plan(ctx, staged.ID, []Category{CategorySettings}); !errors.Is(err, ErrCategories) {
		t.Fatalf("Plan of a category the backup lacks: %v", err)
	}
	if plan, err := restore.Plan(ctx, staged.ID, []Category{CategoryRuleSets}); err != nil || plan.Effects != (store.MergeEffects{RejectedLines: 1, DirectRests: 1}) {
		t.Fatalf("Plan of the rule sets = %+v, %v", plan, err)
	}
	plan, err := restore.Plan(ctx, staged.ID, partial)
	// The fleet node the rest went to comes with the nodes; the imported
	// node stays behind with the source's subscriptions.
	want := store.MergeEffects{PoolNodes: 1, RejectedLines: 1, HistoryNodes: 1}
	if err != nil || plan.Effects != want || plan.SignsOut {
		t.Fatalf("Plan = %+v, %v", plan, err)
	}
	if _, err := restore.RequestRestore(ctx, staged.ID, false, partial); err != nil {
		t.Fatalf("RequestRestore: %v", err)
	}
	applied, err := ApplyPending(ctx, target.settingsPath, target.dataDir)
	if err != nil || applied == nil || applied.Skipped != "" || applied.Effects != want {
		t.Fatalf("ApplyPending = %+v, %v", applied, err)
	}
	database, err := store.Open(ctx, filepath.Join(target.dataDir, store.PanelFile))
	if err != nil {
		t.Fatal(err)
	}
	defer database.Close()
	var got string
	err = database.WithTx(ctx, func(tx *sql.Tx) error {
		return tx.QueryRowContext(ctx, `SELECT
            (SELECT group_concat(name) FROM nodes) || '|' ||
            (SELECT group_concat(name) FROM rule_sets) || '|' ||
            (SELECT json_extract(document, '$.tables[0].lines[0].target') FROM routing) || '|' ||
            (SELECT count(*) FROM subscription_nodes) || '|' ||
            (SELECT count(*) FROM traffic_days)`).Scan(&got)
	})
	// The routing still names the imported node, and lets it go when read.
	if err != nil || got != "edge|Streaming|imported|0|0" {
		t.Fatalf("restored records = %q, %v", got, err)
	}
	if kept, err := settings.Load(target.settingsPath); err != nil || kept.Server.Port != 3200 {
		t.Fatalf("settings = %+v, %v", kept.Server, err)
	}
}

// TestScheduledBackupRestoresHistoryWithoutRawSamples: a scheduled backup
// holds the history but its raw traffic samples, and restoring that history
// leaves no raw samples, those taken since the backup included, while the
// daily traffic and the checkpoint the next delta starts from return as
// backed up.
func TestScheduledBackupRestoresHistoryWithoutRawSamples(t *testing.T) {
	ctx := t.Context()
	now := time.Date(2026, time.November, 27, 10, 0, 0, 0, time.UTC)
	day := time.Date(2026, time.November, 27, 0, 0, 0, 0, time.UTC)
	var node string
	sample := func(database *store.Store, at time.Time, total int64) {
		t.Helper()
		if _, err := database.RecordTrafficSample(ctx, store.TrafficSampleInput{
			NodeID: node, InstanceID: "instance-a", ActivationBundleID: "bundle-a", PID: 101, ProcessStartToken: "process",
			PeriodStart: day, PeriodEnd: day.AddDate(0, 1, 0), SampledAt: at, UploadTotal: total, DownloadTotal: 2 * total,
		}); err != nil {
			t.Fatal(err)
		}
	}
	installation := newPanel(t, 3100, func(database *store.Store) {
		node = testutil.CreateNode(t, database, "edge")
		sample(database, now.Add(-2*time.Minute), 100)
		sample(database, now.Add(-time.Minute), 150)
	})
	service := installation.service(now)
	info, err := service.Create(ctx, CreateOptions{Kind: KindScheduled, Categories: DefaultCategories})
	if err != nil {
		t.Fatalf("Create: %v", err)
	}
	history := func() string {
		t.Helper()
		database, err := store.Open(ctx, filepath.Join(installation.dataDir, store.PanelFile))
		if err != nil {
			t.Fatal(err)
		}
		defer database.Close()
		var got string
		err = database.WithTx(ctx, func(tx *sql.Tx) error {
			return tx.QueryRowContext(ctx, `SELECT
                (SELECT count(*) FROM traffic_samples) || '|' ||
                (SELECT inbound_bytes || '/' || outbound_bytes FROM traffic_days) || '|' ||
                (SELECT last_upload_total FROM traffic_checkpoint)`).Scan(&got)
		})
		if err != nil {
			t.Fatal(err)
		}
		return got
	}
	database, err := store.Open(ctx, filepath.Join(installation.dataDir, store.PanelFile))
	if err != nil {
		t.Fatal(err)
	}
	sample(database, now, 200)
	if err := database.Close(); err != nil {
		t.Fatal(err)
	}
	if got := history(); got != "3|200/100|200" {
		t.Fatalf("history before the restore = %s", got)
	}
	file, err := os.Open(filepath.Join(service.Directory(), info.Name))
	if err != nil {
		t.Fatal(err)
	}
	staged, err := service.Stage(ctx, file, "")
	_ = file.Close()
	if err != nil {
		t.Fatalf("Stage: %v", err)
	}
	if _, err := service.RequestRestore(ctx, staged.ID, false, []Category{CategoryHistory}); err != nil {
		t.Fatalf("RequestRestore: %v", err)
	}
	if applied, err := ApplyPending(ctx, installation.settingsPath, installation.dataDir); err != nil || applied == nil || applied.Skipped != "" {
		t.Fatalf("ApplyPending = %+v, %v", applied, err)
	}
	if got := history(); got != "0|100/50|150" {
		t.Fatalf("restored history = %s, want no samples and the backed-up days and checkpoint", got)
	}
}

// TestEncryptedBackupRefusesAnAlteredManifest refuses an encrypted backup
// whose readable manifest no longer matches the one inside its payload.
func TestEncryptedBackupRefusesAnAlteredManifest(t *testing.T) {
	ctx := t.Context()
	installation := newPanel(t, 3100, nil)
	service := installation.service(time.Now())
	info, err := service.Create(ctx, CreateOptions{Kind: KindManual, Categories: DefaultCategories, Passphrase: "correct horse"})
	if err != nil {
		t.Fatal(err)
	}
	raw, err := os.ReadFile(filepath.Join(service.Directory(), info.Name))
	if err != nil {
		t.Fatal(err)
	}
	compressed, err := gzip.NewReader(bytes.NewReader(raw))
	if err != nil {
		t.Fatal(err)
	}
	reader := tar.NewReader(compressed)
	var entries []tarEntry
	for {
		header, err := reader.Next()
		if errors.Is(err, io.EOF) {
			break
		}
		if err != nil {
			t.Fatal(err)
		}
		content, err := io.ReadAll(reader)
		if err != nil {
			t.Fatal(err)
		}
		if header.Name == manifestName {
			content = bytes.Replace(content, []byte(`"keys": 0`), []byte(`"keys": 9`), 1)
		}
		entries = append(entries, tarEntry{header.Name, int64(len(content)), bytes.NewReader(content)})
	}
	var altered bytes.Buffer
	manifest, _ := io.ReadAll(entries[0].reader)
	if err := writeTar(&altered, gzip.NoCompression, time.Now(), manifest, "", nil, entries[1]); err != nil {
		t.Fatal(err)
	}
	if _, err := service.Stage(ctx, &altered, "correct horse"); !errors.Is(err, ErrInvalid) {
		t.Fatalf("Stage error = %v, want ErrInvalid", err)
	}
}

func execute(t *testing.T, database *store.Store, statements ...string) {
	t.Helper()
	err := database.WithTx(t.Context(), func(tx *sql.Tx) error {
		for _, statement := range statements {
			if _, err := tx.ExecContext(t.Context(), statement); err != nil {
				return err
			}
		}
		return nil
	})
	if err != nil {
		t.Fatal(err)
	}
}

package store

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"time"

	"github.com/rehuony/sing-box-panel/internal/database"
)

const (
	// ApplicationID identifies the current incompatible storage epoch.
	ApplicationID = 0x53425034
)

// retiredLogFiles are the files of the log database that earlier versions
// kept beside the panel database. The panel keeps no log of its own: its
// events go to the service's output.
var retiredLogFiles = []string{"logs.db", "logs.db-wal", "logs.db-shm"}

// Store owns the panel database.
type Store struct {
	db     *sql.DB
	handle *database.DB
}

// Open opens (or creates) the panel database at path, applies the
// migrations it has not recorded, verifies its identity, and returns a shared
// connection pool.
//
// The parent directory must already exist. Directory creation and ownership are
// responsibilities of the application composition root.
func Open(ctx context.Context, path string) (*Store, error) {
	return open(ctx, path, false)
}

// OpenForMigration excludes every other database owner while storage moves.
func OpenForMigration(ctx context.Context, path string) (*Store, error) {
	return open(ctx, path, true)
}

func open(ctx context.Context, path string, exclusive bool) (*Store, error) {
	schema, err := Schema()
	if err != nil {
		return nil, err
	}
	handle, err := database.Open(ctx, path, schema, exclusive)
	if err != nil {
		return nil, err
	}
	store := &Store{db: handle.DB, handle: handle}
	// The directory lock is held, so no other panel process has them open.
	// A file left behind holds nothing the panel reads.
	for _, name := range retiredLogFiles {
		_ = os.Remove(filepath.Join(filepath.Dir(handle.Path()), name))
	}
	if _, err := handle.ExecContext(ctx, `DELETE FROM auth_sessions WHERE expires_at <= ?`, time.Now().Unix()); err != nil {
		return nil, errors.Join(fmt.Errorf("clean expired sessions: %w", err), store.Close())
	}
	return store, nil
}

// Close releases all database connections owned by the store.
func (s *Store) Close() error {
	if s == nil {
		return nil
	}
	return s.handle.Close()
}

// Path returns the absolute local filesystem path of the panel database.
func (s *Store) Path() string {
	if s == nil {
		return ""
	}
	return s.handle.Path()
}

// WithTx executes fn in a short IMMEDIATE SQLite transaction. The callback
// must only perform database work needed for one invariant; callers must keep
// network, child-process, and filesystem effects outside this boundary.
func (s *Store) WithTx(ctx context.Context, fn func(*sql.Tx) error) error {
	if s == nil {
		return errors.New("SQLite store is not open")
	}
	return s.handle.WithTx(ctx, fn)
}

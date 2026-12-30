// SPDX-License-Identifier: GPL-3.0-or-later

package nodeconfig

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"regexp"
	"time"

	"github.com/rehuony/sing-box-panel/internal/configuration"
	"github.com/rehuony/sing-box-panel/internal/database"
	"github.com/rehuony/sing-box-panel/internal/sing-box-panel/store"
)

var ErrConfigurationNotSaved = errors.New("no sing-box configuration has been saved; save one in the Web UI before enabling or checking a core")

// Content is always text, so invalid JSON and large numbers cross the browser
// boundary without alteration. SyntaxValid does not claim binary validation.
// EffectiveRevisionID is the revision the panel sends the node: the saved
// one with the network's part, or the saved one itself.
type ConfigurationFile struct {
	Revision            int64      `json:"revision"`
	Content             string     `json:"content"`
	CanonicalRevisionID string     `json:"canonical_revision_id,omitempty"`
	EffectiveRevisionID string     `json:"effective_revision_id,omitempty"`
	SyntaxValid         bool       `json:"syntax_valid"`
	UpdatedAt           *time.Time `json:"updated_at,omitempty"`
}

type ConfigurationFileWrite struct {
	Revision int64  `json:"revision"`
	Content  string `json:"content"`
}

func configurationFileView(file store.ConfigurationFile) ConfigurationFile {
	_, err := configuration.Parse([]byte(file.Content))
	result := ConfigurationFile{Revision: file.Revision, Content: file.Content, CanonicalRevisionID: file.CanonicalRevisionID, SyntaxValid: err == nil}
	if !file.UpdatedAt.IsZero() {
		result.UpdatedAt = &file.UpdatedAt
	}
	return result
}

func (application *Service) ConfigurationFile(ctx context.Context, nodeID string) (ConfigurationFile, error) {
	file, err := application.database.ConfigurationFile(ctx, nodeID)
	if err != nil {
		return ConfigurationFile{}, err
	}
	return application.fileView(ctx, nodeID, file), nil
}

// fileView is a saved file with the revision the panel sends for it.
func (application *Service) fileView(ctx context.Context, nodeID string, file store.ConfigurationFile) ConfigurationFile {
	view := configurationFileView(file)
	if view.CanonicalRevisionID != "" {
		// A configuration the network cannot join keeps its own revision
		// here; sending it reports why.
		view.EffectiveRevisionID = view.CanonicalRevisionID
		if effective, _, err := application.effectiveRevision(ctx, nodeID, false); err == nil {
			view.EffectiveRevisionID = effective.ID
		}
	}
	return view
}

func (application *Service) SaveConfigurationFile(ctx context.Context, nodeID string, input ConfigurationFileWrite) (ConfigurationFile, error) {
	update, err := store.NewConfigurationFileUpdate(application.random, application.now(), input.Revision, input.Content)
	if err != nil {
		return ConfigurationFile{}, err
	}
	file, err := application.database.SaveConfigurationFile(ctx, nodeID, update.ExpectedRevision, update.Content, update.Revision)
	if err != nil {
		return ConfigurationFile{}, err
	}
	return application.fileView(ctx, nodeID, file), nil
}

// reportedRevisionID matches the revision IDs the panel issues.
var reportedRevisionID = regexp.MustCompile(`^rev_[0-9a-f]{32}$`)

// SeedConfigurationFile saves the configuration nodeID already runs as its
// file, under the revision ID the node reports for it, so the panel holds the
// revision the node applies and publishes its inbounds without a restart. A
// malformed ID, or one the panel already uses, is replaced by a new one, and
// so is the ID of a configuration that carried the network's part, which the
// file leaves out.
func (application *Service) SeedConfigurationFile(ctx context.Context, nodeID string, expected int64, revisionID, content string) (ConfigurationFile, error) {
	if application.network != nil {
		if stripped, removed, err := application.network.StripNetwork([]byte(content)); err == nil && removed {
			content, revisionID = string(stripped), ""
		}
	}
	update, err := store.NewConfigurationFileUpdate(application.random, application.now(), expected, content)
	if err != nil {
		return ConfigurationFile{}, err
	}
	if reportedRevisionID.MatchString(revisionID) {
		_, err := application.database.GetCanonicalRevision(ctx, revisionID)
		switch {
		case errors.Is(err, store.ErrCanonicalRevisionNotFound):
			update.Revision.ID = revisionID
		case err != nil:
			return ConfigurationFile{}, err
		}
	}
	file, err := application.database.SaveConfigurationFile(ctx, nodeID, update.ExpectedRevision, update.Content, update.Revision)
	if err != nil {
		return ConfigurationFile{}, err
	}
	return application.fileView(ctx, nodeID, file), nil
}

// CurrentRevision returns the revision of nodeID's saved file, which must
// parse, and the file revision it belongs to.
func (application *Service) CurrentRevision(ctx context.Context, nodeID string) (store.CanonicalRevision, int64, error) {
	file, err := application.database.ConfigurationFile(ctx, nodeID)
	if err != nil {
		return store.CanonicalRevision{}, 0, err
	}
	if file.Revision == 0 {
		return store.CanonicalRevision{}, 0, ErrConfigurationNotSaved
	}
	if file.CanonicalRevisionID == "" {
		return store.CanonicalRevision{}, 0, store.ErrConfigurationFileUnparsed
	}
	revision, err := application.database.GetCanonicalRevision(ctx, file.CanonicalRevisionID)
	return revision, file.Revision, err
}

// EffectiveDraft prepares the same bytes as a saved file without creating a revision.
func (application *Service) EffectiveDraft(ctx context.Context, nodeID, content string) ([]byte, error) {
	document, err := configuration.Parse([]byte(content))
	if err != nil {
		return nil, err
	}
	return application.composeNetwork(ctx, nodeID, document.CanonicalJSON())
}

func (application *Service) composeNetwork(ctx context.Context, nodeID string, document []byte) ([]byte, error) {
	if application.network == nil {
		return document, nil
	}
	return application.network.ComposeNetwork(ctx, nodeID, document)
}

// EffectiveRevision returns the revision the panel sends nodeID: its saved
// revision with the network's part, recorded once, or the saved revision
// when the network adds nothing; and the file revision it belongs to.
func (application *Service) EffectiveRevision(ctx context.Context, nodeID string) (store.CanonicalRevision, int64, error) {
	return application.effectiveRevision(ctx, nodeID, true)
}

func (application *Service) effectiveRevision(ctx context.Context, nodeID string, record bool) (store.CanonicalRevision, int64, error) {
	base, fileRevision, err := application.CurrentRevision(ctx, nodeID)
	if err != nil {
		return base, fileRevision, err
	}
	composed, err := application.composeNetwork(ctx, nodeID, base.Document)
	if err != nil {
		return store.CanonicalRevision{}, 0, err
	}
	revision := composedRevision(base, composed)
	if record {
		revision, err = application.RecordComposition(ctx, nodeID, revision)
	}
	return revision, fileRevision, err
}

func composedID(parent string, document []byte) string {
	digest := sha256.New()
	digest.Write([]byte(parent))
	digest.Write([]byte{0})
	digest.Write(document)
	return "rev_" + hex.EncodeToString(digest.Sum(nil))[:32]
}

func composedRevision(base store.CanonicalRevision, document []byte) store.CanonicalRevision {
	if bytes.Equal(document, base.Document) {
		return base
	}
	return store.CanonicalRevision{ID: composedID(base.ID, document), ParentID: base.ID, Document: document}
}

// RecordComposition stores a freshly composed revision before sending it.
// Reusing the manual base needs no new record.
func (application *Service) RecordComposition(ctx context.Context, nodeID string, revision store.CanonicalRevision) (store.CanonicalRevision, error) {
	if revision.Sequence != 0 {
		return revision, nil
	}
	commandID, err := database.NewID(application.random, "cmd")
	if err != nil {
		return store.CanonicalRevision{}, err
	}
	return application.database.SaveComposedRevision(ctx, nodeID, revision.ParentID, store.NewCanonicalRevision{
		ID: revision.ID, SchemaVersion: configuration.SchemaVersion, Document: revision.Document, CommandID: commandID, CreatedAt: application.now(),
	})
}

// NetworkRevision replaces only the network overlay of an applied revision.
// Manual revisions have parents too. Only a deterministic composition ID
// identifies a parent as the original, byte-exact base of an overlay.
func (application *Service) NetworkRevision(ctx context.Context, node store.NetworkNode, compose func(string, []byte) ([]byte, error)) (store.CanonicalRevision, error) {
	base, err := NetworkBase(ctx, application.database, node)
	if err != nil {
		return store.CanonicalRevision{}, err
	}
	document, err := compose(node.ID, base.Document)
	if err != nil {
		return store.CanonicalRevision{}, err
	}
	return composedRevision(base, document), nil
}

// NetworkBase returns the exact running manual document for a rollout or preflight.
func NetworkBase(ctx context.Context, database *store.Store, node store.NetworkNode) (store.CanonicalRevision, error) {
	base, err := database.NodeRevision(ctx, node.ID, node.AppliedRevisionID)
	if err != nil {
		return store.CanonicalRevision{}, err
	}
	if base.ParentID != "" && composedID(base.ParentID, base.Document) == base.ID {
		return database.NodeRevision(ctx, node.ID, base.ParentID)
	}
	return base, nil
}

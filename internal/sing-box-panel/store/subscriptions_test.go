// SPDX-License-Identifier: GPL-3.0-or-later

package store

import (
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"slices"
	"strings"
	"testing"
	"time"
)

func TestSubscriptionTokenHashRotationRevocationAndExpiry(t *testing.T) {
	ctx := testContext(t)
	database := openTestStore(t, ctx)
	now := time.Date(2026, time.August, 26, 10, 0, 0, 0, time.UTC)
	expires := now.Add(time.Hour)
	original, err := database.CreateSubscriptionToken(ctx, SubscriptionToken{
		ID: "token-original", Label: "original", Enabled: true,
		TokenSHA256: testTokenDigest("original-secret"),
		ExpiresAt:   &expires, CreatedAt: now.Add(time.Second),
	})
	if err != nil {
		t.Fatal(err)
	}
	var persistedDigest string
	if err := database.db.QueryRowContext(
		ctx,
		`SELECT token_sha256 FROM subscription_tokens WHERE id = ?`,
		original.ID,
	).Scan(&persistedDigest); err != nil {
		t.Fatal(err)
	}
	if persistedDigest != testTokenDigest("original-secret") || strings.Contains(persistedDigest, "original-secret") {
		t.Fatalf("persisted token material = %q, want only SHA-256", persistedDigest)
	}
	if !original.Active(now.Add(time.Minute)) || original.Active(expires) {
		t.Fatalf("token activity was not expiry-exclusive: %+v", original)
	}
	active, err := database.FindActiveSubscriptionToken(ctx, original.TokenSHA256, now.Add(time.Minute))
	if err != nil || active.ID != original.ID {
		t.Fatalf("active lookup = %+v, err=%v", active, err)
	}
	if _, err := database.FindActiveSubscriptionToken(ctx, original.TokenSHA256, expires); !errors.Is(err, ErrSubscriptionTokenInactive) {
		t.Fatalf("expired token lookup error = %v", err)
	}
	if _, err := database.CreateSubscriptionToken(ctx, SubscriptionToken{
		ID: "token-duplicate", Label: "duplicate", Enabled: true,
		TokenSHA256: original.TokenSHA256, CreatedAt: now.Add(2 * time.Second),
	}); !errors.Is(err, ErrSubscriptionTokenExists) {
		t.Fatalf("duplicate token digest error = %v", err)
	}

	rotationAt := now.Add(2 * time.Minute)
	newExpiry := now.Add(2 * time.Hour)
	rotation, err := database.RotateSubscriptionToken(ctx, original.ID, SubscriptionToken{
		ID: "token-rotated", Label: original.Label, Enabled: true,
		TokenSHA256: testTokenDigest("rotated-secret"),
		ExpiresAt:   &newExpiry,
	}, rotationAt)
	if err != nil {
		t.Fatal(err)
	}
	if rotation.Revoked.RevokedAt == nil || !rotation.Revoked.RevokedAt.Equal(rotationAt) ||
		!rotation.Created.Active(rotationAt) {
		t.Fatalf("rotation = %+v", rotation)
	}
	if _, err := database.FindActiveSubscriptionToken(ctx, original.TokenSHA256, rotationAt); !errors.Is(err, ErrSubscriptionTokenInactive) {
		t.Fatalf("rotated old token error = %v", err)
	}
	if found, err := database.FindActiveSubscriptionToken(ctx, rotation.Created.TokenSHA256, rotationAt); err != nil || found.ID != rotation.Created.ID {
		t.Fatalf("rotated new token = %+v, err=%v", found, err)
	}

	rollbackCandidate, err := database.CreateSubscriptionToken(ctx, SubscriptionToken{
		ID: "token-rollback", Label: "rollback", Enabled: true,
		TokenSHA256: testTokenDigest("rollback-secret"),
		CreatedAt:   now.Add(3 * time.Minute),
	})
	if err != nil {
		t.Fatal(err)
	}
	if _, err := database.RotateSubscriptionToken(ctx, rollbackCandidate.ID, SubscriptionToken{
		ID: "token-collision", Label: rollbackCandidate.Label, Enabled: true,
		TokenSHA256: rotation.Created.TokenSHA256,
	}, now.Add(4*time.Minute)); !errors.Is(err, ErrSubscriptionTokenExists) {
		t.Fatalf("colliding rotation error = %v", err)
	}
	unchanged, err := database.GetSubscriptionToken(ctx, rollbackCandidate.ID)
	if err != nil || unchanged.RevokedAt != nil {
		t.Fatalf("failed rotation was not rolled back: %+v, err=%v", unchanged, err)
	}

	revoked, err := database.RevokeSubscriptionToken(ctx, rotation.Created.ID, now.Add(5*time.Minute))
	if err != nil || revoked.RevokedAt == nil {
		t.Fatalf("revoke = %+v, err=%v", revoked, err)
	}
	repeated, err := database.RevokeSubscriptionToken(ctx, rotation.Created.ID, now.Add(6*time.Minute))
	if err != nil || repeated.RevokedAt == nil || !repeated.RevokedAt.Equal(*revoked.RevokedAt) {
		t.Fatalf("idempotent revoke = %+v, err=%v", repeated, err)
	}

	// The replacement holds the rotated key's place; the failed rotation moved nothing.
	tokens, err := database.ListSubscriptionTokens(ctx)
	if err != nil || len(tokens) != 3 || tokens[0].ID != rotation.Created.ID || tokens[1].ID != original.ID || tokens[2].ID != rollbackCandidate.ID {
		t.Fatalf("ordered tokens = %+v, err=%v", tokens, err)
	}
}

// TestSubscriptionTokenRotationKeepsItsPlace keeps a key where the user put
// it across a rotation: the replacement takes its place, the revoked key
// follows it and later keys move down one. The IDs sort against that order,
// so a tie between positions shows.
func TestSubscriptionTokenRotationKeepsItsPlace(t *testing.T) {
	ctx := testContext(t)
	database := openTestStore(t, ctx)
	now := time.Date(2026, time.August, 26, 13, 0, 0, 0, time.UTC)
	for index, id := range []string{"key-z", "key-y", "key-x"} {
		if _, err := database.CreateSubscriptionToken(ctx, SubscriptionToken{
			ID: id, Label: id, Enabled: true, TokenSHA256: testTokenDigest(id), CreatedAt: now.Add(time.Duration(index) * time.Second),
		}); err != nil {
			t.Fatal(err)
		}
	}
	if _, err := database.RotateSubscriptionToken(ctx, "key-y", SubscriptionToken{
		ID: "key-yy", Label: "key-y", Enabled: true, TokenSHA256: testTokenDigest("key-yy"),
	}, now.Add(time.Minute)); err != nil {
		t.Fatal(err)
	}
	tokens, err := database.ListSubscriptionTokens(ctx)
	if err != nil {
		t.Fatal(err)
	}
	ids := []string{}
	for _, token := range tokens {
		ids = append(ids, token.ID)
	}
	if want := []string{"key-z", "key-yy", "key-y", "key-x"}; !slices.Equal(ids, want) {
		t.Fatalf("order after rotation = %v, want %v", ids, want)
	}
}

func TestSubscriptionNamesAndTokenMetadataAreStrict(t *testing.T) {
	ctx := testContext(t)
	database := openTestStore(t, ctx)
	now := time.Date(2026, time.August, 26, 11, 0, 0, 0, time.UTC)
	for _, name := range []string{"", " leading", "trailing ", "line\nbreak", strings.Repeat("x", 129)} {
		_, err := database.CreateSubscriptionToken(ctx, SubscriptionToken{
			ID: "token-" + testTokenDigest(name)[:8], Label: name, Enabled: true,
			TokenSHA256: testTokenDigest(name), CreatedAt: now,
		})
		if err == nil {
			t.Fatalf("invalid name %q was accepted", name)
		}
	}
	if _, err := database.CreateSubscriptionToken(ctx, SubscriptionToken{
		ID: "token-uppercase", Label: "uppercase", Enabled: true,
		TokenSHA256: strings.ToUpper(testTokenDigest("secret")), CreatedAt: now,
	}); err == nil {
		t.Fatal("uppercase token digest was accepted")
	}
	past := now.Add(-time.Second)
	if _, err := database.CreateSubscriptionToken(ctx, SubscriptionToken{
		ID: "token-past", Label: "past", Enabled: true,
		TokenSHA256: testTokenDigest("past"), ExpiresAt: &past, CreatedAt: now,
	}); err == nil {
		t.Fatal("token expiring before creation was accepted")
	}
	if _, err := database.FindActiveSubscriptionToken(ctx, testTokenDigest("missing"), now); !errors.Is(err, ErrSubscriptionTokenNotFound) {
		t.Fatalf("missing token error = %v", err)
	}
}

func testTokenDigest(plaintext string) string {
	sum := sha256.Sum256([]byte(plaintext))
	return hex.EncodeToString(sum[:])
}

func TestSubscriptionSecretDigestMismatchIsAtomic(t *testing.T) {
	ctx := testContext(t)
	database := openTestStore(t, ctx)
	_, err := database.CreateSubscriptionToken(ctx, SubscriptionToken{
		ID: "token-bad-secret", Label: "bad", TokenSHA256: testTokenDigest("expected"), Secret: "different", Enabled: true,
	})
	if err == nil {
		t.Fatal("mismatched secret accepted")
	}
	if _, err := database.GetSubscriptionToken(ctx, "token-bad-secret"); !errors.Is(err, ErrSubscriptionTokenNotFound) {
		t.Fatalf("failed insert persisted: %v", err)
	}
	if _, err := database.SubscriptionTokenSecret(ctx, "token-bad-secret"); !errors.Is(err, ErrSubscriptionTokenNotFound) {
		t.Fatalf("failed secret persisted: %v", err)
	}
}

func TestSubscriptionDigestOnlySecretIsUnavailable(t *testing.T) {
	ctx := testContext(t)
	database := openTestStore(t, ctx)
	created, err := database.CreateSubscriptionToken(ctx, SubscriptionToken{
		ID: "token-digest-only", Label: "old", TokenSHA256: testTokenDigest("legacy-token"), Enabled: true,
	})
	if err != nil {
		t.Fatal(err)
	}
	if _, err := database.SubscriptionTokenSecret(ctx, created.ID); !errors.Is(err, ErrSubscriptionTokenSecretUnavailable) {
		t.Fatalf("digest-only secret read: %v", err)
	}
	if _, err := database.GetSubscriptionToken(ctx, created.ID); err != nil {
		t.Fatalf("old token was modified: %v", err)
	}
}

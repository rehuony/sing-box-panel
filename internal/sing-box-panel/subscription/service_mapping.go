// SPDX-License-Identifier: GPL-3.0-or-later

package subscription

import (
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"errors"
	"fmt"
	"time"

	"github.com/rehuony/sing-box-panel/internal/sing-box-panel/store"
)

func (application *Service) newSubscriptionTokenSecret() (string, string, error) {
	raw := make([]byte, subscriptionTokenEntropyBytes)
	n, err := application.random(raw)
	if err != nil {
		return "", "", fmt.Errorf("generate subscription token: %w", err)
	}
	if n != len(raw) {
		return "", "", errors.New("generate subscription token: short random read")
	}
	plaintext := base64.RawURLEncoding.EncodeToString(raw)
	digest := sha256.Sum256([]byte(plaintext))
	return plaintext, hex.EncodeToString(digest[:]), nil
}

func (application *Service) nextSubscriptionUpdateTime(expected time.Time) time.Time {
	now := application.now().UTC()
	if !now.After(expected.UTC()) {
		return expected.UTC().Add(time.Nanosecond)
	}
	return now
}

func applicationSubscriptionToken(value store.SubscriptionToken, at time.Time) SubscriptionToken {
	return SubscriptionToken{
		DownloadLimit: value.DownloadLimit,
		ID:            value.ID, Label: value.Label, Enabled: value.Enabled,
		ExpiresAt: store.CloneTime(value.ExpiresAt), RevokedAt: store.CloneTime(value.RevokedAt),
		SuccessfulRequestCount: value.SuccessfulRequestCount, BodyResponseCount: value.BodyResponseCount,
		BytesServed: value.BytesServed, LastUsedAt: store.CloneTime(value.LastUsedAt),
		LastAddress: value.LastAddress, LastClient: value.LastClient,
		CreatedAt: value.CreatedAt, Active: value.Active(at),
	}
}

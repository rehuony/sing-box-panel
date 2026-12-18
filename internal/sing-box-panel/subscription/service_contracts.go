// SPDX-License-Identifier: GPL-3.0-or-later

package subscription

import (
	"time"
)

const subscriptionTokenEntropyBytes = 32

// SubscriptionToken deliberately omits both plaintext and token_sha256. The
// plaintext is available only through explicit secret reads and create/rotate.
type SubscriptionToken struct {
	DownloadLimit          *int64     `json:"download_limit,omitempty"`
	ID                     string     `json:"id"`
	Label                  string     `json:"label"`
	Enabled                bool       `json:"enabled"`
	ExpiresAt              *time.Time `json:"expires_at,omitempty"`
	RevokedAt              *time.Time `json:"revoked_at,omitempty"`
	SuccessfulRequestCount int64      `json:"successful_request_count"`
	BodyResponseCount      int64      `json:"body_response_count"`
	BytesServed            int64      `json:"bytes_served"`
	LastUsedAt             *time.Time `json:"last_used_at,omitempty"`
	// LastAddress and LastClient are where and with which client the key
	// was last downloaded.
	LastAddress string    `json:"last_address,omitempty"`
	LastClient  string    `json:"last_client,omitempty"`
	CreatedAt   time.Time `json:"created_at"`
	Active      bool      `json:"active"`
}

type CreateSubscriptionTokenRequest struct {
	DownloadLimit *int64     `json:"download_limit,omitempty"`
	Label         string     `json:"label"`
	ExpiresAt     *time.Time `json:"expires_at,omitempty"`
}

type SubscriptionTokenSecret struct {
	Token string `json:"token"`
}

// SubscriptionTokenList is every key in its saved order.
type SubscriptionTokenList struct {
	Items []SubscriptionToken `json:"items"`
}

type CreatedSubscriptionToken struct {
	Metadata SubscriptionToken `json:"metadata"`
	Token    string            `json:"token"`
}

type SubscriptionTokenRotation struct {
	Revoked SubscriptionToken `json:"revoked"`
	Created SubscriptionToken `json:"created"`
	Token   string            `json:"token"`
}

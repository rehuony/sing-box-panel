// SPDX-License-Identifier: GPL-3.0-or-later

package subscription

import (
	"crypto/rand"
	"sync"
	"time"

	"github.com/rehuony/sing-box-panel/internal/sing-box-panel/settings"
	"github.com/rehuony/sing-box-panel/internal/sing-box-panel/store"
	"github.com/rehuony/sing-box-panel/internal/sing-box-panel/telemetry"
)

// Options supplies a Service's collaborators.
type Options struct {
	// Now and Random default to the system clock and crypto/rand.
	Now    func() time.Time
	Random func([]byte) (int, error)
}

// Service owns the subscription node pool, sources, rules, configuration
// and keys, and renders subscriptions for preview and public delivery.
type Service struct {
	database     *store.Store
	settings     *settings.Service
	telemetry    *telemetry.Service
	refreshSlots chan struct{}
	now          func() time.Time
	random       func([]byte) (int, error)
	// locator places the network's parts; nil places nothing.
	locator Locator
	// poolMu runs pool synchronizations one at a time and guards
	// syncedFingerprint.
	poolMu sync.Mutex
	// Serialize policy validation and writes, including list replacements.
	// Network downloads run outside this lock.
	policyMu sync.Mutex
	// syncedFingerprint identifies the inputs the pool last synchronized
	// from; while they stay the same, a synchronization has nothing to do.
	syncedFingerprint string
	// poolRequests holds the one pending RequestPoolSync, which the refresh
	// loop serves.
	poolRequests chan struct{}
	// listRequests holds the one pending RequestRuleListRefresh.
	listRequests   chan struct{}
	networkChanges chan struct{}
	// renders keeps recent renderings.
	renders renderCache
}

func New(database *store.Store, panelSettings *settings.Service, records *telemetry.Service, options Options) *Service {
	service := &Service{
		database: database, settings: panelSettings, telemetry: records,
		refreshSlots: make(chan struct{}, 3), poolRequests: make(chan struct{}, 1), listRequests: make(chan struct{}, 1), networkChanges: make(chan struct{}, 1), now: time.Now, random: rand.Read,
	}
	if options.Now != nil {
		service.now = options.Now
	}
	if options.Random != nil {
		service.random = options.Random
	}
	return service
}

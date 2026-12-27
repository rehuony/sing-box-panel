// SPDX-License-Identifier: GPL-3.0-or-later

// Package app composes the panel's application services over one store and
// one settings file. The server, the command line and the tests of the
// transport packages share this composition.
package app

import (
	"context"
	"errors"
	"path/filepath"

	"github.com/rehuony/sing-box-panel/internal/buildinfo"
	"github.com/rehuony/sing-box-panel/internal/sing-box-panel/auth"
	"github.com/rehuony/sing-box-panel/internal/sing-box-panel/backup"
	"github.com/rehuony/sing-box-panel/internal/sing-box-panel/corecache"
	"github.com/rehuony/sing-box-panel/internal/sing-box-panel/fleet"
	"github.com/rehuony/sing-box-panel/internal/sing-box-panel/geo"
	"github.com/rehuony/sing-box-panel/internal/sing-box-panel/nodeconfig"
	"github.com/rehuony/sing-box-panel/internal/sing-box-panel/releases"
	"github.com/rehuony/sing-box-panel/internal/sing-box-panel/settings"
	"github.com/rehuony/sing-box-panel/internal/sing-box-panel/store"
	"github.com/rehuony/sing-box-panel/internal/sing-box-panel/subscription"
	panelsystemd "github.com/rehuony/sing-box-panel/internal/sing-box-panel/systemd"
	"github.com/rehuony/sing-box-panel/internal/sing-box-panel/telemetry"
	"github.com/rehuony/sing-box-panel/internal/systemd"
)

// Services are the panel use cases the management API and /sub delegate to.
type Services struct {
	Sessions      *auth.Sessions
	Settings      *settings.Service
	Configs       *nodeconfig.Service
	Cores         *corecache.Service
	Subscriptions *subscription.Service
	NetworkSync   *NetworkSync
	Telemetry     *telemetry.Service
	Fleet         *fleet.Service
	Releases      *releases.Service
	Backups       *backup.Service
	// Geo locates addresses with the geolocation databases in the data
	// directory; its owner closes it.
	Geo *geo.Service
}

// Options adjusts the composition.
type Options struct {
	// Build is the panel's build, reported to nodes.
	Build buildinfo.Info
	// Observe receives every panel event, such as for console output.
	Observe func(telemetry.LogEntry)
	// Downloader replaces the downloader of official core archives.
	Downloader corecache.Downloader
	// Releases adjusts where the panel's releases come from.
	Releases releases.Options
}

// New composes the panel's services over database and the settings file
// selected by configuration.
func New(database *store.Store, configuration settings.Settings, options Options) Services {
	panelSettings := settings.NewService(database, configuration.Path(), configuration)
	records := telemetry.New(database, panelSettings, telemetry.Options{Classify: classifyOperationFailure, Observe: options.Observe})
	cores := corecache.New(database, records, panelSettings, corecache.Options{DataDir: configuration.DataDir, Downloader: options.Downloader})
	// Configuration schemas of later lines come from the nodes' cores, which
	// fleet reaches; fleet in turn checks configurations with configs.
	var nodes *fleet.Service
	configs := nodeconfig.New(database, cores, func(ctx context.Context, nodeID, coreArtifactID string) ([]byte, error) {
		return nodes.CoreSchema(ctx, nodeID, coreArtifactID)
	})
	releaseOptions := options.Releases
	if releaseOptions.Restart == nil {
		releaseOptions.Restart = restartPanel
	}
	panelReleases := releases.New(options.Build, configuration.DataDir, panelSettings, records, releaseOptions)
	subscriptions := subscription.New(database, panelSettings, records, subscription.Options{})
	configs.SetNetwork(subscriptions)
	locator := geo.New(filepath.Join(configuration.DataDir, geo.DirectoryName), geo.Options{})
	subscriptions.SetLocator(locator)
	nodes = fleet.New(database, panelSettings, records, configs, cores, fleet.Options{
		Build: options.Build, Releases: panelReleases, PublicationChanged: subscriptions.RequestPoolSync, Connected: subscriptions.RequestNetworkSync,
	})
	return Services{
		Sessions:      auth.NewSessions(database, panelSettings),
		Settings:      panelSettings,
		Configs:       configs,
		Cores:         cores,
		Subscriptions: subscriptions,
		NetworkSync:   &NetworkSync{pending: map[string]string{}},
		Telemetry:     records,
		Fleet:         nodes,
		Releases:      panelReleases,
		Geo:           locator,
		Backups: backup.New(backup.Options{
			DataDir: configuration.DataDir, SettingsPath: configuration.Path(), PanelVersion: options.Build.Version,
			Document: panelSettings.SavedDocument, PanelID: database.CurrentPanelID,
		}),
	}
}

// classifyOperationFailure names the failures the panel log may describe:
// node commands and updates, backups and restores, then catalog refreshes
// and archive downloads.
func classifyOperationFailure(err error) (string, string, bool) {
	if code, message, ok := fleet.ClassifyOperationFailure(err); ok {
		return code, message, true
	}
	if code, message, ok := backup.ClassifyOperationFailure(err); ok {
		return code, message, true
	}
	return corecache.ClassifyOperationFailure(err)
}

// restartPanel queues a restart of the systemd unit that runs the panel.
func restartPanel(ctx context.Context) error {
	scope, supervised := systemd.RunningScope()
	if !supervised {
		return errors.New("the panel does not run under systemd")
	}
	manager, err := panelsystemd.New(systemd.Options{})
	if err != nil {
		return err
	}
	return manager.RequestRestart(ctx, scope)
}

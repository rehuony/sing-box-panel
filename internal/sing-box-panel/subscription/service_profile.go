// SPDX-License-Identifier: GPL-3.0-or-later

package subscription

import (
	"context"
	"fmt"
	"strings"
	"time"

	"github.com/rehuony/sing-box-panel/internal/sing-box-panel/store"
)

// SubscriptionProfile is the one configuration every key receives.
type SubscriptionProfile struct {
	// Name is the name clients give the subscription.
	Name string `json:"name"`
	// UpdateHours is how often clients download the subscription again.
	UpdateHours int `json:"update_hours"`
	// DirectDNS resolves the domains clients reach directly: alidns,
	// dnspod or system.
	DirectDNS string `json:"direct_dns"`
	// LANDirect keeps local and private addresses direct.
	LANDirect bool `json:"lan_direct"`
	// BlockSTUN keeps WebRTC from learning a device's own address.
	BlockSTUN bool      `json:"block_stun"`
	UpdatedAt time.Time `json:"updated_at"`
}

// SaveSubscriptionProfileRequest replaces the configuration read at
// ExpectedUpdatedAt, which the request's If-Match names.
type SaveSubscriptionProfileRequest struct {
	Name              string    `json:"name"`
	UpdateHours       int       `json:"update_hours"`
	DirectDNS         string    `json:"direct_dns"`
	LANDirect         bool      `json:"lan_direct"`
	BlockSTUN         bool      `json:"block_stun"`
	ExpectedUpdatedAt time.Time `json:"-"`
}

// SubscriptionProfile reads the subscription configuration.
func (application *Service) SubscriptionProfile(ctx context.Context) (SubscriptionProfile, error) {
	value, err := application.database.SubscriptionProfile(ctx)
	if err != nil {
		return SubscriptionProfile{}, err
	}
	return applicationProfile(value), nil
}

// SaveSubscriptionProfile replaces the subscription configuration.
func (application *Service) SaveSubscriptionProfile(ctx context.Context, request SaveSubscriptionProfileRequest) (SubscriptionProfile, error) {
	if !validRuleSetName(request.Name) {
		return SubscriptionProfile{}, policyError("name", "invalid_value")
	}
	if request.UpdateHours != 6 && request.UpdateHours != 12 && request.UpdateHours != 24 && request.UpdateHours != 72 {
		return SubscriptionProfile{}, policyError("update_hours", "invalid_value")
	}
	if _, known := directDNS[request.DirectDNS]; !known {
		return SubscriptionProfile{}, policyError("direct_dns", "invalid_value")
	}
	saved, err := application.database.SaveSubscriptionProfile(ctx, store.SubscriptionProfile{
		Name: strings.TrimSpace(request.Name), UpdateHours: request.UpdateHours, DirectDNS: request.DirectDNS, LANDirect: request.LANDirect, BlockSTUN: request.BlockSTUN,
	}, request.ExpectedUpdatedAt, application.now().UTC())
	if err != nil {
		return SubscriptionProfile{}, err
	}
	return applicationProfile(saved), nil
}

func applicationProfile(value store.SubscriptionProfile) SubscriptionProfile {
	return SubscriptionProfile{Name: value.Name, UpdateHours: value.UpdateHours, DirectDNS: value.DirectDNS, LANDirect: value.LANDirect, BlockSTUN: value.BlockSTUN, UpdatedAt: value.UpdatedAt}
}

// SubscriptionPreview is a client's subscription as a key would receive it
// now, without its key.
type SubscriptionPreview struct {
	Client      store.SubscriptionFormat `json:"client"`
	MediaType   string                   `json:"media_type"`
	Content     string                   `json:"content"`
	NodeCount   int                      `json:"node_count"`
	Diagnostics []PreviewDiagnostic      `json:"diagnostics"`
}

// previewKey stands for a key in the rule set URLs of a preview.
const previewKey = "KEY"

// PreviewSubscription renders the saved configuration and rules for a
// client. origin is the panel's public address the rule set URLs start
// with.
func (application *Service) PreviewSubscription(ctx context.Context, client store.SubscriptionFormat, origin string) (SubscriptionPreview, error) {
	if !oneOf(string(client), string(RenderFormatSingBox), string(RenderFormatMihomo), string(RenderFormatLoon)) {
		return SubscriptionPreview{}, policyError("client", "unsupported_client")
	}
	state, err := application.database.LoadSubscriptionPreviewState(ctx)
	if err != nil {
		return SubscriptionPreview{}, err
	}
	rendered, _, err := application.renderState(ctx, state, client, PublicRuleBase(origin, previewKey))
	if err != nil {
		return SubscriptionPreview{}, err
	}
	diagnostics, err := application.previewDiagnostics(ctx, state, rendered)
	if err != nil {
		return SubscriptionPreview{}, err
	}
	return SubscriptionPreview{Client: client, MediaType: rendered.MediaType, Content: string(rendered.Content),
		NodeCount: rendered.NodeCount, Diagnostics: diagnostics}, nil
}

// previewDiagnostics describes what the preview left out: the inbounds of
// each node's applied configuration no client can take, then the nodes the
// rendering skipped.
func (application *Service) previewDiagnostics(ctx context.Context, state store.PublicSubscriptionState, rendered RenderResult) ([]PreviewDiagnostic, error) {
	publications, err := application.database.LoadNodePublications(ctx)
	if err != nil {
		return nil, err
	}
	locals := application.localNodes(publications)
	return append(inboundPreviewDiagnostics(locals, rendered.Format), rendered.PreviewDiagnostics...), nil
}

// inboundPreviewDiagnostics describes the diagnostics of every node's
// applied configuration, naming the node and, when there is one, the inbound.
func inboundPreviewDiagnostics(locals nodeLocals, format RenderFormat) []PreviewDiagnostic {
	result := make([]PreviewDiagnostic, 0, len(locals.Diagnostics))
	names := map[string]string{}
	for _, summary := range locals.Summaries {
		names[summary.NodeID] = summary.NodeName
	}
	for _, diagnostic := range locals.Diagnostics {
		issue := PreviewDiagnostic{
			RenderDiagnostic: RenderDiagnostic{
				Collection: diagnostic.Collection, ItemIndex: diagnostic.ItemIndex, Code: diagnostic.Code, Format: format,
			},
			FieldPath:    fmt.Sprintf("%s[%d]", diagnostic.Collection, diagnostic.ItemIndex),
			OriginNodeID: diagnostic.NodeID, OriginNodeName: names[diagnostic.NodeID],
		}
		root, _ := DecodeDocumentObject(locals.Documents[diagnostic.NodeID])
		values, _ := root[string(diagnostic.Collection)].([]any)
		if diagnostic.ItemIndex >= 0 && diagnostic.ItemIndex < len(values) {
			value, _ := values[diagnostic.ItemIndex].(map[string]any)
			if name, ok := value["tag"].(string); ok && ValidTag(name) {
				issue.NodeName = name
			}
			if protocol, ok := value["type"].(string); ok && ValidType(protocol) {
				issue.NodeType = protocol
			}
		}
		result = append(result, issue)
	}
	return result
}

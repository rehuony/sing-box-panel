// SPDX-License-Identifier: GPL-3.0-or-later

package subscription

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"math"
	"net/url"
	"slices"
	"strings"
	"time"

	"github.com/rehuony/sing-box-panel/internal/sing-box-panel/store"
	"github.com/rehuony/sing-box-panel/internal/sing-box-panel/telemetry"
)

var (
	ErrPublicSubscriptionAccessDenied = errors.New("public subscription access denied")
	// ErrPublicSubscriptionClientUnknown is a download that names no client
	// and comes from no client the panel recognizes.
	ErrPublicSubscriptionClientUnknown = errors.New("public subscription client is unknown")
)

// PublicSubscriptionRequest is a key's download of its subscription.
type PublicSubscriptionRequest struct {
	Token string
	// Client is the client the download names, "" to recognize it by
	// UserAgent.
	Client    string
	UserAgent string
	// Address is where the download came from, recorded on the key.
	Address string
	// Origin is the panel's public address the rule set URLs start with.
	Origin string
}

// PublicSubscriptionResult owns caller-safe response bytes rendered from one
// consistent read of the key, configuration, rules and pool. Diagnostics
// contain stable positions and codes only; neither the plaintext token nor
// source or configuration secrets are retained in this value.
type PublicSubscriptionResult struct {
	TokenID     string                    `json:"-"`
	Format      store.SubscriptionFormat  `json:"format"`
	MediaType   string                    `json:"media_type"`
	Body        []byte                    `json:"-"`
	ETag        string                    `json:"etag"`
	NodeCount   int                       `json:"node_count"`
	Diagnostics []RenderDiagnostic        `json:"diagnostics"`
	Traffic     PublicSubscriptionTraffic `json:"-"`
	// Name and UpdateHours are the name clients give the subscription and
	// how often they download it again.
	Name        string `json:"-"`
	UpdateHours int    `json:"-"`
}

// PublicSubscriptionTraffic is what the Subscription-Userinfo header
// reports: the recorded usage of the nodes whose inbounds the subscription
// carries, including incomplete or stale totals, their quotas and the key's
// expiry.
type PublicSubscriptionTraffic struct {
	UploadBytes   int64
	DownloadBytes int64
	// TotalBytes is the sum of the nodes' quotas, 0 when any of them is
	// unlimited or the subscription carries no node.
	TotalBytes int64
	// ExpiresAt is when the key expires, nil when it never does.
	ExpiresAt *time.Time
}

// PublicSubscription authenticates the key and renders the subscription
// for the client from one consistent read.
func (application *Service) PublicSubscription(ctx context.Context, request PublicSubscriptionRequest) (PublicSubscriptionResult, error) {
	if request.Token == "" || len(request.Token) > 512 {
		return PublicSubscriptionResult{}, ErrPublicSubscriptionAccessDenied
	}
	client := store.SubscriptionFormat(request.Client)
	if client == "" {
		client = recognizeClient(request.UserAgent)
	}
	if !oneOf(string(client), string(RenderFormatSingBox), string(RenderFormatMihomo), string(RenderFormatLoon)) {
		return PublicSubscriptionResult{}, ErrPublicSubscriptionClientUnknown
	}
	digest := sha256.Sum256([]byte(request.Token))
	now := application.now().UTC()
	state, err := application.database.LoadPublicSubscriptionState(ctx, hex.EncodeToString(digest[:]), now)
	if errors.Is(err, store.ErrSubscriptionTokenNotFound) || errors.Is(err, store.ErrSubscriptionTokenInactive) {
		return PublicSubscriptionResult{}, ErrPublicSubscriptionAccessDenied
	}
	if err != nil {
		return PublicSubscriptionResult{}, err
	}
	result, nodeIDs, err := application.renderState(ctx, state, client, PublicRuleBase(request.Origin, request.Token))
	if err != nil {
		return PublicSubscriptionResult{}, err
	}
	traffic, err := application.publicSubscriptionTraffic(ctx, now, nodeIDs)
	if err != nil {
		return PublicSubscriptionResult{}, err
	}
	traffic.ExpiresAt = state.TokenExpiresAt
	bodyDigest := sha256.Sum256(result.Content)
	return PublicSubscriptionResult{
		TokenID: state.TokenID, Format: client, MediaType: result.MediaType,
		Body: bytes.Clone(result.Content), ETag: hex.EncodeToString(bodyDigest[:]),
		NodeCount: result.NodeCount, Diagnostics: result.Diagnostics, Traffic: traffic,
		Name: state.Profile.Name, UpdateHours: state.Profile.UpdateHours,
	}, nil
}

// recognizeClient names the client a User-Agent comes from, "" when it is
// none the panel renders for.
func recognizeClient(userAgent string) store.SubscriptionFormat {
	agent := strings.ToLower(userAgent)
	switch {
	case strings.Contains(agent, "sing-box") || strings.HasPrefix(agent, "sfa") || strings.HasPrefix(agent, "sfi") ||
		strings.HasPrefix(agent, "sfm") || strings.HasPrefix(agent, "sft"):
		return store.SubscriptionFormatSingBox
	case strings.Contains(agent, "loon"):
		return store.SubscriptionFormatLoon
	case strings.Contains(agent, "mihomo") || strings.Contains(agent, "clash") || strings.Contains(agent, "stash"):
		return store.SubscriptionFormatMihomo
	}
	return ""
}

// PublicRuleBase is the URL a rule set's ID and extension follow for a key:
// origin, the panel's public address with its base path, then the key's
// rule set path.
func PublicRuleBase(origin, token string) string {
	return strings.TrimSuffix(origin, "/") + "/sub/" + url.PathEscape(token) + "/rules/"
}

// PublicRuleSet is a rule set file as a client downloads it.
type PublicRuleSet struct {
	MediaType string
	Body      []byte
	ETag      string
}

// PublicRuleSet authenticates the key without counting a download and
// writes one rule set for the client the file name's extension names:
// .json for sing-box, .list for mihomo and Loon.
func (application *Service) PublicRuleSet(ctx context.Context, token, file string) (PublicRuleSet, error) {
	id, extension, found := strings.Cut(file, ".")
	if token == "" || len(token) > 512 || !found || !policyID(id) || extension != "json" && extension != "list" {
		return PublicRuleSet{}, ErrPublicSubscriptionAccessDenied
	}
	digest := sha256.Sum256([]byte(token))
	state, err := application.database.LoadPublicRuleSet(ctx, hex.EncodeToString(digest[:]), id, application.now().UTC())
	if errors.Is(err, store.ErrSubscriptionTokenNotFound) || errors.Is(err, store.ErrSubscriptionTokenInactive) || errors.Is(err, store.ErrRuleSetNotFound) {
		return PublicRuleSet{}, ErrPublicSubscriptionAccessDenied
	}
	if err != nil {
		return PublicRuleSet{}, err
	}
	rules, err := applicationRules(store.Rules{Sets: []store.RuleSet{state.Set}}, nil)
	if err != nil {
		return PublicRuleSet{}, err
	}
	matches, err := setMatches(rules.Sets[0], decodeRuleLists(state.Lists))
	if err != nil {
		return PublicRuleSet{}, err
	}
	var result PublicRuleSet
	if extension == "json" {
		result = PublicRuleSet{MediaType: "application/json", Body: singBoxRuleList(matches)}
	} else {
		result = PublicRuleSet{MediaType: "text/plain; charset=utf-8", Body: encodeRuleList(matches)}
	}
	sum := sha256.Sum256(result.Body)
	result.ETag = hex.EncodeToString(sum[:])
	return result, nil
}

// renderNodes is the pool as a subscription renders it, in pool order.
func renderNodes(pool []store.SubscriptionPoolNode) []RenderNode {
	nodes := make([]RenderNode, len(pool))
	for index, node := range pool {
		nodes[index] = RenderNode{
			ID: node.ID, FleetNodeID: node.NodeID, Name: node.DisplayName, Protocol: node.Protocol,
			SourceID: node.SourceID, OriginName: node.OriginName, Outbound: node.Outbound,
		}
	}
	return nodes
}

// publicSubscriptionTraffic is the usage the subscription header reports:
// the traffic of the nodes whose inbounds the subscription carries, each in
// its own current period, against the sum of their quotas.
func (application *Service) publicSubscriptionTraffic(ctx context.Context, at time.Time, nodeIDs []string) (PublicSubscriptionTraffic, error) {
	status, err := application.telemetry.TrafficStatus(ctx, at, nodeIDs)
	if err != nil {
		return PublicSubscriptionTraffic{}, err
	}
	return PublicSubscriptionTraffic{
		UploadBytes: status.UploadBytes, DownloadBytes: status.DownloadBytes,
		TotalBytes: quotaSum(status.Nodes),
	}, nil
}

// quotaSum is the sum of the nodes' quotas, capped at the largest int64, so
// what a client has left is what the nodes have left together. It is 0, which
// clients read as unlimited, when any node is unlimited or there is none.
func quotaSum(nodes []telemetry.NodeTrafficUsage) int64 {
	var total int64
	for _, node := range nodes {
		if node.QuotaBytes == nil {
			return 0
		}
		if *node.QuotaBytes > math.MaxInt64-total {
			total = math.MaxInt64
			continue
		}
		total += *node.QuotaBytes
	}
	return total
}

// renderState renders state's subscription for a client and lists the
// fleet nodes it carries, from the render cache when nothing it reads
// changed. ruleBase is where the client downloads rule sets.
func (application *Service) renderState(ctx context.Context, state store.PublicSubscriptionState, client store.SubscriptionFormat, ruleBase string) (RenderResult, []string, error) {
	input, err := profileInput(state, ruleBase)
	if err != nil {
		return RenderResult{}, nil, err
	}
	// Even after losing the last exit, clients must receive its replacement
	// reject rule. A group of built-in actions needs no pool nodes either.
	if state.TokenID != "" && len(state.Pool) == 0 && !slices.Contains(input.Table.targets(), TargetReject) && len(clientPlaces(nil, input)) == 0 {
		return RenderResult{}, nil, store.ErrNoAppliedBundle
	}
	format := RenderFormat(client)
	key, err := renderDigest(state.Pool, format, input)
	if err != nil {
		return RenderResult{}, nil, err
	}
	if cached, found := application.renders.get(key); found {
		return cached.result, cached.nodeIDs, nil
	}
	rendered, err := RenderProfile(renderNodes(state.Pool), format, input)
	if err != nil {
		return RenderResult{}, nil, err
	}
	fleetNodes := []string{}
	seen := map[string]bool{}
	for _, node := range state.Pool {
		if node.NodeID != "" && !seen[node.NodeID] && rendered.Carries(node.ID) {
			seen[node.NodeID] = true
			fleetNodes = append(fleetNodes, node.NodeID)
		}
	}
	application.renders.put(key, cachedRender{result: rendered, nodeIDs: fleetNodes})
	return rendered, fleetNodes, nil
}

// profileInput is what state's subscription routes by.
func profileInput(state store.PublicSubscriptionState, ruleBase string) (ProfileInput, error) {
	rules, err := applicationRules(state.Rules, nil)
	if err != nil {
		return ProfileInput{}, err
	}
	routing, err := resolveRouting(state.Routing, stateWorld(state, rules.Sets))
	if err != nil {
		return ProfileInput{}, err
	}
	names := make(map[string]string, len(state.Nodes))
	for _, node := range state.Nodes {
		names[node.ID] = node.Name
	}
	return ProfileInput{
		DirectDNS: state.Profile.DirectDNS, LANDirect: state.Profile.LANDirect, BlockSTUN: state.Profile.BlockSTUN,
		Sets: rules.Sets, Nodes: routing.Nodes, Table: routing.Tables[0], Groups: routing.Groups, NodeNames: names, RuleBase: ruleBase,
	}, nil
}

// RecordPublicSubscriptionUse records a key's download: its size, where it
// came from and the client it was for.
func (application *Service) RecordPublicSubscriptionUse(ctx context.Context, tokenID string, bodyBytes int64, address string, client store.SubscriptionFormat) error {
	err := application.database.RecordSubscriptionTokenUse(ctx, tokenID, application.now().UTC(), bodyBytes, address, client)
	if errors.Is(err, store.ErrSubscriptionTokenInactive) {
		return ErrPublicSubscriptionAccessDenied
	}
	return err
}

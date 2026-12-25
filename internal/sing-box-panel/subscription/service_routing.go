// SPDX-License-Identifier: GPL-3.0-or-later

package subscription

import (
	"context"
	"encoding/json"

	"github.com/rehuony/sing-box-panel/internal/sing-box-panel/store"
)

// stateWorld is what a routing may name in state: its rule sets, the fleet
// nodes and the pool's imported nodes.
func stateWorld(state store.PublicSubscriptionState, sets []RuleSet) routingWorld {
	// A management session and a dedicated inter-node listener are not proxy
	// inbounds. Only the verified, applied manual inbounds enter the pool.
	published := make(map[string]bool)
	imported := []string{}
	for _, node := range state.Pool {
		if node.SourceID != "" {
			imported = append(imported, node.ID)
		} else if publishableOutbound(node.Protocol) {
			published[node.NodeID] = true
		}
	}
	fleet := make([]string, 0, len(state.Nodes))
	for _, node := range state.Nodes {
		if published[node.ID] && node.AppliedRevisionID != "" && networkHost(node) != "" {
			fleet = append(fleet, node.ID)
		}
	}
	return newRoutingWorld(sets, fleet, imported)
}

// Routing reads the network's routing as it stands: without the rule sets
// and nodes that are gone.
func (application *Service) Routing(ctx context.Context) (Routing, error) {
	state, err := application.database.LoadSubscriptionPreviewState(ctx)
	if err != nil {
		return Routing{}, err
	}
	rules, err := applicationRules(state.Rules, nil)
	if err != nil {
		return Routing{}, err
	}
	return resolveRouting(state.Routing, stateWorld(state, rules.Sets))
}

// SaveRouting replaces the network's routing. Every rule set and node it
// names must exist, and no traffic may come back to where it was.
func (application *Service) SaveRouting(ctx context.Context, request SaveRoutingRequest) (Routing, error) {
	if err := application.SyncPool(ctx); err != nil {
		return Routing{}, err
	}
	state, err := application.database.LoadNetworkState(ctx, false)
	if err != nil {
		return Routing{}, err
	}
	rules, err := applicationRules(state.Rules, nil)
	if err != nil {
		return Routing{}, err
	}
	world := stateWorld(state, rules.Sets)
	document, err := prepareRouting(request.Groups, request.Tables, world)
	if err != nil {
		return Routing{}, err
	}
	encoded, err := json.Marshal(document)
	if err != nil {
		return Routing{}, err
	}
	routing := Routing{Groups: document.Groups, Tables: document.Tables}
	input := buildNetworkInput(state, rules.Sets, routing, world)
	for _, link := range input.links {
		if link.Problem != "" {
			return Routing{}, policyError("tables", link.Problem)
		}
	}
	reserved, err := application.reserveInbounds(ctx, input.targets, state.Inbounds)
	if err != nil {
		return Routing{}, err
	}
	saved, err := application.database.ReplaceRouting(ctx, encoded, reserved, request.ExpectedUpdatedAt, application.now().UTC())
	if err != nil {
		return Routing{}, err
	}
	application.RequestNetworkSync()
	routing.UpdatedAt = saved.UpdatedAt
	return routing, nil
}

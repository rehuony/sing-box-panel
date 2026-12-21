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
	fleet := make([]string, 0, len(state.Nodes))
	for _, node := range state.Nodes {
		fleet = append(fleet, node.ID)
	}
	imported := []string{}
	for _, node := range state.Pool {
		if node.SourceID != "" {
			imported = append(imported, node.ID)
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
	state, err := application.database.LoadSubscriptionPreviewState(ctx)
	if err != nil {
		return Routing{}, err
	}
	rules, err := applicationRules(state.Rules, nil)
	if err != nil {
		return Routing{}, err
	}
	document, err := prepareRouting(request.Groups, request.Tables, stateWorld(state, rules.Sets))
	if err != nil {
		return Routing{}, err
	}
	encoded, err := json.Marshal(document)
	if err != nil {
		return Routing{}, err
	}
	if _, err := application.database.ReplaceRouting(ctx, encoded, request.ExpectedUpdatedAt, application.now().UTC()); err != nil {
		return Routing{}, err
	}
	return application.Routing(ctx)
}

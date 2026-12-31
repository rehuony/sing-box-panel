// SPDX-License-Identifier: GPL-3.0-or-later

package subscription

import (
	"context"
	"encoding/json"
	"fmt"
	"maps"
	"slices"

	"github.com/rehuony/sing-box-panel/internal/sing-box-panel/store"
)

// stateWorld is what a routing may name in state: its rule sets, the fleet
// nodes and the pool's client proxies.
func stateWorld(state store.PublicSubscriptionState, sets []RuleSet) routingWorld {
	world := routingWorld{
		sets: map[string]bool{}, fleet: map[string]bool{}, relayOnly: map[string]bool{},
		proxies: map[string]bool{}, entries: map[string]string{},
	}
	for _, set := range sets {
		world.sets[set.ID] = true
	}
	// A management session and a dedicated inter-node listener are not proxy
	// inbounds. Only the verified, applied manual inbounds enter the pool.
	public := make(map[string]bool)
	for _, node := range state.Nodes {
		if node.AppliedRevisionID != "" && networkHost(node) != "" {
			world.fleet[node.ID] = true
			world.relayOnly[node.ID] = true
			public[node.ID] = publicHost(node) != ""
		}
	}
	for _, node := range state.Pool {
		if node.SourceID != "" {
			world.proxies[node.ID] = true
		} else if publishableOutbound(node.Protocol) {
			// The pool preserves previous addresses during a temporary loss.
			world.entries[node.ID] = node.NodeID
			if public[node.NodeID] {
				world.proxies[node.ID] = true
				delete(world.relayOnly, node.NodeID)
			}
		}
	}
	return world
}

// references describes only missing references in a saved document. In
// particular an offline node does not disappear, and a host or an applied
// revision that cannot currently be verified may come back.
func (document routingDocument) references(world routingWorld, nodes []store.NetworkNode) *RoutingReferences {
	temporary := map[string]bool{}
	for _, node := range nodes {
		if !world.fleet[node.ID] && (node.AppliedRevisionID == "" || networkHost(node) == "") {
			temporary[node.ID] = true
		}
	}
	missing, unavailable, sets := map[string]bool{}, map[string]bool{}, map[string]bool{}
	check := func(id string) {
		if id == UnitClient || builtinTarget(id) || world.fleet[id] || world.proxies[id] {
			return
		}
		if temporary[id] || world.entries[id] != "" {
			unavailable[id] = true
		} else {
			missing[id] = true
		}
	}
	for _, id := range document.Nodes {
		check(id)
	}
	for _, table := range document.Tables {
		check(table.Unit)
		check(table.Rest)
		for _, line := range table.Lines {
			check(line.Target)
			for _, id := range line.Sets {
				if !world.sets[id] {
					sets[id] = true
				}
			}
		}
	}
	for _, group := range document.Groups {
		delete(missing, group.ID)
		for _, member := range group.Members {
			check(member)
		}
	}
	// Losing only a published entry must not erase the original client
	// edge on an unrelated save. The node can still relay for its peers.
	router := newRouter(document, world)
	entryUnavailable := slices.ContainsFunc(router.table(UnitClient).targets(), func(target string) bool {
		return !router.clientTarget(target)
	})
	if !entryUnavailable && len(missing)+len(unavailable)+len(sets) == 0 {
		return nil
	}
	ids := func(values map[string]bool) []string {
		out := slices.AppendSeq([]string{}, maps.Keys(values))
		slices.Sort(out)
		return out
	}
	return &RoutingReferences{Nodes: document.Nodes, Groups: document.Groups, Tables: document.Tables,
		MissingNodes: ids(missing), MissingSets: ids(sets), Unavailable: ids(unavailable)}
}

// Routing returns the effective routing and, only when necessary, the
// unmerged references for editing. Downloads and node plans only resolve.
func (application *Service) Routing(ctx context.Context) (Routing, error) {
	state, err := application.database.LoadSubscriptionPreviewState(ctx)
	if err != nil {
		return Routing{}, err
	}
	rules, err := applicationRules(state.Rules, nil)
	if err != nil {
		return Routing{}, err
	}
	world := stateWorld(state, rules.Sets)
	var document routingDocument
	if err := json.Unmarshal(state.Routing.Document, &document); err != nil {
		return Routing{}, fmt.Errorf("decode routing: %w", err)
	}
	routing := document.resolve(world, state.Routing.UpdatedAt)
	routing.Unresolved = document.references(world, state.Nodes)
	return routing, nil
}

// Keep existing references to temporarily unavailable nodes editable without
// admitting new connections to them. The runtime still uses the strict world.
func (saved routingDocument) editWorld(world routingWorld, nodes []store.NetworkNode, next routingDocument) (routingWorld, error) {
	refs := saved.references(world, nodes)
	if refs == nil {
		return world, nil
	}
	previous := newRouter(saved, world)
	// Permit a saved entry to recover, without making a relay a new
	// client entry directly or by moving it to another group.
	candidate := newRouter(next, world)
	world.relayOnly = maps.Clone(world.relayOnly)
	for _, target := range previous.table(UnitClient).targets() {
		for _, id := range previous.members(target) {
			if candidate.unitOf(id) == target {
				delete(world.relayOnly, id)
			}
		}
	}
	if len(refs.Unavailable) == 0 {
		return world, nil
	}
	unavailable := make(map[string]bool, len(refs.Unavailable))
	world.fleet = maps.Clone(world.fleet)
	world.proxies = maps.Clone(world.proxies)
	for _, id := range refs.Unavailable {
		unavailable[id] = true
		if world.entries[id] != "" {
			world.proxies[id] = true
		} else {
			world.fleet[id] = true
		}
	}
	for _, group := range next.Groups {
		for _, id := range group.Members {
			if unavailable[id] && previous.member[id] != group.ID {
				return world, policyError("groups", "unknown_node")
			}
		}
	}
	for _, table := range next.Tables {
		before, exists := previous.tables[table.Unit]
		if unavailable[table.Unit] && !exists {
			return world, policyError("tables", "invalid_unit")
		}
		targets := before.targets()
		for _, target := range table.targets() {
			if (unavailable[target] || unavailable[table.Unit]) &&
				target != TargetReject && !slices.Contains(targets, target) {
				return world, policyError("tables", "unknown_target")
			}
		}
	}
	return world, nil
}

// SaveRouting replaces the network's routing. Every rule set and node it
// names must exist, and no traffic may come back to where it was.
func (application *Service) SaveRouting(ctx context.Context, request SaveRoutingRequest) (Routing, error) {
	if err := application.SyncPool(ctx); err != nil {
		return Routing{}, err
	}
	application.policyMu.Lock()
	defer application.policyMu.Unlock()
	state, err := application.database.LoadNetworkState(ctx, true)
	if err != nil {
		return Routing{}, err
	}
	rules, err := applicationRules(state.Rules, nil)
	if err != nil {
		return Routing{}, err
	}
	world := stateWorld(state, rules.Sets)
	var previous routingDocument
	if err := json.Unmarshal(state.Routing.Document, &previous); err != nil {
		return Routing{}, fmt.Errorf("decode routing: %w", err)
	}
	allowed, err := previous.editWorld(world, state.Nodes, routingDocument{Groups: request.Groups, Tables: request.Tables})
	if err != nil {
		return Routing{}, err
	}
	document, err := prepareRouting(request.Nodes, request.Groups, request.Tables, allowed)
	if err != nil {
		return Routing{}, err
	}
	encoded, err := json.Marshal(document)
	if err != nil {
		return Routing{}, err
	}
	routing := document.resolve(world, state.Routing.UpdatedAt)
	routing.Unresolved = document.references(world, state.Nodes)
	input := buildNetworkInput(state, rules.Sets, routing, world)
	for _, link := range input.links {
		if link.Problem != "" {
			return Routing{}, policyError("tables", link.Problem)
		}
	}
	reserved, err := application.reserveInbounds(ctx, input, state.Inbounds)
	if err != nil {
		return Routing{}, err
	}
	if err := application.preflightNetwork(ctx, newNetworkPlan(input, append(state.Inbounds, reserved...)), nil, false); err != nil {
		return Routing{}, networkPolicyError("tables", err)
	}
	// Node eligibility and the pool can change without changing the
	// routing ETag. Check cleanup against the actual write transaction.
	var verify func(store.PublicSubscriptionState) error
	if len(request.Cleanup) > 0 {
		verify = func(current store.PublicSubscriptionState) error {
			rules, err := applicationRules(current.Rules, nil)
			if err != nil {
				return err
			}
			refs := previous.references(stateWorld(current, rules.Sets), current.Nodes)
			if refs == nil {
				return store.ErrSubscriptionPoolChanged
			}
			for _, id := range request.Cleanup {
				_, absentNode := slices.BinarySearch(refs.MissingNodes, id)
				_, absentSet := slices.BinarySearch(refs.MissingSets, id)
				if !absentNode && !absentSet {
					return store.ErrSubscriptionPoolChanged
				}
			}
			return nil
		}
	}
	saved, err := application.database.ReplaceRouting(ctx, encoded, reserved, request.ExpectedUpdatedAt, application.now().UTC(), verify)
	if err != nil {
		return Routing{}, err
	}
	application.RequestNetworkSync()
	routing.UpdatedAt = saved.UpdatedAt
	return routing, nil
}

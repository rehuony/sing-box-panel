// SPDX-License-Identifier: GPL-3.0-or-later

package subscription

import (
	"bytes"
	"context"
	"errors"

	"github.com/rehuony/sing-box-panel/internal/sing-box-panel/nodeconfig"
	"github.com/rehuony/sing-box-panel/internal/sing-box-panel/store"
)

func networkPolicyError(path string, err error) error {
	switch {
	case errors.Is(err, ErrNetworkConfigurationTooLarge):
		return policyError(path, "network_configuration_too_large")
	case errors.Is(err, ErrRuleListUnavailable):
		return policyError(path, "rule_list_unavailable")
	case errors.Is(err, ErrNetworkResolver):
		return policyError(path, "network_resolver_required")
	case errors.Is(err, ErrNetworkTagTaken):
		return policyError(path, "network_tag_taken")
	}
	return err
}

// An oversized refresh must not displace the last working download. Test
// only the tables using this list, with the other lists from the same read.
func (application *Service) preflightRuleList(ctx context.Context, source string, content []byte) error {
	// Most refreshes are unchanged. Compare one list before loading the
	// entire routing snapshot and all other rule bodies.
	prior, err := application.database.RuleListContent(ctx, source)
	if errors.Is(err, store.ErrRuleListNotFound) {
		return nil // The source was removed during the download.
	}
	if err != nil || bytes.Equal(prior.Content, content) {
		return err
	}
	state, err := application.database.LoadNetworkState(ctx, true)
	if err != nil {
		return err
	}
	for i, list := range state.Lists {
		if list.Source != source {
			continue
		}
		state.Lists[i].Content = content
		rules, err := applicationRules(state.Rules, nil)
		if err != nil {
			return err
		}
		changed := map[string]bool{}
		for _, set := range rules.Sets {
			for _, line := range set.Lines {
				if line.Kind == LineList && line.Value == source {
					changed[set.ID] = true
				}
			}
		}
		return application.preflightRules(ctx, state, changed, true)
	}
	return nil
}

func (application *Service) preflightRules(ctx context.Context, state store.PublicSubscriptionState, changed map[string]bool, refresh bool) error {
	if len(changed) == 0 {
		return nil
	}
	input, err := newNetworkInput(state)
	if err != nil {
		return err
	}
	return application.preflightNetwork(ctx, newNetworkPlan(input, state.Inbounds), changed, refresh)
}

// Preflight against the running manual base, never an unapplied draft.
// A nil change set means the topology itself changed. Older installations
// may have several outstanding initial downloads. Let each complete while
// Compose continues to refuse partial rule sets until the last one arrives.
func (application *Service) preflightNetwork(ctx context.Context, plan *NetworkPlan, changed map[string]bool, refresh bool) error {
	input := plan.input
	affected := func(table RoutingTable) bool {
		if changed == nil {
			return true
		}
		for _, line := range table.Lines {
			for _, id := range line.Sets {
				if changed[id] {
					return true
				}
			}
		}
		return false
	}
	if !refresh {
		for _, line := range input.table(UnitClient).Lines {
			for _, id := range line.Sets {
				if changed == nil || changed[id] {
					if _, err := input.inline[id](); err != nil {
						return err
					}
				}
			}
		}
	}
	for _, node := range input.nodes {
		if !affected(input.table(node.ID)) {
			continue
		}
		err := application.preflightNode(ctx, plan, node)
		if err != nil && !(refresh && errors.Is(err, ErrRuleListUnavailable)) {
			return err
		}
	}
	return nil
}

func (application *Service) preflightNode(ctx context.Context, plan *NetworkPlan, node store.NetworkNode) error {
	if node.AppliedRevisionID == "" || plan.unavailable(node.ID) || !plan.managed(node.ID) {
		return nil
	}
	base, err := nodeconfig.NetworkBase(ctx, application.database, node)
	if err != nil {
		return err
	}
	_, err = plan.Compose(node.ID, base.Document)
	return err
}

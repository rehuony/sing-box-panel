// SPDX-License-Identifier: GPL-3.0-or-later

package subscription

import (
	"context"
	"encoding/json"
	"net/netip"
	"strings"
	"time"

	"github.com/rehuony/sing-box-panel/internal/database"
	"github.com/rehuony/sing-box-panel/internal/sing-box-panel/store"
	"github.com/rehuony/sing-box-panel/internal/sing-box-panel/telemetry"
)

const (
	// ruleListRefresh is how long a downloaded list stays before the panel
	// downloads it again, and ruleListRetry how long after a failure.
	ruleListRefresh = 24 * time.Hour
	ruleListRetry   = time.Hour
)

// Rules reads the rule list with the state of the remote lists it names.
func (application *Service) Rules(ctx context.Context) (Rules, error) {
	value, err := application.database.Rules(ctx)
	if err != nil {
		return Rules{}, err
	}
	lists, err := application.database.RuleListStatuses(ctx)
	if err != nil {
		return Rules{}, err
	}
	return applicationRules(value, lists)
}

// SaveRules replaces the rule list. New sets take new IDs; a list no set
// named before is downloaded soon after.
func (application *Service) SaveRules(ctx context.Context, request SaveRulesRequest) (Rules, error) {
	sets, sources, err := prepareRules(request.Sets, request.Final)
	if err != nil {
		return Rules{}, err
	}
	stored := store.Rules{Sets: make([]store.RuleSet, 0, len(sets)), Final: storeTarget(request.Final)}
	for _, set := range sets {
		if set.ID == "" {
			if set.ID, err = database.NewID(application.random, "rule_set"); err != nil {
				return Rules{}, err
			}
		}
		lines, err := json.Marshal(set.Lines)
		if err != nil {
			return Rules{}, err
		}
		exceptions := make([]store.RuleException, 0, len(set.Exceptions))
		for _, exception := range set.Exceptions {
			exceptions = append(exceptions, store.RuleException{EntryNodeID: exception.EntryNodeID, Target: storeTarget(exception.Target)})
		}
		stored.Sets = append(stored.Sets, store.RuleSet{ID: set.ID, Name: set.Name, Icon: set.Icon, Lines: lines,
			Target: storeTarget(set.Target), Exceptions: exceptions})
	}
	if _, err := application.database.ReplaceRules(ctx, stored, request.ExpectedUpdatedAt, sources, application.now().UTC()); err != nil {
		return Rules{}, err
	}
	application.RequestRuleListRefresh()
	return application.Rules(ctx)
}

// RequestRuleListRefresh asks the refresh loop to download the lists that
// are due without waiting for its next round.
func (application *Service) RequestRuleListRefresh() {
	select {
	case application.listRequests <- struct{}{}:
	default:
	}
}

// RuleListRefreshRequests delivers RequestRuleListRefresh to the refresh loop.
func (application *Service) RuleListRefreshRequests() <-chan struct{} {
	return application.listRequests
}

// RefreshDueRuleLists downloads every remote list that is due. A list that
// fails keeps what it last read and is tried again later.
func (application *Service) RefreshDueRuleLists(ctx context.Context) error {
	due, err := application.database.DueRuleLists(ctx, application.now().UTC())
	if err != nil {
		return err
	}
	for _, list := range due {
		if err := ctx.Err(); err != nil {
			return err
		}
		err := application.refreshRuleList(ctx, list.Source)
		application.telemetry.RecordOperation(ctx, "rules.refresh", "Rule list download", err, telemetry.OperationLogContext{})
	}
	return nil
}

func (application *Service) refreshRuleList(ctx context.Context, source string) error {
	content, err := application.fetchRuleList(ctx, ruleListURL(source))
	var lines []RuleLine
	if err == nil {
		lines, err = parseRuleList(content)
	}
	at := application.now().UTC()
	if err != nil {
		if recordErr := application.database.RecordRuleListFailure(ctx, source, ruleListErrorCode(err), at, at.Add(ruleListRetry)); recordErr != nil {
			return recordErr
		}
		return err
	}
	_, err = application.database.SaveRuleListContent(ctx, source, encodeRuleList(lines), len(lines), at, at.Add(ruleListRefresh))
	return err
}

// fetchRuleList downloads a list under the panel's source network policy,
// at most three downloads at a time.
func (application *Service) fetchRuleList(ctx context.Context, url string) ([]byte, error) {
	select {
	case application.refreshSlots <- struct{}{}:
	case <-ctx.Done():
		return nil, ctx.Err()
	}
	defer func() { <-application.refreshSlots }()
	effective, err := application.settings.EffectiveSettings(ctx)
	if err != nil {
		return nil, err
	}
	return fetchURL(ctx, url, effective.Subscription.PrivateSourceCIDRs, MaximumRuleListBytes)
}

// RuleMatch is the rule set that takes traffic to a domain or address,
// and the match that takes it; SetID is empty when no set does and the
// rest of the traffic takes it.
type RuleMatch struct {
	SetID  string     `json:"set_id,omitempty"`
	Line   *RuleLine  `json:"line,omitempty"`
	List   string     `json:"list,omitempty"`
	Target RuleTarget `json:"target"`
}

// MatchRule finds where the saved rules take traffic to target, a domain
// or an address, testing the remote lists as the panel last downloaded them.
func (application *Service) MatchRule(ctx context.Context, target string) (RuleMatch, error) {
	target = strings.ToLower(strings.TrimSuffix(strings.TrimSpace(target), "."))
	address, addressErr := netip.ParseAddr(target)
	domain := ""
	if addressErr != nil {
		if !validRuleDomain(target) {
			return RuleMatch{}, policyError("target", "invalid_target")
		}
		domain = target
	} else {
		address = address.Unmap()
	}
	value, err := application.database.Rules(ctx)
	if err != nil {
		return RuleMatch{}, err
	}
	rules, err := applicationRules(value, nil)
	if err != nil {
		return RuleMatch{}, err
	}
	lists, err := application.ruleListMatches(ctx)
	if err != nil {
		return RuleMatch{}, err
	}
	for _, set := range rules.Sets {
		for _, line := range set.Lines {
			if line.Kind != LineList {
				if lineMatches(line, domain, address) {
					return RuleMatch{SetID: set.ID, Line: &line, Target: set.Target}, nil
				}
				continue
			}
			for _, entry := range lists[line.Value] {
				if lineMatches(entry, domain, address) {
					return RuleMatch{SetID: set.ID, Line: &entry, List: line.Value, Target: set.Target}, nil
				}
			}
		}
	}
	return RuleMatch{Target: rules.Final}, nil
}

// ruleListMatches reads every remote list's matches as the panel last
// downloaded them.
func (application *Service) ruleListMatches(ctx context.Context) (map[string][]RuleLine, error) {
	lists, err := application.database.RuleListContents(ctx)
	if err != nil {
		return nil, err
	}
	return decodeRuleLists(lists), nil
}

func decodeRuleLists(lists []store.RuleList) map[string][]RuleLine {
	matches := make(map[string][]RuleLine, len(lists))
	for _, list := range lists {
		if list.Content == nil {
			continue
		}
		// The panel wrote the content, so it reads.
		lines, _ := parseRuleList(list.Content)
		matches[list.Source] = lines
	}
	return matches
}

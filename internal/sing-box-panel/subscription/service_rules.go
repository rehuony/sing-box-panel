// SPDX-License-Identifier: GPL-3.0-or-later

package subscription

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"net/netip"
	"strings"
	"sync"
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

// Rules reads the rule sets with the state of the remote lists they name.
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

// SaveRules replaces the rule sets. New sets take new IDs; a list no set
// named before is downloaded soon after. A set the routing names and the
// request drops leaves the routing.
func (application *Service) SaveRules(ctx context.Context, request SaveRulesRequest) (Rules, error) {
	sets, sources, err := prepareRules(request.Sets)
	if err != nil {
		return Rules{}, err
	}
	stored := store.Rules{Sets: make([]store.RuleSet, 0, len(sets))}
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
		stored.Sets = append(stored.Sets, store.RuleSet{ID: set.ID, Name: set.Name, Icon: set.Icon, Lines: lines})
	}
	application.policyMu.Lock()
	defer application.policyMu.Unlock()
	state, err := application.database.LoadNetworkState(ctx, true)
	if err != nil {
		return Rules{}, err
	}
	changed := make(map[string]bool)
	previous := make(map[string]json.RawMessage)
	for _, set := range state.Rules.Sets {
		previous[set.ID] = set.Lines
	}
	for _, set := range stored.Sets {
		if !bytes.Equal(previous[set.ID], set.Lines) {
			changed[set.ID] = true
		}
	}
	state.Rules = stored
	if err := application.preflightRules(ctx, state, changed, false); err != nil {
		return Rules{}, networkPolicyError("sets", err)
	}
	if _, err := application.database.ReplaceRules(ctx, stored, request.ExpectedUpdatedAt, sources, application.now().UTC()); err != nil {
		return Rules{}, err
	}
	application.RequestRuleListRefresh()
	application.RequestNetworkSync()
	return application.Rules(ctx)
}

// RuleListEntries is what the panel last downloaded of a remote list, as the
// matches it read.
type RuleListEntries struct {
	Source    string     `json:"source"`
	FetchedAt *time.Time `json:"fetched_at,omitempty"`
	Lines     []RuleLine `json:"lines"`
}

// RuleListEntries reads the matches of a remote list the rule sets name; a
// list not downloaded yet has none.
func (application *Service) RuleListEntries(ctx context.Context, source string) (RuleListEntries, error) {
	list, err := application.database.RuleListContent(ctx, source)
	if err != nil {
		return RuleListEntries{}, err
	}
	entries := RuleListEntries{Source: list.Source, FetchedAt: list.FetchedAt, Lines: []RuleLine{}}
	if list.Content != nil {
		// The panel wrote the content, so it reads.
		lines, _ := parseRuleList(list.Content)
		entries.Lines = append(entries.Lines, lines...)
	}
	return entries, nil
}

// RefreshRuleLists downloads the named remote lists now, or every one the
// rule sets name when sources is empty, and returns the state of them all.
// A list that fails keeps what it last read.
func (application *Service) RefreshRuleLists(ctx context.Context, sources []string) ([]RuleListStatus, error) {
	held, err := application.database.RuleListStatuses(ctx)
	if err != nil {
		return nil, err
	}
	known := map[string]bool{}
	for _, list := range held {
		known[list.Source] = true
	}
	if len(sources) == 0 {
		for _, list := range held {
			sources = append(sources, list.Source)
		}
	}
	for index, source := range sources {
		if !known[source] {
			return nil, policyError(fmt.Sprintf("sources[%d]", index), "unknown_list")
		}
	}
	if err := application.downloadRuleLists(ctx, sources); err != nil {
		return nil, err
	}
	rules, err := application.Rules(ctx)
	if err != nil {
		return nil, err
	}
	return rules.Lists, nil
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
	sources := make([]string, len(due))
	for i, list := range due {
		sources[i] = list.Source
	}
	return application.downloadRuleLists(ctx, sources)
}

// Hold each slot through parsing and storage so large lists cannot pile up
// waiting for policy validation.
func (application *Service) downloadRuleLists(ctx context.Context, sources []string) error {
	var downloads sync.WaitGroup
	for _, source := range sources {
		select {
		case application.refreshSlots <- struct{}{}:
		case <-ctx.Done():
			downloads.Wait()
			return ctx.Err()
		}
		downloads.Go(func() {
			defer func() { <-application.refreshSlots }()
			err := application.refreshRuleList(ctx, source)
			application.telemetry.RecordOperation(ctx, "rules.refresh", "Rule list download", err, telemetry.OperationLogContext{})
		})
	}
	downloads.Wait()
	return ctx.Err()
}

func (application *Service) refreshRuleList(ctx context.Context, source string) error {
	content, err := application.fetchRuleList(ctx, ruleListURL(source))
	var lines []RuleLine
	if err == nil {
		lines, err = parseRuleList(content)
	}
	application.policyMu.Lock()
	defer application.policyMu.Unlock()
	var encoded []byte
	if err == nil {
		encoded = encodeRuleList(lines)
		err = application.preflightRuleList(ctx, source, encoded)
	}
	at := application.now().UTC()
	if err != nil {
		if recordErr := application.database.RecordRuleListFailure(ctx, source, ruleListErrorCode(err), at, at.Add(ruleListRetry)); recordErr != nil {
			return recordErr
		}
		return err
	}
	changed, err := application.database.SaveRuleListContent(ctx, source, encoded, len(lines), at, at.Add(ruleListRefresh))
	if err == nil && changed {
		application.RequestNetworkSync()
	}
	return err
}

// fetchRuleList downloads a list under the panel's source network policy.
func (application *Service) fetchRuleList(ctx context.Context, url string) ([]byte, error) {
	effective, err := application.settings.EffectiveSettings(ctx)
	if err != nil {
		return nil, err
	}
	return fetchURL(ctx, url, effective.Subscription.PrivateSourceCIDRs, MaximumRuleListBytes)
}

// RuleMatch is a rule set that matches traffic to a domain or address, and
// its first match that does; List names the remote list the match is from.
type RuleMatch struct {
	SetID string   `json:"set_id"`
	Line  RuleLine `json:"line"`
	List  string   `json:"list,omitempty"`
}

// RuleMatches is every rule set that matches traffic to Target, in the
// order the sets are kept.
type RuleMatches struct {
	Target  string      `json:"target"`
	Matches []RuleMatch `json:"matches"`
}

// MatchRule finds the rule sets that match traffic to target, a domain or an
// address, testing the remote lists as the panel last downloaded them. Which
// one takes the traffic is the routing's to say.
func (application *Service) MatchRule(ctx context.Context, target string) (RuleMatches, error) {
	target = strings.ToLower(strings.TrimSuffix(strings.TrimSpace(target), "."))
	address, addressErr := netip.ParseAddr(target)
	domain := ""
	if addressErr != nil {
		if !validRuleDomain(target) {
			return RuleMatches{}, policyError("target", "invalid_target")
		}
		domain = target
	} else {
		address = address.Unmap()
	}
	value, err := application.database.Rules(ctx)
	if err != nil {
		return RuleMatches{}, err
	}
	rules, err := applicationRules(value, nil)
	if err != nil {
		return RuleMatches{}, err
	}
	lists, err := application.ruleListMatches(ctx)
	if err != nil {
		return RuleMatches{}, err
	}
	return RuleMatches{Target: target, Matches: matchSets(rules.Sets, lists, domain, address)}, nil
}

// matchSets returns each set that matches domain or address, with its first
// match that does.
func matchSets(sets []RuleSet, lists map[string][]RuleLine, domain string, address netip.Addr) []RuleMatch {
	matches := []RuleMatch{}
	for _, set := range sets {
	lines:
		for _, line := range set.Lines {
			if line.Kind != LineList {
				if lineMatches(line, domain, address) {
					matches = append(matches, RuleMatch{SetID: set.ID, Line: line})
					break
				}
				continue
			}
			for _, entry := range lists[line.Value] {
				if lineMatches(entry, domain, address) {
					matches = append(matches, RuleMatch{SetID: set.ID, Line: entry, List: line.Value})
					break lines
				}
			}
		}
	}
	return matches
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
		if lines, err := parseRuleList(list.Content); err == nil {
			matches[list.Source] = lines
		}
	}
	return matches
}

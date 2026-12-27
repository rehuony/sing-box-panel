// SPDX-License-Identifier: GPL-3.0-or-later

package subscription

import (
	"encoding/json"
	"fmt"
	"net/netip"
	"regexp"
	"strings"
	"time"
	"unicode"
	"unicode/utf8"

	"github.com/rehuony/sing-box-panel/internal/sing-box-panel/store"
)

// The kinds of a rule line: a whole domain, a domain and its subdomains, a
// part of a domain, an address range, or a remote list.
const (
	LineDomain        = "domain"
	LineDomainSuffix  = "domain_suffix"
	LineDomainKeyword = "domain_keyword"
	LineIPCIDR        = "ip_cidr"
	LineList          = "list"
)

const (
	maximumRuleSetLines = 5000
	maximumRuleLines    = 20_000
	maximumRuleLists    = 64
)

// RuleLine is one match of a rule set. A list's value is a list source:
// geosite:<name>, geoip:<name> or an http(s) URL.
type RuleLine struct {
	Kind  string `json:"kind"`
	Value string `json:"value"`
}

// RuleSet is a named group of matches. Where its traffic goes is the
// network routing's to say.
type RuleSet struct {
	ID    string     `json:"id"`
	Name  string     `json:"name"`
	Icon  string     `json:"icon"`
	Lines []RuleLine `json:"lines"`
}

// RuleListStatus is what the panel last downloaded of a remote list.
type RuleListStatus struct {
	Source        string     `json:"source"`
	EntryCount    int        `json:"entry_count"`
	FetchedAt     *time.Time `json:"fetched_at,omitempty"`
	LastAttemptAt *time.Time `json:"last_attempt_at,omitempty"`
	LastError     string     `json:"last_error,omitempty"`
}

// Rules is the rule sets in the order the user keeps them, and the remote
// lists they name.
type Rules struct {
	Sets      []RuleSet        `json:"sets"`
	Lists     []RuleListStatus `json:"lists"`
	UpdatedAt time.Time        `json:"updated_at"`
}

// SaveRulesRequest replaces the rule sets read at ExpectedUpdatedAt, which
// the request's If-Match names. A set without an ID is new.
type SaveRulesRequest struct {
	Sets              []RuleSet `json:"sets"`
	ExpectedUpdatedAt time.Time `json:"-"`
}

// ruleSetIcon is the form of an icon key; the Web application decides which
// keys it draws.
var ruleSetIcon = regexp.MustCompile(`^[a-z][a-z0-9-]{0,31}$`)

// listName is the form of a geosite or geoip list name.
var listName = regexp.MustCompile(`^[a-z0-9][a-z0-9!@._-]{0,127}$`)

// prepareRules checks the rule sets and returns them with their lines
// normalized, and the list sources they name, in order and each once.
func prepareRules(sets []RuleSet) ([]RuleSet, []string, error) {
	if len(sets) > store.MaximumRuleSets {
		return nil, nil, policyError("sets", "too_many_rule_sets")
	}
	prepared := make([]RuleSet, 0, len(sets))
	names := map[string]bool{}
	ids := map[string]bool{}
	sources := []string{}
	seenSources := map[string]bool{}
	total := 0
	for index, set := range sets {
		path := fmt.Sprintf("sets[%d]", index)
		if set.ID != "" && (!policyID(set.ID) || ids[set.ID]) {
			return nil, nil, policyError(path+".id", "invalid_value")
		}
		ids[set.ID] = true
		if !validRuleSetName(set.Name) {
			return nil, nil, policyError(path+".name", "invalid_value")
		}
		folded := strings.ToLower(set.Name)
		if names[folded] {
			return nil, nil, policyError(path+".name", "duplicate_name")
		}
		names[folded] = true
		if !ruleSetIcon.MatchString(set.Icon) {
			return nil, nil, policyError(path+".icon", "invalid_icon")
		}
		total += len(set.Lines)
		if len(set.Lines) > maximumRuleSetLines || total > maximumRuleLines {
			return nil, nil, policyError(path+".lines", "too_many_rules")
		}
		seen := map[RuleLine]bool{}
		lines := make([]RuleLine, 0, len(set.Lines))
		for lineIndex, line := range set.Lines {
			linePath := fmt.Sprintf("%s.lines[%d]", path, lineIndex)
			normalized, err := normalizeRuleLine(line)
			if err != nil {
				return nil, nil, policyError(linePath+".value", err.Error())
			}
			if seen[normalized] {
				return nil, nil, policyError(linePath, "duplicate_rule")
			}
			seen[normalized] = true
			lines = append(lines, normalized)
			if normalized.Kind == LineList && !seenSources[normalized.Value] {
				seenSources[normalized.Value] = true
				sources = append(sources, normalized.Value)
			}
		}
		set.Lines = lines
		prepared = append(prepared, set)
	}
	if len(sources) > maximumRuleLists {
		return nil, nil, policyError("sets", "too_many_lists")
	}
	return prepared, sources, nil
}

func validRuleSetName(name string) bool {
	return name != "" && len(name) <= 128 && strings.TrimSpace(name) == name && utf8.ValidString(name) &&
		strings.IndexFunc(name, unicode.IsControl) < 0
}

// normalizeRuleLine returns a line in the form it is stored and served in,
// or an error naming why no client could take it: domains are lower case,
// an address is a range of one, and a list names its source in full.
func normalizeRuleLine(line RuleLine) (RuleLine, error) {
	value := line.Value
	switch line.Kind {
	case LineDomain, LineDomainSuffix, LineDomainKeyword:
		value = strings.ToLower(value)
		if line.Kind == LineDomainSuffix {
			value = strings.TrimPrefix(value, ".")
		}
		if !validRuleDomain(value) {
			return line, fmt.Errorf("invalid_domain")
		}
	case LineIPCIDR:
		prefix, err := parseRulePrefix(value)
		if err != nil {
			return line, fmt.Errorf("invalid_ip_cidr")
		}
		value = prefix.String()
	case LineList:
		source, err := normalizeListSource(value)
		if err != nil {
			return line, err
		}
		value = source
	default:
		return line, fmt.Errorf("unsupported_rule")
	}
	return RuleLine{Kind: line.Kind, Value: value}, nil
}

// validRuleDomain accepts what every client takes in a domain match.
func validRuleDomain(value string) bool {
	return value != "" && len(value) <= 253 && strings.IndexFunc(value, func(r rune) bool {
		return !(r >= 'a' && r <= 'z' || r >= '0' && r <= '9' || r == '-' || r == '.' || r == '_')
	}) < 0
}

func parseRulePrefix(value string) (netip.Prefix, error) {
	if addr, err := netip.ParseAddr(value); err == nil && addr.Zone() == "" {
		return netip.PrefixFrom(addr.Unmap(), addr.Unmap().BitLen()), nil
	}
	prefix, err := netip.ParsePrefix(value)
	if err != nil {
		return netip.Prefix{}, err
	}
	return prefix.Masked(), nil
}

// normalizeListSource checks a list source: geosite:<name> or
// geoip:<name> from the community rule lists, or an http(s) URL.
func normalizeListSource(value string) (string, error) {
	if kind, name, found := strings.Cut(value, ":"); found && (kind == "geosite" || kind == "geoip") {
		name = strings.ToLower(name)
		if !listName.MatchString(name) {
			return "", fmt.Errorf("invalid_list")
		}
		return kind + ":" + name, nil
	}
	parsed, err := parseSourceURL(value)
	if err != nil || parsed.User != nil || len(value) > 2048 || !validLoonAtom(value) {
		return "", fmt.Errorf("invalid_url")
	}
	return value, nil
}

// ruleListURL is where the panel downloads a list source.
func ruleListURL(source string) string {
	const base = "https://raw.githubusercontent.com/MetaCubeX/meta-rules-dat/meta/geo/"
	if name, found := strings.CutPrefix(source, "geosite:"); found {
		return base + "geosite/" + name + ".list"
	}
	if name, found := strings.CutPrefix(source, "geoip:"); found {
		return base + "geoip/" + name + ".list"
	}
	return source
}

func applicationRules(value store.Rules, lists []store.RuleList) (Rules, error) {
	rules := Rules{Sets: make([]RuleSet, 0, len(value.Sets)), Lists: []RuleListStatus{}, UpdatedAt: value.UpdatedAt}
	for _, set := range value.Sets {
		lines := []RuleLine{}
		if err := json.Unmarshal(set.Lines, &lines); err != nil {
			return Rules{}, fmt.Errorf("decode rule set %s: %w", set.ID, err)
		}
		rules.Sets = append(rules.Sets, RuleSet{ID: set.ID, Name: set.Name, Icon: set.Icon, Lines: lines})
	}
	for _, list := range lists {
		rules.Lists = append(rules.Lists, RuleListStatus{Source: list.Source, EntryCount: list.EntryCount, FetchedAt: list.FetchedAt,
			LastAttemptAt: list.LastAttemptAt, LastError: list.LastError})
	}
	return rules, nil
}

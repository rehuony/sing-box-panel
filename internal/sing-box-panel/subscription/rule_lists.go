// SPDX-License-Identifier: GPL-3.0-or-later

package subscription

import (
	"bytes"
	"encoding/json"
	"errors"
	"net/netip"
	"strings"
	"unicode/utf8"

	"go.yaml.in/yaml/v3"
)

const (
	// MaximumRuleListBytes bounds one downloaded list.
	MaximumRuleListBytes = 16 << 20
	// maximumRuleListEntries bounds the matches one list holds.
	maximumRuleListEntries = 500_000
)

var (
	ErrRuleListUnavailable = errors.New("a referenced rule list has no usable download")
	// ErrRuleListFormat is a list in no form the panel reads, such as a
	// binary rule set.
	ErrRuleListFormat = errors.New("rule list format is not supported")
	// ErrRuleListEmpty is a list without a match the panel reads.
	ErrRuleListEmpty = errors.New("rule list holds no rule")
	// ErrRuleListTooLarge is a list with more matches than the panel keeps.
	ErrRuleListTooLarge = errors.New("rule list holds too many rules")
)

// ruleListErrorCode is the fixed code a list's failed download records.
func ruleListErrorCode(err error) string {
	switch {
	case errors.Is(err, ErrNetworkConfigurationTooLarge):
		return "network_configuration_too_large"
	case errors.Is(err, ErrRuleListFormat):
		return "format_unsupported"
	case errors.Is(err, ErrRuleListEmpty):
		return "empty_list"
	case errors.Is(err, ErrRuleListTooLarge):
		return "too_many_rules"
	}
	if code := FetchErrorCode(err); code != "" {
		return code
	}
	return "request_failed"
}

// parseRuleList reads the domains and address ranges of a list: a sing-box
// source rule set, a YAML payload, or lines of classical rules, domains in
// mihomo's or v2ray's notation, or address ranges. Matches of other kinds
// are left out, since no client could take them from every list.
func parseRuleList(content []byte) ([]RuleLine, error) {
	// A binary rule set, such as sing-box's .srs or mihomo's .mrs, holds
	// control bytes no text list does.
	if !utf8.Valid(content) || bytes.IndexFunc(content, func(r rune) bool { return r < ' ' && r != '\t' && r != '\n' && r != '\r' }) >= 0 {
		return nil, ErrRuleListFormat
	}
	trimmed := bytes.TrimSpace(content)
	collector := ruleCollector{seen: map[RuleLine]bool{}}
	switch {
	case bytes.HasPrefix(trimmed, []byte("{")):
		if err := collector.singBox(trimmed); err != nil {
			return nil, err
		}
	case yamlPayload(trimmed):
		var document struct {
			Payload []string `yaml:"payload"`
		}
		if err := yaml.Unmarshal(trimmed, &document); err != nil {
			return nil, ErrRuleListFormat
		}
		for _, item := range document.Payload {
			collector.text(item)
		}
	default:
		for _, line := range strings.Split(string(trimmed), "\n") {
			collector.text(line)
		}
	}
	if len(collector.lines) > maximumRuleListEntries {
		return nil, ErrRuleListTooLarge
	}
	if len(collector.lines) == 0 {
		return nil, ErrRuleListEmpty
	}
	return collector.lines, nil
}

// yamlPayload reports whether content is a YAML document with a payload.
func yamlPayload(content []byte) bool {
	for _, line := range bytes.Split(content, []byte("\n")) {
		if bytes.HasPrefix(line, []byte("payload:")) {
			return true
		}
	}
	return false
}

type ruleCollector struct {
	lines []RuleLine
	seen  map[RuleLine]bool
}

func (c *ruleCollector) add(kind, value string) {
	if len(c.lines) > maximumRuleListEntries {
		return
	}
	line, err := normalizeRuleLine(RuleLine{Kind: kind, Value: value})
	if err != nil || c.seen[line] {
		return
	}
	c.seen[line] = true
	c.lines = append(c.lines, line)
}

// text reads one line of a list.
func (c *ruleCollector) text(raw string) {
	line := strings.TrimSpace(strings.Trim(strings.TrimSpace(raw), `'"`))
	if line == "" || strings.HasPrefix(line, "#") || strings.HasPrefix(line, ";") || strings.HasPrefix(line, "//") {
		return
	}
	if kind, rest, found := strings.Cut(line, ","); found {
		value, _, _ := strings.Cut(rest, ",")
		value = strings.TrimSpace(value)
		switch strings.ToUpper(strings.TrimSpace(kind)) {
		case "DOMAIN", "HOST":
			c.add(LineDomain, value)
		case "DOMAIN-SUFFIX", "HOST-SUFFIX":
			c.add(LineDomainSuffix, value)
		case "DOMAIN-KEYWORD", "HOST-KEYWORD":
			c.add(LineDomainKeyword, value)
		case "IP-CIDR", "IP-CIDR6", "IP6-CIDR":
			c.add(LineIPCIDR, value)
		}
		return
	}
	// v2ray's notation may end in attributes.
	line, _, _ = strings.Cut(line, " ")
	switch {
	case strings.HasPrefix(line, "full:"):
		c.add(LineDomain, strings.TrimPrefix(line, "full:"))
	case strings.HasPrefix(line, "domain:"):
		c.add(LineDomainSuffix, strings.TrimPrefix(line, "domain:"))
	case strings.HasPrefix(line, "keyword:"):
		c.add(LineDomainKeyword, strings.TrimPrefix(line, "keyword:"))
	case strings.HasPrefix(line, "regexp:"), strings.HasPrefix(line, "include:"):
	case strings.HasPrefix(line, "+."):
		c.add(LineDomainSuffix, line[2:])
	case strings.HasPrefix(line, "*."):
		c.add(LineDomainSuffix, line[2:])
	case strings.HasPrefix(line, "."):
		c.add(LineDomainSuffix, line[1:])
	default:
		if _, err := parseRulePrefix(line); err == nil {
			c.add(LineIPCIDR, line)
		} else {
			c.add(LineDomain, line)
		}
	}
}

// singBox reads a sing-box source rule set. A rule that also matches by
// anything else, such as a port, or that combines domains with addresses,
// which sing-box requires together, would match more traffic on its own and
// is left out.
func (c *ruleCollector) singBox(content []byte) error {
	var document struct {
		Rules []map[string]json.RawMessage `json:"rules"`
	}
	if err := json.Unmarshal(content, &document); err != nil || document.Rules == nil {
		return ErrRuleListFormat
	}
	fields := map[string]string{"domain": LineDomain, "domain_suffix": LineDomainSuffix, "domain_keyword": LineDomainKeyword, "ip_cidr": LineIPCIDR}
	for _, rule := range document.Rules {
		domains, addresses, other := false, false, false
		for field := range rule {
			switch field {
			case "domain", "domain_suffix", "domain_keyword":
				domains = true
			case "ip_cidr":
				addresses = true
			default:
				other = true
			}
		}
		if other || domains && addresses {
			continue
		}
		for field, kind := range fields {
			raw, present := rule[field]
			if !present {
				continue
			}
			var values []string
			if json.Unmarshal(raw, &values) != nil {
				var value string
				if json.Unmarshal(raw, &value) != nil {
					continue
				}
				values = []string{value}
			}
			for _, value := range values {
				c.add(kind, value)
			}
		}
	}
	return nil
}

// encodeRuleList writes matches one per line in the classical form, which
// is how the panel keeps a list and how mihomo and Loon read a rule set.
// Address ranges are matched by the connection's own address: the client
// never resolves a domain only to test them.
func encodeRuleList(lines []RuleLine) []byte {
	var output bytes.Buffer
	for _, line := range lines {
		value := classicalLine(line)
		if value == "" {
			continue
		}
		output.WriteString(value)
		if line.Kind == LineIPCIDR {
			output.WriteString(",no-resolve")
		}
		output.WriteByte('\n')
	}
	return output.Bytes()
}

// storedRuleLines reads only encodeRuleList's output. The download already
// normalized the matches and removed duplicates before storing them.
func storedRuleLines(content []byte, count int) []RuleLine {
	lines := make([]RuleLine, 0, count)
	for line := range strings.SplitSeq(string(content), "\n") {
		kind, value, _ := strings.Cut(line, ",")
		switch kind {
		case "DOMAIN":
			kind = LineDomain
		case "DOMAIN-SUFFIX":
			kind = LineDomainSuffix
		case "DOMAIN-KEYWORD":
			kind = LineDomainKeyword
		case "IP-CIDR", "IP-CIDR6":
			kind = LineIPCIDR
			value = strings.TrimSuffix(value, ",no-resolve")
		default:
			continue
		}
		lines = append(lines, RuleLine{Kind: kind, Value: value})
	}
	return lines
}

// classicalLine writes a match as a classical rule without its policy, or
// "" for a list.
func classicalLine(line RuleLine) string {
	switch line.Kind {
	case LineDomain:
		return "DOMAIN," + line.Value
	case LineDomainSuffix:
		return "DOMAIN-SUFFIX," + line.Value
	case LineDomainKeyword:
		return "DOMAIN-KEYWORD," + line.Value
	case LineIPCIDR:
		if value, err := netip.ParsePrefix(line.Value); err == nil && value.Addr().Is6() {
			return "IP-CIDR6," + line.Value
		}
		return "IP-CIDR," + line.Value
	}
	return ""
}

// singBoxRuleList writes matches as a sing-box source rule set.
func singBoxRuleList(lines []RuleLine) []byte {
	content, _ := json.Marshal(map[string]any{"version": 3, "rules": singBoxHeadlessRules(lines)})
	return append(content, '\n')
}

// singBoxHeadlessRules writes matches as the rules of a sing-box rule set.
// Domains and addresses take a rule each, since sing-box requires both of
// one rule.
func singBoxHeadlessRules(lines []RuleLine) []any {
	domains := map[string][]string{}
	addresses := []string{}
	for _, line := range lines {
		if line.Kind == LineIPCIDR {
			addresses = append(addresses, line.Value)
		} else if line.Kind != LineList {
			domains[line.Kind] = append(domains[line.Kind], line.Value)
		}
	}
	rules := []any{}
	if len(domains) > 0 {
		rules = append(rules, domains)
	}
	if len(addresses) > 0 {
		rules = append(rules, map[string][]string{"ip_cidr": addresses})
	}
	return rules
}

// setMatches returns a rule set's matches: its own lines, then those of
// each list it names as the panel last downloaded it.
func setMatches(set RuleSet, lists map[string][]RuleLine) ([]RuleLine, error) {
	matches := []RuleLine{}
	for _, line := range set.Lines {
		if line.Kind == LineList {
			if len(lists[line.Value]) == 0 {
				return nil, ErrRuleListUnavailable
			}
			matches = append(matches, lists[line.Value]...)
		} else {
			matches = append(matches, line)
		}
	}
	return matches, nil
}

// lineMatches reports whether a match takes traffic to target, a domain or
// an address. A domain never matches an address range: the client tests
// those against the address it connects to.
func lineMatches(line RuleLine, domain string, address netip.Addr) bool {
	switch line.Kind {
	case LineDomain:
		return domain != "" && domain == line.Value
	case LineDomainSuffix:
		return domain != "" && (domain == line.Value || strings.HasSuffix(domain, "."+line.Value))
	case LineDomainKeyword:
		return domain != "" && strings.Contains(domain, line.Value)
	case LineIPCIDR:
		if !address.IsValid() {
			return false
		}
		prefix, err := netip.ParsePrefix(line.Value)
		return err == nil && prefix.Contains(address)
	}
	return false
}

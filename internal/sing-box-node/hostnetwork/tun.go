// SPDX-License-Identifier: GPL-3.0-or-later

package hostnetwork

import (
	"encoding/json"
	"errors"
	"fmt"
	"net"
	"os"
	"slices"
	"strings"

	"github.com/rehuony/sing-box-panel/internal/configuration"
	"github.com/rehuony/sing-box-panel/internal/nodeapi"
	"github.com/rehuony/sing-box-panel/internal/singbox"
)

var tunAddresses = []string{"172.31.255.1/30", "fdfe:dcba:9876::1/126"}

const (
	Interface  = "sbp-tun0"
	HostTag    = nodeapi.NetworkTagPrefix + "host-tun"
	Table      = 20223
	Rule       = 28600
	Fallback   = 32770
	inputMark  = 0x53425001
	outputMark = 0x53425002
	resetMark  = 0x53425003
)

// ProbeMark bypasses an active host TUN for the agent's temporary
// sing-box link checks, just like DirectDialer for raw TCP probes.
func ProbeMark() int {
	if os.Getenv("SING_BOX_SYSTEMD_SCOPE") == "system" {
		if _, err := net.InterfaceByName(Interface); err == nil {
			return outputMark
		}
	}
	return 0
}

// Compose operates only on the applied bytes, just before sing-box check
// or run. No TUN, global routing changes, or DNS settings are persisted in
// the user's file, the panel's graph, or a subscription.
func Compose(base []byte, version string, enabled bool) ([]byte, error) {
	parsed, err := configuration.Parse(base)
	if err != nil {
		return nil, err
	}
	doc := parsed.Configuration()
	// JSON decoders may also accept case-insensitive struct fields. Never
	// let an alternate spelling override a managed inbound or route.
	for key := range doc {
		if (strings.EqualFold(key, "inbounds") || strings.EqualFold(key, "route")) && key != strings.ToLower(key) {
			return nil, fmt.Errorf("use the lowercase configuration key %q", strings.ToLower(key))
		}
	}
	inbounds, _ := doc["inbounds"].([]any)
	for _, entry := range inbounds {
		inbound, _ := entry.(map[string]any)
		for key, value := range inbound {
			switch strings.ToLower(key) {
			case "type":
				switch value {
				case "tun", "tproxy", "redirect":
					return nil, errors.New("transparent inbounds are reserved for Host networking")
				}
			case "tag":
				if value == HostTag {
					return nil, fmt.Errorf("%s is reserved for Host networking", HostTag)
				}
			}
		}
	}
	if !enabled {
		return base, nil
	}
	line, ok := singbox.LineOf(version)
	if !ok {
		return nil, errors.New("host networking requires sing-box 1.13.19 or newer")
	}
	if hasMark(doc) {
		return nil, errors.New("host networking conflicts with routing_mark or default_mark")
	}
	route, _ := doc["route"].(map[string]any)
	if route == nil {
		route = map[string]any{}
		doc["route"] = route
	}
	if name, _ := route["default_interface"].(string); name != "" || route["auto_detect_interface"] == false {
		return nil, errors.New("host networking requires automatic outbound interface detection")
	}
	route["auto_detect_interface"] = true
	tun := map[string]any{
		"type": "tun", "tag": HostTag, "interface_name": Interface,
		"address":    tunAddresses,
		"auto_route": true, "auto_redirect": true, "strict_route": false,
		"iproute2_table_index": Table, "iproute2_rule_index": Rule,
		"auto_redirect_iproute2_fallback_rule_index": Fallback,
		"auto_redirect_input_mark":                   inputMark, "auto_redirect_output_mark": outputMark, "auto_redirect_reset_mark": resetMark,
		// Only local output, including UID 0. Leave forwarded traffic, LAN
		// destinations and the node's marked control sockets alone.
		"include_interface":     []string{"lo"},
		"route_exclude_address": []string{"0.0.0.0/8", "10.0.0.0/8", "100.64.0.0/10", "127.0.0.0/8", "169.254.0.0/16", "172.16.0.0/12", "192.168.0.0/16", "224.0.0.0/4", "::1/128", "fc00::/7", "fe80::/10", "ff00::/8"},
	}
	if line.Name == "1.14" {
		// Keep the host resolver. 1.13 does not recognize dns_mode.
		tun["dns_mode"] = "disabled"
	}
	doc["inbounds"] = append(inbounds, tun)
	rules, _ := route["rules"].([]any)
	addHostInbound(rules)
	// A DNS request must not fall through to the graph's catch-all proxy.
	// Sniffing before ordinary routing also works for a direct-only graph.
	prefix := []any{map[string]any{"inbound": HostTag, "port": 53, "action": "hijack-dns"}}
	if !slices.ContainsFunc(rules, managedSniff) {
		prefix = append(prefix, map[string]any{"inbound": HostTag, "action": "sniff"})
	}
	route["rules"] = append(prefix, rules...)
	return json.Marshal(doc)
}

func hasMark(value any) bool {
	switch item := value.(type) {
	case map[string]any:
		for key, child := range item {
			if strings.EqualFold(key, "routing_mark") || strings.EqualFold(key, "default_mark") || hasMark(child) {
				return true
			}
		}
	case []any:
		for _, child := range item {
			if hasMark(child) {
				return true
			}
		}
	}
	return false
}

func managedSniff(value any) bool {
	rule, _ := value.(map[string]any)
	tags, _ := rule["inbound"].([]any)
	return rule["action"] == "sniff" && slices.Contains(tags, any(HostTag))
}

// The network inbound marker is present on every generated matcher, even
// when this node isn't itself an exit. Direct exceptions use nested matchers.
func addHostInbound(rules []any) {
	for _, item := range rules {
		rule, _ := item.(map[string]any)
		tags, _ := rule["inbound"].([]any)
		if slices.Contains(tags, any(nodeapi.NetworkInboundTag)) && !slices.Contains(tags, any(HostTag)) {
			rule["inbound"] = append(tags, HostTag)
		}
		if nested, ok := rule["rules"].([]any); ok {
			addHostInbound(nested)
		}
	}
}

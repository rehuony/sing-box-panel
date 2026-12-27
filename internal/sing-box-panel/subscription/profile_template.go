// SPDX-License-Identifier: GPL-3.0-or-later

package subscription

import (
	"bytes"
	_ "embed"
	"encoding/json"
	"fmt"
	"strings"

	"github.com/rehuony/sing-box-panel/internal/configuration"

	"go.yaml.in/yaml/v3"
)

// The client templates the generated nodes, groups and rules complete.
var (
	//go:embed templates/sing-box.json
	singBoxTemplate string
	//go:embed templates/mihomo.yaml
	mihomoTemplate string
	//go:embed templates/loon.conf
	loonTemplate string
)

type clientTemplate struct {
	json map[string]any
	yaml *yaml.Node
	loon string
}

// directDNS is each choice of the DNS server that resolves domains the
// client reaches directly, in each client's terms: sing-box's server, plain
// servers and DoH servers. Empty DoH servers mean the system's DNS.
var directDNS = map[string]struct {
	singBox    map[string]any
	plain, doh []string
}{
	"alidns": {map[string]any{"type": "https", "tag": "dns-direct", "server": "223.5.5.5"},
		[]string{"223.5.5.5", "223.6.6.6"}, []string{"https://223.5.5.5/dns-query", "https://223.6.6.6/dns-query"}},
	"dnspod": {map[string]any{"type": "https", "tag": "dns-direct", "server": "1.12.12.12"},
		[]string{"119.29.29.29", "182.254.116.116"}, []string{"https://1.12.12.12/dns-query", "https://120.53.53.53/dns-query"}},
	"cloudflare": {map[string]any{"type": "https", "tag": "dns-direct", "server": "1.1.1.1"},
		[]string{"1.1.1.1", "1.0.0.1"}, []string{"https://1.1.1.1/dns-query", "https://1.0.0.1/dns-query"}},
	"google": {map[string]any{"type": "https", "tag": "dns-direct", "server": "8.8.8.8"},
		[]string{"8.8.8.8", "8.8.4.4"}, []string{"https://8.8.8.8/dns-query", "https://8.8.4.4/dns-query"}},
	"system": {map[string]any{"type": "local", "tag": "dns-direct"}, []string{"system"}, nil},
}

// profileTemplate is the client's template with the configuration's DNS,
// local address and STUN choices applied.
func profileTemplate(format RenderFormat, input ProfileInput) (clientTemplate, error) {
	dns, known := directDNS[input.DirectDNS]
	if !known {
		return clientTemplate{}, policyError("direct_dns", "invalid_value")
	}
	switch format {
	case RenderFormatLoon:
		lines := []string{}
		for _, line := range strings.Split(loonTemplate, "\n") {
			key, _, _ := strings.Cut(line, "=")
			switch strings.TrimSpace(key) {
			case "dns-server":
				line = "dns-server = " + strings.Join(dns.plain, ",")
			case "doh-server":
				if dns.doh == nil {
					continue
				}
				line = "doh-server = " + strings.Join(dns.doh, ",")
			case "disable-stun":
				line = fmt.Sprintf("disable-stun = %t", input.BlockSTUN)
			case "skip-proxy", "bypass-tun":
				if !input.LANDirect {
					continue
				}
			}
			lines = append(lines, line)
		}
		return clientTemplate{loon: strings.Join(lines, "\n")}, nil
	case RenderFormatSingBox:
		root, err := DecodeDocumentObject([]byte(singBoxTemplate))
		if err != nil {
			return clientTemplate{}, err
		}
		servers, _ := root["dns"].(map[string]any)["servers"].([]any)
		for index, server := range servers {
			if server.(map[string]any)["tag"] == "dns-direct" {
				servers[index] = dns.singBox
			}
		}
		return clientTemplate{json: root}, nil
	}
	var document yaml.Node
	if err := yaml.Unmarshal([]byte(mihomoTemplate), &document); err != nil {
		return clientTemplate{}, err
	}
	resolvers := dns.doh
	if resolvers == nil {
		resolvers = dns.plain
	}
	if section := yamlValue(document.Content[0], "dns"); section != nil {
		for _, key := range []string{"proxy-server-nameserver", "direct-nameserver"} {
			if value := yamlValue(section, key); value != nil {
				if err := value.Encode(resolvers); err != nil {
					return clientTemplate{}, err
				}
			}
		}
	}
	return clientTemplate{yaml: &document}, nil
}

// yamlValue is the value of key in a YAML mapping, nil when it has none.
func yamlValue(mapping *yaml.Node, key string) *yaml.Node {
	for index := 0; index+1 < len(mapping.Content); index += 2 {
		if mapping.Content[index].Value == key {
			return mapping.Content[index+1]
		}
	}
	return nil
}

func (template clientTemplate) render(format RenderFormat, generated map[string]any) ([]byte, error) {
	if format == RenderFormatSingBox {
		for key, value := range generated {
			if key == "route" {
				route, ok := template.json["route"].(map[string]any)
				if !ok {
					route = map[string]any{}
				}
				for name, entry := range value.(map[string]any) {
					route[name] = entry
				}
				template.json[key] = route
			} else {
				template.json[key] = value
			}
		}
		raw, err := json.Marshal(template.json)
		if err != nil {
			return nil, err
		}
		content, err := configuration.FormatJSON(raw)
		return append(content, '\n'), err
	}
	root := template.yaml.Content[0]
	// Stable key ordering makes preview and delivery byte-identical; existing
	// YAML nodes, comments, numeric lexemes and unrelated fields stay intact.
	for _, key := range []string{"proxies", "proxy-groups", "rule-providers", "rules"} {
		value, ok := generated[key]
		if !ok {
			continue
		}
		var node yaml.Node
		if err := node.Encode(value); err != nil {
			return nil, err
		}
		root.Content = append(root.Content, &yaml.Node{Kind: yaml.ScalarNode, Tag: "!!str", Value: key}, &node)
	}
	var output bytes.Buffer
	encoder := yaml.NewEncoder(&output)
	encoder.SetIndent(2)
	formatTemplateCollections(template.yaml)
	if err := encoder.Encode(template.yaml); err != nil {
		return nil, err
	}
	if err := encoder.Close(); err != nil {
		return nil, err
	}
	return restoreYAMLUnicode(output.Bytes())
}

// Change collection layout without decoding scalar values or discarding comments.
// In particular, the default {} template must not force the entire output inline.
func formatTemplateCollections(node *yaml.Node) {
	if node.Kind == yaml.MappingNode || node.Kind == yaml.SequenceNode {
		node.Style &^= yaml.FlowStyle
	}
	for _, child := range node.Content {
		formatTemplateCollections(child)
	}
}

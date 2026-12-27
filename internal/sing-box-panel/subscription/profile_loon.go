// SPDX-License-Identifier: GPL-3.0-or-later

package subscription

import (
	"fmt"
	"strings"
	"unicode"
)

func validLoonPolicyName(value string) bool {
	return validLoonName(value) && validLoonAtom(value) && strings.IndexFunc(value, unicode.IsControl) < 0
}

func renderLoonProfile(base string, nodes []loonNode, groups []map[string]any, rules []any, remote []string, final string) []byte {
	var output strings.Builder
	if base != "" {
		output.WriteString(base)
		if !strings.HasSuffix(base, "\n") {
			output.WriteByte('\n')
		}
		output.WriteByte('\n')
	}
	output.Write(marshalLoon(nodes))
	if len(groups) > 0 {
		output.WriteString("\n[Proxy Group]\n")
		for _, group := range groups {
			fmt.Fprintf(&output, "%s = %s,%s", group["name"], group["type"], strings.Join(group["proxies"].([]string), ","))
			if group["type"] != "select" {
				fmt.Fprintf(&output, ",url=%s,interval=%d", group["url"], group["interval"])
				if group["type"] == "url-test" {
					fmt.Fprintf(&output, ",tolerance=%d", group["tolerance"])
				}
			}
			output.WriteByte('\n')
		}
	}
	if len(remote) > 0 {
		output.WriteString("\n[Remote Rule]\n")
		for _, line := range remote {
			output.WriteString(line + "\n")
		}
	}
	output.WriteString("\n[Rule]\n")
	for _, rule := range rules {
		output.WriteString(rule.(string) + "\n")
	}
	output.WriteString("FINAL," + final + "\n")
	return []byte(output.String())
}

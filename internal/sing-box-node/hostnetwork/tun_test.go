// SPDX-License-Identifier: GPL-3.0-or-later

package hostnetwork

import (
	"bytes"
	"encoding/json"
	"strings"
	"testing"
)

const routed = `{
 "inbounds":[{"type":"mixed","tag":"manual","listen":"127.0.0.1","listen_port":10990}],
 "outbounds":[{"type":"direct","tag":"direct"},{"type":"socks","tag":"sbp:node-b","server":"127.0.0.1","server_port":10991}],
 "route":{"rules":[
  {"inbound":["manual","sbp:network"],"action":"sniff"},
  {"type":"logical","mode":"and","rules":[{"inbound":["manual","sbp:network"],"rule_set":["sbp:set:dev"]},{"rule_set":["sbp:set:local"],"invert":true}],"action":"route","outbound":"sbp:node-b"},
  {"inbound":["manual","sbp:network"],"action":"reject"},
  {"inbound":"manual","action":"route","outbound":"direct"}
 ],"rule_set":[{"type":"inline","tag":"sbp:set:dev","rules":[{"domain_suffix":["example.org"]}]},{"type":"inline","tag":"sbp:set:local","rules":[{"domain_suffix":["local.example.org"]}]}]}
}`

func TestHostOnlyJoinsManagedMatchers(t *testing.T) {
	base := []byte(routed)
	for _, version := range []string{"1.13.19", "1.14.0"} {
		config, err := Compose(base, version, true)
		if err != nil {
			t.Fatal(err)
		}
		content := string(config)
		if strings.Count(content, `"inbound":["manual","sbp:network","sbp:host-tun"]`) != 3 ||
			!strings.Contains(content, `"inbound":"manual"`) || strings.Contains(content, "exclude_uid") ||
			strings.Count(content, `"action":"sniff"`) != 1 || strings.Contains(content, "dns_mode") != (version == "1.14.0") {
			t.Fatal(content)
		}
		if original, err := Compose(base, version, false); err != nil || !bytes.Equal(original, base) {
			t.Fatal("changed disabled config", err)
		}
		direct, err := Compose([]byte("{}"), version, true)
		if err != nil || !json.Valid(direct) || !strings.Contains(string(direct), HostTag) {
			t.Fatal(string(direct), err)
		}
	}
}

func TestHostModeRejectsCompetingControl(t *testing.T) {
	for _, input := range []string{`{"inbounds":[{"type":"tun"}]}`, `{"inbounds":[{"type":"tproxy"}]}`, `{"Inbounds":[{"type":"tun"}]}`, `{"inbounds":[{"Type":"tun"}]}`} {
		if _, err := Compose([]byte(input), "1.13.19", false); err == nil {
			t.Fatal(input)
		}
	}
	for _, input := range []string{`{"route":{"default_mark":42}}`, `{"outbounds":[{"routing_mark":20}]}`, `{"route":{"default_interface":"eth0"}}`} {
		if _, err := Compose([]byte(input), "1.13.19", true); err == nil {
			t.Fatal(input)
		}
	}
}

// SPDX-License-Identifier: GPL-3.0-or-later

package subscription

import (
	"encoding/json"
	"testing"

	"github.com/rehuony/sing-box-panel/internal/sing-box-panel/store"
)

func TestRenderCacheKeysOnEverythingARenderingReadsAndStaysBounded(t *testing.T) {
	pool := []store.SubscriptionPoolNode{{ID: "sn_a", SourceID: "src", DisplayName: "A", OriginName: "A", Protocol: "socks", Outbound: json.RawMessage(`{"type":"socks"}`)}}
	input := ProfileInput{DirectDNS: "alidns", Table: RoutingTable{Unit: UnitClient, Rest: TargetDirect}, RuleBase: "https://panel.example/sub/a/rules/"}
	key, err := renderDigest(pool, RenderFormatSingBox, input)
	if err != nil {
		t.Fatal(err)
	}
	renamed := append([]store.SubscriptionPoolNode{}, pool...)
	renamed[0].DisplayName = "B"
	otherKey := input
	otherKey.RuleBase = "https://panel.example/sub/b/rules/"
	ruled := input
	ruled.Sets = []RuleSet{{ID: "set", Name: "Set", Icon: "layers"}}
	routed := input
	routed.Table.Rest = "sn_a"
	for _, other := range []func() (renderKey, error){
		func() (renderKey, error) { return renderDigest(renamed, RenderFormatSingBox, input) },
		func() (renderKey, error) { return renderDigest(pool, RenderFormatMihomo, input) },
		func() (renderKey, error) { return renderDigest(pool, RenderFormatSingBox, otherKey) },
		func() (renderKey, error) { return renderDigest(pool, RenderFormatSingBox, ruled) },
		func() (renderKey, error) { return renderDigest(pool, RenderFormatSingBox, routed) },
	} {
		if changed, err := other(); err != nil || changed == key {
			t.Fatalf("a changed input kept the key: %v", err)
		}
	}

	var cache renderCache
	for index := range maximumCachedRenders + 1 {
		cache.put(renderKey{byte(index)}, cachedRender{result: RenderResult{Content: []byte("x")}})
	}
	if _, found := cache.get(renderKey{0}); found || len(cache.entries) != maximumCachedRenders {
		t.Fatalf("cache holds %d renderings, the oldest kept: %v", len(cache.entries), found)
	}
	cache.put(renderKey{0xff}, cachedRender{result: RenderResult{Content: make([]byte, maximumCachedRenderBytes)}})
	if _, found := cache.get(renderKey{0xff}); !found || len(cache.entries) != 1 || cache.bytes != maximumCachedRenderBytes {
		t.Fatalf("cache = %d renderings, %d bytes", len(cache.entries), cache.bytes)
	}
}

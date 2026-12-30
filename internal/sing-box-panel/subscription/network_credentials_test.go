// SPDX-License-Identifier: GPL-3.0-or-later

package subscription

import (
	"encoding/base64"
	"encoding/json"
	"strings"
	"testing"
	"time"

	"github.com/rehuony/sing-box-panel/internal/nodeapi"
	"github.com/rehuony/sing-box-panel/internal/sing-box-panel/nodeconfig"
	"github.com/rehuony/sing-box-panel/internal/sing-box-panel/store"
	"github.com/rehuony/sing-box-panel/internal/sing-box-panel/testutil"
)

func TestNetworkPeersAreIndependentAndRevocable(t *testing.T) {
	ctx := t.Context()
	db, app := newPoolTestApplication(t)
	a := testutil.PublishNode(t, db, "a", testutil.InboundDocument, "entry.example", "")
	b := testutil.PublishNode(t, db, "b", "{}", "exit.example", "")
	c := testutil.PublishNode(t, db, "c", testutil.InboundDocument, "other.example", "")
	save := func(sources ...string) store.NetworkInbound {
		t.Helper()
		version, err := app.Routing(ctx)
		if err != nil {
			t.Fatal(err)
		}
		tables := []RoutingTable{{Unit: UnitClient, Rest: a}}
		for _, source := range sources {
			tables = append(tables, RoutingTable{Unit: source, Rest: b})
		}
		if _, err := app.SaveRouting(ctx, SaveRoutingRequest{ExpectedUpdatedAt: version.UpdatedAt, Tables: tables}); err != nil {
			t.Fatal(err)
		}
		inbound, err := db.NetworkInbound(ctx, b)
		if err != nil {
			t.Fatal(err)
		}
		return inbound
	}
	compose := func(id string) string {
		t.Helper()
		doc := testutil.InboundDocument
		if id == b {
			doc = "{}"
		}
		cfg, err := app.ComposeNetwork(ctx, id, []byte(doc))
		if err != nil {
			t.Fatal(err)
		}
		return string(cfg)
	}
	first := save(a, c)
	if first.Protocol != networkVLESS || len(first.Peers) != 2 || first.Peers[a] == first.Peers[c] || len(first.Peers[a]) != 36 {
		t.Fatal("shared or invalid VLESS identity")
	}
	out, receiver := compose(a), compose(b)
	if !strings.Contains(out, first.Peers[a]) || strings.Contains(out, first.Peers[c]) || strings.Contains(out, first.PrivateKey) || strings.Contains(out, "insecure") ||
		!strings.Contains(receiver, first.Peers[a]) || !strings.Contains(receiver, first.Peers[c]) || !strings.Contains(receiver, first.PrivateKey) {
		t.Fatal("incorrect VLESS exposure")
	}
	change := func(req UpdateNetworkInboundRequest) store.NetworkInbound {
		t.Helper()
		req.Port, req.ServerName = first.Port, "handshake.example"
		if _, err := app.UpdateNetworkInbound(ctx, b, req); err != nil {
			t.Fatal(err)
		}
		stored, err := db.NetworkInbound(ctx, b)
		if err != nil {
			t.Fatal(err)
		}
		return stored
	}
	edited := change(UpdateNetworkInboundRequest{AdvertisedHost: new("10.2.3.4"), AdvertisedPort: new(4567)})
	if edited.Peers[a] != first.Peers[a] || edited.PrivateKey != first.PrivateKey || !strings.Contains(compose(a), `"server":"10.2.3.4","server_port":4567`) {
		t.Fatal("address edit changed credentials or failed to map the port")
	}
	rotated := change(UpdateNetworkInboundRequest{RotatePeer: a})
	if rotated.Peers[a] == first.Peers[a] || rotated.Peers[c] != first.Peers[c] || strings.Contains(compose(b), first.Peers[a]) {
		t.Fatal("rotation did not isolate one sender")
	}
	removed := save(c)
	if len(removed.Peers) != 1 || removed.Peers[c] != first.Peers[c] || strings.Contains(compose(b), rotated.Peers[a]) {
		t.Fatal("removed credential remained usable")
	}
	if save(a, c).Peers[a] == rotated.Peers[a] {
		t.Fatal("rejoining restored a revoked credential")
	}
	ss := change(UpdateNetworkInboundRequest{Protocol: networkShadowsocks})
	out, receiver = compose(a), compose(b)
	for _, key := range []string{ss.Password, ss.Peers[a], ss.Peers[c]} {
		raw, err := base64.StdEncoding.DecodeString(key)
		if err != nil || len(raw) != 16 || !strings.Contains(receiver, key) {
			t.Fatal("invalid Shadowsocks key")
		}
	}
	if !strings.Contains(out, ss.Password+":"+ss.Peers[a]) || strings.Contains(out, ss.Peers[c]) || !strings.Contains(receiver, networkMethod) || strings.Contains(receiver, "tls") {
		t.Fatal("incorrect Shadowsocks profile")
	}
	network, err := app.Network(ctx)
	if err != nil {
		t.Fatal(err)
	}
	view, err := json.Marshal(network)
	if err != nil {
		t.Fatal(err)
	}
	if ss.PrivateKey != "" || ss.ShortID != "" || ss.PublicKey != "" {
		t.Fatal("obsolete receiver keys retained")
	}
	for _, secret := range []string{ss.Password, ss.Peers[a], ss.Peers[c], first.PrivateKey} {
		if strings.Contains(string(view), secret) {
			t.Fatal("network view exposed credentials")
		}
	}
	if next := change(UpdateNetworkInboundRequest{Rotate: true}); next.Password == ss.Password || next.Peers[a] == ss.Peers[a] {
		t.Fatal("receiver rotation left old credentials")
	}
	save()
	if strings.Contains(compose(b), networkInboundTag) {
		t.Fatal("unused listener still present")
	}
}

func TestNetworkPortStaysUntilSenderReportsMigration(t *testing.T) {
	ctx := t.Context()
	db, app := newPoolTestApplication(t)
	a := testutil.PublishNode(t, db, "a", testutil.InboundDocument, "entry.example", "")
	b := testutil.PublishNode(t, db, "b", "{}", "exit.example", "")
	routing, err := app.Routing(ctx)
	if err != nil {
		t.Fatal(err)
	}
	_, err = app.SaveRouting(ctx, SaveRoutingRequest{ExpectedUpdatedAt: routing.UpdatedAt, Tables: []RoutingTable{
		{Unit: a, Rest: b}, {Unit: b, Rest: TargetReject},
	}})
	if err != nil {
		t.Fatal(err)
	}
	configs := nodeconfig.New(db, nil, nil)
	report := func() {
		t.Helper()
		plan, err := app.NetworkPlan(ctx)
		if err != nil {
			t.Fatal(err)
		}
		revision, err := configs.NetworkRevision(ctx, plan.input.nodes[0], plan.Compose)
		if err != nil {
			t.Fatal(err)
		}
		saved, err := configs.RecordComposition(ctx, a, revision)
		if err != nil {
			t.Fatal(err)
		}
		_, err = db.RecordNodeStateReport(ctx, a, "session_a", []byte{}, store.NodeReport{
			Applied: store.AppliedBundle{ID: "bundle_" + saved.ID, RevisionID: saved.ID, ConfigSHA256: saved.SHA256, ExactCoreVersion: "1.13.19"},
		}, time.Now())
		if err != nil {
			t.Fatal(err)
		}
	}
	report()
	original, err := db.NetworkInbound(ctx, b)
	if err != nil {
		t.Fatal(err)
	}
	req := UpdateNetworkInboundRequest{Port: original.Port + 1, ServerName: original.ServerName}
	if _, err := app.UpdateNetworkInbound(ctx, b, req); err != nil {
		t.Fatal(err)
	}
	// A report that cannot be matched to a verified revision must not
	// retire a listener still used by the last known sender.
	prior, err := db.Node(ctx, a)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := db.RecordNodeStateReport(ctx, a, "session_a", []byte{}, store.NodeReport{}, time.Now()); err != nil {
		t.Fatal(err)
	}
	plan, err := app.NetworkPlan(ctx)
	if err != nil || plan.inbounds[b].RetiringPort != original.Port {
		t.Fatal("unverified migration lost the old port", err)
	}
	if _, err := db.RecordNodeStateReport(ctx, a, "session_a", []byte{}, prior.Report, time.Now()); err != nil {
		t.Fatal(err)
	}
	config, err := app.ComposeNetwork(ctx, b, []byte("{}"))
	if err != nil {
		t.Fatal(err)
	}
	var parsed struct {
		Inbounds []struct {
			Port int `json:"listen_port"`
		} `json:"inbounds"`
	}
	if err := json.Unmarshal(config, &parsed); err != nil || len(parsed.Inbounds) != 2 || parsed.Inbounds[0].Port != req.Port || parsed.Inbounds[1].Port != original.Port {
		t.Fatalf("receiver lost a port during migration: %+v %v", parsed, err)
	}
	if !strings.Contains(string(config), `"action":"reject","inbound":["sbp:network-previous","sbp:network"]`) {
		t.Fatal("previous port bypasses policy")
	}
	stripped, removed, err := StripNetwork(config)
	if err != nil || !removed || strings.Contains(string(stripped), nodeapi.NetworkTagPrefix) {
		t.Fatal("managed listeners or probe escaped into the manual file", err)
	}
	req.Port++
	if _, err := app.UpdateNetworkInbound(ctx, b, req); err == nil {
		t.Fatal("accepted a third port while senders were still moving")
	}
	report()
	config, err = app.ComposeNetwork(ctx, b, []byte("{}"))
	if err != nil || strings.Contains(string(config), nodeapi.RetiringInboundTag) {
		t.Fatal("previous port survived the final sender report", err)
	}
}

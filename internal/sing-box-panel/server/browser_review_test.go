// SPDX-License-Identifier: GPL-3.0-or-later

package server

import (
	"context"
	"crypto/rand"
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"maps"
	"net"
	"net/http"
	"net/netip"
	"net/url"
	"os"
	"os/signal"
	"path/filepath"
	"slices"
	"strconv"
	"strings"
	"sync"
	"syscall"
	"testing"
	"time"

	"google.golang.org/protobuf/proto"
	"google.golang.org/protobuf/types/known/timestamppb"

	"github.com/rehuony/sing-box-panel/internal/buildinfo"
	"github.com/rehuony/sing-box-panel/internal/configuration"
	"github.com/rehuony/sing-box-panel/internal/nodeapi"
	"github.com/rehuony/sing-box-panel/internal/sing-box-panel/app"
	"github.com/rehuony/sing-box-panel/internal/sing-box-panel/geo"
	"github.com/rehuony/sing-box-panel/internal/sing-box-panel/httpapi"
	"github.com/rehuony/sing-box-panel/internal/sing-box-panel/settings"
	"github.com/rehuony/sing-box-panel/internal/sing-box-panel/store"
	"github.com/rehuony/sing-box-panel/internal/sing-box-panel/subscription"
	"github.com/rehuony/sing-box-panel/internal/sing-box-panel/telemetry"
	"github.com/rehuony/sing-box-panel/internal/sing-box-panel/testutil"
)

// TestBrowserReview serves the real HTTP boundary and built web assets against
// an isolated database for manual browser verification on development hosts.
// It deliberately has no runtime executor: it cannot validate process lifecycle.
// Nodes can enroll and connect on the same port, as with the real server; a
// seeded fleet's sessions are recorded directly.
// Run with SBP_BROWSER_REVIEW=1 go test ./internal/sing-box-panel/server -run '^TestBrowserReview$' -v -timeout 30m.
// SBP_BROWSER_NODES sets the number of share links in the uploaded source;
// SBP_BROWSER_FLEET seeds that many fleet nodes, none with 0, in place of the
// two default ones. Some fleet nodes run a configuration whose inbounds join
// the subscription node pool.
// SBP_BROWSER_SETTINGS names a panel settings file to serve with, its
// address, administrator and data directory, in place of a temporary one on
// 127.0.0.1:3337. The review seeds its data directory once; a later run keeps
// what changed there and brings the seeded nodes that were online back.
func TestBrowserReview(t *testing.T) {
	if os.Getenv("SBP_BROWSER_REVIEW") != "1" {
		t.Skip("opt-in browser review")
	}
	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()
	configPath := os.Getenv("SBP_BROWSER_SETTINGS")
	if configPath == "" {
		reviewRoot := t.TempDir()
		configuration := settings.Defaults()
		configuration.Auth.Email = testutil.AdminEmail
		configuration.Auth.PasswordHash = testutil.PasswordHash
		configuration.Server.Host = "127.0.0.1"
		configuration.Server.Port = 3337
		configuration.Server.ExternalOrigin = "http://127.0.0.1:3337"
		configuration.DataDir = reviewRoot
		raw, err := json.Marshal(configuration)
		if err != nil {
			t.Fatal(err)
		}
		configPath = filepath.Join(reviewRoot, "setting.json")
		if err := settings.WriteAtomic(configPath, raw); err != nil {
			t.Fatal(err)
		}
	}
	configuration, err := settings.Load(configPath)
	if err != nil {
		t.Fatal(err)
	}
	if err := os.MkdirAll(configuration.DataDir, 0o700); err != nil {
		t.Fatal(err)
	}
	db, err := store.Open(ctx, filepath.Join(configuration.DataDir, store.PanelFile))
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	fleetCount := -1
	if raw := os.Getenv("SBP_BROWSER_FLEET"); raw != "" {
		count, err := strconv.Atoi(raw)
		if err != nil || count < 0 || count > 1000 {
			t.Fatal("SBP_BROWSER_FLEET must be in 0..1000")
		}
		fleetCount = count
	}
	build := buildinfo.Info{Version: "browser-review"}
	if fleetCount >= 0 {
		// A release version, so nodes that run another one offer an update.
		build.Version = reviewRelease
	}
	commands := app.New(db, configuration, app.Options{Build: build})
	// The review places its nodes and keys without geolocation databases.
	commands.Subscriptions.SetLocator(&reviewLocator{hosts: map[netip.Addr]string{}})
	nodeCount := 10
	if raw := os.Getenv("SBP_BROWSER_NODES"); raw != "" {
		count, err := strconv.Atoi(raw)
		if err != nil || count < 1 || count > 500 {
			t.Fatal("SBP_BROWSER_NODES must be in 1..500")
		}
		nodeCount = count
	}
	// No session outlives the run that recorded it.
	if err := commands.Fleet.Open(ctx); err != nil {
		t.Fatal(err)
	}
	// Each run's simulated cores start anew, so their counters do too.
	token := fmt.Sprintf("token_%d", time.Now().Unix())
	seeded := filepath.Join(configuration.DataDir, reviewSeededFile)
	_, err = os.Stat(seeded)
	fresh := os.IsNotExist(err)
	var reviewFleet []*reviewNode
	switch {
	case !fresh:
		reviewFleet = reviveReviewFleet(t, db, token)
	case fleetCount >= 0:
		reviewFleet = seedReviewFleet(t, db, fleetCount, token)
	default:
		// edge-tokyo publishes its inbounds from a configuration it ran
		// before the review server started; edge-frankfurt never connected,
		// so node-scoped pages show its offline state.
		testutil.PublishNode(t, db, "edge-tokyo", reviewInbounds, "tokyo.review.example.net", "")
		testutil.CreateNode(t, db, "edge-frankfurt")
	}
	if fresh {
		seedReviewSubscriptions(t, commands, db, nodeCount)
		if err := os.WriteFile(seeded, []byte(time.Now().UTC().Format(time.RFC3339)+"\n"), 0o600); err != nil {
			t.Fatal(err)
		}
	}
	work, stopWork := context.WithCancel(ctx)
	var background sync.WaitGroup
	defer func() { stopWork(); background.Wait() }()
	if len(reviewFleet) > 0 {
		// Nodes count traffic to the nodes the routing links them to.
		network, err := commands.Subscriptions.Network(ctx)
		if err != nil {
			t.Fatal(err)
		}
		for _, node := range reviewFleet {
			node.links = map[string]telemetry.LinkBytes{}
			for _, link := range network.Links {
				if link.From == node.id {
					node.links[link.To] = telemetry.LinkBytes{}
				}
			}
		}
		background.Go(func() { feedReviewFleet(work, commands.Telemetry, reviewFleet, fresh) })
	}
	// Rule lists download and the pool follows its sources as in the panel.
	refreshed := startSubscriptionRefresh(work, commands.Subscriptions, commands.Telemetry)
	background.Go(func() { <-refreshed })
	background.Go(func() { commands.RunNetworkSync(work) })
	handler := httpapi.NewHandler(httpapi.HandlerOptions{
		Settings: configuration, Build: build, Services: commands,
		Assets: os.DirFS("../../../web/apps/panel/dist"),
	})
	address := net.JoinHostPort(configuration.Server.Host, strconv.Itoa(configuration.Server.Port))
	listener, err := net.Listen("tcp", address)
	if err != nil {
		t.Fatal(err)
	}
	server := &http.Server{Handler: handler, ReadHeaderTimeout: 5 * time.Second}
	defer server.Close()
	go func() { <-ctx.Done(); _ = server.Close() }()
	t.Logf("Browser review: http://%s%s/ (data in %s; no runtime executor)", address, configuration.Server.BasePath, configuration.DataDir)
	if err := server.Serve(listener); err != nil && err != http.ErrServerClosed {
		t.Fatal(err)
	}
}

// reviewSeededFile marks a data directory the review has seeded.
const reviewSeededFile = "browser-review-seeded"

// reviewRelease is the panel release a seeded review fleet runs against.
const reviewRelease = "v0.9.1"

// reviewNode is a seeded node the review server shows online, with the
// totals its simulated core has counted.
type reviewNode struct {
	id, instance, token string
	index               int
	upload, download    int64
	// links is what its core moved to each exit it sends traffic out of.
	links map[string]telemetry.LinkBytes
}

// seedReviewFleet enrolls count fleet nodes in mixed states and returns the
// online ones: every other one has a recorded session and a state report,
// which the review server shows online, and the others went offline at
// increasing times. Every fourth has a long name, every node carries one to
// three tags, every eighth runs an older release, and online nodes cycle
// through no quota, a reached quota, a nearly reached one and a comfortable
// one.
func seedReviewFleet(t *testing.T, database *store.Store, count int, token string) []*reviewNode {
	t.Helper()
	ctx, now := t.Context(), time.Now().UTC()
	regions := []string{"hk", "jp", "sg", "us", "de", "uk"}
	var online []*reviewNode
	for index := range count {
		region := regions[index%len(regions)]
		name := fmt.Sprintf("%s-edge-%03d", region, index+1)
		if index%4 == 3 {
			name = fmt.Sprintf("%s-equinix-premium-relay-%03d-with-a-rather-long-name", region, index+1)
		}
		arch, version := "amd64", reviewRelease
		if index%2 == 1 {
			arch = "arm64"
		}
		if index%8 == 0 {
			version = "v0.9.0"
		}
		id, key := testutil.EnrollNode(t, database, name, store.NodeEnrollment{
			Hostname: name + ".review.example.net", OS: "linux", Arch: arch,
			BuildVersion: version, EnrolledAt: now.Add(-time.Duration(index) * time.Hour),
		})
		tags := []string{region}
		if index%4 == 3 {
			tags = append(tags, "premium")
		}
		if index%3 == 0 {
			tags = append(tags, "cn2")
		}
		slices.Sort(tags)
		var quota *int64
		switch index % 10 {
		case 0:
			quota = new(int64(1))
		case 2:
			quota = new(int64(2))
		case 4:
			quota = new(int64(500))
		}
		if _, err := database.SaveNodeSettings(ctx, id, 1, store.NodeSettings{
			Traffic: store.NodeTrafficSettings{PeriodMonths: 1, ResetDay: 1, QuotaGiB: quota}, Tags: tags,
		}); err != nil {
			t.Fatal(err)
		}
		seen := now.Add(-time.Duration(index*7) * time.Minute)
		if index%2 == 1 {
			if err := database.TouchNode(ctx, id, key, seen); err != nil {
				t.Fatal(err)
			}
			continue
		}
		session := fmt.Sprintf("session_review_%03d", index+1)
		if err := database.RecordNodeSession(ctx, id, key, store.NodeSession{
			ID: session, InstanceID: "instance_" + session, OS: "linux", Arch: arch, BuildVersion: version, SeenAt: now,
		}); err != nil {
			t.Fatal(err)
		}
		report, summary := reviewReport(index, now, token)
		if index%3 == 0 {
			publishReviewConfiguration(t, database, id, report, &summary)
		}
		encoded, err := proto.Marshal(report)
		if err != nil {
			t.Fatal(err)
		}
		if _, err := database.RecordNodeStateReport(ctx, id, session, encoded, summary, now); err != nil {
			t.Fatal(err)
		}
		// A stopped core stopped three hours ago, so its history charts read zero since then.
		if index%10 == 6 {
			if err := database.RecordRuntimeTransition(ctx, store.RuntimeTransitionInput{
				NodeID: id, InstanceID: "instance_" + session, SourceID: 1,
				State: store.RuntimeTransitionStopped, Reason: "stop_succeeded", OccurredAt: now.Add(-3 * time.Hour),
			}); err != nil {
				t.Fatal(err)
			}
		}
		online = append(online, &reviewNode{id: id, instance: "instance_" + session, token: token, index: index})
	}
	return online
}

// reviveReviewFleet brings the seeded nodes that were online back for a new
// run: each gets a new session and reports its last state with the core
// started now under token. A seeded node keeps its seeded instance, which
// gives its index; a real node that enrolled since has its own.
func reviveReviewFleet(t *testing.T, database *store.Store, token string) []*reviewNode {
	t.Helper()
	ctx, now := t.Context(), time.Now().UTC()
	nodes, err := database.Nodes(ctx)
	if err != nil {
		t.Fatal(err)
	}
	var online []*reviewNode
	for _, node := range nodes {
		var number int
		if _, err := fmt.Sscanf(node.InstanceID, "instance_session_review_%d", &number); err != nil || node.StateReport == nil {
			continue
		}
		report := &nodeapi.StateReport{}
		if err := proto.Unmarshal(node.StateReport, report); err != nil {
			t.Fatal(err)
		}
		if running := report.GetRuntime().GetRunning(); running != nil {
			running.ProcessStartToken, running.StartedAt = token, timestamppb.New(now)
		}
		encoded, err := proto.Marshal(report)
		if err != nil {
			t.Fatal(err)
		}
		session := strings.TrimPrefix(node.InstanceID, "instance_")
		if err := database.RecordNodeSession(ctx, node.ID, node.PublicKey, store.NodeSession{
			ID: session, InstanceID: node.InstanceID, OS: node.OS, Arch: node.Arch, BuildVersion: node.BuildVersion, SeenAt: now,
		}); err != nil {
			t.Fatal(err)
		}
		if _, err := database.RecordNodeStateReport(ctx, node.ID, session, encoded, node.Report, now); err != nil {
			t.Fatal(err)
		}
		online = append(online, &reviewNode{id: node.ID, instance: node.InstanceID, token: token, index: number - 1})
	}
	return online
}

// reviewReport is what an online review node reports: a running core, or
// every tenth a stopped one, under one of two core versions.
func reviewReport(index int, now time.Time, token string) (*nodeapi.StateReport, store.NodeReport) {
	core, bundle := "1.13.19", fmt.Sprintf("bundle_review_%03d", index+1)
	if index%3 == 1 {
		core = "1.12.8"
	}
	runtime := &nodeapi.RuntimeStatus{ObservationState: "running", AppliedBundleId: bundle, DesiredRunning: true, Running: &nodeapi.RunningCore{
		Pid: int64(1000 + index), ProcessStartToken: token, ExactCoreVersion: core, CoreArtifactId: "artifact",
		ActivationBundleId: bundle, StartedAt: timestamppb.New(now.Add(-time.Duration(index*97) * time.Minute)),
	}}
	if index%10 == 6 {
		runtime = &nodeapi.RuntimeStatus{ObservationState: "stopped", AppliedBundleId: bundle}
	}
	ip := fmt.Sprintf("203.0.113.%d", index%250+1)
	report := &nodeapi.StateReport{
		Host:    &nodeapi.Host{PublicIp: ip, Platform: &nodeapi.Platform{Os: "linux", Arch: "amd64"}},
		Applied: &nodeapi.Bundle{BundleId: bundle, RevisionId: "revision", ConfigurationSha256: strings.Repeat("a", 64), ExactCoreVersion: core},
		Runtime: runtime,
	}
	return report, store.NodeReport{PublicIP: ip, Applied: store.AppliedBundle{ID: bundle, RevisionID: "revision", ExactCoreVersion: core}}
}

// feedReviewFleet sends every online review node a sample every five
// seconds: host load that reaches the warning and danger thresholds on some
// nodes, and, while the core runs, traffic at the node's own rate. On a fresh
// seed the first two samples count each quota's share, so quotas read
// reached, nearly reached or comfortable; a revived fleet's counters start
// from nothing, so what earlier runs counted stays as it was.
func feedReviewFleet(ctx context.Context, records *telemetry.Service, nodes []*reviewNode, fresh bool) {
	sample := func(node *reviewNode, at time.Time) {
		cpu, load, memory, disk := float64(node.index*37%100), float64(node.index%9)/2, uint64(8<<30), uint64(64<<30)
		memoryUsed, diskUsed := memory*uint64(node.index*53%100)/100, disk*uint64(node.index*71%100)/100
		value := telemetry.NodeSample{SampledAt: at, Host: &telemetry.HostMetrics{
			SampledAt: at, CPUPercent: &cpu, CPUCount: 4, LoadOne: &load,
			MemoryTotal: &memory, MemoryUsed: &memoryUsed, DiskTotal: &disk, DiskUsed: &diskUsed,
		}}
		if node.index%10 != 6 {
			value.Traffic = &telemetry.NodeTraffic{
				ActivationBundleID: fmt.Sprintf("bundle_review_%03d", node.index+1), PID: 1000 + node.index, ProcessStartToken: node.token,
				UploadTotal: node.upload, DownloadTotal: node.download, Connections: int64(node.index * 3 % 200), MemoryBytes: 64 << 20,
				Links: maps.Clone(node.links),
			}
		}
		_ = records.RecordNodeSample(ctx, node.id, node.instance, value)
	}
	for _, node := range nodes {
		if !fresh {
			sample(node, time.Now())
			continue
		}
		sample(node, time.Now().Add(-3*time.Minute))
		switch node.index % 10 {
		case 0:
			node.download = 1288 << 20
		case 2:
			node.download = 1894 << 20
		default:
			node.download = int64(node.index+1) << 24
		}
		node.upload = node.download / 4
		sample(node, time.Now().Add(-20*time.Second))
	}
	ticker := time.NewTicker(5 * time.Second)
	defer ticker.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		case at := <-ticker.C:
			for _, node := range nodes {
				rate := int64(node.index%7+1) << 17
				node.download += rate * 5
				node.upload += rate * 5 / 3
				for exit, moved := range node.links {
					share := int64(len(exit)%3 + 1)
					moved.Download += rate * 5 * share / 4
					moved.Upload += rate * 5 * share / 12
					node.links[exit] = moved
				}
				sample(node, at)
			}
		}
	}
}

// reviewInbounds is the configuration of review fleet nodes whose inbounds
// join the subscription node pool: a multi-user VLESS inbound, Trojan and
// Hysteria2, and a TUN inbound subscriptions cannot publish.
const reviewInbounds = `{"inbounds":[
 {"type":"vless","tag":"vless-reality","listen":"::","listen_port":443,"users":[{"name":"alice","uuid":"1f0e9c1c-5c0b-4d39-9a52-2f4a7d6c8e01"},{"name":"bob","uuid":"2a1b0d2d-6d1c-4e4a-8b63-3a5b8e7d9f12"}],
  "tls":{"enabled":true,"server_name":"www.example.com","reality":{"enabled":true,"handshake":{"server":"www.example.com","server_port":443},"private_key":"aGVsbG8taGVsbG8taGVsbG8taGVsbG8taGVsbG8taGk","short_id":["0123abcd"]}}},
 {"type":"trojan","tag":"trojan-ws","listen":"::","listen_port":8443,"users":[{"name":"review","password":"review-password"}],
  "tls":{"enabled":true,"server_name":"edge.review.example.net"},"transport":{"type":"ws","path":"/trojan"}},
 {"type":"hysteria2","tag":"hy2","listen":"::","listen_port":8443,"users":[{"name":"review","password":"review-password"}],
  "tls":{"enabled":true,"server_name":"edge.review.example.net"}},
 {"type":"tun","tag":"tun-in","address":["172.19.0.1/30"]}
]}`

// publishReviewConfiguration saves reviewInbounds as the node's configuration
// and makes the report name it as the applied one.
func publishReviewConfiguration(t *testing.T, database *store.Store, id string, report *nodeapi.StateReport, summary *store.NodeReport) {
	t.Helper()
	update, err := store.NewConfigurationFileUpdate(rand.Read, time.Now().UTC(), 0, reviewInbounds)
	if err != nil {
		t.Fatal(err)
	}
	file, err := database.SaveConfigurationFile(t.Context(), id, update.ExpectedRevision, update.Content, update.Revision)
	if err != nil {
		t.Fatal(err)
	}
	parsed, err := configuration.Parse([]byte(reviewInbounds))
	if err != nil {
		t.Fatal(err)
	}
	digest := sha256.Sum256(parsed.CanonicalJSON())
	summary.Applied.RevisionID, summary.Applied.ConfigSHA256 = file.CanonicalRevisionID, hex.EncodeToString(digest[:])
	report.Applied.RevisionId, report.Applied.ConfigurationSha256 = summary.Applied.RevisionID, summary.Applied.ConfigSHA256
}

// seedReviewSubscriptions uploads a source of linkCount share links across
// the supported protocols, with an unnamed link and a filter that drops
// expired ones, rule sets with every kind of target, and a key.
func seedReviewSubscriptions(t *testing.T, services app.Services, database *store.Store, linkCount int) {
	t.Helper()
	ctx := t.Context()
	regions := []string{"🇭🇰 Hong Kong", "🇯🇵 Tokyo", "🇸🇬 Singapore", "🇺🇸 Los Angeles", "🇩🇪 Frankfurt"}
	reality := strings.Repeat("A", 43)
	userInfo := base64.RawURLEncoding.EncodeToString([]byte("aes-256-gcm:review-password"))
	links := []string{}
	for index := range linkCount {
		name := url.PathEscape(fmt.Sprintf("%s %02d", regions[index%len(regions)], index/len(regions)+1))
		host := fmt.Sprintf("node-%03d.review.example.net", index+1)
		switch index % 10 {
		case 0:
			links = append(links, fmt.Sprintf("ss://%s@%s:8388#%s", userInfo, host, name))
		case 1:
			payload, _ := json.Marshal(map[string]string{"v": "2", "ps": fmt.Sprintf("%s %02d", regions[index%len(regions)], index/len(regions)+1),
				"add": host, "port": "443", "id": "3b2c1e3e-7e2d-4f5b-9c74-4b6c9f8e0a23", "aid": "0", "scy": "auto", "net": "ws", "path": "/vmess", "host": host, "tls": "tls"})
			links = append(links, "vmess://"+base64.StdEncoding.EncodeToString(payload))
		case 2:
			links = append(links, fmt.Sprintf("vless://4c3d2f4f-8f3e-4a6c-8d85-5c7d0a9f1b34@%s:443?security=reality&sni=www.example.com&pbk=%s&sid=0123abcd&fp=chrome&flow=xtls-rprx-vision#%s", host, reality, name))
		case 3:
			links = append(links, fmt.Sprintf("trojan://review-password@%s:443?sni=%s&type=grpc&serviceName=trojan#%s", host, host, name))
		case 4:
			links = append(links, fmt.Sprintf("hy2://review-password@%s:8443?sni=%s#%s", host, host, name))
		case 5:
			links = append(links, fmt.Sprintf("tuic://5d4e3a5a-9a4f-4b7d-9e96-6d8e1b0a2c45:review-password@%s:443?congestion_control=bbr&sni=%s#%s", host, host, name))
		case 6:
			links = append(links, fmt.Sprintf("socks5://review:review-password@%s:1080#%s", host, name))
		case 7:
			links = append(links, fmt.Sprintf("https://review:review-password@%s:443#%s", host, name))
		case 8:
			links = append(links, fmt.Sprintf("anytls://review-password@%s:443?sni=%s#%s", host, host, name))
		default:
			// Unnamed: the pool names it by protocol, server and port.
			links = append(links, fmt.Sprintf("hysteria://%s:443?auth=review-token&sni=%s", host, host))
		}
	}
	links = append(links, "trojan://review-password@expired.review.example.net:443#Traffic%20reset%20%C2%B7%20expired")
	content := strings.Join(links, "\n")
	source, err := services.Subscriptions.CreateSubscriptionSource(ctx, subscription.CreateSubscriptionSourceRequest{
		Name: "Review provider", Kind: store.SubscriptionSourceFile,
		Filter: &subscription.SourceFilter{Include: []string{}, Exclude: []string{"expired"}}, Content: &content,
	})
	if err != nil {
		t.Fatal(err)
	}
	// Fleet nodes were published directly in the store.
	if err := services.Subscriptions.SyncPool(ctx); err != nil {
		t.Fatal(err)
	}
	pool, err := services.Subscriptions.SubscriptionNodes(ctx)
	if err != nil {
		t.Fatal(err)
	}
	imported := []string{}
	for _, node := range pool.Items {
		if node.Origin.SourceID == source.ID {
			imported = append(imported, node.ID)
		}
	}
	current, err := services.Subscriptions.Rules(ctx)
	if err != nil {
		t.Fatal(err)
	}
	line := func(kind, value string) subscription.RuleLine { return subscription.RuleLine{Kind: kind, Value: value} }
	sets := []subscription.RuleSet{
		{Name: "广告拦截", Icon: "shield", Lines: []subscription.RuleLine{line(subscription.LineList, "geosite:category-ads-all")}},
		{Name: "AI 服务", Icon: "sparkles", Lines: []subscription.RuleLine{line(subscription.LineList, "geosite:openai"), line(subscription.LineList, "geosite:anthropic"),
			line(subscription.LineDomainSuffix, "gemini.google.com")}},
		{Name: "局域网", Icon: "house", Lines: []subscription.RuleLine{line(subscription.LineIPCIDR, "192.168.0.0/16"), line(subscription.LineDomainSuffix, "lan")}},
		{Name: "流媒体", Icon: "film", Lines: []subscription.RuleLine{line(subscription.LineList, "geosite:netflix"), line(subscription.LineDomainKeyword, "youtube")}},
		{Name: "开发者", Icon: "github", Lines: []subscription.RuleLine{line(subscription.LineDomainSuffix, "github.com"),
			line(subscription.LineDomainSuffix, "githubusercontent.com")}},
	}
	rules, err := services.Subscriptions.SaveRules(ctx, subscription.SaveRulesRequest{Sets: sets, ExpectedUpdatedAt: current.UpdatedAt})
	if err != nil {
		t.Fatal(err)
	}
	// The isolated review never downloads external rules. Stage complete
	// fixture lists before attaching them to the demo routes.
	for i, list := range rules.Lists {
		content := []byte(fmt.Sprintf("DOMAIN,review-%d.example\n", i))
		if _, err := database.SaveRuleListContent(ctx, list.Source, content, 1, time.Now(), time.Now().Add(24*time.Hour)); err != nil {
			t.Fatal(err)
		}
	}
	ads, ai, lan, streaming, developer := rules.Sets[0].ID, rules.Sets[1].ID, rules.Sets[2].ID, rules.Sets[3].ID, rules.Sets[4].ID
	// The client rejects ads, keeps the LAN direct, sends streaming to a
	// group of imported nodes and the rest to the first fleet node that
	// publishes, which keeps AI and sends developer sites to another fleet
	// node.
	entry, exit := "", ""
	for _, node := range pool.Items {
		if id := node.Origin.NodeID; id != "" && id != entry {
			if entry == "" {
				entry = id
			} else {
				exit = id
				break
			}
		}
	}
	routing := subscription.SaveRoutingRequest{Groups: []subscription.RoutingGroup{}, Tables: []subscription.RoutingTable{}}
	client := subscription.RoutingTable{Unit: subscription.UnitClient, Lines: []subscription.RoutingLine{
		{Target: subscription.TargetReject, Sets: []string{ads}}, {Target: subscription.TargetDirect, Sets: []string{lan}},
	}, Rest: subscription.TargetDirect}
	if len(imported) > 1 {
		routing.Groups = append(routing.Groups, subscription.RoutingGroup{ID: "group_streaming", Name: "流媒体出口", Kind: subscription.GroupImported,
			Mode: subscription.GroupURLTest, Members: imported[:2]})
		client.Lines = append(client.Lines, subscription.RoutingLine{Target: "group_streaming", Sets: []string{streaming}})
	}
	if entry != "" {
		client.Rest = entry
		table := subscription.RoutingTable{Unit: entry, Lines: []subscription.RoutingLine{{Target: subscription.TargetDirect, Sets: []string{ai}}},
			Rest: subscription.TargetDirect}
		if exit != "" {
			table.Lines = append(table.Lines, subscription.RoutingLine{Target: exit, Sets: []string{developer}})
		}
		routing.Tables = append(routing.Tables, table)
	}
	routing.Tables = append([]subscription.RoutingTable{client}, routing.Tables...)
	saved, err := services.Subscriptions.Routing(ctx)
	if err != nil {
		t.Fatal(err)
	}
	routing.ExpectedUpdatedAt = saved.UpdatedAt
	if _, err := services.Subscriptions.SaveRouting(ctx, routing); err != nil {
		t.Fatal(err)
	}
	// Keys last downloaded from three places, which the network map shows as users.
	for index, label := range []string{"Review phone", "Review laptop", "Review tablet"} {
		key, err := services.Subscriptions.CreateSubscriptionToken(ctx, subscription.CreateSubscriptionTokenRequest{Label: label})
		if err != nil {
			t.Fatal(err)
		}
		address := fmt.Sprintf("198.51.100.%d", 23+index*22)
		if err := database.RecordSubscriptionTokenUse(ctx, key.Metadata.ID, time.Now().UTC(), 4096, address, store.SubscriptionFormatSingBox); err != nil {
			t.Fatal(err)
		}
	}
}

// reviewLocator places the review fleet, its imported nodes and its keys'
// downloads in the cities their names and addresses stand for, under
// networks from the documentation range, without geolocation databases.
type reviewLocator struct {
	mu    sync.Mutex
	hosts map[netip.Addr]string
}

func reviewPlace(city, cityZH, country, countryZH, code string, latitude, longitude float64, asn uint) geo.Place {
	return geo.Place{
		CountryCode: code, Country: geo.Names{"en": country, "zh-CN": countryZH}, City: geo.Names{"en": city, "zh-CN": cityZH},
		Latitude: latitude, Longitude: longitude, ASN: asn, Organization: "Review Transit " + code,
	}
}

var reviewRegions = map[string]geo.Place{
	"hk": reviewPlace("Hong Kong", "香港", "Hong Kong", "香港", "HK", 22.32, 114.17, 64500),
	"jp": reviewPlace("Tokyo", "东京", "Japan", "日本", "JP", 35.68, 139.69, 64501),
	"sg": reviewPlace("Singapore", "新加坡", "Singapore", "新加坡", "SG", 1.35, 103.82, 64502),
	"us": reviewPlace("Los Angeles", "洛杉矶", "United States", "美国", "US", 34.05, -118.24, 64503),
	"de": reviewPlace("Frankfurt", "法兰克福", "Germany", "德国", "DE", 50.11, 8.68, 64504),
	"uk": reviewPlace("London", "伦敦", "United Kingdom", "英国", "GB", 51.51, -0.13, 64505),
}

var reviewUsers = map[string]geo.Place{
	"198.51.100.23": reviewPlace("Shanghai", "上海", "China", "中国", "CN", 31.23, 121.47, 64506),
	"198.51.100.45": reviewPlace("Shenzhen", "深圳", "China", "中国", "CN", 22.54, 114.06, 64507),
	"198.51.100.67": reviewPlace("Vancouver", "温哥华", "Canada", "加拿大", "CA", 49.28, -123.12, 64508),
}

func (locator *reviewLocator) Address(_ context.Context, host string) (netip.Addr, bool) {
	if address, err := netip.ParseAddr(host); err == nil {
		return address, true
	}
	sum := sha256.Sum256([]byte(host))
	address := netip.AddrFrom4([4]byte{198, 18, sum[0], sum[1]})
	locator.mu.Lock()
	locator.hosts[address] = host
	locator.mu.Unlock()
	return address, true
}

func (locator *reviewLocator) Locate(address netip.Addr) (geo.Place, bool) {
	if place, ok := reviewUsers[address.String()]; ok {
		return place, true
	}
	regions := []string{"hk", "jp", "sg", "us", "de", "uk"}
	if raw := address.As4(); raw[0] == 203 && raw[1] == 0 && raw[2] == 113 {
		return reviewRegions[regions[(int(raw[3])-1)%len(regions)]], true
	}
	locator.mu.Lock()
	host := locator.hosts[address]
	locator.mu.Unlock()
	var number int
	if _, err := fmt.Sscanf(host, "node-%d.review", &number); err == nil {
		return reviewRegions[regions[(number-1)%5]], true
	}
	if region, ok := reviewRegions[strings.SplitN(host, "-", 2)[0]]; ok {
		return region, true
	}
	return geo.Place{}, false
}

func (locator *reviewLocator) Status() geo.Status {
	return geo.Status{CityRelease: "2026-12", ASNRelease: "2026-12"}
}

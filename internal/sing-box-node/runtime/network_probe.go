// SPDX-License-Identifier: GPL-3.0-or-later

package runtime

import (
	"bytes"
	"context"
	"crypto/rand"
	"crypto/sha256"
	"encoding/binary"
	"encoding/json"
	"errors"
	"io"
	"net/netip"
	"os"
	"sync"
	"time"

	"golang.org/x/net/dns/dnsmessage"

	"github.com/rehuony/sing-box-panel/internal/coreartifact"
	"github.com/rehuony/sing-box-panel/internal/nodeapi"
	"github.com/rehuony/sing-box-panel/internal/sing-box-node/hostnetwork"
)

var ErrNetworkProbe = errors.New("managed peer probe failed")

type LinkCheck struct {
	TCP, UDP bool
}

// The temporary client has no listeners, services, remote rule sets, logs
// or controller. Keep the actual peer dialers and their DNS dependencies.
// Running the selected core avoids maintaining a second protocol stack.
func probeConfiguration(config []byte, peers []string) ([]byte, error) {
	var doc struct {
		Outbounds []json.RawMessage `json:"outbounds"`
		DNS       struct {
			Servers  []json.RawMessage `json:"servers,omitempty"`
			Final    string            `json:"final,omitempty"`
			Strategy string            `json:"strategy,omitempty"`
		} `json:"dns"`
		Route map[string]json.RawMessage `json:"route"`
	}
	if err := json.Unmarshal(config, &doc); err != nil {
		return nil, err
	}
	route := map[string]any{}
	for _, key := range []string{"default_domain_resolver", "default_interface", "auto_detect_interface", "default_mark"} {
		if value, ok := doc.Route[key]; ok {
			route[key] = value
		}
	}
	if mark := hostnetwork.ProbeMark(); mark != 0 {
		route["default_mark"] = mark
	}
	// Exclude unrelated providers and their secrets. A DNS server may
	// itself use a detour or a selector, so include those dependencies.
	required := map[string]bool{}
	for _, id := range peers {
		required[nodeapi.NetworkTagPrefix+id] = true
	}
	for _, raw := range doc.DNS.Servers {
		var server struct{ Detour string }
		if err := json.Unmarshal(raw, &server); err != nil {
			return nil, err
		}
		if server.Detour != "" {
			required[server.Detour] = true
		}
	}
	type outbound struct {
		Tag, Detour string
		Outbounds   []string
	}
	parsed := make([]outbound, len(doc.Outbounds))
	for i, raw := range doc.Outbounds {
		if err := json.Unmarshal(raw, &parsed[i]); err != nil {
			return nil, err
		}
	}
	for changed := true; changed; {
		changed = false
		for _, out := range parsed {
			if !required[out.Tag] {
				continue
			}
			for _, dependency := range append(out.Outbounds, out.Detour) {
				if dependency != "" && !required[dependency] {
					required[dependency], changed = true, true
				}
			}
		}
	}
	var selected []json.RawMessage
	for i, out := range parsed {
		if required[out.Tag] {
			selected = append(selected, doc.Outbounds[i])
		}
	}
	return json.Marshal(map[string]any{"log": map[string]bool{"disabled": true},
		"dns": doc.DNS, "route": route, "outbounds": selected})
}

// ProbeNetwork performs fresh, bounded requests over an authenticated
// link. A missing result means the round ended before that peer was tested.
func (manager *Manager) ProbeNetwork(ctx context.Context, bundle AppliedBundle, peers []string) (map[string]LinkCheck, error) {
	if err := verifyStartupConfigDigest(bundle.StartupConfig, bundle.StartupConfigDigest); err != nil {
		return nil, err
	}
	if err := verifyBinaryFile(ctx, bundle.BinaryPath, manager.options.MaximumBinaryBytes); err != nil {
		return nil, err
	}
	config, err := probeConfiguration(bundle.StartupConfig, peers)
	if err != nil {
		return nil, err
	}
	if err := manager.prepareResources(config); err != nil {
		return nil, err
	}
	file, err := manager.configs.acquire(coreartifact.NewSHA256(sha256.Sum256(config)), config)
	if err != nil {
		return nil, err
	}
	defer manager.releaseStartupConfig(file)
	var mu sync.Mutex
	checks := make(map[string]LinkCheck, len(peers))
	slots := make(chan struct{}, 3)
	var wait sync.WaitGroup
	for _, id := range peers {
		slots <- struct{}{}
		if ctx.Err() != nil {
			break
		}
		wait.Go(func() {
			defer func() { <-slots }()
			test := func(network string) bool {
				cmd := manager.command(bundle, "-c", file.path, "tools", "-o", nodeapi.NetworkTagPrefix+id,
					"connect", "-n", network, nodeapi.NetworkProbeAddress+":53")
				return manager.checkPeer(ctx, cmd, network == "tcp")
			}
			check := LinkCheck{TCP: test("tcp"), UDP: test("udp")}
			if ctx.Err() == nil {
				mu.Lock()
				checks[id] = check
				mu.Unlock()
			}
		})
	}
	wait.Wait()
	return checks, ctx.Err()
}

func (manager *Manager) checkPeer(parent context.Context, cmd Command, tcp bool) bool {
	if parent.Err() != nil {
		return false
	}
	ctx, cancel := context.WithTimeout(parent, 5*time.Second)
	defer cancel()
	var nonce [2]byte
	rand.Read(nonce[:])
	query := dnsmessage.Message{
		Header:    dnsmessage.Header{ID: binary.BigEndian.Uint16(nonce[:]), RecursionDesired: true},
		Questions: []dnsmessage.Question{{Name: dnsmessage.MustNewName(nodeapi.NetworkProbeName + "."), Type: dnsmessage.TypeA, Class: dnsmessage.ClassINET}},
	}
	request, err := query.Pack()
	if err != nil {
		return false
	}
	if tcp {
		request = append(binary.BigEndian.AppendUint16(nil, uint16(len(request))), request...)
	}
	reader, writer, err := os.Pipe()
	if err != nil {
		return false
	}
	defer reader.Close()
	cmd.Stdin, cmd.Stdout, cmd.Stderr = bytes.NewReader(request), writer, io.Discard
	child, err := manager.options.Executor.Start(cmd)
	_ = writer.Close()
	if err != nil {
		return false
	}
	// tools connect is interactive. Reap it after the first reply, a
	// malformed answer or a timeout. No child output enters the core log.
	defer func() { _ = child.Kill(); _ = child.Wait() }()
	stop := context.AfterFunc(ctx, func() { _ = reader.Close() })
	defer stop()
	var data [512]byte
	var size int
	if tcp {
		if _, err := io.ReadFull(reader, data[:2]); err != nil {
			return false
		}
		size = int(binary.BigEndian.Uint16(data[:2]))
		if size > len(data) {
			return false
		}
		_, err = io.ReadFull(reader, data[:size])
	} else {
		size, err = reader.Read(data[:])
	}
	if err != nil {
		return false
	}
	var answer dnsmessage.Message
	if answer.Unpack(data[:size]) != nil || !answer.Response || answer.Truncated || answer.ID != query.ID || answer.RCode != dnsmessage.RCodeSuccess ||
		len(answer.Questions) != 1 || answer.Questions[0] != query.Questions[0] || len(answer.Answers) != 1 ||
		answer.Answers[0].Header.Name != query.Questions[0].Name || answer.Answers[0].Header.Class != dnsmessage.ClassINET {
		return false
	}
	record, ok := answer.Answers[0].Body.(*dnsmessage.AResource)
	return ok && netip.AddrFrom4(record.A).String() == nodeapi.NetworkProbeAddress
}

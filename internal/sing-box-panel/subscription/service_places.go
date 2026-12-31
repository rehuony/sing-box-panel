// SPDX-License-Identifier: GPL-3.0-or-later

package subscription

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/netip"
	"slices"
	"sync"
	"time"

	"google.golang.org/protobuf/proto"

	"github.com/rehuony/sing-box-panel/internal/geo"
	"github.com/rehuony/sing-box-panel/internal/nodeapi"
)

// Locator answers where an address is and which network holds it.
type Locator interface {
	Address(ctx context.Context, host string) (netip.Addr, bool)
	Locate(ctx context.Context, address netip.Addr) (*geo.Place, error)
}

// SetLocator supplies the panel's lookups for addresses without a reporting agent.
func (application *Service) SetLocator(locator Locator) {
	application.locator = locator
}

// NetworkPlaces is where the network's parts are: every fleet node, every
// imported node the routing names, and each key's last download.
type NetworkPlaces struct {
	Nodes []PlacedNode `json:"nodes"`
	Users []PlacedUser `json:"users"`
	Geo   geo.Status   `json:"geo"`
}

// PlacedNode is a node's address and where it is; Address is empty when the
// node has none the panel knows, and Place is omitted when it is not located.
type PlacedNode struct {
	NodeID  string     `json:"node_id"`
	Address string     `json:"address,omitempty"`
	Place   *geo.Place `json:"place,omitempty"`
}

// PlacedUser is the address a key last downloaded from and where it is.
type PlacedUser struct {
	KeyID   string     `json:"key_id"`
	Address string     `json:"address"`
	Place   *geo.Place `json:"place,omitempty"`
}

// NetworkTrace is where traffic to one domain or address goes: the rule sets
// that match it, the destination as the panel resolves it, and the steps it
// takes from the client until it leaves.
type NetworkTrace struct {
	Target  string             `json:"target"`
	Matches []RuleMatch        `json:"matches"`
	Address string             `json:"address,omitempty"`
	Place   *geo.Place         `json:"place,omitempty"`
	Steps   []NetworkTraceStep `json:"steps"`
}

// NetworkTraceStep is where one unit sends the traced traffic: the client, a
// fleet node or a fleet group, the rule set of the line that takes it, empty
// for the rest, and the place it goes. The last step's target is where the
// traffic leaves: direct from its unit, rejected, an imported node or group,
// or a fleet node without a table.
type NetworkTraceStep struct {
	Unit   string `json:"unit"`
	SetID  string `json:"set_id,omitempty"`
	Target string `json:"target"`
}

// NetworkPlaces places the saved network, or only the imported exits requested for a draft.
func (application *Service) NetworkPlaces(ctx context.Context, exits ...string) (NetworkPlaces, error) {
	places := NetworkPlaces{Nodes: []PlacedNode{}, Users: []PlacedUser{}}
	var batch locationBatch
	finish := func() NetworkPlaces {
		lookup, cancel := context.WithTimeout(ctx, 5*time.Second)
		defer cancel()
		places.Geo = batch.run(lookup)
		return places
	}
	// Defer lookups until the slices are complete. Each job owns one row.
	addNode := func(id, host string) {
		index := len(places.Nodes)
		places.Nodes = append(places.Nodes, PlacedNode{NodeID: id})
		if host == "" || application.locator == nil {
			return
		}
		batch = append(batch, func(ctx context.Context) error {
			node := &places.Nodes[index]
			address, ok := application.locator.Address(ctx, host)
			if !ok {
				if ctx.Err() != nil {
					return geo.ErrPending
				}
				return nil
			}
			node.Address = address.String()
			var err error
			node.Place, err = application.locator.Locate(ctx, address)
			return err
		})
	}
	addExit := func(id string, raw json.RawMessage) {
		var outbound struct {
			Server string `json:"server"`
		}
		_ = json.Unmarshal(raw, &outbound)
		addNode(id, outbound.Server)
	}
	if len(exits) > 0 {
		// A draft may span many batches. None needs the saved routing graph.
		outbounds, err := application.database.ImportedOutbounds(ctx, exits)
		if err != nil {
			return NetworkPlaces{}, err
		}
		for _, id := range exits {
			if raw, ok := outbounds[id]; ok {
				addExit(id, raw)
				delete(outbounds, id)
			}
		}
		return finish(), nil
	}
	input, err := application.networkInput(ctx)
	if err != nil {
		return NetworkPlaces{}, err
	}
	seen := map[string]bool{}
	placeExit := func(id string) {
		if node, ok := input.imported[id]; ok && !seen[id] {
			seen[id] = true
			addExit(id, node.Outbound)
		}
	}
	tokens, err := application.database.ListSubscriptionTokens(ctx)
	if err != nil {
		return NetworkPlaces{}, err
	}
	nodes, err := application.database.Nodes(ctx)
	if err != nil {
		return NetworkPlaces{}, err
	}
	for _, node := range nodes {
		if !input.router.fleet[node.ID] {
			continue
		}
		if node.ProtocolMinor < 8 {
			// Older agents only reported an address.
			host := node.Report.PublicIP
			if _, err := netip.ParseAddr(host); err != nil {
				host = input.hosts[node.ID]
			}
			addNode(node.ID, host)
			continue
		}
		var report nodeapi.StateReport
		if err := proto.Unmarshal(node.StateReport, &report); err != nil {
			return NetworkPlaces{}, fmt.Errorf("decode state report for node %s: %w", node.ID, err)
		}
		// The stored report can predate the current session's upgrade.
		host := report.GetHost()
		location := host.GetPublicLocation()
		if node.ProtocolMinor < 9 || (location != nil && location.GetProvider() != nodeapi.LocationProvider_LOCATION_PROVIDER_IP_SB) {
			// A reported address is never a host name to resolve.
			if ip, err := netip.ParseAddr(host.GetPublicIp()); err == nil {
				addNode(node.ID, ip.String())
			} else {
				places.Nodes = append(places.Nodes, PlacedNode{NodeID: node.ID})
			}
			continue
		}
		placed := PlacedNode{NodeID: node.ID, Address: host.GetPublicIp()}
		if location != nil {
			placed.Place = geo.FromReport(location)
		}
		places.Nodes = append(places.Nodes, placed)
	}
	for _, id := range input.routing.Nodes {
		for _, member := range input.router.members(id) {
			placeExit(member)
		}
	}
	for _, table := range input.routing.Tables {
		for _, target := range table.targets() {
			for _, member := range input.router.members(target) {
				placeExit(member)
			}
		}
	}
	for _, token := range tokens {
		if token.LastAddress == "" {
			continue
		}
		index := len(places.Users)
		places.Users = append(places.Users, PlacedUser{KeyID: token.ID, Address: token.LastAddress})
		if address, err := netip.ParseAddr(token.LastAddress); err == nil && application.locator != nil {
			batch = append(batch, func(ctx context.Context) error {
				place, err := application.locator.Locate(ctx, address)
				places.Users[index].Place = place
				return err
			})
		}
	}
	return finish(), nil
}

// locationBatch bounds both name resolution and IP.SB requests. Each worker
// writes only its own result. A later map read picks up unfinished addresses.
type locationBatch []func(context.Context) error

func (batch locationBatch) run(ctx context.Context) geo.Status {
	var status geo.Status
	jobs := make(chan func(context.Context) error)
	var mu sync.Mutex
	var workers sync.WaitGroup
	for range min(4, len(batch)) {
		workers.Go(func() {
			for job := range jobs {
				if err := job(ctx); err != nil {
					mu.Lock()
					if errors.Is(err, geo.ErrPending) {
						status.Pending = true
					} else {
						status.LastError = err.Error()
					}
					mu.Unlock()
				}
			}
		})
	}
	for _, job := range batch {
		jobs <- job
	}
	close(jobs)
	workers.Wait()
	return status
}

// LocateAddresses places the destination and responding hops of a single route.
func (application *Service) LocateAddresses(ctx context.Context, addresses []string) (map[string]*geo.Place, geo.Status) {
	if application.locator == nil {
		return nil, geo.Status{}
	}
	results := make([]*geo.Place, len(addresses))
	var batch locationBatch
	for index, text := range addresses {
		if address, err := netip.ParseAddr(text); err == nil {
			batch = append(batch, func(ctx context.Context) error {
				place, err := application.locator.Locate(ctx, address)
				results[index] = place
				return err
			})
		}
	}
	status := batch.run(ctx)
	places := make(map[string]*geo.Place, len(addresses))
	for index, text := range addresses {
		places[text] = results[index]
	}
	return places, status
}

// TraceNetwork follows traffic to a domain or an address through the
// routing: the sets that match it and each step from the client. A domain is
// resolved by the panel, which may answer otherwise than where the traffic
// leaves.
func (application *Service) TraceNetwork(ctx context.Context, target string) (NetworkTrace, error) {
	matches, err := application.MatchRule(ctx, target)
	if err != nil {
		return NetworkTrace{}, err
	}
	input, err := application.networkInput(ctx)
	if err != nil {
		return NetworkTrace{}, err
	}
	trace := NetworkTrace{Target: matches.Target, Matches: matches.Matches, Steps: input.trace(matches.Matches)}
	if application.locator != nil {
		if address, ok := application.locator.Address(ctx, matches.Target); ok {
			trace.Address = address.String()
			lookup, cancel := context.WithTimeout(ctx, 5*time.Second)
			defer cancel()
			trace.Place, _ = application.locator.Locate(lookup, address)
		}
	}
	return trace, nil
}

// trace follows traffic the matched sets take from the client: each unit
// sends it by the first of its lines with a matched set, or as the rest,
// until it reaches a place with no table of its own.
func (input networkInput) trace(matches []RuleMatch) []NetworkTraceStep {
	matched := map[string]bool{}
	for _, match := range matches {
		matched[match.SetID] = true
	}
	steps := []NetworkTraceStep{}
	visited := map[string]bool{}
	unit := UnitClient
	for !visited[unit] {
		visited[unit] = true
		table := input.router.table(unit)
		step := NetworkTraceStep{Unit: unit, Target: table.Rest}
	lines:
		for _, line := range table.Lines {
			for _, id := range line.Sets {
				if matched[id] {
					step.SetID, step.Target = id, line.Target
					break lines
				}
			}
		}
		if unit != UnitClient {
			members := input.router.members(step.Target)
			if len(members) > 0 && !slices.ContainsFunc(members, func(id string) bool { return input.unreachable(id) == "" }) {
				step.Target = TargetReject
			}
		}
		steps = append(steps, step)
		if owner := input.router.entries[step.Target]; owner != "" {
			unit = input.router.unitOf(owner)
			continue
		}
		if !input.router.routes(step.Target) {
			break
		}
		unit = step.Target
	}
	return steps
}

// Why a link's way cannot be traced.
var (
	ErrLinkNotFound   = errors.New("no node sends traffic to this node")
	ErrLinkUntraced   = errors.New("this way of the link cannot be traced")
	errLinkHostAbsent = fmt.Errorf("%w: the node to trace to has no known address", ErrLinkUntraced)
)

// LinkRoute names the node that traces one way of a link and the host it
// traces to. Out, the link's fleet node, the entry, traces to the server its
// outbound to the exit dials; an imported exit reached through another
// outbound is not traced. Back, the exit, which must be a fleet node, traces
// to the entry's host.
func (application *Service) LinkRoute(ctx context.Context, entry, exit string, back bool) (string, string, error) {
	input, err := application.networkInput(ctx)
	if err != nil {
		return "", "", err
	}
	if !slices.ContainsFunc(input.links, func(link networkLink) bool { return link.From == entry && link.To == exit }) {
		return "", "", ErrLinkNotFound
	}
	exitHost, fleetExit := input.hosts[exit]
	switch {
	case back && !fleetExit:
		return "", "", fmt.Errorf("%w: an imported node cannot trace back", ErrLinkUntraced)
	case back:
		if input.hosts[entry] == "" {
			return "", "", errLinkHostAbsent
		}
		return exit, input.hosts[entry], nil
	case fleetExit:
		if exitHost == "" {
			return "", "", errLinkHostAbsent
		}
		return entry, exitHost, nil
	}
	chain, problem := input.importedChain(exit)
	if problem != "" || len(chain) != 1 {
		return "", "", fmt.Errorf("%w: the entry reaches the exit through another outbound", ErrLinkUntraced)
	}
	var outbound struct {
		Server string `json:"server"`
	}
	if json.Unmarshal(chain[0].Outbound, &outbound) != nil || outbound.Server == "" {
		return "", "", errLinkHostAbsent
	}
	return entry, outbound.Server, nil
}

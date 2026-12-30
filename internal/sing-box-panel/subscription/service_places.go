// SPDX-License-Identifier: GPL-3.0-or-later

package subscription

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/netip"
	"slices"

	"google.golang.org/protobuf/proto"

	"github.com/rehuony/sing-box-panel/internal/geo"
	"github.com/rehuony/sing-box-panel/internal/nodeapi"
)

// Locator answers where an address is and which network holds it.
type Locator interface {
	Address(ctx context.Context, host string) (netip.Addr, bool)
	Locate(address netip.Addr) (geo.Place, bool)
	Status() geo.Status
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
	input, err := application.networkInput(ctx)
	if err != nil {
		return NetworkPlaces{}, err
	}
	places := NetworkPlaces{Nodes: []PlacedNode{}, Users: []PlacedUser{}}
	if application.locator != nil {
		places.Geo = application.locator.Status()
	}
	seen := map[string]bool{}
	placeExit := func(id string) {
		node, ok := input.imported[id]
		if !ok || seen[id] {
			return
		}
		seen[id] = true
		var outbound struct {
			Server string `json:"server"`
		}
		_ = json.Unmarshal(node.Outbound, &outbound)
		places.Nodes = append(places.Nodes, application.placeNode(ctx, id, outbound.Server))
	}
	if len(exits) > 0 {
		for _, id := range exits {
			placeExit(id)
		}
		return places, nil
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
			places.Nodes = append(places.Nodes, application.placeNode(ctx, node.ID, host))
			continue
		}
		var report nodeapi.StateReport
		if err := proto.Unmarshal(node.StateReport, &report); err != nil {
			return NetworkPlaces{}, fmt.Errorf("decode state report for node %s: %w", node.ID, err)
		}
		places.Nodes = append(places.Nodes, reportedNode(node.ID, report.GetHost()))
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
		user := PlacedUser{KeyID: token.ID, Address: token.LastAddress}
		if address, err := netip.ParseAddr(token.LastAddress); err == nil {
			user.Place = application.locate(address)
		}
		places.Users = append(places.Users, user)
	}
	return places, nil
}

// A public host override or an inter-node address may lead to a different
// machine. Only the IP in this report belongs with the reported location.
func reportedNode(id string, host *nodeapi.Host) PlacedNode {
	node := PlacedNode{NodeID: id, Address: host.GetPublicIp()}
	if location := host.GetPublicLocation(); location != nil {
		node.Place = &geo.Place{
			Latitude: location.Latitude, Longitude: location.Longitude, CountryCode: location.CountryCode,
			Country: geo.LocalizedNames(location.CountryEn, location.CountryZh),
			City:    geo.LocalizedNames(location.CityEn, location.CityZh),
			ASN:     uint(location.Asn), Organization: location.Organization,
		}
	}
	return node
}

func (application *Service) placeNode(ctx context.Context, id, host string) PlacedNode {
	node := PlacedNode{NodeID: id}
	if host == "" || application.locator == nil {
		return node
	}
	address, ok := application.locator.Address(ctx, host)
	if !ok {
		return node
	}
	node.Address = address.String()
	node.Place = application.locate(address)
	return node
}

func (application *Service) locate(address netip.Addr) *geo.Place {
	if application.locator == nil {
		return nil
	}
	if place, ok := application.locator.Locate(address); ok {
		return &place
	}
	return nil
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
			trace.Place = application.locate(address)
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

// LocateAddress is where address is, or nil when it is not located.
func (application *Service) LocateAddress(address netip.Addr) *geo.Place {
	return application.locate(address)
}

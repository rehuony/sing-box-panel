// SPDX-License-Identifier: GPL-3.0-or-later

package subscription

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/netip"
	"slices"

	"github.com/rehuony/sing-box-panel/internal/sing-box-panel/geo"
)

// Locator answers where an address is and which network holds it.
type Locator interface {
	Address(ctx context.Context, host string) (netip.Addr, bool)
	Locate(address netip.Addr) (geo.Place, bool)
	Status() geo.Status
}

// SetLocator gives the service the locator places come from; without one
// nothing is placed.
func (application *Service) SetLocator(locator Locator) {
	application.locator = locator
}

// NetworkPlaces is where the network's parts are: every fleet node, every
// imported node an entry sends traffic out of, and each key's last download.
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

// NetworkTrace is where traffic to one domain or address goes: the rule that
// takes it, the destination as the panel resolves it, and the way from each
// entry.
type NetworkTrace struct {
	Target  string            `json:"target"`
	Match   RuleMatch         `json:"match"`
	Address string            `json:"address,omitempty"`
	Place   *geo.Place        `json:"place,omitempty"`
	Ways    []NetworkTraceWay `json:"ways"`
}

// NetworkTraceWay is where one entry sends the traced traffic.
type NetworkTraceWay struct {
	EntryNodeID string       `json:"entry_node_id"`
	Route       NetworkRoute `json:"route"`
}

// NetworkPlaces places the network's nodes and the keys' last downloads.
func (application *Service) NetworkPlaces(ctx context.Context) (NetworkPlaces, error) {
	input, err := application.networkInput(ctx)
	if err != nil {
		return NetworkPlaces{}, err
	}
	nodes, err := application.database.NetworkNodes(ctx)
	if err != nil {
		return NetworkPlaces{}, err
	}
	tokens, err := application.database.ListSubscriptionTokens(ctx)
	if err != nil {
		return NetworkPlaces{}, err
	}
	places := NetworkPlaces{Nodes: []PlacedNode{}, Users: []PlacedUser{}}
	if application.locator != nil {
		places.Geo = application.locator.Status()
	}
	for _, node := range nodes {
		host := node.ReportedPublicIP
		if _, err := netip.ParseAddr(host); err != nil {
			host = node.PublicHost
		}
		places.Nodes = append(places.Nodes, application.placeNode(ctx, node.ID, host))
	}
	exits := map[string]bool{}
	for _, entry := range input.entryOrder {
		for _, route := range input.routes(entry) {
			if _, imported := input.imported[route.NodeID]; imported && !exits[route.NodeID] {
				exits[route.NodeID] = true
				var outbound struct {
					Server string `json:"server"`
				}
				_ = json.Unmarshal(input.imported[route.NodeID].Outbound, &outbound)
				places.Nodes = append(places.Nodes, application.placeNode(ctx, route.NodeID, outbound.Server))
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

// TraceNetwork follows traffic to a domain or an address through the rules
// and the network: the set that takes it and the way from every entry. A
// domain is resolved by the panel, which may answer otherwise than where
// the traffic leaves.
func (application *Service) TraceNetwork(ctx context.Context, target string) (NetworkTrace, error) {
	match, err := application.MatchRule(ctx, target)
	if err != nil {
		return NetworkTrace{}, err
	}
	network, err := application.Network(ctx)
	if err != nil {
		return NetworkTrace{}, err
	}
	trace := NetworkTrace{Target: target, Match: match, Ways: []NetworkTraceWay{}}
	if application.locator != nil {
		if address, ok := application.locator.Address(ctx, target); ok {
			trace.Address = address.String()
			trace.Place = application.locate(address)
		}
	}
	for _, entry := range network.Entries {
		for _, route := range entry.Routes {
			if route.SetID == match.SetID {
				trace.Ways = append(trace.Ways, NetworkTraceWay{EntryNodeID: entry.NodeID, Route: route})
				break
			}
		}
	}
	return trace, nil
}

// Why a link's way cannot be traced.
var (
	ErrLinkNotFound   = errors.New("no entry sends traffic out of this node")
	ErrLinkUntraced   = errors.New("this way of the link cannot be traced")
	errLinkHostAbsent = fmt.Errorf("%w: the node to trace to has no known address", ErrLinkUntraced)
)

// LinkRoute names the node that traces one way of a link and the host it
// traces to. Out, the entry traces to the server its outbound to the exit
// dials; an imported exit reached through another outbound is not traced.
// Back, the exit, which must be a fleet node, traces to the entry's host.
func (application *Service) LinkRoute(ctx context.Context, entry, exit string, back bool) (string, string, error) {
	input, err := application.networkInput(ctx)
	if err != nil {
		return "", "", err
	}
	if !slices.ContainsFunc(input.routes(entry), func(route NetworkRoute) bool {
		return route.Kind == RouteNode && route.NodeID == exit && exit != entry
	}) {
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

// SPDX-License-Identifier: GPL-3.0-or-later

package subscription

import (
	"encoding/json"
	"fmt"
	"slices"
	"strings"
	"time"

	"github.com/rehuony/sing-box-panel/internal/sing-box-panel/store"
)

// The network routes traffic as a function: what the client, a fleet node or
// a group of fleet nodes takes, it tries line by line, top to bottom, and
// sends where the first line whose rule sets match goes; the rest goes where
// its table says. Each line goes to one place: direct, which leaves where the
// traffic is as that place's own routing sends it, reject, a fleet node, an
// imported node, or a policy group of either. A fleet node without a table,
// an imported node and an imported group are exits: traffic leaves there.
const (
	// UnitClient is the table of every subscription client.
	UnitClient = "client"
	// TargetDirect leaves where the traffic is; TargetReject drops it.
	TargetDirect = "direct"
	TargetReject = "reject"
	// groupIDPrefix starts every group's ID, which the Web application
	// chooses when it creates the group.
	groupIDPrefix = "group_"
)

// The kinds and modes of a policy group.
const (
	GroupFleet    = "fleet"
	GroupImported = "imported"
	// GroupSelect takes the member chosen in the client, the first one at a
	// node; GroupURLTest the fastest.
	GroupSelect  = "select"
	GroupURLTest = "urltest"
)

const (
	maximumGroups       = 64
	maximumGroupMembers = 64
	maximumTableLines   = 64
	maximumTables       = 512
)

// RoutingGroup holds fleet nodes or proxies, plus direct and (for a
// selector) reject. Only actual fleet members share the group's table.
type RoutingGroup struct {
	ID      string   `json:"id"`
	Name    string   `json:"name"`
	Kind    string   `json:"kind"`
	Mode    string   `json:"mode"`
	Members []string `json:"members"`
}

func builtinTarget(id string) bool {
	return id == TargetDirect || id == TargetReject
}

// RoutingLine sends the traffic its rule sets match to Target.
type RoutingLine struct {
	Target string   `json:"target"`
	Sets   []string `json:"sets"`
}

// RoutingTable is what Unit does with the traffic it takes: its lines in
// the order they are tried, and where the rest goes.
type RoutingTable struct {
	Unit  string        `json:"unit"`
	Lines []RoutingLine `json:"lines"`
	Rest  string        `json:"rest"`
}

// Routing is the network's routing. Tables holds the client's table first,
// then the tables of fleet nodes and fleet groups that send traffic on.
type Routing struct {
	Nodes      []string           `json:"nodes,omitempty"`
	Groups     []RoutingGroup     `json:"groups"`
	Tables     []RoutingTable     `json:"tables"`
	UpdatedAt  time.Time          `json:"updated_at"`
	Unresolved *RoutingReferences `json:"unresolved,omitempty"`
}

// RoutingReferences is present only on the editor endpoint when resolving
// the document hides references. Keep the original lines separate from the
// effective routes: a missing target and an intentional reject can merge.
type RoutingReferences struct {
	Nodes        []string       `json:"nodes,omitempty"`
	Groups       []RoutingGroup `json:"groups"`
	Tables       []RoutingTable `json:"tables"`
	MissingNodes []string       `json:"missing_nodes"`
	MissingSets  []string       `json:"missing_sets"`
	Unavailable  []string       `json:"unavailable"`
}

// SaveRoutingRequest replaces the routing read at ExpectedUpdatedAt, which
// the request's If-Match names.
type SaveRoutingRequest struct {
	Nodes             []string       `json:"nodes,omitempty"`
	Groups            []RoutingGroup `json:"groups"`
	Tables            []RoutingTable `json:"tables"`
	Cleanup           []string       `json:"cleanup,omitempty"`
	ExpectedUpdatedAt time.Time      `json:"-"`
}

// routingDocument is how the routing is stored.
type routingDocument struct {
	// Nodes records explicit placements. Older documents without it
	// publish only the destinations of the client table.
	Nodes  []string       `json:"nodes,omitempty"`
	Groups []RoutingGroup `json:"groups"`
	Tables []RoutingTable `json:"tables"`
}

// routingWorld is what a routing may name: the rule sets, the fleet nodes and
// the pool's imported nodes and individual manual inbounds.
type routingWorld struct {
	relayOnly map[string]bool
	sets      map[string]bool
	fleet     map[string]bool
	proxies   map[string]bool
	// entries maps a manual inbound to its owner, even while unavailable.
	entries map[string]string
}

// router answers questions about one routing: which group a node belongs
// to, what a unit's table is, and what kind of place a target is.
type router struct {
	relayOnly map[string]bool
	entries   map[string]string
	groups    map[string]RoutingGroup
	tables    map[string]RoutingTable
	member    map[string]string
	fleet     map[string]bool
	order     []RoutingGroup
	ordered   []RoutingTable
}

func newRouter(routing routingDocument, world routingWorld) router {
	r := router{groups: map[string]RoutingGroup{}, tables: map[string]RoutingTable{}, member: map[string]string{},
		relayOnly: world.relayOnly, entries: world.entries, fleet: world.fleet, order: routing.Groups, ordered: routing.Tables}
	for _, group := range routing.Groups {
		r.groups[group.ID] = group
		for _, member := range group.Members {
			if !builtinTarget(member) {
				r.member[member] = group.ID
			}
		}
	}
	for _, table := range routing.Tables {
		r.tables[table.Unit] = table
	}
	return r
}

// table is unit's table; a unit without one sends everything direct.
func (r router) table(unit string) RoutingTable {
	if table, found := r.tables[unit]; found {
		return table
	}
	return RoutingTable{Unit: unit, Lines: []RoutingLine{}, Rest: TargetDirect}
}

// unitOf is the unit whose table a fleet node follows: its group's, or its
// own.
func (r router) unitOf(node string) string {
	if group, found := r.member[node]; found {
		return group
	}
	return node
}

// routes reports whether target is a unit with a table of its own to follow:
// a fleet node outside a group, or a fleet group.
func (r router) routes(target string) bool {
	if group, found := r.groups[target]; found {
		return group.Kind == GroupFleet
	}
	_, grouped := r.member[target]
	return r.fleet[target] && !grouped
}

// members expands a group to its choices, including any local policies.
func (r router) members(target string) []string {
	if group, found := r.groups[target]; found {
		return group.Members
	}
	if builtinTarget(target) {
		return nil
	}
	return []string{target}
}

// Every member of a client-facing group must have a published entry.
// Inter-node routing may also use receivers with no public proxy.
func (r router) clientTarget(target string) bool {
	for _, id := range r.members(target) {
		if r.relayOnly[id] {
			return false
		}
	}
	return true
}

// targets are the places a table sends traffic, each once, in order: the
// lines', then the rest's.
func (table RoutingTable) targets() []string {
	targets := []string{}
	for _, line := range table.Lines {
		if !slices.Contains(targets, line.Target) {
			targets = append(targets, line.Target)
		}
	}
	if !slices.Contains(targets, table.Rest) {
		targets = append(targets, table.Rest)
	}
	return targets
}

// prepareRouting checks a routing against world and returns it in the form
// it is stored: tables that send everything direct are left out, and the
// client's table comes first.
func prepareRouting(nodes []string, groups []RoutingGroup, tables []RoutingTable, world routingWorld) (routingDocument, error) {
	if len(nodes) > MaximumNodes {
		return routingDocument{}, policyError("nodes", "too_many_nodes")
	}
	if len(groups) > maximumGroups {
		return routingDocument{}, policyError("groups", "too_many_groups")
	}
	if len(tables) > maximumTables {
		return routingDocument{}, policyError("tables", "too_many_tables")
	}
	document := routingDocument{Nodes: slices.Clone(nodes), Groups: make([]RoutingGroup, 0, len(groups)), Tables: []RoutingTable{}}
	ids := map[string]bool{}
	names := map[string]bool{}
	member := map[string]string{}
	for index, group := range groups {
		path := fmt.Sprintf("groups[%d]", index)
		if !strings.HasPrefix(group.ID, groupIDPrefix) || !policyID(group.ID) || ids[group.ID] {
			return routingDocument{}, policyError(path+".id", "invalid_value")
		}
		ids[group.ID] = true
		if !validRuleSetName(group.Name) || len(group.Name) > 64 {
			return routingDocument{}, policyError(path+".name", "invalid_value")
		}
		if folded := strings.ToLower(group.Name); names[folded] {
			return routingDocument{}, policyError(path+".name", "duplicate_name")
		} else {
			names[folded] = true
		}
		if group.Mode != GroupSelect && group.Mode != GroupURLTest {
			return routingDocument{}, policyError(path+".mode", "invalid_value")
		}
		known := world.fleet
		switch group.Kind {
		case GroupFleet:
		case GroupImported:
			known = world.proxies
		default:
			return routingDocument{}, policyError(path+".kind", "invalid_value")
		}
		if len(group.Members) == 0 || len(group.Members) > maximumGroupMembers {
			return routingDocument{}, policyError(path+".members", "invalid_members")
		}
		for memberIndex, id := range group.Members {
			memberPath := fmt.Sprintf("%s.members[%d]", path, memberIndex)
			if builtinTarget(id) {
				// A reject can never pass a health check.
				if id == TargetReject && group.Mode != GroupSelect || slices.Contains(group.Members[:memberIndex], id) {
					return routingDocument{}, policyError(memberPath, "invalid_members")
				}
				continue
			}
			if !known[id] {
				return routingDocument{}, policyError(memberPath, "unknown_node")
			}
			if _, taken := member[id]; taken {
				return routingDocument{}, policyError(memberPath, "node_grouped")
			}
			member[id] = group.ID
		}
		group.Members = slices.Clone(group.Members)
		document.Groups = append(document.Groups, group)
	}
	placed := make(map[string]bool, len(nodes))
	for i, id := range nodes {
		switch {
		case !ids[id] && !world.proxies[id] && !world.fleet[id]:
			return routingDocument{}, policyError(fmt.Sprintf("nodes[%d]", i), "unknown_node")
		case member[id] != "":
			return routingDocument{}, policyError(fmt.Sprintf("nodes[%d]", i), "node_grouped")
		case placed[id]:
			return routingDocument{}, policyError(fmt.Sprintf("nodes[%d]", i), "duplicate_node")
		}
		placed[id] = true
	}
	r := newRouter(routingDocument{Groups: document.Groups}, world)
	place := func(target, unit, path string) error {
		switch {
		case unit == UnitClient && !r.clientTarget(target):
			return policyError(path, "entry_required")
		case unit != UnitClient && slices.ContainsFunc(r.members(target), func(id string) bool { return world.entries[id] != "" }):
			// A peer must use the receiver's dedicated network listener.
			return policyError(path, "unknown_target")
		case builtinTarget(target):
			return nil
		case target == unit:
			return policyError(path, "self_target")
		case ids[target]:
			return nil
		case world.fleet[target] || world.proxies[target]:
			if _, grouped := member[target]; grouped {
				return policyError(path, "node_grouped")
			}
			return nil
		}
		return policyError(path, "unknown_target")
	}
	units := map[string]bool{}
	var client *RoutingTable
	for index, table := range tables {
		path := fmt.Sprintf("tables[%d]", index)
		if units[table.Unit] || table.Unit != UnitClient && !r.routes(table.Unit) {
			return routingDocument{}, policyError(path+".unit", "invalid_unit")
		}
		units[table.Unit] = true
		if len(table.Lines) > maximumTableLines {
			return routingDocument{}, policyError(path+".lines", "too_many_lines")
		}
		targets := map[string]bool{}
		sets := map[string]bool{}
		lines := make([]RoutingLine, 0, len(table.Lines))
		for lineIndex, line := range table.Lines {
			linePath := fmt.Sprintf("%s.lines[%d]", path, lineIndex)
			if err := place(line.Target, table.Unit, linePath+".target"); err != nil {
				return routingDocument{}, err
			}
			if targets[line.Target] {
				return routingDocument{}, policyError(linePath+".target", "duplicate_target")
			}
			targets[line.Target] = true
			if len(line.Sets) == 0 {
				return routingDocument{}, policyError(linePath+".sets", "no_sets")
			}
			for setIndex, id := range line.Sets {
				setPath := fmt.Sprintf("%s.sets[%d]", linePath, setIndex)
				if !world.sets[id] {
					return routingDocument{}, policyError(setPath, "unknown_set")
				}
				if sets[id] {
					return routingDocument{}, policyError(setPath, "duplicate_set")
				}
				sets[id] = true
			}
			lines = append(lines, RoutingLine{Target: line.Target, Sets: slices.Clone(line.Sets)})
		}
		if err := place(table.Rest, table.Unit, path+".rest"); err != nil {
			return routingDocument{}, err
		}
		prepared := RoutingTable{Unit: table.Unit, Lines: lines, Rest: table.Rest}
		switch {
		case table.Unit == UnitClient:
			client = &prepared
		case len(lines) > 0 || table.Rest != TargetDirect:
			document.Tables = append(document.Tables, prepared)
		}
	}
	if client == nil {
		client = &RoutingTable{Unit: UnitClient, Lines: []RoutingLine{}, Rest: TargetDirect}
	}
	document.Tables = append([]RoutingTable{*client}, document.Tables...)
	r = newRouter(document, world)
	if loop := r.loop(); loop != "" {
		return routingDocument{}, policyError("tables", "routing_loop")
	}
	return document, nil
}

// loop names a unit whose traffic can come back to it, empty when none can.
func (r router) loop() string {
	const (
		visiting = 1
		done     = 2
	)
	state := map[string]int{}
	var visit func(unit string) string
	visit = func(unit string) string {
		switch state[unit] {
		case visiting:
			return unit
		case done:
			return ""
		}
		state[unit] = visiting
		for _, target := range r.table(unit).targets() {
			if r.routes(target) {
				if found := visit(target); found != "" {
					return found
				}
			}
		}
		state[unit] = done
		return ""
	}
	for _, table := range r.ordered {
		if found := visit(table.Unit); found != "" {
			return found
		}
	}
	return ""
}

// resolveRouting reads a stored routing against world: what names a rule set
// or a node that is gone lets it go. A gone member leaves its group, and a
// group without members goes; a table whose unit is gone goes; a gone set
// leaves its line, and a line without sets goes; traffic for a place that is
// gone is rejected, including the default route. Only an explicit direct
// decision may fall through to local routing.
func resolveRouting(stored store.Routing, world routingWorld) (Routing, error) {
	var document routingDocument
	if err := json.Unmarshal(stored.Document, &document); err != nil {
		return Routing{}, fmt.Errorf("decode routing: %w", err)
	}
	return document.resolve(world, stored.UpdatedAt), nil
}

func (document routingDocument) resolve(world routingWorld, updatedAt time.Time) Routing {
	routing := Routing{Groups: []RoutingGroup{}, Tables: []RoutingTable{}, UpdatedAt: updatedAt}
	groups := map[string]bool{}
	for _, group := range document.Groups {
		known := world.fleet
		if group.Kind == GroupImported {
			known = world.proxies
		}
		members := []string{}
		for _, id := range group.Members {
			if known[id] || builtinTarget(id) {
				members = append(members, id)
			}
		}
		if len(members) == 0 {
			continue
		}
		group.Members = members
		groups[group.ID] = true
		routing.Groups = append(routing.Groups, group)
	}
	r := newRouter(routingDocument{Groups: routing.Groups}, world)
	present := func(target string) bool {
		return builtinTarget(target) || groups[target] ||
			(world.fleet[target] || world.proxies[target]) && r.member[target] == ""
	}
	for _, id := range document.Nodes {
		if present(id) {
			routing.Nodes = append(routing.Nodes, id)
		}
	}
	client := RoutingTable{Unit: UnitClient, Lines: []RoutingLine{}, Rest: TargetDirect}
	for _, table := range document.Tables {
		if table.Unit != UnitClient && !r.routes(table.Unit) {
			continue
		}
		resolved := RoutingTable{Unit: table.Unit, Lines: []RoutingLine{}, Rest: table.Rest}
		if !present(table.Rest) || table.Unit == UnitClient && !r.clientTarget(table.Rest) {
			resolved.Rest = TargetReject
		}
		for _, line := range table.Lines {
			sets := []string{}
			for _, id := range line.Sets {
				if world.sets[id] {
					sets = append(sets, id)
				}
			}
			if len(sets) == 0 {
				continue
			}
			target := line.Target
			if !present(target) || table.Unit == UnitClient && !r.clientTarget(target) {
				target = TargetReject
			}
			if at := slices.IndexFunc(resolved.Lines, func(other RoutingLine) bool { return other.Target == target }); at >= 0 {
				resolved.Lines[at].Sets = append(resolved.Lines[at].Sets, sets...)
				continue
			}
			resolved.Lines = append(resolved.Lines, RoutingLine{Target: target, Sets: sets})
		}
		if table.Unit == UnitClient {
			client = resolved
			continue
		}
		routing.Tables = append(routing.Tables, resolved)
	}
	routing.Tables = append([]RoutingTable{client}, routing.Tables...)
	return routing
}

func (routing Routing) document() routingDocument {
	return routingDocument{Nodes: routing.Nodes, Groups: routing.Groups, Tables: routing.Tables}
}

// SPDX-License-Identifier: GPL-3.0-or-later

package hostnetwork

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net"
	"net/netip"
	"os"
	"os/exec"
	"strconv"
	"strings"
	"time"
)

// Use the distribution tools for the two subsystems already managed by
// sing-box. No shell, PATH search, user-supplied names or command fragments.
func tool(name string) string {
	for _, dir := range []string{"/usr/sbin/", "/usr/bin/", "/sbin/", "/bin/"} {
		if info, err := os.Stat(dir + name); err == nil && info.Mode().IsRegular() && info.Mode().Perm()&0111 != 0 {
			return dir + name
		}
	}
	return ""
}

func run(ctx context.Context, name string, args ...string) ([]byte, error) {
	path := tool(name)
	if path == "" {
		return nil, fmt.Errorf("%s is required for managed TUN", name)
	}
	ctx, cancel := context.WithTimeout(ctx, 5*time.Second)
	defer cancel()
	cmd := exec.CommandContext(ctx, path, args...)
	cmd.Env = []string{"LANG=C", "PATH=/usr/sbin:/usr/bin:/sbin:/bin"}
	output, err := cmd.Output()
	if err != nil {
		return nil, fmt.Errorf("%s %s: %w", name, strings.Join(args, " "), err)
	}
	return output, nil
}

func nftHandle(ctx context.Context) (uint64, error) {
	var list struct {
		NFTables []struct {
			Table struct {
				Family, Name string
				Handle       uint64
			}
		}
	}
	out, err := run(ctx, "nft", "-aj", "list", "tables")
	if err != nil {
		return 0, err
	}
	if err = json.Unmarshal(out, &list); err != nil {
		return 0, err
	}
	for _, item := range list.NFTables {
		if item.Table.Name == "sing-box" && item.Table.Family == "inet" {
			if item.Table.Handle == 0 {
				return 0, errors.New("nft did not report the sing-box table handle")
			}
			return item.Table.Handle, nil
		}
	}
	return 0, nil
}

type ipRule struct {
	Priority int
	Src      string
	Table    string
	Fwmark   string
	Goto     int
	Nop      json.RawMessage
}

func rules(ctx context.Context, family string) ([]ipRule, error) {
	out, err := run(ctx, "ip", "-N", "-j", family, "rule", "show")
	if err != nil {
		return nil, err
	}
	var entries []json.RawMessage
	if err := json.Unmarshal(out, &entries); err != nil {
		return nil, err
	}
	items := make([]ipRule, len(entries))
	seen := make(map[int]bool)
	for i, entry := range entries {
		var header struct{ Priority int }
		if err := json.Unmarshal(entry, &header); err != nil {
			return nil, err
		}
		decoder := json.NewDecoder(bytes.NewReader(entry))
		if reserved(header.Priority) {
			// Extra selectors or duplicate priorities mean a local policy
			// has changed. A delete by priority could remove the wrong rule.
			if seen[header.Priority] {
				return nil, fmt.Errorf("duplicate routing policy at priority %d", header.Priority)
			}
			seen[header.Priority] = true
			decoder.DisallowUnknownFields()
		}
		if err := decoder.Decode(&items[i]); err != nil {
			return nil, err
		}
	}
	return items, nil
}

func reserved(priority int) bool {
	return priority == 1 || priority >= Rule && priority <= Rule+10 || priority == Fallback
}

// New TUN interfaces inherit the default IPv6 setting. Refuse a dual-stack
// trial before stopping a working core instead of silently bypassing IPv6.
func checkTunIPv6() error {
	value, err := os.ReadFile("/proc/sys/net/ipv6/conf/default/disable_ipv6")
	if err != nil || strings.TrimSpace(string(value)) != "0" {
		return errors.New("host networking requires IPv6 on new interfaces (net.ipv6.conf.default.disable_ipv6=0)")
	}
	return nil
}

func preflight(ctx context.Context) error {
	if err := checkTunIPv6(); err != nil {
		return err
	}
	if _, err := net.InterfaceByName(Interface); err == nil {
		return errors.New("sbp-tun0 already exists")
	}
	handle, err := nftHandle(ctx)
	if err != nil {
		return err
	}
	if handle != 0 {
		return errors.New("another sing-box nftables table is active")
	}
	for _, family := range []string{"-4", "-6"} {
		list, err := rules(ctx, family)
		if err != nil {
			return err
		}
		for _, r := range list {
			if reserved(r.Priority) || r.Table == strconv.Itoa(Table) ||
				r.Fwmark == fmt.Sprintf("%#x", inputMark) || r.Fwmark == fmt.Sprintf("%#x", outputMark) || r.Fwmark == fmt.Sprintf("%#x", resetMark) {
				return fmt.Errorf("%s routing policy conflicts at priority %d", family, r.Priority)
			}
		}
		out, err := run(ctx, "ip", "-N", "-j", family, "route", "show", "table", "all")
		if err != nil {
			return err
		}
		var routes []struct{ Table, Dst string }
		if err = json.Unmarshal(out, &routes); err != nil {
			return err
		}
		for _, route := range routes {
			if route.Table == strconv.Itoa(Table) {
				return errors.New("TUN routing table is already in use")
			}
			if route.Dst == "default" {
				continue
			}
			prefix, err := netip.ParsePrefix(route.Dst)
			if err != nil {
				addr, err := netip.ParseAddr(route.Dst)
				if err != nil {
					continue
				}
				prefix = netip.PrefixFrom(addr, addr.BitLen())
			}
			for _, address := range tunAddresses {
				if prefix.Overlaps(netip.MustParsePrefix(address)) {
					return fmt.Errorf("existing route %s overlaps the TUN subnet", prefix)
				}
			}
		}
	}
	return nil
}

func inspectNetwork(ctx context.Context) (*reservation, error) {
	handle, err := nftHandle(ctx)
	if err != nil {
		return nil, err
	}
	if handle == 0 {
		return nil, errPolicyPending
	}
	owned := &reservation{Handle: handle}
	for _, family := range []string{"-4", "-6"} {
		list, err := rules(ctx, family)
		if err != nil {
			return nil, err
		}
		count := 0
		for _, rule := range list {
			if !reserved(rule.Priority) {
				continue
			}
			if rule.Priority == 1 && owned.Redirect == 0 {
				number, err := strconv.ParseUint(rule.Table, 10, 32)
				if err != nil || number <= 255 || number == Table {
					return nil, errors.New("invalid redirect table")
				}
				owned.Redirect = uint32(number)
			}
			if _, err := owned.removeArgs(rule); err != nil {
				return nil, err
			}
			count++
		}
		if count != 5 || owned.Redirect == 0 {
			return nil, fmt.Errorf("%s: %w", family, errPolicyPending)
		}
	}
	return owned, nil
}

func verifyNetwork(ctx context.Context, owned *reservation) error {
	current, err := inspectNetwork(ctx)
	if err != nil {
		return err
	}
	if *current != *owned {
		return errors.New("TUN network objects have changed")
	}
	return nil
}

func (o reservation) removeArgs(r ipRule) ([]string, error) {
	start := []string{"rule", "del", "priority", strconv.Itoa(r.Priority)}
	if r.Src != "all" {
		return nil, fmt.Errorf("unexpected routing source at priority %d", r.Priority)
	}
	switch {
	case r.Priority == 1 && o.Redirect > 255 && r.Table == strconv.FormatUint(uint64(o.Redirect), 10) && r.Fwmark == "" && r.Goto == 0 && r.Nop == nil:
		return append(start, "lookup", r.Table), nil
	case r.Priority == Rule && r.Fwmark == fmt.Sprintf("%#x", outputMark) && r.Goto == Rule+2 && r.Table == "" && r.Nop == nil:
		return append(start, "fwmark", r.Fwmark, "goto", strconv.Itoa(r.Goto)), nil
	case r.Priority == Rule+1 && r.Fwmark == fmt.Sprintf("%#x", inputMark) && r.Table == strconv.Itoa(Table) && r.Goto == 0 && r.Nop == nil:
		return append(start, "fwmark", r.Fwmark, "lookup", r.Table), nil
	case r.Priority == Rule+2 && r.Nop != nil && r.Fwmark == "" && r.Table == "" && r.Goto == 0:
		return append(start, "nop"), nil
	case r.Priority == Fallback && r.Fwmark == "" && r.Table == strconv.Itoa(Table) && r.Goto == 0 && r.Nop == nil:
		return append(start, "lookup", r.Table), nil
	default:
		return nil, fmt.Errorf("refusing to remove a conflicting routing rule at %d", r.Priority)
	}
}

func cleanNetwork(ctx context.Context, owned *reservation) error {
	if _, err := net.InterfaceByName(Interface); err == nil {
		return errors.New("sbp-tun0 is still in use")
	}
	handle, err := nftHandle(ctx)
	if err != nil {
		return err
	}
	if handle != 0 {
		data, err := run(ctx, "nft", "list", "table", "inet", "sing-box")
		if err != nil {
			return err
		}
		if (owned.Handle != 0 && handle != owned.Handle) || !bytes.Contains(data, []byte(fmt.Sprintf("%#x", outputMark))) {
			return errors.New("refusing to remove an unrelated nftables table")
		}
		if owned.Handle == 0 {
			// The child exited between creating the table and the health check.
			owned, err = inspectNetwork(ctx)
			if err != nil {
				return err
			}
		}
	}
	if owned.Handle == 0 {
		return nil
	}
	var removals [][]string
	for _, family := range []string{"-4", "-6"} {
		list, err := rules(ctx, family)
		if err != nil {
			return err
		}
		for _, rule := range list {
			if !reserved(rule.Priority) {
				continue
			}
			args, err := owned.removeArgs(rule)
			if err != nil {
				return err
			}
			removals = append(removals, append([]string{family}, args...))
		}
	}
	if handle != 0 {
		if _, err := run(ctx, "nft", "delete", "table", "inet", "handle", strconv.FormatUint(handle, 10)); err != nil {
			return err
		}
	}
	for _, args := range removals {
		if _, err := run(ctx, "ip", args...); err != nil {
			return err
		}
	}
	for _, family := range []string{"-4", "-6"} {
		// A redirect route can survive on each original uplink. Only
		// remove the loopback host route from the recorded private table.
		out, err := run(ctx, "ip", "-N", "-j", family, "route", "show", "table", "all")
		if err != nil {
			return err
		}
		var routes []struct{ Table, Dst, Type, Dev string }
		if err = json.Unmarshal(out, &routes); err != nil {
			return err
		}
		for _, route := range routes {
			if route.Table != strconv.FormatUint(uint64(owned.Redirect), 10) || route.Type != "2" || (route.Dst != "127.0.0.1" && route.Dst != "::1") {
				continue
			}
			if _, err = run(ctx, "ip", family, "route", "del", "local", route.Dst, "dev", route.Dev, "table", route.Table); err != nil {
				return err
			}
		}
	}
	return nil
}

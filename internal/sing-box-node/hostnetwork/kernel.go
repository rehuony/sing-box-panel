// SPDX-License-Identifier: GPL-3.0-or-later

package hostnetwork

import (
	"errors"
	"fmt"
	"maps"
	"math"
	"slices"
	"strconv"
	"strings"

	"github.com/rehuony/sing-box-panel/internal/nodeapi"
)

const (
	congestion = "net.ipv4.tcp_congestion_control"
	qdisc      = "net.core.default_qdisc"
	tcpRead    = "net.ipv4.tcp_rmem"
	tcpWrite   = "net.ipv4.tcp_wmem"
	readMax    = "net.core.rmem_max"
	writeMax   = "net.core.wmem_max"
	probing    = "net.ipv4.tcp_mtu_probing"
	algorithms = "net.ipv4.tcp_available_congestion_control"
)

// The node advertises these limits to the editor. Additional settings are
// opt-in and have no recommended value. Keep the system unit in sync.
var additionalSettings = map[string]struct{ min, max uint32 }{
	"net.core.netdev_budget":             {1, 65536},
	"net.core.netdev_max_backlog":        {1, 1 << 20},
	"net.core.somaxconn":                 {1, 1 << 20},
	"net.ipv4.tcp_fastopen":              {0, 3},
	"net.ipv4.tcp_fin_timeout":           {1, 600},
	"net.ipv4.tcp_keepalive_intvl":       {1, 32767},
	"net.ipv4.tcp_keepalive_probes":      {1, 127},
	"net.ipv4.tcp_keepalive_time":        {1, 32767},
	"net.ipv4.tcp_max_syn_backlog":       {1, 1 << 20},
	"net.ipv4.tcp_moderate_rcvbuf":       {0, 1},
	"net.ipv4.tcp_notsent_lowat":         {1, math.MaxUint32},
	"net.ipv4.tcp_slow_start_after_idle": {0, 1},
	"net.ipv4.tcp_window_scaling":        {0, 1},
	"net.ipv4.udp_rmem_min":              {4096, 16 << 20},
}

var keys = append([]string{congestion, qdisc, tcpRead, tcpWrite, readMax, writeMax, probing},
	slices.Sorted(maps.Keys(additionalSettings))...)

// Only the fixed fields below cross the boundary into the kernel. The keys
// in an incoming request are never interpreted as paths.
type kernel interface {
	read(key string) (string, error)
	writable(key string) error
	write(key, value string) error
}

type setting struct {
	Baseline string `json:"baseline"`
	Value    string `json:"value"`
}

type change struct {
	Key    string `json:"key"`
	Before string `json:"before"`
	After  string `json:"after"`
}

func policyValues(p *nodeapi.KernelPolicy) (map[string]string, error) {
	result := map[string]string{}
	for key, value := range p.Additional {
		if _, ok := additionalSettings[key]; !ok {
			return nil, errors.New("unsupported additional kernel parameter")
		}
		result[key] = value
	}
	if p.CongestionControl != nil {
		result[congestion] = *p.CongestionControl
	}
	if p.DefaultQdisc != nil {
		result[qdisc] = *p.DefaultQdisc
	}
	for key, field := range map[string]*uint32{tcpRead: p.TcpRmemMax, tcpWrite: p.TcpWmemMax, readMax: p.RmemMax, writeMax: p.WmemMax, probing: p.MtuProbing} {
		if field != nil {
			result[key] = strconv.FormatUint(uint64(*field), 10)
		}
	}
	return result, nil
}

func maxValue(raw string) string {
	_, last, ok := strings.Cut(raw, " ")
	if !ok {
		return raw
	}
	_, last, _ = strings.Cut(last, " ")
	return last
}

func (m *Manager) parameter(key string) *nodeapi.KernelParameter {
	field := &nodeapi.KernelParameter{Key: key}
	if limits, ok := additionalSettings[key]; ok {
		field.Minimum, field.Maximum = &limits.min, &limits.max
	}
	if old, ok := m.state.Managed[key]; ok {
		field.Baseline = old.Baseline
		field.Managed = maxValue(old.Value)
		field.Conflict = old.Baseline == ""
	}
	current, err := m.sys.read(key)
	if err != nil || current == "" {
		field.Unavailable = "missing"
		return field
	}
	field.Current = current
	field.Conflict = field.Conflict || field.Managed != "" && current != m.state.Managed[key].Value
	switch key {
	case congestion:
		values, err := m.sys.read(algorithms)
		if err != nil || values == "" {
			field.Unavailable = "missing"
			return field
		}
		field.Choices = strings.Fields(values)
		if slices.Contains(field.Choices, "bbr") {
			field.Recommended = "bbr"
		}
	case qdisc:
		field.Choices = []string{"fq", "fq_codel"}
		field.Recommended = "fq"
	case probing:
		field.Choices = []string{"0", "1", "2"}
		field.Recommended = current
		if current == "0" {
			field.Recommended = "1"
		}
	case tcpRead, tcpWrite, readMax, writeMax:
		limit := 16 << 20
		if key == tcpRead || key == tcpWrite {
			limit = 32 << 20
		}
		high, err := strconv.Atoi(maxValue(current))
		if err != nil || high < 1 {
			field.Unavailable = "invalid"
			return field
		}
		if high <= 256<<20 {
			field.Recommended = strconv.Itoa(max(limit, high))
		}
	}
	if m.unavailable != "" {
		field.Unavailable = m.unavailable
	} else if err := m.sys.writable(key); err != nil {
		field.Unavailable = "read_only"
	}
	return field
}

// target preserves the kernel's TCP minimum and default even on a host
// whose defaults differ from those on the machine used to create a policy.
func target(field *nodeapi.KernelParameter, value string) (string, error) {
	invalid := fmt.Errorf("%s: invalid value", field.Key)
	switch field.Key {
	case congestion, qdisc, probing:
		if !slices.Contains(field.Choices, value) {
			return "", invalid
		}
		return value, nil
	case tcpRead, tcpWrite, readMax, writeMax:
		n, err := strconv.Atoi(value)
		if err != nil || n < 4096 || n > 256<<20 {
			return "", invalid
		}
		if field.Key == readMax || field.Key == writeMax {
			return value, nil
		}
		parts := strings.Fields(field.Current)
		if len(parts) != 3 {
			return "", invalid
		}
		minimum, err1 := strconv.Atoi(parts[0])
		normal, err2 := strconv.Atoi(parts[1])
		if err1 != nil || err2 != nil || minimum < 0 || minimum > normal || normal > n {
			return "", invalid
		}
		return strings.Join([]string{parts[0], parts[1], value}, " "), nil
	}
	if limits, ok := additionalSettings[field.Key]; ok {
		n, err := strconv.ParseUint(value, 10, 32)
		if err == nil && n >= uint64(limits.min) && n <= uint64(limits.max) && strconv.FormatUint(n, 10) == value {
			return value, nil
		}
	}
	return "", invalid
}

func (m *Manager) kernelPlan(values map[string]string) (map[string]setting, []*nodeapi.KernelChange, error) {
	next := make(map[string]setting)
	var changes []*nodeapi.KernelChange
	for _, key := range keys {
		value, want := values[key]
		old, owned := m.state.Managed[key]
		if !want && !owned {
			continue
		}
		field := m.parameter(key)
		if field.Unavailable != "" && (want || old.Baseline != "") {
			return nil, nil, fmt.Errorf("%s: %s", key, field.Unavailable)
		}
		after := old.Baseline
		if want {
			var err error
			after, err = target(field, value)
			if err != nil {
				return nil, nil, err
			}
			baseline := old.Baseline
			if baseline == "" {
				baseline = field.Current
			}
			next[key] = setting{Baseline: baseline, Value: after}
			if owned && old.Value == after && !field.Conflict {
				continue
			}
		} else if field.Conflict {
			// A local administrator already took control. Release the field
			// without reverting that change.
			after = field.Current
		}
		changes = append(changes, &nodeapi.KernelChange{Key: key, Before: field.Current, After: after, Release: !want})
	}
	return next, changes, nil
}

func (m *Manager) applyKernel(id string, next map[string]setting, changes []*nodeapi.KernelChange) error {
	s := m.state
	s.LastID = id
	s.Result = "applying"
	for _, c := range changes {
		if c.Release && c.Before == c.After {
			continue
		}
		// Only journal entries we are about to attempt. A later entry may
		// have changed independently when a previous write fails.
		step := change{Key: c.Key, Before: c.Before, After: c.After}
		s.Journal = append(s.Journal, step)
		if err := m.save(s); err != nil {
			return errors.Join(err, m.rollbackKernel())
		}
		if err := m.replace(step); err != nil {
			return errors.Join(err, m.rollbackKernel())
		}
	}
	s.Managed = next
	s.Journal = nil
	s.Result = "applied"
	if err := m.save(s); err != nil {
		return errors.Join(err, m.rollbackKernel())
	}
	m.warning = ""
	return nil
}

func (m *Manager) replace(c change) error {
	current, err := m.sys.read(c.Key)
	if err != nil {
		return err
	}
	if current != c.Before {
		return fmt.Errorf("%s changed after preview", c.Key)
	}
	if current == c.After {
		return nil
	}
	if err := m.sys.write(c.Key, c.After); err != nil {
		return fmt.Errorf("%s: %w", c.Key, err)
	}
	actual, err := m.sys.read(c.Key)
	if err != nil {
		return err
	}
	if actual != c.After {
		return fmt.Errorf("%s: unexpected kernel value", c.Key)
	}
	return nil
}

// Roll back only an observed write. Preserve a newer manual change and
// retain the journal when recovery could not be completed.
func (m *Manager) rollbackKernel() error {
	var failures error
	for i := len(m.state.Journal) - 1; i >= 0; i-- {
		c := m.state.Journal[i]
		current, err := m.sys.read(c.Key)
		if err == nil && current != c.Before {
			err = m.replace(change{Key: c.Key, Before: c.After, After: c.Before})
		}
		failures = errors.Join(failures, err)
	}
	s := m.state
	s.Result = "rolled_back"
	if failures != nil {
		s.Result = "conflict"
	} else {
		s.Journal = nil
	}
	return errors.Join(failures, m.save(s))
}

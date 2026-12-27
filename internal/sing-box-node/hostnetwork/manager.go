// SPDX-License-Identifier: GPL-3.0-or-later

// Package hostnetwork manages the local host only. Callers serialize all
// operations with the node runtime, including expiry and crash recovery.
package hostnetwork

import (
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"slices"
	"time"

	"google.golang.org/protobuf/proto"
	"google.golang.org/protobuf/types/known/timestamppb"

	"github.com/rehuony/sing-box-panel/internal/atomicfile"
	"github.com/rehuony/sing-box-panel/internal/jsonstrict"
	"github.com/rehuony/sing-box-panel/internal/nodeapi"
)

const (
	previewLifetime = 2 * time.Minute
	trialLifetime   = time.Minute
	stateFile       = "host-network.json"
)

var (
	ErrStale     = errors.New("host network preview expired or the host changed; preview again")
	ErrPending   = errors.New("confirm or revert the host network trial first")
	ErrUnchanged = errors.New("the host network settings are unchanged")
)

// Only confirmed settings survive a restart. A pending marker is recorded
// before switching the child and removed after a successful confirmation.
type state struct {
	Network *reservation       `json:"network,omitempty"`
	Boot    string             `json:"boot"`
	Managed map[string]setting `json:"managed,omitempty"`
	Journal []change           `json:"journal,omitempty"`
	Tun     bool               `json:"tun,omitempty"`
	Pending bool               `json:"pending,omitempty"`
	LastID  string             `json:"last_id,omitempty"`
	Result  string             `json:"result,omitempty"`
}

type proposal struct {
	plan        *nodeapi.HostNetworkPlan
	owner       string
	fingerprint string
	values      map[string]string
}

type Manager struct {
	path        string
	sys         kernel
	state       state
	unavailable string
	legacy      bool
	device      func() string
	release     func() error
	now         func() time.Time
	proposal    *proposal
	trial       *proposal
	warning     string
}

// Open is called after taking the node's process lease and before recovering
// any core. The per-namespace lease is independent of the data directory.
func Open(dataDir string) (*Manager, error) {
	m, boot := platform(false)
	m.path = filepath.Join(dataDir, stateFile)
	m.now = time.Now
	if err := m.load(boot); err != nil {
		return nil, errors.Join(err, m.Close())
	}
	return m, nil
}

func (m *Manager) Close() error {
	if m.release != nil {
		return m.release()
	}
	return nil
}

func (m *Manager) readState(boot string) error {
	m.state = state{Boot: boot}
	info, err := os.Lstat(m.path)
	if errors.Is(err, os.ErrNotExist) {
		return nil
	}
	if err != nil {
		return err
	}
	if !info.Mode().IsRegular() || info.Mode().Perm()&0077 != 0 {
		return errors.New("host network state is not private")
	}
	data, err := os.ReadFile(m.path)
	if err != nil {
		return err
	}
	var s state
	if err := jsonstrict.Decode(data, 64<<10, &s); err != nil {
		return fmt.Errorf("read host network state: %w", err)
	}
	for key := range s.Managed {
		if !slices.Contains(keys, key) {
			return errors.New("invalid managed setting")
		}
	}
	for _, c := range s.Journal {
		if !slices.Contains(keys, c.Key) {
			return errors.New("invalid kernel journal")
		}
	}
	m.state = s
	return nil
}

func (m *Manager) load(boot string) error {
	if err := m.readState(boot); err != nil {
		return err
	}
	s := m.state
	if s.Pending {
		s.Pending = false
		s.Result = "rolled_back"
		if err := m.save(s); err != nil {
			return err
		}
	}
	if m.unavailable != "" {
		return nil
	}
	if s.Boot != boot {
		// A new boot or network namespace has its own defaults and object
		// IDs. Keep the desired limits, but relinquish all prior ownership
		// before attempting any writes, including on a failed reapply.
		s.Boot, s.Network, s.Journal = boot, nil, nil
		for key, item := range s.Managed {
			s.Managed[key] = setting{Value: maxValue(item.Value)}
		}
		if err := m.save(s); err != nil {
			return err
		}
	}
	if len(m.state.Journal) > 0 {
		if err := m.rollbackKernel(); err != nil {
			m.warning = err.Error()
			return nil
		}
	}
	// All fields in a policy are committed together. A policy without
	// baselines could not be applied on this boot yet. Retry on startup.
	values := make(map[string]string)
	for key, item := range m.state.Managed {
		if item.Baseline != "" {
			return nil
		}
		values[key] = item.Value
	}
	if len(values) == 0 {
		return nil
	}
	next, changes, err := m.kernelPlan(values)
	if err == nil {
		err = m.applyKernel(s.LastID, next, changes)
	}
	if err != nil {
		m.warning = err.Error()
		if len(m.state.Journal) == 0 {
			failed := m.state
			failed.Result = "failed"
			if saveErr := m.save(failed); saveErr != nil {
				return errors.Join(err, saveErr)
			}
		}
	}
	return nil
}

func (m *Manager) save(s state) error {
	data, err := json.Marshal(s)
	if err != nil {
		return err
	}
	if err := atomicfile.Write(m.path, data, 0600, atomicfile.Options{}); err != nil {
		return err
	}
	m.state = s
	return nil
}

func (m *Manager) Tun() bool {
	if m.trial != nil {
		return m.trial.plan.GetTun()
	}
	return m.state.Tun
}

func (m *Manager) Pending() bool { return m.trial != nil }
func (m *Manager) Due(owner string) bool {
	return m.trial != nil && (m.trial.owner != owner || !m.now().Before(m.trial.plan.ExpiresAt.AsTime()))
}

func (m *Manager) Status() *nodeapi.HostNetworkStatus {
	result := &nodeapi.HostNetworkStatus{
		TunEnabled: m.Tun(), TunActive: m.Active(), TunUnavailable: m.unavailable, LegacySysctl: m.legacy, Warning: m.warning,
		LastPlanId: m.state.LastID, LastResult: m.state.Result,
	}
	if result.TunUnavailable == "" {
		result.TunUnavailable = m.device()
	}
	if m.trial != nil {
		result.Pending = proto.CloneOf(m.trial.plan)
	}
	for _, key := range keys {
		result.Parameters = append(result.Parameters, m.parameter(key))
	}
	return result
}

func (m *Manager) Preview(owner, fingerprint string, request *nodeapi.PreviewHostNetwork) (*nodeapi.HostNetworkPlan, error) {
	if owner == "" {
		return nil, ErrStale
	}
	if m.trial != nil {
		return nil, ErrPending
	}
	if m.unavailable != "" {
		return nil, errors.New(m.unavailable)
	}
	if len(m.state.Journal) > 0 {
		return nil, errors.New("kernel recovery incomplete")
	}
	id := [16]byte{}
	if _, err := rand.Read(id[:]); err != nil {
		return nil, err
	}
	p := &proposal{owner: owner, fingerprint: fingerprint, plan: &nodeapi.HostNetworkPlan{Id: hex.EncodeToString(id[:]), ExpiresAt: timestamppb.New(m.now().Add(previewLifetime))}}
	switch desired := request.GetDesired().(type) {
	case *nodeapi.PreviewHostNetwork_Tun:
		if desired.Tun == m.state.Tun {
			return nil, ErrUnchanged
		}
		if reason := m.device(); desired.Tun && reason != "" {
			return nil, errors.New(reason)
		}
		p.plan.Tun = proto.Bool(desired.Tun)
	case *nodeapi.PreviewHostNetwork_Kernel:
		if desired.Kernel == nil {
			return nil, ErrStale
		}
		values, err := policyValues(desired.Kernel)
		if err != nil {
			return nil, err
		}
		_, changes, err := m.kernelPlan(values)
		if err != nil {
			return nil, err
		}
		if len(changes) == 0 {
			return nil, ErrUnchanged
		}
		p.values, p.plan.Changes = values, changes
	default:
		return nil, ErrStale
	}
	m.proposal = p
	return proto.CloneOf(p.plan), nil
}

// Apply writes a kernel transaction or arms the rollback marker for a TUN
// trial. Only a matching, still-current plan can start either operation.
func (m *Manager) Apply(owner, fingerprint, id string) error {
	if m.trial != nil {
		return ErrPending
	}
	p := m.proposal
	if p == nil || p.owner != owner || p.plan.Id != id || p.fingerprint != fingerprint || !m.now().Before(p.plan.ExpiresAt.AsTime()) {
		return ErrStale
	}
	m.proposal = nil
	if p.plan.Tun != nil {
		if reason := m.device(); p.plan.GetTun() && reason != "" {
			return errors.New(reason)
		}
		s := m.state
		s.Pending, s.LastID, s.Result = true, id, "pending"
		if err := m.save(s); err != nil {
			return err
		}
		p.plan.ExpiresAt = timestamppb.New(m.now().Add(trialLifetime))
		m.trial = p
		return nil
	}
	next, changes, err := m.kernelPlan(p.values)
	if err != nil {
		return err
	}
	if !slices.EqualFunc(changes, p.plan.Changes, func(a, b *nodeapi.KernelChange) bool { return proto.Equal(a, b) }) {
		return ErrStale
	}
	return m.applyKernel(id, next, changes)
}

func (m *Manager) Resolve(owner, id string, confirm bool) error {
	if m.trial == nil || id != m.trial.plan.Id || (confirm && m.Due(owner)) {
		return ErrStale
	}
	s := m.state
	s.Pending = false
	s.Result = "rolled_back"
	if confirm {
		s.Tun = m.Tun()
		s.Result = "confirmed"
	}
	if err := m.save(s); err != nil {
		return err
	}
	m.trial = nil
	return nil
}

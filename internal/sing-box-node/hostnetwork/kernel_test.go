// SPDX-License-Identifier: GPL-3.0-or-later

package hostnetwork

import (
	"errors"
	"os"
	"path/filepath"
	"reflect"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/rehuony/sing-box-panel/internal/nodeapi"
	"google.golang.org/protobuf/proto"
)

type fixtureKernel struct {
	values     map[string]string
	writes     []string
	fail       string
	beforeFail func()
}

func (k *fixtureKernel) read(key string) (string, error) { return k.values[key], nil }
func (k *fixtureKernel) writable(string) error           { return nil }
func (k *fixtureKernel) write(key, value string) error {
	if k.fail == key {
		if k.beforeFail != nil {
			k.beforeFail()
		}
		return errors.New("denied")
	}
	k.writes = append(k.writes, key)
	k.values[key] = value
	return nil
}

func fixture(t *testing.T) (*Manager, *fixtureKernel) {
	t.Helper()
	k := &fixtureKernel{values: map[string]string{
		algorithms: "reno cubic bbr", congestion: "cubic", qdisc: "fq_codel", tcpRead: "4096 131072 6291456", tcpWrite: "4096 16384 67108864",
		readMax: "212992", writeMax: "212992", probing: "2",
	}}
	m := &Manager{sys: k, device: func() string { return "" }, now: time.Now, path: filepath.Join(t.TempDir(), stateFile)}
	if err := m.load("A"); err != nil {
		t.Fatal(err)
	}
	return m, k
}

func kernelRequest(p *nodeapi.KernelPolicy) *nodeapi.PreviewHostNetwork {
	return &nodeapi.PreviewHostNetwork{Desired: &nodeapi.PreviewHostNetwork_Kernel{Kernel: p}}
}
func apply(t *testing.T, m *Manager, p *nodeapi.KernelPolicy) {
	t.Helper()
	plan, err := m.Preview("panel", "bundle", kernelRequest(p))
	if err != nil {
		t.Fatal(err)
	}
	if err = m.Apply("panel", "bundle", plan.Id); err != nil {
		t.Fatal(err)
	}
	if err = m.Apply("panel", "bundle", plan.Id); !errors.Is(err, ErrStale) {
		t.Fatalf("replay: %v", err)
	}
}

func TestPolicyPreservesBaselineAndManualChanges(t *testing.T) {
	m, k := fixture(t)
	fields := m.Status().Parameters
	if fields[0].Recommended != "bbr" || fields[2].Recommended != "33554432" || fields[3].Recommended != "67108864" || fields[6].Recommended != "2" {
		t.Fatal(fields)
	}
	if _, err := os.Stat(m.path); !os.IsNotExist(err) || len(k.writes) != 0 {
		t.Fatal("read changed host")
	}
	apply(t, m, &nodeapi.KernelPolicy{CongestionControl: proto.String("bbr"), TcpRmemMax: proto.Uint32(32 << 20)})
	if k.values[tcpRead] != "4096 131072 33554432" {
		t.Fatal(k.values)
	}
	apply(t, m, &nodeapi.KernelPolicy{CongestionControl: proto.String("bbr"), TcpRmemMax: proto.Uint32(64 << 20)})
	k.values[congestion] = "reno"
	if err := m.load("A"); err != nil || !m.parameter(congestion).Conflict {
		t.Fatal("manual change lost", err)
	}
	apply(t, m, &nodeapi.KernelPolicy{})
	if k.values[tcpRead] != "4096 131072 6291456" || k.values[congestion] != "reno" || len(m.state.Managed) != 0 {
		t.Fatal(k.values)
	}
}

func TestKernelPreviewPreconditionsAndBounds(t *testing.T) {
	m, k := fixture(t)
	for _, p := range []*nodeapi.KernelPolicy{
		{CongestionControl: proto.String("unknown")}, {DefaultQdisc: proto.String("unavailable")},
		{TcpRmemMax: proto.Uint32(4096)}, {WmemMax: proto.Uint32(1 << 31)}, {MtuProbing: proto.Uint32(3)},
	} {
		if _, err := m.Preview("panel", "", kernelRequest(p)); err == nil {
			t.Fatal(p)
		}
	}
	plan, err := m.Preview("panel", "bundle", kernelRequest(&nodeapi.KernelPolicy{DefaultQdisc: proto.String("fq")}))
	if err != nil {
		t.Fatal(err)
	}
	if !errors.Is(m.Apply("other", "bundle", plan.Id), ErrStale) || !errors.Is(m.Apply("panel", "changed", plan.Id), ErrStale) {
		t.Fatal("unbound preview")
	}
	k.values[qdisc] = "changed"
	if !errors.Is(m.Apply("panel", "bundle", plan.Id), ErrStale) || len(k.writes) != 0 {
		t.Fatal("stale preview wrote settings")
	}
}

func TestAdditionalSettingsApplyReadBackAndReload(t *testing.T) {
	m, k := fixture(t)
	const key = "net.ipv4.tcp_keepalive_time"
	k.values[key] = "7200"
	field := m.parameter(key)
	if field.GetMinimum() != 1 || field.GetMaximum() < 7200 || field.Recommended != "" {
		t.Fatal(field)
	}
	apply(t, m, &nodeapi.KernelPolicy{
		MtuProbing: proto.Uint32(0), Additional: map[string]string{key: "60"},
	})
	if k.values[probing] != "0" || k.values[key] != "60" || m.parameter(key).Managed != "60" {
		t.Fatal(k.values, m.parameter(key))
	}
	k.values[key] = "1800"
	if err := m.load("B"); err != nil || k.values[key] != "60" || m.parameter(key).Baseline != "1800" {
		t.Fatal(err, m.parameter(key))
	}
	apply(t, m, &nodeapi.KernelPolicy{})
	if k.values[key] != "1800" {
		t.Fatal(k.values)
	}
}

func TestInvalidAdditionalSettingsCannotReleaseExistingPolicy(t *testing.T) {
	m, k := fixture(t)
	apply(t, m, &nodeapi.KernelPolicy{DefaultQdisc: proto.String("fq")})
	const key = "net.core.somaxconn"
	k.values[key] = "4096"
	for _, fields := range []map[string]string{
		{"kernel.hostname": "1"}, {"net.core../other": "2"}, {readMax: "8388608"},
		{key: "0"}, {key: "4294967296"}, {key: "4\n5"}, {key: "4096; echo"}, {key: ""},
		{"net.ipv4.tcp_fastopen": "1"}, // not present on this host
	} {
		if _, err := m.Preview("panel", "bundle", kernelRequest(&nodeapi.KernelPolicy{Additional: fields})); err == nil {
			t.Fatal("accepted", fields)
		}
	}
	if len(k.writes) != 1 || k.values[qdisc] != "fq" {
		t.Fatal(k.writes, k.values)
	}
}

func TestKernelPermissionsMatchSystemUnit(t *testing.T) {
	data, err := os.ReadFile("../systemd/templates/system/sing-box-node.service")
	if err != nil {
		t.Fatal(err)
	}
	var got, want []string
	for line := range strings.SplitSeq(string(data), "\n") {
		if paths, ok := strings.CutPrefix(line, "ReadWritePaths="); ok {
			for path := range strings.FieldsSeq(paths) {
				if strings.Contains(path, "/proc/") {
					got = append(got, path)
				}
			}
		}
	}
	for _, key := range keys {
		want = append(want, "-/proc/sys/"+strings.ReplaceAll(key, ".", "/"))
	}
	slices.Sort(got)
	slices.Sort(want)
	if !slices.Equal(got, want) {
		t.Fatalf("system unit writable parameters = %v, want %v", got, want)
	}
}

func TestKernelFailureReversesOnlyOurWrites(t *testing.T) {
	for _, manual := range []bool{false, true} {
		m, k := fixture(t)
		k.fail = tcpRead
		if manual {
			k.beforeFail = func() { k.values[congestion] = "reno" }
		}
		plan, err := m.Preview("panel", "", kernelRequest(&nodeapi.KernelPolicy{
			DefaultQdisc: proto.String("fq"), CongestionControl: proto.String("bbr"), TcpRmemMax: proto.Uint32(32 << 20),
		}))
		if err != nil {
			t.Fatal(err)
		}
		err = m.Apply("panel", "", plan.Id)
		if err == nil || k.values[qdisc] != "fq_codel" {
			t.Fatal(k.values, err)
		}
		if manual {
			if k.values[congestion] != "reno" || m.state.Result != "conflict" {
				t.Fatal(k.values, m.state)
			}
		} else if !reflect.DeepEqual(k.writes, []string{congestion, qdisc, qdisc, congestion}) || len(m.state.Journal) != 0 {
			t.Fatal(k.writes, m.state)
		}
	}
}

func TestRecoveryAfterInterruptionAndReboot(t *testing.T) {
	m, k := fixture(t)
	s := m.state
	s.Journal = []change{{Key: qdisc, Before: "fq_codel", After: "fq"}}
	if err := m.save(s); err != nil {
		t.Fatal(err)
	}
	k.values[qdisc] = "fq"
	if err := m.load("A"); err != nil || k.values[qdisc] != "fq_codel" {
		t.Fatal(k.values, err)
	}
	apply(t, m, &nodeapi.KernelPolicy{TcpWmemMax: proto.Uint32(32 << 20)})
	k.values[tcpWrite] = "4096 32768 8388608"
	if err := m.load("B"); err != nil || k.values[tcpWrite] != "4096 32768 33554432" {
		t.Fatal(k.values, err)
	}
	apply(t, m, &nodeapi.KernelPolicy{})
	if k.values[tcpWrite] != "4096 32768 8388608" {
		t.Fatal("old boot baseline restored")
	}
}

func TestFailedBootPolicyNeverOwnsPreviousKernelOrNetwork(t *testing.T) {
	m, k := fixture(t)
	apply(t, m, &nodeapi.KernelPolicy{CongestionControl: proto.String("bbr"), DefaultQdisc: proto.String("fq")})
	s := m.state
	s.Network = &reservation{Handle: 42}
	if err := m.save(s); err != nil {
		t.Fatal(err)
	}

	// This boot already uses fq, but no longer offers bbr. The old
	// baseline must not be restored even though the current qdisc matches.
	k.values[algorithms], k.values[congestion] = "reno cubic", "reno"
	if err := m.load("B"); err != nil || m.state.Network != nil || m.warning == "" || !m.parameter(qdisc).Conflict {
		t.Fatal(err, m.state, m.warning)
	}
	if err := m.restoreKernel(); err != nil || k.values[qdisc] != "fq" {
		t.Fatal("restored a previous boot", err, k.values)
	}
	k.values[algorithms] = "reno cubic bbr"
	if err := m.load("B"); err != nil || m.warning != "" || k.values[congestion] != "bbr" {
		t.Fatal(err, k.values, m.warning)
	}
	apply(t, m, &nodeapi.KernelPolicy{})
	if k.values[congestion] != "reno" || k.values[qdisc] != "fq" {
		t.Fatal(k.values)
	}
}

func TestReleaseMissingParameterAfterReboot(t *testing.T) {
	m, k := fixture(t)
	apply(t, m, &nodeapi.KernelPolicy{DefaultQdisc: proto.String("fq")})
	delete(k.values, qdisc)
	if err := m.load("B"); err != nil || m.parameter(qdisc).Unavailable != "missing" {
		t.Fatal(err, m.parameter(qdisc))
	}
	k.writes = nil
	apply(t, m, &nodeapi.KernelPolicy{})
	if len(k.writes) != 0 || m.parameter(qdisc).Managed != "" {
		t.Fatal(k.writes, m.state)
	}
}

func TestTunTrialMustBeConfirmedByTheSamePairing(t *testing.T) {
	m, _ := fixture(t)
	now := time.Now()
	m.now = func() time.Time { return now }
	trial := func() string {
		p, err := m.Preview("alice", "bundle", &nodeapi.PreviewHostNetwork{Desired: &nodeapi.PreviewHostNetwork_Tun{Tun: true}})
		if err != nil {
			t.Fatal(err)
		}
		if err = m.Apply("alice", "bundle", p.Id); err != nil {
			t.Fatal(err)
		}
		if !m.Tun() || !m.Pending() || m.Due("alice") || !m.Due("bob") {
			t.Fatal(m.Status())
		}
		if m.Resolve("bob", p.Id, true) == nil {
			t.Fatal("new enrollment confirmed old change")
		}
		return p.Id
	}
	id := trial()
	now = now.Add(trialLifetime)
	if !m.Due("alice") || m.Resolve("alice", id, true) == nil {
		t.Fatal("late confirmation")
	}
	m.trial = nil // simulate process exit
	if err := m.load("A"); err != nil || m.Tun() || m.state.Result != "rolled_back" {
		t.Fatal(m.Status(), err)
	}
	if err := m.Resolve("alice", trial(), true); err != nil {
		t.Fatal(err)
	}
	if err := m.load("A"); err != nil || !m.Tun() || m.Pending() {
		t.Fatal(m.Status(), err)
	}
}

func TestLocalReleaseSkipsUnownedChanges(t *testing.T) {
	m, k := fixture(t)
	apply(t, m, &nodeapi.KernelPolicy{DefaultQdisc: proto.String("fq"), RmemMax: proto.Uint32(16 << 20)})
	k.values[qdisc] = "manual"
	if err := m.restoreKernel(); err != nil || k.values[qdisc] != "manual" || k.values[readMax] != "212992" {
		t.Fatal(k.values, err)
	}
}

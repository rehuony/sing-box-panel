// SPDX-License-Identifier: GPL-3.0-or-later

package hostnetwork

import (
	"errors"
	"fmt"
	"net"
	"os"
	"slices"
	"strings"
	"syscall"

	"golang.org/x/sys/unix"
)

type procKernel struct{}

func kernelPath(key string) string { return "/proc/sys/" + strings.ReplaceAll(key, ".", "/") }

func (procKernel) read(key string) (string, error) {
	if !slices.Contains(keys, key) && key != algorithms {
		return "", errors.New("unknown kernel parameter")
	}
	data, err := os.ReadFile(kernelPath(key))
	if err != nil {
		return "", err
	}
	return strings.Join(strings.Fields(string(data)), " "), nil
}

func (procKernel) writable(key string) error {
	if !slices.Contains(keys, key) {
		return errors.New("unknown kernel parameter")
	}
	return unix.Access(kernelPath(key), unix.W_OK)
}

func (k procKernel) write(key, value string) error {
	if err := k.writable(key); err != nil {
		return err
	}
	file, err := os.OpenFile(kernelPath(key), os.O_WRONLY|unix.O_NOFOLLOW, 0)
	if err != nil {
		return err
	}
	_, err = file.WriteString(value + "\n")
	return errors.Join(err, file.Close())
}

func platform(local bool) (*Manager, string) {
	_, err := os.Lstat("/etc/sysctl.d/90-sing-box-node.conf")
	m := &Manager{sys: procKernel{}, legacy: err == nil, device: deviceProblem}
	if os.Geteuid() != 0 || !local && os.Getenv("SING_BOX_SYSTEMD_SCOPE") != "system" {
		m.unavailable = "system_service_required"
		return m, ""
	}
	boot, err := os.ReadFile("/proc/sys/kernel/random/boot_id")
	if err != nil || len(boot) == 0 {
		m.unavailable = "boot_unknown"
		return m, ""
	}
	var ns unix.Stat_t
	if err := unix.Stat("/proc/self/ns/net", &ns); err != nil {
		m.unavailable = "namespace_unknown"
		return m, ""
	}
	// An abstract, unconnected socket reserves a name in this network
	// namespace. No files, listening socket or cross-host endpoint.
	fd, err := unix.Socket(unix.AF_UNIX, unix.SOCK_DGRAM|unix.SOCK_CLOEXEC, 0)
	if err != nil {
		m.unavailable = "namespace_unknown"
		return m, ""
	}
	if err = unix.Bind(fd, &unix.SockaddrUnix{Name: "@sing-box-node.host-network"}); err != nil {
		_ = unix.Close(fd)
		m.unavailable = "namespace_busy"
		return m, ""
	}
	m.release = func() error { return unix.Close(fd) }
	return m, fmt.Sprintf("%s/%d", strings.TrimSpace(string(boot)), ns.Ino)
}

func deviceProblem() string {
	if tool("ip") == "" || tool("nft") == "" {
		return "routing_tools_required"
	}
	hdr := unix.CapUserHeader{Version: unix.LINUX_CAPABILITY_VERSION_3}
	data := [2]unix.CapUserData{}
	if err := unix.Capget(&hdr, &data[0]); err != nil || data[0].Effective&(1<<unix.CAP_NET_ADMIN) == 0 {
		return "net_admin_required"
	}
	if err := unix.Access("/dev/net/tun", unix.R_OK|unix.W_OK); err != nil {
		return "tun_missing"
	}
	return ""
}

// Mark only the agent's own management and measurement sockets. Excluding
// UID 0 would also bypass the topology for the administrator's CLI.
func MarkDirect(fd int) error {
	if os.Getenv("SING_BOX_SYSTEMD_SCOPE") != "system" {
		return nil
	}
	if _, err := net.InterfaceByName(Interface); err != nil {
		return nil
	}
	return unix.SetsockoptInt(fd, unix.SOL_SOCKET, unix.SO_MARK, outputMark)
}

func directSocket(_, _ string, raw syscall.RawConn) error {
	var markErr error
	err := raw.Control(func(fd uintptr) { markErr = MarkDirect(int(fd)) })
	return errors.Join(err, markErr)
}

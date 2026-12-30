# Host networking

Open a paired node, then **Settings → Host network**. A new installation leaves the
host's routes and kernel settings alone. Routing host traffic and tuning the kernel
are independent changes. Apply and check one at a time.

## Before you start

- Use the [Linux system service](systemd.md#system-service) on the node. Older
  installations may need a [one-time service refresh](systemd.md#upgrading-an-existing-installation).
  Update the panel first and the node second. Both need node protocol 1.6.
- Enroll only with a trusted panel. An administrator can install and run a core
  with the node service's privileges, change the host's network and affect other
  applications. Keep a second administrative connection or a provider console
  available when changing routes.
- One system node manages a network namespace at a time. Containers may lack
  the required device, capabilities or writable settings. User services and
  foreground processes can still serve ordinary proxies.
- The panel reads live state from an online node. Offline it can show the last
  report with its time. It never queues host changes for a later connection.

## Route local traffic

Start sing-box 1.13.19 or later with an applied configuration. The node needs
`/dev/net/tun`, `CAP_NET_ADMIN`, `ip` from iproute2, and `nft` from nftables.
The installer does not install packages or load kernel modules.
The managed TUN uses both IPv4 and IPv6. New interfaces must allow IPv6
(`net.ipv6.conf.default.disable_ipv6=0`). The preflight refuses a disabled
or unavailable IPv6 stack before replacing the running process. A public
IPv6 address is optional. Ordinary IPv4 node links can operate without TUN.
The agent uses dedicated routing marks for control sockets, DNS and peer
checks. Other processes sharing this network namespace, including a
co-located panel, can follow the host routing policy.

1. Enable **Route host traffic**. The node checks the interface, marks, routes
   and nftables, builds a temporary configuration and asks the installed core
   to check it. Resolve conflicts with another VPN or transparent proxy first.
2. Choose **Apply and test**. The node restarts the running core with the
   applied configuration. Existing connections may break. The node checks its
   interface and routing policy and authenticates a fresh management connection.
3. Test a new connection from the host, including a new remote administration
   session. Check a destination routed through a known exit and a direct
   destination. Choose **Keep settings** within 60 seconds or **Revert now**.
   The node reverts locally if the timer expires, including when the panel is
   offline. An interrupted trial reverts at the next node startup.

The TUN inbound `sbp:host-tun` joins the node's generated routing matchers,
including group policy and its fallback. The client subscription rules are
separate. A node without a generated rule uses its applied sing-box routing.
A rule limited to a manually named inbound keeps that scope. Changing shared
rules or the topology can affect hosts already using TUN. The panel names
affected hosts before saving those changes.

Local public traffic includes ordinary users and root terminals. Loopback,
private LAN, link-local, carrier-grade NAT and multicast destinations are
excluded. The overlay targets local output and leaves transit traffic alone.
The node marks its management and measurement connections, including their DNS
lookups, to bypass the overlay. Public DNS on port 53 entering the TUN is
routed to the core's DNS handler. No resolver file is installed. The overlay
does not edit the manual configuration, activate a draft, change an existing
listener or add a subscription node.

The node reserves `sbp-tun0`, `172.31.255.1/30`, `fdfe:dcba:9876::1/126`,
routing table `20223`, priorities `1`, `28600–28610` and `32770`, and the
`inet sing-box` nftables table. The managed marks are `0x53425001` through
`0x53425003`. Do not configure competing routing marks or force an outbound
interface while using TUN. Transparent inbounds (`tun`, `tproxy` and `redirect`)
are reserved for this feature even when it is off.

Stopping the core releases the managed routes. A confirmed preference remains
for the next start. Turning TUN off while running also uses a trial. Turning
it off on a stopped core clears the preference immediately.

## Kernel settings

The editor shows one `name = value` per line. Active lines are managed by
the node. A leading `#` shows the current system value as an example. Remove
the `#` to manage that setting, or add a line with its full name. To release
a setting, comment out or remove the line. Press `Ctrl+/` or `Cmd+/` to toggle
`#` on the current or selected lines. **Format kernel settings** puts one space
on each side of `=` in active and commented settings. Editing preserves your
spacing and you can undo formatting in one step. **Copy kernel settings** copies
the current text, including comments and unsaved edits. The node stores only
the active settings.

```ini
# net.ipv4.tcp_congestion_control = cubic
net.core.somaxconn = 8192
```

**Use recommended** works even if the draft contains errors. It replaces values
for settings with recommendations and keeps other lines. Correct any remaining
errors to enable **Save** and preview the changes. Review the exact before and
after values, then choose **Apply**.
These settings are shared with other applications. Measure throughput, loss,
latency and memory usage for your own workloads before keeping a change.

| Setting | Available values and recommendation |
| --- | --- |
| `net.ipv4.tcp_congestion_control` | Algorithms advertised by this kernel. Recommend `bbr` only when present. |
| `net.core.default_qdisc` | `fq` or `fq_codel`. Recommend `fq`. The kernel may reject an unavailable scheduler. |
| `net.ipv4.tcp_rmem`, `net.ipv4.tcp_wmem` | Change only the maximum. Keep the host's minimum and default. Recommend at least 32 MiB. |
| `net.core.rmem_max`, `net.core.wmem_max` | Socket buffer limits. Recommend at least 16 MiB. |
| `net.ipv4.tcp_mtu_probing` | 0, 1 or 2. Recommend 1 when disabled and preserve an enabled mode. |

The editor, preview and API use bytes. The four buffer limits above range
from 4096 to 268435456 and must be at least the TCP default where applicable.
For example, in `net.ipv4.tcp_rmem = 4096 131072 33554432`, the first two
values must match this host. Recommendations never lower an existing buffer limit.

The node also reports the following optional numeric settings. These are
the node's accepted ranges. Availability and writability depend on the
host and its [installed service unit](systemd.md#upgrading-an-existing-installation).
None are enabled by **Use recommended**.

| Setting | Accepted values |
| --- | --- |
| `net.core.netdev_budget` | 1–65536 |
| `net.core.netdev_max_backlog`, `net.core.somaxconn`, `net.ipv4.tcp_max_syn_backlog` | 1–1048576 |
| `net.ipv4.tcp_fastopen` | 0–3 |
| `net.ipv4.tcp_fin_timeout` | 1–600 |
| `net.ipv4.tcp_keepalive_intvl`, `net.ipv4.tcp_keepalive_time` | 1–32767 |
| `net.ipv4.tcp_keepalive_probes` | 1–127 |
| `net.ipv4.tcp_moderate_rcvbuf`, `net.ipv4.tcp_slow_start_after_idle`, `net.ipv4.tcp_window_scaling` | 0 or 1 |
| `net.ipv4.tcp_notsent_lowat` | 1–4294967295 |
| `net.ipv4.udp_rmem_min` | 4096–16777216 |

See the Linux [IP](https://docs.kernel.org/networking/ip-sysctl.html) and
[network core](https://docs.kernel.org/admin-guide/sysctl/net.html) references
for the effect of each setting. Unknown, duplicate and invalid lines block
the whole draft. On apply the node writes each changed value directly to its
approved entry in `/proc/sys`, reads it back and returns fresh readings to the
panel. This needs no core restart. If a write fails the node attempts to
restore earlier values and reports conflicts with local edits.

**Reset all to system values** prepares a draft that releases every field.
After you save and confirm, the node restores the
values recorded before management on this boot. If a local administrator has
since changed one, the node leaves that value in place. After reboot the
node reads new baselines before reapplying the confirmed policy. It writes
no `sysctl.d` file. If `/etc/sysctl.d/90-sing-box-node.conf` exists from an
older installer, its values may form part of the baseline. Review that file
locally. Neither installation nor cleanup removes it.

## Local recovery

On the node host the following commands stop the proxy, disable TUN, release
the managed kernel settings and restart the node. They do not require a working
panel connection. A custom installation must pass the matching `--config`.

```sh
sudo sing-box-node service stop --scope=system
sudo sing-box-node system reset-network
sudo sing-box-node service start --scope=system
```

The node stores the confirmed policy, current boot and network namespace,
rollback journal and managed network identifiers in a private
`<data_dir>/host-network.json`. Keep it in place until recovery succeeds.
Reset refuses a running node. If another program has changed the managed
rules, inspect the reported conflict locally before retrying. Never flush
unrelated nftables tables or policy rules. Removing the system unit releases
the managed network before dropping the unit. It retains settings and data.

## Panel API

All operations use the authenticated node resource
`/api/v1/nodes/{nodeId}/host-network`. The [OpenAPI contract](../api/panel-openapi.yaml)
defines the fields. Every POST requires the session's CSRF token.

| Request | Behavior |
| --- | --- |
| `GET` | Live status or the last reported state if offline. |
| `POST /preview` | Send exactly one change, such as `{"tun":true}` or `{"kernel":{"mtu_probing":1}}`. A kernel policy replaces the complete selection. Omitted keys follow the system and `{"kernel":{}}` releases all. |
| `POST /apply` | Send `{"plan_id":"…"}` from the preview within two minutes. The node rechecks pairing, runtime generation and requested changes. |
| `POST /confirm`, `POST /cancel` | Send the pending plan ID to keep or revert a TUN trial. A trial has its own expiry. |

The original kernel fields keep their types and units. Use the optional
`additional` map for the exact keys the node reports with `minimum` and
`maximum`, with decimal strings as values. For example,
`{"kernel":{"mtu_probing":1,"additional":{"net.core.somaxconn":"8192"}}}`
manages two parameters and releases any others.

The panel cannot submit shell commands, arbitrary sysctl names, routing table
numbers or filesystem destinations through this interface.

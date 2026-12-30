# systemd packaging

The panel and each node run as separate systemd services. Their
[panel](../internal/sing-box-panel/systemd/templates) and
[node](../internal/sing-box-node/systemd/templates) unit templates are
packaging inputs. CI validates generated units with `systemd-analyze verify`.

Both `sing-box-panel service` and `sing-box-node service` provide the same `install`,
`uninstall`, `status`, `start`, `stop` and `restart` commands. Both
share the implementation in `internal/systemd`. The old `systemd` CLI group has no alias. Each service's state is its
settings file, named by `--config` in the unit's `ExecStart`, and the settings
select its data directory: the panel's database, or the node's enrollment,
`node.db` and installed cores. Those commands are Linux-only
and never invoke a shell. Every systemd scope is reported in command output;
`--scope=auto` resolves to `system` for root and to `user` otherwise.

Every service unit sets `SING_BOX_SYSTEMD_SCOPE` to its scope, `system` or
`user`, so the service knows how it is supervised when it updates itself.
Both services' units invoke `server start --config PATH` in the foreground and
set a marker of their own, `SING_BOX_PANEL_SUPERVISOR=systemd` or
`SING_BOX_NODE_SUPERVISOR=systemd`, to identify the service owner. Manual
terminal runs do not set that marker. They remain stoppable through
`server stop` even when the terminal inherited a generic systemd invocation
environment; the service itself is stopped through `service stop`.

```sh
# System services as root, initially using the default data directories.
sudo /usr/local/bin/sing-box-panel service install --scope=system --now
sudo /usr/local/bin/sing-box-node service install --scope=system --now

# Ordinary per-user services. The current executable, state path, and data
# directory are rendered according to each directive's parsing rules.
sing-box-panel service install --scope=user --now
sing-box-node service install --scope=user --now
```

The release installer performs the system installation automatically when
run as root on a host with a running systemd manager. Pass `--binary-only`
to install just the executable. The commands above also work after a manual
binary installation.

System scope uses `/usr/local/bin/NAME`, `/etc/NAME/setting.json` and by
default `/var/lib/NAME`. The CLI installs `/etc/systemd/system/NAME.service`,
reloads systemd, enables the unit and starts it with `--now`. It also retires
installer-marked `NAME-update.path` and `NAME-update.service` units left by
earlier releases. Packages can install `system/NAME.service` in
`/usr/lib/systemd/system` with matching root-owned settings and data paths.
User scope writes the current user's XDG unit.

On first install, save the printed password. An unenrolled node waits for a
code from its [console](panel-node-architecture.md#node-console) or
`sudo sing-box-node enroll --code CODE`.

Before writing files, installation checks required commands, manager access,
permissions, paths, pending migrations and conflicting service files. It creates
missing settings (0600, a hashed random password and, for the panel, the administrator email) and directories (0700), without overwriting
existing configuration or initializing the database. The server creates storage
when it starts. Installation rewrites the files it manages, which carry the
ownership marker below, including files an earlier release wrote with other
arguments; rerunning it after replacing the binary refreshes the unit.
Customize a service with drop-ins, which installation keeps: an edited
generated file is replaced. A file at a managed path without the marker belongs
to someone else and requires `--force`.
Configuration sidecars must be regular files when present; conflicts are rejected
before resource creation. The CLI uses `systemctl` and checks the former
service identity with `getent` when migrating a dedicated installation.
It never runs a package manager. `systemd-analyze` is a test dependency.

When the panel's settings are created, the CLI prints the same aligned URL, email, initial
password and paths as `config init` and `server start`, even if later service
activation fails. Existing settings do not regenerate or redisplay a password.
To recover access to the panel's system service, run:

```sh
sudo /usr/local/bin/sing-box-panel --config /etc/sing-box-panel/setting.json config set auth.password --stdin < ./password.txt
```

Supply a new password containing 12–128 Unicode characters in `password.txt`.
The command updates only its hash without echoing the password in output. It preserves the
file's ownership and private file permissions. No restart or database
access is required; old sessions are rejected at their next authentication check.
For a user service, run the command as that user with its selected `--config` path.

`WorkingDirectory` is a scalar path: quotes and backslashes are literal, while
percent specifiers must be escaped. Execution arguments and path lists use their respective quoted forms. Unrepresentable paths fail preflight.

Installation without `--now` reads and validates only the configured data path;
`--now` also requires valid runtime settings before any installation starts.
Status uses only location fields for its optional settings report. Other
service operations do not load the CLI settings file. Node system uninstall uses
the installed settings to locate and release managed networking.
Start/restart inspect the
installed unit's settings for data relocation and missing resources. Preparation
requires an unambiguous generated unit and never uses the CLI-selected config
in place of the installed one. Start/restart never installs a missing unit. A starting service
validates its own runtime configuration.
Start/restart read the exact managed destinations rather than the full resource
inventory; inaccessible unrelated systemd directories do not block control.
`system df` still reports inspection failures and the partial inventory.

The ownership marker embedded in installed files, `# Managed by NAME system
install.`, remains stable across CLI renames so existing managed units stay
recognizable.

`service uninstall` verifies the loaded state, stops and removes the update
helper units of earlier releases in system scope, stops active services,
then disables the exact scope and removes only files at the built-in
installer's audited destinations. Settings and data are retained.
For a system node, uninstall releases managed networking after stopping the
service and before removing its unit. A recovery error interrupts removal.
Uninstall leaves OS accounts alone. It checks the installed files and
loaded service, including a cached running unit, to avoid removing another
installation. Permission, stop and manager failures are reported along
with any completed removals.

`service status` reports systemd's fragment path, state, and
`NeedDaemonReload`, plus on-disk facts labeled as such: the state path in the
single effective `[Service] ExecStart` line of the unit file on disk (its
`--config`) and the data directory that settings file selects, plus, for the
panel, the database and configuration storage declared by that settings file
as it exists now. The panel CLI's own `--config` path is listed separately. Nonempty drop-ins,
including global `service.d/` ones that some container hosts add to every
service, unreadable units, several effective commands, or
unresolved specifiers leave the unit-file settings path unknown rather than
guessed, a unit edited after loading is flagged stale, and the running
process's settings are never inspected or claimed. A service's events go to its
journal: read them with `journalctl -u <unit>` for a system service or
`journalctl --user-unit <unit>` for a user service, where the unit is
`sing-box-panel` or `sing-box-node`.

## System service

Both services use `User=root`, `Group=root`, `UMask=0077`,
`NoNewPrivileges=true` and `ProtectSystem=strict`. Their main processes
cannot replace the installed executables. Each system unit grants writes
to its own settings and data directories, uses private temporary storage,
and hides the other service's default locations, selected system management
sockets and shadow files. Shared hosts with custom paths should review
these restrictions. The services have the same UID and are not a security
boundary against an untrusted executable.

| Service | Effective scope |
| --- | --- |
| Panel | Empty capability set, private devices, protected kernel settings and no direct access to host TUN. |
| Node | `CAP_NET_ADMIN`, `CAP_NET_RAW` and `CAP_NET_BIND_SERVICE`, a narrow bind for `/dev/net/tun` and individual writable exceptions for supported [kernel settings](host-network.md#kernel-settings). It exposes read-only CPU, memory and load counters for metrics. |

Only enroll with a trusted panel. Core version detection, configuration checks
and execution all run programs with the node's permissions. Use trusted
archives and limit administrative access. With node protocol 1.8 or later,
[read-only inputs](configuration-and-runtime.md#selecting-server-paths) such
as certificates can use absolute paths visible to the node service. The unit
still hides home directories with `ProtectHome=true` and uses a private
`/tmp`. A foreground process run as root lacks the unit's protections.

### Upgrading an existing installation

Application updates can cross major versions. Review the release notes,
back up settings and data, and update the panel before its nodes. A Web
update replaces the executable and restarts the existing unit. It cannot
change the unit's service user, capabilities or writable kernel settings.
Refresh the system unit to grant `CAP_NET_BIND_SERVICE` on existing nodes
that need privileged listening ports. User units remain unprivileged. For a release
changing that identity or adding writable settings to the node unit,
rerun the root installer or run the following commands once with the new
binary on the corresponding hosts.

```sh
# Panel host
sudo sing-box-panel service install --scope=system
sudo sing-box-panel service restart --scope=system

# Each node host
sudo sing-box-node service install --scope=system
sudo sing-box-node service restart --scope=system
```

Installation verifies the previous managed unit, settings location, working
directory and dedicated account. It stops the previous service, verifies
the account is idle and checks the known settings and data before transferring
their ownership to root. Links outside the data tree, hard-linked regular
files, unsafe modes, shared identities and unexpected owners block migration.
Fix the reported conflict locally. `--force` does not override these checks.

Only marked legacy sysusers and tmpfiles declarations are retired. Existing
accounts are retained so unrelated resources keep their owner. Database,
enrollment, password and core state stay on disk. After migration, inspect
`service status` and verify that the node reconnects. Before the next
validation or start, move any writable resources and directories served as
static files into `<data_dir>/runtime/resources` and update their paths.
Nodes on protocol 1.6 and 1.7 also require read-only inputs there.

## Node host network settings

Use [Host networking](host-network.md) to review the prerequisites,
the reversible TUN trial, kernel policy and local recovery. New installations
leave traffic and kernel values unchanged. The node owns this policy locally
and the panel sends requests through its authenticated pairing.

## Updates

A system service runs with `ProtectSystem=strict`, so
it cannot replace its own executable in `/usr/local/bin`. Its unit installs the
release for it, with no other unit:

```ini
ExecStartPre=-+/usr/local/bin/sing-box-panel update --apply-staged --data-dir /var/lib/sing-box-panel
SuccessExitStatus=75
RestartForceExitStatus=75
```

The service downloads and verifies a release itself, stages it in
`updates/VERSION/` (the binary for its platform, `SHA256SUMS` and
`SHA256SUMS.sig`), writes `updates/request`, holding only the version, and
stops the way a stop does with exit status 75. systemd counts that status as
success and starts the service again after `RestartSec`. Before the service
starts, the install step runs `sing-box-node update --apply-staged --data-dir
DIR` or `sing-box-panel update --apply-staged --data-dir DIR`, with the data
directory written into the unit at installation, never read from the service's
settings. Without a request it ends at once.

The `+` runs the step as root and outside the unit's sandbox, since it writes
the executable's directory; the `-` lets the service start whatever the step's
outcome. The step treats the contents of the data directory as untrusted.

- It removes the request before any work, so a failed attempt does not run again, and accepts its content only as one strict release version, which it compares with the entries of `updates/` and never uses as a path.
- It opens the data directory and everything below it without following a symbolic link, reads only regular files within their size bounds, and copies the staged files into a new directory beside the executable, which only root writes, before reading them.
- It verifies the copies with the release key embedded in the installed binary, which it runs as: the signature over the version and checksums, the binary's checksum, its Go command, module and platform, and a version newer than its own. An equal or older version is refused.
- It installs atomically while it holds a lock on the executable itself. Updates go one way: the replaced binary is not kept, and nothing stays beside the executable but the executable. An install also removes `NAME.previous` and `.NAME.update.lock`, which earlier releases left there, and temporary files an interrupted update left more than an hour ago.
- It writes `updates/result` (version, success or a short failure code, and time) through the directory's descriptor, as a new file renamed into place, mode 0644, so the service that starts next reads the outcome. The panel shows it and records it in its log, and a node reports it in its state report.

A service that starts with `updates/request` still in place has a unit without
the install step, such as one an earlier release wrote: it withdraws the request
and the staged release and records a failed attempt with the code
`install_step_missing`. Rewrite the unit with `service install`.

A user service and a process in the foreground replace their executable
themselves when they may write it; a user service then asks its manager to
restart its unit. The `update` commands replace the executable the same way for
an operator who runs them with write access to it, but restart nothing unless
`sing-box-node update --restart` asks to.

## User service

The static packaging user units expect:

| Service | Binary | State | Data |
| --- | --- | --- | --- |
| Panel | `~/.local/bin/sing-box-panel` | settings `~/.config/sing-box-panel/setting.json` | `~/.local/share/sing-box-panel` |
| Node | `~/.local/bin/sing-box-node` | settings `~/.config/sing-box-node/setting.json` | `~/.local/share/sing-box-node` |

Create and initialize those paths before enabling a unit. The user templates
grant no capability and cannot provide TUN, transparent-proxy, raw-socket, or
privileged-port access. They are intended for ordinary user-owned proxy
listeners.

Both services use restart-on-failure and stop the complete process group. Both
set `NoNewPrivileges`, `UMask=0077` and `RemoveIPC`, may open only Unix, IPv4,
IPv6, and netlink sockets, and filter system calls with
`SystemCallArchitectures`, `RestrictNamespaces`, `RestrictRealtime`,
`RestrictSUIDSGID`, `MemoryDenyWriteExecute` and `LockPersonality`.

The panel's user unit also empties its `CapabilityBoundingSet` and confines the
file system with `ProtectSystem=strict`, `ProtectHome=read-only`, `PrivateTmp`,
`PrivateDevices` and the kernel, clock, hostname and control-group protections;
only the selected settings and data directories are writable. The panel's
system template explicitly permits `/etc/sing-box-panel`.

The node's user unit does not confine the file system or the kernel interfaces,
and its bounding set is not emptied. A user manager applies those settings only
by running the service in a user namespace that maps only its user, and there
`/`, `/home` and every other root-owned directory appear owned by `nobody`. The
node's artifact store requires every ancestor of its data directory to be owned
by root or the node's user and not writable by others, so in that namespace it
refuses to run a core; and outside one, an empty `CapabilityBoundingSet` cannot
be applied and the unit fails to start. The node's user unit therefore keeps
only the settings that apply without a namespace, listed above. A user-scope
node runs with its user's full file access: it, its cores and anything they run
can read and write wherever that user can. Use the system service where the
node must be confined to its data directory.

A unit's command line is written by the release that installed it. When a
binary is replaced, by the installer or by hand, rerun `service install` to
refresh the unit and ownership, then restart the service. Until then
`service status` warns when the installed command line differs from the one
this release writes. Both `service start` and `service restart` then refuse
to start the service and show how to refresh its unit. An older system account or missing install step also requires a refresh. An update keeps the unit and goes one way, so after a release that
changes the command line, rerun `service install`.

After editing the panel's `data_dir`, an explicit `service restart` coordinates a stopped
relocation and refreshes generated working-directory, and sandbox paths.
System services retain `ProtectHome=true`, so data destinations under `/home`,
`/root` or `/run/user` are rejected before stopping the service. Explicit data
and configuration directories under private temporary roots receive narrow bind
mounts; other sandbox restrictions stay enabled. Custom data roots also clear
the default `StateDirectory` declaration so it does not recreate the old root.
Automatic rewriting requires exact generated files and no drop-in overrides.
For customized units, stop the service and explicitly run `service install`,
which replaces an edited generated unit (`--force` is needed only for a file
without the ownership marker), then start it. Installation also performs a pending move, refusing any active owner.

## Verification

Run `go test ./internal/systemd ./internal/sing-box-panel/systemd ./internal/sing-box-node/systemd`
for lifecycle and generated unit checks. On Linux with systemd tooling, run
`TestGeneratedUnitsWithSystemdAnalyze` to verify both system and user units.
Test identity transitions and live routing only on disposable hosts with
isolated network namespaces.

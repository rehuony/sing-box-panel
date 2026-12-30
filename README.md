<div align="center">
  <img src="https://cdn.jsdelivr.net/gh/rehuony/sing-box-panel@main/web/packages/shared/public/favicon.svg" width="128" height="128" alt="sing-box-panel icon">
  <h1>sing-box-panel</h1>
  <p>Manage sing-box on Linux hosts, route traffic between nodes and publish client subscriptions.</p>
  <div>
    <img src="https://img.shields.io/badge/Linux-amd64%20%7C%20arm64-FCC624?logo=linux&logoColor=black" alt="Linux amd64 and arm64">
    <img src="https://img.shields.io/badge/Go-1.26-00ADD8?logo=go&logoColor=white" alt="Go 1.26">
    <img src="https://img.shields.io/badge/pnpm-11.21-F69220?logo=pnpm&logoColor=white" alt="pnpm 11.21">
    <a href="LICENSE"><img src="https://img.shields.io/badge/license-GPL--3.0--or--later-00A9BE" alt="GNU General Public License 3.0 or later"></a>
  </div>
  <div>
    <a href="#features">Features</a> ·
    <a href="#deploy">Deploy</a> ·
    <a href="#uninstall-and-clean-up">Uninstall</a> ·
    <a href="#documentation">Documentation</a> ·
    <a href="https://github.com/rehuony/sing-box-panel/issues">Issues</a>
  </div>
</div>

<br>

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/panel-node-overview-dark.webp">
  <img src="docs/images/panel-node-overview-light.webp" alt="Node overview showing host load, live traffic, active connections and 24 hours of runtime history">
</picture>

Run `sing-box-panel` on one host and `sing-box-node` on each proxy host.
The panel stores configurations, distributes sing-box releases and shows
live readings from the fleet. Each node runs the sing-box version you select
and keeps serving traffic if it loses contact with the panel.

Both services are standalone Go binaries with built-in Web interfaces.
You don't need to install Go, Node.js or a separate database server.

<table>
  <tr>
    <td width="50%">
      <picture>
        <source media="(prefers-color-scheme: dark)" srcset="docs/images/panel-nodes-dark.webp">
        <img src="docs/images/panel-nodes-light.webp" alt="Fleet totals and per-node traffic, connections, resource use and quotas for 12 example nodes">
      </picture>
    </td>
    <td width="50%">
      <picture>
        <source media="(prefers-color-scheme: dark)" srcset="docs/images/node-console-dark.webp">
        <img src="docs/images/node-console-light.webp" alt="Local node console showing the panel connection, running core, host metrics and available commands">
      </picture>
    </td>
  </tr>
  <tr>
    <td align="center">Fleet overview in the panel</td>
    <td align="center">Local console on a node</td>
  </tr>
</table>

## Features

- **Fleet management.** Enroll nodes with one-time codes. Each node opens
  an outbound WebSocket connection to the panel. Start, stop or restart
  sing-box on multiple nodes and follow each result.
- **Core versions and configuration.** Install an exact release or import a
  trusted build. Edit each node's configuration as JSON or in a form for its
  release line, then validate it with that node's sing-box binary.
- **[Node imports](docs/subscriptions-and-observability.md#subscription-sources).**
  Add a subscription URL, paste share links or drop a local file. Preview
  which nodes your filters include or exclude before saving. The panel can
  refresh URL sources on a schedule.
- **[Rule sets](docs/subscriptions-and-observability.md#rules).**
  Combine custom domains and IP ranges with remote lists.
  Find an entry across sets, check its source and see where rules overlap.
  Edit custom rules in place and save each set independently.
- **[Network topology](docs/subscriptions-and-observability.md#node-network).**
  Route traffic through managed nodes, imported exits or policy groups.
  Trace a domain or IP address to see which rule matches at each hop.
- **Client subscriptions.** Preview the saved configuration for sing-box,
  Mihomo or Loon and see which nodes each client omits. Issue a link per key
  with optional expiry and download limits.
- **Monitoring.** Compare traffic and connections across the fleet, set
  per-node quotas and inspect a node's runtime history and core logs.
- **Host networking.** Test host routing through a TUN interface with
  automatic rollback. Review [kernel settings](docs/host-network.md#kernel-settings)
  before applying them to each host.
- **Signed updates.** Upgrade the panel and its nodes from the Web interface
  or the command line. Nodes update to the release running on the panel.

<table>
  <tr>
    <td width="50%">
      <picture>
        <source media="(prefers-color-scheme: dark)" srcset="docs/images/panel-rules-dark.webp">
        <img src="docs/images/panel-rules-light.webp" alt="Rules for AI services with custom entries, remote lists and filters for source and overlap">
      </picture>
    </td>
    <td width="50%">
      <picture>
        <source media="(prefers-color-scheme: dark)" srcset="docs/images/panel-network-dark.webp">
        <img src="docs/images/panel-network-light.webp" alt="Routing topology that blocks ads, keeps local traffic direct and sends developer traffic through Hong Kong and Singapore">
      </picture>
    </td>
  </tr>
  <tr>
    <td align="center">Which traffic matches a rule set</td>
    <td align="center">Where matching traffic goes</td>
  </tr>
</table>

Supported hosts are Linux on amd64 and arm64.

## Deploy

**1. Install the panel** on its host as root and start its service. Installing
the service creates its settings and prints the administrator's email and
password once.

```sh
curl -fsSL https://raw.githubusercontent.com/rehuony/sing-box-panel/main/scripts/installer.sh | sudo bash -s -- --component panel
```

The [installer](scripts/README.md#release-installer) verifies the release
signature and the binary's checksum. On a Linux host with systemd, a root
installation enables and starts the service. Use `--binary-only` to skip service
setup. For existing services see [upgrading](docs/systemd.md#upgrading-an-existing-installation).

**2. Publish it over HTTPS.** The panel listens on `127.0.0.1:3000`. Put a
reverse proxy with a trusted certificate in front of it on the same host, as in
[Behind Nginx](docs/configuration-and-runtime.md#behind-nginx), then set the
public origin so nodes on other hosts can reach it:

```sh
sudo sing-box-panel config set server.external_origin https://panel.example.com
sudo sing-box-panel service restart
```

**3. Add a node.** Choose *Add node* in the panel and copy its command. On the
node's host:

```sh
curl -fsSL https://raw.githubusercontent.com/rehuony/sing-box-panel/main/scripts/installer.sh | sudo bash -s -- --component node
sudo sing-box-node enroll --code sbp2....
```

Only enroll with a trusted panel. Administrators can install executable cores
and manage host networking. Both system services run as root under separate
[systemd restrictions](docs/systemd.md#system-service).

**4. Run sing-box.** In the node's *Cores* tab, install a sing-box version
and select *Enable*. Save and validate your settings in *Configuration*,
then start the core from the node's top bar. To route the host's own traffic
or change kernel settings, open
[Settings → Host network](docs/host-network.md). Both features are opt-in.

**5. Publish subscriptions.** In *Network*, route client traffic to the nodes
you want to publish. Open *Subscriptions* to preview the
[client configuration](docs/subscriptions-and-observability.md#subscription-configuration)
and create a key for each link you want to share.

**6. Update** the panel from its settings and each node from its own, or from
a shell, first on the panel's host and then on each node's:

```sh
sudo sing-box-panel update && sudo sing-box-panel service restart
sudo sing-box-node update --restart
```

Updates can cross major versions. Check the [release notes](https://github.com/rehuony/sing-box-panel/releases)
for breaking changes and any steps to take first. The panel fetches the latest
stable release. Each enrolled node updates to the version its panel runs.
When you update from the Web UI, systemd restarts the updated service
automatically. Updating a node briefly interrupts its traffic.

[Getting started](docs/getting-started.md) covers each step, a regular user's
installation and running from a source build.

## Uninstall and clean up

`cleanup.sh` lists what sing-box-panel and sing-box-node left on a host,
including what earlier releases left behind, and removes it. It changes nothing
until asked:

```sh
# List the installation, leftovers of earlier releases, and what needs attention
curl -fsSL https://raw.githubusercontent.com/rehuony/sing-box-panel/main/scripts/cleanup.sh | sudo bash

# Remove only what earlier releases and interrupted updates left behind
curl -fsSL https://raw.githubusercontent.com/rehuony/sing-box-panel/main/scripts/cleanup.sh | sudo bash -s -- legacy

# Stop and remove the services, binaries, settings and data
curl -fsSL https://raw.githubusercontent.com/rehuony/sing-box-panel/main/scripts/cleanup.sh | sudo bash -s -- purge
```

Add `--component panel` or `--component node` to act on one, `--keep-data` to
keep settings and data through a purge, and `--yes` to skip
the confirmation.
See [scripts](scripts/README.md#cleanup) for what it finds.

## Build from source

Building needs Go 1.26, Node.js 22.12 or newer and Corepack with the pinned
pnpm 11.21.0:

```sh
make deps
make check build
./bin/sing-box-panel server start --config ./setting.json
```

`make build` writes `bin/sing-box-panel` and `bin/sing-box-node` with their Web
interfaces; plain `make` lists every target. See
[Contributing](.github/CONTRIBUTING.md#validation) for focused checks.

## Documentation

| Workflow | Guide |
| --- | --- |
| Install, run and update the panel and nodes | [Getting started](docs/getting-started.md) |
| Use the commands, their output and shell completion | [CLI reference](docs/cli.md) |
| Route host traffic and tune the kernel | [Host networking](docs/host-network.md) |
| Run the services under systemd | [systemd packaging](docs/systemd.md) |
| Install core versions and their release-line capabilities | [Core versions](docs/core-versions.md) |
| Edit, check, apply and restart configuration | [Configuration and runtime](docs/configuration-and-runtime.md) |
| Publish subscriptions and read operational data | [Subscriptions and observability](docs/subscriptions-and-observability.md) |
| Understand the panel and nodes, their protocol and state | [Panel and node architecture](docs/panel-node-architecture.md) |
| Integrate with the API and its security boundary | [HTTP API and security](docs/architecture.md#http-api-and-security) |
| Build, sign, test and publish releases | [Release process](docs/release.md) |

The [documentation index](docs/README.md) also links the contracts and the
component-level references.

## Project map

```text
.github/             Workflows, community templates, code ownership, and signing keys
api/                 HTTP (OpenAPI) and panel–node (protobuf) contracts
cmd/                 The panel and node binaries' main.go files
docs/                Guides, architecture, testing, packaging, release process and README images
internal/            Go packages: sing-box-panel/ and sing-box-node/ per service, shared ones beside them
scripts/             Installation, cleanup, release and local test scripts
tools/               Maintainer commands run through go tool
web/                 pnpm workspace: the panel and node console React applications and their shared package
DESIGN.md            Visual identity, design tokens, and interface rules
```

## Contributing

Read the [contribution guide](.github/CONTRIBUTING.md) before opening an issue or pull
request. Participation is governed by the [Code of Conduct](.github/CODE_OF_CONDUCT.md),
and vulnerabilities must be reported privately according to the
[Security Policy](.github/SECURITY.md).

## License

sing-box-panel is licensed under GPL-3.0-or-later. See the concise
[license summary](LICENSE), the complete [GPLv3 text](COPYING), and the
[third-party notices](THIRD_PARTY_NOTICES).

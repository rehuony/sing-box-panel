# Subscriptions and observability

Public subscription output combines immutable applied runtime state with live,
administrator-managed authorization. Metrics are exposed only when a real
collector sample exists.

## Subscription keys and links

The subscriptions window holds the keys and the one subscription configuration
every key downloads; the rules window holds the rules, and the nodes window the
pool's sources and the nodes they import. A key has a label, an optional
exclusive expiry time, and an optional download limit (1–1,000,000,000).
Authentication uses its SHA-256 digest. Keys also retain their plaintext in a
separate secret table in the protected SQLite database so an authenticated
administrator can explicitly reveal them through
`GET /subscription/tokens/{tokenId}/secret`. This response is `no-store`;
ordinary token metadata, lists, configuration and logs never include it. The
database and its backups therefore contain recoverable subscription credentials.

A key's link is `sub/<key>` under the panel's address. A link without a client
renders for the client its User-Agent names: sing-box and its graphical clients
(`SFA`, `SFI`, `SFM`, `SFT`), Loon, then mihomo, Clash and Stash; any other
User-Agent answers 400. `?client=sing-box`, `mihomo` or `loon` names the client
instead. A key's details show its link for any client or for one, with copy and
a QR code; a row's link action reads the secret and copies the link without
requesting a subscription body or spending quota. Created and rotated keys show
their link once with Done to acknowledge it.

The key list shows each key's name, its state (active, disabled, used up,
expired or revoked), the client and address of its last download, when it was
last used, its expiry and its downloads against its quota; a phone keeps the
name, state and actions. A row opens the key's details; its actions are copy
link, enable/disable and a menu with rotation and deletion, and a revoked key
can only be deleted. The list holds every key in its saved order, without
pagination: a new key joins the end, a rotation's new key takes the rotated
key's place with the revoked key directly after it, and dragging a row saves the
order with `PUT /subscription/token-order`. Its metadata and in-flight list
request survive tab switches, with refreshes after key changes. Leaving the
subscriptions window releases that state. Secret dialog contents are cleared on
close or when leaving the tab.

Any unrevoked key can be rotated, whether enabled, disabled, expired or exhausted.
Rotation replaces its secret while preserving enablement, quota and usage;
expiry is retained unless explicitly replaced through the API. Disabled keys
remain disabled after rotation, and revoked keys cannot be rotated again.
Disabling or deleting a key invalidates future requests, not configurations
already downloaded by a client; revoked keys cannot be re-enabled.

`GET /sub/{token}` delivers the subscription. After rendering succeeds, an
atomic write rechecks enablement, revocation, expiry and remaining quota before
committing a 200 response, so concurrent requests cannot exceed the limit. A 304
response increments the request counter but not downloads; failed validation,
authorization or rendering consumes neither. Accounting describes
server-committed responses: HTTP cannot prove that a remote client received all
bytes after a connection failure. Each response carries `Profile-Update-Interval`
in hours and a `Content-Disposition` naming the file after the configuration's
name. Before any pool node exists the endpoint answers 503.

A download records on its key the client it rendered for and the address it came
from: the connection's peer, or, when the peer is a loopback reverse proxy, the
last `X-Forwarded-For` entry or `X-Real-IP` it forwarded. The address is shown
to the administrator and never used to authorize. No user agent, plaintext key
or response content is recorded.

`GET /sub/{token}/rules/{id}.json` and `.list` serve one rule set's matches for
sing-box and for mihomo and Loon. They authenticate the key like the
subscription but count no download, so a client refreshing its rule sets spends
no quota. Disabled, revoked, expired, exhausted, deleted or unknown keys share
one public not-found response.

### Subscription traffic metadata

Every successful public subscription response, including `304 Not Modified`,
includes an HTTP response header in the following format:

```http
Subscription-Userinfo: upload=123; download=456; total=107374182400; expire=1798761600
```

Fields are separated by a semicolon and a space. `upload` is the recorded
outbound traffic, in bytes, of the nodes whose local inbounds the subscription
delivers, each in its own current period, and `download` is the same for
inbound traffic. Those are the fleet nodes whose inbounds the subscription
carries; a subscription that carries none reports zero. `total` is the sum of those nodes' quotas in bytes, so what a
client shows as left, `total` minus `upload` and `download`, is what the nodes
have left together; it is `0`, which clients read as unlimited, when any of
them has no quota or there is none. `expire` is when the key expires, in Unix
seconds, and is left out for a key that never expires. The counters and quotas
belong to the nodes, so every key that reaches the same nodes sees the same
values. They do not represent individual user usage, subscription file sizes,
or the key's download limit.

Each request reads those nodes' period settings and sums the recorded usage of
each node's current period. When a node reaches its reset day, only its new
period's usage counts; no records means zero. Historical totals remain intact,
and no reset job or running collector is required. Period changes take effect
on the next request.

The header and `GET /api/v1/traffic/status` report the same recorded sing-box
usage even when sampling is stale or stopped. Zero means no recorded usage, not proof that no
traffic occurred. VPS interface totals and unrelated host traffic are not included.
Configuration read or traffic storage failures return `503` instead of fabricated counters. Failed requests
do not consume download quota or expose the traffic header; final authorization
is rechecked before either a `200` or `304` response is committed.

The panel keeps recent renderings by a digest of everything they are rendered
from, so an unchanged subscription renders once for each client however many
keys fetch it, and any change renders anew. Traffic changes leave the subscription body and its ETag unchanged. Conditional
requests still receive refreshed traffic metadata. A period boundary is not an
expiration: `expire` follows only the key, and the header has no refresh-interval
field. Clients display the new usage on their next successful subscription refresh,
so manually refresh an existing subscription to see it immediately.

## Subscription node pool

The pool is the one list of nodes subscriptions publish: every inbound the
fleet's nodes publish and every node a source's filter keeps. It has no manual
nodes, enable switches or hidden flags. Canvas placements and the client's
routing table choose which pool nodes a subscription carries. The nodes
window's imported tab shows the sources' nodes as cards in
the pool's saved order, without pagination; dragging a card saves the new order
and the fleet's nodes keep their places.

A new imported node gets a persistent random `sn_` ID when it enters the pool.
Existing IDs survive upgrades. A provider's key identifies a record within
that source during synchronization. The key is the original name with `#2`,
`#3` and so on for later occurrences. Removing a record and later importing
another with the same key gives it a fresh ID, so old routes cannot silently
attach to it. The local display name plays no part in matching.

An inbound's initial pool ID is `sn_` and a digest of the origin kind, fleet
node ID and inbound key, with a numeric suffix if taken. The key includes the
type, tag and credential identity. A multi-user inbound yields a node per
user, named `tag (user)`.
Synchronization pairs each node its inputs yield with the existing node of the
same origin it continues: the node with the same key and outbound, then one with
the same outbound, then one with the same key. A node therefore keeps its ID
when its provider renames it, when one of two nodes with the same name goes, and
when its address or credential changes; only a node whose key and outbound both
change at once is new. Order, display name, and the groups and lines that name
an imported node all refer to the ID.

A node's display name is the name every subscription publishes it under and the only
field an administrator edits. It is unique in the pool, ignoring case, has at
most 256 bytes and no surrounding spaces, control characters or commas; a taken
name answers 409. A new
node takes its origin name, prefixed with its fleet node's name for an inbound
(`tokyo · vless-in`), with each comma turned into a space and surrounding spaces
removed, and appends ` 2`, ` 3` and so on while the name is taken. A display name
that still follows its origin name, with or without that number, follows the
origin when it renames the node; one an administrator chose stays.
Synchronization also normalizes an existing display name that holds a comma.
Its content is the sing-box outbound its origin yields, stored with the node and
replaced on each synchronization.

### Synchronization

The pool is synchronized in one transaction whenever its inputs change: a fleet node applies a configuration (rollback included), changes its public
host or reported public IP, or is deleted; a source is created, refreshed, given
new content, has its filter changed, or is deleted; and once when the panel starts.
A fleet node's change queues a synchronization that runs apart from the node's
session, the sources due for refresh synchronize once after all of them, and a
synchronization whose inputs are those of the last one returns without reading
any source. Synchronization

1. computes every node the inputs yield and pairs it with the node it continues;
2. deletes the nodes no input continues; the [routing](#node-network) lets them
   go as it is read;
3. replaces the key and content of the nodes that remain, keeping their
   display names, as above, and positions;
4. appends the new nodes to the end of the order in origin order: fleet nodes by
   name, each node's inbounds in configuration order, then sources by creation
   time, each source's nodes in content order.

A removed import that returns later joins the end of the order without
any group or line. A source whose stored content no
longer reads keeps its nodes and records the failure in `last_error`, which a
later synchronization that reads it clears unless a refresh failed since; a
fleet node whose public host is not known keeps its nodes the same way, as
[Fleet inbounds](#fleet-inbounds) describes.

`PUT /subscription/node-order` takes every current ID exactly once. A different
set means the pool was synchronized since it was read and answers 409; the UI
then reloads the pool. Otherwise the last saved order wins.
`GET /subscription/nodes` sends an `ETag` digest of its body, so a client holding
an unchanged list gets `304`.

### Fleet inbounds

Each fleet node contributes the inbounds of the configuration of the bundle it
reports running: the panel finds that revision among the node's revisions,
checks its bytes against the digest the node reported, and converts its inbounds
with the inbound family of the bundle's core version. Draft, failed and unapplied
configuration is never published, and a rollback changes the applied bundle and
therefore the inbounds. A node whose revision the panel no longer holds or whose
digest differs, whose core version has no release line, whose configuration cannot
be read, or that has neither a public host nor a reported public IP contributes
no nodes and adds a diagnostic naming it, and the other nodes publish as usual.
The earlier nodes of a node with a failed revision, digest, core version or
configuration leave the pool with the next synchronization. A missing public
host can come back. The pool keeps the last names, ordering and saved routing
references. A client route that has lost its entry resolves to reject until
the entry recovers. Losing an address or a verified applied revision never
authorizes stripping network rules from a running node. A separate peer
address can keep a relay in service while its client entry is unavailable.

A core version uses the inbound family of its
[release line](core-versions.md#release-lines); a version without a line fails
closed. Each converter publishes only the client-usable
inbound types available in that family and reports stable diagnostics for
server-only or unsupported types. A node's public host, set in its settings, or
else its reported public IP, combines with each inbound `listen_port`. A listener
with no `listen` or a loopback address stays private by default. The node's
**Published ports** field takes `local=published` pairs such as `8443=443`,
separated by commas. An explicit mapping also opts that local port into
publication behind a forwarder. The API accepts `public_ports` keyed by local
port, for example `{"8443":443}`. Omission preserves the map and `{}` clears it.
Set up forwarding and firewall rules on the server separately. A published
endpoint alone provides no evidence of external reachability. The panel
excludes server private keys, ACME configuration and listen-side fields from
the client profile.

| Inbound family | Convertible local inbound types |
| --- | --- |
| `1.13` | `mixed`, `socks`, `http`, `shadowsocks`, `vmess`, `trojan`, `hysteria`, `shadowtls`, `vless`, `tuic`, `hysteria2`, `anytls`, `naive` |
| `1.14` | All family 1.13 types plus `snell` |

In both families, `direct`, `tun`, `redirect`, `tproxy` and `cloudflared` are
explicitly unpublishable. Any other inbound type produces an unsupported-type
diagnostic.

## Subscription sources

A source is either a URL or a file. A URL source is fetched when it is created,
when an administrator refreshes it and, when `refresh_minutes` is not zero, every
that many minutes (15 to 10,080). A file source holds content uploaded or pasted
in the Web UI and changes only when an edit gives it new content, which is
saved with the edit's settings in one write and read with its format and
filter. A source is created only when its first content parses. The panel holds at most
256 sources, each with at most 4 MiB and together 32 MiB of stored content, and
at most 10,000 pool nodes.

A source keeps only the last content that parsed, overwritten by the next, so no
history accumulates in the database. A failed fetch or parse keeps the current
content and nodes and records its code in `last_error`, which the next success
clears; a scheduled source tries again after its interval. Fetches allow at most
4 MiB, 20 seconds and five redirects. DNS and every redirect target are checked
against the SSRF policy. Only public unicast addresses are allowed: loopback,
private, link-local, shared (`100.64.0.0/10`), benchmarking, documentation,
reserved and multicast ranges, and the IPv6 translation prefixes that embed them,
are denied unless `subscription.private_source_cidrs` explicitly allows them.
Core and rule list downloads apply the same address rules. Public subscription
requests never fetch upstream data. A URL the policy refuses answers 422
`subscription_source_url_rejected` and a fetch that fails answers 502
`subscription_source_fetch_failed`, each with the failure's code in
`fields.reason`: `invalid_url`, `address_denied`, `too_many_redirects`,
`body_too_large`, `http_status_<status>` or `request_failed`, the codes
`last_error` records.

In **Add source**, choose **URL** for a subscription that the panel can refresh,
**Paste** to edit share links or configuration text, or **File** to choose or drop
a local file. Paste and File both create file sources. The initial URL field also
accepts a file drop or a direct paste. Pasting content into the empty field opens
Paste unless the text is a single HTTP or HTTPS URL. To import a single HTTP
proxy link, use Paste or choose **Parse as node content** if reading the URL
fails. The dialog asks before replacing a different Paste draft.

Switching methods keeps each input until the dialog closes. The name, format and
filters are shared. Only the selected input is previewed and saved. A blank name
uses the URL host without a leading `sub.`, `subs.`, `subscribe.`, `www.` or `api.`,
the filename without its last extension, or a default name for pasted content.
Suggestions add a number starting at 2 when needed and fit within 128 UTF-8
bytes, including the suffix. A typed name over that limit stays intact for editing.

The preview distinguishes content with no nodes from a filter that excludes
every node. Both can be saved. A read failure offers a format choice or a retry
where applicable. If a replacement file cannot be read, choose another file or
keep the previous content before saving. The dialog locks during a save and
keeps the draft if it fails.

The imported tab's rail lists every source in its saved order, without pagination; a
new source joins the end, and dragging one saves the order with
`PUT /subscription/source-order`. The order is for display only: the pool still
appends new nodes by the sources' creation time. Each of the source and key
order requests takes every current ID of its list exactly once and answers 204
without changing any item's `updated_at`; a different set means the list changed
since it was read and answers 409 `subscription_sources_changed` or
`subscription_tokens_changed`, and the UI then reloads the list.

Each source has a filter of name rules. Plain text matches a case-insensitive
substring of a node's name in the source; text wrapped in slashes is an RE2
regular expression, which matches in time linear in its input. A nonempty
include list keeps only matching nodes, and the exclude list then removes
matching ones. A refused rule answers 422 `subscription_source_invalid` whose
fields map the rule's path, such as `filter.include[1]`, to its code. Only kept
nodes enter the pool. A changed filter applies to the stored content at once.
`POST /subscription/sources/preview` shows which nodes the filter keeps. Editing
a URL previews the new address, but the pool keeps the current content until
the next successful refresh. A format change also applies on refresh or when
file content is replaced. For URL sources, the save notification offers
**Refresh now** for these edits. Saving alone does not request a refresh.

Sources and node display names use their `updated_at` timestamp as
their version: RFC 3339 with nanoseconds, strictly increasing for each record.
Changing or deleting one sends it quoted in `If-Match`, and a stale value answers
412. A source's timestamp changes only with an edit, which may carry a file
source's new content, so a refresh never invalidates an edit in progress.

### Parsing

Parsing is strict. The content must parse as a whole, and every node the filter
keeps must convert to a sing-box outbound; otherwise the change fails, names the
node's location, such as `proxies[7]` or `line 12`, and nothing is saved:
the request answers 422 `subscription_source_unreadable` with that code,
location, name and reason. A node
that cannot convert can be excluded by the filter, since filtering reads only
names and protocols. Entries that are not nodes are not part of the content's
node list: sing-box `direct`, `block`, `dns`, `selector`, `urltest`, `tor` and `bridge`
outbounds and endpoints other than WireGuard, and Mihomo groups, rules and
providers.

| Format | Accepted content |
| --- | --- |
| `sing-box` | A configuration's `outbounds` and `endpoints`, an outbound array, or one outbound |
| `mihomo` | A configuration's `proxies`, or a proxy list; `proxy-providers` are not fetched |
| `share-links` | One link per line, plaintext or Base64: `ss`, `socks`/`socks5`, `http`/`https`, `vmess`, `vless`, `trojan`, `hysteria`, `hy2`/`hysteria2`, `tuic` and `anytls` |

With the format `auto`, Base64-wrapped content is decoded first, then each
format scores the content and the highest score reads it; a source can name its
format instead: `sing-box`, `mihomo`, or a protocol share links convert to
(`shadowsocks`, `socks`, `http`, `vmess`, `vless`, `trojan`, `hysteria`,
`hysteria2`, `tuic` or `anytls`), whose content must hold only that protocol's
links. Share links of several protocols are read with `auto`; the content
format of any share links is `share-links`. A share link without a name is named by its sing-box type, server and port,
such as `hysteria2 example.com:443`. Each format is one parser registered with its name, its scoring and its
reading into named nodes, and share links register one converter per scheme, so
a new format or scheme is added without changing the rest of the pipeline.

The pool, the rules and token state take effect immediately. The public
handler reads them and the stored nodes in one consistent SQLite read.

## Rules

Rule sets name traffic; where it goes is the [network's routing](#node-network).
A rule set has a name, unique ignoring case, an icon key and its lines. A line
is a whole domain (`domain`), a domain and its subdomains (`domain_suffix`), a
word in the domain (`domain_keyword`), an address range (`ip_cidr`, a single
address taking `/32` or `/128`), or a remote list (`list`). A list is
`geosite:<name>` or `geoip:<name>`, which the panel downloads from the MetaCubeX
rule data, or an http(s) link to a list in classic rule lines, domain-per-line
text, a sing-box source rule set or a mihomo rule provider. The panel holds at
most 256 rule sets, 5,000 lines in one set and 20,000 in all, and 64 distinct
lists.

`GET /rules` reads the sets in the order they are kept, which carries no
matching meaning, with each remote list's state: when it was last fetched and
attempted, how many matches it holds and the code of its last failure.
`PUT /rules` replaces the whole list at the version it was read, given in
`If-Match`; a stale version answers 412. A refused line answers 422 with the
line's path, such as `sets[0].lines[3].value`, and its code; a duplicate line or
name and a list over the limits are refused the same way. A set saved without
an ID takes a new one, and IDs never change. A set the save drops leaves the
routing's lines.

The panel downloads each list once a day, retries a failed one after an hour,
and downloads a list a save names for the first time at once, three at a time.
A list holds at most 16 MiB and 500,000 matches. A list that fails keeps its last
good matches. `POST /rules/lists/refresh` downloads the named lists, or every
one, now and answers their state. `GET /rules/lists/entries?source=` answers a
list's matches as last read, compressed when the browser accepts it.

Save a new list in an unused set first. Wait for a successful download before
routing traffic to it or adding it to a live set. A new reference without
usable content fails with `rule_list_unavailable`. A public rule endpoint
returns 503 while a required list is missing. Node plans preserve the working
configuration. The panel checks the combined configuration against the 2 MiB
limit, including inline rules and the applied manual base. An oversized
refresh keeps the previous download and records `network_configuration_too_large`.
For sing-box 1.13.19 and 1.14.0 the rendered remote rule sets use
`download_detour: direct` so a fresh installation can download its first set.

`GET /rules/match?target=` answers the sets whose lines, lists included, match a
domain or an address, each with its first matching line.

The rules window shows each set with its entry count. Dragging a set saves
the order of the saved sets immediately. A failed or conflicting reorder
returns to the saved order and keeps local edits. Refresh at the foot of the rail
updates every saved set’s subscriptions, regardless of which set is open.
Sets that share a list download it once. Refresh in Sources updates one list.

Adding from the library saves the selected sets together and opens the last
one. The panel downloads new lists automatically and shows their entries as
they arrive. Other drafts stay local. If saving fails, the library stays open
with the available selections intact.

Switching sets keeps the selected view and clears filters. In Entries and
Sources, choose Add rules in the top bar to add rules or subscription references.

Entries shows Type, Entry, Overlap and Source for every set. Search beside the
tabs and use the Type and Source headings to narrow the list when several
choices exist. Select Overlap to see shared or repeated entries. When other
sets cover different entries, the same heading lets you choose a specific
set. The Entry heading shows the number of matches and the Entries tab keeps
the total. Each row keeps its source visible after filtering. Follow an
overlap to the matching or covering entry in another set, or a subscription
name to its row in Sources.
Downloaded entries are read-only. To edit a custom rule value, double-click it or
choose the pencil. Enter or leaving the field keeps a valid change in the
current draft, preserving its type and position. Escape cancels the edit.

Sources counts all configured subscriptions, including pending downloads, and
counts custom rules as one source when present. Pick a source to see its entries
or clear the filter to see them all. The empty Custom rules row opens Add rules.
Entries and Sources both accept custom rules and subscription references in
one batch. Rule definition summarises the two counts and edits only the custom
rules and references. It shows line numbers and highlights classic, mihomo and
domain-per-line input. An unreadable line stays marked until fixed or reverted.
Searching across sets highlights a matching entry. Show route opens the set
on the network topology.

Save and Revert changes apply only to the open set, including its name, icon
and source order. Blank sets, text imports and duplicates stay local until saved.
Delete opens a confirmation dialog naming the set and any affected TUN hosts.
Cancel keeps the current draft. Confirming deletes a saved set immediately or
discards a new draft locally. The panel builds each write from the saved list
and its version, keeping other sets’ drafts separate. A stale write keeps the
draft and reloads the list. Review the set before saving or confirming deletion again.

## Subscription configuration

All keys share one subscription configuration. The name sets the download
filename. The panel suggests a refresh interval of 1, 3, 6, 12, 24, 48 or 72
hours in the `Profile-Update-Interval` response header. The client decides
when to refresh. Direct DNS can use AliDNS, DNSPod, Cloudflare, Google or the
device's resolver. Separate switches send local and private addresses direct
and block STUN requests. Upgrading keeps the saved choices and their version.
`GET` and `PUT /subscription/profile` read and replace it at its version, as the
rules are.

A subscription includes destinations in the client's table and the manual
inbounds, imported exits and client groups placed on the saved canvas. Each
manual entry publishes only its own credentials. An imported exit brings along
the nodes of its source it dials through. A policy group keeps its name, mode
and member order. A placement alone adds no rule and leaves the default route
unchanged. Preview and download use the same saved selection.

Placing a host or a group of hosts alone publishes no credentials. Existing
client routes to a whole host or host group still publish all eligible
inbounds of each targeted host. A standalone host with several inbounds
becomes a fastest-first group named after that host. To restrict publication,
replace the whole-host destination with the desired inbound or client group.
In both cases traffic arriving on a host follows its own routing table.

Lines of a set without a remote list are written
into the configuration; a set with one is a rule set the client downloads from
the panel under the key, so the client keeps it current without the panel
re-rendering. STUN blocking leads, then the local addresses, the table's lines
in order and the rest of the traffic; lines after the last one that goes
elsewhere than the rest are left out. Without a table for the client, everything
goes direct.

The Configuration tab previews the saved file for each client. Use the outline
to jump to a section, including routing rules. The toolbar has icons for
Find (Ctrl or Cmd + F), Wrap lines, Fold all, Unfold all and Copy.
While the page is open, switching clients preserves the position, selection
and folds for each unchanged file.
Search and line wrapping carry across clients. The warning beside the client
opens a list of omitted nodes grouped by reason.
`GET /subscription/preview?client=` renders the file with the placeholder key
`KEY` and spends no quota. The Subscription settings dialog marks changed
fields and enables Save when there are changes. Saving refreshes the preview.
Clients receive the changes on their next download.

## Node network

A managed node can relay after it reports an applied configuration whose
revision and digest match the panel and has a usable peer address. A minimal
`{}` base can receive inter-node traffic. It does not publish a client proxy.
A manual client entry needs a published proxy inbound and a client address.
Other managed nodes connect to the host's dedicated network listener. Imported
nodes are terminal exits and work even without a managed node.

The client, each eligible fleet node outside
a group and each group of fleet nodes has a table: lines tried top to bottom,
each sending the traffic its rule sets match to one place, and where the rest
goes. A place is `direct`, which leaves where the traffic is by that place's own
routing, `reject`, a fleet node, a manual entry, an imported node or a policy
group. A group holds up to 64 members. A `fleet` group holds relay hosts that
share its table. An `imported` group can mix manual entries and imported exits.
Only the client can target a manual entry or a group containing one. A group
takes the member chosen in the client and the first one at a node (`select`)
or the fastest (`urltest`). Both modes accept `direct`. Only `select` accepts
`reject`. These actions can occur once per group and in multiple groups.
A unit without a table sends everything direct, so a fleet node
without one is an exit, and with no routing at all clients go direct. The
routing holds at most 64 groups and 512 tables of 64 lines each.

`GET /routing` reads the effective routing. `PUT /routing` replaces it at its
version. The optional `nodes` array holds the IDs of explicitly placed
top-level hosts, manual entries, imported exits and groups. A placed group
carries its members, so their IDs stay out of `nodes`. Omission keeps the
original table-only publication behavior. Each new reference must exist.
A table goes to one place once and
names a set once. A node belongs to one group of its kind. No table
may send traffic back to its unit through others, which answers 422 with
`routing_loop`. Tables that send everything direct are dropped. A set or node
that is gone lets the routing go of it as it is read: a member leaves its group,
a group without members and a table whose unit is gone go, and traffic for a
place that is gone is rejected. This includes a missing default destination.
If the last exit disappears, a key can still download the resulting rejection
policy. A fresh panel with an empty pool and no such policy still returns 503.

When resolving the saved document hides references, the editor also gets
`unresolved` with the original placements, groups and tables, missing node and rule set IDs,
and nodes whose host or applied revision cannot currently be verified. The
editor preserves existing routes to temporarily unavailable nodes while the
runtime continues to reject traffic to unavailable exits. A cleanup save
includes the missing IDs in `cleanup`. The panel verifies them again in the
write transaction. A recovered ID returns 409 even if the routing version
has stayed the same.

### Inter-node connections

The first incoming edge reserves a receiver and its credentials in the same
transaction as the routing change. Reading the network creates nothing.
Removing the last edge stops the listener after application and removes its
sender credentials. The receiver keeps its settings for later use.

Choose the protocol under **Node settings → Node network** on the receiver.
All its senders use that protocol. Neither option needs a site certificate
or a renewal job on the node. Keep certificate verification enabled for the
agent's HTTPS connection to the panel. Client-facing proxy inbounds have
their own authentication requirements.

| Protocol | Required connectivity | Authentication |
| --- | --- | --- |
| VLESS + REALITY with `xtls-rprx-vision` (default) | TCP to the listener. The receiver needs DNS and TCP 443 to the handshake site, initially `www.microsoft.com`. | Receiver key pair, short ID and a separate VLESS UUID per sender. |
| Shadowsocks 2022 with `2022-blake3-aes-128-gcm` | TCP and UDP on the same port. No external handshake site. | Server key and an independent user key for each sender. |

The initial port is selected from 20000–59999, excluding the node's manual
listeners. **Peer host** overrides the node's published host or reported IP
for inter-node connections only. **Peer port** overrides the listening port
when the provider or NAT maps it. Blank fields follow the node and listener.
Only allow the required senders through the firewall. Test both address
families that the configured DNS names advertise.

`PUT /network/inbounds/{nodeId}` requires `port` and, for REALITY, `server_name`.
Shadowsocks does not use the handshake site. Optional fields include
`protocol` (`vless` or `shadowsocks`), `advertised_host` and `advertised_port`.
An empty host or zero port clears the corresponding override. Set
`rotate_peer` to a sender ID to renew just that credential, or `rotate` to
`true` to replace all receiver and sender credentials. Switching protocol
also replaces them. Network responses never carry the secrets. Upgrades
preserve the previous listener and REALITY keys and temporarily accept the
old UUID while authorized senders still report it. Removing a sender or
rotating credentials revokes this compatibility identity. Revocation reaches
the running receiver when its new revision takes effect. Protect historical
bundles and backups because they contain credentials.

A listening port change with the same handshake site and credentials keeps
the old port while senders still report a different peer port. Both ports
enforce the current rules and authorization. `retiring_port` identifies the
old port during the transition. Wait for all senders to switch or return to
the previous port before moving again. Offline senders can prolong the
transition. A fixed externally mapped port requires a coordinated forwarding
change. Protocol, site and key changes may interrupt forwarding until both
ends update. Every core restart can interrupt established connections.

### Applying the network

The panel adds the listener, peer and imported outbounds, inline rule sets
and ordered rules to the applied manual base. Managed rules apply to the
node's supported local proxy inbounds (including loopback), the network
listener and an enabled host TUN. A direct match follows the existing manual
routing. When a base has no default outbound the panel preserves implicit
direct routing ahead of generated exits. With several DNS servers, set
`route.default_domain_resolver` explicitly to control domain dials. Otherwise
the panel annotates generated dials using a suitable tagged DNS server. It
refuses a required resolver it cannot select. Tags beginning with `sbp:` are
reserved. The file's `effective_revision_id` describes the next manual start
or restart.

Imported exits use their source detours. WireGuard nodes cannot serve as
imported node-to-node exits. New unresolvable targets are rejected. A saved
destination with no usable member resolves to reject. Links can report
`address_unavailable`, `protocol_unsupported` or `detour_unavailable`.

Routing, referenced rules, refreshed lists, pool and link changes queue a
plan. One pass shares its routing snapshot and expanded rule sets. The panel
applies changed revisions to running cores, receivers first, at most four
operations at once. It checks the actual running bundle even for an unchanged
receiver. A failed, paused, offline or stopped receiver blocks dependent
senders. Independent branches can proceed. The sender checks both TCP and
UDP through the candidate core before replacing its running process.
Unpublished manual edits stay in the editor. A client-only change that
leaves the node configuration unchanged requires no restart.

`GET /network` returns `eligible_nodes` for relays, `client_entries` for direct
client targets, `paused_nodes` for rollback holds and `restart_required` for
manual drafts. `syncing` and `sync_failed` describe the last pass and queued
work. `pending` maps node IDs to reasons.

| State | Action |
| --- | --- |
| `offline`, `stopped`, `dependency` | Reconnect or start the affected receiver first. Stopped cores stay stopped. |
| `paused` | Review the rollback and resume under Node settings or use `POST /network/resume/{nodeId}`. |
| `upgrade_required` | Update the agent to node protocol 1.7. |
| `address_unavailable`, `network_resolver_required` | Check addresses, applied revision and DNS. |
| `rule_list_unavailable`, `network_configuration_too_large` | Download missing lists or reduce the combined rules. |
| `port_unavailable`, `probe_failed` | Check port ownership, binding privileges, network paths and the selected protocol. |
| `failed` | Inspect the operation log and actual running bundle. |

The panel retries failures with a delay of 15 seconds up to two minutes.
Saving establishes desired state. Confirm the running revision, test a
client entry from its actual network and verify direct, forwarded and
rejected destinations before relying on the deployment.

An upgrade turns the configuration's former entries into the client's table:
sets clients sent direct or blocked keep doing so, and the rest goes to the
entry, or to a group named `Entry` of every entry, picked as the configuration
picked them. The entries' table sends the sets that named a node out of it and
the rest where the rest went; backups and exceptions are dropped.

### Topology

The React Flow canvas opens on saved cards and routes arranged by hop from
the client. With no routes, traffic goes direct. The node library lists
**On canvas** cards above **Available** items. Each section folds independently
and counts matching cards, excluding headings. A policy group occupies one
row with its member count and mode. Search for a member to find its group,
then locate the group to inspect its members. Pressing a host or source row
only expands or collapses its children. Clearing search restores the previous
folds. Press Enter in search to focus the first matching action.
Direct, reject and new group actions sit below the search. On a phone the
library opens on demand.

Drag a row onto the canvas or select the plus at its right edge. A host
and each of its manual inbounds can be placed independently. The added card
moves to **On canvas** with a locate button that opens its panel. If a host
is already placed or grouped, its name still heads its remaining available
inbounds. Unavailable cards stay locatable until removed. The panel shows how applying
the draft affects the subscription and client routing. Removing a card
also removes its connections and can be undone. The library
header shows sync progress and pending work. Open it to see why a change
has not applied and locate any affected card or group on the sheet. Card
positions stay in the Network window across map and topology switches. Place
a client entry to include it in the subscription after applying changes.
Moving a card changes only its position.

Drag from a card's output to a destination, or tap the output and then the
destination. Choose a rule set or the rest of the traffic to finish the line.
Each source has its own direct and reject exits. Sets going to the same
destination share a line. Above the line, a label shows the first set's icon and name, a count
of additional sets, and a separate suffix when other traffic also uses that
destination. Select the label to see every set. Each incoming line has its own arrow. Drag its end
to change the destination. Drop its label on another label from the same
source to change the order in which it tries its lines. Moving the cards
preserves that order and the icons on the lines. A card's panel shows members, incoming traffic with its
rule names and outgoing lines in match order. Add members and outgoing lines
from their section headings. A line opens with its sets and entry counts,
destination and order. Add sets from the matching rules heading.
When a set shares entries with one on
an earlier line to another destination, the panel counts the entries the
earlier line takes.

The toolbar sits at the bottom of the canvas. In **Select** (V), click a
card or line to inspect it and highlight its path. Drag across empty space to
select a region. Drag with the middle mouse button to pan, or switch to
**Pan** (H) to pan with the left button even over cards and lines.
Use **Multi-select** or Shift-, Ctrl- or Command-click individual cards and
lines to add or remove them from the selection. Ctrl/Command+A selects all cards.
Drag the selected cards together or use the toolbar to fit, align, distribute
or clear the selection. On phones these actions take the place of zoom.
**More** keeps the canvas actions available and lists **Remove selection**
last. Delete or Backspace also removes the selection from the draft,
including links to removed cards. The underlying nodes stay in the library.
Escape clears the selection. Ctrl/Command+Z undoes a batch in one step,
and adding Shift redoes it.

Create a group in the library and add members in its panel or drag compatible
cards onto it. Drag **Direct** or **Reject** from the library or use an
unconnected terminal on the canvas. New empty groups use manual selection.
To form a group from several cards, select compatible cards and choose
**More** → **Create group from selection**. A new or empty group can inherit one member's
routing table. Resolve conflicting tables before grouping. A group needs at
least one member before saving.

**Clean up canvas** removes isolated cards and references that the panel has
confirmed are invalid. A managed route with its own incoming proxy remains
valid even when the client cannot reach it. Offline nodes and temporarily
unverified inbounds retain their links. Cleanup removes missing members and
rule sets, drops empty groups and preserves rejection for lost destinations.
Removing an isolated entry can also remove it from the subscription. Review
the counts and confirm to stage changes to the saved document. Placement,
grouping, routing and cleanup share one undo history. Positions, the loose
client and unconnected terminals stay local to the Network window.

The strip's search traces a domain or address or finds a node or group by
name. Opening a set from Rules follows its path. **Apply changes** appears
when placements, routing or groups differ from the saved version. It saves these edits
together and queues the network update. If routing changed elsewhere, the
draft stays open and applying again replaces the newer routing.

### Places, traces and link measurements

The map and topology use [IP.SB](https://ip.sb/api/) for all locations.
With protocol 1.9 or later, each fleet node gets its public exit IP,
coordinates, place names, ASN and network operator in one response and
reports them together. A public IP with missing coordinates remains
available without a map position. If the IP is missing, both are absent.

The panel ignores locations from older reports and looks up the reported
public IP through IP.SB. For protocol 1.8 it uses only that IP. For 1.7 and
earlier, a missing IP falls back to the peer host and then the public host.
After an upgrade, both services leave old location databases in their
`geo` directories. They no longer read or update these files.

The panel also looks up imported exit servers, the last download address of
each subscription key, trace targets and responding route hops. It resolves
host names locally and sends only public IP addresses to IP.SB. Domain names,
key identifiers and private addresses stay out of these requests. The panel
looks up addresses in batches and caches results for an hour.

Zoom in to separate nearby places. Nodes and users at identical coordinates
keep a shared marker. Select a single marker to open its details. Hover over
a group to preview names and state dots by city or select it to keep the list
open. Select a place name in the details to look up the displayed IP on IP.SB.
Select an AS number in the network details to open its public BGP routing
information on [peer.as](https://peer.as/AS11172). The panel's link measurements
show latency and reachability between specific nodes.

`GET /network/places` returns available places and the lookup status in `geo`.
While `geo.pending` is true, the network window repeats the request every
three seconds to fetch the remaining locations. When the batch finishes, the
map fits the results unless the reader moved the view or focused an item.
The optional `exits` parameter
takes up to 128 comma-separated IDs to locate imported exits used in a draft.
This returns only matching pool nodes, once each, without keys. The map retries
failed IP.SB lookups after the one-minute failure cache expires.

Each managed host has one location. Its details list its manual entries.
Selecting an entry in Topology and switching to the map focuses its host.
The map draws links between nodes. A short loop represents links whose ends
share a marker. Select a line or loop to inspect the link, choosing a node
pair if several share the line. Magenta arrows show reported upload towards
the exit and cyan arrows show download back to the entry. A direction with
no reported traffic has no arrow. A key's last download location supplies
no traffic measurement.

Switch to Topology to inspect the selected link's rules or to see client,
direct and reject policies. Selecting a group or an inter-node line in
Topology highlights the corresponding nodes and links on the map.

The map previews the current topology draft until it is saved or discarded.
Undo and redo update the preview. Dotted lines show proposed hops with no
reported link. Only matching source and destination pairs retain their
measurements. Previewing a path leaves the running configuration unchanged.

`GET /network/trace?target=` takes a domain or an address and answers the sets
that match it, the destination as the panel resolves it, and each step from the
client: the unit, the set of the line that takes it, none for the rest, and
where it goes, until it reaches a place without a table. While previewing a
draft, both views follow the matched sets through the draft's tables.
The panel's resolver
may answer otherwise than the one where the traffic leaves.

Each node attempts four TCP connections per directly dialed TCP exit every
30 seconds. `round_trip_ms` is the median connection time. The count measures
connection failures, not packet loss. Imported UDP-only transports and
indirect detours have no TCP measurement.

For managed peers the agent also runs a temporary client using the selected
sing-box executable, peer credentials and DNS dependencies. It checks a
known DNS reply over proxied TCP and UDP to `192.0.2.1:53` for `sbp.invalid`.
The receiving core handles it on its authenticated network listener, including
a receiver that rejects all ordinary destinations. It opens no extra port.
The listener gives a fixed answer to this name and refuses other sniffed DNS
questions sent to the diagnostic handler. It does not use an upstream resolver
for those checks.
This verifies the protocol path to the receiver. Test the receiver's onward
Internet access and application rules separately. The agent rotates through
up to eight managed peers each round. `proxy_tcp` and `proxy_udp` are absent
when untested. A negative response marks a current link broken even if its
TCP port opened. `GET /network/probes` reports the latest results. They go
stale after three missed rounds. Reconnecting or changing the applied bundle
or reported IP clears current measurements for both ends of affected links.
Pending or paused links cannot inherit a prior protocol check. The panel
sums each link's rounds into five-minute buckets and keeps a day of them in
memory, which a restart loses; `GET /network/probes/history` answers one link's
buckets and the link's panel draws them as its last 24 hours. A link's live
traffic is its fleet node's `live_sample.links` rate for the node it goes to, so
it follows that node's sampling, every ten seconds unless its own metrics are
viewed.

`GET /network/route` traces one way of a link hop by hop. Out, the link's fleet
node traces to the server its outbound dials, which an imported node reached
through another outbound has none of; back, a fleet node at the far end traces
to the near one's host. The node sends UDP datagrams with each time to live up to 30, three each
and all at once, and reads the ICMP errors they draw from its sockets' error
queues, which needs no privilege but only Linux offers; a node elsewhere
answers `route_trace_unsupported`. The panel looks up each responding public
hop on IP.SB and names the network most hops belong to as the link's carrier.
If a lookup fails or the 12-second budget for tracing and locating runs out
after the trace, the response includes `geo` with `last_error` or `pending`.
The panel keeps the measured hops, flags incomplete locations and omits the
carrier. Reopening the route can refresh a partial result after one minute
and a complete result after five minutes.

## Target renderers

The sing-box renderer preserves validated publishable nodes in sing-box JSON.
The cross-format renderers convert only their explicit current contracts:

| Target | Explicitly converted node types |
| --- | --- |
| Mihomo | `shadowsocks`, `socks`, `http`, `vmess`, `vless`, `trojan`, `hysteria2`, `tuic`, `anytls` |
| Loon | `shadowsocks`, `socks`, `http`, `vmess`, `vless`, `trojan`, `hysteria2`, `anytls` |

Unsupported types, transports, TLS shapes, networks, dependencies, or options
are omitted with stable positional diagnostics, as is a node whose display name
the client cannot publish, such as one Loon cannot take as a policy name, with
`invalid_metadata`; one node never fails the whole subscription. Loon TLS output preserves the
ordered ALPN list using a quoted comma-separated value, including AnyTLS. A single
identifier containing a comma, line break, NUL or surrounding whitespace is
rejected rather than changed during conversion. Renderers never infer a field
mapping that is not implemented and tested.

Mihomo mapping also covers supported WebSocket/gRPC transport options,
uTLS/Reality and stream multiplexing. External YAML parsing uses the same
explicit option contract: an unhandled option fails the refresh rather than
silently dropping transport, security or routing semantics. The previous source
version remains active. Sing-box native nodes preserve their original supported
options; unsupported cross-format nodes produce diagnostics.

## Core log view

A node's **logs** window shows its core log: sanitized sing-box output,
with a muted timestamp and the entire remaining message colored by TRACE,
DEBUG, INFO, WARN, ERROR, FATAL or PANIC. Its toolbar holds the
connection state, a file selector, a level filter, a search and controls for live
updates, scrolling to the bottom, clearing saved output, and deleting a
historical file. Pausing freezes the selected file and disconnects the browser stream;
collection on the server continues. Resuming uses the last received byte cursor,
or switches to the latest file after rotation. Scrolling up suspends automatic
scrolling; the bottom button restores it without changing live-update state.
Clearing requires confirmation and permanently truncates all saved contents of
the selected file, including records hidden by search or level filters. It works
for today's active file as well as historical files, preserving the file and
continued collection. Other dates and rotated segments remain unchanged.
The browser cancels pending reads before clearing and resets its buffer and byte
cursor to zero after success, preserving filters and paused/live state. Refreshing
or reselecting the file cannot restore cleared contents. Failures are shown without
clearing the display. Readers send the file generation with their cursor, so a
clear in another browser resets the display on the next chunk or after resuming.
Historical deletion requires confirmation, removes only the
selected managed file, and returns the view to the latest remaining file.
Retry an unsuccessful action from its original control; old payloads and
temporary uploads are never replayed.

`/api/v1/nodes/{nodeId}/core/logs/files`, `/api/v1/nodes/{nodeId}/core/logs/content` and
`/api/v1/nodes/{nodeId}/core/logs/stream` expose only the node's managed file names and
bounded byte cursors; the panel relays each read to the node and keeps no
copy, and the stream reads the node again each second. The node's collector
captures child stdout/stderr. If native `log.output` is
set, it follows new bytes from that regular file, handling creation, truncation
and rotation without reading pre-existing contents or modifying native config.
Disabled output is not followed; symbolic-link files and capture-directory loops
are rejected. On child exit, pending output is drained and its final partial
line is flushed before completion is reported.

Relative `log.output` paths resolve from the child process's working directory,
`<data-dir>/runtime/resources`. For example, `box.log` resolves to
`<data-dir>/runtime/resources/box.log`. Absolute paths must stay inside the
same directory. The native process must be able to write the destination and the node
service must be able to read it. Saving a new path takes effect on the next Start/Restart.
The follower checks for new bytes every 250 ms; it does not import bytes already
present when following begins. The original output file remains under the
operator's management, including its permissions, retention and raw contents.
The node separately sanitizes and retains its captured copy under its
`<data-dir>/logs/core`. Deleting a captured copy never removes the original file.

`DELETE /api/v1/nodes/{nodeId}/core/logs/files?file=<managed-name>` requires management
authentication and the usual CSRF token for cookie sessions. The file list's
`deletable` field is computed against the server's current UTC date. The browser
only shows deletion for eligible files; the server rechecks the date and rejects
all of today's segments with `409 core_log_current`, even after size rotation.
Invalid names and non-regular files are rejected; missing files return 404.
Deletion outcomes are written to the panel's service output.

`DELETE /api/v1/nodes/{nodeId}/core/logs/content?file=<managed-name>` clears the selected
capture's contents with the same authentication, CSRF and file validation as
deletion, but permits today's files. It truncates in place so append writers
continue normally. Clients must discard pending reads and streams before this
request and restart from offset zero after success; pre-clear byte cursors are
invalid. New output may already exist when the response arrives. Clearing
outcomes are written to the panel's service output; native output is not
cleared by this endpoint.

Read and stream chunks include an opaque `generation`; send it alongside
`next_offset` in subsequent requests. A clear changes that file's generation,
and a server restart changes all generations. When a generation differs, the
server restarts at byte zero and sets `reset: true`; replace the old displayed
buffer before consuming this chunk. This also handles rapid regrowth past an
old offset. Clients that omit `generation` retain offset-only behavior and are
responsible for discarding pre-clear cursors. Capture operations share the
server-owned file manager so reading a chunk cannot overlap truncation.

Private core logs default to seven UTC dates including today, 32 MiB per file,
and no file-count limit. Panel settings → Data retention controls
`logs.core_retention_days` (1–3650), `logs.core_max_files` (0–1024, zero means
unlimited), and `logs.core_max_file_size_mib` (1–1024). A count cap can shorten
the effective retention window. Old settings without these fields use the defaults.
The panel sends the policy to each node when it connects and again when a save
changes it. The node applies it at once, runs cleanup, and keeps it for its next
start; until it first receives one it uses the defaults. A node records
`core.log.policy_failed` for a policy it cannot apply, and the panel records
`core.log.policy_sync_failed` when it cannot send one. At node service startup
and UTC midnight, the node's background maintenance ensures the current
UTC date has a capture file, even when the core is stopped or emits no output,
then runs cleanup. A missing day's file starts at `000` with zero bytes; an
existing day's newest segment is reused without truncation or size rotation.
Empty files follow the same retention and count limits as other captures.
Maintenance failures record `core.log.maintenance_failed` and retry within a
minute. Days when the node service was offline are not backfilled.
Shrinking the size limit rotates before the next write without
truncating existing content. Files rotate by UTC date and size. Rotation switches only the destination file; the process output pipes and
file follower remain connected. Each day's sequence advances from its newest
retained file, including after a node restart, and extends beyond three digits
when necessary. The active file is retained while within the date window. Lines and read
chunks are bounded; ANSI sequences and known credentials
are sanitized. The browser resumes from the received cursor, freezes the selected
file while paused and polls for rotation. Streaming uses write deadlines and
closes within a minute to reauthenticate on reconnect.
Each initial file read loads the last 64 KiB; the browser retains at most 2,000
lines and searches/filters only this buffer. File lists refresh every 10 seconds
without overlapping requests and refresh when the page becomes visible again;
the output stream checks for appended content every second, with one read of
the file for all its streams, and sends only new output, with a heartbeat
comment every ten seconds. Core capture
retention applies only to sing-box capture files; runtime history is described
under [Panel events and runtime history](#panel-events-and-runtime-history).
The toolbar heads the card above the output and stays while the output is
empty, including when search and level filters match nothing. Its status dot
takes the success color while live; its tooltip and the pause/resume icon name
the current state. Pause freezes updates, bottom resumes scroll following, and
clear truncates the selected persisted capture after confirmation. Historical
deletion also requires confirmation. Clearing while paused preserves that
state; the empty output says it was cleared, and the live-updates control
resumes streaming.

## Panel events and runtime history

The panel keeps no log of its own. It writes its events, operation outcomes and
panel, core and security events, to its service output: the terminal of
`server start`, or the journal when it runs under systemd, read with
`journalctl -u sing-box-panel` (`--user-unit` for a user service). A text line
holds the time, the level, the message and the event's context as sorted
`key=value` pairs; `--format json` or `jsonl` writes each event as one object
with its `code` and `metadata`. A node writes its own events to its service output the
same way. The panel deletes a `logs.db` left by an earlier version when it
starts.

Events carry only bounded, sanitized metadata. Runtime controls and core-log
clear and delete actions record bounded target identifiers and `duration_ms`.
Failure events include `error_code` and a safe description from known error
categories; arbitrary wrapped errors and request bodies are never written. Core
configuration checks, health checks, version mismatches and termination
failures have distinct error codes. Core catalog refreshes and downloads record
their failure code, such as `catalog_timeout` or `download_http_status`, with
any HTTP status. Start and restart events keep the activation bundle selected
during the check phase, including when execution subsequently fails.
Configuration bytes, subscription bodies, token plaintext, URL credentials and
known secret fields never appear in an event.

A runtime transition carries only recorded public evidence: `pid`,
`process_started_at`, `generation`, `activation_bundle_id`, and
`uncertain_since` when available; internal process identity tokens are
excluded. `GET /api/v1/nodes/{nodeId}/core/runtime/history` reads a node's
transitions, which the overview's runtime timeline draws. Each node's runtime
history follows `nodes.runtime_history_retention_days` (1–3650 days, 90 by
default). The retention pass that also removes expired raw traffic samples
deletes older transitions during startup, every 24 hours and after a settings
save; it keeps the newest runtime transition of each node instance, which gives
the state a timeline starts in and where the node's next session resumes its
history.

## Dashboard delivery and host metrics

Each node reports its own metrics, traffic and runtime transitions over its
session, and the panel serves them per node under `/api/v1/nodes/{nodeId}`:
`metrics`, `metrics/stream`, `metrics/recent`, `metrics/history`, `dashboard/stream`,
`traffic/periods` and `core/runtime/history`. A node that is offline keeps its
recorded history and traffic; its live views show no current sample.

A node sends a metrics sample every ten seconds. While any client streams a
node's `metrics/stream`, the panel tells that node to sample once a second and
returns it to ten seconds when the last viewer leaves. The stream shares
snapshots across clients on a one-second cadence, combining the node's latest
sample with the runtime state it last reported. The node reads the running core
every second with a reused, incarnation-bound Clash client. The optional
`metrics.live_sample` is the node's latest reading, with its own `sampled_at`,
PID and start token; it is shown only while the node reports that process
running and for 30 seconds after the reading. Its nullable
`upload_bytes_per_second` and `download_bytes_per_second` fields are calculated
by the panel from adjacent samples of the same process and their actual
elapsed time: one-second rates while a node is viewed, ten-second averages
otherwise. A first sample, process change, decrease, or interval over fifteen
seconds has no rate. The node reads its counters and reports on separate
clocks, so it may report one reading twice: the repeat changes nothing. A
sample without traffic hides the live sample until the next reading, whose rate
still spans the gap. Its `links` give the same interval's rate to each node the
network sends traffic to: every second the node adds what each open connection moved since its last
reading to the outbound that dials it, the first of the connection's chain, and
reports the outbounds tagged `sbp:` by that node's ID. Those counts start at the node's
first reading of the process and miss what a connection moved between its last
reading and closing, so they serve live rates only. Existing cumulative fields remain available; the bundled Web client
uses the new rate fields directly. Live samples do not enter the persisted accounting totals.
Collector availability and historical sampling quality remain separate from
recorded period usage. Snapshots use narrow runtime
projections rather than loading complete saved configurations.

Live, history and log streams have independent browser ownership. The live metrics
stream stays connected across browser tab switches and continues collecting
received samples. Hidden tabs pause history, logs, the fleet stream and polling;
those subscriptions resume when visible. Normal rotation sends
`event: control` with `{"type":"reconnect"}` before the one-minute authentication
limit. Older clients may ignore that event. The client reconnects immediately;
unexpected failures use jittered exponential backoff capped at 30 seconds.
Metrics, dashboard and fleet streams send heartbeat comments every ten seconds. A
25-second idle watchdog reconnects half-open responses, and 401 ends the session.
Live data is stale after ten seconds without a snapshot; history after 45 seconds.
Error feedback has a five-second grace period. Last observations remain visible;
a history delay is shown locally with its update time, not as a panel disconnect.
Linux host CPU/memory/disk metrics remain separate from sing-box process samples;
unsupported hosts report unavailable values. The toolbar shows an uptime only
while the core is verified running. Missing or expired rates read `0 B/s`, as
measured idle and verified stopped states do; download and upload values are
never a dash.
The interface colours each download and upload reading as its chart series:
download cyan, upload magenta, a zero value in secondary text. Rates expire three seconds after their sample, even
when fresh stream envelopes repeat the same observation; this does not mark
the entire runtime stream stale before its ten-second threshold. The live chart
keeps each reading's own rates however late it arrives, such as the reading a
node sampling every ten seconds sent before the stream opened.

The node's system service reads three narrowly scoped read-only host-counter
mounts while retaining procfs isolation; see
[systemd packaging](systemd.md#system-service) for the required unit refresh
when upgrading an older installation.

`GET /api/v1/nodes/{nodeId}/dashboard/stream` sends one node's shared projection immediately (or a fresh
cached value) and refreshes every 30 seconds only while subscribers exist.
Assembly runs independently of live collection. A slow client retains just the
latest pending snapshot, and cannot stall collection or grow an event backlog.
The Dashboard owns this subscription; other routes do not query historical data.
Each event includes the node's one-hour / 24-hour histories, each starting on the
whole minute or five minutes at or before its length ago so that a refresh
changes only the newest bucket and those that samples or runtime transitions
recorded since reach; a refresh reads just those and keeps the other closed
buckets, and removing samples or transitions, by retention or with the node,
makes the next refresh read every bucket. A node's projection is dropped a
minute after its last viewer leaves. Each event also carries the runtime transitions,
and `persisted_through`. Both metric ranges and that accepted
sample watermark come from one database read transaction. The watermark replaces
overlapping connection-chart tails when history catches up. Live tails are bounded to 120
seconds and break at missing samples, process changes, counter regression
or reconnects. They never enter period totals or interpolate missing evidence.

Each connection is authenticated again within one minute. Collection belongs to
the server lifetime, with pending reads canceled when the final subscriber leaves.
Each write is bounded by ten seconds and the remaining connection lifetime, then
its deadline is cleared after Flush. Initial collection failure returns a Problem
response before opening SSE; later failure terminates only that stream.
Each complete UTF-8 event frame is limited to 1 MiB. Runtime history keeps at
most 4096 newest transitions, or fewer when necessary to fit the frame limit.
Any truncation retains a `runtime_24h.next` cursor at the last included transition;
the omitted older interval is unknown, not inferred from the preceding state.

The dashboard shows host summaries, then traffic and active connections in one
card over one shared range. That card takes the height the other cards leave,
so the overview fills the window; below each chart's legible minimum the view
scrolls instead. Both default to Live: the last two minutes of
received samples, including while the browser tab is hidden, with seconds on the
time axis. The window opens with what `metrics/recent` returns for the last
two minutes, so re-entering a node or reloading the page shows what came
before: the node's stored samples, led by the newest one before the two
minutes, about ten seconds apart and each with the rates of the interval
ending at it, and the spans in which its runtime history
shows no core running, drawn as a known zero every ten seconds because a
stopped core stores no samples. The stream's readings follow at their own
spacing, and a reading of the same moment replaces the stored one. The window
is always two minutes long and ends at the next whole second of the node's
clock, estimated from its readings, so it never rescales and steps one second
at a time on each tick, the newest reading always inside it; the reading
before the window runs the lines off its start, and time labels slide out
under the plot's edges. The one-hour and 24-hour views leave out a label that
would run into the vertical axis or past the chart's edge instead. While
the node reports its core stopped, each reading is a known zero, so the lines
rest at 0 instead of breaking. Browser suspension or network failures can still
leave actual sampling gaps; missing observations are not filled in, and a range
without any shows empty axes.
Historical refreshes never replace these samples with bucket averages. The
one-hour and 24-hour views show only historical one-minute and five-minute
averages, respectively. The stream's own readings remain in memory only;
after a page reload the window starts again from the stored samples. Graph gaps remain gaps.
The 24-hour runtime strip uses 48 equal
segments and persisted transitions; unknown intervals are not guessed healthy and
carry the same fine hatch as an unknown meter. Its axis counts back from `-24h`
to now, and its legend gives each state's total time over the day from the same
transitions.
Traffic charts choose a shared B/s, KB/s, MB/s, GB/s, TB/s or PB/s unit from the
largest displayed upload/download rate. The chart's label, axis and details update
together when live data or the selected history changes; the vertical range
rescales with headroom. Historical traffic is each bucket's deltas over its
`traffic_seconds`, so an interval across a bucket boundary or a bucket still
filling lowers no rate; the newest bucket is left out while it has no value. The connection chart can join its final historical
bucket at the persistence watermark to subsequent live observations. Explicit
missing values break the line, and so does a live interval longer than two and
a half times the stream's usual spacing, never under three seconds, so a
reconnect or restart shows while a node sampling every few seconds still draws
a line. A step to or from a point may also reach one and a half of the span its
rates cover, a stored sample's interval or the time since a stream reading's
previous one, so the stored samples join each other and the stream's first
readings, while a missing stored sample still breaks the line. A break sits
midway between its two points, so the details at either show its values. Series are monotone cubic curves, which never overshoot their samples;
small points keep individual live observations visible.
Traffic and connection chart details follow the pointer and stay inside the chart,
showing metric values and units without timestamps. Arrow keys inspect samples;
Escape or leaving the chart dismisses the details.
The node dashboard shows the node's recorded period traffic against the node's
own quota; an unlimited quota is rendered as `∞ GiB` while keeping the observed
used-byte value. Unavailable traffic evidence remains unknown rather than being
rendered as zero.

## Limited monitoring and traffic

`process_only` reports child-process health without counters. `limited`
requires the final configuration to enable a
Clash API on a numeric loopback address with a non-empty secret. The node
reads that configuration and never modifies startup bytes.

`reason_code: process_only` and `monitoring_tier: process_only` explain missing
core counters even while the child is running. This does not disable host CPU,
memory, load, or disk collection. The dashboard retains unknown values and chart
gaps without an additional monitoring explanation or configuration link.
To enable core sampling, merge a Clash API section into the existing core
configuration, using an unused loopback port and a private randomly generated
secret, then save and apply it (or start the stopped core):

```json
{
  "experimental": {
    "clash_api": {
      "external_controller": "127.0.0.1:9090",
      "secret": "REPLACE_WITH_A_PRIVATE_RANDOM_SECRET"
    }
  }
}
```

Preserve other configuration fields. Saving alone does not change the running
configuration. The normal configuration apply/start flow derives `limited` from
the validated saved configuration. Allow two sampling intervals for a proven
traffic delta; earlier missing history is not backfilled with invented values.

Apply, start, and restart first pass process health, then wait up to five
seconds for `/version` to report the exact selected core version. While the
process runs, the node reads `/connections` every second and adds each
process's counter growth to cumulative totals for its database, kept in a
durable node checkpoint saved every ten seconds and at each process change. A
process's first reading is its baseline, so traffic before it is not guessed;
traffic between the last reading and a process exit is not counted. A decrease
within one process adds nothing and is reported. Sampling failure clears live
evidence without changing accounting.

Nodes report those cumulative totals in their metrics samples, so the panel
proves the delta between any two samples of the same node database, including
across core restarts, configuration changes and periods the node was offline.
The panel stores a node's samples at least nine seconds apart, and at once when
the core process changes. A recreated node database starts a new segment whose
first totals are a baseline. A decrease or out-of-order sample within one
segment is rejected without changing the checkpoint. Persisted samples older
than 30 seconds make live metrics unavailable; recorded period usage remains
available. The source is the managed sing-box instance's `/connections`
upload/download counters, not host network interfaces, SSH, system updates or
other VPS traffic.

Each accepted delta is booked entirely in the UTC day of its later sample,
including a cross-day interval or a collection gap longer than 30 seconds.
There is no proportional allocation. This keeps recorded increments from being
lost or counted twice, but an interval across midnight can shift usage into
the later day. Changing period settings does not reset checkpoints or re-add
lifetime counters. The raw sample's nullable deltas and coverage metadata remain
available for historical charts, independently of daily accounting.

Each node has its own public host, quota and period, read and saved with
`GET` and `PUT /api/v1/nodes/{nodeId}/settings`. The Web interface edits them
on the node's settings tab, saved together with the node's name:

| Field | Meaning | Default |
| --- | --- | --- |
| `public_host` | IP address or DNS name, without scheme or port, that subscriptions publish for the node's inbounds; loopback and unspecified addresses are rejected | Empty; the public IP the node reports |
| `public_ports` | Published ports keyed by local port. An explicit mapping also publishes a loopback listener. Omit the field to keep existing mappings or send `{}` to clear them. | `{}` |
| `traffic.quota_gib` | The node's quota in GiB; `null` or `0` is unlimited | `null` |
| `traffic.period_months` | Period length, 1 to 120 months, aligned to months counted from January 1970 | `1` |
| `traffic.reset_day` | Day of the month, 1 to 28, on which each period starts at 00:00 UTC | `1` |
| `tags` | Up to 16 tags of 1 to 32 lowercase letters, digits, `-` and `_`, stored sorted and without duplicates; fleet reads filter by them and fleet commands select by them | `[]` |

A save carries the `revision` it read and fails with `412` when another save
changed the settings first. Periods and quota status are recomputed at once
from the node's daily ledger; saved traffic does not change. The panel keeps
each node's current period and newest accepted sample in memory: every stored
sample updates them from its own transaction, a read of a range the panel does
not hold, after a rollover or a changed reset day or period length, reads the
daily ledger once, and the quota comes from the node's settings at every read. Each node has its
own daily totals, samples, checkpoint and recorded periods, updated in one
transaction; removing a node removes them. A node's current usage, period
details and paginated period list read its durable daily ledger, even after raw
samples expire or a previously selected period receives more recorded usage.
Period IDs name their first and end days, such as `traffic_20261015_20261115`.
The paired `period_start`/`id` cursor in `next` preserves stable pagination.

Every successful metrics response includes `current_traffic_period`: an empty
period has zero inbound and outbound bytes. Recorded usage and quota status remain
visible while sing-box is stopped, monitoring is unavailable or samples are stale.
`available` and `reason_code` describe live collection only. Before a successful response, or when storage fails, the existing
loading/error handling applies rather than inventing zero usage.
A node's metrics report its own `quota_bytes`, absent while unlimited, and
`quota_exceeded`, set once the node's recorded upload and download together
reach it, even while collection is stopped. `GET /api/v1/traffic/status` lists
every node's current period, quota and `quota_exceeded`, and sums only usage
into `upload_bytes` and `download_bytes`; it never sums quotas, which only the
subscription header does.
`GET /api/v1/fleet/status` returns every node with the metrics snapshot
`GET /api/v1/nodes/{nodeId}/metrics` returns for it, without `latest_sample`
and the period's `counters`, so the nodes home and the status line read the
fleet's load, live rates and period usage in one request. One read of the
fleet is a single query for the nodes; their live evidence and recorded traffic
come from memory, and each node's item is encoded once for every reader. An
item that differs from the node's previous one only in `collected_at` keeps the
previous item, so `collected_at` in a fleet item is when the panel first read
the values it shows. `GET /api/v1/fleet/stream` shares one such snapshot among
every client, read every two seconds only while a client streams it: a
connection's first `fleet` event has `reset` set and every selected node, and
later events carry only the nodes whose item changed in `items` and the IDs of
nodes deleted or no longer selected in `removed`; a read with no change sends
no event. `/fleet/status` answers from the shared snapshot while it is at most
two seconds old, and a panel write that changes what it shows, such as enrolling,
renaming or removing a node, saving its settings or a command's result, makes
the next read a new one. Both accept `state` (`online` or `offline`), `tag` and `q` (part of a node's name, hostname or public IP,
ignoring case); `/fleet/status` also pages with `limit` and the `next_cursor` of
the previous page as `cursor`, and without parameters both return every node.
`/fleet/status` sends an `ETag` digest of its body, so a client holding an
unchanged page gets `304`. The Web client follows the fleet stream while its
page is visible and applies each event to every fleet view, keeping the
panel's order of names ignoring ASCII case, then IDs; a reconnect starts again
from a reset event, and a stream that stays down hands over to one
`/fleet/status` read.

Raw samples follow the required `traffic.sample_retention_days` setting, which
is initialized to 7 and accepts 1 through 366 days. A settings file without
the field is rejected. The server removes expired raw samples during startup
and every 24 hours, and rechecks immediately after a Web settings save, in
small batches so arriving samples are not held up. Daily and traffic period
totals remain retained after raw samples are removed. The same pass keeps each
node's 50 newest configuration revisions and every revision still in use: the
saved text's, the latest that parsed and the one the node reports applied.

A sample carries the node's own time unless that time lies ahead of the
panel's clock or more than 20 seconds behind it; then the panel's time replaces
it, so a node with a wrong clock never records a time later samples cannot
pass. Counters that decrease within one node instance start a new baseline:
that sample proves no traffic and the next ones count from it.

The authenticated history endpoint is:

```text
GET /api/v1/nodes/{nodeId}/metrics/history?from&to&bucket_seconds&activation_bundle_id
```

`from`, `to`, and a positive `bucket_seconds` are required; the bundle filter
is optional. A request may cover at most 90 days and produce at most 512
buckets. Each bucket returns the traffic deltas of the intervals wholly within
it and `traffic_seconds`, how long those intervals last, so their rate is the
deltas over it; average and peak memory, average and peak active connections,
sample count, and `complete`, `partial`, or `missing` coverage. A bucket known
idle has zero traffic over its whole length. A bucket without samples that the node's runtime history
shows wholly stopped or failed held no running core: it is `complete`, with
zero traffic, memory and connections. Every other bucket without evidence is
emitted explicitly as `missing` with nullable measurements, never synthetic
zero traffic.

Coverage is derived from persisted sampling intervals rather than sample
count. A bucket is `complete` only when accepted intervals of one node database
within one month, each at most 30 seconds, cover both bucket boundaries and the
whole span between them. An uncovered gap, an over-limit interval, a new node
database, rejected counter evidence, or a retained sample without a provable
interval makes the bucket `partial`; no evidence makes it `missing`. With the
bundle filter, an interval counts toward the bundle of its later sample. Traffic deltas remain nullable whenever the interval that would
justify them is unknown.

The Web dashboard and authenticated metrics API expose each node's current
traffic period and its recorded cumulative traffic, including zero before
collection. Stopped or
stale collection does not hide these totals; availability and reason describe
live collection only. Historical periods remain available through the authenticated
traffic API. Metrics and traffic periods have no CLI command group.

## Management surfaces

The Web interface exposes the nodes and their sources, the rules, the
subscription configuration and keys. Use the Web UI for these management tasks
or the authenticated HTTP API for automation. Runtime operations and traffic
evidence retain their authenticated management contracts. The
browser core import uses bounded multipart upload and a private staging
directory; it never asks a browser to submit a server-local path.

See [Configuration and runtime](configuration-and-runtime.md) for activation
semantics and [HTTP API and security](architecture.md#http-api-and-security) for management
authentication and request boundaries.

### Reverse proxy streaming

Nginx must pass the event stream without response buffering (see the
[official buffering documentation](https://nginx.org/en/docs/http/ngx_http_proxy_module.html#proxy_buffering)),
and should serve browsers over HTTP/2, as
[Behind Nginx](configuration-and-runtime.md#behind-nginx) shows, so open
streams do not use up the browser's connections.
The application emits `X-Accel-Buffering: no`; avoid configurations that ignore
that header. A dedicated API location can also set:

```nginx
location /api/v1/ {
    proxy_pass http://127.0.0.1:3000;
    proxy_http_version 1.1;
    proxy_buffering off;
    proxy_cache off;
    proxy_read_timeout 75s;
}
```

Keep the existing forwarded-host/TLS and authentication configuration. Validate
through the deployed chain using an authenticated SSE client: the initial event
must arrive before closure, heartbeats must arrive about every ten seconds, and
a control event/renewal must occur before one minute. A successful direct local
connection alone does not establish CDN or reverse-proxy buffering behavior.

Fleet views show the public IP each node last reported. The node calls
`https://api.ip.sb/geoip` directly in the background, bypassing HTTP proxies
from the environment. It prefers IPv4 so existing subscriptions keep an IPv4
endpoint on dual-stack hosts. If the IPv4 connection fails, the node tries
IPv6 within the same three-second budget. It caches the IP and its location together for five
minutes and refreshes them before expiry. A failed refresh keeps the previous
result until it expires. Without a current result the node reports an empty
address and no location. In subscriptions, a node's `public_host` setting
takes precedence over the reported IP, as [Fleet inbounds](#fleet-inbounds)
describes.

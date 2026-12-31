import type { FleetStatus, Routing } from '@/api/api-client';

/** A host confirmation follows TUN membership and names independently of live readings. */
export function routedHosts(fleet: FleetStatus) {
  return fleet.items.filter(({ node }) => node.host_tun).map(({ node }) => ({ id: node.id, name: node.name }));
}

/** A change at a later hop also affects hosts whose own table did not change. */
export function affectedHosts(
  hosts: ReturnType<typeof routedHosts>,
  units: string[],
  plans: Pick<Routing, 'groups' | 'tables'>[],
) {
  const upstream = new Map<string, Set<string>>();
  function add(target: string, source: string) {
    if (!upstream.has(target)) upstream.set(target, new Set());
    upstream.get(target)!.add(source);
  }
  for (const plan of plans) {
    for (const table of plan.tables) {
      for (const line of table.lines) add(line.target, table.unit);
      add(table.rest, table.unit);
    }
    for (const group of plan.groups) {
      for (const member of group.members) add(group.id, member);
    }
  }
  const affected = new Set(units);
  for (const id of affected) {
    for (const source of upstream.get(id) ?? []) affected.add(source);
  }
  return hosts.filter(host => affected.has(host.id)).map(host => host.name);
}

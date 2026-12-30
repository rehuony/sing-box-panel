/** The panel accepts bare hosts, including unbracketed IPv6 addresses. */
export function validHost(host: string): boolean {
  if (host === '') return true;
  if (host.length > 253 || host.toLowerCase() === 'localhost') return false;
  if (host.includes(':')) return /^[a-f\d:.]+$/i.test(host) && URL.canParse(`http://[${host}]/`);
  return host.split('.').every(label => /^[a-z\d](?:[a-z\d-]{0,61}[a-z\d])?$/i.test(label));
}

export function validPort(value: string): boolean {
  return /^\d{1,5}$/.test(value) && Number(value) > 0 && Number(value) <= 65535;
}

/** An empty mapping explicitly removes published port overrides. */
export function parsePorts(input: string): Record<string, number> | null {
  const ports: Record<string, number> = {};
  if (!input.trim()) return ports;
  for (const pair of input.split(/[,，]/)) {
    const [local, published, extra] = pair.split('=').map(part => part.trim());
    if (!local || !published || extra !== undefined || !validPort(local) || !validPort(published)) return null;
    if (Number(local) in ports) return null;
    ports[Number(local)] = Number(published);
  }
  return ports;
}

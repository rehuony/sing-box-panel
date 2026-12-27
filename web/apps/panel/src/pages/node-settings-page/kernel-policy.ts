import type { TFunction } from 'i18next';

import type { KernelParameter, KernelPolicy } from '@/api/api-client';

const buffers = {
  'net.ipv4.tcp_rmem': 'tcp_rmem_max',
  'net.ipv4.tcp_wmem': 'tcp_wmem_max',
  'net.core.rmem_max': 'rmem_max',
  'net.core.wmem_max': 'wmem_max',
} as const;

function tcpBuffer(key: string) {
  return key === 'net.ipv4.tcp_rmem' || key === 'net.ipv4.tcp_wmem';
}

/** The wire policy owns only the final number of a TCP buffer triplet. */
function assignment(field: KernelParameter, value: string) {
  const parts = field.current?.split(' ');
  const setting = tcpBuffer(field.key) && parts?.length === 3 ? [parts[0], parts[1], value].join(' ') : value;
  return `${field.key} = ${setting}`;
}

/** Unmanaged settings are commented examples, so saving one line cannot claim the rest. */
export function kernelText(parameters: KernelParameter[], t: TFunction, system = false) {
  const active: string[] = [];
  const inherited: string[] = [];
  for (const field of parameters) {
    const note = field.unavailable
      ? `  # ${t(`node.host.reason.${field.unavailable}`, { defaultValue: t('node.host.unavailable') })}`
      : '';
    if (!system && field.managed) {
      active.push(assignment(field, field.managed) + note);
    } else {
      const value = system && !field.conflict && field.baseline ? field.baseline : field.current;
      if (value) inherited.push(`# ${field.key} = ${value}${note}`);
    }
  }
  return [...active, ...inherited].join('\n');
}

/** Only replace fields with an explicit recommendation. Keep additional lines intact. */
export function recommendedText(parameters: KernelParameter[], text: string) {
  const recommended = new Map<string, string>();
  for (const field of parameters) {
    if (!field.unavailable && field.recommended) recommended.set(field.key, assignment(field, field.recommended));
  }
  const rest = text.split('\n').filter(line => {
    const name = /^\s*(?:[#;]\s*)?([\w.]+)\s*=/.exec(line)?.[1];
    return !name || !recommended.has(name);
  });
  return [...recommended.values(), ...rest].join('\n');
}

const decimal = /^(?:0|[1-9]\d{0,9})$/;
const maximumBuffer = 256 * 1024 * 1024;

/** Validate a complete policy before previewing it. Never send part of an invalid draft. */
export function kernelChanges(parameters: KernelParameter[], text: string, t: TFunction) {
  const kernel: KernelPolicy = {};
  const fields = new Map(parameters.map(field => [field.key, field]));
  const active = new Set<string>();
  let count = 0;
  for (const [index, line] of text.split('\n').entries()) {
    const setting = line.split('#', 1)[0]!.trim();
    if (!setting || setting.startsWith(';')) continue;
    const fail = (reason: string) => ({ invalid: t('node.host.lineError', { line: index + 1, reason }), count: 0, kernel: null });
    const match = /^([\w.]+)\s*=([^=]+)$/.exec(setting);
    if (!match) return fail(t('node.host.syntax'));
    const key = match[1]!;
    const field = fields.get(key);
    if (!field) return fail(t('node.host.unknown'));
    if (active.has(key)) return fail(t('node.host.duplicate'));
    active.add(key);
    if (field.unavailable) return fail(t(`node.host.reason.${field.unavailable}`, { defaultValue: t('node.host.unavailable') }));
    let value = match[2]!.trim();
    if (field.choices && !field.choices.includes(value)) return fail(t('node.host.choices', { values: field.choices.join(', ') }));
    if (key === 'net.ipv4.tcp_congestion_control') {
      kernel.congestion_control = value;
    } else if (key === 'net.core.default_qdisc') {
      kernel.default_qdisc = value as KernelPolicy['default_qdisc'];
    } else if (key === 'net.ipv4.tcp_mtu_probing') {
      kernel.mtu_probing = Number(value) as KernelPolicy['mtu_probing'];
    } else if (Object.hasOwn(buffers, key)) {
      let minimum = 4096;
      if (tcpBuffer(key)) {
        const current = field.current!.split(' ');
        const parts = value.split(/\s+/);
        if (parts.length !== 3 || parts[0] !== current[0] || parts[1] !== current[1]) return fail(t('node.host.triplet'));
        minimum = Math.max(minimum, Number(current[1]));
        value = parts[2]!;
      }
      if (!decimal.test(value) || Number(value) < minimum || Number(value) > maximumBuffer) {
        return fail(t('node.host.range', { min: minimum, max: maximumBuffer }));
      }
      kernel[buffers[key as keyof typeof buffers]] = Number(value);
    } else if (field.minimum !== undefined && field.maximum !== undefined) {
      if (!decimal.test(value) || Number(value) < field.minimum || Number(value) > field.maximum) {
        return fail(t('node.host.range', { min: field.minimum, max: field.maximum }));
      }
      kernel.additional ??= {};
      kernel.additional[key] = value;
    } else {
      return fail(t('node.host.unknown'));
    }
    if (value !== field.managed || field.conflict) count++;
  }
  for (const field of parameters) {
    if (field.managed && !active.has(field.key)) count++;
  }
  return { count, kernel, invalid: null };
}

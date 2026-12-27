/** An ASCII domain, an internationalized one turned into its xn-- form, or null. */
export function domain(value: string): string | null {
  const host = value.trim().toLowerCase().replace(/\.$/, '');
  if (!host || host.length > 253 || /[\s/:@,"=]/.test(host)) return null;
  let ascii = host;
  if (/[^\x20-\x7E]/.test(host)) {
    try {
      ascii = new URL(`http://${host}/`).hostname;
    } catch {
      return null;
    }
  }
  return /^[a-z0-9_.-]+$/.test(ascii) && !ascii.startsWith('.') && !ascii.includes('..') ? ascii : null;
}

/** A dotted IPv4 address. */
export const ipv4 = /^(?:(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)\.){3}(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)$/;

/**
 * The domain or address a search names, which the rules and the network can
 * be asked about: itself, or the host of a link; null for anything else.
 */
export function matchTarget(search: string): string | null {
  let text = search.trim().toLowerCase();
  if (!text || /\s/.test(text)) return null;
  if (/^[a-z][a-z0-9+.-]*:\/\//.test(text) && URL.canParse(text)) text = new URL(text).hostname.replace(/^\[|\]$/g, '');
  if (ipv4.test(text) || (text.includes(':') && URL.canParse(`http://[${text}]/`))) return text;
  const host = domain(text);
  return host && host.includes('.') && /[a-z]/.test(host.split('.').at(-1)!) ? host : null;
}

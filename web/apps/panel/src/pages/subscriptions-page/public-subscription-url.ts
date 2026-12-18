import type { SubscriptionClient } from '@/api/api-client';

/**
 * The link a client downloads a key's subscription from, under the panel's
 * address; with a client, the configuration for that client, and without one
 * for the client its User-Agent names.
 */
export function buildPublicSubscriptionURL(
  token: string,
  client?: SubscriptionClient,
  baseURI = document.baseURI,
): string {
  const url = new URL(`sub/${encodeURIComponent(token)}`, baseURI);
  if (client) url.searchParams.set('client', client);
  return url.href;
}

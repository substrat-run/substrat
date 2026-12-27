/**
 * The headers an edge sets on the requests it fronts, and the address one tenant's calls are
 * counted under when they reach another app over a service binding.
 *
 * A request that arrives over the public edge carries the client address the edge saw. A request
 * a platform script sends over a binding carries whatever the script wrote, so the workers that
 * pass such a request on (the egress worker, the control plane's relay gateway) take these
 * headers off it first, and a count keyed by address reads the edge's or the proven caller's.
 */

/** Headers naming the client's address, which some edges and proxies add. */
const CLIENT_ADDRESS_HEADERS: readonly string[] = [
  'forwarded',
  'x-forwarded-for',
  'x-real-ip',
  'true-client-ip',
  'x-client-ip',
  'x-cluster-client-ip',
  'cdn-loop',
];

/** Headers naming the origin a proxy was addressed by. */
const FORWARDED_ORIGIN_HEADERS: readonly string[] = ['x-forwarded-host', 'x-forwarded-proto', 'x-forwarded-port'];

/**
 * Takes the edge's headers off `headers`: every `cf-*` but `cf-aig-metadata` (a label a model
 * host offers for its own call, read as a label and as nothing else), and the client-address
 * family. `keepForwardedOrigin` leaves the three that name the origin a proxy was addressed by.
 */
export function withoutEdgeHeaders(headers: Headers, options: { readonly keepForwardedOrigin?: boolean } = {}): void {
  for (const name of [...headers.keys()]) {
    if (name.startsWith('cf-') && name !== 'cf-aig-metadata') headers.delete(name);
    else if (CLIENT_ADDRESS_HEADERS.includes(name)) headers.delete(name);
    else if (!options.keepForwardedOrigin && FORWARDED_ORIGIN_HEADERS.includes(name)) headers.delete(name);
  }
}

/**
 * A valid IPv6 address standing for one tenant: in `fd00::/8` (never one the edge hands out),
 * its first 64 bits taken from a SHA-256 of the tenant id, so a count that folds an address to
 * its /64 still tells tenants apart.
 */
export async function tenantAddress(tenantId: string): Promise<string> {
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(`substrat:tenant-address:${tenantId}`)));
  const group = (i: number): string => (((digest[i] ?? 0) << 8) | (digest[i + 1] ?? 0)).toString(16).padStart(4, '0');
  const first = (0xfd00 | (digest[0] ?? 0)).toString(16);
  return `${first}:${group(1)}:${group(3)}:${group(5)}::1`;
}

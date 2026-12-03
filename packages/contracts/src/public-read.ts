/**
 * D-86 (#3752): the public read, an egress class. A request a version did not declare a host for is
 * admitted as a public read only when it cannot act as the tenant anywhere: `GET` or `HEAD` with no
 * body, to a public host named by DNS, with nothing the platform holds for the tenant on it. The exit
 * that applies this also strips credentials (`PUBLIC_READ_DROPPED_*`), caps the body and meters
 * every verdict.
 *
 * Imports nothing, so the platform's pass box bundles it without the rest of contracts
 * (`@substrat-run/contracts/public-read`).
 */

/** Request headers a public read never carries, whoever set them. */
export const PUBLIC_READ_DROPPED_REQUEST_HEADERS: readonly string[] = ['authorization', 'proxy-authorization', 'cookie'];
/** Response headers a public read never hands back. */
export const PUBLIC_READ_DROPPED_RESPONSE_HEADERS: readonly string[] = ['set-cookie', 'set-cookie2'];
/** The most bytes one public read's body may carry, whatever a version declares (2 GiB). */
export const PUBLIC_READ_MAX_BYTES_CEILING = 2 * 1024 * 1024 * 1024;
/** What a version that declares a public read with no `maxBytes` gets (100 MiB). */
export const PUBLIC_READ_MAX_BYTES_DEFAULT = 100 * 1024 * 1024;
/** How long one public read may take, from request to the end of its body. */
export const PUBLIC_READ_TIMEOUT_MS = 10 * 60_000;

/** Names no public host carries: the machine itself, and the suffixes reserved for private networks. */
const PRIVATE_SUFFIXES = ['.localhost', '.local', '.internal', '.intranet', '.home.arpa', '.lan', '.corp', '.private'];

/**
 * Why `request` is not a public read, or null when it is one. `platformDomains` are the platform's
 * own base domains: a public read never reaches the platform with a tenant's context, so a host under
 * one is refused rather than routed.
 */
export function publicReadRefusal(
  request: { readonly method: string; readonly url: string; readonly hasBody: boolean },
  platformDomains: readonly string[],
): string | null {
  const method = request.method.toUpperCase();
  if (method !== 'GET' && method !== 'HEAD') return `a public read is a GET or a HEAD, and this is a ${method}`;
  if (request.hasBody) return 'a public read carries no body';
  let url: URL;
  try {
    url = new URL(request.url);
  } catch {
    return 'a public read names an absolute http or https address';
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return `a public read is http or https, not ${url.protocol.replace(/:$/, '')}`;
  if (url.username || url.password) return 'a public read carries no credentials, in its address or anywhere else';
  const host = url.hostname.toLowerCase().replace(/\.$/, '');
  if (host.startsWith('[') || /^\d+(\.\d+){0,3}$/.test(host) || /^0x[0-9a-f]+$/i.test(host)) {
    return `a public read names its host, and '${host}' is an address`;
  }
  if (host === 'localhost' || !host.includes('.')) return `'${host}' is not a public host`;
  if (PRIVATE_SUFFIXES.some((s) => host.endsWith(s))) return `'${host}' is a private name, not a public host`;
  for (const raw of platformDomains) {
    const d = raw.trim().toLowerCase();
    if (d && (host === d || host.endsWith(`.${d}`))) return `'${host}' is the platform's own, and a public read never reaches the platform`;
  }
  return null;
}

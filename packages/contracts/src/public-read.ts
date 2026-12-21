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

/**
 * The most redirects one public read follows (D-86, owner decision 2026-12-08). The exit follows a
 * public read's redirects itself, whatever the client asked for, judging each hop by the rule; a
 * response that would send the read on a sixth redirect is refused, and nothing is sent for it.
 */
export const PUBLIC_READ_MAX_REDIRECTS = 5;

/** The statuses a public read's exit follows: the Fetch standard's redirect statuses. */
const REDIRECT_STATUSES: readonly number[] = [301, 302, 303, 307, 308];

/**
 * Where a public read's response sends it next (D-86): the next hop's absolute address, `null` when
 * the response is the read's answer (not a redirect status, or a redirect with no `Location`, which
 * the Fetch standard hands back as it is), or a refusal when the `Location` cannot be read. The method
 * stays the read's own: a public read is a `GET` or a `HEAD`, and no redirect status changes either.
 * The next hop is a request like any other, judged again by `publicReadRefusal`. A refusal never repeats
 * the `Location`: it can be a signed address.
 */
export function publicReadRedirect(
  response: { readonly status: number; readonly location: string | null },
  from: string,
): { readonly url: string } | { readonly refusal: string } | null {
  if (!REDIRECT_STATUSES.includes(response.status) || response.location === null) return null;
  try {
    return { url: new URL(response.location, from).href };
  } catch {
    return { refusal: 'a public read follows a redirect to an address, and its Location is not one' };
  }
}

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

/** A declared public read, normalised: the most bytes one read's body may carry. */
export interface PublicReadDeclaration {
  readonly maxBytes: number;
}

/**
 * A public read as a package declares it, for an app's worker (`substrat.publicRead`) or a job's
 * container pass (`publicRead` on its placement): `true` for the default maximum, `{ maxBytes }` for
 * another one, `false` or absent for none. Throws a message that starts with `where` on anything else.
 */
export function publicReadDeclarationOf(raw: unknown, where: string): PublicReadDeclaration | undefined {
  if (raw === undefined || raw === false) return undefined;
  if (raw === true) return { maxBytes: PUBLIC_READ_MAX_BYTES_DEFAULT };
  if (typeof raw === 'object' && raw !== null && !Array.isArray(raw)) {
    const max = (raw as { maxBytes?: unknown }).maxBytes ?? PUBLIC_READ_MAX_BYTES_DEFAULT;
    if (typeof max !== 'number' || !Number.isSafeInteger(max) || max < 1 || max > PUBLIC_READ_MAX_BYTES_CEILING) {
      throw new Error(`${where}: publicRead.maxBytes is a whole number of bytes, at most ${PUBLIC_READ_MAX_BYTES_CEILING}`);
    }
    return { maxBytes: max };
  }
  throw new Error(`${where}: publicRead is true, false or { maxBytes }`);
}

/**
 * The public read a STORED manifest declares, from its `publicRead` as JSON text (what the directory's
 * route read lifts). Null when it declares none, and for anything malformed: a declaration that cannot
 * be read admits nothing, so the dispatch's undeclared hosts stay refused.
 */
export function publicReadOfJson(text: string | null | undefined): PublicReadDeclaration | null {
  if (!text) return null;
  try {
    const parsed = JSON.parse(text) as unknown;
    if (typeof parsed !== 'object' || parsed === null) return null;
    const max = (parsed as { maxBytes?: unknown }).maxBytes;
    return typeof max === 'number' && Number.isSafeInteger(max) && max >= 1 && max <= PUBLIC_READ_MAX_BYTES_CEILING
      ? { maxBytes: max }
      : null;
  } catch {
    return null;
  }
}

/**
 * The public reads one `(tenant, app)` may make in a UTC day, before a public read is refused with a
 * 429 (D-86). A placeholder the owner may tune: a deployment overrides it with the egress worker's
 * `PUBLIC_READ_DAILY_REQUESTS`.
 */
export const PUBLIC_READ_DAILY_REQUESTS_DEFAULT = 10_000;
/**
 * The bytes those reads may carry in a UTC day (10 GiB), overridden by `PUBLIC_READ_DAILY_BYTES`.
 * Written as a literal, not `10 * 1024 ** 3`: the pass box bundles this module, and esbuild keeps an
 * unused constant whose value is an expression, which changes `platform-entry.generated.ts`.
 */
export const PUBLIC_READ_DAILY_BYTES_DEFAULT = 10_737_418_240;

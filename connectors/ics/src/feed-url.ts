/**
 * The secret iCal address a person pastes, judged before anything is sent to it.
 *
 * The address IS the credential: whoever holds it reads the calendar, until its owner resets it.
 * So two rules run through everything here:
 *
 * - **Nothing echoes it.** No error, refusal or fact this package builds carries the address or
 *   any part of its path. A message names what was wrong with it, never what it was.
 * - **The platform calls only what it may call.** The host is tenant input, and the platform
 *   fetching a tenant-chosen address is the shape of a request forgery, so this refuses what the
 *   text alone can refuse, as WooCommerce's store URL does (`connectors/woocommerce/src/store-url.ts`):
 *   anything but `https:` (`webcal:`, the scheme calendar apps hand out, is `https:` by another
 *   name and is read as one), credentials in the URL, an explicit port, an IP literal, `localhost`,
 *   a single-label name and the suffixes reserved for private networks. A query is kept: some
 *   providers carry the token in it. A fragment is dropped: it is never sent.
 *
 * What it cannot refuse: a public name that resolves to a private address (DNS rebinding). On the
 * hosted platform the egress path stands there; on a self-host, the operator's network.
 */
export interface IcsFeedUrl {
  /** The address to fetch: `https:`, no fragment. As secret as what was pasted. */
  url: string;
  /** The host, lowercase. Not secret. */
  host: string;
  /** The path, without the query. Secret: most providers carry the token in it. */
  path: string;
}

export class IcsFeedUrlError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'IcsFeedUrlError';
  }
}

const PRIVATE_SUFFIXES = ['.localhost', '.local', '.internal', '.lan', '.home.arpa'];

/** Judge a pasted address. Throws an {@link IcsFeedUrlError} that never carries the address. */
export function icsFeedUrl(input: string): IcsFeedUrl {
  const trimmed = input.trim();
  const https = /^webcals?:\/\//i.test(trimmed) ? `https://${trimmed.replace(/^webcals?:\/\//i, '')}` : trimmed;
  let url: InstanceType<typeof URL>;
  try {
    url = new URL(https);
  } catch {
    throw new IcsFeedUrlError('that is not a web address; paste the secret address in iCal format, starting with https:// or webcal://');
  }
  if (url.protocol !== 'https:') throw new IcsFeedUrlError(`the address must start with https:// or webcal://, not ${url.protocol}//`);
  if (url.username !== '' || url.password !== '') throw new IcsFeedUrlError('the address must not carry a user name or password');
  if (url.port !== '') throw new IcsFeedUrlError('the address must be served on the default port');
  // Normalised before it is checked: a trailing dot names the same host, and must not step past the checks below.
  const host = url.hostname.toLowerCase().replace(/\.+$/, '');
  url.hostname = host;
  if (host.includes('*')) throw new IcsFeedUrlError('the address must name one host, not a pattern');
  if (host.startsWith('[') || /^\d+(\.\d+){3}$/.test(host)) throw new IcsFeedUrlError('the address must name a host, not an IP address');
  if (!host.includes('.')) throw new IcsFeedUrlError('the address does not name a public host');
  if (PRIVATE_SUFFIXES.some((s) => host === s.slice(1) || host.endsWith(s))) {
    throw new IcsFeedUrlError('the address names a private network host, which the platform does not call');
  }
  const href = url.hash === '' ? url.href : url.href.slice(0, url.href.length - url.hash.length);
  return { url: href, host, path: url.pathname };
}

/**
 * Remove every spelling of the address from a message before it leaves this package: a runtime
 * error may quote the URL it failed to reach. Whatever this cannot judge an address is left as is.
 */
export function withoutAddress(message: string, input: string | undefined): string {
  if (!input) return message;
  const spellings = new Set<string>([input, input.trim()]);
  try {
    const feed = icsFeedUrl(input);
    spellings.add(feed.url);
    spellings.add(feed.url.replace(/^https:\/\//, ''));
    spellings.add(encodeURIComponent(feed.url));
    spellings.add(encodeURIComponent(input.trim()));
    const parts = new URL(feed.url);
    if (parts.search.length > 1) {
      spellings.add(parts.search);
      spellings.add(parts.search.slice(1));
      spellings.add(`${feed.path}${parts.search}`);
      for (const pair of parts.search.slice(1).split('&')) {
        const value = pair.slice(pair.indexOf('=') + 1);
        spellings.add(value);
        try {
          spellings.add(decodeURIComponent(value));
        } catch {
          // A value that does not decode has no decoded spelling.
        }
      }
    }
    if (feed.path.length > 1) {
      spellings.add(feed.path);
      spellings.add(encodeURIComponent(feed.path));
      // The token on its own: a long path segment, as the services carry it.
      for (const segment of feed.path.split('/')) if (segment.length >= 16) spellings.add(segment);
      try {
        spellings.add(decodeURIComponent(feed.path));
      } catch {
        // A path that does not decode has no decoded spelling.
      }
    }
  } catch {
    // Not an address this package would call: nothing more to strip than the input itself.
  }
  let out = message;
  for (const s of [...spellings].filter((s) => s.length >= 8).sort((a, b) => b.length - a.length)) out = out.split(s).join('[the calendar address]');
  return out;
}

/** Which service an address belongs to, by host, for a person reading a probe. Not secret. */
export function icsServiceOf(host: string): string {
  if (host === 'calendar.google.com') return 'Google Calendar';
  if (host === 'outlook.office365.com' || host === 'outlook.live.com' || host.endsWith('.outlook.com')) return 'Outlook';
  if (host.endsWith('.icloud.com')) return 'iCloud';
  return host;
}

/**
 * The calendar a Google secret address names, from its path (`/calendar/ical/<id>/private-…/basic.ics`):
 * the part BEFORE the token, which stays the same when the address is reset. `null` for any other
 * address.
 */
export function googleCalendarIdOf(feed: IcsFeedUrl): string | null {
  if (feed.host !== 'calendar.google.com') return null;
  const m = /^\/calendar\/ical\/([^/]+)\/[^/]+\/[^/]+$/.exec(feed.path);
  if (!m) return null;
  try {
    return decodeURIComponent(m[1]!);
  } catch {
    return null;
  }
}

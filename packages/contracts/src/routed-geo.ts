/**
 * Where a routed request came from, as the router asserts it to the vertical (#3708).
 *
 * A dispatched worker runs untrusted and cannot read `request.cf`, so the edge's own idea of
 * where a request comes from never reaches a hosted vertical. The router can read it, and it
 * already strips every inbound `x-substrat-*` header before it sets its own: a header under that
 * prefix is the router's word, in the same way `x-substrat-tenant` is. So the router asserts a
 * small geo set under the prefix, and a vertical reads it beside the node it already trusts
 * (`readRoutedGeo` in `@substrat-run/vertical-host`, which applies the router-secret check
 * `readRoutedNode` applies).
 *
 * Coarse on purpose: a country, a region code and a continent. No city, no coordinates, no postal
 * code, no network: nothing that narrows a person below a region. A vertical that needs more
 * declares that need first; none can today.
 *
 * Each value is a CODE, not a name, because its readers compare it (a tax rate per country, an ad
 * per region, a gate per continent), and a code is the same in every language:
 *
 *   - `x-substrat-geo-country`: ISO 3166-1 alpha-2, upper case (`SE`). Cloudflare's `T1` (Tor)
 *     and `XX` (unknown) are not countries and are never asserted.
 *   - `x-substrat-geo-region`: ISO 3166-2, the country and its subdivision (`SE-AB`, `US-TX`).
 *     Only asserted beside a country.
 *   - `x-substrat-geo-continent`: one of `AF`, `AN`, `AS`, `EU`, `NA`, `OC`, `SA`.
 *
 * No envelope signs them. They are listed as carrying no authority (RFC wire-signing §5, contracts'
 * `WIRE_UNSIGNED_HEADERS`): the edge's estimate of a network address is something the client moves
 * with a VPN, so nothing may hang on it that a client could not have chosen. When the envelope alone
 * admits a route, the platform's entry hands each one on only when its value is a code exactly as
 * the router writes it, and drops it otherwise.
 *
 * A value the edge did not know is a header not sent, and reads as `null`. The same normaliser
 * judges what the router writes and what a reader reads, so a value that would not be written is
 * never read either: a header sent twice (joined by the runtime as `SE, US`) is not a code and
 * reads as `null`.
 *
 * Not `ClientGeo` (`client-context.ts`): that is a display shape, with the region's NAME and a
 * city, built by a host that reads the edge itself. This is the routing contract, codes only.
 *
 * Pure and dependency-free (no zod), so a bundle that must stay small can carry it.
 */

/** ISO 3166-1 alpha-2 country of the client, as the edge located it. */
export const GEO_COUNTRY_HEADER = 'x-substrat-geo-country';
/** ISO 3166-2 region code (`<country>-<subdivision>`) of the client. */
export const GEO_REGION_HEADER = 'x-substrat-geo-region';
/** Two-letter continent code of the client. */
export const GEO_CONTINENT_HEADER = 'x-substrat-geo-continent';

/** The three geo headers the router asserts, in the order it writes them. */
export const ROUTED_GEO_HEADERS = Object.freeze([GEO_COUNTRY_HEADER, GEO_REGION_HEADER, GEO_CONTINENT_HEADER] as const);

/** The continents Cloudflare reports, by their two-letter codes. */
export const GEO_CONTINENTS = Object.freeze(['AF', 'AN', 'AS', 'EU', 'NA', 'OC', 'SA'] as const);
export type GeoContinent = (typeof GEO_CONTINENTS)[number];

/** The router's coarse geo for one request. Every field is `null` when the edge did not say. */
export interface RoutedGeo {
  /** ISO 3166-1 alpha-2 (`SE`). */
  readonly country: string | null;
  /** ISO 3166-2 (`SE-AB`); never set without `country`, and always starts with it. */
  readonly region: string | null;
  readonly continent: GeoContinent | null;
}

export const EMPTY_ROUTED_GEO: RoutedGeo = Object.freeze({ country: null, region: null, continent: null });

/** What a normaliser accepts: anything, field by field, as an edge or a header might hand it over. */
export interface RoutedGeoInput {
  readonly country?: unknown;
  /** A full ISO 3166-2 code (`SE-AB`), or only the subdivision part (`AB`), which is joined to `country`. */
  readonly region?: unknown;
  readonly continent?: unknown;
}

const COUNTRY = /^[A-Z]{2}$/;
const NOT_A_COUNTRY = new Set(['T1', 'XX']);
/** ISO 3166-2's subdivision part: one to three letters or digits. */
const SUBDIVISION = /^[A-Z0-9]{1,3}$/;
const CONTINENTS: ReadonlySet<string> = new Set(GEO_CONTINENTS);

const code = (value: unknown): string | null => (typeof value === 'string' && value.trim() !== '' ? value.trim().toUpperCase() : null);

/**
 * The geo the router may assert, from whatever an edge or a test hands over: each field kept only
 * when it is a code of its kind, so the result is always one a reader accepts back unchanged.
 */
export function routedGeo(input: RoutedGeoInput | null | undefined): RoutedGeo {
  if (!input) return EMPTY_ROUTED_GEO;
  const rawCountry = code(input.country);
  const country = rawCountry && COUNTRY.test(rawCountry) && !NOT_A_COUNTRY.has(rawCountry) ? rawCountry : null;
  const rawRegion = code(input.region);
  let region: string | null = null;
  if (country && rawRegion) {
    const dash = rawRegion.indexOf('-');
    const subdivision = dash === -1 ? rawRegion : rawRegion.slice(0, dash) === country ? rawRegion.slice(dash + 1) : null;
    if (subdivision && SUBDIVISION.test(subdivision)) region = `${country}-${subdivision}`;
  }
  const rawContinent = code(input.continent);
  const continent = rawContinent && CONTINENTS.has(rawContinent) ? (rawContinent as GeoContinent) : null;
  return { country, region, continent };
}

/**
 * The headers that assert `geo`, by name: only the fields that normalise to a code. The router
 * writes exactly these, and a local test or dev request that wants a deterministic geo sets
 * exactly these too.
 */
export function routedGeoHeaders(geo: RoutedGeoInput | null | undefined): Record<string, string> {
  const { country, region, continent } = routedGeo(geo);
  const headers: Record<string, string> = {};
  if (country) headers[GEO_COUNTRY_HEADER] = country;
  if (region) headers[GEO_REGION_HEADER] = region;
  if (continent) headers[GEO_CONTINENT_HEADER] = continent;
  return headers;
}

/**
 * The geo the headers assert, judged by the same normaliser the router writes with. It says
 * nothing about WHO set them: call it only on a request whose `x-substrat-*` headers are the
 * router's, which is what `readRoutedGeo` in `@substrat-run/vertical-host` checks first.
 */
export function routedGeoFromHeaders(headers: { get(name: string): string | null }): RoutedGeo {
  return routedGeo({
    country: headers.get(GEO_COUNTRY_HEADER),
    region: headers.get(GEO_REGION_HEADER),
    continent: headers.get(GEO_CONTINENT_HEADER),
  });
}

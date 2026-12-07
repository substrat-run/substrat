import { EMPTY_ROUTED_GEO, routedGeoFromHeaders, type RoutedGeo } from '@substrat-run/contracts';
import { secretMatches } from '@substrat-run/contracts/wire-auth';
import type { HeaderReader, ReadRoutedNodeOptions } from './routed-node.js';

/**
 * Where the client of a routed request is, as the router asserted it (#3708): its country, its
 * ISO 3166-2 region and its continent, as codes, each `null` when the edge could not say.
 *
 * A dispatched worker cannot read `request.cf`, so this is how a hosted vertical learns where a
 * request comes from: for a tax rate per country, a localisation default, an ad per region or a
 * gate per continent. The router writes the edge's estimate of a network address, which a VPN
 * moves, so it never says where a person lives. The headers are unsigned and carry no authority
 * (RFC wire-signing §5): when a signed envelope alone admits the request, the platform's entry hands
 * on any well-formed code under these names, the envelope binds none of them, and the secret check
 * below then passes because the entry set it, not because the geo came from the router. So a value
 * read here may be other than the edge's estimate. Decide nothing on it that a client could not
 * have chosen.
 *
 * Trusted on the same terms as {@link readRoutedNode}, and with the same options: with a secret
 * configured, only when `x-substrat-router` matches it; with none, only when the host opted into
 * unsigned assertions (`allowUnsigned`, set from `ALLOW_DEV_NODE`). Anything else reads as no geo
 * at all. It never throws: a request `readRoutedNode` refuses is refused there, and geo is never a
 * reason of its own to refuse one.
 *
 * Locally there is no router, and nothing strips the headers. A host running with
 * `allowUnsigned` reads them exactly as a request sends them, so a test or a dev request that wants
 * a known geo sets the headers `routedGeoHeaders` (contracts) writes for it, the same ones the
 * router writes. Off the router and without them, the geo is empty, as it is behind the router for
 * a request the edge could not place.
 *
 * Its own file, not `routed-node.ts`, because that one is bundled into the platform's entry in
 * front of every deployed vertical, and this one has no reason to be.
 */
export function readRoutedGeo(headers: HeaderReader, options: ReadRoutedNodeOptions = {}): RoutedGeo {
  const { expectedSecret, allowUnsigned = false } = options;
  const trusted = expectedSecret ? secretMatches(headers.get('x-substrat-router'), expectedSecret) : allowUnsigned;
  return trusted ? routedGeoFromHeaders(headers) : EMPTY_ROUTED_GEO;
}

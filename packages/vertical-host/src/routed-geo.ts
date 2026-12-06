import { EMPTY_ROUTED_GEO, routedGeoFromHeaders, type RoutedGeo } from '@substrat-run/contracts';
import { secretMatches } from '@substrat-run/contracts/wire-auth';
import type { HeaderReader, ReadRoutedNodeOptions } from './routed-node.js';

/**
 * Where the client of a routed request is, as the router asserted it (#3708): its country, its
 * ISO 3166-2 region and its continent, as codes, each `null` when the edge could not say.
 *
 * A dispatched worker cannot read `request.cf`, so this is how a hosted vertical learns where a
 * request comes from: for a tax rate per country, a localisation default, an ad per region or a
 * gate per continent. It is the edge's estimate of a network address, so a VPN moves it: it is the
 * platform's word on where the network address appears to be, never on where a person lives, and
 * it carries no authority (listed so in RFC wire-signing §5, and handed on by the platform's entry
 * when a signed envelope alone admits the request). Decide nothing on it that a client could not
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

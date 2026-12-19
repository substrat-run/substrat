import { matchesOutboundHost } from './outbound-match.js';
import { platformEgressDeny } from './egress-deny.js';
import { isEgressAddressLiteral } from './egress-gate.js';
import { outboundHost } from './outbound-host.js';

/**
 * The rule for a host a connection's customer typed in (#4846), held both when the address is saved
 * and by the egress worker on every request, so the two can never disagree: `https` on port 443, to
 * one public host named by DNS, that is not the platform's own.
 *
 * It judges the text. A public name that answers with a private address gets past it, and is refused
 * by the network the egress worker's `fetch` leaves through.
 */

/** A URL, as the rule reads it: what `URL` answers for these three. */
export interface TypedHostUrl {
  readonly protocol: string;
  readonly hostname: string;
  /** Empty for the scheme's own port, as `URL` writes it. */
  readonly port: string;
}

/**
 * Why a connection may not reach `url`, or `null` when it may. `platformDomains` is what the
 * deployment names as the platform's own, and none named refuses every host: a missing setting must
 * never let the platform be reached.
 */
export function typedHostRefusal(url: TypedHostUrl, platformDomains: readonly string[]): string | null {
  const host = url.hostname;
  if (url.protocol !== 'https:') return `a customer's own server is reached over https only, not ${url.protocol.replace(/:$/, '')}`;
  if (url.port !== '') return `a customer's own server is reached on port 443 only, not ${url.port}`;
  if (isEgressAddressLiteral(host)) return `'${host}' is an IP address, and a customer's own server is reached by its DNS name`;
  if (platformDomains.length === 0) return "this environment does not name the platform's own domains, so no customer's server is reached from it";
  if (matchesOutboundHost(host, platformEgressDeny(platformDomains))) return `'${host}' is a private name, a metadata service or the platform's own`;
  if (host.startsWith('*.') || !outboundHost.safeParse(host).success) return `'${host}' is not a public host name`;
  return null;
}

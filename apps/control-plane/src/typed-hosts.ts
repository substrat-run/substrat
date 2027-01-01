import { parsePlatformBaseDomains } from '@substrat-run/contracts';
import { ConnectionRelayError, type TypedHostDoor } from '@substrat-run/control-plane-api';
import type { MailQuotaDO } from './mail-quota.js';

/**
 * The control plane's half of the address a connection's customer types in (D-98, #4846): the domains it
 * may never name, and the hour's count of new ones.
 */

/** How many addresses its connections do not hold yet one team may try in an hour, every app together. */
export const NEW_ADDRESSES_PER_HOUR = 20;
const HOUR_MS = 60 * 60_000;

export interface TypedHostEnv {
  /** The platform's own domains, as the egress worker names them. Unset: no address is accepted. */
  SUBSTRAT_PLATFORM_DOMAINS?: string;
  MAIL_QUOTA?: DurableObjectNamespace<MailQuotaDO>;
}

/** What a door a person types into hands the relay. The app's own route is never given one. */
export function typedHostDoorFor(env: TypedHostEnv): TypedHostDoor {
  return {
    platformDomains: parsePlatformBaseDomains(env.SUBSTRAT_PLATFORM_DOMAINS),
    // A count that cannot be read refuses, unlike the mail quota's: what it holds back is a request to an
    // address somebody typed, and nothing is lost by asking them to try again.
    attempt: async (tenantId) => {
      const ns = env.MAIL_QUOTA;
      const counted = ns && (await ns.get(ns.idFromName(`typed-host:${tenantId}`)).attempt(NEW_ADDRESSES_PER_HOUR, HOUR_MS).catch(() => undefined));
      if (counted === undefined) throw new ConnectionRelayError('a new address cannot be tried just now; nothing was sent or stored', 503);
      return counted;
    },
  };
}

/**
 * The domains a call's typed host is held to. Every call carries its connection's typed host to the router, and only a
 * connection whose app declares `reaches` has one. No domains named: an empty list, which refuses every address.
 */
export function typedHostsSentBy(env: TypedHostEnv): readonly string[] {
  return parsePlatformBaseDomains(env.SUBSTRAT_PLATFORM_DOMAINS);
}

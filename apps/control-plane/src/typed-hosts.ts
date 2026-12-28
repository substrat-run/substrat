import { parsePlatformBaseDomains } from '@substrat-run/contracts';
import { ConnectionRelayError, type TypedHostDoor } from '@substrat-run/control-plane-api';
import type { MailQuotaDO } from './mail-quota.js';

/**
 * The control plane's half of the address a connection's customer types in (D-98, #4846): the domains it
 * may never name, the hour's count of new ones, and whether a call carries one to the router.
 */

/** How many addresses its connections do not hold yet one team may try in an hour, every app together. */
export const NEW_ADDRESSES_PER_HOUR = 20;
const HOUR_MS = 60 * 60_000;

export interface TypedHostEnv {
  /** The platform's own domains, as the egress worker names them. Unset: no address is accepted. */
  SUBSTRAT_PLATFORM_DOMAINS?: string;
  /**
   * Unset or `on` (case and spaces do not matter): a connector call carries its connection's typed host to the router,
   * and only a connection whose app declares `reaches` has one. `off` stops it; any other value stops it too and is logged. The router's
   * target is strict, so one older than the field refuses every call that has it, and a release deploys this
   * worker before the router: a deployment that runs a router older than the field sets `off` until it is live.
   */
  CONNECTION_TYPED_HOSTS?: string;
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

let unreadValueLogged = false;

/**
 * Whether the switch lets a call carry its typed host: unset is on; `on` and `off` are read without regard to case
 * and spaces; any other value, a blank one included, is OFF and says so once, never ON.
 */
function typedHostsOn(value: string | undefined): boolean {
  if (value === undefined) return true;
  const read = value.trim().toLowerCase();
  if (read === 'on') return true;
  if (read !== 'off' && !unreadValueLogged) {
    unreadValueLogged = true;
    console.warn('CONNECTION_TYPED_HOSTS is neither `on` nor `off`: no call carries a typed host until it is set to one of them.');
  }
  return false;
}

/** The domains a call's typed host is held to, or undefined where no call carries one. */
export function typedHostsSentBy(env: TypedHostEnv): readonly string[] | undefined {
  return typedHostsOn(env.CONNECTION_TYPED_HOSTS) ? parsePlatformBaseDomains(env.SUBSTRAT_PLATFORM_DOMAINS) : undefined;
}

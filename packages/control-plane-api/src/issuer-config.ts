import {
  CLIENT_REDIRECTS_CONFIG_PREFIX,
  DELEGATIONS_CONFIG_PREFIX,
  MCP_RESOURCES_CONFIG_PREFIX,
  PLACES_CONFIG_PREFIX,
  SHARED_ISSUER_CONFIG_KEY,
} from '@substrat-run/contracts';

/**
 * The delivered-config keys only the platform writes (#3177). An issuer applies whatever
 * `/internal/configure` hands it, so these are refused at the plane's `/configure` for a
 * tenant credential minted without `issuerConfig` — today, only the dashboard's carries it.
 *
 * `substrat:auth` is here too: it is an app scope's OIDC client (issuer, client id, secret),
 * so writing it points the app's sign-in at another issuer. The dashboard is its only writer
 * through this route, as it is of the shared-issuer flag beside it. `@substrat-run/vertical-auth`
 * owns that key's constant (`AUTH_CONFIG_KEY`); this package does not depend on it.
 *
 * An entry ending in `:` is a prefix; any other is one exact key.
 */
export const ISSUER_ONLY_CONFIG_KEYS: readonly string[] = [
  DELEGATIONS_CONFIG_PREFIX,
  PLACES_CONFIG_PREFIX,
  MCP_RESOURCES_CONFIG_PREFIX,
  CLIENT_REDIRECTS_CONFIG_PREFIX,
  'substrat:auth',
  SHARED_ISSUER_CONFIG_KEY,
];

/** The issuer-only prefix (or exact key) `key` falls under, or undefined for an ordinary key. */
export function issuerOnlyConfigKeyOf(key: string): string | undefined {
  return ISSUER_ONLY_CONFIG_KEYS.find((k) => (k.endsWith(':') ? key.startsWith(k) : key === k));
}

/**
 * The delivered-config keys only STAFF may send (K-71, K-83). Narrower than the issuer-only
 * keys above: no tenant credential sends one, the dashboard's with `issuerConfig` included,
 * so no team can turn it on for its own auth-server. Refused unconditionally at every door
 * that hands a caller's keys to an instance: `/configure`, the install's `config`, and a
 * managed tenant's `config`.
 *
 * `substrat:partitions` is the auth-server's partition switch (`demos/auth-server/src/
 * partition-switch.ts`, which owns the constant; this package does not depend on it). The
 * issuer itself refuses it once it holds a person, so staff send it to a NEW install: with
 * the provision's config, or a configure before the first sign-in.
 */
export const STAFF_ONLY_CONFIG_KEYS: readonly string[] = ['substrat:partitions'];

/** The first staff-only key among `keys`, or undefined when there is none. */
export function staffOnlyConfigKeyOf(keys: Iterable<string>): string | undefined {
  for (const key of keys) if (STAFF_ONLY_CONFIG_KEYS.includes(key)) return key;
  return undefined;
}

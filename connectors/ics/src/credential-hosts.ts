import { icsFeedUrl } from './feed-url.js';

/**
 * D-81: where a value of each of this connector's credential fields may be sent. Parsed by
 * `@substrat-run/contracts`' `credentialBinding`; the kernel's `credentialBoundFetch` holds a
 * `fetch` to it. A field with no entry is not a secret. `hosts: []` is a value sent nowhere.
 *
 * Structural rather than the contracts type, so this package's peer floor does not move.
 */
export interface CredentialHost {
  hosts: string[];
  methods?: string[];
  paths?: string[];
}

/** The longest path prefix a binding carries (`credentialBindingPath`). */
const PATH_MAX = 200;

/**
 * The secret iCal address is sent only to itself: a `GET` to its own host, at its own path. A
 * redirect elsewhere that carried it is refused by the bound `fetch`. An address this connector
 * would not call is bound nowhere.
 *
 * The guard watches the value as it was pasted. An address pasted as `webcal://…` is fetched as
 * `https://…`, a spelling the request carries and the guard does not watch for; the host and path
 * the connector calls are still the ones {@link icsFeedUrl} judged.
 */
export function icsCredentialHosts(secret: Readonly<Record<string, string>>): Record<string, CredentialHost> {
  try {
    const feed = icsFeedUrl(secret.url ?? '');
    const pathBound = feed.path.length <= PATH_MAX && /^\/[^?#\s]*$/.test(feed.path);
    return { url: { hosts: [feed.host], methods: ['GET'], ...(pathBound ? { paths: [feed.path] } : {}) } };
  } catch {
    return { url: { hosts: [] } };
  }
}

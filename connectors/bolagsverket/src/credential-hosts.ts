import { resolveEndpoints, type BolagsverketConfig } from './config.js';

/**
 * D-81: where a value of each of this connector's credential fields may be sent. The control
 * plane's registration carries it (`credentialHosts`), parsed by `@substrat-run/contracts`'
 * `credentialBinding`; the kernel's `credentialBoundFetch` holds a `fetch` to it. A field with no
 * entry is not a secret. `hosts: []` is a value sent nowhere.
 *
 * Structural rather than the contracts type, so this package's peer floor does not move.
 */
export interface CredentialHost {
  hosts: string[];
  methods?: string[];
  paths?: string[];
}

/**
 * The client secret is sent only in the token request's form body, `POST` to the environment's
 * token URL (`portal.api.bolagsverket.se/oauth2/token` in production). Lookups on the gateway host
 * carry the minted token, never the secret.
 */
export function bolagsverketCredentialHosts(config: BolagsverketConfig = {}): Record<string, CredentialHost> {
  const token = new URL(resolveEndpoints(config).tokenUrl);
  return { clientSecret: { hosts: [token.hostname], methods: ['POST'], paths: [token.pathname] } };
}

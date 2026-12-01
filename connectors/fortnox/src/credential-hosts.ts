import { FORTNOX_OAUTH_BASE } from './api.js';

declare const URL: new (input: string) => { readonly hostname: string; readonly pathname: string };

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
 * The client secret is sent once per token mint, as `Basic` on `POST <oauth>/token`
 * (`apps.fortnox.se/oauth-v1/token`), by the client-credentials mint and by the consent's code
 * exchange. Calls to the API host (`api.fortnox.se`) carry the minted token, never the secret.
 */
export function fortnoxCredentialHosts(options: { oauthBase?: string } = {}): Record<string, CredentialHost> {
  const oauth = new URL(options.oauthBase ?? FORTNOX_OAUTH_BASE);
  const path = `${oauth.pathname.replace(/\/+$/, '')}/token`;
  return { clientSecret: { hosts: [oauth.hostname], methods: ['POST'], paths: [path] } };
}

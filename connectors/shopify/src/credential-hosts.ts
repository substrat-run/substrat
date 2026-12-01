import { shopDomain } from './shop-domain.js';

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
 * The client secret is sent only to mint a token, `POST /admin/oauth/access_token` on the shop's
 * own `<handle>.myshopify.com`, which the connection's `shop` field names. GraphQL calls carry the
 * minted token, never the secret. A credential whose shop does not parse is bound nowhere.
 */
export function shopifyCredentialHosts(secret: Readonly<Record<string, string>>): Record<string, CredentialHost> {
  let hosts: string[] = [];
  try {
    hosts = [shopDomain(secret.shop ?? '')];
  } catch {
    // No shop to send it to: sent nowhere.
  }
  return { clientSecret: { hosts, methods: ['POST'], paths: ['/admin/oauth/access_token'] } };
}

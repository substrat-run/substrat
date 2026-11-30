import { storeBaseUrl } from './store-url.js';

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
 * Both keys ride as `Basic` on every call, to the tenant's own store, so the host is not one this
 * package can name: it is the host the connection's `storeUrl` names, judged by
 * {@link storeBaseUrl}. A credential whose store URL does not parse is bound nowhere. Not narrowed
 * to a path: a WordPress site may answer its REST base under more than one.
 */
export function woocommerceCredentialHosts(secret: Readonly<Record<string, string>>, options: { allowLocalHttp?: boolean } = {}): Record<string, CredentialHost> {
  let hosts: string[] = [];
  try {
    hosts = [new URL(storeBaseUrl(secret.storeUrl ?? '', options)).hostname];
  } catch {
    // No store to send it to: sent nowhere.
  }
  return { consumerKey: { hosts }, consumerSecret: { hosts } };
}

import { STRIPE_API_BASE } from './api.js';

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

/** The restricted key is every call's Bearer token, to the API host (`api.stripe.com`). */
export function stripeCredentialHosts(options: { apiBase?: string } = {}): Record<string, CredentialHost> {
  return { secretKey: { hosts: [new URL(options.apiBase ?? STRIPE_API_BASE).hostname] } };
}

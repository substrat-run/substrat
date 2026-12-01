import { PLANIMA_API_BASE } from './api.js';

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

/** The token is every call's bare `Authorization` header, to the API host (`api.planima.se`). */
export function planimaCredentialHosts(options: { apiBase?: string } = {}): Record<string, CredentialHost> {
  return { token: { hosts: [new URL(options.apiBase ?? PLANIMA_API_BASE).hostname] } };
}

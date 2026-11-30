import { SCRIVE_TESTBED } from './api.js';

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
 * Both secrets ride in every call's OAuth1 PLAINTEXT `authorization` header, to the deployment's
 * Scrive base and nowhere else: production `scrive.com`, the testbed `api-testbed.scrive.com`.
 */
export function scriveCredentialHosts(baseUrl: string = SCRIVE_TESTBED): Record<string, CredentialHost> {
  const hosts = [new URL(baseUrl).hostname];
  return { clientSecret: { hosts }, tokenSecret: { hosts } };
}

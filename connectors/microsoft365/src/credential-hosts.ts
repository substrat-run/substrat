import { LOGIN_BASE, OWN_KEY_FIELD } from './credential.js';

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
 * The client secret is sent only in the token request's form body, `POST` to the sign-in host
 * (`login.microsoftonline.com/<tenant>/oauth2/v2.0/token`). Graph (`graph.microsoft.com`) and
 * SharePoint's upload sessions carry the minted token or their own pre-authorised URL, never the
 * secret. A private key is sent nowhere: what travels is the assertion it signs. That holds for
 * the current key, its successor and the one an owner supplies.
 */
export function microsoft365CredentialHosts(options: { loginBase?: string } = {}): Record<string, CredentialHost> {
  const login = new URL(options.loginBase ?? LOGIN_BASE).hostname;
  return {
    clientSecret: { hosts: [login], methods: ['POST'] },
    privateKey: { hosts: [] },
    nextPrivateKey: { hosts: [] },
    [OWN_KEY_FIELD]: { hosts: [] },
  };
}

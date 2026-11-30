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
 * Nothing: a mail-in connection's only value is its address, which is not a secret from its own
 * tenant, and the connector makes no outbound call.
 */
export const MAIL_IN_CREDENTIAL_HOSTS: Readonly<Record<string, CredentialHost>> = Object.freeze({});

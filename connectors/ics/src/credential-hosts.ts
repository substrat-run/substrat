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

/**
 * The secret iCal address is sent to its own host, by `GET`. A redirect to another host is followed in
 * process: the guard looks for the whole pasted address, and the new host is sent the same path, so it
 * does not refuse the hop. On the connector's script the egress stops it, to the one host it admits; the
 * script then answers that host and nothing else, the platform judges it and calls again with it admitted
 * (here and in the egress together), and a hop to a plain-text address is never sent. An address this
 * connector would not call is bound nowhere.
 *
 * **No path.** A binding is not secret: the control plane shows it on the opened connection, writes
 * its hosts into a log line, and words a refusal (recorded as a failed use) from it. Every provider
 * keeps an address's token in its path, so a path in the binding would put the key in all three.
 * The host and the method are what the guard holds the address to.
 *
 * The guard watches the value as it was pasted. An address pasted as `webcal://…` is fetched as
 * `https://…`, a spelling the request carries and the guard does not watch for; the host the
 * connector calls is still the one {@link icsFeedUrl} judged.
 */
export function icsCredentialHosts(secret: Readonly<Record<string, string>>): Record<string, CredentialHost> {
  try {
    return { url: { hosts: [icsFeedUrl(secret.url ?? '').host], methods: ['GET'] } };
  } catch {
    return { url: { hosts: [] } };
  }
}

import { VERTICAL_CONNECTOR_SESSION_KEY, z, type ConnectorCallConnection } from '@substrat-run/contracts';
import type { ScopeHost, SecretBox } from '@substrat-run/kernel';

/**
 * The key a connection's calls carry so that the connector can seal its own session (D-91, #3476). A
 * connector whose password is injected holds nothing to seal the session that password made with, so one
 * that declares `sessionKey` is handed this instead: random, made by the platform at the first call that
 * needs it, and of no use anywhere else.
 *
 * It is kept in the connection's state, sealed by the control plane's SecretBox, under a key no call
 * carries and no answer writes, and is deleted with the connection.
 *
 * It belongs to ONE credential. The sealed value holds a fingerprint of the credential it was made for,
 * and a call gets the key only for the credential that same call opened. So a person who replaces the
 * credential gets a new key whatever door they used, and what the old one sealed no longer opens.
 * Nothing here puts the key, or the fingerprint, in an error or a log line.
 */

/** How many times a call reads again while another call makes the key. */
const ATTEMPTS = 5;

const stored = z.object({ keyId: z.string(), ciphertext: z.string() }).strict();
const sealedKey = z.object({ purpose: z.literal('connector-session-key'), connectionId: z.string(), credential: z.string(), key: z.string() }).strict();

export async function sessionKeyFor(
  { host, sessionKeyBox: box }: { host: ScopeHost; sessionKeyBox?: SecretBox },
  opened: ConnectorCallConnection,
  /** The connection's credential as it is now. */
  current: () => Promise<ConnectorCallConnection>,
): Promise<string> {
  if (!box) throw new Error(`'${opened.provider}' asks for a session key, and this control plane has no key to keep one with`);
  const of = { tenantId: opened.tenantId };
  const credential = await fingerprintOf(opened.secret);
  for (let attempt = 0; attempt < ATTEMPTS; attempt++) {
    const row = await host.admin.getConnectorState(opened.id, VERTICAL_CONNECTOR_SESSION_KEY, of);
    if (row !== null && row !== undefined) {
      const held = await open(box, opened.id, row);
      if (held.credential === credential) return held.key;
      // Made for another credential. A call that opened the one since replaced must not replace the new one's key.
      if ((await fingerprintOf((await current()).secret)) !== credential) {
        throw new Error(`the credential of connection ${opened.id} was replaced while this call was being made; nothing was sent`);
      }
    }
    const key = base64url(globalThis.crypto.getRandomValues(new Uint8Array(32)));
    const next = await box.seal(JSON.stringify(sealedKey.parse({ purpose: 'connector-session-key', connectionId: opened.id, credential, key })));
    if (await host.admin.swapConnectorState(opened.id, VERTICAL_CONNECTOR_SESSION_KEY, row, stored.parse(next), of)) return key;
  }
  throw new Error(`the session key of connection ${opened.id} is being written by other calls; try again in a moment`);
}

/** Never replaced when it does not open: a control plane given the wrong key would end every session. */
async function open(box: SecretBox, connectionId: string, row: unknown): Promise<z.infer<typeof sealedKey>> {
  try {
    const held = sealedKey.parse(JSON.parse(await box.open(stored.parse(row))));
    if (held.connectionId === connectionId) return held;
  } catch {
    // Not passed on: what failed to open or parse may be in the message.
  }
  throw new Error(`the session key of connection ${connectionId} cannot be opened; disconnect the connection and connect it again`);
}

async function fingerprintOf(secret: Readonly<Record<string, string>>): Promise<string> {
  const text = JSON.stringify(Object.entries(secret).sort(([a], [b]) => (a < b ? -1 : 1)));
  return base64url(new Uint8Array(await globalThis.crypto.subtle.digest('SHA-256', new TextEncoder().encode(text))));
}

const base64url = (bytes: Uint8Array): string => btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');

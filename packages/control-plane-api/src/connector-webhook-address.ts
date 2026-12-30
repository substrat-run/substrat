import { connectionId as connectionIdSchema, connectorWebhookPath, type ConnectionId } from '@substrat-run/contracts';

/**
 * #4806: the platform's mark in a webhook address, `/connectors/webhooks/<connection id>.<mark>`.
 *
 * It says that this control plane handed the address out, so an invented one is refused by calculation
 * alone, in any copy of the worker, before a lookup. It is not the authentication: the provider's
 * signature over the body still is.
 *
 * The mark is HMAC-SHA-256 over the connection id under a key derived by HKDF, with a label of its own,
 * from the control plane's `SECRET_BOX_KEY`: the key its stored credentials are sealed with, so nothing new
 * is set. The dashboard has another key under that binding name and can make no mark. Without the key no
 * signing secret could be opened either. Replacing it ends every address handed out.
 *
 * It covers the id and not the hostname, so an address outlives a change of hostname. All 64 hex
 * characters are kept, in lower case: a log that redacts long hex ids out of a URL then redacts every one.
 */
export const CONNECTOR_WEBHOOK_ADDRESS_PURPOSE = 'substrat-platform:connector-webhook-address:v1';

const ADDRESS = /^([^.]+)\.([0-9a-f]{64})$/;
const enc = new TextEncoder();

async function markKey(boxKey: Uint8Array): Promise<CryptoKey> {
  const base = await crypto.subtle.importKey('raw', new Uint8Array(boxKey), 'HKDF', false, ['deriveKey']);
  return crypto.subtle.deriveKey(
    { name: 'HKDF', hash: 'SHA-256', salt: enc.encode('substrat-platform'), info: enc.encode(CONNECTOR_WEBHOOK_ADDRESS_PURPOSE) },
    base,
    { name: 'HMAC', hash: 'SHA-256', length: 256 },
    false,
    ['sign', 'verify'],
  );
}

/** The path a provider is pointed at for connection `id`, under the control plane's `boxKey`. */
export async function markedWebhookPath(boxKey: Uint8Array, id: ConnectionId): Promise<string> {
  const mark = new Uint8Array(await crypto.subtle.sign('HMAC', await markKey(boxKey), enc.encode(id)));
  return connectorWebhookPath(id, [...mark].map((b) => b.toString(16).padStart(2, '0')).join(''));
}

/** The connection an address names when its mark is right, or undefined. Compared by Web Crypto, in constant time. */
export async function connectionOfWebhookAddress(boxKey: Uint8Array, address: string | undefined): Promise<ConnectionId | undefined> {
  const [, named, mark] = ADDRESS.exec(address ?? '') ?? [];
  const id = connectionIdSchema.safeParse(named);
  if (!id.success || !mark) return undefined;
  const bytes = Uint8Array.from(mark.match(/../g)!, (pair) => Number.parseInt(pair, 16));
  return (await crypto.subtle.verify('HMAC', await markKey(boxKey), bytes, enc.encode(id.data))) ? id.data : undefined;
}

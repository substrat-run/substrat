import { webCryptoSecretBox, type SecretBox } from '@substrat-run/kernel';

/** The 32 bytes of the control plane's own `SECRET_BOX_KEY`, or undefined where it is unset. */
export function secretBoxKeyOf(env: { SECRET_BOX_KEY?: string }): Uint8Array | undefined {
  if (!env.SECRET_BOX_KEY) return undefined;
  const b64 = env.SECRET_BOX_KEY.trim().replace(/-/g, '+').replace(/_/g, '/');
  const padded = b64.padEnd(Math.ceil(b64.length / 4) * 4, '=');
  const key = Uint8Array.from(atob(padded), (ch) => ch.charCodeAt(0));
  if (key.length !== 32) {
    throw new Error(
      `SECRET_BOX_KEY must decode to 32 bytes (got ${key.length}) — use \`openssl rand -base64 32\``,
    );
  }
  return key;
}

/** The connection-secret box (#574), when the seal key is configured — the dashboard's
 *  exact convention (base64/base64url key, labelled key id) so operators set one shape. */
export function secretBoxFor(env: { SECRET_BOX_KEY?: string; SECRET_BOX_KEY_ID?: string }): SecretBox | undefined {
  const key = secretBoxKeyOf(env);
  if (!key) return undefined;
  return webCryptoSecretBox(env.SECRET_BOX_KEY_ID ?? 'sb1', key);
}

import { EncryptJWT, jwtDecrypt } from 'jose';
import {
  FLEET_HEALTH_PATH, fleetDirectoryHealth, fleetHealthKey, type FleetRegionHealth, type FleetRegistry,
} from '@substrat-run/contracts';

type Destination = Pick<FleetRegistry['regions'][number], 'id' | 'baseDomain' | 'platformSecretRef'>;

/** Only contact the registered control host. Never accept a cached or reflected answer. */
export async function pollRegion(
  { id, baseDomain, platformSecretRef }: Destination, bindings: object, send: typeof fetch = fetch,
): Promise<FleetRegionHealth> {
  const secret = Reflect.get(bindings, platformSecretRef);
  if (typeof secret !== 'string' || secret.length < 32) return 'unconfigured';
  try {
    const key = await fleetHealthKey(id, secret);
    const nonce = crypto.randomUUID();
    const body = await new EncryptJWT().setProtectedHeader({ alg: 'dir', enc: 'A256GCM' })
      .setAudience(id).setSubject('probe').setJti(nonce).setIssuedAt().setExpirationTime('30s').encrypt(key);
    const response = await send(`https://control.${baseDomain}${FLEET_HEALTH_PATH}`, {
      method: 'POST', redirect: 'error', body, signal: AbortSignal.timeout(5_000),
    });
    if (response.status !== 200 || !response.body) {
      await response.body?.cancel();
      return 'unreachable';
    }
    // A misrouted host might answer with an entire application bundle.
    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let reply = '';
    for (let chunk = await reader.read(); !chunk.done; chunk = await reader.read()) {
      if (reply.length + chunk.value.byteLength > 2048) {
        await reader.cancel();
        return 'unreachable';
      }
      reply += decoder.decode(chunk.value);
    }
    const { payload } = await jwtDecrypt(reply, key, {
      audience: id, subject: 'health', requiredClaims: ['iat', 'exp'], maxTokenAge: '30s',
      keyManagementAlgorithms: ['dir'], contentEncryptionAlgorithms: ['A256GCM'],
    });
    return payload.jti === nonce ? fleetDirectoryHealth.parse(payload.state) : 'unreachable';
  } catch {
    return 'unreachable';
  }
}

import { EncryptJWT, jwtDecrypt } from 'jose';
import {
  FLEET_HEALTH_PATH, fleetDirectoryHealth, fleetHealthKey, fleetRegionBuild, type FleetRegionBuild, type FleetRegionHealth, type FleetRegistry,
} from '@substrat-run/contracts';
import { RegionRequestNotSent, sendToRegion } from './region-send.js';

type Destination = Pick<FleetRegistry['regions'][number], 'id' | 'baseDomain' | 'platformSecretRef'>;

/** Only contact the registered control host. Never accept a cached or reflected answer. */
export async function pollRegion(destination: Destination, bindings: object, send: typeof fetch = fetch): Promise<FleetRegionHealth> {
  return (await pollRegionStatus(destination, bindings, send)).state;
}

/** The same probe, with what the region's build said about itself: null when it said nothing readable, which is an old region. */
export async function pollRegionStatus(
  { id, baseDomain, platformSecretRef }: Destination, bindings: object, send: typeof fetch = fetch,
): Promise<{ state: FleetRegionHealth; build: FleetRegionBuild | null }> {
  const secret = Reflect.get(bindings, platformSecretRef);
  if (typeof secret !== 'string' || secret.length < 32) return { state: 'unconfigured', build: null };
  try {
    const key = await fleetHealthKey(id, secret);
    const nonce = crypto.randomUUID();
    const body = await new EncryptJWT().setProtectedHeader({ alg: 'dir', enc: 'A256GCM' })
      .setAudience(id).setSubject('probe').setJti(nonce).setIssuedAt().setExpirationTime('30s').encrypt(key);
    // A redirect is not followed: it answers as itself, which is not the 200 below.
    const response = await sendToRegion(send, `https://control.${baseDomain}${FLEET_HEALTH_PATH}`, {
      method: 'POST', redirect: 'manual', body, signal: AbortSignal.timeout(5_000),
    });
    if (response.status !== 200 || !response.body) {
      await response.body?.cancel();
      return { state: 'unreachable', build: null };
    }
    // A misrouted host might answer with an entire application bundle.
    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let reply = '';
    for (let chunk = await reader.read(); !chunk.done; chunk = await reader.read()) {
      if (reply.length + chunk.value.byteLength > 8192) {
        await reader.cancel();
        return { state: 'unreachable', build: null };
      }
      reply += decoder.decode(chunk.value);
    }
    const { payload } = await jwtDecrypt(reply, key, {
      audience: id, subject: 'health', requiredClaims: ['iat', 'exp'], maxTokenAge: '30s',
      keyManagementAlgorithms: ['dir'], contentEncryptionAlgorithms: ['A256GCM'],
    });
    if (payload.jti !== nonce) return { state: 'unreachable', build: null };
    const build = fleetRegionBuild.safeParse(payload.build);
    return { state: fleetDirectoryHealth.parse(payload.state), build: build.success ? build.data : null };
  } catch (error) {
    // Nothing was asked, so the region was not found unreachable.
    if (error instanceof RegionRequestNotSent) throw error;
    return { state: 'unreachable', build: null };
  }
}

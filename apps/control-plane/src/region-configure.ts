import { regionCredential } from './region-credentials.js';
import { RegionRequestNotSent, sendToRegion } from './region-send.js';
import { EncryptJWT } from 'jose';
import { FLEET_CONFIGURE_MAX_BYTES, FLEET_CONFIGURE_PATH, fleetConfigureKey, fleetConfigureRefusal, type Scope } from '@substrat-run/contracts';
import { ControlPlaneError, type VerticalClient } from '@substrat-run/control-plane-api';
import { isPrimaryScope } from '@substrat-run/kernel';

export async function regionalConfig(
  db: D1Database | undefined, scope: Scope, bindings: object, send: typeof fetch = fetch,
): Promise<Pick<VerticalClient, 'configureInstance'> | undefined> {
  const { vertical, tenantId } = scope;
  if (!db || !vertical || !isPrimaryScope(scope)) return undefined;
  const region = await db.prepare(`SELECT id, base_domain, platform_secret_ref FROM fleet_app_placements
    JOIN fleet_tenant_regions USING (tenant_id) JOIN fleet_regions ON fleet_regions.id = region_id
    WHERE tenant_id = ? AND vertical_slug = ?`).bind(tenantId, vertical)
    .first<{ id: string; base_domain: string; platform_secret_ref: string }>();
  if (!region) return undefined;

  // A placement is authoritative even while its key or route is unavailable.
  return {
    async configureInstance(input, { deadlineMs } = {}) {
      // A region answers a delivery with 204 and nothing else, so it cannot say what its issuer
      // enforces (#4395). A question (no entries) is answered here as naming nothing, and not sent.
      if (input.entries.length === 0) return { enforces: [] };
      const signal = AbortSignal.timeout(deadlineMs ?? 10_000);
      const secret = await regionCredential(db, bindings, region.id, 'platform', region.platform_secret_ref).catch(() => undefined);
      if (typeof secret !== 'string' || secret.length < 32 || scope.status !== 'active' || scope.jurisdiction !== 'global' ||
          input.tenantId !== tenantId || input.scopeId !== scope.id) {
        throw new ControlPlaneError(503, 'Regional configuration unavailable');
      }
      const config = { ...input, vertical, deliveryId: crypto.randomUUID(), sentAt: Date.now() };
      const body = await new EncryptJWT({ config }).setProtectedHeader({ alg: 'dir', enc: 'A256GCM' })
        .setAudience(region.id).setIssuedAt(Math.floor(config.sentAt / 1000)).setExpirationTime('30s')
        .encrypt(await fleetConfigureKey(region.id, secret));
      if (body.length > FLEET_CONFIGURE_MAX_BYTES) throw new ControlPlaneError(413, 'Regional configuration too large');
      if (signal.aborted) throw new ControlPlaneError(503, 'Regional configuration unavailable');
      // A redirect is not followed: it answers as itself, which is not the 204 below.
      const result = await sendToRegion(send, `https://control.${region.base_domain}${FLEET_CONFIGURE_PATH}`, {
        method: 'POST', redirect: 'manual', body, signal,
      }).catch((error: unknown) => {
        if (error instanceof RegionRequestNotSent) throw new ControlPlaneError(503, 'Regional configuration not sent.');
        return undefined;
      });
      if (result?.status !== 204) {
        const { status, message } = fleetConfigureRefusal(result?.status);
        throw new ControlPlaneError(status, message);
      }
      return { enforces: [] };
    },
  };
}

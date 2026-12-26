import { regionCredential } from './region-credentials.js';
import { regionUnsupportedOfRelease, type RegionReads } from './region-support.js';
import { EncryptJWT } from 'jose';
import {
  FLEET_DIRECTORY_MAX_BYTES, FLEET_DIRECTORY_PATH, fleetDirectoryKey,
  type FleetDirectory, type PlatformActorId, type TenantId,
} from '@substrat-run/contracts';
import type { HostAdmin } from '@substrat-run/kernel';

interface Destination {
  id: string;
  baseDomain: string;
  platformSecretRef: string;
}

type Directory = Pick<HostAdmin, 'listHostnames'> & RegionReads & {
  readRegionRoute(hostname: string, tenantId: TenantId): Promise<Omit<FleetDirectory['entries'][number], 'hostname'> | undefined>;
};

async function snapshot(db: D1Database, admin: Directory, actor: PlatformActorId, regionId: string): Promise<FleetDirectory> {
  // Order overlapping builds by their first read. The JWT's iat starts the delivery
  // window separately, after the last read, so slow builds cannot jump the queue.
  const startedAt = Date.now();
  // A tenant whose copy cannot catch up may already be suspended. Withdraw
  // all its names, including any collected before the failure, on this pass.
  const unavailable = new Set<TenantId>();
  const withdraw = (tenantId: TenantId) => {
    unavailable.add(tenantId);
    console.error('Region directory tenant unavailable', regionId, tenantId);
  };
  const byHost = new Map<string, FleetDirectory['entries'][number]>();
  const releases = new Map<string, string>();
  // A tenant pin alone never enrolls its other apps.
  const placements = await db.prepare(`SELECT tenant_id, vertical_slug, serving_release, held_release, held_at FROM fleet_app_placements
    JOIN fleet_tenant_regions USING (tenant_id) WHERE region_id = ?`).bind(regionId)
    .all<{ tenant_id: TenantId; vertical_slug: string; serving_release: string | null; held_release: string | null; held_at: string | null }>();
  const writes: D1PreparedStatement[] = [];
  for (const { tenant_id: tenantId, vertical_slug: verticalSlug, serving_release: serving, held_release: heldBefore, held_at: heldAtBefore } of placements.results) {
    if (unavailable.has(tenantId)) continue;
    const hosts = await admin.listHostnames(actor, { tenantId, verticalSlug, status: 'active' })
      .catch(() => { withdraw(tenantId); return []; });
    // What this placement publishes after the loop: the release it serves, or the newer one held back and why.
    let published: string | null = null;
    let held: { release: string; reasons: string[] } | null = null;
    for (const { hostname, scopeId } of hosts) {
      // Recheck identity after listing: the hostname could have been rebound to another tenant.
      const route = await admin.readRegionRoute(hostname, tenantId)
        .catch(() => { withdraw(tenantId); return null; });
      if (route === null) break;
      if (!route) continue;
      const { target } = route;
      let release = route.release;
      // A release the region does not support yet is not sent. The release already serving there stays; with none, the name is left out.
      // A read that fails stops the pass, so the last complete snapshot stays in place.
      const reasons: string[] = held?.release === release ? held.reasons : await regionUnsupportedOfRelease(admin, verticalSlug, release);
      if (reasons.length > 0) {
        held = { release, reasons };
        if (!serving) continue;
        release = serving;
      }
      if (target.region !== null || !target.deploymentRef || !target.primary || target.tenantId !== tenantId ||
          target.scopeId !== scopeId || target.verticalSlug !== verticalSlug) continue;
      // A promote or rebind between two aliases must not install two releases
      // against the same SQLite database. Leave the last complete snapshot in place.
      const prior = releases.get(scopeId);
      if (byHost.has(hostname) || (prior && prior !== release)) throw new Error('Inconsistent region directory');
      releases.set(scopeId, release);
      published = release;
      const entry = { hostname, target, release };
      byHost.set(hostname, entry);
    }
    if (held) {
      writes.push(db.prepare(`UPDATE fleet_app_placements SET held_release = ?, held_reasons = ?, held_at = ?,
        serving_release = COALESCE(?, serving_release) WHERE tenant_id = ? AND vertical_slug = ?`)
        .bind(held.release, JSON.stringify(held.reasons), heldBefore === held.release && heldAtBefore ? heldAtBefore : new Date().toISOString(),
          published, tenantId, verticalSlug));
    } else if (published) {
      writes.push(db.prepare(`UPDATE fleet_app_placements SET serving_release = ?, held_release = NULL, held_reasons = NULL, held_at = NULL
        WHERE tenant_id = ? AND vertical_slug = ?`).bind(published, tenantId, verticalSlug));
    }
  }
  // The directory read includes sibling names. A sibling may have changed hands
  // since that read or may no longer be published, so intersect with this snapshot.
  const entries = [...byHost.values()].filter(entry => !unavailable.has(entry.target.tenantId));
  for (const entry of entries) {
    const { target } = entry;
    entry.target = { ...target, hostnames: target.hostnames.filter(name => {
      const sibling = byHost.get(name)?.target;
      return sibling?.tenantId === target.tenantId && sibling.scopeId === target.scopeId &&
        sibling.verticalSlug === target.verticalSlug;
    }) };
  }
  // What each placement serves and holds is recorded once the whole snapshot has been built, so a pass that stops records nothing.
  if (writes.length) await db.batch(writes);
  return { regionId, startedAt, entries };
}

// A complete snapshot includes withdrawals, even when the last hostname disappeared.
// The region has no credential for, or request-time dependency on, the control plane.
export async function publishRegionDirectories(
  db: D1Database, admin: Directory, actor: PlatformActorId, bindings: object, send: typeof fetch = fetch,
): Promise<void> {
  const regions = await db.prepare(`SELECT id, base_domain AS baseDomain, platform_secret_ref AS platformSecretRef
    FROM fleet_regions`).all<Destination>();
  for (const { id, baseDomain, platformSecretRef } of regions.results) {
    try {
      const secret = await regionCredential(db, bindings, id, 'platform', platformSecretRef);
      if (!secret) continue; // Registration can precede provisioning.
      const directory = await snapshot(db, admin, actor, id);
      const body = await new EncryptJWT({ directory })
        .setProtectedHeader({ alg: 'dir', enc: 'A256GCM' })
        .setAudience(id).setIssuedAt().setExpirationTime('90s')
        .encrypt(await fleetDirectoryKey(id, secret));
      if (body.length > FLEET_DIRECTORY_MAX_BYTES) throw new Error('Region directory too large');
      const response = await send(`https://control.${baseDomain}${FLEET_DIRECTORY_PATH}`, {
        method: 'PUT', redirect: 'error', body, signal: AbortSignal.timeout(10_000),
      });
      if (response.status !== 204) throw new Error('Region refused the directory');
    } catch {
      // One unavailable region must not suppress the next. Never log the payload or key.
      console.error('Region directory publication failed', id);
    }
  }
}

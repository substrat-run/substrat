import { CredentialStoreUnavailable, regionCredential } from './region-credentials.js';
import { pollRegionStatus } from './region-health.js';
import { RegionRequestNotSent, sendToRegion } from './region-send.js';
import { regionRunsOf, regionUnsupportedOfRelease, type RegionReads } from './region-support.js';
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

/**
 * Why a publication failed, as the log says it: a class from this list and nothing else. No address, no text from the
 * host or the storage provider, and no error message, any of which could carry one.
 */
export type PublicationFailure =
  | 'no usable credential'
  | 'credential store unavailable'
  | 'not built' // the directory could not be read together, so nothing was sent
  | 'inconsistent'
  | 'too large'
  | 'not sent' // the request could not be built, so the region was asked nothing
  | 'unreachable'
  | 'timed out'
  | `refused with status ${number}`
  | 'not recorded'; // the region accepted it; what it serves could not be written down

class InconsistentDirectory extends Error {}

type Directory = Pick<HostAdmin, 'listHostnames' | 'listScopes'> & RegionReads & {
  readRegionRoute(hostname: string, tenantId: TenantId): Promise<Omit<FleetDirectory['entries'][number], 'hostname'> | undefined>;
};

async function snapshot(db: D1Database, admin: Directory, actor: PlatformActorId, regionId: string, runs: readonly string[]): Promise<{ directory: FleetDirectory; record: () => Promise<void> }> {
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
  // What the region serves for each scope, as the last answered publication recorded it.
  const known = new Map<string, { serving: string | null; heldRelease: string | null; heldAt: string | null }>();
  for (const r of (await db.prepare(`SELECT r.tenant_id, r.vertical_slug, r.scope_id, r.serving_release, r.held_release, r.held_at
    FROM fleet_region_releases r JOIN fleet_tenant_regions t USING (tenant_id) WHERE t.region_id = ?`).bind(regionId)
    .all<{ tenant_id: string; vertical_slug: string; scope_id: string; serving_release: string | null; held_release: string | null; held_at: string | null }>()).results) {
    known.set([r.tenant_id, r.vertical_slug, r.scope_id].join('\0'), { serving: r.serving_release, heldRelease: r.held_release, heldAt: r.held_at });
  }
  // One verdict per release per pass. A read that fails stops the pass (the last complete snapshot stays), and says which release it was.
  const verdicts = new Map<string, string[]>();
  const verdict = async (vertical: string, release: string) => {
    const key = vertical + '\0' + release;
    let reasons = verdicts.get(key);
    if (!reasons) {
      try { reasons = await regionUnsupportedOfRelease(admin, vertical, release, runs); } catch (error) {
        console.error(JSON.stringify({ event: 'region_directory_manifest_unread', region: regionId, app: vertical, release }));
        throw error;
      }
      verdicts.set(key, reasons);
    }
    return reasons;
  };
  // A tenant pin alone never enrolls its other apps.
  const placements = await db.prepare(`SELECT tenant_id, vertical_slug FROM fleet_app_placements
    JOIN fleet_tenant_regions USING (tenant_id) WHERE region_id = ?`).bind(regionId)
    .all<{ tenant_id: TenantId; vertical_slug: string }>();
  const writes: D1PreparedStatement[] = [];
  for (const { tenant_id: tenantId, vertical_slug: verticalSlug } of placements.results) {
    if (unavailable.has(tenantId)) continue;
    const placement = tenantId + '\0' + verticalSlug;
    const hosts = await admin.listHostnames(actor, { tenantId, verticalSlug, status: 'active' })
      .catch(() => { withdraw(tenantId); return []; });
    // Per scope: the release the region is sent, and the release held back from it with its reasons.
    const seen = new Map<string, { published: string | null; held: { release: string; reasons: string[] } | null }>();
    for (const { hostname, scopeId } of hosts) {
      // Recheck identity after listing: the hostname could have been rebound to another tenant.
      const route = await admin.readRegionRoute(hostname, tenantId)
        .catch(() => { withdraw(tenantId); return null; });
      if (route === null) break;
      if (!route) continue;
      const { target } = route;
      let release = route.release;
      // A release the region does not support yet is not sent. THIS scope's release already serving there stays: another scope's is a
      // different database. A scope that never served is left out.
      const reasons = await verdict(verticalSlug, release);
      let held: { release: string; reasons: string[] } | null = null;
      if (reasons.length > 0) {
        held = { release, reasons };
        const serving = known.get(placement + '\0' + scopeId)?.serving ?? null;
        if (!serving) { seen.set(scopeId, { published: null, held }); continue; }
        release = serving;
      }
      if (target.region !== null || !target.deploymentRef || !target.primary || target.tenantId !== tenantId ||
          target.scopeId !== scopeId || target.verticalSlug !== verticalSlug) continue;
      // A promote or rebind between two aliases must not install two releases
      // against the same SQLite database. Leave the last complete snapshot in place.
      const prior = releases.get(scopeId);
      if (byHost.has(hostname) || (prior && prior !== release)) throw new InconsistentDirectory();
      releases.set(scopeId, release);
      seen.set(scopeId, { published: release, held });
      const entry = { hostname, target, release };
      byHost.set(hostname, entry);
    }
    // A tenant whose names could not all be read changes nothing it has recorded.
    if (unavailable.has(tenantId)) continue;
    const now = new Date().toISOString();
    for (const [scopeId, { published, held }] of seen) {
      writes.push(db.prepare(`INSERT INTO fleet_region_releases (tenant_id, vertical_slug, scope_id, serving_release, held_release, held_reasons, held_at, pass_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT (tenant_id, vertical_slug, scope_id) DO UPDATE SET
        serving_release = COALESCE(excluded.serving_release, serving_release), held_release = excluded.held_release, held_reasons = excluded.held_reasons,
        held_at = CASE WHEN excluded.held_release IS NULL THEN NULL WHEN held_release = excluded.held_release THEN held_at ELSE excluded.held_at END,
        pass_at = excluded.pass_at WHERE excluded.pass_at > pass_at`)
        .bind(tenantId, verticalSlug, scopeId, published, held?.release ?? null, held ? JSON.stringify(held.reasons) : null, held ? now : null, startedAt));
    }
    // A row lives as long as the SCOPE exists on this placement: hostnames decide what is published, never whether a row goes (a name that is pending,
    // verifying or failed for a pass, or a scope with no name left, still has its data and its serving release in the region). So a row is deleted
    // only when the directory no longer lists the scope in any state but reaped, read once for the placement and only when a row of it is not named
    // by this pass. A read that fails or comes back unfinished deletes nothing. No tombstone: scope ids are never used again, and a row an older pass
    // puts back after a newer one deleted it is removed by the next pass's delete.
    // Whoever builds the removal of a placement deletes its rows in fleet_region_releases too, or a placement made again reuses a stale serving release.
    const named = new Set(hosts.map(h => h.scopeId as string));
    const unnamed = [...known.keys()].map(key => key.split('\0')).filter(([t, v, id]) => t === tenantId && v === verticalSlug && !named.has(id!)).map(([, , id]) => id!);
    if (unnamed.length) {
      const existing = await admin.listScopes(actor, { tenantId, vertical: verticalSlug, status: ['provisioning', 'active', 'suspended', 'archiving', 'archived'] })
        .then(list => new Set(list.map(scope => scope.id as string)), () => null);
      for (const scopeId of unnamed) {
        if (existing && !existing.has(scopeId)) {
          writes.push(db.prepare('DELETE FROM fleet_region_releases WHERE tenant_id = ? AND vertical_slug = ? AND scope_id = ? AND pass_at < ?').bind(tenantId, verticalSlug, scopeId, startedAt));
        }
      }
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
  // What each scope serves and holds is recorded only once the region has answered 204 for this snapshot: a send that failed never counts as served,
  // and a pass that dies between the answer and the write finds the same verdicts again on the next one.
  return { directory: { regionId, startedAt, entries }, record: async () => { if (writes.length) await db.batch(writes); } };
}

// A complete snapshot includes withdrawals, even when the last hostname disappeared.
// The region has no credential for, or request-time dependency on, the control plane.
export async function publishRegionDirectories(
  db: D1Database, admin: Directory, actor: PlatformActorId, bindings: object, send: typeof fetch = fetch,
): Promise<void> {
  const regions = await db.prepare(`SELECT id, base_domain AS baseDomain, platform_secret_ref AS platformSecretRef
    FROM fleet_regions ORDER BY id`).all<Destination>();
  for (const { id, baseDomain, platformSecretRef } of regions.results) {
    // Read when asked, not with the list: the pass may have spent a while on the regions before this one, or on building
    // this one, and staff can have paused it meanwhile.
    const paused = () => db.prepare("SELECT 1 FROM fleet_regions WHERE id = ? AND status = 'paused'").bind(id).first();
    // The class of whatever fails next: each step sets it before it starts.
    let failure: PublicationFailure = 'not built';
    try {
      // Staff paused it: it is asked nothing and sent nothing. Its credential is still read, because a scheduled read is
      // what moves a stored credential to a new master key.
      if (await paused()) {
        await regionCredential(db, bindings, id, 'platform', platformSecretRef)
          .catch(() => console.warn('Region credential could not be read while paused', id));
        continue;
      }
      failure = 'no usable credential';
      const secret = await regionCredential(db, bindings, id, 'platform', platformSecretRef);
      if (!secret) continue; // Registration can precede provisioning.
      const key = await fleetDirectoryKey(id, secret);
      failure = 'not built';
      // What the region's build runs, asked before the pass is judged by it. A region that answers without a build is an old one and runs
      // nothing. One that does not answer keeps what it last said, which ages out of use (`regionRunsOf`).
      const status = await pollRegionStatus({ id, baseDomain, platformSecretRef }, { [platformSecretRef]: secret }, send);
      if (status.state !== 'unreachable' && status.state !== 'unconfigured') {
        await db.prepare(`INSERT INTO fleet_region_status (region_id, build, answered_at) VALUES (?, ?, ?)
          ON CONFLICT (region_id) DO UPDATE SET build = excluded.build, answered_at = excluded.answered_at`)
          .bind(id, status.build ? JSON.stringify(status.build) : null, new Date().toISOString()).run();
      }
      const { directory, record } = await snapshot(db, admin, actor, id, await regionRunsOf(db, id));
      const body = await new EncryptJWT({ directory })
        .setProtectedHeader({ alg: 'dir', enc: 'A256GCM' })
        .setAudience(id).setIssuedAt().setExpirationTime('90s')
        .encrypt(key);
      if (body.length > FLEET_DIRECTORY_MAX_BYTES) {
        failure = 'too large';
        throw new Error();
      }
      // A pause made while this directory was built keeps it here: the region's 45 minutes count from the last one sent.
      failure = 'not built';
      if (await paused()) continue;
      failure = 'unreachable';
      // A redirect is not followed: it answers as itself, which is not the 204 below.
      const response = await sendToRegion(send, `https://control.${baseDomain}${FLEET_DIRECTORY_PATH}`, {
        method: 'PUT', redirect: 'manual', body, signal: AbortSignal.timeout(10_000),
      }).catch((error: unknown) => {
        failure = (error as { name?: unknown } | null)?.name === 'TimeoutError' ? 'timed out' : 'unreachable';
        throw error;
      });
      if (response.status !== 204) {
        failure = `refused with status ${response.status}`;
        throw new Error();
      }
      failure = 'not recorded';
      await record();
      // The region has the directory by now: a failure to note it is its own line and does not read as a failed publication.
      await db.prepare(`INSERT INTO fleet_region_status (region_id, accepted_pass_at) VALUES (?, ?)
        ON CONFLICT (region_id) DO UPDATE SET accepted_pass_at = excluded.accepted_pass_at`).bind(id, new Date().toISOString()).run()
        .catch(() => console.error('Region directory accepted, but the time of it could not be recorded', id));
    } catch (error) {
      // One unavailable region must not suppress the next. Never log the payload, the key or the error itself.
      console.error('Region directory publication failed', id, error instanceof InconsistentDirectory ? 'inconsistent'
        : error instanceof CredentialStoreUnavailable ? 'credential store unavailable'
        : error instanceof RegionRequestNotSent ? 'not sent' : failure);
    }
  }
}

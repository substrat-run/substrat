import { credentialInsert, deployKeyElsewhere, deployKeyRefusal, publicDeployment, regionCredential, regionNodeCredentials, type Envelope, type RegionNodeSecrets } from './region-credentials.js';
import { fleetRegionBuild } from '@substrat-run/contracts';
import { pollRegion } from './region-health.js';
import { deployRegion } from './region-deploy.js';
import { Hono } from 'hono';
import {
  FLEET_DIRECTORY_TTL_MS, fleetAppPlacement, fleetRegionPause, fleetRegionSubmission, regionUnsupportedSentence,
  type FleetRegionPauseAudit, type FleetRegionSubmission, type FleetRegistry, type PlatformActorId, type Scope,
  type ScopeId, type TenantId,
} from '@substrat-run/contracts';
import { isPrimaryScope } from '@substrat-run/kernel';
import { refuse, refuseStatus } from './problem.js';
import { regionNodeDifference, regionRunsOf, regionUnsupportedOfRelease, type RegionReads } from './region-support.js';

type Region = FleetRegistry['regions'][number];
type RegistryRow = Omit<Region, 'nodes' | 'deployment' | 'encrypted'> &
  (Envelope | { key_version: null; wrapped_key: null; ciphertext: null });
type Placement = FleetRegistry['placements'][number];

function reportOf(row: { build: string | null; answered_at: string | null; accepted_pass_at: string | null } | undefined, expected: string[]) {
  if (!row) return null;
  const parsed = row.build ? fleetRegionBuild.safeParse(JSON.parse(row.build)) : undefined;
  const build = parsed?.success ? parsed.data : null;
  return { build, answeredAt: row.answered_at, acceptedPassAt: row.accepted_pass_at, ...(build ? { nodeDifference: regionNodeDifference(expected, build.registered) } : {}) };
}

async function registry(db: D1Database, bindings: object): Promise<FleetRegistry> {
  const [regions, nodes, placements, held, statuses] = await db.batch([
    db.prepare(`SELECT id, provider, zone, bucket, bucket_region AS bucketRegion, endpoint,
      base_domain AS baseDomain, status, bucket_key_ref AS bucketKeyRef, platform_secret_ref AS platformSecretRef,
      key_version, wrapped_key, ciphertext
      FROM fleet_regions LEFT JOIN fleet_region_credentials ON region_id = fleet_regions.id ORDER BY id`),
    db.prepare('SELECT region_id AS regionId, node_id AS nodeId FROM fleet_region_nodes ORDER BY node_id'),
    db.prepare(`SELECT tenant_id AS tenantId, vertical_slug AS vertical, region_id AS regionId
      FROM fleet_app_placements JOIN fleet_tenant_regions USING (tenant_id) ORDER BY tenant_id, vertical_slug`),
    db.prepare(`SELECT tenant_id, vertical_slug, scope_id, serving_release, held_release, held_reasons, held_at FROM fleet_region_releases
      WHERE held_release IS NOT NULL ORDER BY held_at, scope_id`),
    db.prepare('SELECT region_id, build, answered_at, accepted_pass_at FROM fleet_region_status'),
  ]) as [D1Result<RegistryRow>, D1Result<{ regionId: string; nodeId: string }>, D1Result<Placement>, D1Result<{ tenant_id: string; vertical_slug: string; scope_id: string; serving_release: string | null; held_release: string; held_reasons: string; held_at: string }>, D1Result<{ region_id: string; build: string | null; answered_at: string | null; accepted_pass_at: string | null }>];
  return {
    regions: await Promise.all(regions.results.map(async ({ key_version, wrapped_key, ciphertext, ...r }) => {
      const envelope = key_version === null ? null : { key_version, wrapped_key, ciphertext };
      return {
        ...r, ...(envelope ? { encrypted: true } : {}),
        deployment: await publicDeployment(bindings, r, envelope),
        nodes: nodes.results.filter(n => n.regionId === r.id).map(n => n.nodeId),
        report: reportOf(statuses.results.find(row => row.region_id === r.id), nodes.results.filter(n => n.regionId === r.id).map(n => n.nodeId)),
      };
    })),
    placements: placements.results.map((p) => {
      const rows = held.results.filter((h) => h.tenant_id === p.tenantId && h.vertical_slug === p.vertical);
      return rows.length === 0 ? p : { ...p, held: rows.map((h) => ({
        scopeId: h.scope_id, release: h.held_release, reasons: JSON.parse(h.held_reasons) as string[], since: h.held_at, serving: h.serving_release === h.held_release,
      })) };
    }),
  };
}

/**
 * Register a region, its nodes and its sealed credentials in one batch. The staff route and a
 * provisioning run's register step (#4646) both write through here, so the two cannot part.
 */
export async function insertRegion(
  db: D1Database, bindings: object, input: FleetRegionSubmission, actor: PlatformActorId, nodeSecrets: RegionNodeSecrets = {},
): Promise<'inserted' | 'conflict' | 'unsealable' | { readonly refused: string }> {
  const { id, provider, zone, bucket, bucketRegion, endpoint, baseDomain, nodes } = input;
  const prefix = 'REGION_' + id.toUpperCase().replaceAll('-', '_');
  // One deploy key per region: a deploy meant for one must never reach another's bucket. Checked before the
  // insert, and again after it, since two registrations at once could both pass the first check. A run's
  // retry that finds its own row has the after-insert rule run again, whichever check finds the other holder.
  const publicKey = input.credentials?.publicKey;
  if (publicKey) {
    const before = await deployKeyElsewhere(db, bindings, id, publicKey);
    if (before) return (await ownRow(db, bindings, input, nodeSecrets)) ? ((await firstHolderKeeps(db, bindings, id, publicKey)) ?? 'conflict') : { refused: deployKeyRefusal(before) };
  }
  const inserts = await credentialInsert(db, bindings, input, nodeSecrets).catch(() => null);
  if (!inserts) return 'unsealable';
  try {
    await db.batch([
      db.prepare(`INSERT INTO fleet_regions
        (id, provider, zone, bucket, bucket_region, endpoint, base_domain, bucket_key_ref, platform_secret_ref, added_by)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).bind(
        id, provider, zone, bucket, bucketRegion, endpoint, baseDomain, prefix + '_BUCKET_KEY', prefix + '_PLATFORM_SECRET', actor,
      ),
      ...inserts,
      ...nodes.map(node => db.prepare('INSERT INTO fleet_region_nodes (region_id, node_id) VALUES (?, ?)').bind(id, node)),
    ]);
  } catch (error) {
    if (!String(error).includes('UNIQUE constraint failed')) throw error;
    // A run's retry over a row it wrote itself (the same id and bucket, and the nodes' key it sealed) has
    // the same after-insert rule run again: an attempt that wrote its rows and stopped before the rule must
    // not keep a key another region held first. Any other row is someone else's and is never touched.
    if (!publicKey || !(await ownRow(db, bindings, input, nodeSecrets))) return 'conflict';
    return (await firstHolderKeeps(db, bindings, id, publicKey)) ?? 'conflict';
  }
  if (publicKey) {
    const refused = await firstHolderKeeps(db, bindings, id, publicKey);
    if (refused) return refused;
  }
  return 'inserted';
}

/**
 * Whether the region row under this id is one a run wrote itself: the same bucket, and the nodes' key id the
 * run seals. The staff route seals none, so no row is ever its own to take back.
 */
async function ownRow(db: D1Database, bindings: object, input: FleetRegionSubmission, nodeSecrets: RegionNodeSecrets): Promise<boolean> {
  if (nodeSecrets.nodeKeyId === undefined) return false;
  const held = await regionNodeCredentials(db, bindings, input.id);
  return held.ok && held.bucket === input.bucket && held.nodeKeyId === nodeSecrets.nodeKeyId;
}

/**
 * After a region's rows are written: when another region holds the same deploy public key and was registered
 * first (or cannot be read), the later region takes back only its own rows, by the rowid rule, and is refused.
 */
async function firstHolderKeeps(db: D1Database, bindings: object, id: string, publicKey: string): Promise<{ readonly refused: string } | undefined> {
  const after = await deployKeyElsewhere(db, bindings, id, publicKey);
  const mine = await db.prepare('SELECT rowid FROM fleet_regions WHERE id = ?').bind(id).first<{ rowid: number }>();
  if (after && ('unreadable' in after || !mine || after.rowid < mine.rowid)) {
    await db.batch([
      // A publication pass may have written this row since the insert; it references the region, so it goes first.
      db.prepare('DELETE FROM fleet_region_status WHERE region_id = ?').bind(id),
      db.prepare('DELETE FROM fleet_region_nodes WHERE region_id = ?').bind(id),
      db.prepare('DELETE FROM fleet_region_credentials WHERE region_id = ?').bind(id),
      db.prepare('DELETE FROM fleet_regions WHERE id = ?').bind(id),
    ]);
    return { refused: deployKeyRefusal(after) };
  }
  return undefined;
}

interface StaffRegistry {
  bindings: { PLATFORM_DRAIN_KICK?: DurableObjectNamespace };
  db: D1Database | undefined;
  staff: ((request: Request) => Promise<PlatformActorId | null>) | undefined;
  scope: (actor: PlatformActorId, tenant: TenantId, id: ScopeId) => Promise<Scope | undefined>;
  /** The release a region would be sent for this installation now, or undefined when its names route to none. */
  releaseOf: (actor: PlatformActorId, tenant: TenantId, id: ScopeId) => Promise<string | undefined>;
  manifestOf: RegionReads['manifestOf'];
  /** The active scopes of one tenant's installation of an app, previews and forks included. */
  activeScopes: (actor: PlatformActorId, tenant: TenantId, vertical: string) => Promise<Scope[]>;
  /** The admin-log row of a pause or resume. A throw leaves the region as it was. */
  recordPause: (actor: PlatformActorId, entry: FleetRegionPauseAudit) => Promise<void>;
}

/**
 * The scopes a region is there to serve: the active primary scopes of every installation placed in it, less those pinned to a
 * jurisdiction, which are never published to a region.
 */
async function liveScopesIn(
  db: D1Database, regionId: string, actor: PlatformActorId, activeScopes: StaffRegistry['activeScopes'],
): Promise<number> {
  const placed = await db.prepare(`SELECT tenant_id AS tenantId, vertical_slug AS vertical
    FROM fleet_app_placements JOIN fleet_tenant_regions USING (tenant_id) WHERE region_id = ?`)
    .bind(regionId).all<{ tenantId: TenantId; vertical: string }>();
  let count = 0;
  for (const { tenantId, vertical } of placed.results) {
    count += (await activeScopes(actor, tenantId, vertical))
      .filter(scope => isPrimaryScope(scope) && (scope.jurisdiction == null || scope.jurisdiction === 'global')).length;
  }
  return count;
}

// Only a rostered person may see infrastructure metadata or record placement.
export function fleetRegionRoutes({ db, staff, scope, bindings, releaseOf, manifestOf, activeScopes, recordPause }: StaffRegistry) {
  const routes = new Hono<{ Variables: { actor: PlatformActorId; db: D1Database } }>();
  routes.use('*', async (c, next) => {
    if (!db) return refuseStatus(501, 'No fleet registry bound.');
    const actor = await staff?.(c.req.raw);
    if (!actor) return refuse('unauthenticated', 'Staff sign-in required.');
    if (c.req.method === 'POST' && c.req.header('content-type')?.split(';')[0]?.trim() !== 'application/json') {
      return refuse('validation_failed', 'Expected a JSON request.');
    }
    c.set('actor', actor);
    c.set('db', db);
    return next();
  });

  routes.get('/', async c => {
    c.header('Cache-Control', 'no-store');
    return c.json(await registry(c.var.db, bindings));
  });

  routes.post('/', async c => {
    const input = fleetRegionSubmission.safeParse(await c.req.json().catch(() => null));
    if (!input.success) return refuse('validation_failed', 'Invalid region fields. Check ' +
      input.error.issues.map(i => i.path.join('.') || 'registration').join(', ') + '.');
    const inserted = await insertRegion(c.var.db, bindings, input.data, c.var.actor);
    if (inserted === 'unsealable') return refuseStatus(503, 'Regional credential encryption unavailable.');
    if (inserted === 'conflict') return refuse('conflict', 'Region, domain or bucket already registered.');
    if (typeof inserted === 'object') return refuse('conflict', inserted.refused);
    const { db } = c.var;
    return c.json(await registry(db, bindings), 201);
  });

  routes.get('/:id/health', async c => {
    const region = await c.var.db.prepare(`SELECT id, base_domain AS baseDomain, platform_secret_ref AS platformSecretRef
      FROM fleet_regions WHERE id = ?`).bind(c.req.param('id')).first<Pick<Region, 'id' | 'baseDomain' | 'platformSecretRef'>>();
    if (!region) return refuse('not_found', 'Unknown fleet region.');
    c.header('Cache-Control', 'no-store');
    const secret = await regionCredential(c.var.db, bindings, region.id, 'platform', region.platformSecretRef).catch(() => undefined);
    return c.json({ state: await pollRegion(region, { [region.platformSecretRef]: secret }) });
  });

  routes.post('/:id/deploy', async c => {
    const region = await c.var.db.prepare(`SELECT id, bucket, bucket_region AS bucketRegion, endpoint, bucket_key_ref AS bucketKeyRef
      FROM fleet_regions WHERE id = ?`).bind(c.req.param('id')).first<Pick<Region, 'id' | 'bucket' | 'bucketRegion' | 'endpoint' | 'bucketKeyRef'>>();
    if (!region) return refuse('not_found', 'Unknown fleet region.');
    const key = await regionCredential(c.var.db, bindings, region.id, 'bucket', region.bucketKeyRef).catch(() => undefined);
    const response = await deployRegion(region, {
      PLATFORM_DRAIN_KICK: bindings.PLATFORM_DRAIN_KICK, [region.bucketKeyRef]: key,
    }, c.req.raw);
    console.log(JSON.stringify({ operation: 'deployRegion', region: region.id, actor: c.var.actor, status: response.status }));
    return response;
  });

  // D-77. A paused region is asked nothing and sent nothing (`publishRegionDirectories`), so its router keeps the
  // directory it last accepted until that is FLEET_DIRECTORY_TTL_MS old and then stops resolving the names in it.
  routes.post('/:id/pause', async c => {
    const input = fleetRegionPause.safeParse(await c.req.json().catch(() => null));
    if (!input.success) return refuse('validation_failed', 'Expected a JSON object, with acknowledgeScopes when live scopes are placed there.');
    const { db, actor } = c.var;
    const region = await db.prepare('SELECT id, status FROM fleet_regions WHERE id = ?')
      .bind(c.req.param('id')).first<{ id: string; status: string }>();
    if (!region) return refuse('not_found', 'Unknown fleet region.');
    if (region.status !== 'paused') {
      const placedScopes = await liveScopesIn(db, region.id, actor, activeScopes);
      if (placedScopes > 0 && input.data.acknowledgeScopes !== placedScopes) {
        return refuse('conflict', `Live scopes placed in this region: ${placedScopes}. Suspensions, hostname changes and releases ` +
          `stop reaching a paused region at once. Within ${FLEET_DIRECTORY_TTL_MS / 60_000} minutes it stops serving those scopes, ` +
          'and configuration changes for them fail. To pause anyway, name that number (acknowledgeScopes).');
      }
      // The row first: a region is never paused without one.
      await recordPause(actor, { regionId: region.id, paused: true, placedScopes });
      await db.prepare("UPDATE fleet_regions SET status = 'paused' WHERE id = ?").bind(region.id).run();
    }
    return c.json(await registry(db, bindings));
  });

  routes.post('/:id/resume', async c => {
    const { db, actor } = c.var;
    const region = await db.prepare('SELECT id, status FROM fleet_regions WHERE id = ?')
      .bind(c.req.param('id')).first<{ id: string; status: string }>();
    if (!region) return refuse('not_found', 'Unknown fleet region.');
    if (region.status !== 'paused') return c.json(await registry(db, bindings));
    await recordPause(actor, { regionId: region.id, paused: false });
    await db.prepare("UPDATE fleet_regions SET status = 'registered' WHERE id = ?").bind(region.id).run();
    return c.json({ ...await registry(db, bindings), notice: 'Nothing has been sent yet: the next three-minute pass sends this region its directory.' });
  });

  routes.post('/placements', async c => {
    const input = fleetAppPlacement.safeParse(await c.req.json().catch(() => null));
    if (!input.success) return refuse('validation_failed', 'Expected a region, tenant, scope and app.');
    const { tenantId, scopeId, vertical, regionId } = input.data;
    const { db, actor } = c.var;
    const record = await scope(actor, tenantId, scopeId);
    if (!record || record.vertical !== vertical || record.status !== 'active' || record.kind === 'preview' || record.forkedFrom) {
      return refuse('not_found', 'No active installation for this tenant and app.');
    }
    if (record.jurisdiction != null && record.jurisdiction !== 'global') {
      return refuse('conflict', 'Region placement cannot guarantee this installation’s jurisdiction.');
    }
    // Nothing is sent to a paused region, so nothing new is placed in one.
    if (await db.prepare("SELECT 1 FROM fleet_regions WHERE id = ? AND status = 'paused'").bind(regionId).first()) {
      return refuse('conflict', 'This region is paused. Resume it before placing an app there.');
    }
    // An app whose release uses what regions do not support yet is not placed: it would run half there.
    const release = await releaseOf(actor, tenantId, scopeId);
    // An installation no name routes yet has no release to judge; the directory judges each one it publishes.
    const unsupported = release ? await regionUnsupportedOfRelease({ manifestOf }, vertical, release, await regionRunsOf(db, regionId)) : [];
    if (unsupported.length) return refuse('conflict', regionUnsupportedSentence(unsupported));
    // A tenant's first placement pins the region. Test the pin in the same transaction
    // as the app insert, even when two operators race to place different apps.
    const [, placed] = await db.batch([
      db.prepare(`INSERT INTO fleet_tenant_regions (tenant_id, region_id, added_by)
        SELECT ?, id, ? FROM fleet_regions WHERE id = ? AND status != 'paused' ON CONFLICT (tenant_id) DO NOTHING`).bind(tenantId, actor, regionId),
      db.prepare(`INSERT INTO fleet_app_placements (tenant_id, vertical_slug, added_by)
        SELECT tenant_id, ?, ? FROM fleet_tenant_regions WHERE tenant_id = ? AND region_id = ?
          AND EXISTS (SELECT 1 FROM fleet_regions WHERE id = region_id AND status != 'paused')
        ON CONFLICT (tenant_id, vertical_slug) DO NOTHING`).bind(vertical, actor, tenantId, regionId),
    ]);
    if (!placed!.meta.changes) return refuse('conflict', 'Check the registered region and existing tenant and app placements.');
    return c.json(await registry(db, bindings), 201);
  });
  return routes;
}

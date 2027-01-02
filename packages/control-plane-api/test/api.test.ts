import { createControlPlaneApi } from './setup/build-fixtures.js';
import { describe, it, expect, beforeAll, afterAll, afterEach, vi } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import type { DirectoryCopyReferenceReadout, DirectoryCopyReferenceSummary } from '@substrat-run/contracts';
import { join } from 'node:path';
import { SqliteScopeHost } from '@substrat-run/adapter-sqlite';
import { PRE_PROMOTE_SNAPSHOT_TTL_MS, readSweepMarker, scopeNotHeldRefusal, setSweepFailing, SIBLING_OF_HOME_REASON, ulid, webCryptoSecretBox } from '@substrat-run/kernel';
import { KERNEL_SCOPE_MARK, PLATFORM_BROKER_PEER_FINISH_MARK, PLATFORM_BROKER_PEER_HANDOVER_MARK, PLATFORM_BROKER_SWEEP_HANDOFF_MARK, PLATFORM_DELIVERY_BROKER_KEY, PLATFORM_IDENTITY_PROVIDER, PLATFORM_LAKE_PRUNE_ASK_MARK, PLATFORM_LAKE_PRUNE_JUDGED_MARK, PLATFORM_LAKE_PRUNE_HANDOFF_MARK, PLATFORM_SWEEP_HOST_KEY, assetHash, deployManifest, migrationDigestOf, permissionDigestOf, connectionId, denialFilter, orgId, permissionKey, platformActorId, principalId, scopeId, tenantId, type EntitlementGrant, type ScopeId, type ScopeBackup, type ScopeDump, type ScopeDumpTable } from '@substrat-run/contracts';
import { moduleManifest, PLATFORM_BUILD_ADMISSION_NOTE, PROBLEM_CONTENT_TYPE, problemForStatus } from '@substrat-run/contracts';
import { denialLogQuery, type ControlPlaneApiOptions } from '../src/api.js';
import { takeNonProblemRefusals } from './setup/problem-tripwire.js';
import { heldManifest, heldVersion } from './held-manifest.js';
import {
  hasSweeper,
  BUNDLE_NOT_ADMITTED_REASON,
  ControlPlaneError,
  DeployUploadError,
  DEV_ACTOR_HEADER,
  LOGS_INCOMPLETE_HEADER,
  LOGS_EMPTY_REASON_HEADER,
  REQUEST_SEARCH_NOT_COUNTED,
  TENANT_SERIES_SCOPE_CAP,
  UNSAFE_devPlatformActorAuth,
  VerticalClient,
  deploymentRefFor,
  reconcilePayloadFor,
  reviewedEntityGrants,
  stableDeploymentRefFor,
  type RecentLogEvent,
  type ScopeBackupStore,
  ControlPlaneStaffClient,
  createR2BackupStore,
} from '../src/index.js';
import { fakeBucket } from './fake-r2-bucket.js';
import { createR2DirectoryBackupStore } from '../src/r2-backups.js';
import type { PlatformRetention } from '../src/platform-runtime.js';
import { NO_SERVICE_ACCOUNTS } from './no-service-accounts.js';
import { storeMarks } from './helpers/store-marks.js';

const marked = storeMarks();

/**
 * The transport contract (control-plane.md §4.5). These drive the HTTP surface
 * end-to-end against a real adapter — the routes, the Zod boundary, the error
 * mapping, and the one property the whole surface exists to preserve: the actor
 * is stamped from the authenticated request and cannot be supplied by the caller.
 */
const EMPTY_REGISTRY_DIGEST = await permissionDigestOf({ permissions: [], roles: [], entityGrants: [] });

describe('control-plane API', () => {
  let dir: string;
  let host: SqliteScopeHost;
  let app: ReturnType<typeof createControlPlaneApi>;

  const staff = platformActorId.parse(ulid());
  const t1 = tenantId.parse(ulid());
  const t2 = tenantId.parse(ulid());
  const s1 = scopeId.parse(ulid());

  const auth = { [DEV_ACTOR_HEADER]: staff, 'content-type': 'application/json' };
  const req = (path: string, init?: RequestInit) =>
    app.request(path, { headers: auth, ...init });
  const json = (path: string, method: string, body?: unknown) =>
    app.request(path, { method, headers: auth, body: body === undefined ? undefined : JSON.stringify(body) });

  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), 'cp-api-'));
    // The #592 test stores a (fake) connection credential, which requires a SecretBox.
    host = new SqliteScopeHost({ dir, secretBox: webCryptoSecretBox('test-key', new Uint8Array(32).fill(7)) });
    app = createControlPlaneApi({ host, authenticate: UNSAFE_devPlatformActorAuth() });
  });

  afterAll(async () => {
    await host.close();
    rmSync(dir, { recursive: true, force: true });
  });

  // -- the actor seam (§4.4/§6) ---------------------------------------------

  it('refuses every request without an actor, fail closed', async () => {
    const bare = await app.request('/tenants');
    expect(bare.status).toBe(401);
    // A write is refused before it reaches the host, not after.
    const write = await app.request('/tenants', {
      method: 'POST',
      body: JSON.stringify({ id: tenantId.parse(ulid()), slug: 'ghost', name: 'Ghost' }),
    });
    expect(write.status).toBe(401);
    expect(await host.admin.listTenants(staff)).toHaveLength(0);
  });

  it('refuses a malformed actor rather than writing it to the log', async () => {
    const res = await app.request('/tenants', { headers: { [DEV_ACTOR_HEADER]: 'not-a-ulid' } });
    expect(res.status).toBe(401);
  });

  it('stamps the audit actor from the request — a body actor cannot forge it', async () => {
    const impostor = platformActorId.parse(ulid());
    const res = await json('/tenants', 'POST', {
      id: t1,
      slug: 'acme-co',
      name: 'Acme Co',
      // There is no route that accepts an actor; this rides along to prove it is
      // dropped at the Zod boundary rather than reaching the audit row (§4.4:
      // stamped platform-side, "never supplied by the caller").
      actor: impostor,
    });
    expect(res.status).toBe(201);

    const rows = (await host.admin.auditLog(staff, { tenantId: t1 })).filter(
      (r) => r.action === 'createTenant',
    );
    expect(rows).toHaveLength(1);
    expect(rows[0]!.actor).toBe(staff);
    expect(rows[0]!.actor).not.toBe(impostor);
  });

  // -- tenant registry (§4.1) -----------------------------------------------

  it('creates a tenant, idempotently, and reads it back', async () => {
    const again = await json('/tenants', 'POST', { id: t1, slug: 'acme-co', name: 'Acme Co' });
    expect(again.status).toBe(201); // idempotent — a no-op, not an error

    const got = await req(`/tenants/${t1}`);
    expect(got.status).toBe(200);
    expect(await got.json()).toMatchObject({ id: t1, slug: 'acme-co', status: 'active' });

    const list = (await (await req('/tenants')).json()).entries;
    expect(list).toHaveLength(1);
  });

  it('maps a tenant slug collision to 409', async () => {
    const res = await json('/tenants', 'POST', {
      id: tenantId.parse(ulid()),
      slug: 'acme-co',
      name: 'Impostor',
    });
    expect(res.status).toBe(409);
    expect((await res.json()).error).toMatch(/already taken/);
  });

  it('maps an unknown tenant to 404', async () => {
    expect((await req(`/tenants/${tenantId.parse(ulid())}`)).status).toBe(404);
  });

  it('rejects a malformed body at the Zod boundary with 400', async () => {
    const res = await json('/tenants', 'POST', { id: 'nope', slug: 'x', name: '' });
    expect(res.status).toBe(400);
    // #113 phase 4: a problem document, and the field list is IN it. This used to answer
    // `{ error: 'invalid request', issues: <zod's own array> }` — a sentence that named
    // no field beside a shape nothing documented.
    expect(res.headers.get('content-type')).toBe('application/problem+json');
    const body = (await res.json()) as {
      code?: string;
      errors?: { path: string; message: string }[];
      error?: string;
    };
    expect(body.code).toBe('validation_failed');
    expect(body.errors?.map((e) => e.path)).toContain('id');
    // The deprecated duplicate still rides along, so a client reading `{ error }` works.
    expect(body.error).toBe('the input did not parse');
  });

  it('transitions tenant status', async () => {
    const res = await json(`/tenants/${t1}/status`, 'PATCH', { status: 'suspended' });
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ status: 'suspended' });
    await json(`/tenants/${t1}/status`, 'PATCH', { status: 'active' });
  });

  it('renames a tenant display name; the slug stays put', async () => {
    const before = (await (await req(`/tenants/${t1}`)).json()) as { slug: string };
    const res = await json(`/tenants/${t1}`, 'PATCH', { name: 'Acme Renamed' });
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ name: 'Acme Renamed', slug: before.slug });
    // A blank name is refused at the Zod boundary.
    expect((await json(`/tenants/${t1}`, 'PATCH', { name: '  ' })).status).toBe(400);
  });

  // -- entitlements (§4.3) --------------------------------------------------

  it('grants, lists and revokes entitlements', async () => {
    expect(await (await req(`/tenants/${t1}/entitlements`)).json()).toEqual([]);

    // A bodyless PUT is the pre-#33 bare flag grant: a perpetual boolean.
    const granted = await json(`/tenants/${t1}/entitlements/workorder`, 'PUT');
    expect(await granted.json()).toMatchObject([
      { entitlementKey: 'workorder', expiresAt: null, quota: null, plan: null },
    ]);

    const revoked = await json(`/tenants/${t1}/entitlements/workorder`, 'DELETE');
    expect(await revoked.json()).toEqual([]);
  });

  it('carries the plan half (#33) in the PUT body; a bare re-grant preserves it', async () => {
    const until = new Date(Date.now() + 3_600_000).toISOString();
    const granted = await json(`/tenants/${t1}/entitlements/workorder`, 'PUT', {
      expiresAt: until,
      quota: 500,
      plan: 'pro',
    });
    expect(await granted.json()).toMatchObject([
      { entitlementKey: 'workorder', expiresAt: until, quota: 500, plan: 'pro' },
    ]);

    // PATCH semantics across HTTP: an idempotent bodyless re-grant (retried
    // provisioning) must not erase the plan and turn a trial perpetual.
    const regranted = await json(`/tenants/${t1}/entitlements/workorder`, 'PUT');
    expect(await regranted.json()).toMatchObject([
      { entitlementKey: 'workorder', expiresAt: until, quota: 500, plan: 'pro' },
    ]);

    // Malformed plan fields are refused at the Zod boundary.
    expect((await json(`/tenants/${t1}/entitlements/workorder`, 'PUT', { quota: -1 })).status).toBe(400);
    expect((await json(`/tenants/${t1}/entitlements/workorder`, 'PUT', { expiresAt: 'tomorrow' })).status).toBe(400);

    await json(`/tenants/${t1}/entitlements/workorder`, 'DELETE');
  });

  // -- the meters (§5, #38) --------------------------------------------------

  it('serves meters 1 and 2, fleet-wide and narrowed by tenant', async () => {
    await json(`/tenants/${t1}/entitlements/workorder`, 'PUT', { plan: 'pro' });

    const fleet = await (await req('/meters')).json();
    expect(fleet.readAt).toEqual(expect.any(String));
    expect(fleet.tenants).toMatchObject({ total: 1, active: 1 });
    expect(fleet.entitlements).toEqual([{ entitlementKey: 'workorder', plan: 'pro', tenants: 1, expired: 0 }]);
    expect(fleet.perTenant).toHaveLength(1);
    expect(fleet.perTenant[0]).toMatchObject({ tenantId: t1, slug: 'acme-co', billable: true });

    // `?tenantId=` narrows the tenant set; every other number follows from it.
    const one = await (await req(`/meters?tenantId=${t1}`)).json();
    expect(one.perTenant).toHaveLength(1);
    expect(one.tenants.total).toBe(1);
    // A tenant that does not exist is not an error — it is an empty reading. There is
    // nothing to 404 on: the meter answers about a SET, and the set is empty.
    const none = await req(`/meters?tenantId=${tenantId.parse(ulid())}`);
    expect(none.status).toBe(200);
    expect((await none.json()).perTenant).toEqual([]);
    // A malformed id is still a bad request, refused at the Zod boundary.
    expect((await req('/meters?tenantId=not-a-ulid')).status).toBe(400);

    await json(`/tenants/${t1}/entitlements/workorder`, 'DELETE');
  });

  it('serves the stored storage gauge on /meters, and reads no scope to do it (#1524)', async () => {
    // Its own host, so the scope it provisions does not reach the fleet-wide listings below.
    const gaugeDir = mkdtempSync(join(tmpdir(), 'cp-api-gauge-'));
    const gaugeHost = new SqliteScopeHost({ dir: gaugeDir });
    const gaugeApp = createControlPlaneApi({ host: gaugeHost, authenticate: UNSAFE_devPlatformActorAuth() });
    try {
      const tg = tenantId.parse(ulid());
      await gaugeHost.admin.createTenant(staff, { id: tg, slug: 'gauge-co', name: 'Gauge Co' });
      const s = scopeId.parse(ulid());
      await gaugeHost.provisionScope(staff, { tenantId: tg, scopeId: s });
      await gaugeHost.admin.activateScope(staff, tg, s);
      const readAt = new Date().toISOString();
      await gaugeHost.admin.recordScopeStorage!(staff, [{ tenantId: tg, scopeId: s, bytes: 65_536, readAt }]);
      // The live read the on-demand card uses. GET /meters must never reach it.
      const live = vi.spyOn(gaugeHost.admin, 'scopeDatabaseSize');
      const get = async (path: string) => (await gaugeApp.request(path, { headers: auth })).json();

      const one = await get(`/meters?tenantId=${tg}`);
      expect(one.perTenant[0].storage).toMatchObject({ basis: 'scope-databases', bytes: 65_536, sampled: 1, newestReadAt: readAt });
      expect(one.storage.bytes).toBe(65_536);
      expect((await get('/meters')).storage.bytes).toBe(65_536);
      expect(live).not.toHaveBeenCalled();
    } finally {
      await gaugeHost.close();
      rmSync(gaugeDir, { recursive: true, force: true });
    }
  });

  // -- identity mirror (builder-plane.md §4) --------------------------------

  it('mirrors an identity link in and out — the builder-plane whoami feed', async () => {
    const principal = principalId.parse(ulid());
    const link = { provider: 'example-oidc', externalId: 'auth0|mirror-user', principal };
    const put = await json(`/tenants/${t1}/identities`, 'PUT', link);
    expect(put.status).toBe(204);
    // Idempotent: the dashboard re-mirrors on every load.
    expect((await json(`/tenants/${t1}/identities`, 'PUT', link)).status).toBe(204);

    // The link now answers exactly the read builder auth performs (userId → tenants).
    expect(await host.admin.listIdentityTenants(staff, 'example-oidc', 'auth0|mirror-user')).toEqual([t1]);

    const del = await json(`/tenants/${t1}/identities/${principal}`, 'DELETE');
    expect(del.status).toBe(204);
    expect(await host.admin.listIdentityTenants(staff, 'example-oidc', 'auth0|mirror-user')).toEqual([]);
  });

  it('rejects a malformed identity link at the Zod boundary with 400', async () => {
    const res = await json(`/tenants/${t1}/identities`, 'PUT', { provider: 'example-oidc' });
    expect(res.status).toBe(400);
  });

  // -- the scope directory (§3.2/§4.2) --------------------------------------

  it('provisions a scope and returns the directory record', async () => {
    const res = await json('/scopes', 'POST', {
      tenantId: t1,
      scopeId: s1,
      slug: 'brf-vasastan',
      kind: 'brf',
      name: 'Brf Vasastan',
      vertical: 'housing',
      jurisdiction: 'global',
    });
    expect(res.status).toBe(201);
    expect(await res.json()).toMatchObject({
      id: s1,
      tenantId: t1,
      slug: 'brf-vasastan',
      kind: 'brf',
      vertical: 'housing',
      jurisdiction: 'global',
      // Not `active`: the directory row exists before the vertical has built the
      // scope, and `activateScope` is the confirmation that it has (K-31).
      status: 'provisioning',
    });

    expect((await json(`/tenants/${t1}/scopes/${s1}/activate`, 'POST')).status).toBe(200);
    const activated = await (await req(`/tenants/${t1}/scopes/${s1}`)).json();
    expect(activated.status).toBe('active');
  });

  it('gates eu/us jurisdiction at the boundary until enforcement exists (K-32)', async () => {
    // `eu` is a storable value but not a provisionable one: accepting it would
    // record a residency claim with no mechanism. Refused with 400, not written.
    const res = await json('/scopes', 'POST', {
      tenantId: t1,
      scopeId: s1,
      slug: 'brf-eu',
      name: 'Brf EU',
      jurisdiction: 'eu',
    });
    expect(res.status).toBe(400);
  });

  it('refuses to provision under an unknown tenant with 409', async () => {
    const res = await json('/scopes', 'POST', {
      tenantId: tenantId.parse(ulid()),
      scopeId: scopeId.parse(ulid()),
    });
    expect(res.status).toBe(409);
  });

  it('lists scopes and filters by tenant, status and vertical', async () => {
    await json('/tenants', 'POST', { id: t2, slug: 'other-co', name: 'Other Co' });
    const s2 = scopeId.parse(ulid());
    await json('/scopes', 'POST', { tenantId: t2, scopeId: s2, slug: 'other-scope' });
    await json(`/tenants/${t2}/scopes/${s2}/activate`, 'POST');

    const all = (await (await req('/scopes')).json()).entries;
    expect(all).toHaveLength(2);

    const mine = (await (await req(`/scopes?tenantId=${t1}`)).json()).entries;
    expect(mine).toHaveLength(1);

    const housing = (await (await req('/scopes?vertical=housing')).json()).entries;
    expect(housing.map((s: { id: string }) => s.id)).toEqual([s1]);

    // Repeatable status params — the console's All / Suspended / Archived tabs.
    const both = (await (await req('/scopes?status=active&status=suspended')).json()).entries;
    expect(both).toHaveLength(2);
  });

  it('reads one scope record and fails closed on a cross-tenant pair (K-3)', async () => {
    expect((await req(`/tenants/${t1}/scopes/${s1}`)).status).toBe(200);
    // s1 exists — but not under t2. Indistinguishable from absent, on purpose.
    expect((await req(`/tenants/${t2}/scopes/${s1}`)).status).toBe(404);
  });

  // This host registers no modules, like the hosted control plane: its scopes' migrations are recorded
  // by nothing, so a count would say every one is migrated whatever had happened.
  it('refuses fleet migration progress on a host that runs no modules (#49)', async () => {
    const res = await req('/fleet/migrations');
    expect(res.status).toBe(501);
    expect(await res.json()).toMatchObject({ detail: expect.stringMatching(/not known here/) });
  });

  it('reports fleet migration progress in the §5.3 shape where the host runs the modules (#49)', async () => {
    const migDir = mkdtempSync(join(tmpdir(), 'cp-api-mig-'));
    const migHost = new SqliteScopeHost({ dir: migDir });
    migHost.registerModule({
      manifest: moduleManifest.parse({
        id: '@test/notes',
        version: '1.0.0',
        kernelContract: '^0.0.1',
        permissions: [{ key: 'notes:read', description: 'read notes' }],
        events: { emits: [], consumes: [] },
        migrations: { journalDir: './migrations', compatibleFrom: '1.0.0' },
        attachmentTargets: [],
        entitlementKey: 'notes',
      }),
      migrations: [{ version: '0001-init', sql: 'CREATE TABLE notes (id TEXT PRIMARY KEY)' }],
    });
    const migApp = createControlPlaneApi({ host: migHost, authenticate: UNSAFE_devPlatformActorAuth() });
    try {
      const tm = tenantId.parse(ulid());
      await migHost.admin.createTenant(staff, { id: tm, slug: 'notes-co', name: 'Notes Co' });
      await migHost.admin.grantEntitlement(staff, tm, 'notes');
      const s = scopeId.parse(ulid());
      await migHost.provisionScope(staff, { tenantId: tm, scopeId: s, vertical: 'notes-app' });
      await migHost.admin.activateScope(staff, tm, s);
      const get = async (path: string) => (await migApp.request(path, { headers: auth })).json();

      expect(await get('/fleet/migrations')).toMatchObject({
        release: '1',
        total: 1,
        migrated: 1,
        pending: 0,
        failed: 0,
        complete: true,
        stragglers: [],
        summary: 'release 1: 1/1 migrated, 0 pending, 0 failed',
      });
      // Narrowable by vertical — each deployment has its own frontier.
      expect(await get('/fleet/migrations?vertical=other')).toMatchObject({ total: 0 });
    } finally {
      await migHost.close();
      rmSync(migDir, { recursive: true, force: true });
    }
  });

  it('introspects a scope database, read-only (§5.4 admin-query RPC)', async () => {
    // The table list — a fresh scope already has the `_substrat_*` spine, flagged system.
    const tablesRes = await req(`/tenants/${t1}/scopes/${s1}/tables`);
    expect(tablesRes.status).toBe(200);
    const tables = (await tablesRes.json()) as { name: string; rowCount: number; system: boolean }[];
    expect(tables.length).toBeGreaterThan(0);
    expect(tables.every((t) => (t.name.startsWith('_substrat') ? t.system : true))).toBe(true);
    const spine = tables.find((t) => t.name === '_substrat_migrations');
    expect(spine?.system).toBe(true);

    // A bounded page of one table — columns come back, rows are positional.
    const pageRes = await req(`/tenants/${t1}/scopes/${s1}/tables/_substrat_migrations?limit=5`);
    expect(pageRes.status).toBe(200);
    const page = (await pageRes.json()) as { columns: string[]; limit: number };
    expect(page.columns.length).toBeGreaterThan(0);
    expect(page.limit).toBe(5);

    // An unknown table is a 404, not a blind query.
    expect((await req(`/tenants/${t1}/scopes/${s1}/tables/no_such_table`)).status).toBe(404);
    // Cross-tenant fails closed (K-3): another tenant's pair reads as absent.
    expect((await req(`/tenants/${t2}/scopes/${s1}/tables`)).status).toBe(404);
  });

  it('serves the denial log, and reports an empty window as empty (K-35, #867)', async () => {
    // The SEMANTICS of these two reads — attribution, bucketing, count-ordering, the
    // window bounds — are pinned by the contract suite, which runs them against both
    // adapters including the Durable Object path. What this pins is the TRANSPORT: the
    // routes exist, the filter survives the query string, and the K-3 cross-check
    // refuses a foreign tenant here as it does everywhere else on this surface.
    const rowsRes = await req(`/tenants/${t1}/scopes/${s1}/denials`);
    expect(rowsRes.status).toBe(200);
    expect(await rowsRes.json()).toEqual([]);

    const sumRes = await req(`/tenants/${t1}/scopes/${s1}/denials/summary`);
    expect(sumRes.status).toBe(200);
    const summary = (await sumRes.json()) as {
      buckets: unknown[];
      total: number;
      actors: number;
      windowOldestAt: string | null;
      drained: number;
    };
    expect(summary.buckets).toEqual([]);
    expect(summary.total).toBe(0);
    expect(summary.actors).toBe(0);
    // An empty log reports a NULL window rather than a fabricated instant. The
    // distinction is the whole point of carrying the window at all: "nothing was
    // refused" and "we no longer hold rows from then" must not read the same.
    expect(summary.windowOldestAt).toBeNull();
    expect(summary.drained).toBe(0);

    // The filter rides the query string and is parsed, not forwarded.
    expect((await req(`/tenants/${t1}/scopes/${s1}/denials?permission=perm:use&limit=5`)).status).toBe(200);
    // Out of the contract's range — refused at the boundary, never clamped silently.
    expect((await req(`/tenants/${t1}/scopes/${s1}/denials?limit=5000`)).status).toBe(400);

    // Cross-tenant fails closed (K-3): another tenant's pair reads as absent.
    expect((await req(`/tenants/${t2}/scopes/${s1}/denials`)).status).toBe(404);
    expect((await req(`/tenants/${t2}/scopes/${s1}/denials/summary`)).status).toBe(404);
  });

  it('decodes exactly the fields the contracts filter encodes (#971)', () => {
    // The encoder (`denialFilterParams`) and this decoder are the two ends of one
    // wire format, and Zod STRIPS an unknown key rather than refusing it — so a field
    // added to `denialFilter`, sent by every client, would arrive here and vanish
    // without a single test going red. The field sets are what the two owe each other;
    // the per-field schemas legitimately differ (a query param is a string, and the
    // default `limit` is this route's bound, not the filter's).
    expect(Object.keys(denialLogQuery.shape).sort()).toEqual(Object.keys(denialFilter.shape).sort());
  });

  it('runs a read-only console query and maps the gate refusal to 400 (#219)', async () => {
    const queryRes = await json(`/tenants/${t1}/scopes/${s1}/query`, 'POST', {
      sql: 'SELECT version FROM _substrat_migrations ORDER BY version',
    });
    expect(queryRes.status).toBe(200);
    const result = (await queryRes.json()) as { columns: string[]; rows: unknown[][]; truncated: boolean };
    expect(result.columns).toEqual(['version']);
    expect(result.truncated).toBe(false);

    // A write shape is the GATE's refusal — a 400 naming the console, never a 500.
    const writeRes = await json(`/tenants/${t1}/scopes/${s1}/query`, 'POST', {
      sql: 'DELETE FROM _substrat_migrations',
    });
    expect(writeRes.status).toBe(400);
    expect(((await writeRes.json()) as { error: string }).error).toContain('read-only console');

    // Cross-tenant fails closed (K-3), same as the table reads.
    expect((await json(`/tenants/${t2}/scopes/${s1}/query`, 'POST', { sql: 'SELECT 1' })).status).toBe(404);
  });

  it("serves one record's history from the co-located host, and fails closed cross-tenant (#1235)", async () => {
    // The SEMANTICS — the nullable facts, the operation, the PII class, the cursor —
    // are pinned by the contract suite against both adapters. What this pins is the
    // TRANSPORT: the route exists, the query string survives the Zod boundary, and the
    // K-3 cross-check refuses a foreign tenant here as it does everywhere else.
    const res = await req(`/tenants/${t1}/scopes/${s1}/history?entityType=widget&entityId=w1`);
    expect(res.status).toBe(200);
    // This host registers no modules, so the scope's outbox is empty — an empty page,
    // not a 404. "Nothing happened to this record yet" is an answer.
    expect(await res.json()).toEqual({ entries: [], nextCursor: null });

    // The entity is REQUIRED: a history read with no subject would walk the whole outbox.
    expect((await req(`/tenants/${t1}/scopes/${s1}/history`)).status).toBe(400);
    expect((await req(`/tenants/${t1}/scopes/${s1}/history?entityType=widget`)).status).toBe(400);
    // Over the contract ceiling — refused at the boundary, never silently clamped.
    expect(
      (await req(`/tenants/${t1}/scopes/${s1}/history?entityType=widget&entityId=w1&limit=5000`)).status,
    ).toBe(400);

    // Cross-tenant fails closed (K-3): another tenant's pair reads as absent, and it
    // reads that way BEFORE any payload-bearing read is attempted.
    expect((await req(`/tenants/${t2}/scopes/${s1}/history?entityType=widget&entityId=w1`)).status).toBe(404);
  });

  it('facets a scope\u2019s outbox from the co-located host, and fails closed cross-tenant (#1239)', async () => {
    // Like the history route above, what this pins is the TRANSPORT — the semantics of a
    // facet (the erased count, the extraction-null bucket, the truncation flag) belong to
    // the kernel helper and are pinned against both adapters there.
    const res = await req(`/tenants/${t1}/scopes/${s1}/facets?groupBy=type`);
    expect(res.status).toBe(200);
    // No modules here, so the outbox is empty — an empty facet, not a 404.
    expect(await res.json()).toEqual({ buckets: [], erased: 0, withheldPersonal: 0, total: 0, truncated: false });

    // A dimension the enum does not name is refused: `groupBy` selects a column, so the
    // enum is what keeps a caller's string out of the query.
    expect((await req(`/tenants/${t1}/scopes/${s1}/facets?groupBy=payload_json`)).status).toBe(400);
    // A payload field must be a bare name — the JSON path is bound, one level deep.
    expect((await req(`/tenants/${t1}/scopes/${s1}/facets?field=order.currency`)).status).toBe(400);
    // Over the contract ceiling — refused at the boundary, never silently clamped.
    expect((await req(`/tenants/${t1}/scopes/${s1}/facets?groupBy=type&limit=5000`)).status).toBe(400);

    // Cross-tenant fails closed (K-3): another tenant's pair reads as absent.
    expect((await req(`/tenants/${t2}/scopes/${s1}/facets?groupBy=type`)).status).toBe(404);
  });

  it('counts a redrain window read-only, on its own route (#1545)', async () => {
    // TRANSPORT, like the two reads above: the semantics — count equals the number the
    // reopen goes on to change, and nothing is written — are pinned against both adapters
    // in the contract suite. What this pins is that the count has a door of its own, and
    // that its reply cannot be mistaken for a reopen's.
    const drainedBefore = new Date(Date.now() - 60_000).toISOString();
    const res = await json(`/tenants/${t1}/scopes/${s1}/redrain-count`, 'POST', { drainedBefore });
    expect(res.status).toBe(200);
    // No modules registered here, so the outbox is empty — a zero, not a 404. And
    // `redrainable` with no `more`: the count is unbounded, so there is no second page,
    // and the field name says nothing moved.
    expect(await res.json()).toEqual({ redrainable: 0, drainedBefore });

    // The reopen's own reply keeps its shape, so the two are never confused by a caller.
    const reopened = await json(`/tenants/${t1}/scopes/${s1}/redrain-events`, 'POST', { drainedBefore });
    expect(await reopened.json()).toEqual({ redrained: 0, more: false, drainedBefore });

    // …and the reopen route REFUSES the flag rather than ignoring it: a caller that asked
    // for a count and was quietly given a reopen is the one failure this pair exists to
    // prevent. Refused whatever its value — on this route the field has no meaning.
    for (const countOnly of [true, false]) {
      const wrong = await json(`/tenants/${t1}/scopes/${s1}/redrain-events`, 'POST', { drainedBefore, countOnly });
      expect(wrong.status).toBe(400);
      expect((await wrong.json()).error).toMatch(/redrain-count/);
    }

    // The instant is required and must be an instant — the count rehearses a window, and a
    // window it cannot name is not one.
    expect((await json(`/tenants/${t1}/scopes/${s1}/redrain-count`, 'POST', {})).status).toBe(400);
    expect(
      (await json(`/tenants/${t1}/scopes/${s1}/redrain-count`, 'POST', { drainedBefore: 'yesterday' })).status,
    ).toBe(400);
    // …and a future instant is refused HERE as it is on the reopen, so a dry run cannot
    // accept an instant the real run will reject.
    expect(
      (
        await json(`/tenants/${t1}/scopes/${s1}/redrain-count`, 'POST', {
          drainedBefore: new Date(Date.now() + 60_000).toISOString(),
        })
      ).status,
    ).toBe(400);

    // Cross-tenant fails closed (K-3): a foreign pair reads as absent, never as zero rows.
    expect((await json(`/tenants/${t2}/scopes/${s1}/redrain-count`, 'POST', { drainedBefore })).status).toBe(404);
  });

  it('delegates a facet to the vertical that holds the scope, whole query intact (#1239)', async () => {
    const sF = scopeId.parse(ulid());
    await host.provisionScope(staff, { tenantId: t1, scopeId: sF, vertical: 'demo-vert' });
    await host.admin.activateScope(staff, t1, sF);

    const calls: unknown[] = [];
    // A vertical pushed before #1762: its kernel groups a payload field over personal data
    // and answers without `withheldPersonal`. It is the shape every deployed vertical
    // returns until it is pushed again.
    let answer: Record<string, unknown> = { buckets: [{ value: 'SEK', count: 3 }], erased: 1, total: 4, truncated: false };
    const fakeVertical = {
      facetEvents: async (s: string, input: unknown) => {
        calls.push([s, input]);
        return answer;
      },
    } as unknown as VerticalClient;

    const delegated = createControlPlaneApi({
      host,
      authenticate: UNSAFE_devPlatformActorAuth(),
      verticals: { 'demo-vert': fakeVertical },
    });
    const dreq = (path: string) => delegated.request(path, { headers: auth });

    const res = await dreq(
      `/tenants/${t1}/scopes/${sF}/facets?field=currency&type=order.placed` +
        `&since=2026-09-01T00:00:00.000Z&until=2026-09-08T00:00:00.000Z&limit=25`,
    );
    expect(res.status).toBe(200);
    // #1762, fail closed: the old vertical's buckets may be one per person, so none are
    // relayed. Every event that was not erased is counted as withheld, and the reason
    // says it is the vertical's age, not a count of personal data.
    expect(await res.json()).toEqual({
      buckets: [],
      erased: 1,
      withheldPersonal: 3,
      withheldReason: 'vertical-predates-rule',
      total: 4,
      truncated: false,
    });
    // Every part of the query crossed — a dropped `until` is an unbounded-to-the-future
    // answer to a question that named a window, which no error would ever reveal.
    expect(calls).toEqual([
      [
        sF,
        {
          groupBy: { kind: 'payload', field: 'currency' },
          type: 'order.placed',
          since: '2026-09-01T00:00:00.000Z',
          until: '2026-09-08T00:00:00.000Z',
          limit: 25,
        },
      ],
    ]);

    // The Zod boundary is in front of the delegation: a malformed ask never reaches the
    // vertical, and a foreign tenant is refused before the scope is resolved to one.
    expect((await dreq(`/tenants/${t1}/scopes/${sF}/facets?groupBy=payload_json`)).status).toBe(400);
    expect((await dreq(`/tenants/${t2}/scopes/${sF}/facets?groupBy=type`)).status).toBe(404);
    expect(calls).toHaveLength(1);

    // The K-24 row says what was held back: a refused grouping otherwise reads as a query
    // that found nothing. It names the field asked for, the buckets relayed (none), and why.
    const rows = (await host.admin.accessLog(staff, { method: 'facetEvents' })).filter((e) => e.scopeId === sF);
    expect(rows).toHaveLength(1);
    expect(rows[0]!.resultCount).toBe(0);
    // The adapter stores `params` as its JSON text.
    expect(JSON.parse(rows[0]!.params as string)).toMatchObject({
      groupBy: { kind: 'payload', field: 'currency' },
      withheldPersonal: 3,
      withheldReason: 'vertical-predates-rule',
    });

    // The stored params are cut at 500 chars and `type` is unbounded, so the withheld facts
    // lead the row: a long request still leaves them readable in what was kept.
    const long = `order.${'x'.repeat(600)}`;
    expect((await dreq(`/tenants/${t1}/scopes/${sF}/facets?field=currency&type=${long}`)).status).toBe(200);
    const cut = (await host.admin.accessLog(staff, { method: 'facetEvents' }))
      .filter((e) => e.scopeId === sF)
      .map((e) => e.params as string)
      .filter((text) => text.includes('x'.repeat(100)));
    expect(cut).toHaveLength(1);
    expect(cut[0]!.length).toBeLessThanOrEqual(500);
    expect(cut[0]!.startsWith('{"withheldPersonal":3,"withheldReason":"vertical-predates-rule",')).toBe(true);

    // An ENVELOPE grouping from the same old vertical passes through: a kernel-stamped
    // column is not payload content, and that kernel answered it right. Only the count it
    // could not have withheld anything under is filled in, as the schema requires.
    answer = { buckets: [{ value: 'order.placed', count: 4 }], erased: 0, total: 4, truncated: false };
    expect(await (await dreq(`/tenants/${t1}/scopes/${sF}/facets?groupBy=type`)).json()).toEqual({
      ...answer,
      withheldPersonal: 0,
    });

    // And a vertical on the new kernel is relayed as it answered, its own count intact.
    answer = { buckets: [{ value: 'SEK', count: 1 }], erased: 1, withheldPersonal: 2, total: 4, truncated: false };
    expect(await (await dreq(`/tenants/${t1}/scopes/${sF}/facets?field=currency`)).json()).toEqual(answer);
    // Including a count of 0, which is an answer and not an absence.
    answer = { buckets: [{ value: 'SEK', count: 3 }], erased: 1, withheldPersonal: 0, total: 4, truncated: false };
    expect(await (await dreq(`/tenants/${t1}/scopes/${sF}/facets?field=currency`)).json()).toEqual(answer);
  });

  it("delegates a record's history to the vertical that holds the scope (#1235)", async () => {
    // The production shape (K-31): the scope's data lives in a VERTICAL's deployment,
    // so the route must ask it — and must carry the entity and the cursor across, or a
    // second page silently re-serves the first.
    const sH = scopeId.parse(ulid());
    await host.provisionScope(staff, { tenantId: t1, scopeId: sH, vertical: 'demo-vert' });
    await host.admin.activateScope(staff, t1, sH);

    const calls: unknown[] = [];
    const fakeVertical = {
      entityHistory: async (s: string, input: unknown) => {
        calls.push([s, input]);
        return { entries: [{ id: '01JZEVT', type: 'widget.changed' }], nextCursor: '01JZEVT' };
      },
    } as unknown as VerticalClient;

    const delegated = createControlPlaneApi({
      host,
      authenticate: UNSAFE_devPlatformActorAuth(),
      verticals: { 'demo-vert': fakeVertical },
    });
    const dreq = (path: string) => delegated.request(path, { headers: auth });

    const res = await dreq(
      `/tenants/${t1}/scopes/${sH}/history?entityType=widget&entityId=w1&limit=1&cursor=01JZPREV`,
    );
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      entries: [{ id: '01JZEVT', type: 'widget.changed' }],
      nextCursor: '01JZEVT',
    });
    // Proof the read went to the VERTICAL, with the whole input intact.
    expect(calls).toEqual([[sH, { entityType: 'widget', entityId: 'w1', limit: 1, cursor: '01JZPREV' }]]);

    // The Zod boundary is in front of the delegation, not behind it: a malformed ask
    // never reaches the vertical.
    expect((await dreq(`/tenants/${t1}/scopes/${sH}/history?entityType=widget`)).status).toBe(400);
    // Cross-tenant fails closed here too — the scope record is resolved first.
    expect((await dreq(`/tenants/${t2}/scopes/${sH}/history?entityType=widget&entityId=w1`)).status).toBe(404);
    expect(calls).toHaveLength(1);
  });

  it('leaves a K-24 row NAMING a delegated read, not just getScopeRecord (#1357)', async () => {
    // Before this, only the CO-LOCATED branch reached `HostAdmin`, where `recordAccess`
    // lives. So on the production path — a hosted vertical, i.e. every real deployment —
    // the access log held a `getScopeRecord` entry and nothing saying WHAT was read. An
    // auditor could not tell a summary page from a table walk from one record's history,
    // and the history page is the one carrying payloads, a subject and an auth chain.
    const sA = scopeId.parse(ulid());
    await host.provisionScope(staff, { tenantId: t1, scopeId: sA, vertical: 'demo-vert' });
    await host.admin.activateScope(staff, t1, sA);

    const fakeVertical = {
      entityHistory: async () => ({
        entries: [
          { id: '01JZE1', type: 'widget.changed' },
          { id: '01JZE2', type: 'widget.changed' },
        ],
        nextCursor: null,
      }),
    } as unknown as VerticalClient;

    const delegated = createControlPlaneApi({
      host,
      authenticate: UNSAFE_devPlatformActorAuth(),
      verticals: { 'demo-vert': fakeVertical },
    });
    const res = await delegated.request(
      `/tenants/${t1}/scopes/${sA}/history?entityType=widget&entityId=w1`,
      { headers: auth },
    );
    expect(res.status).toBe(200);

    // Filtered by METHOD rather than paged: the log is oldest-first, so a bounded
    // page from a suite this long never reaches the row just written.
    const log = await host.admin.accessLog(staff, { method: 'entityHistory' });
    const named = log.filter((e) => e.scopeId === sA);
    expect(named).toHaveLength(1);
    // The row says what was read and how much came back — the two facts the delegated
    // branch dropped entirely.
    expect(named[0]!.resultCount).toBe(2);
    expect(named[0]!.params).toContain('widget');
    // …and it is attributed to THE actor the request authenticated as — the one fact
    // a caller must not be able to supply. Any non-empty actor would pass a truthy
    // check; only the request's own passes this one.
    expect(named[0]!.actor).toBe(staff);
  });

  it('leaves the SAME row whichever branch served the read, for every delegated method', async () => {
    // The seam's objective is that an auditor cannot tell from a row which branch
    // produced it. That is only true if the delegated row carries the same `params`
    // projection the co-located branch logs — the entity and not the page, the event
    // and not the walk's depth — so every method is driven both ways here with the same
    // request, and the two rows are compared. `delegatedReadParams` is the one
    // definition; this is what holds the API and the SQLite adapter to it.
    const sC = scopeId.parse(ulid()); // served co-located: no `verticals` mapping
    const sD = scopeId.parse(ulid()); // served by the (fake) vertical
    for (const s of [sC, sD]) {
      await host.provisionScope(staff, { tenantId: t1, scopeId: s, vertical: 'demo-vert' });
      await host.admin.activateScope(staff, t1, s);
    }
    const fakeVertical = {
      listScopeTables: async () => [],
      readScopeTable: async () => ({ table: '_substrat_outbox', columns: [], rows: [], rowCount: 0, limit: 5, offset: 0 }),
      queryScope: async () => ({ columns: [], rows: [], truncated: false }),
      listDenials: async () => [],
      summarizeDenials: async () => ({ groupBy: 'actor-permission', total: 0, buckets: [] }),
      listCapabilities: async () => ({ entries: [], nextCursor: null }),
      entityHistory: async () => ({ entries: [], nextCursor: null }),
      facetEvents: async () => ({ groupBy: { kind: 'type' }, total: 0, buckets: [] }),
      eventCause: async () => ({ chain: [], terminal: 'missing' }),
      eventEffects: async () => ({ root: null, count: 0 }),
      invocationEvents: async () => ({ events: [], truncated: false }),
      deadLetters: async () => ({ entries: [], nextCursor: null }),
      lifecycleFlow: async () => ({ observation: { events: 0 } }),
      operationSeries: async () => ({ series: [] }),
    } as unknown as VerticalClient;
    const delegated = createControlPlaneApi({
      host,
      authenticate: UNSAFE_devPlatformActorAuth(),
      verticals: { 'demo-vert': fakeVertical },
    });
    const ev = ulid();
    // Every input carries the argument the co-located branch does NOT log — a page
    // size, a cursor-less limit, a depth — so a projection that leaked it would differ.
    const reads: Array<{ method: string; path: (s: string) => string; init?: RequestInit }> = [
      { method: 'listScopeTables', path: (s) => `/tenants/${t1}/scopes/${s}/tables` },
      { method: 'readScopeTable', path: (s) => `/tenants/${t1}/scopes/${s}/tables/_substrat_outbox?limit=5&offset=0` },
      {
        method: 'queryScope',
        path: (s) => `/tenants/${t1}/scopes/${s}/query`,
        init: { method: 'POST', body: JSON.stringify({ sql: 'SELECT 1 AS one' }) },
      },
      { method: 'listDenials', path: (s) => `/tenants/${t1}/scopes/${s}/denials?limit=5&permission=widget.read` },
      { method: 'summarizeDenials', path: (s) => `/tenants/${t1}/scopes/${s}/denials/summary?limit=5` },
      { method: 'listCapabilities', path: (s) => `/tenants/${t1}/scopes/${s}/capabilities?limit=5&includeRevoked=true` },
      { method: 'entityHistory', path: (s) => `/tenants/${t1}/scopes/${s}/history?entityType=widget&entityId=w1&limit=5` },
      { method: 'facetEvents', path: (s) => `/tenants/${t1}/scopes/${s}/facets?groupBy=type&limit=5` },
      { method: 'eventCause', path: (s) => `/tenants/${t1}/scopes/${s}/cause?eventId=${ev}&maxDepth=3` },
      { method: 'eventEffects', path: (s) => `/tenants/${t1}/scopes/${s}/effects?eventId=${ev}&maxNodes=3` },
      { method: 'invocationEvents', path: (s) => `/tenants/${t1}/scopes/${s}/invocation?invocationId=${ev}&limit=3` },
      { method: 'deadLetters', path: (s) => `/tenants/${t1}/scopes/${s}/dead-letters?limit=3&cursor=${ev}` },
      {
        // The declaration and `stuckLimit` are what the row must NOT carry.
        method: 'lifecycleFlow',
        path: (s) => `/tenants/${t1}/scopes/${s}/lifecycle-flow`,
        init: {
          method: 'POST',
          body: JSON.stringify({
            entityType: 'widget',
            lifecycle: { field: 'state', initial: 'a', states: { a: { on: { 'w/go': 'b' } }, b: { terminal: true } } },
            since: '2026-09-01T00:00:00.000Z',
            until: '2026-09-08T00:00:00.000Z',
            stuckLimit: 3,
          }),
        },
      },
      {
        // The operation names and the bucket size are what the row must NOT carry.
        method: 'operationSeries',
        path: (s) => `/tenants/${t1}/scopes/${s}/operation-series`,
        init: {
          method: 'POST',
          body: JSON.stringify({
            moves: [{ entityType: 'widget', operation: 'w/go' }],
            since: '2026-09-01T00:00:00.000Z',
            until: '2026-09-02T00:00:00.000Z',
            bucketMinutes: 30,
          }),
        },
      },
    ];
    for (const r of reads) {
      const co = await app.request(r.path(sC), { headers: auth, ...r.init });
      const de = await delegated.request(r.path(sD), { headers: auth, ...r.init });
      expect([r.method, co.status, de.status]).toEqual([r.method, 200, 200]);
      const log = await host.admin.accessLog(staff, { method: r.method });
      const rowC = log.filter((e) => e.scopeId === sC);
      const rowD = log.filter((e) => e.scopeId === sD);
      // One row each — the co-located branch records inside the read and the route
      // must not add a second; the delegated branch has only the route's.
      expect([r.method, rowC.length, rowD.length]).toEqual([r.method, 1, 1]);
      // The same actor, the same method, the same params. `resultCount` is left out on
      // purpose: the fake answers nothing and the real scope answers what it holds.
      const shape = (e: (typeof log)[number]) => ({ method: r.method, actor: e.actor, m: e.method, params: e.params });
      expect(shape(rowD[0]!)).toEqual(shape(rowC[0]!));
    }
  });

  it('does not log a delegated read twice when the scope is co-located', async () => {
    // The co-located branch already records inside the read. Recording again in the
    // route would double every row — a different kind of dishonest log, and the easy
    // mistake when adding a seam that looks like it should always fire.
    const sB = scopeId.parse(ulid());
    await host.provisionScope(staff, { tenantId: t1, scopeId: sB, vertical: 'demo-vert' });
    await host.admin.activateScope(staff, t1, sB);

    // No `verticals` mapping ⇒ nothing resolves ⇒ the co-located branch.
    const res = await req(`/tenants/${t1}/scopes/${sB}/tables`);
    expect(res.status).toBe(200);

    const log = await host.admin.accessLog(staff, { method: 'listScopeTables' });
    expect(log.filter((e) => e.scopeId === sB)).toHaveLength(1);
  });

  it('delegates introspection to the vertical that owns the scope (connected mode)', async () => {
    // A scope whose data lives in a VERTICAL's deployment, not this control plane's own
    // (empty-module) scope host — the real prod shape (K-31). The route must ask the vertical.
    const sV = scopeId.parse(ulid());
    await host.provisionScope(staff, { tenantId: t1, scopeId: sV, vertical: 'demo-vert' });
    await host.admin.activateScope(staff, t1, sV);

    const calls: string[] = [];
    const fakeVertical = {
      listScopeTables: async (s: string) => {
        calls.push(`list:${s}`);
        return [{ name: 'widget', rowCount: 2, system: false }];
      },
      readScopeTable: async (s: string, input: { table: string }) => {
        calls.push(`read:${s}:${input.table}`);
        return { table: input.table, columns: ['id'], rows: [['a'], ['b']], rowCount: 2, limit: 50, offset: 0 };
      },
    } as unknown as VerticalClient;

    const delegated = createControlPlaneApi({
      host,
      authenticate: UNSAFE_devPlatformActorAuth(),
      verticals: { 'demo-vert': fakeVertical },
    });
    const dreq = (path: string) => delegated.request(path, { headers: auth });

    expect(await (await dreq(`/tenants/${t1}/scopes/${sV}/tables`)).json()).toEqual([
      { name: 'widget', rowCount: 2, system: false },
    ]);
    expect((await (await dreq(`/tenants/${t1}/scopes/${sV}/tables/widget`)).json()).rows).toEqual([['a'], ['b']]);
    // Proof the read went to the VERTICAL, not this host's own (empty) scope DB.
    expect(calls).toEqual([`list:${sV}`, `read:${sV}:widget`]);
  });

  it("relays the vertical's own introspection refusal instead of collapsing to 500", async () => {
    // The "Couldn't load the database — internal error" incident: a vertical answered
    // /internal/tables with an honest JSON 501, and the /tables route let it fall to the
    // generic error boundary, which flattened it into 500 "internal error". The boundary
    // now passes a ControlPlaneError through verbatim — status AND message.
    const sR = scopeId.parse(ulid());
    await host.provisionScope(staff, { tenantId: t1, scopeId: sR, vertical: 'demo-vert' });
    await host.admin.activateScope(staff, t1, sR);
    const refusing = {
      listScopeTables: async () => {
        throw new ControlPlaneError(501, 'demo-vert does not implement GET /internal/tables');
      },
    } as unknown as VerticalClient;
    const delegated = createControlPlaneApi({
      host,
      authenticate: UNSAFE_devPlatformActorAuth(),
      verticals: { 'demo-vert': refusing },
    });
    const res = await delegated.request(`/tenants/${t1}/scopes/${sR}/tables`, { headers: auth });
    expect(res.status).toBe(501);
    expect(((await res.json()) as { error: string }).error).toContain('does not implement');
  });

  it('reads the owner seat through the vertical and mints a claim link on its canonical hostname (#925)', async () => {
    const sO = scopeId.parse(ulid());
    await host.provisionScope(staff, { tenantId: t1, scopeId: sO, vertical: 'demo-vert' });
    await host.admin.activateScope(staff, t1, sO);
    // Two hostnames: an alias and the canonical `app` one — the link must open on the latter.
    await host.admin.bindHostname(staff, {
      hostname: 'desk-alias.global.substrat.run', tenantId: t1, scopeId: sO, surface: 'app', region: null, canonical: false,
    });
    await host.admin.bindHostname(staff, {
      hostname: 'desk.global.substrat.run', tenantId: t1, scopeId: sO, surface: 'app', region: null, canonical: true,
    });
    const owner = principalId.parse(ulid());
    const seat = { state: 'unclaimed', owner, firstSignIn: { open: false, until: '2026-08-28T12:15:00.000Z' }, claimLink: null };
    const minted: { origin: string; actor?: string }[] = [];
    const fakeVertical = {
      ownerSeat: async () => seat,
      mintOwnerClaim: async (input: { origin: string; actor?: string }) => {
        minted.push(input);
        return { claimUrl: `${input.origin}/?claim=tok`, expiresAt: '2026-08-28T12:30:00.000Z' };
      },
    } as unknown as VerticalClient;
    const delegated = createControlPlaneApi({ host, authenticate: UNSAFE_devPlatformActorAuth(), verticals: { 'demo-vert': fakeVertical } });

    const seatRes = await delegated.request(`/tenants/${t1}/scopes/${sO}/owner-seat`, { headers: auth });
    expect(seatRes.status).toBe(200);
    expect(await seatRes.json()).toEqual(seat);

    const claimRes = await delegated.request(`/tenants/${t1}/scopes/${sO}/owner-claim`, { method: 'POST', headers: auth });
    expect(claimRes.status).toBe(201);
    expect(await claimRes.json()).toEqual({ claimUrl: 'https://desk.global.substrat.run/?claim=tok', expiresAt: '2026-08-28T12:30:00.000Z' });
    // The origin came from the platform's own hostname directory, canonical first — never a body.
    expect(minted.map((m) => m.origin)).toEqual(['https://desk.global.substrat.run']);
    // …and the actor who asked rides along, for the vertical to record as the link's minter (#1686).
    expect(platformActorId.safeParse(minted[0]!.actor).success).toBe(true);

    // Cross-tenant fails closed (K-3): another tenant's pair reads as absent.
    expect((await delegated.request(`/tenants/${t2}/scopes/${sO}/owner-seat`, { headers: auth })).status).toBe(404);
    expect((await delegated.request(`/tenants/${t2}/scopes/${sO}/owner-claim`, { method: 'POST', headers: auth })).status).toBe(404);

    // The vertical's own refusal (a claimed seat is its 409) is relayed verbatim, not flattened.
    const claimed = {
      mintOwnerClaim: async () => { throw new ControlPlaneError(409, 'the owner seat is already claimed'); },
    } as unknown as VerticalClient;
    const claimedApi = createControlPlaneApi({ host, authenticate: UNSAFE_devPlatformActorAuth(), verticals: { 'demo-vert': claimed } });
    const conflict = await claimedApi.request(`/tenants/${t1}/scopes/${sO}/owner-claim`, { method: 'POST', headers: auth });
    expect(conflict.status).toBe(409);
    expect(((await conflict.json()) as { error: string }).error).toContain('already claimed');

    // A scope with no hostname has nowhere for a link to open: 409 before the vertical is asked.
    const sN = scopeId.parse(ulid());
    await host.provisionScope(staff, { tenantId: t1, scopeId: sN, vertical: 'demo-vert' });
    await host.admin.activateScope(staff, t1, sN);
    const noHost = await delegated.request(`/tenants/${t1}/scopes/${sN}/owner-claim`, { method: 'POST', headers: auth });
    expect(noHost.status).toBe(409);
    expect(minted).toHaveLength(1);

    // A co-located scope (no vertical client) has no seat to ask about — 501, not a fabricated answer.
    expect((await req(`/tenants/${t1}/scopes/${s1}/owner-seat`)).status).toBe(501);
  });

  it('gathers the tenant entitlements itself and delivers them WITH provisioning (#310)', async () => {
    const sE = await recordedScope('demo-vert');
    const owner = principalId.parse(ulid());
    // The tenant holds a plan on the shared control plane BEFORE the vertical is asked.
    await host.admin.grantEntitlement(staff, t1, 'housing', { quota: 25, plan: 'pro' });

    let captured: { entitlements?: EntitlementGrant[] } | undefined;
    const fakeVertical = {
      provisionInstance: async (input: { entitlements?: EntitlementGrant[] }) => {
        captured = input;
        return { tenantId: t1, scopeId: sE, owner };
      },
    } as unknown as VerticalClient;
    const delegated = createControlPlaneApi({
      host,
      authenticate: UNSAFE_devPlatformActorAuth(),
      verticals: { 'demo-vert': fakeVertical },
    });

    // The request body carries NO entitlements — the platform is authoritative and gathers them.
    const res = await delegated.request('/verticals/demo-vert/instances', {
      method: 'POST',
      headers: auth,
      body: JSON.stringify({ tenantId: t1, scopeId: sE, owner, slug: 'acme-hr', name: 'Acme HR' }),
    });
    expect(res.status).toBe(201);
    // The full grant view (quota/plan) reached the vertical, gathered by the platform itself.
    expect(captured?.entitlements?.find((e) => e.entitlementKey === 'housing')).toMatchObject({
      entitlementKey: 'housing',
      quota: 25,
      plan: 'pro',
    });
  });

  it('calls nothing for a scope that is not recorded, or is another app’s', async () => {
    let called = 0;
    const vertical = {
      ownerSeat: async () => ({ state: 'claimed', owner: null, firstSignIn: null, claimLink: null }),
      provisionInstance: async () => {
        called += 1;
        return {};
      },
    } as unknown as VerticalClient;
    const delegated = createControlPlaneApi({ host, authenticate: UNSAFE_devPlatformActorAuth(), verticals: { 'demo-vert': vertical, 'other-vert': vertical } });
    const living = await recordedScope('demo-vert');
    await host.admin.activateScope(staff, t1, living);
    for (const [slug, scope, error] of [
      ['other-vert', living, /is not an install of 'other-vert'/],
      ['demo-vert', scopeId.parse(ulid()), /is recorded for this tenant/],
    ] as const) {
      const res = await delegated.request(`/verticals/${slug}/instances`, {
        method: 'POST',
        headers: auth,
        body: JSON.stringify({ tenantId: t1, scopeId: scope, owner: principalId.parse(ulid()), slug: 'held', name: 'Held' }),
      });
      expect(res.status).toBe(409);
      expect(((await res.json()) as { error: string }).error).toMatch(error);
    }
    expect(called).toBe(0);
  });

  it('asks and provisions a scope in use on the deployment it runs on, and a first install on the app’s', async () => {
    const calls: string[] = [];
    /** A deployment with its own records: what it answers about the seat is its own. */
    const deployment = (name: string, state: 'claimed' | 'unknown', lose = 0) => {
      let lost = lose;
      return {
        ownerSeat: async () => {
          calls.push(`${name} asked`);
          return { state, owner: null, firstSignIn: null, claimLink: null };
        },
        provisionInstance: async () => {
          calls.push(`${name} provisioned`);
          if (lost-- > 0) throw new ControlPlaneError(0, 'the answer was lost');
          return {};
        },
      } as unknown as VerticalClient;
    };
    const appDefault = deployment('default', 'unknown', 1);
    const earlier = deployment('earlier', 'claimed');
    const delegated = createControlPlaneApi({
      host,
      authenticate: UNSAFE_devPlatformActorAuth(),
      verticals: { 'demo-vert': appDefault },
      resolveVerticalRef: async (ref) => (ref === 'demo-vert-earlier' ? earlier : undefined),
      provisionRetryDelaysMs: [],
    });
    const provision = (scope: string) =>
      delegated.request('/verticals/demo-vert/instances', {
        method: 'POST',
        headers: auth,
        body: JSON.stringify({ tenantId: t1, scopeId: scope, owner: principalId.parse(ulid()), slug: 'held', name: 'Held' }),
      });

    // A first install whose answer is lost, and its retry: still `provisioning`, nothing asked.
    const fresh = await recordedScope('demo-vert');
    expect((await provision(fresh)).status).toBeGreaterThanOrEqual(500);
    expect((await provision(fresh)).status).toBe(201);
    expect(calls.splice(0)).toEqual(['default provisioned', 'default provisioned']);

    // In use, on an earlier version: that script holds the record, the app's default one holds none.
    const desk = await recordedScope('demo-vert');
    await host.admin.activateScope(staff, t1, desk);
    await host.admin.setScopeServingRef(staff, t1, desk, 'demo-vert-earlier');
    expect((await provision(desk)).status).toBe(201);
    expect(calls.splice(0)).toEqual(['earlier asked', 'earlier provisioned']);

    // In use with no record where it runs: refused, and nothing provisioned.
    const bare = await recordedScope('demo-vert');
    await host.admin.activateScope(staff, t1, bare);
    const res = await provision(bare);
    expect(res.status).toBe(409);
    expect(((await res.json()) as { error: string }).error).toMatch(/Do not run it again/);
    expect(calls).toEqual(['default asked']);
  });

  // -- #332: builder-triggerable recovery for a scope bricked to zero tuples ---

  it('re-provisions a scope to repair the #332 lockout — delegates to the vertical, no owner, re-gathered entitlements', async () => {
    const sP = scopeId.parse(ulid());
    const owner = principalId.parse(ulid());
    await host.provisionScope(staff, { tenantId: t1, scopeId: sP, vertical: 'demo-vert' });
    await host.admin.activateScope(staff, t1, sP);
    await host.admin.grantEntitlement(staff, t1, 'housing', { quota: 10, plan: 'pro' });

    let captured: { tenantId?: string; scopeId?: string; owner?: string; entitlements?: EntitlementGrant[] } | undefined;
    const fakeVertical = {
      reconcileInstance: async (input: { tenantId: string; scopeId: string; entitlements?: EntitlementGrant[] }) => {
        captured = input;
        return { tenantId: t1, scopeId: sP, owner };
      },
    } as unknown as VerticalClient;
    const delegated = createControlPlaneApi({
      host,
      authenticate: UNSAFE_devPlatformActorAuth(),
      verticals: { 'demo-vert': fakeVertical },
    });

    // The request body is empty — the platform delivers no owner (it never persisted one) and
    // gathers the tenant's entitlements itself, exactly as at provision.
    const res = await delegated.request(`/tenants/${t1}/scopes/${sP}/provision`, { method: 'POST', headers: auth });
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ scopeId: sP, owner });
    expect(captured).toMatchObject({ tenantId: t1, scopeId: sP });
    expect(captured?.owner).toBeUndefined(); // the vertical re-sources the owner; the CP never sends one
    // #2263: and accepts the ownerless reconcile from a vertical that keeps no owner of record.
    expect(captured).toMatchObject({ ownerless: 'seat' });
    expect(captured?.entitlements?.find((e) => e.entitlementKey === 'housing')).toMatchObject({ quota: 10, plan: 'pro' });
  });

  it('relays an ownerless reconcile as owner null, never as an owner re-granted (#2263)', async () => {
    const sO = scopeId.parse(ulid());
    await host.provisionScope(staff, { tenantId: t1, scopeId: sO, vertical: 'demo-vert' });
    await host.admin.activateScope(staff, t1, sO);
    const ownerless = {
      reconcileInstance: async () => ({ tenantId: t1, scopeId: sO, owner: null }),
    } as unknown as VerticalClient;
    const delegated = createControlPlaneApi({ host, authenticate: UNSAFE_devPlatformActorAuth(), verticals: { 'demo-vert': ownerless } });
    const res = await delegated.request(`/tenants/${t1}/scopes/${sO}/provision`, { method: 'POST', headers: auth });
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ scopeId: sO, owner: null });
  });

  it("relays the vertical's reconcile refusal (no owner of record) instead of collapsing to 500", async () => {
    const sN = scopeId.parse(ulid());
    await host.provisionScope(staff, { tenantId: t1, scopeId: sN, vertical: 'demo-vert' });
    await host.admin.activateScope(staff, t1, sN);
    const refusing = {
      reconcileInstance: async () => {
        throw new ControlPlaneError(409, 'no owner of record for scope — cannot reconcile; re-run the full install');
      },
    } as unknown as VerticalClient;
    const delegated = createControlPlaneApi({
      host,
      authenticate: UNSAFE_devPlatformActorAuth(),
      verticals: { 'demo-vert': refusing },
    });
    const res = await delegated.request(`/tenants/${t1}/scopes/${sN}/provision`, { method: 'POST', headers: auth });
    expect(res.status).toBe(409);
    expect(((await res.json()) as { error: string }).error).toMatch(/no owner of record/);
  });

  it('404s a provision for a scope the tenant does not own', async () => {
    const res = await json(`/tenants/${t1}/scopes/${scopeId.parse(ulid())}/provision`, 'POST', {});
    expect(res.status).toBe(404);
  });

  // -- #592: connection grants ride the same gather-and-deliver channel --------

  it('heals a connection toward the connector\'s declaration before gathering (#726)', async () => {
    // The route-level proof that the repair reaches a deployment. `reconcileConnectionGrants`
    // is unit-tested next door; what matters here is that the operator's existing lever —
    // the idempotent re-provision — now DELIVERS a declared grant the connection never
    // received, with no credential anywhere in the path. Before this, the gather could only
    // ever deliver rows that already existed, so a missing capability was repairable solely
    // by re-typing a working credential (#716, #841).
    // Its own tenant: this leaves live connections and grants behind, and the sibling
    // tests below count both for t1.
    const tH = tenantId.parse(ulid());
    const sH = scopeId.parse(ulid());
    const owner = principalId.parse(ulid());
    await host.admin.createTenant(staff, { id: tH, slug: `heal-${tH.toLowerCase()}`, name: 'Heal' });
    await host.provisionScope(staff, { tenantId: tH, scopeId: sH, vertical: 'demo-vert' });
    await host.admin.activateScope(staff, tH, sH);
    const connId = connectionId.parse(ulid());
    await host.admin.createConnection(staff, {
      id: connId,
      tenantId: tH,
      vertical: 'demo-vert',
      provider: 'signer',
      label: 'Signer',
      secret: { accessToken: 'a-working-credential' },
    });
    const RECORD = permissionKey.parse('protocol:record-signature');
    const ATTACH = permissionKey.parse('protocol:attach');
    // Connected before the connector declared `attach` — the live tenant's exact shape.
    await host.admin.grantToConnection(staff, {
      connectionId: connId,
      permission: RECORD,
      node: { tenantId: tH, scopeId: sH },
      grantedBy: staff,
    });

    type Delivered = { connectionGrants?: { connectionId: string; permission: string }[] };
    let reconciled: Delivered | undefined;
    const fakeVertical = {
      reconcileInstance: async (input: Delivered) => {
        reconciled = input;
        return { tenantId: tH, scopeId: sH, owner };
      },
    } as unknown as VerticalClient;
    const delegated = createControlPlaneApi({
      host,
      authenticate: UNSAFE_devPlatformActorAuth(),
      verticals: { 'demo-vert': fakeVertical },
      connectorGrants: { signer: [RECORD, ATTACH] },
    });

    const res = await delegated.request(`/tenants/${tH}/scopes/${sH}/provision`, {
      method: 'POST',
      headers: auth,
    });
    expect(res.status).toBe(200);
    expect(new Set(reconciled?.connectionGrants?.map((g) => g.permission))).toEqual(
      new Set([RECORD, ATTACH]),
    );
    // The credential is exactly as it was — the repair never went near it.
    expect((await host.admin.openConnection(tH, 'demo-vert', 'signer'))?.secret).toEqual({
      accessToken: 'a-working-credential',
    });
  });

  it('gathers connection grants and delivers them WITH provisioning and reconcile (#592)', async () => {
    const sA = scopeId.parse(ulid()); // exists when the grants are written
    const sB = scopeId.parse(ulid()); // provisioned AFTER the grants — the issue's failing case
    const owner = principalId.parse(ulid());
    await host.provisionScope(staff, { tenantId: t1, scopeId: sA, vertical: 'demo-vert' });
    await host.admin.activateScope(staff, t1, sA);
    const connId = connectionId.parse(ulid());
    await host.admin.createConnection(staff, {
      id: connId,
      tenantId: t1,
      vertical: 'demo-vert',
      provider: 'signer',
      label: 'Signer',
      secret: { accessToken: 'x' },
    });
    const RECORD = permissionKey.parse('protocol:record-signature');
    const READ = permissionKey.parse('protocol:read');
    await host.admin.grantToConnection(staff, {
      connectionId: connId,
      permission: RECORD,
      node: { tenantId: t1, scopeId: null }, // tenant-wide: must reach every install
      grantedBy: staff,
    });
    await host.admin.grantToConnection(staff, {
      connectionId: connId,
      permission: READ,
      node: { tenantId: t1, scopeId: sA }, // scope-targeted: must reach ONLY sA
      grantedBy: staff,
    });

    type Delivered = { connectionGrants?: { connectionId: string; permission: string }[] };
    let provisioned: Delivered | undefined;
    let reconciled: Delivered | undefined;
    const fakeVertical = {
      provisionInstance: async (input: Delivered) => {
        provisioned = input;
        return { tenantId: t1, scopeId: sB, owner };
      },
      reconcileInstance: async (input: Delivered) => {
        reconciled = input;
        return { tenantId: t1, scopeId: sA, owner };
      },
      connectorGrants: async () => [],
    } as unknown as VerticalClient;
    const delegated = createControlPlaneApi({
      host,
      authenticate: UNSAFE_devPlatformActorAuth(),
      verticals: { 'demo-vert': fakeVertical },
    });
    const dreq = (path: string, body?: unknown) =>
      delegated.request(path, { method: 'POST', headers: auth, body: body === undefined ? undefined : JSON.stringify(body) });

    // A NEW install receives the tenant-wide grant — and not the one targeting sA.
    await host.provisionScope(staff, { tenantId: t1, scopeId: sB, vertical: 'demo-vert' });
    const res = await dreq('/verticals/demo-vert/instances', { tenantId: t1, scopeId: sB, owner, slug: 'post-grant', name: 'Post Grant' });
    expect(res.status).toBe(201);
    expect(provisioned?.connectionGrants).toEqual([{ connectionId: connId, permission: RECORD }]);

    // Reconcile of the pre-existing scope back-fills BOTH (the repair channel).
    expect((await dreq(`/tenants/${t1}/scopes/${sA}/provision`)).status).toBe(200);
    expect(reconciled?.connectionGrants).toHaveLength(2);
    expect(new Set(reconciled?.connectionGrants?.map((g) => g.permission))).toEqual(new Set([RECORD, READ]));

    // The grants are readable directory-side (connections.md §6.2.4).
    const listed = (await (await req(`/tenants/${t1}/connection-grants`)).json()) as { scopeId: string | null }[];
    expect(listed).toHaveLength(2);

    // A revoked connection's grants stop being delivered — absent from the next gather.
    await host.admin.revokeConnection(staff, connId);
    expect((await dreq(`/tenants/${t1}/scopes/${sA}/provision`)).status).toBe(200);
    expect(reconciled?.connectionGrants).toEqual([]);
  });

  // -- the tenant-scoped connection store (connections.md §3.5, dashboard half) --

  it('upserts, lists (secretless), and revokes a tenant connection', async () => {
    const sConn = scopeId.parse(ulid());
    await host.provisionScope(staff, { tenantId: t1, scopeId: sConn, vertical: 'conn-vert' });
    await host.admin.activateScope(staff, t1, sConn);

    const body = {
      scopeId: sConn,
      provider: 'scrive',
      label: 'Scrive (testbed)',
      secret: { clientId: 'ci', clientSecret: 'cs-SECRET', tokenId: 'ti', tokenSecret: 'ts-SECRET' },
      grants: ['protocol:record-signature'],
      createdBy: principalId.parse(ulid()),
    };

    // Create: the vertical comes from the directory's scope record, never the body.
    const created = await (await json(`/tenants/${t1}/connections`, 'POST', body)).json() as { connectionId: string; created: boolean };
    expect(created.created).toBe(true);

    // A body naming a different tenant is refused, not silently rewritten.
    expect((await json(`/tenants/${t1}/connections`, 'POST', { ...body, tenantId: t2 })).status).toBe(400);
    // An unknown scope is a 404 from the relay, mapped to the route's status.
    expect((await json(`/tenants/${t1}/connections`, 'POST', { ...body, scopeId: scopeId.parse(ulid()) })).status).toBe(404);

    // Rotate in place: same id, still one live row.
    const rotated = await (await json(`/tenants/${t1}/connections`, 'POST', body)).json() as { connectionId: string; created: boolean };
    expect(rotated).toMatchObject({ connectionId: created.connectionId, created: false });

    // The list is metadata only — the credential is unrepresentable on the row.
    const listRes = await req(`/tenants/${t1}/connections?vertical=conn-vert&provider=scrive`);
    expect(listRes.status).toBe(200);
    const rows = await listRes.json() as { id: string; vertical: string; status: string }[];
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ id: created.connectionId, vertical: 'conn-vert', provider: 'scrive', status: 'active' });
    expect(JSON.stringify(rows)).not.toContain('SECRET');

    // Revoke is tenant-scoped with existence hiding: an unknown id and a foreign
    // tenant's id answer the same 404.
    expect((await req(`/tenants/${t1}/connections/${ulid()}`, { method: 'DELETE' })).status).toBe(404);
    expect((await req(`/tenants/${t2}/connections/${created.connectionId}`, { method: 'DELETE' })).status).toBe(404);
    expect((await req(`/tenants/${t1}/connections/${created.connectionId}`, { method: 'DELETE' })).status).toBe(204);
    // Idempotent: revoking the revoked row is a no-op 204.
    expect((await req(`/tenants/${t1}/connections/${created.connectionId}`, { method: 'DELETE' })).status).toBe(204);

    // Revoked rows leave the default list; includeRevoked=1 still shows them.
    expect(await (await req(`/tenants/${t1}/connections?provider=scrive`)).json()).toEqual([]);
    const all = await (await req(`/tenants/${t1}/connections?provider=scrive&includeRevoked=1`)).json() as { status: string }[];
    expect(all.map((r) => r.status)).toEqual(['revoked']);
  });

  it('answers 503, not 500, when the deployment holds no SecretBox (#603)', async () => {
    // The prod shape: a control plane deployed without SECRET_BOX_KEY. The store refuses
    // (it must — unsealed is not an option), and before this the refusal reached the
    // generic 500 handler, so the operator read it as a bug in the credential. It is a
    // deployment fact the plane knew at boot, and 503 is how it says so.
    const boxless = mkdtempSync(join(tmpdir(), 'cp-api-nobox-'));
    const noBoxHost = new SqliteScopeHost({ dir: boxless });
    const noBoxApp = createControlPlaneApi({ host: noBoxHost, authenticate: UNSAFE_devPlatformActorAuth() });
    const tn = tenantId.parse(ulid());
    const sn = scopeId.parse(ulid());
    await noBoxHost.admin.createTenant(staff, { id: tn, slug: 'nobox', name: 'No box' });
    await noBoxHost.provisionScope(staff, { tenantId: tn, scopeId: sn, vertical: 'conn-vert' });

    const res = await noBoxApp.request(`/tenants/${tn}/connections`, {
      method: 'POST',
      headers: auth,
      body: JSON.stringify({
        scopeId: sn,
        provider: 'scrive',
        secret: { clientId: 'ci', clientSecret: 'cs-SECRET' },
        grants: [],
        createdBy: principalId.parse(ulid()),
      }),
    });
    expect(res.status).toBe(503);
    // Names what to set. A generic body here is what sent the last operator to a worker tail.
    expect(((await res.json()) as { error: string }).error).toMatch(/SECRET_BOX_KEY/);
    expect(await noBoxHost.admin.listConnections(staff, { tenantId: tn })).toHaveLength(0);

    await noBoxHost.close();
    rmSync(boxless, { recursive: true, force: true });
  });

  // -- connection inspection (#605): verify + activity ------------------------

  it('verifies a credential and serves the connector’s projected activity', async () => {
    const sInspect = scopeId.parse(ulid());
    await host.provisionScope(staff, { tenantId: t1, scopeId: sInspect, vertical: 'inspect-vert' });
    await host.admin.activateScope(staff, t1, sInspect);
    const created = (await (
      await json(`/tenants/${t1}/connections`, 'POST', {
        scopeId: sInspect,
        provider: 'scrive',
        secret: { clientId: 'ci', clientSecret: 'cs-SECRET', tokenId: 'ti', tokenSecret: 'ts-SECRET' },
        createdBy: principalId.parse(ulid()),
      })
    ).json()) as { connectionId: string };

    // A stand-in connector: the routes are pure transport over the declared shape, and
    // proving that means proving they carry a provider's answer without interpreting it.
    let sawLive: boolean | undefined;
    let sawSource: string | undefined;
    let probeOk = true;
    const inspected = createControlPlaneApi({
      host,
      authenticate: UNSAFE_devPlatformActorAuth(),
      connectionInspectors: {
        scrive: {
          probe: async (_h, row) => ({
            ok: probeOk,
            accountRef: `acct-for-${row.id}`,
            accountLabel: 'Mock Company',
            facts: [{ label: 'Company', value: 'Mock Company' }],
            error: probeOk ? null : 'the provider refused',
          }),
          activity: async (_h, _row, opts) => {
            sawLive = opts.live;
            sawSource = opts.source;
            return {
              source: opts.source,
              live: opts.live,
              entries: [
                {
                  key: 'scrive:dispatch:01JINSTANCE',
                  title: 'Anställningsavtal',
                  reference: 'doc-1',
                  status: 'awaiting signatures',
                  at: null,
                  facts: [{ label: 'Arbetsgivare', value: 'awaiting signature' }],
                },
              ],
            };
          },
          credential: async () => ({
            fields: [
              { key: 'clientId', label: 'Client credentials identifier', value: 'ci', masked: false },
              { key: 'clientSecret', label: 'Client credentials secret', value: '••••••••', masked: true },
            ],
          }),
        },
      },
    });
    const ireq = (path: string, init?: RequestInit) => inspected.request(path, { headers: auth, ...init });

    const verified = await ireq(`/tenants/${t1}/connections/${created.connectionId}/verify`, { method: 'POST' });
    expect(verified.status).toBe(200);
    expect(await verified.json()).toMatchObject({ ok: true, accountLabel: 'Mock Company' });

    // A sweep's back-off ends on an answer that is OK, and on no other.
    const swept = { id: connectionId.parse(created.connectionId), tenantId: t1 };
    const waiting = { count: 3, at: '2026-01-01T00:00:00.000Z', notBefore: '2026-01-01T01:00:00.000Z', against: 'x' };
    await setSweepFailing(host, swept, waiting);
    probeOk = false;
    await ireq(`/tenants/${t1}/connections/${created.connectionId}/verify`, { method: 'POST' });
    expect((await readSweepMarker(host, swept)).marker?.failing).toEqual(waiting);
    probeOk = true;
    await ireq(`/tenants/${t1}/connections/${created.connectionId}/verify`, { method: 'POST' });
    expect((await readSweepMarker(host, swept)).marker?.failing).toBeUndefined();

    const activity = await ireq(`/tenants/${t1}/connections/${created.connectionId}/activity?live=1`);
    expect(activity.status).toBe(200);
    expect(sawLive).toBe(true);
    expect(await activity.json()).toMatchObject({ source: 'ledger', live: true, entries: [{ reference: 'doc-1' }] });
    // Absent `live` means the ledger's own view — the flag is never assumed.
    await ireq(`/tenants/${t1}/connections/${created.connectionId}/activity`);
    expect(sawLive).toBe(false);
    expect(sawSource).toBe('ledger');

    // `source=provider` asks the other question; a nonsense value falls back to the
    // ledger rather than 400ing, because the default is always a safe answer.
    await ireq(`/tenants/${t1}/connections/${created.connectionId}/activity?source=provider`);
    expect(sawSource).toBe('provider');
    await ireq(`/tenants/${t1}/connections/${created.connectionId}/activity?source=nonsense`);
    expect(sawSource).toBe('ledger');

    // The credential view: identifiers whole, secrets reduced — and the plaintext the
    // store holds never appears in it.
    const credential = await ireq(`/tenants/${t1}/connections/${created.connectionId}/credential`);
    expect(credential.status).toBe(200);
    const body = await credential.text();
    expect(JSON.parse(body)).toMatchObject({ fields: [{ key: 'clientId', masked: false }, { masked: true }] });
    expect(body).not.toContain('SECRET');

    // K-3 existence hiding, the same law as revoke: a foreign tenant's connection id and
    // an absent one are indistinguishable.
    expect((await ireq(`/tenants/${t2}/connections/${created.connectionId}/verify`, { method: 'POST' })).status).toBe(404);
    expect((await ireq(`/tenants/${t1}/connections/${ulid()}/activity`)).status).toBe(404);

    // No inspector wired ⇒ 501. "This platform cannot verify that yet" is true; an empty
    // 200 would read as "your credential is fine".
    expect((await req(`/tenants/${t1}/connections/${created.connectionId}/verify`, { method: 'POST' })).status).toBe(501);
    expect((await req(`/tenants/${t1}/connections/${created.connectionId}/activity`)).status).toBe(501);
    expect((await req(`/tenants/${t1}/connections/${created.connectionId}/credential`)).status).toBe(501);

    // #2732: a connector opens the tenant's connection for a provider, so a scope's own reads as
    // absent here rather than answering with the tenant's credential under its id.
    const own = connectionId.parse(ulid());
    await host.admin.createConnection(staff, {
      id: own, tenantId: t1, vertical: 'inspect-vert', provider: 'scrive', label: 'own', secret: { clientId: 'own' }, ownerScopeId: sInspect,
    });
    expect((await ireq(`/tenants/${t1}/connections/${own}/verify`, { method: 'POST' })).status).toBe(404);
    expect((await ireq(`/tenants/${t1}/connections/${own}/credential`)).status).toBe(404);
    // #3201: unless the provider's connector opens a scope's own (`scopeOwned`): then the row is handed
    // to it, owner and all, and answered.
    let handed: string | null | undefined;
    const ownable = createControlPlaneApi({
      host,
      authenticate: UNSAFE_devPlatformActorAuth(),
      connectionInspectors: {
        scrive: {
          scopeOwned: true,
          probe: async (_h, row) => {
            handed = row.ownerScopeId;
            return { ok: true, accountRef: null, accountLabel: 'Own Company', facts: [], error: null };
          },
          probeCandidate: async () => undefined,
          credential: async () => ({ fields: [{ key: 'clientId', label: 'Client id', value: 'own', masked: false }] }),
        },
      },
    });
    const oreq = (path: string, init?: RequestInit) => ownable.request(path, { headers: auth, ...init });
    expect(await (await oreq(`/tenants/${t1}/connections/${own}/verify`, { method: 'POST' })).json()).toMatchObject({ ok: true, accountLabel: 'Own Company' });
    expect(handed).toBe(sInspect);
    expect((await oreq(`/tenants/${t1}/connections/${own}/credential`)).status).toBe(200);

    // A revoked connection has no secret left to probe with — 404, like an absent one.
    await host.admin.revokeConnection(staff, connectionId.parse(created.connectionId));
    expect((await ireq(`/tenants/${t1}/connections/${created.connectionId}/verify`, { method: 'POST' })).status).toBe(404);
  });

  it("prepares the provider's half of a credential on the dashboard's path, and serves the public certificate (#2100)", async () => {
    const sCert = scopeId.parse(ulid());
    await host.provisionScope(staff, { tenantId: t1, scopeId: sCert, vertical: 'cert-vert' });
    await host.admin.activateScope(staff, t1, sCert);
    const PEM = '-----BEGIN CERTIFICATE-----\nAAAA\n-----END CERTIFICATE-----\n';
    const withCert = createControlPlaneApi({
      host,
      authenticate: UNSAFE_devPlatformActorAuth(),
      connectionInspectors: {
        mailbox: {
          prepareCandidate: async (candidate) => ({
            secret: { ...candidate, privateKey: 'PLATFORM-MADE' },
            expiresAt: '2027-10-07T12:00:00.000Z',
          }),
          certificate: async (_h, row) =>
            row.label === 'no-cert' ? null : { pem: PEM, thumbprint: 'ABCDEF', notAfter: '2027-10-07T12:00:00.000Z' as never },
        },
      },
    });
    const creq = (path: string, init?: RequestInit) => withCert.request(path, { headers: auth, ...init });

    const created = (await (
      await creq(`/tenants/${t1}/connections`, {
        method: 'POST',
        headers: { ...auth, 'content-type': 'application/json' },
        body: JSON.stringify({ scopeId: sCert, provider: 'mailbox', secret: { clientId: 'c' }, createdBy: principalId.parse(ulid()) }),
      })
    ).json()) as { connectionId: string };
    // The dashboard's door reaches the same preparation the vertical's relay does.
    expect((await host.admin.openConnection(t1, 'cert-vert', 'mailbox'))?.secret).toEqual({ clientId: 'c', privateKey: 'PLATFORM-MADE' });

    const cert = await creq(`/tenants/${t1}/connections/${created.connectionId}/certificate`);
    expect(cert.status).toBe(200);
    const body = await cert.text();
    expect(JSON.parse(body)).toEqual({ pem: PEM, thumbprint: 'ABCDEF', notAfter: '2027-10-07T12:00:00.000Z' });
    expect(body).not.toContain('PLATFORM-MADE');

    // A foreign tenant's id is an absent one; no inspector, or no certificate, is a 404 too.
    expect((await creq(`/tenants/${t2}/connections/${created.connectionId}/certificate`)).status).toBe(404);
    expect((await req(`/tenants/${t1}/connections/${created.connectionId}/certificate`)).status).toBe(404);
  });

  it('serves the successor a certificate rotation adds, beside the certificate in use (#2100)', async () => {
    const sNext = scopeId.parse(ulid());
    await host.provisionScope(staff, { tenantId: t1, scopeId: sNext, vertical: 'cert-next-vert' });
    await host.admin.activateScope(staff, t1, sNext);
    const PEM = '-----BEGIN CERTIFICATE-----\nAAAA\n-----END CERTIFICATE-----\n';
    const NEXT = { pem: PEM.replace('AAAA', 'BBBB'), thumbprint: '123456', notAfter: '2028-09-07T12:00:00.000Z' };
    const rotating = createControlPlaneApi({
      host,
      authenticate: UNSAFE_devPlatformActorAuth(),
      connectionInspectors: {
        mailbox: {
          certificate: async () => ({ pem: PEM, thumbprint: 'ABCDEF', notAfter: '2027-10-07T12:00:00.000Z' as never, next: NEXT as never }),
        },
      },
    });
    const rreq = (path: string, init?: RequestInit) => rotating.request(path, { headers: auth, ...init });
    const created = (await (
      await rreq(`/tenants/${t1}/connections`, {
        method: 'POST',
        headers: { ...auth, 'content-type': 'application/json' },
        body: JSON.stringify({ scopeId: sNext, provider: 'mailbox', secret: { clientId: 'c' }, createdBy: principalId.parse(ulid()) }),
      })
    ).json()) as { connectionId: string };
    const cert = await rreq(`/tenants/${t1}/connections/${created.connectionId}/certificate`);
    expect(cert.status).toBe(200);
    expect(await cert.json()).toEqual({ pem: PEM, thumbprint: 'ABCDEF', notAfter: '2027-10-07T12:00:00.000Z', next: NEXT });
  });

  it("the dashboard's door keys a probe-keyed provider on the account its probe names (#3211)", async () => {
    const tKeyed = tenantId.parse(ulid());
    const sKeyed = scopeId.parse(ulid());
    await host.admin.createTenant(staff, { id: tKeyed, slug: 'keyed', name: 'Keyed' });
    await host.provisionScope(staff, { tenantId: tKeyed, scopeId: sKeyed, vertical: 'keyed-vert' });
    await host.admin.activateScope(staff, tKeyed, sKeyed);
    const keyed = createControlPlaneApi({
      host,
      authenticate: UNSAFE_devPlatformActorAuth(),
      connectionInspectors: {
        paykey: {
          accountFromProbe: true,
          probeCandidate: async (secret) => ({ ok: true, refused: false, accountRef: `acct_${secret.key![0]}`, accountLabel: null, facts: [], error: null }),
        },
      },
    });
    const paste = async (key: string) =>
      (await (
        await keyed.request(`/tenants/${tKeyed}/connections`, {
          method: 'POST',
          headers: { ...auth, 'content-type': 'application/json' },
          body: JSON.stringify({ scopeId: sKeyed, provider: 'paykey', secret: { key }, createdBy: principalId.parse(ulid()) }),
        })
      ).json()) as { connectionId: string; created: boolean };
    const first = await paste('A1');
    expect(await paste('A2')).toEqual(expect.objectContaining({ connectionId: first.connectionId, created: false }));
    expect((await paste('B1')).created).toBe(true);
    const rows = await host.admin.listConnections(staff, { tenantId: tKeyed, provider: 'paykey' });
    expect(rows.map((r) => r.externalAccountRef).sort()).toEqual(['acct_A', 'acct_B']);
  });

  // -- per-instance config delivery (vertical-auth-detach.md §2.2) -----------

  it('delivers per-instance config through the vertical that owns the scope', async () => {
    const sC = scopeId.parse(ulid());
    await host.provisionScope(staff, { tenantId: t1, scopeId: sC, vertical: 'demo-vert' });
    await host.admin.activateScope(staff, t1, sC);

    const configured: unknown[] = [];
    const fakeVertical = {
      configureInstance: async (input: unknown) => {
        configured.push(input);
      },
    } as unknown as VerticalClient;
    const delegated = createControlPlaneApi({
      host,
      authenticate: UNSAFE_devPlatformActorAuth(),
      verticals: { 'demo-vert': fakeVertical },
    });
    const entries = [
      { key: 'ADMIN_EMAIL', value: 'root@acme.test' },
      { key: 'PUBLIC_ORIGIN', value: 'https://auth.acme.test' },
    ];
    const res = await delegated.request(`/tenants/${t1}/scopes/${sC}/configure`, {
      method: 'POST',
      headers: auth,
      body: JSON.stringify({ entries }),
    });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ applied: 2, enforces: [] });
    // The delivery went to the VERTICAL's deployment, addressed by tenant + scope
    // (tenant rides along for CP-less verticals that shard storage per tenant).
    expect(configured).toEqual([{ tenantId: t1, scopeId: sC, entries }]);
  });

  it('passes back what the instance enforces, and an empty delivery only asks (#4395)', async () => {
    const sQ = scopeId.parse(ulid());
    await host.provisionScope(staff, { tenantId: t1, scopeId: sQ, vertical: 'demo-vert' });
    await host.admin.activateScope(staff, t1, sQ);
    const configured: unknown[] = [];
    const fakeVertical = {
      configureInstance: async (input: unknown) => {
        configured.push(input);
        return { enforces: ['outside-api'] };
      },
    } as unknown as VerticalClient;
    const delegated = createControlPlaneApi({ host, authenticate: UNSAFE_devPlatformActorAuth(), verticals: { 'demo-vert': fakeVertical } });
    const res = await delegated.request(`/tenants/${t1}/scopes/${sQ}/configure`, { method: 'POST', headers: auth, body: JSON.stringify({ entries: [] }) });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ applied: 0, enforces: ['outside-api'] });
    expect(configured).toEqual([{ tenantId: t1, scopeId: sQ, entries: [] }]);
  });

  it('removes a setting from the instance and answers only what it confirmed; never a key the settings cannot name', async () => {
    const sR = scopeId.parse(ulid());
    await host.provisionScope(staff, { tenantId: t1, scopeId: sR, vertical: 'demo-vert' });
    await host.admin.activateScope(staff, t1, sR);
    const configured: unknown[] = [];
    let confirms: string[] | undefined = ['SMTP_PASSWORD'];
    const fakeVertical = {
      configureInstance: async (input: unknown) => {
        configured.push(input);
        return { enforces: [], ...(confirms ? { removed: confirms } : {}) };
      },
    } as unknown as VerticalClient;
    const delegated = createControlPlaneApi({ host, authenticate: UNSAFE_devPlatformActorAuth(), verticals: { 'demo-vert': fakeVertical } });
    const send = (body: object) => delegated.request(`/tenants/${t1}/scopes/${sR}/configure`, { method: 'POST', headers: auth, body: JSON.stringify(body) });

    const res = await send({ entries: [], remove: ['SMTP_PASSWORD'] });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ applied: 0, enforces: [], removed: ['SMTP_PASSWORD'] });
    expect(configured).toEqual([{ tenantId: t1, scopeId: sR, entries: [], remove: ['SMTP_PASSWORD'] }]);

    // An instance that does not confirm it: nothing is said removed.
    confirms = undefined;
    expect(await (await send({ entries: [], remove: ['SMTP_PASSWORD'] })).json()).toEqual({ applied: 0, enforces: [], removed: [] });

    // A platform key, or anything that is no setting's name, never reaches the instance.
    configured.length = 0;
    for (const key of ['substrat:auth', 'smtp_password']) expect((await send({ entries: [], remove: [key] })).status).toBe(400);
    expect(configured).toEqual([]);
  });

  it('answers 501 when the scope has no reachable vertical deployment', async () => {
    // Co-located/contract-test hosts run no vertical code — "authored but not
    // delivered" must be distinguishable from a failure, so: 501, not 500.
    const sN = scopeId.parse(ulid());
    await host.provisionScope(staff, { tenantId: t1, scopeId: sN });
    await host.admin.activateScope(staff, t1, sN);
    const res = await json(`/tenants/${t1}/scopes/${sN}/configure`, 'POST', {
      entries: [{ key: 'A', value: '1' }],
    });
    expect(res.status).toBe(501);
  });

  it('diagnoses a lineage fork on the config-delivery 501 (#399)', async () => {
    // The shape a hosted install hit: a scope installed under one slug while every version was pushed
    // under another (the push slug comes from package.json `name`), so no version resolves
    // and delivery 501s. The body must NAME the fork and the slug, not just say
    // "no deployment is bound" — that generic message cost a multi-hour hunt.
    const sF = scopeId.parse(ulid());
    await host.provisionScope(staff, { tenantId: t1, scopeId: sF, vertical: 'acme-substrat' });
    await host.admin.activateScope(staff, t1, sF);
    const res = await json(`/tenants/${t1}/scopes/${sF}/configure`, 'POST', {
      entries: [{ key: 'SUPABASE_URL', value: 'https://x.supabase.co' }],
    });
    expect(res.status).toBe(501);
    const { error } = (await res.json()) as { error: string };
    expect(error).toMatch(/lineage fork/i);
    expect(error).toContain('acme-substrat');
    expect(error).toMatch(/substrat\.slug/);
  });

  it('refuses a table-less restore with an actionable 422, not a bare internal error (#321)', async () => {
    const sB = scopeId.parse(ulid());
    await host.provisionScope(staff, { tenantId: t1, scopeId: sB, vertical: 'demo-vert' });
    await host.admin.activateScope(staff, t1, sB);
    const res = await json(`/tenants/${t1}/scopes/${sB}/restore`, 'POST', {
      tenantId: t1,
      scopeId: sB,
      capturedAt: new Date().toISOString(),
      tables: [],
    });
    expect(res.status).toBe(422);
    expect((await res.json()).error).toMatch(/no tables/);
  });

  it('flags an active scope with an empty role projection as a platform condition (#321)', async () => {
    const sH = scopeId.parse(ulid());
    await host.provisionScope(staff, { tenantId: t1, scopeId: sH, vertical: 'health-vert' });
    await host.admin.activateScope(staff, t1, sH);
    const rolesOf = (rowCount: number) =>
      ({
        listScopeTables: async () => [
          { name: '_substrat_roles', rowCount, system: true },
          { name: 'customers', rowCount: 3, system: false },
        ],
      }) as unknown as VerticalClient;

    // Empty projection on an ACTIVE scope: identity resolves but every check denies — the
    // silent failure the field report chased. It must read as a platform condition.
    const emptyApp = createControlPlaneApi({
      host,
      authenticate: UNSAFE_devPlatformActorAuth(),
      verticals: { 'health-vert': rolesOf(0) },
    });
    const empty = await (await emptyApp.request(`/tenants/${t1}/scopes/${sH}/health`, { headers: auth })).json();
    expect(empty).toMatchObject({ status: 'active', roleCount: 0, roleProjectionEmpty: true });

    // A populated projection is healthy — the flag is not raised.
    const healthyApp = createControlPlaneApi({
      host,
      authenticate: UNSAFE_devPlatformActorAuth(),
      verticals: { 'health-vert': rolesOf(4) },
    });
    const healthy = await (await healthyApp.request(`/tenants/${t1}/scopes/${sH}/health`, { headers: auth })).json();
    expect(healthy).toMatchObject({ roleCount: 4, roleProjectionEmpty: false });

    // #2531: a dropped role is kept as a tombstone, so the table can hold rows while nothing is
    // defined. The count is what is in force (`liveRowCount`), and the flag still fires.
    const withTombstones = (liveRowCount: number, rowCount: number) =>
      createControlPlaneApi({
        host,
        authenticate: UNSAFE_devPlatformActorAuth(),
        verticals: {
          'health-vert': {
            listScopeTables: async () => [
              { name: '_substrat_roles', rowCount, liveRowCount, system: true },
              { name: 'customers', rowCount: 3, system: false },
            ],
          } as unknown as VerticalClient,
        },
      });
    const onlyTombstones = await (await withTombstones(0, 3).request(`/tenants/${t1}/scopes/${sH}/health`, { headers: auth })).json();
    expect(onlyTombstones).toMatchObject({ roleCount: 0, roleProjectionEmpty: true });
    // Twin: live roles beside tombstones count only the live ones, and the scope is healthy.
    const someLive = await (await withTombstones(2, 5).request(`/tenants/${t1}/scopes/${sH}/health`, { headers: auth })).json();
    expect(someLive).toMatchObject({ roleCount: 2, roleProjectionEmpty: false });
  });

  it('reports the keys projected into the scope and whether its gate is strict, read from the scope itself (#3721)', async () => {
    const sE = scopeId.parse(ulid());
    await host.provisionScope(staff, { tenantId: t1, scopeId: sE, vertical: 'health-vert' });
    await host.admin.activateScope(staff, t1, sE);
    const page = (table: string, columns: string[], rows: unknown[][]) => ({ table, columns, rows, rowCount: rows.length, limit: 200, offset: 0 });
    const appOf = (tables: string[]) =>
      createControlPlaneApi({
        host,
        authenticate: UNSAFE_devPlatformActorAuth(),
        verticals: {
          'health-vert': {
            listScopeTables: async () => tables.map((name) => ({ name, rowCount: 1, system: true })),
            readScopeTable: async (_s: string, input: { table: string }) =>
              input.table === '_substrat_entitlements'
                ? page(input.table, ['tenant_id', 'entitlement_key'], [[t1, 'podcast'], ['another-tenant', 'other']])
                : page(input.table, ['key', 'value'], [['entitlements_enforced', '1'], ['permission_source', 'local']]),
          } as unknown as VerticalClient,
        },
      });
    const health = await (await appOf(['_substrat_roles', '_substrat_entitlements', '_substrat_meta']).request(`/tenants/${t1}/scopes/${sE}/health`, { headers: auth })).json();
    expect(health).toMatchObject({ entitlements: { enforced: true, projected: ['podcast'] } });
    // Twin: a scope holding no projection table answers without the field, not with an empty list.
    const none = await (await appOf(['_substrat_roles']).request(`/tenants/${t1}/scopes/${sE}/health`, { headers: auth })).json();
    expect(none).not.toHaveProperty('entitlements');
  });

  it('reports an active scope the deployment does not hold as unhealthy through the existing fields, not as a refusal of the route (#2544)', async () => {
    const sG = scopeId.parse(ulid());
    await host.provisionScope(staff, { tenantId: t1, scopeId: sG, vertical: 'health-vert' });
    await host.admin.activateScope(staff, t1, sG);
    const answering = (listScopeTables: () => Promise<never>) =>
      createControlPlaneApi({
        host,
        authenticate: UNSAFE_devPlatformActorAuth(),
        verticals: { 'health-vert': { listScopeTables } as unknown as VerticalClient },
      });

    // The deployment says it holds nothing for this scope: the same flag an empty projection raises.
    const gone = answering(async () => {
      throw new ControlPlaneError(409, scopeNotHeldRefusal(sG));
    });
    const res = await gone.request(`/tenants/${t1}/scopes/${sG}/health`, { headers: auth });
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ status: 'active', roleCount: 0, roleProjectionEmpty: true });

    // Any other conflict, or another scope's refusal sentence, is still the route's failure.
    const other = answering(async () => {
      throw new ControlPlaneError(409, 'something else conflicted');
    });
    expect((await other.request(`/tenants/${t1}/scopes/${sG}/health`, { headers: auth })).status).toBe(409);
    const foreign = answering(async () => {
      throw new ControlPlaneError(409, scopeNotHeldRefusal(scopeId.parse(ulid())));
    });
    expect((await foreign.request(`/tenants/${t1}/scopes/${sG}/health`, { headers: auth })).status).toBe(409);
  });

  it("serves a scope's intent journal with the provider's FULL error (#618)", async () => {
    const sI = scopeId.parse(ulid());
    await host.provisionScope(staff, { tenantId: t1, scopeId: sI, vertical: 'demo-vert' });
    await host.admin.activateScope(staff, t1, sI);

    // A routed connector delivery that the provider refused. The whole sentence is what
    // makes it fixable; the connection card only ever had "HTTP 409 from scrive".
    const refusal =
      'scrive start failed: HTTP 409 Authentication to sign for participant #1 requires valid personal number field.';
    host.defineOperation('intents/enqueue', (ctx, input: { kind: string; payload: unknown }) =>
      ctx.requestPlatform(input),
    );
    const stub = await host.getScope(staff, t1, sI);
    const id = (await stub.invoke('intents/enqueue', {
      kind: 'connector:scrive',
      payload: { executorId: 'scrive', event: { type: 'protocol.signatures-requested' } },
    })) as string;
    await host.settlePlatformRequest(t1, sI, id as never, { status: 'failed', lastError: refusal });
    await stub.invoke('intents/enqueue', { kind: 'provision-sibling', payload: {} });

    const rows = (await (
      await app.request(`/tenants/${t1}/scopes/${sI}/intents?kind=connector:scrive`, { headers: auth })
    ).json()) as Array<Record<string, unknown>>;
    expect(rows.map((r) => r.id)).toEqual([id]); // `kind` narrows to one provider's traffic
    expect(rows[0]).toMatchObject({ status: 'failed', lastError: refusal });
    // What was SENT rides along — reading the error next to the payload is the whole point.
    expect(rows[0]!.payload).toMatchObject({ executorId: 'scrive' });

    // `limit` bounds the window; the unfiltered read sees both kinds.
    expect(
      ((await (await app.request(`/tenants/${t1}/scopes/${sI}/intents`, { headers: auth })).json()) as unknown[]).length,
    ).toBe(2);
    expect(
      ((await (
        await app.request(`/tenants/${t1}/scopes/${sI}/intents?limit=1`, { headers: auth })
      ).json()) as unknown[]).length,
    ).toBe(1);

    expect((await app.request(`/tenants/${t1}/scopes/${ulid()}/intents`, { headers: auth })).status).toBe(404);

    // A logout still waiting holds its signed token: the app it is for shows, the token does not,
    // whatever name it was written under.
    await stub.invoke('intents/enqueue', { kind: 'deliver-logout', payload: { scopeId: sI, logoutToken: 'a.b.c', logout_token: 'a.b.c' } });
    const [logout] = (await (
      await app.request(`/tenants/${t1}/scopes/${sI}/intents?kind=deliver-logout`, { headers: auth })
    ).json()) as Array<Record<string, unknown>>;
    expect(logout).toMatchObject({ status: 'pending', payload: { scopeId: sI, _substratHidden: true } });
    expect(JSON.stringify(logout)).not.toContain('a.b.c');
    await stub.invoke('intents/enqueue', { kind: 'deliver-logout', payload: { scopeId: { t: 'x.y.z' }, _substratCleared: { t: 'x.y.z' } } });
    const forged = await (await app.request(`/tenants/${t1}/scopes/${sI}/intents?kind=deliver-logout`, { headers: auth })).text();
    expect(forged).not.toContain('x.y.z');
  });

  it("shows a mail's state at every door that reads the journal, and its text at none", async () => {
    const sM = scopeId.parse(ulid());
    await host.provisionScope(staff, { tenantId: t1, scopeId: sM, vertical: 'demo-vert' });
    await host.admin.activateScope(staff, t1, sM);
    host.defineOperation('intents/mail', (ctx, input: { kind: string; payload: unknown }) => ctx.requestPlatform(input));
    const stub = await host.getScope(staff, t1, sM);
    const mail = { to: 'ada@example.com', subject: 'Code 918273', html: '<a href="https://app.example/r?t=s3cr3t">x</a>', text: 's3cr3t' };
    const settled = (await stub.invoke('intents/mail', { kind: 'send-email', payload: mail })) as string;
    await host.settlePlatformRequest(t1, sM, settled as never, { status: 'failed', lastError: 'HTTP 400' });
    await stub.invoke('intents/mail', { kind: 'send-email', payload: mail });

    const base = `/tenants/${t1}/scopes/${sM}`;
    const journal = '_substrat_platform_requests';
    for (const path of ['/intents', `/tables/${journal}`, '/export', '/export?full=true']) {
      const res = await app.request(base + path, { headers: auth });
      const text = await res.text();
      expect([path, res.status]).toEqual([path, 200]);
      expect(text, path).toContain('send-email');
      expect(text, path).not.toMatch(/s3cr3t|918273/);
    }
    // The tenant-wide export takes the same view of each scope; a tenant of its own keeps it small.
    const own = tenantId.parse(ulid());
    const ownScope = scopeId.parse(ulid());
    await host.admin.createTenant(staff, { id: own, slug: `mail-${own.toLowerCase()}`, name: 'Mail' });
    await host.provisionScope(staff, { tenantId: own, scopeId: ownScope, vertical: 'demo-vert' });
    await host.admin.activateScope(staff, own, ownScope);
    await (await host.getScope(staff, own, ownScope)).invoke('intents/mail', { kind: 'send-email', payload: mail });
    for (const full of ['', '?full=true']) {
      const text = await (await app.request(`/tenants/${own}/export${full}`, { headers: auth })).text();
      expect(text).toContain('send-email');
      expect(text).not.toMatch(/s3cr3t|918273/);
    }

    const rows = (await (await app.request(`${base}/intents`, { headers: auth })).json()) as Record<string, unknown>[];
    expect(rows.map((r) => r.status).sort()).toEqual(['failed', 'pending']);
    expect(rows.find((r) => r.status === 'failed')).toMatchObject({ lastError: 'HTTP 400', payload: { to: mail.to } });

    const refused = await json(`${base}/query`, 'POST', { sql: `SELECT payload FROM ${journal}` });
    expect(refused.status).toBe(400);
    expect(await refused.text()).not.toContain('s3cr3t');
    const counted = await json(`${base}/query`, 'POST', { sql: `SELECT status, count(*) AS n FROM ${journal} GROUP BY status` });
    expect(counted.status).toBe(200);
  });

  it("propagates the vertical's own refusal status instead of collapsing to 500", async () => {
    const sR = scopeId.parse(ulid());
    await host.provisionScope(staff, { tenantId: t1, scopeId: sR, vertical: 'demo-vert' });
    await host.admin.activateScope(staff, t1, sR);
    const refusing = {
      configureInstance: async () => {
        throw new ControlPlaneError(501, 'demo-vert does not implement POST /internal/configure');
      },
    } as unknown as VerticalClient;
    const delegated = createControlPlaneApi({
      host,
      authenticate: UNSAFE_devPlatformActorAuth(),
      verticals: { 'demo-vert': refusing },
    });
    const res = await delegated.request(`/tenants/${t1}/scopes/${sR}/configure`, {
      method: 'POST',
      headers: auth,
      body: JSON.stringify({ entries: [{ key: 'A', value: '1' }] }),
    });
    expect(res.status).toBe(501);
    expect(((await res.json()) as { error: string }).error).toContain('does not implement');
  });

  // -- snapshots (preview-and-snapshots.md §3/§9) ----------------------------

  it('snapshots and reaps in-process when no vertical is bound (co-located mode)', async () => {
    const sP = scopeId.parse(ulid());
    await host.provisionScope(staff, { tenantId: t1, scopeId: sP });
    await host.admin.activateScope(staff, t1, sP);

    const res = await json(`/tenants/${t1}/scopes/${sP}/snapshots`, 'POST', {});
    expect(res.status).toBe(201);
    const snap = (await res.json()) as { id: string; forkedFrom: string; kind: string; status: string };
    expect(snap.forkedFrom).toBe(sP);
    expect(snap.kind).toBe('archive');
    expect(snap.status).toBe('active');

    // The fork-only refusal surfaces as 409; the fork itself deletes.
    expect((await json(`/tenants/${t1}/scopes/${sP}`, 'DELETE')).status).toBe(409);
    expect((await json(`/tenants/${t1}/scopes/${snap.id}`, 'DELETE')).status).toBe(200);
    expect((await req(`/tenants/${t1}/scopes/${snap.id}`)).status).toBe(404);
  });

  it('orchestrates snapshot + reap through the vertical; directory row lands here', async () => {
    const sV2 = scopeId.parse(ulid());
    await host.provisionScope(staff, { tenantId: t1, scopeId: sV2, vertical: 'demo-vert' });
    await host.admin.activateScope(staff, t1, sV2);

    const snaps: { sourceScopeId: string; newScopeId: string }[] = [];
    const deletes: { tenantId: string; scopeId: string }[] = [];
    const fakeVertical = {
      snapshotScope: async (input: { sourceScopeId: string; newScopeId: string }) => {
        snaps.push(input);
        return { tables: 7 };
      },
      deleteScope: async (input: { tenantId: string; scopeId: string }) => {
        deletes.push(input);
      },
    } as unknown as VerticalClient;
    const delegated = createControlPlaneApi({
      host,
      authenticate: UNSAFE_devPlatformActorAuth(),
      verticals: { 'demo-vert': fakeVertical },
    });
    const djson = (path: string, method: string, body?: unknown) =>
      delegated.request(path, { method, headers: auth, body: body === undefined ? undefined : JSON.stringify(body) });

    const expiresAt = new Date(Date.now() + 3_600_000).toISOString();
    const res = await djson(`/tenants/${t1}/scopes/${sV2}/snapshots`, 'POST', { expiresAt });
    expect(res.status).toBe(201);
    const snap = (await res.json()) as {
      id: string; forkedFrom: string; kind: string; status: string; expiresAt: string;
    };
    // The DATA hop went to the vertical, naming source and destination, and the tenant the
    // fork records as its own (#2016)…
    expect(snaps).toEqual([{ sourceScopeId: sV2, newScopeId: snap.id, tenantId: t1 }]);
    // …and the DIRECTORY row landed here: active, with provenance + expiry.
    expect(snap.forkedFrom).toBe(sV2);
    expect(snap.kind).toBe('archive');
    expect(snap.status).toBe('active');
    expect(snap.expiresAt).toBe(expiresAt);
    // One asked for with no expiry is kept.
    const unending = await djson(`/tenants/${t1}/scopes/${sV2}/snapshots`, 'POST', {});
    expect(await unending.json()).toMatchObject({ status: 'active', expiresAt: null });

    // Reap: the primary is refused BEFORE any delegation; the fork's wipe reaches
    // the vertical, then the row disappears here.
    expect((await djson(`/tenants/${t1}/scopes/${sV2}`, 'DELETE')).status).toBe(409);
    expect(deletes).toEqual([]);
    expect((await djson(`/tenants/${t1}/scopes/${snap.id}`, 'DELETE')).status).toBe(200);
    expect(deletes).toEqual([{ tenantId: t1, scopeId: snap.id }]);
    expect((await delegated.request(`/tenants/${t1}/scopes/${snap.id}`, { headers: auth })).status).toBe(404);
  });

  it('reaps past a script that never implemented delete-scope — storage stranded, row tombstoned', async () => {
    // The retired-standalone shape (the old auth-server lineage): the script answers 501
    // for /internal/delete-scope, so its bytes are unreachable through every platform
    // verb. With the backup contract resolved (backup: false — the explicit
    // unrecoverable-wipe consent), the reap must strand the storage on the script (it
    // dies with the script at orphan cleanup, #248) rather than pin the directory row
    // as archived forever.
    // Own tenant: the archive/reap audit rows here must not leak into t1's
    // admin-log filter assertions below.
    const tL = tenantId.parse(ulid());
    await host.admin.createTenant(staff, { id: tL, slug: 'legacy-co', name: 'Legacy Co' });
    const sL = scopeId.parse(ulid());
    await host.provisionScope(staff, { tenantId: tL, scopeId: sL, vertical: 'legacy-vert' });
    await host.admin.activateScope(staff, tL, sL);
    await host.admin.archiveScope(staff, tL, sL);
    const legacyVertical = {
      listScopeTables: async () => [{ name: 'books', rowCount: 1, system: false }],
      deleteScope: async () => {
        throw new ControlPlaneError(501, 'auth-server does not implement POST /internal/delete-scope');
      },
    } as unknown as VerticalClient;
    const delegated = createControlPlaneApi({
      host,
      authenticate: UNSAFE_devPlatformActorAuth(),
      verticals: { 'legacy-vert': legacyVertical },
      // The hosted path (#1722): per-script resolution wired, so the reap drains the ledger first
      // and still reaches this unrouted scope's store where its vertical resolves by slug.
      resolveVerticalRef: async () => undefined,
    });
    const djson = (path: string, method: string, body?: unknown) =>
      delegated.request(path, { method, headers: auth, body: body === undefined ? undefined : JSON.stringify(body) });

    const res = await djson(`/tenants/${tL}/scopes/${sL}/reap`, 'POST', { backup: false });
    expect(res.status).toBe(200);
    const reaped = (await res.json()) as { status: string; storageStranded?: boolean };
    expect(reaped.status).toBe('reaped');
    expect(reaped.storageStranded).toBe(true);

    // A REAL failure from an implemented wipe still aborts — 501 is the only shrug.
    const sB = scopeId.parse(ulid());
    await host.provisionScope(staff, { tenantId: tL, scopeId: sB, vertical: 'broken-vert' });
    await host.admin.activateScope(staff, tL, sB);
    await host.admin.archiveScope(staff, tL, sB);
    const brokenVertical = {
      deleteScope: async () => {
        throw new ControlPlaneError(500, 'wipe crashed mid-flight');
      },
    } as unknown as VerticalClient;
    const delegated2 = createControlPlaneApi({
      host,
      authenticate: UNSAFE_devPlatformActorAuth(),
      verticals: { 'broken-vert': brokenVertical },
      resolveVerticalRef: async () => undefined,
    });
    const res2 = await delegated2.request(`/tenants/${tL}/scopes/${sB}/reap`, {
      method: 'POST', headers: auth, body: JSON.stringify({ backup: false }),
    });
    expect(res2.status).toBe(500);
    const still = (await delegated2.request(`/tenants/${tL}/scopes/${sB}`, { headers: auth }).then((r) => r.json())) as { status: string };
    expect(still.status).toBe('archived');
  });

  it('bind-version with snapshot: true forks through the vertical only across a migration change', async () => {
    await host.admin.registerVertical(staff, { slug: 'snap-vert', name: 'Snap Vert', source: 'builtin' });
    const pub = async (version: string, mig: string) => {
      const id = ulid();
      await host.admin.publishVersion(staff, await heldVersion({
        id, verticalSlug: 'snap-vert', version,
        manifestDigest: `m-${version}`, permissionDigest: 'p', migrationDigest: mig,
        deploymentRef: null,
      }));
      await host.admin.admitVersion(staff, id);
      return id;
    };
    const vA = await pub('1.0.0', 'gA');
    const vB = await pub('2.0.0', 'gB'); // migration change vs vA
    const vB2 = await pub('2.0.1', 'gB'); // code-only vs vB

    const sV3 = scopeId.parse(ulid());
    await host.provisionScope(staff, { tenantId: t1, scopeId: sV3, vertical: 'snap-vert' });
    await host.admin.activateScope(staff, t1, sV3);
    await host.admin.bindScopeVersion(staff, t1, sV3, vA);

    const snaps: unknown[] = [];
    const fakeVertical = {
      snapshotScope: async (input: unknown) => {
        snaps.push(input);
        return { tables: 1 };
      },
    } as unknown as VerticalClient;
    const delegated = createControlPlaneApi({
      host,
      authenticate: UNSAFE_devPlatformActorAuth(),
      verticals: { 'snap-vert': fakeVertical },
    });
    const djson = (path: string, method: string, body?: unknown) =>
      delegated.request(path, { method, headers: auth, body: body === undefined ? undefined : JSON.stringify(body) });

    // gA → gB crosses a migration digest: snapshotted through the vertical, then bound.
    const cross = await djson(`/tenants/${t1}/scopes/${sV3}/version`, 'POST', { versionId: vB, snapshot: true });
    expect(cross.status).toBe(200);
    expect(snaps).toHaveLength(1);
    expect(((await cross.json()) as { verticalVersionId: string }).verticalVersionId).toBe(vB);
    const forks = async () => (await host.admin.listScopes(staff, { tenantId: t1 })).filter((s) => s.forkedFrom === sV3);
    const endsInThirtyDays = (at: string | null) =>
      expect(Math.abs(Date.parse(at!) - Date.now() - PRE_PROMOTE_SNAPSHOT_TTL_MS)).toBeLessThan(60_000);
    const [whole] = await forks();
    expect(whole?.status).toBe('active');
    endsInThirtyDays(whole!.expiresAt);

    // gB → gB2 is code-only: the flag is set but the digest is unchanged — no snapshot.
    const code = await djson(`/tenants/${t1}/scopes/${sV3}/version`, 'POST', { versionId: vB2, snapshot: true });
    expect(code.status).toBe(200);
    expect(snaps).toHaveLength(1);

    // A copy that dies half-way leaves a fork the GC reaps, whoever asked for it and whatever
    // expiry they named: here the bind's own, and a manual one asked to be kept.
    fakeVertical.snapshotScope = async () => {
      throw new ControlPlaneError(409, 'the copy died');
    };
    for (const [path, body] of [['version', { versionId: vA, snapshot: true }], ['snapshots', {}]] as const) {
      const before = new Set((await forks()).map((s) => s.id));
      expect((await djson(`/tenants/${t1}/scopes/${sV3}/${path}`, 'POST', body)).status).toBe(409);
      const left = (await forks()).filter((s) => !before.has(s.id));
      expect(left).toMatchObject([{ status: 'provisioning' }]);
      endsInThirtyDays(left[0]!.expiresAt);
    }
  });

  // -- per-PR previews (preview-and-snapshots.md §2/§9, D-43) ----------------

  it('forks prod into a preview, rebinds on re-run, and reaps on delete', async () => {
    // A PRIVATE vertical (owned by t1, unlisted) with two admitted versions.
    await host.admin.registerVertical(staff, {
      slug: 'prev-vert', name: 'Prev Vert', source: 'cli', ownerTenant: t1,
    });
    const pub = async (version: string): Promise<string> => {
      const id = ulid();
      await host.admin.publishVersion(staff, {
        id, verticalSlug: 'prev-vert', version,
        manifestDigest: `m-${version}`, permissionDigest: 'p', migrationDigest: 'g',
        deploymentRef: null,
      });
      await host.admin.admitVersion(staff, id);
      return id;
    };
    const v1 = await pub('1.0.0');
    const v2 = await pub('1.0.1');

    // The prod scope to fork, with a canonical platform hostname to derive the URL from.
    const prod = scopeId.parse(ulid());
    await host.provisionScope(staff, { tenantId: t1, scopeId: prod, vertical: 'prev-vert' });
    await host.admin.activateScope(staff, t1, prod);
    await host.admin.bindScopeVersion(staff, t1, prod, v1);
    await host.admin.bindHostname(staff, {
      hostname: 'helpdesk-acme.global.substrat.run',
      tenantId: t1, scopeId: prod, surface: 'app', region: null, canonical: true,
    });

    let exports = 0;
    const restores: { scopeId: string; tables: number }[] = [];
    const deletes: string[] = [];
    const fakeVertical = {
      exportScope: async (): Promise<ScopeDumpTable[]> => {
        exports += 1;
        return [{ name: 't', ddl: 'CREATE TABLE t(id TEXT)', columns: ['id'], rows: [['a']] }];
      },
      ...NO_SERVICE_ACCOUNTS,
      restoreScope: async (_t: string, sid: string, tables: ScopeDumpTable[]) => {
        restores.push({ scopeId: sid, tables: tables.length });
        return { tables: tables.length };
      },
      deleteScope: async (input: { scopeId: string }) => {
        deletes.push(input.scopeId);
      },
    } as unknown as VerticalClient;
    const dapp = createControlPlaneApi({
      host,
      authenticate: UNSAFE_devPlatformActorAuth(),
      verticals: { 'prev-vert': fakeVertical },
      platformBaseDomains: ['global.substrat.run'],
    });
    const dj = (path: string, method: string, body?: unknown) =>
      dapp.request(path, { method, headers: auth, body: body === undefined ? undefined : JSON.stringify(body) });

    // Create: forks prod, binds v1, mints a non-canonical --pr-7 URL from the prod label.
    const created = await dj('/verticals/prev-vert/previews', 'POST', { tag: 'pr-7', versionId: v1 });
    expect(created.status).toBe(201);
    const c = (await created.json()) as { scopeId: string; hostname: string; url: string; reused: boolean };
    expect(c.reused).toBe(false);
    expect(c.hostname).toBe('helpdesk-acme--pr-7.global.substrat.run');
    expect(c.url).toBe('https://helpdesk-acme--pr-7.global.substrat.run');
    expect(exports).toBe(1);
    expect(restores).toEqual([{ scopeId: c.scopeId, tables: 1 }]);

    // The directory row is a preview fork of prod, bound to v1, with an expiry for GC.
    const row = await (await dj(`/tenants/${t1}/scopes/${c.scopeId}`, 'GET')).json() as {
      kind: string; forkedFrom: string; verticalVersionId: string; expiresAt: string | null;
    };
    expect(row.kind).toBe('preview');
    expect(row.forkedFrom).toBe(prod);
    expect(row.verticalVersionId).toBe(v1);
    expect(row.expiresAt).toBeTruthy();
    const firstExpiry = row.expiresAt;

    // List shows it under its tag.
    const list = (await (await dj('/verticals/prev-vert/previews', 'GET')).json()) as {
      tag: string; scopeId: string; hostname: string;
    }[];
    expect(list.find((p) => p.tag === 'pr-7')?.scopeId).toBe(c.scopeId);

    // Re-run with the SAME tag (a PR synchronize): rebinds the new version onto the SAME
    // fork and comes back reused. No second export, and no carry, because this vertical is
    // co-located: both versions have `deploymentRef: null`, so they run in ONE deployment
    // and the fork's data is already where v2 will read it. A hosted vertical's versions
    // are separate scripts, and there the reuse carries the data. The test after this one
    // pins that (#1710).
    const again = await dj('/verticals/prev-vert/previews', 'POST', { tag: 'pr-7', versionId: v2 });
    expect(again.status).toBe(200);
    const a = (await again.json()) as { scopeId: string; reused: boolean; notes: string[] };
    expect(a.reused).toBe(true);
    expect(a.scopeId).toBe(c.scopeId);
    expect(exports).toBe(1); // still one: same deployment, nothing to carry
    expect(restores).toHaveLength(1);
    expect(a.notes.some((n) => n.startsWith('Data:'))).toBe(false);
    expect(((await (await dj(`/tenants/${t1}/scopes/${c.scopeId}`, 'GET')).json()) as { verticalVersionId: string }).verticalVersionId).toBe(v2);

    // Reuse must RENEW the GC deadline, not leave it at first-creation (#509 ask (a)) —
    // otherwise a preview CI re-pushes to dies 72h after its first create. Passing an
    // explicit short TTL moves the deadline strictly earlier than the default-72h original.
    const renew = await dj('/verticals/prev-vert/previews', 'POST', { tag: 'pr-7', versionId: v2, ttlHours: 1 });
    expect(renew.status).toBe(200);
    const renewedExpiry = ((await (await dj(`/tenants/${t1}/scopes/${c.scopeId}`, 'GET')).json()) as { expiresAt: string }).expiresAt;
    expect(renewedExpiry).toBeTruthy();
    expect(new Date(renewedExpiry).getTime()).toBeLessThan(new Date(firstExpiry!).getTime());

    // `ttlHours: null` on reuse PINS the fork — a long-lived preview environment.
    const pin = await dj('/verticals/prev-vert/previews', 'POST', { tag: 'pr-7', versionId: v2, ttlHours: null });
    expect(pin.status).toBe(200);
    expect(((await (await dj(`/tenants/${t1}/scopes/${c.scopeId}`, 'GET')).json()) as { expiresAt: string | null }).expiresAt).toBeNull();

    // A FRESH fork can be born pinned too (the provision path, not the reuse setter).
    const pinned = await dj('/verticals/prev-vert/previews', 'POST', { tag: 'pr-pin', versionId: v1, ttlHours: null });
    expect(pinned.status).toBe(201);
    const pinnedId = ((await pinned.json()) as { scopeId: string }).scopeId;
    expect(((await (await dj(`/tenants/${t1}/scopes/${pinnedId}`, 'GET')).json()) as { expiresAt: string | null }).expiresAt).toBeNull();

    // Delete reaps the fork (through the vertical) + its hostname + the row; a second
    // delete is an idempotent no-op success (the PR-close job never fails on a re-run).
    const del = await dj('/verticals/prev-vert/previews/pr-7', 'DELETE');
    expect(del.status).toBe(200);
    expect((await del.json() as { deleted: string }).deleted).toBe(c.scopeId);
    expect(deletes).toEqual([c.scopeId]);
    expect((await dapp.request(`/tenants/${t1}/scopes/${c.scopeId}`, { headers: auth })).status).toBe(404);
    const hosts = ((await (await dj(`/hostnames?scopeId=${c.scopeId}`, 'GET')).json()) as { entries: unknown[] }).entries;
    expect(hosts).toHaveLength(0);
    expect((await (await dj('/verticals/prev-vert/previews/pr-7', 'DELETE')).json() as { deleted: string | null }).deleted).toBeNull();
  });

  describe('a hosted scope keeps its data when a bind moves it to another script (#1710)', () => {
    // A hosted vertical's versions are separate scripts, and a DO namespace belongs to its
    // script. Each fake deployment below keeps its OWN scope → dump map, so a bind that
    // left the data behind reads back empty, which is what the second push to a real
    // preview served. The workerd twin (adapter-cloudflare `preview-carry.test.ts`) proves
    // the same with real Durable Object namespaces.
    const tH = tenantId.parse(ulid());
    const slug = 'carry-vert';
    const prod = scopeId.parse(ulid());
    const refOf = new Map<string, string>(); // versionId → its script
    const scripts = new Map<string, Map<string, ScopeDumpTable[]>>(); // script → scope → dump
    const calls: string[] = [];
    let unreachable: string | null = null; // a script neither resolver can reach
    let failRestoreInto: string | null = null;
    let withText = false; // #5260: deployments that serve and take attachment text
    const restoreOpts: unknown[] = [];
    const storeOf = (ref: string): Map<string, ScopeDumpTable[]> => {
      if (!scripts.has(ref)) scripts.set(ref, new Map());
      return scripts.get(ref)!;
    };
    const deployment = (ref: string): VerticalClient =>
      marked(ref, ({
        exportScope: async (sid: string) => {
          calls.push(`export ${ref} ${sid}`);
          return storeOf(ref).get(sid) ?? [];
        },
        exportScopeStamped: async (sid: string) => {
          calls.push(`export ${ref} ${sid}`);
          return { tables: storeOf(ref).get(sid) ?? [], loadStamp: null };
        },
        // #1722: a deployment built before the fenced wipe — no stamp on its export, no fenced wipe
        // (so nothing wipes its copy, #3230), and the meta read the cleanup checks.
        wipeCarriedCopy: async () => 'unfenced',
        listScopeTables: async () => [],
        loadMarker: async () => 'unfenced',
        keptCopy: async () => null,
        readTombstoneTable: async (sid: string) => {
          const m = storeOf(ref).get(sid)?.find((tb) => tb.name === '_substrat_meta');
          return { table: '_substrat_meta', columns: m?.columns ?? ['key', 'value'], rows: m?.rows ?? [] };
        },
        ...NO_SERVICE_ACCOUNTS,
        restoreScope: async (_t: string, sid: string, tables: ScopeDumpTable[], opts?: unknown) => {
          calls.push(`restore ${ref} ${sid}`);
          restoreOpts.push(opts);
          if (failRestoreInto === ref) throw new ControlPlaneError(503, `storage blip in ${ref}`);
          storeOf(ref).set(sid, tables);
          return { tables: tables.length };
        },
        exportAttachmentTextPage: async (sid: string) => {
          if (!withText) return 'predates';
          calls.push(`text-read ${ref} ${sid}`);
          return { rows: [], next: null };
        },
        takeAttachmentText: async (sid: string, _rows: unknown[], o: { first: boolean; last: boolean }) => {
          if (!withText) return 'predates';
          calls.push(`text-take ${ref} ${sid} first=${o.first} last=${o.last}`);
          return { taken: 0, queued: 0, marker: { loadStamp: null, revision: null } };
        },
        snapshotScope: async (input: { sourceScopeId: string; newScopeId: string }) => {
          calls.push(`snapshot ${ref} ${input.sourceScopeId}`);
          storeOf(ref).set(input.newScopeId, storeOf(ref).get(input.sourceScopeId) ?? []);
          return { tables: 1 };
        },
        deleteScope: async (input: { scopeId: string }) => {
          calls.push(`delete ${ref} ${input.scopeId}`);
          storeOf(ref).delete(input.scopeId);
        },
      }) as unknown as VerticalClient);
    let dapp: ReturnType<typeof createControlPlaneApi>;
    let withMoveTimes: (moveSealTimes: { sealMs: number; flipMs: number }) => typeof dapp;
    const dj = (path: string, method: string, body?: unknown) =>
      dapp.request(path, { method, headers: auth, body: body === undefined ? undefined : JSON.stringify(body) });
    const pub = async (version: string, migrationDigest = 'g'): Promise<string> => {
      const id = ulid();
      const ref = `carry-vert-${id.toLowerCase()}`;
      await host.admin.publishVersion(staff, {
        id, verticalSlug: slug, version,
        manifestDigest: `m-${version}`, permissionDigest: 'p', migrationDigest, deploymentRef: ref,
      });
      refOf.set(id, ref);
      return id;
    };
    const rows = (versionId: string, sid: string) => storeOf(refOf.get(versionId)!).get(sid)?.[0]?.rows;
    const table = (...ids: string[]): ScopeDumpTable[] => [
      { name: 't', ddl: 'CREATE TABLE t(id TEXT)', columns: ['id'], rows: ids.map((id) => [id]) },
    ];
    const boundOf = async (sid: string) =>
      ((await (await dj(`/tenants/${tH}/scopes/${sid}`, 'GET')).json()) as { verticalVersionId: string; servingRef?: string | null });
    type Created = { scopeId: string; reused: boolean; notes: string[]; error?: string };
    const push = async (tag: string, versionId: string, extra: object = {}) => {
      const res = await dj(`/verticals/${slug}/previews`, 'POST', { tag, versionId, ...extra });
      return { status: res.status, body: (await res.json()) as Created };
    };

    let v1: string;
    let v2: string;
    let v3: string;
    let preview: string;

    beforeAll(async () => {
      const options: ControlPlaneApiOptions = {
        host,
        authenticate: UNSAFE_devPlatformActorAuth(),
        platformBaseDomains: ['global.substrat.run'],
        provisionRetryDelaysMs: [1],
        resolveVerticalVersion: async (s, versionId) => {
          const ref = s === slug ? refOf.get(versionId) : undefined;
          return ref && ref !== unreachable ? deployment(ref) : undefined;
        },
        resolveVerticalRef: async (ref) => (ref === unreachable ? undefined : deployment(ref)),
      };
      dapp = createControlPlaneApi(options);
      withMoveTimes = (moveSealTimes) => createControlPlaneApi({ ...options, moveSealTimes });
      await host.admin.createTenant(staff, { id: tH, slug: 'carry-co', name: 'Carry Co' });
      // PRIVATE (owned, unlisted), so every push self-admits, as a builder's does.
      await host.admin.registerVertical(staff, { slug, name: 'Carry Vert', source: 'cli', ownerTenant: tH });
      v1 = await pub('1.0.0');
      v2 = await pub('1.0.1');
      v3 = await pub('1.0.2');
      await host.provisionScope(staff, { tenantId: tH, scopeId: prod, vertical: slug });
      await host.admin.activateScope(staff, tH, prod);
      await host.admin.bindScopeVersion(staff, tH, prod, v1);
      await host.admin.bindHostname(staff, {
        hostname: 'carry-acme.global.substrat.run',
        tenantId: tH, scopeId: prod, surface: 'app', region: null, canonical: true,
      });
      storeOf(refOf.get(v1)!).set(prod, table('prod-row'));
    });

    it("the second push carries the preview's data into its own script before re-pointing it", async () => {
      const created = await push('pr-1', v1);
      expect(created.status).toBe(201);
      preview = created.body.scopeId;
      expect(rows(v1, preview)).toEqual([['prod-row']]);
      // A reviewer's write on the preview, which the next push must not lose.
      storeOf(refOf.get(v1)!).set(preview, table('prod-row', 'review-row'));

      calls.length = 0;
      const second = await push('pr-1', v2);
      expect(second.status).toBe(200);
      expect(second.body).toMatchObject({ scopeId: preview, reused: true });
      // Out of the script the router resolved it to, into v2's own, and bound only then. Nothing
      // is loaded into v1 afterwards: a script built before the fence is never wiped (#3230).
      expect(calls).toEqual([
        `export ${refOf.get(v1)} ${preview}`,
        `restore ${refOf.get(v2)} ${preview}`,
      ]);
      expect(rows(v2, preview)).toEqual([['prod-row'], ['review-row']]);
      expect((await boundOf(preview)).verticalVersionId).toBe(v2);
      // The loss window is said where the person pushing reads it.
      expect(second.body.notes.find((n) => n.startsWith('Data:'))).toMatch(/may be lost/);
      // The old copy stays, retained: reached by reap and erasure, never swept (#3230).
      expect(rows(v1, preview)).toEqual([['prod-row'], ['review-row']]);
      expect((await host.admin.listScopeScriptCopies(staff, { tenantId: tH, scopeId: preview }))
        .filter((copy) => copy.scriptRef === refOf.get(v1) && copy.role === 'source')
        .map((copy) => copy.state)).toEqual(['retained']);
    });

    it("a push carries the source's attachment text after the load, and the load leaves extraction to it (#5260)", async () => {
      const a = await push('pr-text', v1);
      // A source that cannot serve its text sends no flag: the load must queue extraction itself, since
      // nothing follows it, or every carried attachment would be left with no text row and no run.
      restoreOpts.length = 0;
      expect((await push('pr-text', v2)).status).toBe(200);
      expect(restoreOpts).toHaveLength(1);
      expect(restoreOpts[0]).not.toHaveProperty('carriesAttachmentText');
      await push('pr-text', v1);
      withText = true;
      restoreOpts.length = 0;
      calls.length = 0;
      const moved = await push('pr-text', v2);
      withText = false;
      expect(moved.status).toBe(200);
      // Read after the copy, before the load; taken on the destination after it, whole in one take.
      expect(calls).toEqual([
        `export ${refOf.get(v1)} ${a.body.scopeId}`,
        `text-read ${refOf.get(v1)} ${a.body.scopeId}`,
        `restore ${refOf.get(v2)} ${a.body.scopeId}`,
        `text-take ${refOf.get(v2)} ${a.body.scopeId} first=true last=true`,
      ]);
      expect(restoreOpts).toEqual([expect.objectContaining({ carriesAttachmentText: true })]);
      // Put back where the next tests expect it.
      await push('pr-text', v1);
    });

    it('a retried push of the same version carries nothing, so it cannot clobber the copy', async () => {
      storeOf(refOf.get(v2)!).set(preview, table('prod-row', 'review-row', 'after-push'));
      calls.length = 0;
      const retry = await push('pr-1', v2);
      expect(retry.status).toBe(200);
      expect(calls).toEqual([]);
      expect(rows(v2, preview)).toEqual([['prod-row'], ['review-row'], ['after-push']]);
      expect(retry.body.notes.some((n) => n.startsWith('Data:'))).toBe(false);
    });

    it('a failed carry leaves the preview bound to its old script with its data, and records why', async () => {
      failRestoreInto = refOf.get(v3)!;
      calls.length = 0;
      const failed = await push('pr-1', v3);
      failRestoreInto = null;
      expect(failed.status).toBe(503);
      // Retried in-request (one delay configured), and never bound.
      expect(calls).toEqual([
        `export ${refOf.get(v2)} ${preview}`,
        `restore ${refOf.get(v3)} ${preview}`,
        `restore ${refOf.get(v3)} ${preview}`,
      ]);
      const still = await boundOf(preview);
      expect(still.verticalVersionId).toBe(v2);
      expect(still.servingRef ?? null).toBeNull();
      expect(rows(v2, preview)).toEqual([['prod-row'], ['review-row'], ['after-push']]);
      expect(rows(v3, preview)).toBeUndefined();
      await new Promise((r) => setTimeout(r, 20)); // the recorder is fire-and-forget
      const recorded = (await host.admin.listOpsFailures(staff, { scopeId: scopeId.parse(preview) })).find(
        (f) => f.stage === 'carry',
      );
      expect(recorded).toMatchObject({ operation: 'preview.create', vertical: slug, version: v3, status: 503 });

      // CI's retry of the same version then lands the carry from where the data still is.
      calls.length = 0;
      const retried = await push('pr-1', v3);
      expect(retried.status).toBe(200);
      expect(calls).toEqual([
        `export ${refOf.get(v2)} ${preview}`,
        `restore ${refOf.get(v3)} ${preview}`,
      ]);
      expect(rows(v3, preview)).toEqual([['prod-row'], ['review-row'], ['after-push']]);
      expect((await boundOf(preview)).verticalVersionId).toBe(v3);
    });

    it('refuses with a 502 naming the script it cannot reach, and binds nothing', async () => {
      const v4 = await pub('1.0.3');
      unreachable = refOf.get(v4)!;
      const noTarget = await push('pr-1', v4);
      expect(noTarget.status).toBe(502);
      expect(noTarget.body.error).toContain(`version ${v4}'s script ('${refOf.get(v4)}')`);
      expect((await boundOf(preview)).verticalVersionId).toBe(v3);

      unreachable = refOf.get(v3)!; // now the end holding the data
      const noSource = await push('pr-1', v4);
      unreachable = null;
      expect(noSource.status).toBe(502);
      expect(noSource.body.error).toContain(`the script holding its data ('${refOf.get(v3)}')`);
      expect((await boundOf(preview)).verticalVersionId).toBe(v3);
    });

    it('scope bind carries a forked test environment into the version it binds, then snapshots before binding', async () => {
      // The long-lived test environment: a pinned preview that the merge job re-points with
      // `substrat scope bind <id> --version <pushed> --snapshot`.
      const env = await push('test', v1, { ttlHours: null });
      expect(env.status).toBe(201);
      const testEnv = env.body.scopeId;
      storeOf(refOf.get(v1)!).set(testEnv, table('prod-row', 'qa-row'));
      const v5 = await pub('1.1.0', 'g2'); // crosses a migration, so --snapshot forks first

      // A failed migration-crossing carry must not leave a permanent archive per retry.
      failRestoreInto = refOf.get(v5)!;
      calls.length = 0;
      const failed = await dj(`/tenants/${tH}/scopes/${testEnv}/version`, 'POST', { versionId: v5, snapshot: true });
      failRestoreInto = null;
      expect(failed.status).toBe(503);
      expect(calls.some((call) => call.startsWith('snapshot '))).toBe(false);
      expect((await boundOf(testEnv)).verticalVersionId).toBe(v1);

      calls.length = 0;
      const res = await dj(`/tenants/${tH}/scopes/${testEnv}/version`, 'POST', { versionId: v5, snapshot: true });
      expect(res.status).toBe(200);
      expect(calls).toEqual([
        `export ${refOf.get(v1)} ${testEnv}`,
        `restore ${refOf.get(v5)} ${testEnv}`,
        `snapshot ${refOf.get(v1)} ${testEnv}`,
      ]);
      expect(rows(v5, testEnv)).toEqual([['prod-row'], ['qa-row']]);
      expect(((await res.json()) as { verticalVersionId: string }).verticalVersionId).toBe(v5);

      // Its failure twin: an unreachable script refuses the bind, through the app's error
      // boundary, and leaves the pointer where the data is.
      const v6 = await pub('1.1.1', 'g2');
      unreachable = refOf.get(v6)!;
      const refused = await dj(`/tenants/${tH}/scopes/${testEnv}/version`, 'POST', { versionId: v6 });
      unreachable = null;
      expect(refused.status).toBe(502);
      expect((await boundOf(testEnv)).verticalVersionId).toBe(v5);
    });

    it('repairs a legacy preview pinned to the serving script when binding its version (#1724)', async () => {
      const created = await push('legacy-pin', v1, { ttlHours: null });
      expect(created.status).toBe(201);
      const legacy = created.body.scopeId;
      await host.admin.setScopeServingRef(staff, tH, legacy, 'carry-vert');
      storeOf('carry-vert').set(legacy, table('serving-script-row'));

      failRestoreInto = refOf.get(v2)!;
      calls.length = 0;
      const failed = await dj(`/tenants/${tH}/scopes/${legacy}/version`, 'POST', { versionId: v2 });
      failRestoreInto = null;
      expect(failed.status).toBe(503);
      expect(await boundOf(legacy)).toMatchObject({ verticalVersionId: v1, servingRef: 'carry-vert' });
      expect(rows(v2, legacy)).toBeUndefined();

      calls.length = 0;
      const repaired = await dj(`/tenants/${tH}/scopes/${legacy}/version`, 'POST', { versionId: v2 });
      expect(repaired.status).toBe(200);
      expect(calls).toEqual([`export carry-vert ${legacy}`, `restore ${refOf.get(v2)} ${legacy}`]);
      expect(rows(v2, legacy)).toEqual([['serving-script-row']]);
      const bound = await boundOf(legacy);
      expect(bound.verticalVersionId).toBe(v2);
      expect(bound.servingRef ?? null).toBeNull();

      // A repeat bind follows the version script, so it never recopies the old serving data.
      calls.length = 0;
      expect((await dj(`/tenants/${tH}/scopes/${legacy}/version`, 'POST', { versionId: v2 })).status).toBe(200);
      expect(calls).toEqual([]);

      // An operator can repair a long-lived preview without advancing its version.
      const same = await push('legacy-same-version', v1, { ttlHours: null });
      expect(same.status).toBe(201);
      await host.admin.setScopeServingRef(staff, tH, same.body.scopeId, 'carry-vert');
      storeOf('carry-vert').set(same.body.scopeId, table('same-version-row'));
      calls.length = 0;
      expect((await dj(`/tenants/${tH}/scopes/${same.body.scopeId}/version`, 'POST', { versionId: v1 })).status).toBe(200);
      expect(calls).toEqual([
        `export carry-vert ${same.body.scopeId}`,
        `restore ${refOf.get(v1)} ${same.body.scopeId}`,
      ]);
      expect(rows(v1, same.body.scopeId)).toEqual([['same-version-row']]);
      expect((await boundOf(same.body.scopeId)).servingRef ?? null).toBeNull();
    });

    it('retries a legacy preview repair after binding succeeds but clearing the serving pin fails (#1724)', async () => {
      const created = await push('legacy-pin-clear-retry', v1, { ttlHours: null });
      expect(created.status).toBe(201);
      const legacy = created.body.scopeId;
      const previewHostname = (created.body as Created & { hostname: string }).hostname;
      await host.admin.setScopeServingRef(staff, tH, legacy, 'carry-vert');
      storeOf('carry-vert').set(legacy, table('serving-row'));

      const clear = vi.spyOn(host.admin, 'setScopeServingRef').mockRejectedValueOnce(new Error('pin clear unavailable'));
      try {
        calls.length = 0;
        // The clear's answer may be a lost one, so its copy is wiped once the clear can no longer land.
        const usual = dapp;
        dapp = withMoveTimes({ sealMs: 600, flipMs: 300 });
        const failed = await dj(`/tenants/${tH}/scopes/${legacy}/version`, 'POST', { versionId: v2 }).finally(() => { dapp = usual; });
        expect(failed.status).toBe(500);
        // #1722: the unpin is the write that routes onto the carry's destination, so it is the one
        // that carries the erasure fence and confirms the move.
        expect(clear).toHaveBeenCalledExactlyOnceWith(staff, tH, legacy, null, {
          expectedErasureEpoch: 0,
          // Retained until the carry's tail rules out an overtaken destination (review r1).
          confirmMove: expect.objectContaining({ source: 'retained' }),
        });
        // #1722: the copy restored into v2 is routed by nothing while the pin stands. v2 cannot
        // fence a wipe, so the failed unpin leaves that copy retained, named for reap and erasure
        // (#3230); the retry below carries again from the pinned store, over it.
        expect(calls).toEqual([`export carry-vert ${legacy}`, `restore ${refOf.get(v2)} ${legacy}`]);
        // Binding has advanced, but the pin still selects the serving script's store.
        expect(await boundOf(legacy)).toMatchObject({ verticalVersionId: v2, servingRef: 'carry-vert' });
        expect((await host.admin.listScopeScriptCopies(staff, { tenantId: tH, scopeId: legacy }))
          .filter((copy) => copy.state !== 'done').map((copy) => [copy.scriptRef, copy.role, copy.state]))
          .toEqual([[refOf.get(v2), 'destination', 'retained']]);
        expect(await host.admin.resolveHostname(previewHostname)).toMatchObject({ scopeId: legacy, deploymentRef: 'carry-vert' });

        // A write while the pin is still active must survive the same-version retry.
        storeOf('carry-vert').set(legacy, table('serving-row', 'after-failed-clear'));
        calls.length = 0;
        const retried = await dj(`/tenants/${tH}/scopes/${legacy}/version`, 'POST', { versionId: v2 });
        expect(retried.status).toBe(200);
        expect(clear).toHaveBeenCalledTimes(2);
        expect(calls).toEqual([`export carry-vert ${legacy}`, `restore ${refOf.get(v2)} ${legacy}`]);
        expect(rows(v2, legacy)).toEqual([['serving-row'], ['after-failed-clear']]);
        const bound = await boundOf(legacy);
        expect(bound.verticalVersionId).toBe(v2);
        expect(bound.servingRef ?? null).toBeNull();
        expect(await host.admin.resolveHostname(previewHostname)).toMatchObject({ scopeId: legacy, deploymentRef: refOf.get(v2) });
      } finally {
        clear.mockRestore();
      }
    });

    it('scope bind copies nothing into a version the bind will refuse', async () => {
      // A version that is not admitted may not be bound to anything but a preview, so its
      // code must not receive a copy of the scope either (its restore handler would).
      await host.admin.setVerticalListed(staff, slug, true);
      const pending = await pub('2.0.0-rc.1');
      await host.admin.setVerticalListed(staff, slug, false);
      calls.length = 0;
      const res = await dj(`/tenants/${tH}/scopes/${prod}/version`, 'POST', { versionId: pending });
      expect(res.ok).toBe(false);
      expect(calls).toEqual([]);
      expect((await boundOf(prod)).verticalVersionId).toBe(v1);
    });

    it('refuses a foreign lineage before binding, even when no copy would occur', async () => {
      const foreign = ulid();
      await host.admin.registerVertical(staff, { slug: 'other-carry', name: 'Other', source: 'cli', ownerTenant: tH });
      await host.admin.publishVersion(staff, {
        id: foreign, verticalSlug: 'other-carry', version: '1.0.0',
        manifestDigest: 'm', permissionDigest: 'p', migrationDigest: 'g', deploymentRef: null,
      });
      for (const servingRef of [null, 'carry-vert']) {
        await host.admin.setScopeServingRef(staff, tH, prod, servingRef);
        calls.length = 0;
        const res = await dj(`/tenants/${tH}/scopes/${prod}/version`, 'POST', { versionId: foreign });
        expect(res.status).toBe(404);
        expect(calls).toEqual([]);
        expect(await host.admin.getScopeRecord(staff, tH, prod)).toMatchObject({ vertical: slug, verticalVersionId: v1 });
      }
      await host.admin.setScopeServingRef(staff, tH, prod, null);
    });

    it('does not bind after observing a pending version, even if it is admitted concurrently', async () => {
      await host.admin.setVerticalListed(staff, slug, true);
      const pending = await pub('2.0.0-rc.2');
      await host.admin.setVerticalListed(staff, slug, false);
      const getVersion = host.admin.getVersion.bind(host.admin);
      const spy = vi.spyOn(host.admin, 'getVersion').mockImplementation(async (...args) => {
        const observed = await getVersion(...args);
        if (args[1] === pending) await host.admin.admitVersion(staff, pending);
        return observed;
      });
      calls.length = 0;
      try {
        const res = await dj(`/tenants/${tH}/scopes/${prod}/version`, 'POST', { versionId: pending });
        expect(res.status).toBe(409);
        expect(calls).toEqual([]);
        expect((await boundOf(prod)).verticalVersionId).toBe(v1);
      } finally {
        spy.mockRestore();
      }
    });

    it('a scope pinned to the serving script carries nothing: the version pointer does not move its route', async () => {
      await host.admin.setScopeServingRef(staff, tH, prod, 'carry-vert');
      calls.length = 0;
      const res = await dj(`/tenants/${tH}/scopes/${prod}/version`, 'POST', { versionId: v2 });
      expect(res.status).toBe(200);
      expect(calls).toEqual([]);
      expect(await boundOf(prod)).toMatchObject({ verticalVersionId: v2, servingRef: 'carry-vert' });
    });
  });

  it('re-forks after a create died mid-fork, instead of adopting the empty leftover', async () => {
    // The regression this pins: a create that fails AFTER the directory row (K-31 two-phase)
    // leaves a `provisioning` preview whose DO never received the dump. The generated CI
    // workflow retries `preview create` on a transient — and the retry used to match that row
    // by (kind, slug) alone and take the REUSE branch, which rebinds the version and the
    // hostname but never copies data. The PR then went green on a preview with an empty
    // database. Observed live on a hosted install: attempt 1 → `400: internal error`,
    // attempt 2 → `✓ preview 'pr-21' updated … against a fork of prod`, zero rows in it.
    const tR = tenantId.parse(ulid());
    await host.admin.createTenant(staff, { id: tR, slug: 'retry-co', name: 'Retry Co' });
    await host.admin.registerVertical(staff, {
      slug: 'retry-vert', name: 'Retry Vert', source: 'cli', ownerTenant: tR,
    });
    const pub = async (version: string): Promise<string> => {
      const id = ulid();
      await host.admin.publishVersion(staff, {
        id, verticalSlug: 'retry-vert', version,
        manifestDigest: `m-${version}`, permissionDigest: 'p', migrationDigest: 'g',
        deploymentRef: null,
      });
      await host.admin.admitVersion(staff, id);
      return id;
    };
    const v1 = await pub('1.0.0');
    const v2 = await pub('1.0.1');

    const prod = scopeId.parse(ulid());
    await host.provisionScope(staff, { tenantId: tR, scopeId: prod, vertical: 'retry-vert' });
    await host.admin.activateScope(staff, tR, prod);
    await host.admin.bindScopeVersion(staff, tR, prod, v1);
    await host.admin.bindHostname(staff, {
      hostname: 'retry-acme.global.substrat.run',
      tenantId: tR, scopeId: prod, surface: 'app', region: null, canonical: true,
    });

    let exports = 0;
    const restores: string[] = [];
    const deletes: string[] = [];
    const fakeVertical = {
      exportScope: async (): Promise<ScopeDumpTable[]> => {
        exports += 1;
        return [{ name: 't', ddl: 'CREATE TABLE t(id TEXT)', columns: ['id'], rows: [['a']] }];
      },
      // The transient: the FIRST restore blows up, every later one lands.
      ...NO_SERVICE_ACCOUNTS,
      restoreScope: async (_t: string, sid: string, tables: ScopeDumpTable[]) => {
        if (restores.length === 0) {
          restores.push(sid);
          throw new Error('vertical refused restore: Internal Server Error');
        }
        restores.push(sid);
        return { tables: tables.length };
      },
      deleteScope: async (input: { scopeId: string }) => {
        deletes.push(input.scopeId);
      },
    } as unknown as VerticalClient;
    const dapp = createControlPlaneApi({
      host,
      authenticate: UNSAFE_devPlatformActorAuth(),
      verticals: { 'retry-vert': fakeVertical },
      platformBaseDomains: ['global.substrat.run'],
    });
    const dj = (path: string, method: string, body?: unknown) =>
      dapp.request(path, { method, headers: auth, body: body === undefined ? undefined : JSON.stringify(body) });

    // Attempt 1 dies in the data copy, leaving the half-built row behind.
    const failed = await dj('/verticals/retry-vert/previews', 'POST', { tag: 'pr-9', versionId: v1 });
    expect(failed.ok).toBe(false);
    const stranded = ((await (await dj(`/scopes?tenantId=${tR}&vertical=retry-vert`, 'GET')).json()) as {
      entries: { id: string; kind: string; status: string }[];
    }).entries.find((s) => s.kind === 'preview');
    expect(stranded?.status).toBe('provisioning');
    // The failed frame expired its own row (#1920), which is what lets the retry below reap it
    // at once instead of refusing it as a create still in flight.
    const marked = await host.admin.getScopeRecord(staff, tR, scopeId.parse(stranded!.id));
    expect(Date.parse(marked!.expiresAt!)).toBeLessThanOrEqual(Date.now());

    // Attempt 2 — what CI's retry does. It must FORK AGAIN, not adopt: a fresh scope id, a
    // second export, and a restore that actually carried the dump.
    const ok = await dj('/verticals/retry-vert/previews', 'POST', { tag: 'pr-9', versionId: v2 });
    expect(ok.status).toBe(201);
    const p = (await ok.json()) as { scopeId: string; hostname: string; reused: boolean };
    expect(p.reused).toBe(false);
    expect(p.scopeId).not.toBe(stranded!.id);
    expect(exports).toBe(2);
    expect(restores).toEqual([stranded!.id, p.scopeId]);

    // The leftover is gone — reaped through the vertical (bytes) and out of the directory
    // (row + its `--pr-9` hostname), which is what frees the tag for the fresh fork.
    expect(deletes).toEqual([stranded!.id]);
    expect((await dapp.request(`/tenants/${tR}/scopes/${stranded!.id}`, { headers: auth })).status).toBe(404);
    expect(p.hostname).toBe('retry-acme--pr-9.global.substrat.run');
    const hosts = ((await (await dj(`/hostnames?scopeId=${p.scopeId}`, 'GET')).json()) as {
      entries: { hostname: string }[];
    }).entries;
    expect(hosts.map((h) => h.hostname)).toEqual(['retry-acme--pr-9.global.substrat.run']);

    // And the healthy preview is live: status active, forked from prod, bound to v2.
    const row = (await (await dj(`/tenants/${tR}/scopes/${p.scopeId}`, 'GET')).json()) as {
      status: string; kind: string; forkedFrom: string; verticalVersionId: string;
    };
    expect(row).toMatchObject({ status: 'active', kind: 'preview', forkedFrom: prod, verticalVersionId: v2 });
  });

  it('rides out a one-shot transient 5xx during the preview restore IN-REQUEST (#559 (2))', async () => {
    // The complement of the re-fork test above: a single DO storage blip should heal on
    // the CP's own bounded retry — same fork, same in-memory dump, ONE create — instead
    // of failing the request and making CI burn a fresh pushed version on its blind retry.
    // Only a `ControlPlaneError` 5xx retries (what VerticalClient throws for a downstream
    // status); refusals and unrecognized throws still surface one-shot.
    const tB = tenantId.parse(ulid());
    await host.admin.createTenant(staff, { id: tB, slug: 'blip-co', name: 'Blip Co' });
    await host.admin.registerVertical(staff, {
      slug: 'blip-vert', name: 'Blip Vert', source: 'cli', ownerTenant: tB,
    });
    const vId = ulid();
    await host.admin.publishVersion(staff, {
      id: vId, verticalSlug: 'blip-vert', version: '1.0.0',
      manifestDigest: 'm', permissionDigest: 'p', migrationDigest: 'g', deploymentRef: null,
    });
    await host.admin.admitVersion(staff, vId);

    const prod = scopeId.parse(ulid());
    await host.provisionScope(staff, { tenantId: tB, scopeId: prod, vertical: 'blip-vert' });
    await host.admin.activateScope(staff, tB, prod);
    await host.admin.bindScopeVersion(staff, tB, prod, vId);
    await host.admin.bindHostname(staff, {
      hostname: 'blip-acme.global.substrat.run',
      tenantId: tB, scopeId: prod, surface: 'app', region: null, canonical: true,
    });

    let exports = 0;
    const restores: string[] = [];
    const fakeVertical = {
      exportScope: async (): Promise<ScopeDumpTable[]> => {
        exports += 1;
        return [{ name: 't', ddl: 'CREATE TABLE t(id TEXT)', columns: ['id'], rows: [['a']] }];
      },
      ...NO_SERVICE_ACCOUNTS,
      restoreScope: async (_t: string, sid: string, tables: ScopeDumpTable[]) => {
        restores.push(sid);
        // The blip: Cloudflare's redacted storage fault, once. VerticalClient surfaces
        // a downstream 5xx as a ControlPlaneError — the shape the retry recognizes.
        if (restores.length === 1) {
          throw new ControlPlaneError(502, 'internal error; reference = 242sg7l0st8ldln5uqu8ei58');
        }
        return { tables: tables.length };
      },
      deleteScope: async () => {},
    } as unknown as VerticalClient;
    const dapp = createControlPlaneApi({
      host,
      authenticate: UNSAFE_devPlatformActorAuth(),
      verticals: { 'blip-vert': fakeVertical },
      platformBaseDomains: ['global.substrat.run'],
      provisionRetryDelaysMs: [1, 1],
    });

    const res = await dapp.request('/verticals/blip-vert/previews', {
      method: 'POST', headers: auth, body: JSON.stringify({ tag: 'pr-1', versionId: vId }),
    });
    expect(res.status).toBe(201);
    const p = (await res.json()) as { scopeId: string; reused: boolean };
    expect(p.reused).toBe(false);
    // One export, two restore attempts, both onto the SAME fresh fork — no stranded
    // `provisioning` row, no second create.
    expect(exports).toBe(1);
    expect(restores).toEqual([p.scopeId, p.scopeId]);
    const row = (await (await dapp.request(`/tenants/${tB}/scopes/${p.scopeId}`, { headers: auth })).json()) as {
      status: string;
    };
    expect(row.status).toBe('active');
  });

  describe('a provisioning preview row is reaped only once its create is over (#1920)', () => {
    // A `provisioning` row is what a dead create leaves AND what a live one looks like. The
    // create path may reap only the first: reaping a live one wipes the scope it is restoring
    // into, under it. Each case gets its own tenant + vertical so rows never leak between them.
    const MIN = 60_000;
    const setup = async (name: string) => {
      const t = tenantId.parse(ulid());
      const slug = `${name}-vert`;
      await host.admin.createTenant(staff, { id: t, slug: `${name}-co`, name });
      await host.admin.registerVertical(staff, { slug, name, source: 'cli', ownerTenant: t });
      const v = ulid();
      await host.admin.publishVersion(staff, {
        id: v, verticalSlug: slug, version: '1.0.0',
        manifestDigest: 'm', permissionDigest: 'p', migrationDigest: 'g', deploymentRef: null,
      });
      await host.admin.admitVersion(staff, v);
      const prod = scopeId.parse(ulid());
      await host.provisionScope(staff, { tenantId: t, scopeId: prod, vertical: slug });
      await host.admin.activateScope(staff, t, prod);
      await host.admin.bindScopeVersion(staff, t, prod, v);
      await host.admin.bindHostname(staff, {
        hostname: `${name}-acme.global.substrat.run`,
        tenantId: t, scopeId: prod, surface: 'app', region: null, canonical: true,
      });
      let exports = 0;
      const restores: string[] = [];
      const deletes: string[] = [];
      // `hold` parks the next restore until released — a create caught mid-fork.
      let hold: { reached: () => void; release: Promise<void> } | null = null;
      const fakeVertical = {
        exportScope: async (): Promise<ScopeDumpTable[]> => {
          exports += 1;
          return [{ name: 't', ddl: 'CREATE TABLE t(id TEXT)', columns: ['id'], rows: [['a']] }];
        },
        ...NO_SERVICE_ACCOUNTS,
        restoreScope: async (_t: string, sid: string, tables: ScopeDumpTable[]) => {
          restores.push(sid);
          const h = hold;
          hold = null;
          if (h) {
            h.reached();
            await h.release;
          }
          return { tables: tables.length };
        },
        deleteScope: async (input: { scopeId: string }) => {
          deletes.push(input.scopeId);
        },
      } as unknown as VerticalClient;
      const dapp = createControlPlaneApi({
        host,
        authenticate: UNSAFE_devPlatformActorAuth(),
        verticals: { [slug]: fakeVertical },
        platformBaseDomains: ['global.substrat.run'],
      });
      const create = (body: Record<string, unknown>) =>
        dapp.request(`/verticals/${slug}/previews`, {
          method: 'POST', headers: auth, body: JSON.stringify({ versionId: v, ...body }),
        });
      /** Arm `hold`: resolves once a restore is parked; call the returned function to let it go. */
      const holdNextRestore = () => {
        let release!: () => void;
        let reached!: () => void;
        const parked = new Promise<void>((r) => (reached = r));
        hold = { reached, release: new Promise<void>((r) => (release = r)) };
        return { parked, release: () => release() };
      };
      /** A leftover `provisioning` preview row for `tag`, as a create that died unmarked leaves it. */
      const leftover = async (tag: string, opts: { clean?: boolean } = {}): Promise<ScopeId> => {
        const id = scopeId.parse(ulid());
        await host.provisionScope(staff, {
          tenantId: t, scopeId: id, kind: 'preview', slug: `${slug}--${tag}`, vertical: slug,
          ...(opts.clean ? {} : { forkedFrom: prod, forkedAt: new Date().toISOString() }),
          expiresAt: new Date(Date.now() + 72 * 60 * MIN).toISOString(),
        });
        return id;
      };
      const rowOf = (id: string) => host.admin.getScopeRecord(staff, t, scopeId.parse(id));
      return {
        t, prod, create, holdNextRestore, leftover, rowOf,
        get exports() { return exports; }, restores, deletes,
      };
    };

    afterEach(() => {
      vi.useRealTimers();
      vi.restoreAllMocks();
    });

    it.each([
      ['a fork', {}],
      ['a clean room', { empty: true }],
    ] as const)('a second create while %s is still being built answers 409 and leaves it alone', async (_, kind) => {
      const w = await setup(`inflight${'empty' in kind ? '-clean' : ''}`);
      const held = w.holdNextRestore();
      const first = w.create({ tag: 'pr-1', ...kind });
      await held.parked; // A's row has landed as `provisioning`; its restore is in progress
      const second = await w.create({ tag: 'pr-1', ...kind });
      expect(second.status).toBe(409);
      const { error } = (await second.json()) as { error: string };
      // Readable, and says both ways out: wait (with how long) or replace it now.
      expect(error).toMatch(/a create for preview 'pr-1' is in progress/);
      expect(error).toMatch(/reclaimed in 15 min/);
      expect(error).toMatch(/--refresh\), which replaces it and stops a create still running/);
      // Nothing was reaped and nothing was forked a second time.
      expect(w.deletes).toEqual([]);
      expect(w.exports).toBe('empty' in kind ? 0 : 1);
      held.release();
      const res = await first;
      expect(res.status).toBe(201);
      const p = (await res.json()) as { scopeId: string };
      expect(w.restores).toEqual([p.scopeId]);
      expect((await w.rowOf(p.scopeId))?.status).toBe('active');
    });

    it.each([
      ['fork', {}],
      ['clean-room', { empty: true }],
    ] as const)('a young %s leftover nobody marked is refused; the same row past the bound is reaped', async (_, kind) => {
      const clean = 'empty' in kind;
      const w = await setup(`aged${clean ? '-clean' : ''}`);
      vi.useFakeTimers({ toFake: ['Date'] });
      vi.setSystemTime(new Date('2026-09-29T10:00:00.000Z'));
      const id = await w.leftover('pr-1', { clean });
      vi.setSystemTime(new Date('2026-09-29T10:14:00.000Z'));
      const young = await w.create({ tag: 'pr-1', ...kind });
      expect(young.status).toBe(409);
      expect(((await young.json()) as { error: string }).error).toMatch(/reclaimed in 1 min/);
      expect((await w.rowOf(id))?.status).toBe('provisioning');
      expect(w.deletes).toEqual([]);

      vi.setSystemTime(new Date('2026-09-29T10:15:00.000Z'));
      const old = await w.create({ tag: 'pr-1', ...kind });
      expect(old.status).toBe(201);
      const p = (await old.json()) as { scopeId: string; reused: boolean };
      expect(p.reused).toBe(false);
      expect(w.deletes).toEqual([id]);
      expect(await w.rowOf(id)).toBeUndefined();
    });

    /** The one `provisioning` preview row `w`'s tenant holds, and whether its own create marked it over. */
    const strandedOf = async (w: Awaited<ReturnType<typeof setup>>) => {
      const rows = (await host.admin.listScopes(staff, { tenantId: w.t })).filter((s) => s.kind === 'preview');
      expect(rows.map((s) => s.status)).toEqual(['provisioning']);
      const row = rows[0]!;
      return { id: row.id, marked: row.expiresAt !== null && Date.parse(row.expiresAt) <= Date.now() };
    };

    it.each([
      // The host writes the directory row, then fails in what follows it (migrate, project, seat).
      ['a provision that throws after its row landed', 'provision'],
      ['an activation that throws', 'activate'],
    ] as const)('%s marks the row, so the retry re-forks at once', async (_, where) => {
      const w = await setup(`dies-in-${where}`);
      if (where === 'provision') {
        const provision = host.provisionScope.bind(host);
        vi.spyOn(host, 'provisionScope').mockImplementationOnce(async (...args) => {
          await provision(...args);
          throw new Error('scope migration failed');
        });
      } else {
        vi.spyOn(host.admin, 'activateScope').mockRejectedValueOnce(new ControlPlaneError(502, 'activate blip'));
      }
      const failed = await w.create({ tag: 'pr-1' });
      expect(failed.ok).toBe(false);
      const stranded = await strandedOf(w);
      expect(stranded.marked).toBe(true);

      const retry = await w.create({ tag: 'pr-1' });
      expect(retry.status).toBe(201);
      expect(w.deletes).toEqual([stranded.id]);
    });

    it('a failed mark still answers with the original error, and the age bound is then what frees the tag', async () => {
      const w = await setup('mark-fails');
      vi.spyOn(host.admin, 'activateScope').mockRejectedValueOnce(new ControlPlaneError(502, 'activate blip'));
      vi.spyOn(host.admin, 'setScopeExpiresAt').mockRejectedValueOnce(new Error('directory unreachable'));
      const failed = await w.create({ tag: 'pr-1' });
      expect(failed.status).toBe(502);
      expect(((await failed.json()) as { error: string }).error).toBe('activate blip');
      expect((await strandedOf(w)).marked).toBe(false);
      expect((await w.create({ tag: 'pr-1' })).status).toBe(409);
    });

    it('a leftover the GC sweep reaps between the lookup and the reap is taken as reaped (#1920)', async () => {
      const w = await setup('swept');
      const id = await w.leftover('pr-1');
      await host.admin.setScopeExpiresAt(staff, w.t, id, new Date(Date.now() - 1000).toISOString());
      // The sweep's own reap, landing after this create read the row and before it reaps it.
      const list = host.admin.listScopes.bind(host.admin);
      // The preview lookup is the read with no status filter (the route's own source lookup
      // asks for `active` scopes only).
      let swept = false;
      vi.spyOn(host.admin, 'listScopes').mockImplementation(async (...args) => {
        const rows = await list(...args);
        if (!swept && args[1]?.status === undefined && rows.some((s) => s.id === id)) {
          swept = true;
          await host.deleteSnapshot(staff, w.t, id);
        }
        return rows;
      });
      const res = await w.create({ tag: 'pr-1' });
      expect(swept).toBe(true);
      expect(res.status).toBe(201);
      expect(await w.rowOf(id)).toBeUndefined();
    });

    it('refresh replaces a young provisioning row and an active one alike', async () => {
      const w = await setup('refresh');
      const young = await w.leftover('pr-1');
      const res = await w.create({ tag: 'pr-1', refresh: true });
      expect(res.status).toBe(201);
      const first = (await res.json()) as { scopeId: string };
      expect(w.deletes).toEqual([young]);
      // …and the active preview it just made, which a plain create would reuse.
      const again = await w.create({ tag: 'pr-1', refresh: true });
      expect(again.status).toBe(201);
      const second = (await again.json()) as { scopeId: string; reused: boolean };
      expect(second.reused).toBe(false);
      expect(second.scopeId).not.toBe(first.scopeId);
      expect(w.deletes).toEqual([young, first.scopeId]);
    });

    it('an active preview is still rebound, never refused or reaped', async () => {
      const w = await setup('active');
      const made = (await (await w.create({ tag: 'pr-1' })).json()) as { scopeId: string };
      const res = await w.create({ tag: 'pr-1' });
      expect(res.status).toBe(200);
      const p = (await res.json()) as { scopeId: string; reused: boolean };
      expect(p).toMatchObject({ scopeId: made.scopeId, reused: true });
      expect(w.deletes).toEqual([]);
    });

    it('two creates racing for one tag leave exactly one preview', async () => {
      // Whichever way they interleave — the second sees the first's row and is refused, or
      // neither sees a row and the directory's unique slug stops the second fork — the loser
      // must not touch the winner's row on its way out.
      const w = await setup('race');
      const held = w.holdNextRestore();
      const first = w.create({ tag: 'pr-1' });
      const second = w.create({ tag: 'pr-1' });
      await held.parked;
      held.release();
      const [a, b] = await Promise.all([first, second]);
      const statuses = [a.status, b.status].sort();
      const winner = (await (a.status === 201 ? a : b).json()) as { scopeId: string };
      expect(statuses[0]).toBe(201);
      expect(statuses[1]).toBe(409);
      const previews = (await host.admin.listScopes(staff, { tenantId: w.t })).filter((s) => s.kind === 'preview');
      expect(previews.map((s) => [s.id, s.status])).toEqual([[winner.scopeId, 'active']]);
      // Its deadline is the 72h default, not the loser's "this create is over" mark.
      expect(Date.parse((await w.rowOf(winner.scopeId))!.expiresAt!)).toBeGreaterThan(Date.now() + 60 * MIN);
      expect(w.deletes).toEqual([]);
    });
  });

  it('a persistent restore fault lands a durable ops-failure row keyed to the stranded preview (#559 (3))', async () => {
    // The previews route answers a ControlPlaneError itself — it never reaches onError's
    // recorder — so the durable row must land at the restore site, carrying the preview's
    // scopeId. That key is what lets the console say "restore failed (CF reference …)"
    // on the stranded `provisioning` row instead of showing it inert until the GC sweep.
    const tF = tenantId.parse(ulid());
    await host.admin.createTenant(staff, { id: tF, slug: 'fault-co', name: 'Fault Co' });
    await host.admin.registerVertical(staff, {
      slug: 'fault-vert', name: 'Fault Vert', source: 'cli', ownerTenant: tF,
    });
    const vId = ulid();
    await host.admin.publishVersion(staff, {
      id: vId, verticalSlug: 'fault-vert', version: '1.0.0',
      manifestDigest: 'm', permissionDigest: 'p', migrationDigest: 'g', deploymentRef: null,
    });
    await host.admin.admitVersion(staff, vId);

    const prod = scopeId.parse(ulid());
    await host.provisionScope(staff, { tenantId: tF, scopeId: prod, vertical: 'fault-vert' });
    await host.admin.activateScope(staff, tF, prod);
    await host.admin.bindScopeVersion(staff, tF, prod, vId);
    await host.admin.bindHostname(staff, {
      hostname: 'fault-acme.global.substrat.run',
      tenantId: tF, scopeId: prod, surface: 'app', region: null, canonical: true,
    });

    const fakeVertical = {
      exportScope: async (): Promise<ScopeDumpTable[]> => [
        { name: 't', ddl: 'CREATE TABLE t(id TEXT)', columns: ['id'], rows: [['a']] },
      ],
      ...NO_SERVICE_ACCOUNTS,
      restoreScope: async () => {
        throw new ControlPlaneError(502, 'internal error; reference = 9tsvbrr50lrn5b6qeieuk2kh');
      },
      deleteScope: async () => {},
    } as unknown as VerticalClient;
    const dapp = createControlPlaneApi({
      host,
      authenticate: UNSAFE_devPlatformActorAuth(),
      verticals: { 'fault-vert': fakeVertical },
      platformBaseDomains: ['global.substrat.run'],
      provisionRetryDelaysMs: [1],
    });

    const res = await dapp.request('/verticals/fault-vert/previews', {
      method: 'POST', headers: auth, body: JSON.stringify({ tag: 'pr-2', versionId: vId }),
    });
    // Honest status through the whole chain (#561), message intact.
    expect(res.status).toBe(502);
    expect(((await res.json()) as { error: string }).error).toContain('reference = 9tsvbrr50lrn5b6qeieuk2kh');

    const stranded = ((await (await dapp.request(`/scopes?tenantId=${tF}&vertical=fault-vert`, { headers: auth })).json()) as {
      entries: { id: string; kind: string; status: string }[];
    }).entries.find((s) => s.kind === 'preview');
    expect(stranded?.status).toBe('provisioning');

    // The recorder is fire-and-forget — let its write settle before reading.
    await new Promise((r) => setTimeout(r, 20));
    const failures = await host.admin.listOpsFailures(staff, { vertical: 'fault-vert' });
    const recorded = failures.find((f) => f.scopeId === stranded!.id);
    expect(recorded).toMatchObject({
      operation: 'preview.create',
      stage: 'restore',
      tenantId: tF,
      vertical: 'fault-vert',
      status: 502,
    });
    // #2540: a row the tenant reads back carries the platform's own reference. The upstream handle
    // is kept on a staff row beside it, which staff's search by that handle finds with it.
    expect(recorded!.reference).toMatch(/^[0-9A-Z]{26}$/);
    const byUpstream = await host.admin.listOpsFailures(staff, { reference: '9tsvbrr50lrn5b6qeieuk2kh', referenceInText: true });
    // Once: the 5xx backstop sees the restore site already recorded this throw — one pair.
    expect(byUpstream.map((f) => [f.tenantId, f.reference])).toEqual([
      [tF, recorded!.reference],
      [null, recorded!.reference],
    ]);
  });

  it('a 5xx from a step that records nothing still lands one ops-failure row (the 5xx backstop)', async () => {
    // The previews route answers a ControlPlaneError itself, so `onError` never sees it, and only
    // some of its steps record their own failure. A fault in one that does not (here: the source
    // export, ahead of the restore) used to answer 502 with a Cloudflare reference and leave no
    // row, so the reference the CLI printed found nothing in the console.
    const tF = tenantId.parse(ulid());
    await host.admin.createTenant(staff, { id: tF, slug: 'quiet-co', name: 'Quiet Co' });
    await host.admin.registerVertical(staff, {
      slug: 'quiet-vert', name: 'Quiet Vert', source: 'cli', ownerTenant: tF,
    });
    const vId = ulid();
    await host.admin.publishVersion(staff, {
      id: vId, verticalSlug: 'quiet-vert', version: '1.0.0',
      manifestDigest: 'm', permissionDigest: 'p', migrationDigest: 'g', deploymentRef: null,
    });
    await host.admin.admitVersion(staff, vId);
    const prod = scopeId.parse(ulid());
    await host.provisionScope(staff, { tenantId: tF, scopeId: prod, vertical: 'quiet-vert' });
    await host.admin.activateScope(staff, tF, prod);
    await host.admin.bindScopeVersion(staff, tF, prod, vId);
    await host.admin.bindHostname(staff, {
      hostname: 'quiet-acme.global.substrat.run',
      tenantId: tF, scopeId: prod, surface: 'app', region: null, canonical: true,
    });

    const fakeVertical = {
      exportScope: async (): Promise<ScopeDumpTable[]> => {
        throw new ControlPlaneError(502, 'internal error; reference = q01etq01etq01etq01etq01e');
      },
      ...NO_SERVICE_ACCOUNTS,
      restoreScope: async () => ({ tables: 0 }),
      deleteScope: async () => {},
    } as unknown as VerticalClient;
    const dapp = createControlPlaneApi({
      host,
      authenticate: UNSAFE_devPlatformActorAuth(),
      verticals: { 'quiet-vert': fakeVertical },
      platformBaseDomains: ['global.substrat.run'],
      provisionRetryDelaysMs: [1],
    });

    const res = await dapp.request('/verticals/quiet-vert/previews', {
      method: 'POST', headers: auth, body: JSON.stringify({ tag: 'pr-3', versionId: vId }),
    });
    expect(res.status).toBe(502);
    expect(((await res.json()) as { error: string }).error).toContain('reference = q01etq01etq01etq01etq01e');

    await new Promise((r) => setTimeout(r, 20));
    // #2540: staff's search by the upstream handle lands on the failure: the owner's row, under the
    // platform's own reference, and the staff row beside it that keeps the handle.
    const rows = await host.admin.listOpsFailures(staff, { reference: 'q01etq01etq01etq01etq01e', referenceInText: true });
    expect(rows).toHaveLength(2);
    expect(rows[0]).toMatchObject({
      operation: 'POST /verticals/:slug/previews',
      vertical: 'quiet-vert',
      // The route names no tenant; the vertical's owner is whose failure it is, which is what
      // puts the row in that tenant's dashboard view.
      tenantId: tF,
      status: 502,
    });
    expect(rows[0]!.reference).toMatch(/^[0-9A-Z]{26}$/);
    expect(rows[1]).toMatchObject({ tenantId: null, reference: rows[0]!.reference });
    expect(rows[1]!.message.startsWith('[upstream reference = q01etq01etq01etq01etq01e] ')).toBe(true);
  });

  it('a literal 5xx answered with no error object lands a row carrying its body (the 5xx backstop)', async () => {
    // Nothing threw and nothing was marked: the backstop reads the answer's own JSON.
    const dapp = createControlPlaneApi({ host, authenticate: UNSAFE_devPlatformActorAuth() });
    dapp.get('/__literal-5xx', (c) => c.json({ error: 'reconcile failed', detail: 'reference = l1t3ra1l1t3ra1' }, 500));
    const res = await dapp.request('/__literal-5xx', { headers: auth });
    expect(res.status).toBe(500);
    // Hand-rolled on purpose — the backstop must read whatever body it is handed — so the
    // #113 tripwire fires, and saying so here is what keeps the setup from failing the test.
    expect(takeNonProblemRefusals()).toEqual([{ method: 'GET', route: '/__literal-5xx', status: 500 }]);
    await new Promise((r) => setTimeout(r, 20));
    const rows = await host.admin.listOpsFailures(staff, { reference: 'l1t3ra1l1t3ra1' });
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      operation: 'GET /__literal-5xx',
      status: 500,
      // #2540: a row with no tenant is a staff row, whose text names its upstream handle first.
      message: '[upstream reference = l1t3ra1l1t3ra1] reconcile failed: reference = l1t3ra1l1t3ra1',
    });
  });

  it('a 5xx on a slug carrying an encoded % is still recorded (the backstop decodes nothing twice)', async () => {
    // Hono hands `slug` over decoded, so `a%25b` arrives as `a%b`. Decoding it again throws,
    // and a throw in the backstop would swap the 5xx for onError's answer before any row lands.
    const dapp = createControlPlaneApi({ host, authenticate: UNSAFE_devPlatformActorAuth() });
    dapp.get('/__pct/:slug', (c) => c.json({ error: 'reference = pctpctpctpct01' }, 502));
    const res = await dapp.request('/__pct/a%25b', { headers: auth });
    expect(res.status).toBe(502);
    expect(takeNonProblemRefusals()).toHaveLength(1);
    await new Promise((r) => setTimeout(r, 20));
    const rows = await host.admin.listOpsFailures(staff, { reference: 'pctpctpctpct01' });
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ operation: 'GET /__pct/:slug', vertical: 'a%b', status: 502 });
  });

  it('a 5xx answered as a problem document lands a row naming its sentence once (#113)', async () => {
    // `detail` and the deprecated `error` duplicate carry the same sentence; the row is not
    // to read "x: x". A distinct `detail` beside `error` still joins, as above.
    const dapp = createControlPlaneApi({ host, authenticate: UNSAFE_devPlatformActorAuth() });
    dapp.get('/__problem-5xx', (c) =>
      c.body(JSON.stringify(problemForStatus(502, 'reference = pr0b1empr0b1em')), 502, {
        'content-type': PROBLEM_CONTENT_TYPE,
      }),
    );
    const res = await dapp.request('/__problem-5xx', { headers: auth });
    expect(res.status).toBe(502);
    await new Promise((r) => setTimeout(r, 20));
    const rows = await host.admin.listOpsFailures(staff, { reference: 'pr0b1empr0b1em' });
    expect(rows).toHaveLength(1);
    // #2540: a row with no tenant is a staff row, whose text names its upstream handle first.
    expect(rows[0]).toMatchObject({ status: 502, message: '[upstream reference = pr0b1empr0b1em] reference = pr0b1empr0b1em' });
  });

  it('lets a LISTED vertical owner preview a PENDING version into their own scope (#509 (d))', async () => {
    // Publishing widens who may INSTALL, not who may preview their own code. A listed
    // vertical's owner still forks their own prod scope and runs their (not-yet-admitted)
    // PR code on it — the same own-tenant blast radius a private vertical self-admits under.
    await host.admin.registerVertical(staff, {
      slug: 'listed-prev', name: 'Listed Prev', source: 'cli', ownerTenant: t1,
    });
    await host.admin.setVerticalListed(staff, 'listed-prev', true);
    const publish = async (version: string, admit: boolean): Promise<string> => {
      const id = ulid();
      await host.admin.publishVersion(staff, {
        id, verticalSlug: 'listed-prev', version,
        manifestDigest: `m-${version}`, permissionDigest: 'p', migrationDigest: 'g', deploymentRef: null,
      });
      if (admit) await host.admin.admitVersion(staff, id);
      return id;
    };
    const live = await publish('1.0.0', true); // the admitted version the prod scope runs
    const pending = await publish('1.1.0', false); // the un-admitted PR code to rehearse

    const prod = scopeId.parse(ulid());
    await host.provisionScope(staff, { tenantId: t1, scopeId: prod, vertical: 'listed-prev' });
    await host.admin.activateScope(staff, t1, prod);
    await host.admin.bindScopeVersion(staff, t1, prod, live);
    await host.admin.bindHostname(staff, {
      hostname: 'shop-acme.global.substrat.run',
      tenantId: t1, scopeId: prod, surface: 'app', region: null, canonical: true,
    });

    const fakeVertical = {
      exportScope: async (): Promise<ScopeDumpTable[]> => [
        { name: 't', ddl: 'CREATE TABLE t(id TEXT)', columns: ['id'], rows: [['a']] },
      ],
      ...NO_SERVICE_ACCOUNTS,
      restoreScope: async () => ({ tables: 1 }),
      deleteScope: async () => {},
    } as unknown as VerticalClient;
    const lapp = createControlPlaneApi({
      host,
      authenticate: UNSAFE_devPlatformActorAuth(),
      verticals: { 'listed-prev': fakeVertical },
      platformBaseDomains: ['global.substrat.run'],
    });
    const lj = (path: string, method: string, body?: unknown) =>
      lapp.request(path, { method, headers: auth, body: body === undefined ? undefined : JSON.stringify(body) });

    // The pending version binds onto the preview fork — the carve-out the admission gate now makes.
    const res = await lj('/verticals/listed-prev/previews', 'POST', { tag: 'pr-1', versionId: pending });
    expect(res.status).toBe(201);
    const created = (await res.json()) as { scopeId: string; hostname: string; reused: boolean };
    expect(created.reused).toBe(false);
    expect(created.hostname).toBe('shop-acme--pr-1.global.substrat.run');
    const row = (await (await lj(`/tenants/${t1}/scopes/${created.scopeId}`, 'GET')).json()) as {
      kind: string; verticalVersionId: string;
    };
    expect(row.kind).toBe('preview');
    expect(row.verticalVersionId).toBe(pending); // runs the un-admitted PR code

    // The very same pending version must STILL be refused on a live (non-preview) scope —
    // the carve-out is preview-only, the install gate is intact.
    await expect(host.admin.bindScopeVersion(staff, t1, prod, pending)).rejects.toThrow(/not admitted/);
  });

  it('refuses a preview for a first-party vertical — no owner scope to fork', async () => {
    await host.admin.registerVertical(staff, {
      slug: 'firstparty', name: 'First Party', source: 'builtin', ownerTenant: null,
    });
    await host.admin.setVerticalListed(staff, 'firstparty', true);
    const res = await json('/verticals/firstparty/previews', 'POST', { tag: 'pr-1', versionId: ulid() });
    expect(res.status).toBe(409);
    expect(((await res.json()) as { error: string }).error).toMatch(/no owner tenant/i);
  });

  it('forks a vertical addressed by its QUALIFIED registry id (#498)', async () => {
    // A builder push addresses the prefixed id `<tenant>/<label>` — the shape `resolveVerticalId`
    // hands every preview route. The preview scope slug must be derived from the BARE label, or
    // `provisionScope`'s DNS-label parse rejects the `/` with a 400 the create never recovers from.
    await host.admin.registerVertical(staff, {
      slug: 'acme/prev-q', name: 'Prev Q', source: 'cli', ownerTenant: t1,
    });
    const id = ulid();
    await host.admin.publishVersion(staff, {
      id, verticalSlug: 'acme/prev-q', version: '1.0.0',
      manifestDigest: 'm', permissionDigest: 'p', migrationDigest: 'g', deploymentRef: null,
    });
    await host.admin.admitVersion(staff, id);

    const prod = scopeId.parse(ulid());
    await host.provisionScope(staff, { tenantId: t1, scopeId: prod, vertical: 'acme/prev-q' });
    await host.admin.activateScope(staff, t1, prod);
    await host.admin.bindScopeVersion(staff, t1, prod, id);
    await host.admin.bindHostname(staff, {
      hostname: 'prev-q-acme.global.substrat.run',
      tenantId: t1, scopeId: prod, surface: 'app', region: null, canonical: true,
    });

    const fakeVertical = {
      exportScope: async (): Promise<ScopeDumpTable[]> => [
        { name: 't', ddl: 'CREATE TABLE t(id TEXT)', columns: ['id'], rows: [['a']] },
      ],
      ...NO_SERVICE_ACCOUNTS,
      restoreScope: async (_t: string, _sid: string, tables: ScopeDumpTable[]) => ({ tables: tables.length }),
      deleteScope: async (_input: { scopeId: string }) => {},
    } as unknown as VerticalClient;
    const dapp = createControlPlaneApi({
      host,
      authenticate: UNSAFE_devPlatformActorAuth(),
      verticals: { 'acme/prev-q': fakeVertical },
      platformBaseDomains: ['global.substrat.run'],
    });
    const path = `/verticals/${encodeURIComponent('acme/prev-q')}/previews`;
    const dj = (p: string, method: string, body?: unknown) =>
      dapp.request(p, { method, headers: auth, body: body === undefined ? undefined : JSON.stringify(body) });

    // Before the fix this POST 400'd on the scope slug `acme/prev-q--pr-9`; now it forks cleanly.
    const created = await dj(path, 'POST', { tag: 'pr-9', versionId: id });
    expect(created.status).toBe(201);
    const c = (await created.json()) as { scopeId: string; hostname: string };
    expect(c.hostname).toBe('prev-q-acme--pr-9.global.substrat.run');
    // The preview scope carries the BARE-label slug, and delete's reap-match agrees with it.
    const row = (await (await dj(`/tenants/${t1}/scopes/${c.scopeId}`, 'GET')).json()) as { slug: string };
    expect(row.slug).toBe('prev-q--pr-9');
    const del = await dj(`${path}/pr-9`, 'DELETE');
    expect(((await del.json()) as { deleted: string | null }).deleted).toBe(c.scopeId);
  });

  it("provisions a clean-room (empty, source-less) preview — a vertical's first environment (#509 (b))", async () => {
    // A brand-new vertical with NO prod scope. A fork has nothing to copy; `empty:true`
    // provisions an EMPTY scope instead, so the first environment can be a throwaway preview.
    await host.admin.registerVertical(staff, {
      slug: 'cleanroom', name: 'Clean Room', source: 'cli', ownerTenant: t1,
    });
    const vId = ulid();
    await host.admin.publishVersion(staff, {
      id: vId, verticalSlug: 'cleanroom', version: '1.0.0',
      manifestDigest: 'm', permissionDigest: 'p', migrationDigest: 'g', deploymentRef: null,
    });
    // private (owned, unlisted) → self-admits, so the version binds. Configure the platform
    // suffixes the SAME way production does — the bare apex FIRST, then the jurisdiction
    // domain — since that ordering is exactly what stranded clean-room previews: taking
    // `platformBaseDomains[0]` minted on the certless `*.substrat.run` instead of the
    // wildcard-backed `*.global.substrat.run`. A single-entry list masked the bug.
    const capp = createControlPlaneApi({
      host, authenticate: UNSAFE_devPlatformActorAuth(), platformBaseDomains: ['substrat.run', 'global.substrat.run'],
    });
    const cj = (p: string, method: string, body?: unknown) =>
      capp.request(p, { method, headers: auth, body: body === undefined ? undefined : JSON.stringify(body) });

    // With no source scope, the URL follows the tenant-app convention `<vertical>-<tenant>`.
    const tSlug = ((await (await cj(`/tenants/${t1}`, 'GET')).json()) as { slug: string }).slug;

    const res = await cj('/verticals/cleanroom/previews', 'POST', { tag: 'pr-1', versionId: vId, empty: true });
    expect(res.status).toBe(201);
    const created = (await res.json()) as { scopeId: string; hostname: string; reused: boolean };
    expect(created.reused).toBe(false);
    // The jurisdiction segment MUST be present — this is the regression guard: the wildcard
    // DNS/cert lives on `*.global.substrat.run`, so a hostname without `.global.` never resolves.
    expect(created.hostname).toBe(`cleanroom-${tSlug}--pr-1.global.substrat.run`);

    const row = (await (await cj(`/tenants/${t1}/scopes/${created.scopeId}`, 'GET')).json()) as {
      kind: string; forkedFrom: string | null; verticalVersionId: string; expiresAt: string | null;
    };
    expect(row.kind).toBe('preview');
    expect(row.forkedFrom).toBeNull(); // NOT a fork — the clean-room distinction the reaper now handles
    expect(row.verticalVersionId).toBe(vId);
    expect(row.expiresAt).toBeTruthy();

    // It deletes like any preview — deleteSnapshot now accepts a non-fork preview scope.
    const del = await cj('/verticals/cleanroom/previews/pr-1', 'DELETE');
    expect(((await del.json()) as { deleted: string | null }).deleted).toBe(created.scopeId);

    // TEST names its own hostname domain, and the preview is minted under it: under the base domain
    // instead, the name belongs to production's router, which answers it 404.
    const tapp = createControlPlaneApi({
      host, authenticate: UNSAFE_devPlatformActorAuth(), platformBaseDomains: ['substrat.run'],
      platformHostnameDomain: 'test.substrat.run',
    });
    const inTest = await tapp.request('/verticals/cleanroom/previews', {
      method: 'POST', headers: auth, body: JSON.stringify({ tag: 'pr-3', versionId: vId, empty: true }),
    });
    expect(((await inTest.json()) as { hostname: string }).hostname).toBe(`cleanroom-${tSlug}--pr-3.global.test.substrat.run`);

    // `empty` and a sourceScopeId are mutually exclusive — the request is refused, not guessed.
    const bad = await cj('/verticals/cleanroom/previews', 'POST', {
      tag: 'pr-2', versionId: vId, empty: true, sourceScopeId: scopeId.parse(ulid()),
    });
    expect(bad.status).toBe(400);
  });

  it('holds a deployment that shares the zone to its own hostname domain (#4245)', async () => {
    const vId = ulid();
    const own = tenantId.parse(ulid());
    await host.admin.createTenant(staff, { id: own, slug: `zone-${own.toLowerCase()}`, name: 'Z' });
    await host.admin.registerVertical(staff, { slug: 'shared-zone', name: 'Z', source: 'cli', ownerTenant: own });
    await host.admin.publishVersion(staff, {
      id: vId, verticalSlug: 'shared-zone', version: '1.0.0',
      manifestDigest: 'm', permissionDigest: 'p', migrationDigest: 'g', deploymentRef: null,
    });
    const prod = scopeId.parse(ulid());
    await host.provisionScope(staff, { tenantId: own, scopeId: prod, vertical: 'shared-zone' });
    await host.admin.activateScope(staff, own, prod);
    await host.admin.bindScopeVersion(staff, own, prod, vId);
    const app = createControlPlaneApi({
      host, authenticate: UNSAFE_devPlatformActorAuth(), platformBaseDomains: ['substrat.run'],
      platformHostnameDomain: 'test.substrat.run',
      verticals: { 'shared-zone': {
        ...NO_SERVICE_ACCOUNTS,
        exportScope: async () => [{ name: 't', ddl: 'CREATE TABLE t(id TEXT)', columns: ['id'], rows: [] }],
        restoreScope: async () => ({ tables: 1 }),
      } as unknown as VerticalClient },
    });
    const post = (path: string, body: unknown) => app.request(path, { method: 'POST', headers: auth, body: JSON.stringify(body) });
    const bind = (hostname: string) => post('/hostnames', { hostname, tenantId: own, scopeId: prod, surface: 'app', region: null, canonical: false });

    const refused = await bind('zone-acme.global.substrat.run');
    expect(refused.status).toBe(422);
    expect(await refused.text()).toContain('<label>.global.test.substrat.run');
    expect(await host.admin.listHostnames(staff, { scopeId: prod })).toEqual([]);

    // A name bound before such binds were refused: a fork takes its label, under the domain that is answered here.
    await host.admin.bindHostname(staff, {
      hostname: 'zone-old.global.substrat.run', tenantId: own, scopeId: prod, surface: 'app', region: null, canonical: true,
    });
    const fork = await post('/verticals/shared-zone/previews', { tag: 'pr-1', versionId: vId });
    expect(fork.status, await fork.clone().text()).toBe(201);
    expect(((await fork.json()) as { hostname: string }).hostname).toBe('zone-old--pr-1.global.test.substrat.run');

    for (const hostname of ['zone-new.global.test.substrat.run', 'zone-custom.example.com']) expect((await bind(hostname)).status).toBe(201);
  });

  // -- the governed pull (preview-and-snapshots.md §6/§8) --------------------

  it('exports a scope masked by default; ?full=true is the break-glass', async () => {
    const sE = scopeId.parse(ulid());
    await host.provisionScope(staff, { tenantId: t1, scopeId: sE });
    await host.admin.activateScope(staff, t1, sE);

    const masked = await req(`/tenants/${t1}/scopes/${sE}/export`);
    expect(masked.status).toBe(200);
    const dump = (await masked.json()) as { masked: boolean; tables: { name: string }[]; scopeId: string };
    expect(dump.masked).toBe(true);
    expect(dump.scopeId).toBe(sE);
    // The spine came along — the dump is the whole scope.
    expect(dump.tables.some((t) => t.name === '_substrat_migrations')).toBe(true);

    const full = await req(`/tenants/${t1}/scopes/${sE}/export?full=true`);
    expect(((await full.json()) as { masked: boolean }).masked).toBe(false);
  });

  it('a full export carries bytes and restores them; a masked one hands none of them over', async () => {
    const sB = scopeId.parse(ulid());
    await host.provisionScope(staff, { tenantId: t1, scopeId: sB });
    await host.admin.activateScope(staff, t1, sB);
    const rowsNow = async () => (await host.admin.exportScope(staff, t1, sB)).tables.find((t) => t.name === 'files')?.rows.map(([id, body]) => [id, new Uint8Array(body as ArrayBuffer)]);
    const dump = await host.admin.exportScope(staff, t1, sB);
    // With its objects, as a current build exports it, so the restore has nothing to refuse it for.
    const files = { name: 'files', ddl: 'CREATE TABLE files (id TEXT, body)', columns: ['id', 'body'], objects: [], objectKinds: ['index', 'trigger', 'view'], rows: [['a', new Uint8Array([0, 255])]] };
    await host.restoreScope(staff, t1, sB, { ...dump, tables: [...dump.tables, files] });
    const exported = async (query: string) => (await (await req(`/tenants/${t1}/scopes/${sB}/export${query}`)).json()) as { tables: { name: string; rows: unknown }[] };
    const rowsOf = (d: { tables: { name: string; rows: unknown }[] }) => d.tables.find((t) => t.name === 'files')!.rows;
    const full = await exported('?full=true');
    expect(rowsOf(full)).toEqual({ tagged: [['a', { $bytes: 'AP8=' }]] });
    expect(rowsOf(await exported(''))).toEqual({ tagged: [['a', { $bytes: '' }]] });

    await host.restoreScope(staff, t1, sB, dump);
    expect(await rowsNow()).toBeUndefined();
    expect((await json(`/tenants/${t1}/scopes/${sB}/restore`, 'POST', full)).status).toBe(200);
    expect(await rowsNow()).toEqual([['a', new Uint8Array([0, 255])]]);
  });

  it('restores a full dump into an existing scope; unknown scope 404s', async () => {
    const sR = scopeId.parse(ulid());
    await host.provisionScope(staff, { tenantId: t1, scopeId: sR });
    await host.admin.activateScope(staff, t1, sR);
    // A FULL export round-trips (the masked default deliberately does not — masked
    // rows restored would silently replace real data with redactions).
    const dump = (await (await req(`/tenants/${t1}/scopes/${sR}/export?full=true`)).json()) as {
      tenantId: string; scopeId: string; capturedAt: string; tables: unknown[]; masked: boolean;
    };
    const res = await json(`/tenants/${t1}/scopes/${sR}/restore`, 'POST', {
      tenantId: dump.tenantId, scopeId: dump.scopeId, capturedAt: dump.capturedAt, tables: dump.tables,
    });
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ restored: sR, tables: dump.tables.length });

    const missing = await json(`/tenants/${t1}/scopes/${scopeId.parse(ulid())}/restore`, 'POST', {
      tenantId: t1, scopeId: sR, capturedAt: dump.capturedAt, tables: [],
    });
    expect(missing.status).toBe(404);
  });

  it('masks PII columns and JSON payload keys in a delegated export', async () => {
    const sM = scopeId.parse(ulid());
    await host.provisionScope(staff, { tenantId: t1, scopeId: sM, vertical: 'demo-vert' });
    await host.admin.activateScope(staff, t1, sM);

    const customerRows = [['c1', 'anna@example.com', 'Anna Ek', 7]];
    const outboxRows = [['e1', JSON.stringify({ customerEmail: 'anna@example.com', total: '120.00' })]];
    const fakeVertical = {
      exportScope: async () => [
        { name: 'customers', ddl: 'CREATE TABLE customers (id TEXT, email TEXT, name TEXT, visits INTEGER)', columns: ['id', 'email', 'name', 'visits'], rows: customerRows },
        { name: '_substrat_outbox', ddl: 'CREATE TABLE _substrat_outbox (id TEXT, payload TEXT)', columns: ['id', 'payload'], rows: outboxRows },
      ],
    } as unknown as VerticalClient;
    const delegated = createControlPlaneApi({
      host,
      authenticate: UNSAFE_devPlatformActorAuth(),
      verticals: { 'demo-vert': fakeVertical },
    });

    const res = await delegated.request(`/tenants/${t1}/scopes/${sM}/export`, { headers: auth });
    expect(res.status).toBe(200);
    const dump = (await res.json()) as { masked: boolean; tables: { name: string; rows: unknown[][] }[] };
    expect(dump.masked).toBe(true);
    const customers = dump.tables.find((t) => t.name === 'customers')!;
    const [id, email, name, visits] = customers.rows[0]! as [string, string, string, number];
    // Ids and counts untouched — they are what keep the copy debuggable and joinable.
    expect(id).toBe('c1');
    expect(visits).toBe(7);
    // #1034: PII is PSEUDONYMIZED, not blanked — a plausible value of the same kind,
    // at a reserved domain, and never the original.
    expect(email).not.toBe('anna@example.com');
    expect(email).toMatch(/^[^@\s]+@example\.(com|org|net|edu)$/);
    expect(name).not.toBe('Anna Ek');
    expect(name).toMatch(/^\S+ \S+$/);
    // The fat event payload keeps its SHAPE, and the customer reads the SAME there as
    // in their own row — the property that keeps timelines and joins lining up.
    const outbox = dump.tables.find((t) => t.name === '_substrat_outbox')!;
    expect(JSON.parse(outbox.rows[0]![1] as string)).toEqual({
      customerEmail: email,
      total: '120.00',
    });

    // Break-glass: full fidelity, verbatim.
    const full = await delegated.request(`/tenants/${t1}/scopes/${sM}/export?full=true`, { headers: auth });
    const fullDump = (await full.json()) as { masked: boolean; tables: { name: string; rows: unknown[][] }[] };
    expect(fullDump.masked).toBe(false);
    expect(fullDump.tables.find((t) => t.name === 'customers')!.rows).toEqual(customerRows);
  });

  it("exports read an app's scope in pages, never whole", async () => {
    const t = tenantId.parse(ulid());
    await host.admin.createTenant(staff, { id: t, slug: `paged-export-${ulid().toLowerCase()}`, name: 'Paged Export Co' });
    const s = scopeId.parse(ulid());
    await host.provisionScope(staff, { tenantId: t, scopeId: s, vertical: 'demo-vert' });
    await host.admin.activateScope(staff, t, s);
    const jobs = { name: 'jobs', ddl: 'CREATE TABLE jobs (title TEXT)', columns: ['title'] };
    const paged = {
      exportScope: async () => { throw new Error('the whole scope was asked for'); },
      exportScopePage: async (_s: string, cursor: string | null) => ({
        tables: [{ ...jobs, rows: [[cursor === null ? 'first' : 'second']] }],
        next: cursor === null ? 'p2' : null, loadStamp: null, revision: 'r0',
      }),
    } as unknown as VerticalClient;
    const delegated = createControlPlaneApi({ host, authenticate: UNSAFE_devPlatformActorAuth(), verticals: { 'demo-vert': paged } });
    const read = async (path: string) => (await delegated.request(path, { headers: auth })).json();
    const whole = { ...jobs, rows: [['first'], ['second']] };
    expect(await read(`/tenants/${t}/scopes/${s}/export?full=true`)).toMatchObject({ tables: [whole] });
    expect(await read(`/tenants/${t}/export?full=true`)).toMatchObject({ data: [{ tables: [whole] }] });
  });

  it('refuses to export a jurisdiction-pinned scope (K-32)', async () => {
    const sJ = scopeId.parse(ulid());
    await host.provisionScope(staff, { tenantId: t1, scopeId: sJ, jurisdiction: 'eu' });
    await host.admin.activateScope(staff, t1, sJ);
    const res = await req(`/tenants/${t1}/scopes/${sJ}/export`);
    expect(res.status).toBe(403);
    expect(((await res.json()) as { error: string }).error).toMatch(/jurisdiction/);
  });

  /**
   * #36 — the WHOLE tenant, exported: GDPR Art. 20 portability and the escrow handover.
   *
   * The properties worth pinning are the ones that make it an honest artifact rather
   * than a JSON blob: it carries the tenant's own vocabulary (not raw tables), it masks
   * both halves by the same rule, it does not silently drop what it cannot carry, and
   * the scope data it does carry can actually be loaded back.
   */
  describe('tenant export (#36)', () => {
    /** A tenant with the full spread: orgs, members, roles, entitlements, identities. */
    async function populatedTenant(slug: string) {
      const t = tenantId.parse(ulid());
      await host.admin.createTenant(staff, { id: t, slug, name: `${slug} AB` });
      const org = orgId.parse(ulid());
      await host.admin.createOrg(staff, { id: org, tenantId: t, slug: 'main', name: 'Main Office' });
      const principal = principalId.parse(ulid());
      await host.admin.addMember(staff, t, principal, org);
      await host.admin.defineRole(staff, t, {
        key: 'site-manager',
        permissions: [permissionKey.parse('workorder:read')],
        source: 'vertical',
      });
      await host.admin.grantEntitlement(staff, t, 'workorder');
      // A pool must declare its topology before anything may link into it (K-23), and a
      // tenant-bound one is the shape a hosted vertical actually runs.
      const provider = `oidc:https://auth.${slug}.example.com`;
      await host.admin.registerIdentityPool(staff, {
        provider,
        topology: 'tenant-bound',
        tenantId: t,
      });
      await host.admin.linkIdentity(staff, {
        provider,
        externalId: 'anna@example.com',
        principal,
        tenantId: t,
      });
      const s = scopeId.parse(ulid());
      await host.provisionScope(staff, { tenantId: t, scopeId: s, vertical: 'demo-vert', slug: 'hq' });
      await host.admin.activateScope(staff, t, s);
      return { t, s, org, principal };
    }

    /** A vertical holding real rows, so the scope-data half is not an empty placeholder. */
    const rows = [['c1', 'anna@example.com', 'Anna Ek', 7]];
    const verticalWithData = {
      exportScope: async (): Promise<ScopeDumpTable[]> => [
        {
          name: 'customers',
          ddl: 'CREATE TABLE customers (id TEXT, email TEXT, name TEXT, visits INTEGER)',
          columns: ['id', 'email', 'name', 'visits'],
          rows,
        },
      ],
    } as unknown as VerticalClient;

    it('carries the tenant in the platform\'s own vocabulary, masked by default', async () => {
      const { t } = await populatedTenant('export-co');
      const api = createControlPlaneApi({
        host,
        authenticate: UNSAFE_devPlatformActorAuth(),
        verticals: { 'demo-vert': verticalWithData },
      });

      const res = await api.request(`/tenants/${t}/export`, { headers: auth });
      expect(res.status).toBe(200);
      const out = (await res.json()) as {
        masked: boolean;
        tenant: { name: string; slug: string };
        scopes: unknown[];
        orgs: { name: string }[];
        members: unknown[];
        roles: { key: string }[];
        entitlements: { entitlementKey: string }[];
        identityLinks: { externalId: string; provider: string }[];
        adminLog: unknown[] | null;
        data: { tables: { name: string; rows: unknown[][] }[] }[];
      };

      // Every part of the tenant is present, as records rather than as SQLite tables —
      // a reader who does not know the schema can still read this file.
      expect(out.masked).toBe(true);
      expect(out.scopes).toHaveLength(1);
      expect(out.orgs).toHaveLength(1);
      expect(out.members).toHaveLength(1);
      expect(out.roles.map((r) => r.key)).toContain('site-manager');
      expect(out.entitlements.map((e) => e.entitlementKey)).toContain('workorder');
      expect(out.identityLinks).toHaveLength(1);

      // Masking covers BOTH halves by the same rule. The directory half: the tenant's
      // display name and the identity link's external id (which is an email here).
      expect(out.tenant.name).not.toBe('export-co AB');
      expect(out.orgs[0]!.name).not.toBe('Main Office');
      expect(out.identityLinks[0]!.externalId).not.toBe('anna@example.com');
      expect(out.identityLinks[0]!.externalId).toMatch(/^[^@\s]+@example\.(com|org|net|edu)$/);
      // ...while the ids that make the file intelligible survive.
      expect(out.tenant.slug).toBe('export-co');
      expect(out.identityLinks[0]!.provider).toBe('oidc:https://auth.export-co.example.com');
      // And the scope-data half, by the same sweep AND the same generator the per-scope
      // pull uses — so `anna@example.com` reads identically in the directory half and in
      // the scope's own table (#1034).
      const customerRow = out.data[0]!.tables.find((x) => x.name === 'customers')!.rows[0]!;
      expect(customerRow[0]).toBe('c1');
      expect(customerRow[3]).toBe(7);
      expect(customerRow[1]).toBe(out.identityLinks[0]!.externalId);
      expect(customerRow[2]).not.toBe('Anna Ek');

      // The admin log is the platform's record of STAFF action, not the customer's
      // data — absent unless asked for.
      expect(out.adminLog).toBeNull();
    });

    it('?full=true is the break-glass: real values, and the audit history', async () => {
      const { t } = await populatedTenant('escrow-co');
      const api = createControlPlaneApi({
        host,
        authenticate: UNSAFE_devPlatformActorAuth(),
        verticals: { 'demo-vert': verticalWithData },
      });

      const res = await api.request(`/tenants/${t}/export?full=true`, { headers: auth });
      const out = (await res.json()) as {
        masked: boolean;
        tenant: { name: string };
        identityLinks: { externalId: string }[];
        adminLog: { action: string }[] | null;
        data: { tables: { name: string; rows: unknown[][] }[] }[];
      };
      expect(out.masked).toBe(false);
      expect(out.tenant.name).toBe('escrow-co AB');
      expect(out.identityLinks[0]!.externalId).toBe('anna@example.com');
      expect(out.data[0]!.tables.find((x) => x.name === 'customers')!.rows).toEqual(rows);
      // The history an escrow or a dispute needs — this tenant's entries only.
      expect(out.adminLog).not.toBeNull();
      expect(out.adminLog!.map((e) => e.action)).toContain('createTenant');
    });

    it('keeps a reaped scope\'s record but carries no data for it', async () => {
      const { t, s } = await populatedTenant('reaped-export-co');
      // A second scope that gets reaped: its storage is gone, its row is a tombstone.
      const sGone = scopeId.parse(ulid());
      await host.provisionScope(staff, { tenantId: t, scopeId: sGone, slug: 'old' });
      await host.admin.activateScope(staff, t, sGone);
      await host.admin.archiveScope(staff, t, sGone);
      await host.admin.reapScope(staff, t, sGone);

      const api = createControlPlaneApi({ host, authenticate: UNSAFE_devPlatformActorAuth() });
      const out = (await (await api.request(`/tenants/${t}/export`, { headers: auth })).json()) as {
        scopes: { id: string; status: string }[];
        data: { scopeId: string }[];
      };
      // The tombstone is part of the tenant's history, so the RECORD is exported...
      expect(out.scopes.map((x) => x.id).sort()).toEqual([s, sGone].sort());
      expect(out.scopes.find((x) => x.id === sGone)!.status).toBe('reaped');
      // ...but there is no storage left to read, so no data claims to be its data.
      expect(out.data.map((d) => d.scopeId)).toEqual([s]);
    });

    it('names the stores it does NOT contain, rather than looking complete', async () => {
      const { t } = await populatedTenant('stores-co');
      // On the host, not `admin`: minting a store is a provisioning act (#301).
      await host.provisionTenantStore(staff, { tenantId: t, vertical: 'demo-vert', binding: 'DB' });
      const api = createControlPlaneApi({ host, authenticate: UNSAFE_devPlatformActorAuth() });
      const out = (await (await api.request(`/tenants/${t}/export`, { headers: auth })).json()) as {
        stores: { kind: string; binding: string; ref: string }[];
      };
      // Inventory, not contents: the bytes live in D1/R2 and are not in this file. An
      // export that omitted the ledger entirely would read as "this is everything".
      expect(out.stores).toEqual([
        expect.objectContaining({ kind: 'relational', binding: 'DB', vertical: 'demo-vert' }),
      ]);
    });

    it('refuses the whole export when ANY scope is jurisdiction-pinned (K-32)', async () => {
      const { t } = await populatedTenant('eu-export-co');
      const sEu = scopeId.parse(ulid());
      await host.provisionScope(staff, { tenantId: t, scopeId: sEu, jurisdiction: 'eu' });
      await host.admin.activateScope(staff, t, sEu);

      const api = createControlPlaneApi({ host, authenticate: UNSAFE_devPlatformActorAuth() });
      const res = await api.request(`/tenants/${t}/export`, { headers: auth });
      // Refused as a UNIT: a partial export that does not announce itself as partial is
      // worse than a refusal, because it looks like the whole tenant.
      expect(res.status).toBe(403);
      expect(((await res.json()) as { error: string }).error).toMatch(/jurisdiction|eu/);
    });

    it('404s an unknown tenant', async () => {
      const res = await req(`/tenants/${tenantId.parse(ulid())}/export`);
      expect(res.status).toBe(404);
    });

    it('round-trips: a full export\'s scope data loads back into a fresh scope', async () => {
      // #36's acceptance criterion, cashed in: the portability claim is only worth
      // something if the file can be read back. The directory half maps onto documented
      // admin calls; the scope half is a `scopeDump`, so it reloads verbatim.
      const { t, s } = await populatedTenant('roundtrip-co');
      const stub = await host.getScope(principalId.parse(ulid()), t, s).catch(() => null);
      void stub; // the scope's own tables are the adapter's; the dump is what matters here

      const api = createControlPlaneApi({ host, authenticate: UNSAFE_devPlatformActorAuth() });
      const out = (await (await api.request(`/tenants/${t}/export?full=true`, { headers: auth })).json()) as {
        data: { scopeId: string; tenantId: string; capturedAt: string; tables: ScopeDumpTable[] }[];
      };
      const dump = out.data.find((d) => d.scopeId === s)!;

      const copy = scopeId.parse(ulid());
      await host.importScope(staff, { tenantId: t, scopeId: copy, vertical: 'demo-vert' }, dump);

      // The copy holds what the export said it held — same tables, same row counts — but for
      // the one row every copy adds: where it came from (#1686, #2005).
      const src = (await host.admin.listScopeTables(staff, t, s))
        .map((x) => (x.name === '_substrat_copy_origin' ? `${x.name}:1` : `${x.name}:${x.rowCount}`))
        .sort();
      const dst = (await host.admin.listScopeTables(staff, t, copy))
        .map((x) => `${x.name}:${x.rowCount}`)
        .sort();
      expect(dst).toEqual(src);
    });
  });

  it('walks the lifecycle and maps an illegal transition to 409', async () => {
    const suspended = await json(`/tenants/${t1}/scopes/${s1}/suspend`, 'POST');
    expect(await suspended.json()).toMatchObject({ status: 'suspended' });

    // Only legal transitions exist; the graph is enforced below the seam.
    const illegal = await json(`/tenants/${t1}/scopes/${s1}/unarchive`, 'POST');
    expect(illegal.status).toBe(409);
    expect((await illegal.json()).error).toMatch(/illegal scope transition/);

    const archived = await json(`/tenants/${t1}/scopes/${s1}/archive`, 'POST');
    expect(await archived.json()).toMatchObject({ status: 'archived' });

    const restored = await json(`/tenants/${t1}/scopes/${s1}/unarchive`, 'POST');
    expect(await restored.json()).toMatchObject({ status: 'active' });
  });

  it('reap: refuses a non-archived scope (409), then wipes via the vertical and keeps the tombstone (§4.4)', async () => {
    // A dedicated tenant so this test's archive/reap entries do not perturb the shared
    // admin-log counts other tests assert on t1.
    const tR = tenantId.parse(ulid());
    await host.admin.createTenant(staff, { id: tR, slug: 'reap-co', name: 'Reap Co' });
    const sR = scopeId.parse(ulid());
    await host.provisionScope(staff, { tenantId: tR, scopeId: sR, vertical: 'demo-vert' });
    await host.admin.activateScope(staff, tR, sR);

    const deletes: string[] = [];
    const fakeVertical = {
      deleteScope: async (input: { scopeId: string }) => {
        deletes.push(input.scopeId);
      },
    } as unknown as VerticalClient;
    const delegated = createControlPlaneApi({
      host,
      authenticate: UNSAFE_devPlatformActorAuth(),
      verticals: { 'demo-vert': fakeVertical },
    });
    const djson = (path: string, method: string) =>
      delegated.request(path, { method, headers: auth });

    // Active scope refused BEFORE any delegation — the vertical is never asked to wipe it.
    const early = await djson(`/tenants/${tR}/scopes/${sR}/reap`, 'POST');
    expect(early.status).toBe(409);
    expect((await early.json()).error).toMatch(/not archived/);
    expect(deletes).toEqual([]);

    // A scope that still resolves a hostname is refused too — and, like the archived-only
    // gate, BEFORE any delegation, so the vertical never wipes a scope that is still online.
    // This is the regression the incident exposed: a console archive does not release
    // hostnames, so reap must fence on them itself rather than assume the release.
    await host.admin.bindHostname(staff, {
      hostname: 'reap-me.example.com',
      tenantId: tR,
      scopeId: sR,
      surface: 'app',
      region: null,
      canonical: true,
    });
    await host.admin.archiveScope(staff, tR, sR);
    const stillBound = await djson(`/tenants/${tR}/scopes/${sR}/reap`, 'POST');
    expect(stillBound.status).toBe(409);
    expect((await stillBound.json()).error).toMatch(/still resolves hostname 'reap-me\.example\.com'/);
    expect(deletes).toEqual([]); // the wipe never reached the vertical

    // Unbind (the visible, reversible step) and only then does reap go through: the storage
    // wipe reaches the vertical, and the directory row SURVIVES here as a `reaped` tombstone.
    await host.admin.unbindHostname(staff, 'reap-me.example.com');
    const reaped = await delegated.request(`/tenants/${tR}/scopes/${sR}/reap`, { method: 'POST', headers: auth, body: JSON.stringify({ backup: false }) });
    expect(reaped.status).toBe(200);
    expect(await reaped.json()).toMatchObject({ status: 'reaped' });
    expect(deletes).toEqual([sR]);
    // The tombstone is still resolvable (200, not the fork-delete's 404).
    expect((await delegated.request(`/tenants/${tR}/scopes/${sR}`, { headers: auth })).status).toBe(200);
  });

  /**
   * #493 — a reap wipes a scope's storage irreversibly, so the recoverable copy is a
   * property of the ROUTE, not of the operator remembering. What these pin is the
   * ordering (copy durable BEFORE any byte is wiped) and the refusals that keep it
   * honest: an asked-for backup with nowhere to go must stop the reap, not skip the copy.
   */
  describe('backup before reap (#493)', () => {
    /** The R2 store over a fake bucket, recording each committed backup into a shared ordering log. */
    function fakeStore(order: string[], opts: { fail?: boolean } = {}) {
      const { bucket } = fakeBucket(100, opts.fail ? { failOn: () => true } : {});
      const r2 = createR2BackupStore(bucket);
      const committed: ScopeBackup[] = [];
      const store: ScopeBackupStore = {
        ...r2,
        begin: (input) => {
          const writer = r2.begin(input);
          return {
            ...writer,
            commit: async (at) => {
              const backup = await writer.commit(at);
              committed.push(backup);
              order.push(`backup:${backup.scopeId}`);
              return backup;
            },
          };
        },
      };
      return { store, committed };
    }

    /** A vertical holding one table of real rows, recording its wipe into the same log. */
    function fakeVerticalFor(order: string[]) {
      return {
        exportScope: async (): Promise<ScopeDumpTable[]> => [
          {
            name: 'customers',
            ddl: 'CREATE TABLE customers (id TEXT, email TEXT)',
            columns: ['id', 'email'],
            rows: [['c1', 'anna@example.com']],
          },
        ],
        deleteScope: async (input: { scopeId: string }) => {
          order.push(`wipe:${input.scopeId}`);
        },
      } as unknown as VerticalClient;
    }

    /** An archived, unbound scope — the one state a reap is legal from. */
    async function archivedScope(slug: string) {
      const t = tenantId.parse(ulid());
      await host.admin.createTenant(staff, { id: t, slug, name: slug });
      const s = scopeId.parse(ulid());
      await host.provisionScope(staff, { tenantId: t, scopeId: s, vertical: 'demo-vert' });
      await host.admin.activateScope(staff, t, s);
      await host.admin.archiveScope(staff, t, s);
      return { t, s };
    }

    it('stores a full dump BEFORE the wipe, names it in the response and on the admin log, and serves it back', async () => {
      const order: string[] = [];
      const { store, committed } = fakeStore(order);
      const { t, s } = await archivedScope('backup-co');
      const journal: ScopeDumpTable = {
        name: '_substrat_platform_requests',
        ddl: 'CREATE TABLE _substrat_platform_requests (id TEXT, kind TEXT, payload TEXT)',
        columns: ['id', 'kind', 'payload'],
        rows: [['i1', 'send-email', '{"to":"ada@example.com","text":"s3cr3t"}']],
      };
      const api = createControlPlaneApi({
        host,
        authenticate: UNSAFE_devPlatformActorAuth(),
        verticals: {
          'demo-vert': {
            ...fakeVerticalFor(order),
            exportScope: async () => [...(await fakeVerticalFor(order).exportScope({} as never)), journal],
          } as unknown as VerticalClient,
        },
        scopeBackups: store,
      });

      const res = await api.request(`/tenants/${t}/scopes/${s}/reap`, {
        method: 'POST',
        headers: auth,
        body: JSON.stringify({ backup: true }),
      });
      expect(res.status).toBe(200);
      const body = (await res.json()) as { status: string; backup: ScopeBackup };
      expect(body.status).toBe('reaped');

      // THE property: the copy was durable before the bytes went. A wipe-then-backup
      // ordering would still produce a stored object — of an already-emptied scope.
      expect(order).toEqual([`backup:${s}`, `wipe:${s}`]);

      // Full fidelity, not the export route's masked default: a masked copy restores a
      // structurally-valid but factually wrong scope, which is not a backup.
      expect(body.backup).toMatchObject({ tenantId: t, scopeId: s, vertical: 'demo-vert', tables: 2 });
      const stored = await (await store.get({ tenantId: t, scopeId: s, capturedAt: body.backup.capturedAt }))!.entry(0);
      expect(stored.tables.find((x) => x.name === 'customers')!.rows[0]).toEqual(['c1', 'anna@example.com']);

      // The admin log answers "was there a copy, and where" from the reap entry itself.
      const log = await host.admin.auditLog(staff, { tenantId: t, limit: 50 });
      const entry = log.find((e) => e.action === 'reapScope')!;
      expect((entry.after as { backupRef?: string }).backupRef).toBe(
        `/tenants/${t}/scopes/${s}/backups/${body.backup.capturedAt}/restore`,
      );

      // Readable AFTER the reap — the directory row survives as a tombstone, and the
      // copy is what makes the wipe survivable rather than merely recorded.
      const listed = await api.request(`/tenants/${t}/scopes/${s}/backups`, { headers: auth });
      expect(await listed.json()).toHaveLength(1);
      const fetched = await api.request(
        `/tenants/${t}/scopes/${s}/backups/${body.backup.capturedAt}`,
        { headers: auth },
      );
      expect(fetched.status).toBe(200);
      const served = await fetched.text();
      expect(JSON.parse(served) as ScopeDump).toMatchObject({ tenantId: t, scopeId: s });
      // The stored copy is whole, for a restore. A person who reads it is shown no mail's text.
      expect(JSON.stringify(stored)).toContain('s3cr3t');
      expect(served).not.toContain('s3cr3t');
    });

    it("reaps a parent's children first, backing up every one before the first wipe (#2995)", async () => {
      const order: string[] = [];
      const { store } = fakeStore(order);
      const dir = mkdtempSync(join(tmpdir(), 'cp-reap-children-'));
      const typed = new SqliteScopeHost({
        dir,
        permissions: { modules: [], scopeTypes: [{ name: 'home', modules: [], children: ['record'] }, { name: 'record', modules: [] }] },
      });
      try {
        const t = tenantId.parse(ulid());
        await typed.admin.createTenant(staff, { id: t, slug: 'family-co', name: 'Family Co' });
        const parent = scopeId.parse(ulid());
        const child = scopeId.parse(ulid());
        await typed.provisionScope(staff, { tenantId: t, scopeId: parent, vertical: 'demo-vert' });
        await typed.admin.activateScope(staff, t, parent);
        await typed.provisionScope(staff, { tenantId: t, scopeId: child, vertical: 'demo-vert', scopeType: 'record', parentScopeId: parent });
        await typed.admin.activateScope(staff, t, child);
        await typed.admin.archiveScope(staff, t, parent);
        const api = createControlPlaneApi({
          host: typed,
          authenticate: UNSAFE_devPlatformActorAuth(),
          verticals: { 'demo-vert': fakeVerticalFor(order) },
          scopeBackups: store,
        });
        const res = await api.request(`/tenants/${t}/scopes/${parent}/reap`, { method: 'POST', headers: auth, body: JSON.stringify({ backup: true }) });
        expect(res.status).toBe(200);
        expect(await res.json()).toMatchObject({ status: 'reaped', children: [{ scopeId: child, backup: { scopeId: child } }] });
        expect(order).toEqual([`backup:${child}`, `backup:${parent}`, `wipe:${child}`, `wipe:${parent}`]);
        expect((await typed.admin.getScopeRecord(staff, t, child))?.status).toBe('reaped');
      } finally {
        await typed.close();
        rmSync(dir, { recursive: true, force: true });
      }
    });

    it('refuses the reap when a backup is asked for and no store is configured — the scope survives', async () => {
      const order: string[] = [];
      const { t, s } = await archivedScope('no-store-co');
      // No `scopeBackups`: the misconfigured-platform case. Silently reaping here is
      // exactly the failure mode the explicit ask exists to prevent.
      const api = createControlPlaneApi({
        host,
        authenticate: UNSAFE_devPlatformActorAuth(),
        verticals: { 'demo-vert': fakeVerticalFor(order) },
      });

      const res = await api.request(`/tenants/${t}/scopes/${s}/reap`, {
        method: 'POST',
        headers: auth,
        body: JSON.stringify({ backup: true }),
      });
      expect(res.status).toBe(501);
      expect((await res.json()).error).toMatch(/no backup target configured/);
      expect(order).toEqual([]); // the wipe never reached the vertical
      expect((await host.admin.getScopeRecord(staff, t, s))!.status).toBe('archived');
    });

    it('aborts the reap when the store throws — a wipe never outruns a failed copy', async () => {
      const order: string[] = [];
      const { store } = fakeStore(order, { fail: true });
      const { t, s } = await archivedScope('store-down-co');
      const api = createControlPlaneApi({
        host,
        authenticate: UNSAFE_devPlatformActorAuth(),
        verticals: { 'demo-vert': fakeVerticalFor(order) },
        scopeBackups: store,
      });

      const res = await api.request(`/tenants/${t}/scopes/${s}/reap`, {
        method: 'POST',
        headers: auth,
        body: JSON.stringify({ backup: true }),
      });
      // 502 with the store's own detail, not a bare 500: "the bucket is down" and "the
      // reap broke" are different facts, and only one of them leaves data intact (#321).
      expect(res.status).toBe(502);
      const err = (await res.json()) as { error: string; detail: string };
      expect(err.error).toMatch(/the scope was NOT reaped/);
      expect(err.detail).toMatch(/bucket unavailable/);
      expect(order).toEqual([]);
      expect((await host.admin.getScopeRecord(staff, t, s))!.status).toBe('archived');
    });

    it('backup:false is the explicit unrecoverable wipe; omitting it asks for a copy, which a plane with no store refuses', async () => {
      const order: string[] = [];
      const { store, committed } = fakeStore(order);
      const { t, s } = await archivedScope('opt-out-co');
      const api = createControlPlaneApi({
        host,
        authenticate: UNSAFE_devPlatformActorAuth(),
        verticals: { 'demo-vert': fakeVerticalFor(order) },
        scopeBackups: store,
      });

      const res = await api.request(`/tenants/${t}/scopes/${s}/reap`, {
        method: 'POST',
        headers: auth,
        body: JSON.stringify({ backup: false }),
      });
      expect(res.status).toBe(200);
      expect(await res.json()).toMatchObject({ status: 'reaped', backup: null });
      expect(order).toEqual([`wipe:${s}`]);
      expect(committed).toHaveLength(0);

      // A bare POST with no body asks for a copy, and a platform with no store cannot take one: it
      // refuses, the scope stays archived, and `backup: false` is what reaps there.
      const bare = await archivedScope('legacy-caller-co');
      const noStore = createControlPlaneApi({
        host,
        authenticate: UNSAFE_devPlatformActorAuth(),
        verticals: { 'demo-vert': fakeVerticalFor(order) },
      });
      const legacy = await noStore.request(`/tenants/${bare.t}/scopes/${bare.s}/reap`, {
        method: 'POST',
        headers: auth,
      });
      expect(legacy.status).toBe(501);
      expect(await legacy.json()).toMatchObject({ reason: 'backup_failed' });
      expect((await host.admin.getScopeRecord(staff, bare.t, bare.s))?.status).toBe('archived');
      const explicit = await noStore.request(`/tenants/${bare.t}/scopes/${bare.s}/reap`, {
        method: 'POST',
        headers: auth,
        body: JSON.stringify({ backup: false }),
      });
      expect(explicit.status).toBe(200);
      expect(await explicit.json()).toMatchObject({ status: 'reaped', backup: null });
    });

    it('refuses to back up a jurisdiction-pinned scope rather than move its data to the global store (K-32)', async () => {
      const order: string[] = [];
      const { store } = fakeStore(order);
      const t = tenantId.parse(ulid());
      await host.admin.createTenant(staff, { id: t, slug: 'eu-pinned-co', name: 'EU Pinned Co' });
      const s = scopeId.parse(ulid());
      await host.provisionScope(staff, { tenantId: t, scopeId: s, vertical: 'demo-vert', jurisdiction: 'eu' });
      await host.admin.activateScope(staff, t, s);
      await host.admin.archiveScope(staff, t, s);
      const api = createControlPlaneApi({
        host,
        authenticate: UNSAFE_devPlatformActorAuth(),
        verticals: { 'demo-vert': fakeVerticalFor(order) },
        scopeBackups: store,
      });

      const res = await api.request(`/tenants/${t}/scopes/${s}/reap`, {
        method: 'POST',
        headers: auth,
        body: JSON.stringify({ backup: true }),
      });
      expect(res.status).toBe(409);
      expect((await res.json()).error).toMatch(/pinned to 'eu'.*out of that jurisdiction/s);
      // Refusing the BACKUP refuses the REAP: we do not wipe what we may not copy.
      expect(order).toEqual([]);
      expect((await host.admin.getScopeRecord(staff, t, s))!.status).toBe('archived');
    });

    it('tenant reap takes NO backup by default (§4.8 is an erasure path), and one per scope when asked', async () => {
      const order: string[] = [];
      const { store, committed } = fakeStore(order);

      // Default: erasure. Writing the customer's data to a bucket the reap does not
      // clear would defeat the Art. 17 request the teardown may exist to satisfy.
      const erase = tenantId.parse(ulid());
      await host.admin.createTenant(staff, { id: erase, slug: 'erase-co', name: 'Erase Co' });
      const sE = scopeId.parse(ulid());
      await host.provisionScope(staff, { tenantId: erase, scopeId: sE, vertical: 'demo-vert' });
      await host.admin.activateScope(staff, erase, sE);
      await host.admin.setTenantStatus(staff, erase, 'deleting');
      const api = createControlPlaneApi({
        host,
        authenticate: UNSAFE_devPlatformActorAuth(),
        verticals: { 'demo-vert': fakeVerticalFor(order) },
        scopeBackups: store,
      });
      const erased = await api.request(`/tenants/${erase}/reap`, { method: 'POST', headers: auth });
      expect(erased.status).toBe(200);
      expect(order).toEqual([`wipe:${sE}`]);
      expect(committed).toHaveLength(0);

      // Opt in: retiring a tenant, not erasing one.
      const keep = tenantId.parse(ulid());
      await host.admin.createTenant(staff, { id: keep, slug: 'retire-co', name: 'Retire Co' });
      const sK = scopeId.parse(ulid());
      await host.provisionScope(staff, { tenantId: keep, scopeId: sK, vertical: 'demo-vert' });
      await host.admin.activateScope(staff, keep, sK);
      await host.admin.setTenantStatus(staff, keep, 'deleting');
      const retired = await api.request(`/tenants/${keep}/reap`, {
        method: 'POST',
        headers: auth,
        body: JSON.stringify({ backup: true }),
      });
      expect(retired.status).toBe(200);
      expect(order.slice(1)).toEqual([`backup:${sK}`, `wipe:${sK}`]);
      expect(committed).toHaveLength(1);
    });
  });

  /**
   * #40 — the directory's own backup/restore routes. The scope backups above protect one
   * customer; these protect the map that makes every customer addressable, and unlike a
   * scope the directory has no point-in-time recovery to fall back on.
   *
   * What these pin is the surface an operator meets in an emergency: what is held, how a
   * copy is taken by hand, and the guard that stands between a legitimate recovery and a
   * replayed restore that would roll a working platform backwards.
   */
  describe('directory backups (#40)', () => {
    /** The R2 directory store over a fake bucket. */
    const fakeDirectoryStore = () => ({ store: createR2DirectoryBackupStore(fakeBucket().bucket) });

    it('takes a copy on demand, lists it, and serves the dump back as a restore source', async () => {
      const { store } = fakeDirectoryStore();
      const api = createControlPlaneApi({
        host,
        authenticate: UNSAFE_devPlatformActorAuth(),
        directoryBackups: store,
      });

      const taken = await api.request('/directory/backups', { method: 'POST', headers: auth });
      expect(taken.status).toBe(201);
      const meta = (await taken.json()) as { capturedAt: string; tables: number };
      expect(meta.tables).toBeGreaterThan(0);

      const listed = await api.request('/directory/backups', { headers: auth });
      expect(await listed.json()).toHaveLength(1);

      // The dump itself — real directory tables, not a stub.
      const dumped = await api.request(`/directory/backups/${meta.capturedAt}`, { headers: auth });
      const dump = (await dumped.json()) as DirectoryDump;
      expect(dump.tables.map((t) => t.name)).toContain('tenants');

      // A copy that does not exist is a 404, not an empty dump that would restore an
      // empty platform.
      const missing = await api.request('/directory/backups/2020-01-01T00:00:00.000Z', { headers: auth });
      expect(missing.status).toBe(404);
    });

    it('says whether the last copy by reference was whole, which copy that is, and what is filed against the read (#3389)', async () => {
      const { store } = fakeDirectoryStore();
      const api = createControlPlaneApi({ host, authenticate: UNSAFE_devPlatformActorAuth(), directoryBackups: store, directoryBackupByReference: 'on' });
      const read = async () => (await (await api.request('/directory/backups/reference', { headers: auth })).json()) as DirectoryCopyReferenceReadout;
      const table = { name: 'tenants', ddl: 'CREATE TABLE tenants (id TEXT)', columns: ['id'], rows: [['t1']] };
      const big = { name: 'verticals', ddl: 'CREATE TABLE verticals (slug TEXT)', columns: ['slug'], rows: [['todo'], ['ticket0'], ['manyfold']] };
      const put = async (capturedAt: string, reference?: DirectoryCopyReferenceSummary, tables = [table]) => {
        const w = store.begin({ capturedAt });
        await w.put(0, tables);
        await w.commit({ entries: 1, tables: tables.length, ...(reference ? { reference } : {}) });
      };
      const size = (t: typeof table) => new TextEncoder().encode(JSON.stringify(t)).length;

      expect(await read()).toMatchObject({ mode: 'on', verdict: 'none', lastByReference: null, newestCapturedAt: null });

      // A copy stored not whole: the note never tells a person to turn the switch off.
      await put('2026-12-25T00:00:00.000Z', { whole: false, problems: ['tenants lost 1 row(s)'], tables: [{ table: 'tenants', kind: 'append-only', expected: 2, read: 1 }] });
      const notWhole = await read();
      expect(notWhole.verdict).toBe('not-whole');
      expect(notWhole.note).toContain('Leave the switch as it is and report the copy');
      expect(notWhole.note).not.toMatch(/switch off/);
      await put('2026-12-26T00:00:00.000Z', { whole: true, problems: [], tables: [{ table: 'tenants', kind: 'append-only', expected: 1, read: 1 }] });
      expect(await read()).toMatchObject({ verdict: 'whole', lastByReference: { capturedAt: '2026-12-26T00:00:00.000Z', whole: true, bookmark: false } });
      // The note claims only what was checked: a log table with no count was not, one with a count was.
      const sweep = { table: '_substrat_sweep_runs', kind: 'log' as const, expected: 9, read: 8 };
      await put('2026-12-26T01:00:00.000Z', { whole: true, problems: [], tables: [sweep] });
      expect((await read()).note).toContain('was not checked');
      await put('2026-12-26T02:00:00.000Z', { whole: true, problems: [], tables: [{ ...sweep, left: 2 }] });
      const counted = await read();
      expect(counted.note).toContain('at least 2 row(s) had left them meanwhile');
      expect(counted.note).not.toMatch(/not checked|every row it should/);
      await store.delete({ capturedAt: '2026-12-26T01:00:00.000Z' });
      await store.delete({ capturedAt: '2026-12-26T02:00:00.000Z' });
      // The copy's own count of each table, and how it was read.
      expect((await read()).newestSizes).toEqual({
        capturedAt: '2026-12-26T00:00:00.000Z',
        tables: [{ table: 'tenants', rows: 1, bytes: size(table), read: 'reference' }],
      });

      // A newer copy taken the old way: the last by reference is older, and the fault says why.
      await put('2026-12-27T00:00:00.000Z', undefined, [table, big]);
      await host.admin.recordOpsFailure({ actor: staff, operation: 'directory.backup.reference', stage: 'refused', message: 'directory copy of 2026-12-27 (by reference): refused' });
      const after = await read();
      expect(after).toMatchObject({ verdict: 'newest-not-by-reference', newestCapturedAt: '2026-12-27T00:00:00.000Z' });
      // The newest copy's sizes, largest first, every table from the snapshot.
      expect(after.newestSizes).toEqual({
        capturedAt: '2026-12-27T00:00:00.000Z',
        tables: [
          { table: 'verticals', rows: 3, bytes: size(big), read: 'snapshot' },
          { table: 'tenants', rows: 1, bytes: size(table), read: 'snapshot' },
        ],
      });
      expect(after.faults).toEqual([expect.objectContaining({ cause: 'refused', message: expect.stringContaining('refused') })]);

      // Not bound: the same 501 as the list, never an answer that reads like "nothing held".
      const bare = createControlPlaneApi({ host, authenticate: UNSAFE_devPlatformActorAuth() });
      expect((await bare.request('/directory/backups/reference', { headers: auth })).status).toBe(501);
    });

    it('refuses a restore onto a directory that still has tenants, unless overwrite is explicit', async () => {
      const { store } = fakeDirectoryStore();
      const api = createControlPlaneApi({
        host,
        authenticate: UNSAFE_devPlatformActorAuth(),
        directoryBackups: store,
      });
      const taken = await api.request('/directory/backups', { method: 'POST', headers: auth });
      const { capturedAt } = (await taken.json()) as { capturedAt: string };

      // A tenant that did not exist when the copy was taken — this is what a replayed
      // restore would silently destroy, and it is created here rather than inherited so
      // the guard is tested against a directory this test knows the shape of.
      const later = tenantId.parse(ulid());
      await host.admin.createTenant(staff, { id: later, slug: 'post-backup-co', name: 'Post Backup Co' });

      // The dangerous case: a well-formed restore replayed against a control plane that
      // has already recovered.
      const refused = await api.request('/directory/restore', {
        method: 'POST',
        headers: auth,
        body: JSON.stringify({ capturedAt }),
      });
      expect(refused.status).toBe(409);
      expect(await refused.text()).toContain('overwrite=true');

      // Said out loud, it proceeds — and the platform is still readable afterwards.
      const done = await api.request('/directory/restore', {
        method: 'POST',
        headers: auth,
        body: JSON.stringify({ capturedAt, overwrite: true }),
      });
      expect(done.status).toBe(200);
      // #3494: the store and the host both page, so the copy was restored a page at a time.
      expect(await done.json()).toMatchObject({ capturedAt, pages: expect.any(Number) });
      // A restore REPLACES: what was created after the copy is gone, and the platform
      // still answers through the directory it just rewrote.
      expect(await host.admin.getTenant(staff, later)).toBeUndefined();
      const tenants = await api.request('/tenants', { headers: auth });
      expect(tenants.status).toBe(200);

      // Audited in the log it just replaced — the entry after a restored history is the
      // restore itself, which is what makes the seam legible rather than silent.
      const log = await host.admin.auditLog(staff, { action: 'restoreDirectory' });
      expect(log).toHaveLength(1);
      expect(log[0]!.after).toMatchObject({ capturedAt, paged: true });
    });

    it('answers 501 with no store bound — loudly unconfigured, never an empty list', async () => {
      const api = createControlPlaneApi({ host, authenticate: UNSAFE_devPlatformActorAuth() });
      for (const [path, method] of [
        ['/directory/backups', 'GET'],
        ['/directory/backups', 'POST'],
        ['/directory/backups/2026-08-06T00:00:00.000Z', 'GET'],
        ['/directory/restore', 'POST'],
      ] as const) {
        const res = await api.request(path, { method, headers: auth, ...(method === 'POST' ? { body: '{}' } : {}) });
        // An empty list would read as "backups run, there just are none" — the exact
        // false belief a DR surface must not be able to create.
        expect(res.status).toBe(501);
      }
    });
  });

  it('tenant reap: refuses a non-deleting tenant (409), then reaps every scope via the vertical and keeps the tombstone (§4.8)', async () => {
    const tR = tenantId.parse(ulid());
    await host.admin.createTenant(staff, { id: tR, slug: 'tenant-reap-co', name: 'Tenant Reap Co' });
    // Two scopes in different states: an active one (must be archived first) and an
    // already-archived one. Both must have their storage wiped through the vertical.
    const sActive = scopeId.parse(ulid());
    const sArch = scopeId.parse(ulid());
    await host.provisionScope(staff, { tenantId: tR, scopeId: sActive, vertical: 'demo-vert' });
    await host.admin.activateScope(staff, tR, sActive);
    await host.provisionScope(staff, { tenantId: tR, scopeId: sArch, vertical: 'demo-vert' });
    await host.admin.activateScope(staff, tR, sArch);
    await host.admin.archiveScope(staff, tR, sArch);
    // The active scope still resolves a hostname — tenant teardown must force PAST the
    // per-scope bound-hostname guard (releasing every name is the point of a tenant reap),
    // unlike the interactive per-scope route above which the same binding would block.
    await host.admin.bindHostname(staff, {
      hostname: 'tenant-reap-me.example.com',
      tenantId: tR,
      scopeId: sActive,
      surface: 'app',
      region: null,
      canonical: true,
    });

    const deletes: string[] = [];
    const fakeVertical = {
      deleteScope: async (input: { scopeId: string }) => {
        deletes.push(input.scopeId);
      },
    } as unknown as VerticalClient;
    const delegated = createControlPlaneApi({
      host,
      authenticate: UNSAFE_devPlatformActorAuth(),
      verticals: { 'demo-vert': fakeVertical },
    });
    const djson = (path: string, method: string) => delegated.request(path, { method, headers: auth });

    // An active tenant is refused BEFORE any scope is touched — reap only follows delete.
    const early = await djson(`/tenants/${tR}/reap`, 'POST');
    expect(early.status).toBe(409);
    expect((await early.json()).error).toMatch(/not deleting/);
    expect(deletes).toEqual([]);

    // Mark for deletion, then reap now: every scope's storage is wiped through the
    // vertical and the tenant lands as a `reaped` tombstone.
    await host.admin.setTenantStatus(staff, tR, 'deleting');
    const reaped = await djson(`/tenants/${tR}/reap`, 'POST');
    expect(reaped.status).toBe(200);
    expect(await reaped.json()).toMatchObject({ status: 'reaped' });
    // Both scopes were wiped through the vertical (active one archived first, en route).
    expect(deletes.sort()).toEqual([sActive, sArch].sort());
    // Both scope rows are `reaped` tombstones…
    expect((await host.admin.getScopeRecord(staff, tR, sActive))!.status).toBe('reaped');
    expect((await host.admin.getScopeRecord(staff, tR, sArch))!.status).toBe('reaped');
    // …the name the active scope held is released, not left `active` on a tombstone…
    expect(await host.admin.listHostnames(staff, { tenantId: tR })).toEqual([]);
    // …the tenant row survives as a tombstone (resolvable, status reaped)…
    expect((await host.admin.getTenant(staff, tR))!.status).toBe('reaped');
    // …and a second reap is refused (terminal).
    expect((await djson(`/tenants/${tR}/reap`, 'POST')).status).toBe(409);
  });

  // -- roles (§4.5) ----------------------------------------------------------

  it('lists roles and filters by tenant and source', async () => {
    await host.admin.defineRole(platformActorId.parse(ulid()), t1, {
      key: 'site-manager',
      permissions: [permissionKey.parse('workorder:read')],
      source: 'vertical',
    });
    const roles = (await (await req(`/roles?tenantId=${t1}`)).json()).entries;
    expect(roles).toHaveLength(1);
    expect(roles[0]).toMatchObject({ tenantId: t1, key: 'site-manager', source: 'vertical' });

    // An unknown source returns nothing rather than 400 — the console filters
    // over sources it has seen, and a typo is an empty list, not an error.
    expect((await (await req('/roles?source=nope')).json()).entries).toEqual([]);
  });

  it('exposes no route that writes a role', async () => {
    // defineRole stays off the wire: creating a role is a permission change, and
    // the permission diff is a human checkpoint.
    expect((await json('/roles', 'POST', { key: 'x', permissions: ['a:b'], source: 'vertical' })).status).toBe(404);
  });

  // -- the admin log (§4.4/§4.5) --------------------------------------------

  it('returns the admin log newest-first with a continuation cursor', async () => {
    const res = await req(`/admin-log?tenantId=${t1}&order=desc&limit=2`);
    const { entries, nextCursor } = await res.json();
    expect(entries).toHaveLength(2);
    expect(nextCursor).toBe(entries[1].id);
    // Newest first: ULID order is chronological.
    expect(entries[0].id > entries[1].id).toBe(true);

    // The cursor carries the page forward with no client-side assembly.
    const page2 = await (await req(`/admin-log?tenantId=${t1}&order=desc&limit=2&cursor=${nextCursor}`)).json();
    expect(page2.entries[0].id < nextCursor).toBe(true);
  });

  it('filters the admin log by action and scope', async () => {
    // Narrowed to the lifecycle tests' scope: a preview reap archives its fork too (#1704),
    // so the tenant as a whole holds more archive rows than the two made here.
    const { entries } = await (
      await req(`/admin-log?tenantId=${t1}&scopeId=${s1}&action=suspendScope&action=archiveScope`)
    ).json();
    expect(entries.length).toBe(2);
    expect(entries.every((e: { action: string }) => ['suspendScope', 'archiveScope'].includes(e.action))).toBe(true);
    // Lifecycle rows carry the scope's vertical — the target, stamped host-side.
    expect(entries.every((e: { vertical: string }) => e.vertical === 'housing')).toBe(true);

    const byScope = await (await req(`/admin-log?scopeId=${s1}`)).json();
    expect(byScope.entries.every((e: { scopeId: string }) => e.scopeId === s1)).toBe(true);
  });

  it("narrows the admin log to one app: what was installed of it and when (K-68 3f)", async () => {
    const { entries } = await (await req(`/admin-log?scopeId=${s1}&vertical=housing&action=provisionScope`)).json();
    expect(entries.map((e: { action: string; vertical: string }) => [e.action, e.vertical])).toEqual([['provisionScope', 'housing']]);
    expect((await (await req(`/admin-log?scopeId=${s1}&vertical=not-housing`)).json()).entries).toEqual([]);
  });

  it('rejects an unknown action filter at the boundary', async () => {
    expect((await req('/admin-log?action=deleteEverything')).status).toBe(400);
  });

  it('returns a null cursor on an empty page', async () => {
    const { entries, nextCursor } = await (
      await req(`/admin-log?tenantId=${tenantId.parse(ulid())}`)
    ).json();
    expect(entries).toEqual([]);
    expect(nextCursor).toBeNull();
  });

  // -- the hostname map (§4.7, K-26) -----------------------------------------

  it('binds a hostname, which does not serve until it is activated', async () => {
    const created = await json('/hostnames', 'POST', {
      hostname: 'ACME.Example.com',
      tenantId: t1,
      scopeId: s1,
      surface: 'app',
      canonical: true,
    });
    expect(created.status).toBe(201);
    const body = await created.json();
    // Normalized at the schema: DNS is case-insensitive, so the map is too.
    expect(body.hostname).toBe('acme.example.com');
    expect(body.status).toBe('pending');
    expect(await host.admin.resolveHostname('acme.example.com')).toBeUndefined();

    const activated = await json('/hostnames/acme.example.com/status', 'PATCH', { status: 'active' });
    expect(activated.status).toBe(200);
    expect((await activated.json()).status).toBe('active');
    expect(await host.admin.resolveHostname('acme.example.com')).toMatchObject({ scopeId: s1 });
  });

  it('lists hostnames, filtered by scope', async () => {
    const all = (await (await req('/hostnames')).json()).entries;
    expect(all.map((h: { hostname: string }) => h.hostname)).toContain('acme.example.com');
    const forScope = (await (await req(`/hostnames?scopeId=${s1}`)).json()).entries;
    expect(forScope.every((h: { scopeId: string }) => h.scopeId === s1)).toBe(true);
  });

  it('records a failure reason rather than losing it', async () => {
    await json('/hostnames', 'POST', {
      hostname: 'broken.example.com',
      tenantId: t1,
      scopeId: s1,
      surface: 'app',
    });
    await json('/hostnames/broken.example.com/status', 'PATCH', {
      status: 'failed',
      note: 'DNS validation timed out',
    });
    const rows = (await (await req(`/hostnames?scopeId=${s1}`)).json()).entries;
    const row = rows.find((h: { hostname: string }) => h.hostname === 'broken.example.com');
    expect(row.status).toBe('failed');
    expect(row.statusNote).toContain('DNS validation');
  });

  it('refuses to move a hostname to another scope over HTTP', async () => {
    const res = await json('/hostnames', 'POST', {
      hostname: 'acme.example.com',
      tenantId: t2,
      scopeId: scopeId.parse(ulid()),
      surface: 'app',
    });
    expect(res.status).toBeGreaterThanOrEqual(400);
  });

  it('rejects a malformed binding at the boundary', async () => {
    expect((await json('/hostnames', 'POST', { hostname: '', tenantId: t1, scopeId: s1, surface: 'app' })).status).toBe(400);
    expect((await json('/hostnames', 'POST', { hostname: 'x.example.com', tenantId: 'nope', scopeId: s1, surface: 'app' })).status).toBe(400);
    expect((await json('/hostnames/acme.example.com/status', 'PATCH', { status: 'sideways' })).status).toBe(400);
  });

  it('audits the staff writes, and does not offer resolveHostname at all', async () => {
    const { entries } = await (await req('/admin-log?action=bindHostname')).json();
    expect(entries.length).toBeGreaterThan(0);
    // The router's per-request read is not a staff action and has no route here
    // (K-24). A 404 rather than a resolution is the point.
    expect((await req('/hostnames/acme.example.com/resolve')).status).toBe(404);
  });

  // -- instances (K-31) -------------------------------------------------------

  /** The row every caller of the route writes first: recorded, `provisioning`, of the app it names. */
  const recordedScope = async (vertical: string) => {
    const scope = scopeId.parse(ulid());
    await host.provisionScope(staff, { tenantId: t1, scopeId: scope, vertical });
    return scope;
  };

  it('501s for a vertical with no deployment bound, rather than pretending', async () => {
    // A control plane that silently does nothing is worse than one that says it
    // cannot: the caller would believe an instance exists.
    const res = await json('/verticals/ghost/instances', 'POST', {
      tenantId: t1,
      scopeId: await recordedScope('ghost'),
      owner: ulid(),
      slug: 'acme',
      name: 'Acme AB',
    });
    expect(res.status).toBe(501);
  });

  it('calls the vertical, presenting the platform secret', async () => {
    let seen: Request | undefined;
    const vertical = new VerticalClient({
      platformSecret: 'shhh',
      fetch: (async (url: string, init: RequestInit) => {
        seen = new Request(url, init);
        return new Response(
          JSON.stringify({ tenantId: t1, scopeId: s1, owner: '01JZ00000000000000000000OW' }),
          { status: 201, headers: { 'content-type': 'application/json' } },
        );
      }) as unknown as typeof fetch,
    });
    const withVertical = createControlPlaneApi({
      host,
      authenticate: UNSAFE_devPlatformActorAuth(),
      verticals: { fsm: vertical },
    });

    const res = await withVertical.request('/verticals/fsm/instances', {
      method: 'POST',
      headers: auth,
      body: JSON.stringify({
        tenantId: t1,
        scopeId: await recordedScope('fsm'),
        owner: '01JZ00000000000000000000OW',
        slug: 'acme',
        name: 'Acme AB',
      }),
    });

    expect(res.status).toBe(201);
    expect(seen?.headers.get('x-substrat-platform')).toBe('shhh');
    expect(new URL(seen!.url).pathname).toBe('/internal/provision');
  });

  it('#3723: passes an install\'s ownerEmail to the vertical and answers its reservation back', async () => {
    let sent: Record<string, unknown> | undefined;
    const vertical = new VerticalClient({
      platformSecret: 'shhh',
      fetch: (async (_url: string, init: RequestInit) => {
        sent = JSON.parse(String(init.body)) as Record<string, unknown>;
        return new Response(
          JSON.stringify({ tenantId: t1, scopeId: s1, owner: '01JZ00000000000000000000OW', ownerAddressReserved: true }),
          { status: 201, headers: { 'content-type': 'application/json' } },
        );
      }) as unknown as typeof fetch,
    });
    const api = createControlPlaneApi({ host, authenticate: UNSAFE_devPlatformActorAuth(), verticals: { fsm: vertical } });
    const res = await api.request('/verticals/fsm/instances', {
      method: 'POST',
      headers: auth,
      body: JSON.stringify({
        tenantId: t1, scopeId: await recordedScope('fsm'), owner: '01JZ00000000000000000000OW', slug: 'acme', name: 'Acme AB',
        ownerEmail: 'installer@acme.com',
      }),
    });
    expect(res.status).toBe(201);
    expect(sent?.['ownerEmail']).toBe('installer@acme.com');
    expect(await res.json()).toMatchObject({ ownerAddressReserved: true });
  });

  it('falls through to resolveVertical for a pushed vertical (dispatch swap)', async () => {
    let seen: Request | undefined;
    let resolvedSlug: string | undefined;
    const pushed = new VerticalClient({
      platformSecret: 'shhh',
      fetch: (async (url: string, init: RequestInit) => {
        seen = new Request(url, init);
        return new Response(
          JSON.stringify({ tenantId: t1, scopeId: s1, owner: '01JZ00000000000000000000OW' }),
          { status: 201, headers: { 'content-type': 'application/json' } },
        );
      }) as unknown as typeof fetch,
    });
    const withResolver = createControlPlaneApi({
      host,
      authenticate: UNSAFE_devPlatformActorAuth(),
      // No static binding — only the dispatch resolver, as a deployed control plane has.
      resolveVertical: async (slug) => {
        resolvedSlug = slug;
        return slug === 'pushed' ? pushed : undefined;
      },
    });

    const res = await withResolver.request('/verticals/pushed/instances', {
      method: 'POST',
      headers: auth,
      body: JSON.stringify({
        tenantId: t1,
        scopeId: await recordedScope('pushed'),
        owner: '01JZ00000000000000000000OW',
        slug: 'acme',
        name: 'Acme AB',
      }),
    });

    expect(res.status).toBe(201);
    expect(resolvedSlug).toBe('pushed');
    expect(seen?.headers.get('x-substrat-platform')).toBe('shhh');
  });

  it('501s when neither a static binding nor resolveVertical yields a vertical', async () => {
    const withResolver = createControlPlaneApi({
      host,
      authenticate: UNSAFE_devPlatformActorAuth(),
      resolveVertical: async () => undefined,
    });
    const res = await withResolver.request('/verticals/ghost/instances', {
      method: 'POST',
      headers: auth,
      body: JSON.stringify({
        tenantId: t1,
        scopeId: await recordedScope('ghost'),
        owner: '01JZ00000000000000000000OW',
        slug: 'x',
        name: 'X',
      }),
    });
    expect(res.status).toBe(501);
  });

  it('surfaces a refusal from the vertical rather than swallowing it', async () => {
    // A 403 here means the secrets do not match — a deployment error someone must
    // see, not a transient failure to paper over.
    const vertical = new VerticalClient({
      platformSecret: 'wrong',
      fetch: (async () =>
        new Response(JSON.stringify({ error: 'not a platform call' }), {
          status: 403,
          headers: { 'content-type': 'application/json' },
        })) as unknown as typeof fetch,
    });
    const withVertical = createControlPlaneApi({
      host,
      authenticate: UNSAFE_devPlatformActorAuth(),
      verticals: { fsm: vertical },
    });

    const res = await withVertical.request('/verticals/fsm/instances', {
      method: 'POST',
      headers: auth,
      body: JSON.stringify({
        tenantId: t1,
        scopeId: await recordedScope('fsm'),
        owner: '01JZ00000000000000000000OW',
        slug: 'acme',
        name: 'Acme AB',
      }),
    });
    expect(res.status).toBe(403);
  });

  it('still requires an actor', async () => {
    const res = await app.request('/verticals/fsm/instances', {
      method: 'POST',
      body: JSON.stringify({ tenantId: t1, scopeId: s1, owner: 'x', slug: 'a', name: 'A' }),
    });
    expect(res.status).toBe(401);
  });

  // -- #424 case 2: transient vertical failures retry instead of one-shot failing ----

  const flakyVertical = (failures: number, failStatus = 503) => {
    let calls = 0;
    const vertical = new VerticalClient({
      platformSecret: 'shhh',
      fetch: (async () => {
        calls++;
        if (calls <= failures) {
          return new Response('script settings still propagating', { status: failStatus });
        }
        return new Response(
          JSON.stringify({ tenantId: t1, scopeId: s1, owner: '01JZ00000000000000000000OW' }),
          { status: 201, headers: { 'content-type': 'application/json' } },
        );
      }) as unknown as typeof fetch,
    });
    return { vertical, calls: () => calls };
  };

  const installBody = async () =>
    JSON.stringify({
      tenantId: t1,
      scopeId: await recordedScope('fsm'),
      owner: '01JZ00000000000000000000OW',
      slug: 'acme',
      name: 'Acme AB',
    });

  it('rides out a transient 5xx from the vertical: the retry converges to 201', async () => {
    // The binding-attach → script-settings propagation race: the vertical 503s once,
    // then succeeds. Idempotent at the far end (K-31), so the endpoint retries rather
    // than surfacing a one-shot failure the operator must manually re-run.
    const { vertical, calls } = flakyVertical(1);
    const api = createControlPlaneApi({
      host,
      authenticate: UNSAFE_devPlatformActorAuth(),
      verticals: { fsm: vertical },
      provisionRetryDelaysMs: [1, 1],
    });
    const res = await api.request('/verticals/fsm/instances', {
      method: 'POST',
      headers: auth,
      body: await installBody(),
    });
    expect(res.status).toBe(201);
    expect(calls()).toBe(2);
  });

  it('an honest refusal (4xx) is never retried — the real message surfaces immediately', async () => {
    const { vertical, calls } = flakyVertical(99, 403);
    const api = createControlPlaneApi({
      host,
      authenticate: UNSAFE_devPlatformActorAuth(),
      verticals: { fsm: vertical },
      provisionRetryDelaysMs: [1, 1],
    });
    const res = await api.request('/verticals/fsm/instances', {
      method: 'POST',
      headers: auth,
      body: await installBody(),
    });
    expect(res.status).toBe(403);
    expect(calls()).toBe(1);
  });

  it('exhausted retries surface the LAST error, verbatim body included', async () => {
    const { vertical, calls } = flakyVertical(99, 503);
    const api = createControlPlaneApi({
      host,
      authenticate: UNSAFE_devPlatformActorAuth(),
      verticals: { fsm: vertical },
      provisionRetryDelaysMs: [1],
    });
    const res = await api.request('/verticals/fsm/instances', {
      method: 'POST',
      headers: auth,
      body: await installBody(),
    });
    expect(res.status).toBe(503);
    expect(calls()).toBe(2);
    const body = (await res.json()) as { error: string };
    expect(body.error).toContain('script settings still propagating');
  });
});

/**
 * The vertical + version registry surface (#31; orchestration.md §5.6). Drives the
 * built HostAdmin methods over HTTP: register → publish (pending) → admit → promote
 * through the digest-diff checkpoint → bind a scope. The interesting property is that
 * the two human checkpoints fire at promotion, and a non-admitted version is unbindable.
 */
describe('control-plane API — vertical registry', () => {
  let dir: string;
  let host: SqliteScopeHost;
  let app: ReturnType<typeof createControlPlaneApi>;

  const staff = platformActorId.parse(ulid());
  const t1 = tenantId.parse(ulid());
  const sc = scopeId.parse(ulid());
  const auth = { [DEV_ACTOR_HEADER]: staff, 'content-type': 'application/json' };
  const json = (path: string, method: string, body?: unknown) =>
    app.request(path, { method, headers: auth, body: body === undefined ? undefined : JSON.stringify(body) });
  const get = (path: string) => app.request(path, { headers: auth });

  // Two versions of one vertical: v2 changes the permission surface, v1 does not.
  /** The digest a push stores; only a version carrying one can be admitted (D-84). */
  const PUSHED_BYTES = 'b'.repeat(64);
  const v1 = ulid();
  const v2 = ulid();
  const v3 = ulid();
  const version = (id: string, over: Record<string, unknown> = {}) => ({
    id,
    verticalSlug: 'fsm',
    version: id.toLowerCase(),
    manifestDigest: 'man-1',
    permissionDigest: 'perm-1',
    migrationDigest: 'mig-1',
    deploymentRef: null,
    ...over,
  });
  // #2339: v1 and v2 hold the same migration set, so the checkpoint between them is the
  // permission change alone. A version with no migrations differs from every other.
  const held = (id: string, over: Record<string, unknown> = {}) =>
    heldVersion(version(id, {
      manifestJson: JSON.stringify({
        version: id.toLowerCase(),
        entry: 'index.js',
        compatibilityDate: '2026-07-01',
        // The digest a promote compares is this registry's own, so the tag names a key in it.
        registry: {
          permissions: [{ key: `${over.permissionDigest ?? 'perm-1'}:read`, description: 'Read', declaredBy: ['fsm'] }],
          roles: [], entityGrants: [],
        },
        digests: { manifest: 'man-1', permission: over.permissionDigest ?? 'perm-1', migration: 'mig-1' },
      }),
      ...over,
    }));

  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), 'cp-reg-'));
    host = new SqliteScopeHost({ dir });
    app = createControlPlaneApi({ host, authenticate: UNSAFE_devPlatformActorAuth() });
    await json('/tenants', 'POST', { id: t1, slug: 'acme', name: 'Acme' });
    await json('/scopes', 'POST', { tenantId: t1, scopeId: sc, slug: 'main', vertical: 'fsm' });
  });

  afterAll(async () => {
    await host.close();
    rmSync(dir, { recursive: true, force: true });
  });

  it('registers a vertical and lists it', async () => {
    const res = await json('/verticals', 'POST', { slug: 'fsm', name: 'Field Service', source: 'builtin' });
    expect(res.status).toBe(201);
    expect(await res.json()).toMatchObject({ slug: 'fsm', name: 'Field Service', source: 'builtin' });
    expect((await (await get('/verticals')).json()).entries).toEqual([
      expect.objectContaining({ slug: 'fsm' }),
    ]);
  });

  it('publishes a version pending — a push is not a deploy; a JSON publish carries no bytes, so nobody admits it (D-84)', async () => {
    const v0 = ulid();
    const res = await json('/verticals/fsm/versions', 'POST', await held(v0));
    expect(res.status).toBe(201);
    expect(await res.json()).toMatchObject({ id: v0, admission: 'pending', deploymentRef: null });
    expect(await (await json(`/verticals/fsm/versions/${v0}/admit`, 'POST')).json()).toMatchObject({ code: 'conflict', reason: BUNDLE_NOT_ADMITTED_REASON });
    // v1 stands in for a push: the same row, with the digest the control plane takes of the bytes it receives.
    await host.admin.publishVersion(staff, { ...(await held(v1)), bundleDigest: PUSHED_BYTES });
    expect(await host.admin.getVersion(staff, v1, 'fsm')).toMatchObject({ id: v1, admission: 'pending' });
  });

  it('refuses a version whose body slug contradicts the path', async () => {
    const res = await json('/verticals/other/versions', 'POST', version(ulid()));
    expect(res.status).toBe(400);
  });

  it("publishes a deployment ref only in the form derived for that app and version", async () => {
    await host.admin.registerVertical(staff, { slug: 'pubref', name: 'Pub Ref', source: 'cli', ownerTenant: null });
    const pub = (id: string, over: Record<string, unknown>) => json('/verticals/pubref/versions', 'POST', version(id, { verticalSlug: 'pubref', ...over }));
    const own = ulid();
    expect((await pub(own, { deploymentRef: `pubref-${own.toLowerCase()}` })).status).toBe(201);
    const id = ulid();
    for (const [what, over] of [
      ["another app's name", { deploymentRef: `other-${id.toLowerCase()}` }],
      ["another version's name", { deploymentRef: `pubref-${own.toLowerCase()}` }],
      ['a name with no version', { deploymentRef: 'pubref' }],
      ['an id that is not a ULID', { id: 'v-1', deploymentRef: 'pubref-v-1' }],
    ] as const) {
      const res = await pub(id, over);
      expect(res.status, what).toBe(400);
      expect(await res.json(), what).toMatchObject({ code: 'validation_failed' });
    }
  });

  it("derives the ref from the app's resolved slug: under a workspace pin, the bare path names '<workspace>/<app>'", async () => {
    await host.admin.registerVertical(staff, { slug: 'acme/pinned', name: 'Pinned', source: 'cli', ownerTenant: t1 });
    const pinned = (id: string, deploymentRef: string) =>
      app.request('/verticals/pinned/versions', {
        method: 'POST', headers: { ...auth, 'x-substrat-tenant': 'acme' },
        body: JSON.stringify(version(id, { verticalSlug: 'pinned', deploymentRef })),
      });
    const id = ulid();
    // The name derived from the resolved slug is accepted; the bare path's own stem is not.
    expect((await pinned(id, `acme-pinned-${id.toLowerCase()}`)).status).toBe(201);
    const other = ulid();
    expect((await pinned(other, `pinned-${other.toLowerCase()}`)).status).toBe(400);
  });

  it("serves no version whose stored deployment ref is not the derived name: a preview over it is refused", async () => {
    // The host stores what it is given; serving judges the stored ref.
    await host.admin.registerVertical(staff, { slug: 'staleref', name: 'Stale Ref', source: 'cli', ownerTenant: t1 });
    const id = ulid();
    await host.admin.publishVersion(staff, { ...version(id, { verticalSlug: 'staleref' }), deploymentRef: `other-${ulid().toLowerCase()}` } as never);
    const papp = createControlPlaneApi({
      host, authenticate: UNSAFE_devPlatformActorAuth(), platformBaseDomains: ['substrat.run', 'global.substrat.run'],
    });
    const res = await papp.request('/verticals/staleref/previews', {
      method: 'POST', headers: auth, body: JSON.stringify({ tag: 'stale-ref', versionId: id, empty: true }),
    });
    expect(res.status).toBe(409);
    expect(JSON.stringify(await res.json())).toMatch(/deployment ref is not the name derived/);
  });

  it('refuses to publish under an unregistered vertical (404)', async () => {
    const res = await json('/verticals/ghost/versions', 'POST', version(ulid(), { verticalSlug: 'ghost' }));
    expect(res.status).toBe(404);
  });

  it('admits a version', async () => {
    const res = await json(`/verticals/fsm/versions/${v1}/admit`, 'POST');
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ id: v1, admission: 'admitted' });
  });

  it('promotes the first version to prod with no acknowledgement needed', async () => {
    // Nothing to diff against on a first promotion — the gate is about change.
    const res = await json('/verticals/fsm/channels/prod/promote', 'POST', { versionId: v1 });
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ channel: 'prod', versionId: v1 });
  });

  it('refuses a non-admitted version at both bind and promote', async () => {
    await host.admin.publishVersion(staff, { ...(await held(v2, { permissionDigest: 'perm-2' })), bundleDigest: PUSHED_BYTES });
    // v2 is still pending.
    const promote = await json('/verticals/fsm/channels/prod/promote', 'POST', { versionId: v2 });
    expect(promote.status).toBe(409);
    // The refusal is typed by the adapter (#113 phase 5), not recognised by its text: the body
    // is the same problem document the pattern row used to build — code, detail and the
    // deprecated `error` duplicate.
    expect(await promote.json()).toMatchObject({
      code: 'conflict',
      detail: `version ${v2} is pending, not admitted — it cannot be promoted`,
      error: `version ${v2} is pending, not admitted — it cannot be promoted`,
    });
    expect((await json(`/tenants/${t1}/scopes/${sc}/version`, 'POST', { versionId: v2 })).status).toBe(409);
  });

  it('answers reject-when-admitted and promote-through-another-vertical as 409 conflict (#113 phase 6)', async () => {
    // v1 is admitted. Rejecting it, and promoting it through a vertical that does not own it,
    // are typed `conflict` by the adapter — the same problem document the pattern rows built.
    const reject = await json(`/verticals/fsm/versions/${v1}/reject`, 'POST', { note: 'too late' });
    expect(reject.status).toBe(409);
    expect(await reject.json()).toMatchObject({
      code: 'conflict',
      detail: `version ${v1} is already admitted — it may be bound`,
      error: `version ${v1} is already admitted — it may be bound`,
    });

    const wrong = await json('/verticals/other/channels/prod/promote', 'POST', { versionId: v1 });
    expect(wrong.status).toBe(409);
    expect(await wrong.json()).toMatchObject({
      code: 'conflict',
      detail: `version ${v1} belongs to 'fsm'`,
      error: `version ${v1} belongs to 'fsm'`,
    });
  });

  it('fires the permission checkpoint: promotion refuses a changed digest without acknowledgement', async () => {
    await json(`/verticals/fsm/versions/${v2}/admit`, 'POST');
    // v2's permission digest differs from v1 (the current prod version) → refused.
    expect((await json('/verticals/fsm/channels/prod/promote', 'POST', { versionId: v2 })).status).toBe(409);
    const unbound = await json('/verticals/fsm/channels/prod/promote', 'POST', {
      versionId: v2,
      acknowledge: { permissionChange: true },
    });
    expect(unbound.status).toBe(412);
    expect(unbound.headers.get('content-type')).toContain('application/problem+json');
    expect(await unbound.json()).toMatchObject({
      code: 'precondition_failed',
      reason: 'promote_review_unbound',
      detail: 'Acknowledging a permission or migration change requires a review. Upgrade the Substrat CLI to version 0.45.0 or later, read the current promote review, and retry with --review.',
    });
    const reviewRead = await app.request(`/verticals/fsm/versions/${v2}/migrations?base=${v1}`, { headers: auth });
    const { review } = await reviewRead.json();
    const ok = await json('/verticals/fsm/channels/prod/promote', 'POST', {
      versionId: v2,
      acknowledge: { permissionChange: true, review },
    });
    expect(ok.status).toBe(200);
    expect(await ok.json()).toMatchObject({ channel: 'prod', versionId: v2 });
  });

  it('binds an admitted version to a scope', async () => {
    const res = await json(`/tenants/${t1}/scopes/${sc}/version`, 'POST', { versionId: v2 });
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ id: sc, verticalVersionId: v2 });
  });

  it('introspection resolves the scope’s BOUND version, not the prod channel (#220)', async () => {
    // `sc` is now bound to v2. A scope's data DO lives in the deployment of the version
    // it is bound to (each push is a separate WfP script + DO namespace) — so the Data
    // view must reach the BOUND-version deployment, keyed by `verticalVersionId`, and
    // must NOT fall through to the prod-channel resolver.
    const calls: string[] = [];
    const boundClient = {
      listScopeTables: async (s: string) => {
        calls.push(`bound:${s}`);
        return [{ name: 'widget', rowCount: 0, system: false }];
      },
    } as unknown as VerticalClient;
    const prodClient = {
      listScopeTables: async () => {
        calls.push('prod');
        return [];
      },
    } as unknown as VerticalClient;

    const delegated = createControlPlaneApi({
      host,
      authenticate: UNSAFE_devPlatformActorAuth(),
      resolveVertical: async () => prodClient, // prod-channel fallback — must NOT be used
      resolveVerticalVersion: async (slug, versionId) => {
        calls.push(`resolve:${slug}:${versionId}`);
        return boundClient;
      },
    });

    const res = await delegated.request(`/tenants/${t1}/scopes/${sc}/tables`, { headers: auth });
    expect(await res.json()).toEqual([{ name: 'widget', rowCount: 0, system: false }]);
    // The bound-version resolver was consulted with v2's id and its client used; the
    // prod-channel resolver was never called.
    expect(calls).toEqual([`resolve:fsm:${v2}`, `bound:${sc}`]);
  });

  it('rejects a fresh pending version, and admitting it afterward conflicts', async () => {
    await json('/verticals/fsm/versions', 'POST', version(v3));
    expect((await json(`/verticals/fsm/versions/${v3}/reject`, 'POST', { note: 'no' })).status).toBe(200);
    expect((await json(`/verticals/fsm/versions/${v3}/admit`, 'POST')).status).toBe(409);
  });

  // #1765: the route holds manifestJson to the parser every reader uses.
  describe('POST /verticals/:slug/versions — manifestJson at the boundary', () => {
    const post = (id: string, manifestJson: string | null | undefined) =>
      json('/verticals/fsm/versions', 'POST', version(id, manifestJson === undefined ? {} : { manifestJson }));

    it('refuses a manifest that is not JSON, and stores nothing', async () => {
      const id = ulid();
      const res = await post(id, '{not json');
      expect(res.status).toBe(400);
      expect(((await res.json()) as { error: string }).error).toMatch(/not valid JSON/);
      expect((await get(`/verticals/fsm/versions/${id}/registry`)).status).toBe(404);
    });

    it.each(['platformScopeFacet', 'platformBrokerFacet'])('refuses a manifest naming %s, which only a push records (scope-facets.md §7, §8)', async (key) => {
      const id = ulid();
      const res = await post(id, JSON.stringify({
        version: id.toLowerCase(), entry: 'index.js', compatibilityDate: '2026-07-01',
        digests: { manifest: 'm', permission: 'p', migration: 'g' }, [key]: false,
      }));
      expect(res.status).toBe(400);
      expect(((await res.json()) as { error: string }).error).toBe(
        `manifestJson is not a deploy manifest: ${key}: recorded by the control plane at push, never sent`,
      );
      expect((await get(`/verticals/fsm/versions/${id}/registry`)).status).toBe(404);
    });

    it('refuses JSON no reader could open, naming the field', async () => {
      const res = await post(ulid(), JSON.stringify({ version: 'x', compatibilityDate: '2026-07-01' }));
      expect(res.status).toBe(400);
      expect(((await res.json()) as { error: string }).error).toMatch(/entry/);
      // The next case along: JSON that is not an object at all.
      expect((await post(ulid(), '[]')).status).toBe(400);
      expect((await post(ulid(), '"a string"')).status).toBe(400);
    });

    it('accepts what the push path stores — a parsed deployManifest, re-serialized — and serves it back', async () => {
      const id = ulid();
      const parsed = deployManifest.parse({
        version: id.toLowerCase(),
        entry: 'index.js',
        compatibilityDate: '2026-07-01',
        registry: { permissions: [], roles: [], entityGrants: [] },
        digests: { manifest: 'm', permission: 'p', migration: 'g' },
      });
      const res = await post(id, JSON.stringify(parsed));
      expect(res.status).toBe(201);
      expect((await get(`/verticals/fsm/versions/${id}/registry`)).status).toBe(200);
    });

    it('verifies pushed registry keys against module declarations before storing a version (#2446)', async () => {
      const declared = [
        { key: 'fsm:job-read', description: 'Read a job' },
        { key: 'fsm:job-run', description: 'Run a job', holder: 'system' as const },
      ];
      const rows = declared.map((p) => ({ ...p, declaredBy: ['fsm'] }));
      const manifest = (id: string, permissions: typeof rows, modules?: unknown) => JSON.stringify({
        version: id.toLowerCase(), entry: 'index.js', compatibilityDate: '2026-07-01',
        registry: { permissions, roles: [], entityGrants: [] },
        ...(modules === undefined ? {} : { modules }),
        digests: { manifest: 'm', permission: 'p', migration: 'g' },
      });
      const modules = [{ id: 'fsm', permissions: declared }];
      const good = ulid();
      expect((await post(good, manifest(good, rows, modules))).status).toBe(201);
      expect((await get(`/verticals/fsm/versions/${good}/registry`)).status).toBe(200);

      for (const [permissions, key, disagreement] of [
        [rows.map((p) => p.key === 'fsm:job-run' ? { ...p, holder: undefined } : p), 'fsm:job-run', 'registry holder disagrees'],
        [rows.map((p) => p.key === 'fsm:job-read' ? { ...p, holder: 'system' } : p), 'fsm:job-read', 'registry holder disagrees'],
        [[...rows, { key: 'fsm:extra', description: 'Extra', declaredBy: ['fsm'] }], 'fsm:extra', 'registry lists a key no module declares'],
      ] as const) {
        const id = ulid();
        const res = await post(id, manifest(id, [...permissions] as typeof rows, modules));
        expect(res.status).toBe(400);
        expect(((await res.json()) as { error: string }).error).toContain(`${key}: ${disagreement}`);
        expect((await get(`/verticals/fsm/versions/${id}/registry`)).status).toBe(404);
      }
      const old = ulid();
      expect((await post(old, manifest(old, rows))).status).toBe(201);
      const empty = ulid();
      expect((await post(empty, manifest(empty, rows, []))).status).toBe(400);
    });

    it('refuses a landing whose registry row lost the on-request mode the modules declare (#2732)', async () => {
      const declared = [{ key: 'fsm:plan-record', description: 'Land a plan' }];
      const landing = { provider: 'planima', operation: 'fsm/record-plan', permission: 'fsm:plan-record', declaredBy: ['fsm'] };
      const manifest = (id: string, row: object, connections: object[] = [{ provider: 'planima', bind: 'on-request' }]) => JSON.stringify({
        version: id.toLowerCase(), entry: 'index.js', compatibilityDate: '2026-07-01',
        registry: { permissions: declared.map((p) => ({ ...p, declaredBy: ['fsm'] })), roles: [], entityGrants: [], connections: [row] },
        modules: [{ id: 'fsm', permissions: declared, connections }],
        digests: { manifest: 'm', permission: 'p', migration: 'g' },
      });
      const good = ulid();
      expect((await post(good, manifest(good, { ...landing, bind: 'on-request' }))).status).toBe(201);

      const dropped = ulid();
      const res = await post(dropped, manifest(dropped, landing));
      expect(res.status).toBe(400);
      expect(((await res.json()) as { error: string }).error).toContain(
        "connections 'planima': the modules declare bind 'on-request' and the registry says 'every-install'",
      );
      expect((await get(`/verticals/fsm/versions/${dropped}/registry`)).status).toBe(404);

      // A current CLI declares "no landings" as an empty list, so a row beside it is refused too.
      const undeclared = ulid();
      const none = await post(undeclared, manifest(undeclared, landing, []));
      expect(none.status).toBe(400);
      expect(((await none.json()) as { error: string }).error).toContain("connections 'planima': registry lists a landing no module declares");
      expect((await get(`/verticals/fsm/versions/${undeclared}/registry`)).status).toBe(404);
    });

    it('requires a registry when module declarations are sent, while accepting a legacy manifest with neither', async () => {
      const base = (id: string) => ({
        version: id.toLowerCase(), entry: 'index.js', compatibilityDate: '2026-07-01',
        digests: { manifest: 'm', permission: 'p', migration: 'g' },
      });
      const modules = [{ id: 'fsm', permissions: [{ key: 'fsm:job-run', description: 'Run a job', holder: 'system' }] }];
      const missing = ulid();
      const refused = await post(missing, JSON.stringify({ ...base(missing), modules }));
      expect(refused.status).toBe(400);
      expect(await refused.json()).toMatchObject({
        code: 'validation_failed',
        error: 'manifestJson is not a deploy manifest: registry: required when modules are present',
      });
      expect((await get(`/verticals/fsm/versions/${missing}/registry`)).status).toBe(404);

      const legacy = ulid();
      expect((await post(legacy, JSON.stringify(base(legacy)))).status).toBe(201);
      const matched = ulid();
      expect((await post(matched, JSON.stringify({
        ...base(matched), modules,
        registry: {
          permissions: [{ ...modules[0]!.permissions[0]!, declaredBy: ['fsm'] }],
          roles: [], entityGrants: [],
        },
      }))).status).toBe(201);
    });

    it('stores the manifest as sent — a key the schema does not know survives', async () => {
      const id = ulid();
      const sent = JSON.stringify({
        version: id.toLowerCase(),
        entry: 'index.js',
        compatibilityDate: '2026-07-01',
        digests: { manifest: 'm', permission: 'p', migration: 'g' },
        fromANewerPublisher: { kept: true },
      });
      expect((await post(id, sent)).status).toBe(201);
      expect(await host.admin.versionManifest(staff, 'fsm', id)).toBe(sent);
    });

    it('refuses a registry whose entity-grant shape is a kernel namespace, and accepts its twin (#1869)', async () => {
      const withGrant = (id: string, entityType: string) =>
        JSON.stringify({
          version: id.toLowerCase(),
          entry: 'index.js',
          compatibilityDate: '2026-07-01',
          registry: { permissions: [], roles: [], entityGrants: [{ entityType, permissions: ['fsm:job-read'] }] },
          digests: { manifest: 'm', permission: 'p', migration: 'g' },
        });
      for (const entityType of ['scope', 'Scope', 'TENANT']) {
        const id = ulid();
        const res = await post(id, withGrant(id, entityType));
        expect(res.status).toBe(400);
        expect(((await res.json()) as { error: string }).error).toBe(
          `manifestJson is not a deploy manifest: registry.entityGrants.0.entityType: ` +
            `'${entityType}' is a kernel namespace (in any case), not an entity type`,
        );
        expect((await get(`/verticals/fsm/versions/${id}/registry`)).status).toBe(404);
      }
      const ok = ulid();
      expect((await post(ok, withGrant(ok, 'scopeItem'))).status).toBe(201);
    });

    // #2430: the owner grants an install hands its owner are a person's, held to the registry's marks.
    it('refuses ownerGrants holding a key the registry reserves, naming the field; its twins are accepted', async () => {
      const withOwnerGrants = (id: string, ownerGrants: string[] | undefined, marked = true) =>
        JSON.stringify({
          version: id.toLowerCase(),
          entry: 'index.js',
          compatibilityDate: '2026-07-01',
          registry: {
            permissions: [
              { key: 'fsm:job-read', description: 'Read a job', declaredBy: ['fsm'] },
              { key: 'fsm:job-run', description: 'Run a job', declaredBy: ['fsm'], ...(marked ? { holder: 'system' } : {}) },
            ],
            roles: [],
            entityGrants: [],
          },
          ...(ownerGrants ? { ownerGrants } : {}),
          digests: { manifest: 'm', permission: 'p', migration: 'g' },
        });
      const refused = ulid();
      const res = await post(refused, withOwnerGrants(refused, ['fsm:job-read', 'fsm:job-run']));
      expect(res.status).toBe(400);
      expect(await res.json()).toMatchObject({
        code: 'validation_failed',
        error:
          'manifestJson is not a deploy manifest: ownerGrants: owner grants (substrat.ownerGrants) → fsm:job-run: ' +
          "reserved to a system principal (`holder: 'system'` on its registry row)",
      });
      expect((await get(`/verticals/fsm/versions/${refused}/registry`)).status).toBe(404);
      // Owner grants of person keys only; a manifest from a CLI that sends none; a registry whose rows mark nothing.
      for (const [ownerGrants, marked] of [[['fsm:job-read'], true], [undefined, true], [['fsm:job-run'], false]] as const) {
        const id = ulid();
        expect((await post(id, withOwnerGrants(id, ownerGrants ? [...ownerGrants] : undefined, marked))).status, String(ownerGrants)).toBe(201);
      }
    });

    it('still accepts a pre-#286 version with no manifest, and one with no registry', async () => {
      expect((await post(ulid(), null)).status).toBe(201);
      expect((await post(ulid(), undefined)).status).toBe(201);
      const legacy = JSON.stringify({
        version: 'old',
        entry: 'index.js',
        compatibilityDate: '2026-07-01',
        digests: { manifest: 'm', permission: 'p', migration: 'g' },
      });
      expect((await post(ulid(), legacy)).status).toBe(201);
    });
  });

  // The permission registry read (D-39, #336) — the dashboard's Permissions tab consumes it.
  it('serves the declared permission registry from a version’s retained manifest', async () => {
    const v4 = ulid();
    const registry = {
      permissions: [{ key: 'fsm:job-create', description: 'Open a job', declaredBy: ['fsm'] }],
      roles: [{ key: 'agent', permissions: ['fsm:job-create'], source: 'vertical' }],
      entityGrants: [{ entityType: 'job', permissions: ['fsm:job-create'] }],
    };
    const manifestJson = JSON.stringify({
      version: v4.toLowerCase(),
      entry: 'index.js',
      compatibilityDate: '2026-07-01',
      registry,
      digests: { manifest: 'm', permission: 'p', migration: 'g' },
    });
    await json('/verticals/fsm/versions', 'POST', version(v4, { manifestJson }));
    const res = await get(`/verticals/fsm/versions/${v4}/registry`);
    expect(res.status).toBe(200);
    // The manifest round-trips through Zod (entityGrants defaults etc.), so match on shape.
    expect(await res.json()).toEqual({ registry });
  });

  it('reads a version\'s declared schedules from its manifest, null without the field (#1232)', async () => {
    const v5 = ulid();
    const registry = {
      permissions: [{ key: 'fsm:job-create', description: 'Open a job', declaredBy: ['fsm'] }],
      roles: [{ key: 'agent', permissions: ['fsm:job-create'], source: 'vertical' }],
      entityGrants: [],
    };
    const schedules = [
      {
        operation: 'wo/advance',
        cadence: { everyMinutes: 60 },
        permissions: [],
        moduleId: '@substrat-run/engine-workorder',
      },
    ];
    await json(
      '/verticals/fsm/versions',
      'POST',
      version(v5, {
        manifestJson: JSON.stringify({
          version: v5.toLowerCase(),
          entry: 'index.js',
          compatibilityDate: '2026-07-01',
          registry,
          schedules,
          digests: { manifest: 'm', permission: 'p', migration: 'g' },
        }),
      }),
    );
    const withField = await get(`/verticals/fsm/versions/${v5}/schedules`);
    expect(withField.status).toBe(200);
    // freshness rides the same read (#1232) — null here, since v5 declared none.
    // K-69: and it binds no sweeper, so no pulse is owed; `todo`-shaped versions, which do, say so.
    expect(await withField.json()).toEqual({ schedules, freshness: null, sweeper: false });
    expect([hasSweeper({ bindings: [], platformSweeper: true }), hasSweeper({ bindings: [], sweeperClasses: ['OwnTimer'] }), hasSweeper({ bindings: [{ name: 'SWEEPER' }] })]).toEqual([true, true, true]);
    // Retired by the setting: gone only in a build whose scopes visit themselves.
    expect([undefined, true].map((platformSelfVisit) => hasSweeper({ bindings: [], platformSweeper: true, platformSelfVisit }, true))).toEqual([true, false]);
    // v3 retained no manifest at all — null, never an invented empty list. (#2339: v1 holds
    // migrations, so it carries a manifest.)
    const without = await get(`/verticals/fsm/versions/${v3}/schedules`);
    expect(await without.json()).toEqual({ schedules: null, freshness: null });
  });

  /**
   * The three answers `/flow` has to keep apart (#1234). They look alike on the wire and
   * mean entirely different things to the card that reads them: a version pushed before
   * the field existed has NOTHING to say, while one that declares no events is saying
   * something — and conflating the two withheld the provider findings as well, which do
   * not depend on declared events at all.
   */
  it("reads a version's declared flow, keeping absent, empty and truncated apart (#1234)", async () => {
    const registry = {
      permissions: [{ key: 'fsm:job-create', description: 'Open a job', declaredBy: ['fsm'] }],
      roles: [{ key: 'agent', permissions: ['fsm:job-create'], source: 'vertical' }],
      entityGrants: [],
    };
    const manifest = (extra: Record<string, unknown>) =>
      JSON.stringify({
        version: 'flow',
        entry: 'index.js',
        compatibilityDate: '2026-07-01',
        registry,
        digests: { manifest: 'm', permission: 'p', migration: 'g' },
        ...extra,
      });

    const declaredEvents = [
      { moduleId: 'fsm', type: 'receipt.landed', direction: 'emits' },
      { moduleId: 'fsm', type: 'invoice.sent', direction: 'consumes' },
    ];
    const vDeclared = ulid();
    await json(
      '/verticals/fsm/versions',
      'POST',
      version(vDeclared, {
        manifestJson: manifest({
          declaredEvents,
          requires: ['scrive'],
          // The other two bands of the map (#1234): what starts work, and what the
          // version is permitted to reach.
          schedules: [{ operation: 'fsm/sweep', cadence: { everyMinutes: 60 }, permissions: [], moduleId: 'fsm' }],
          outbound: ['api.example.com'],
          calls: ['acme/crm'],
        }),
      }),
    );
    const declared = await get(`/verticals/fsm/versions/${vDeclared}/flow`);
    expect(declared.status).toBe(200);
    expect(await declared.json()).toEqual({
      declaredEvents,
      declaredEventsTruncated: false,
      requires: ['scrive'],
      schedules: [{ operation: 'fsm/sweep', cadence: { everyMinutes: 60 }, permissions: [], moduleId: 'fsm' }],
      outbound: ['api.example.com'],
      calls: ['acme/crm'],
      // D-89: a version that offers nothing implies no delegation, and uses nothing as the person.
      offerDelegations: [],
      personUses: [],
    });

    // EMPTY: the modules declare no events. `[]`, never null — the card renders, and its
    // provider findings render with it.
    const vEmpty = ulid();
    await json(
      '/verticals/fsm/versions',
      'POST',
      version(vEmpty, { manifestJson: manifest({ declaredEvents: [], requires: ['scrive'], calls: [] }) }),
    );
    expect(await (await get(`/verticals/fsm/versions/${vEmpty}/flow`)).json()).toEqual({
      declaredEvents: [],
      declaredEventsTruncated: false,
      requires: ['scrive'],
      schedules: [],
      outbound: [],
      calls: [],
      // D-89: a version that offers nothing implies no delegation, and uses nothing as the person.
      offerDelegations: [],
      personUses: [],
    });

    // TRUNCATED: a surface cut at the cap is a sample, and the flag is what stops the
    // reader claiming it checked declarations it never received.
    const vCut = ulid();
    await json(
      '/verticals/fsm/versions',
      'POST',
      version(vCut, { manifestJson: manifest({ declaredEvents, declaredEventsTruncated: true }) }),
    );
    expect(await (await get(`/verticals/fsm/versions/${vCut}/flow`)).json()).toMatchObject({
      declaredEventsTruncated: true,
      calls: null,
    });

    // ABSENT: v3 retained no manifest at all — null, never an invented empty list.
    // `declaredEvents` and `calls` keep absence distinct from an explicit empty list:
    // no graph was declared, and legacy calls are unenforced (#1706).
    expect(await (await get(`/verticals/fsm/versions/${v3}/flow`)).json()).toEqual({
      declaredEvents: null,
      declaredEventsTruncated: false,
      requires: [],
      schedules: [],
      outbound: [],
      calls: null,
    });
  });

  /**
   * #3161: the dashboard delivers a version's delegations off `/flow`, revoking what `[]` leaves
   * out, and it must never revoke on a version that cannot say. So `/flow` serves the registry's
   * rows, `[]` for a version a current CLI pushed that delegates nothing (its modules carry the
   * field), and leaves the field out for one pushed before it.
   */
  it("serves a version's delegations, [] when it declares none, and nothing for an older push (#3161)", async () => {
    const permissions = [{ key: 'fsm:job-create', description: 'Open a job', declaredBy: ['fsm'] }];
    const manifest = (registryDelegations: unknown[] | undefined, moduleDelegations: unknown[] | undefined) =>
      JSON.stringify({
        version: 'flow',
        entry: 'index.js',
        compatibilityDate: '2026-07-01',
        registry: { permissions, roles: [], entityGrants: [], ...(registryDelegations ? { delegations: registryDelegations } : {}) },
        modules: [{ id: 'fsm', permissions: [{ key: 'fsm:job-create', description: 'Open a job' }], ...(moduleDelegations ? { delegations: moduleDelegations } : {}) }],
        digests: { manifest: 'm', permission: 'p', migration: 'g' },
      });
    const flowOf = async (registryDelegations: unknown[] | undefined, moduleDelegations: unknown[] | undefined) => {
      const id = ulid();
      const res = await json('/verticals/fsm/versions', 'POST', version(id, { manifestJson: manifest(registryDelegations, moduleDelegations) }));
      expect(res.status, await res.clone().text()).toBeLessThan(300);
      return (await (await get(`/verticals/fsm/versions/${id}/flow`)).json()) as { delegations?: unknown };
    };
    const declared = { actor: 'todo', permissions: ['fsm:job-create'], channels: ['peer'] };
    expect((await flowOf([{ ...declared, declaredBy: ['fsm'] }], [declared])).delegations).toEqual([declared]);
    expect((await flowOf(undefined, [])).delegations).toEqual([]);
    expect('delegations' in (await flowOf(undefined, undefined))).toBe(false);

    // The digest-covered copy is held to the modules': a registry naming less is refused.
    const refused = await json('/verticals/fsm/versions', 'POST', version(ulid(), { manifestJson: manifest(undefined, [declared]) }));
    expect(refused.status).toBe(400);
    expect(await refused.text()).toContain("delegations 'todo': module declaration is absent from registry");
  });

  // D-89 (row 14 step 3-2): the dashboard grants an offer's keys to a bound install whose running version
  // uses the contract as the person, so `/flow` serves both halves off the registry.
  it("serves the delegations a version's offers imply and the contracts it uses as the person (D-89)", async () => {
    const id = ulid();
    const manifestJson = JSON.stringify({
      version: 'flow',
      entry: 'index.js',
      compatibilityDate: '2026-07-01',
      registry: {
        permissions: [{ key: 'fsm:job-create', description: 'Open a job', declaredBy: ['fsm'] }],
        roles: [],
        entityGrants: [],
        offers: [{ contract: '@acme/jobs@1', operations: [], permissions: ['fsm:job-create'], declaredBy: ['fsm'] }],
        uses: [
          { contract: '@acme/people@1', as: 'person', personalData: false },
          { contract: '@acme/feed@1', as: 'app', personalData: true },
        ],
      },
      modules: [{ id: 'fsm', permissions: [{ key: 'fsm:job-create', description: 'Open a job' }] }],
      digests: { manifest: 'm', permission: 'p', migration: 'g' },
    });
    const res = await json('/verticals/fsm/versions', 'POST', version(id, { manifestJson }));
    expect(res.status, await res.clone().text()).toBeLessThan(300);
    expect(await (await get(`/verticals/fsm/versions/${id}/flow`)).json()).toMatchObject({
      offerDelegations: [{ contract: '@acme/jobs@1', permissions: ['fsm:job-create'], channels: ['peer'] }],
      personUses: ['@acme/people@1'],
    });
  });

  it('returns a null registry for a version that retained no manifest (pre-#286)', async () => {
    // v3 was published from the bare `version()` fixture — no manifestJson.
    const res = await get(`/verticals/fsm/versions/${v3}/registry`);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ registry: null });
  });

  it('maps the bound-scope delete refusal to a 409 naming the count — not a bare 500', async () => {
    // `sc` is still bound to fsm. The refusal message carries the blast radius and
    // the way out (delete or rebind), so it must survive mapError instead of
    // collapsing into the generic "internal error" (the console's 2026-08-03 shape).
    const refused = await json('/verticals/fsm', 'DELETE');
    expect(refused.status).toBe(409);
    expect((await refused.json()).error).toMatch(/still backs 1 scope\(s\) — delete or rebind/);
    // A vertical backing no scopes deletes cleanly through the same route.
    await json('/verticals', 'POST', { slug: 'unbound', name: 'Unbound', source: 'builtin' });
    const ok = await json('/verticals/unbound', 'DELETE');
    expect(ok.status).toBe(200);
    expect(await ok.json()).toMatchObject({ slug: 'unbound', deleted: true });
  });

  it('maps the ARCHIVED-scope delete refusal to a 409 too — the sibling nothing pinned (#113)', async () => {
    // `deleteVertical` refuses twice, and until #113 phase 5 only the LIVE half above
    // ever reached the operator. The pattern row that carried it read
    // `/still backs \d+ scope\(s\)/`, and the archived sentence puts the word `archived`
    // between the digits and `scope(s)` — so it matched nothing, no other row caught it,
    // and it collapsed into the generic 500. An operator who archived an app and then
    // deleted its vertical read `internal error` instead of "reap or restore them first",
    // which is the exact shape the case above exists to prevent.
    //
    // Both halves are typed refusals now, so the 409 comes from the throw's own code and
    // this case holds the half the regex never covered.
    const archived = scopeId.parse(ulid());
    await json('/verticals', 'POST', { slug: 'retirable', name: 'Retirable', source: 'builtin' });
    await json('/scopes', 'POST', { tenantId: t1, scopeId: archived, slug: 'retiring', vertical: 'retirable' });
    await json(`/tenants/${t1}/scopes/${archived}/archive`, 'POST');

    const refused = await json('/verticals/retirable', 'DELETE');
    expect(refused.status).toBe(409);
    expect((await refused.json()).error).toMatch(
      /still backs 1 archived scope\(s\) — reap or restore/,
    );
  });
});

/**
 * The deploy seam (self-serve-deploy.md) — `substrat push` uploads a built bundle,
 * the endpoint validates the sandbox contract, forwards to an injected uploader, and
 * records a PENDING version. The uploader is faked here; the real one calls the WfP
 * dispatch API in apps/control-plane.
 */
describe('control-plane API — deploy', () => {
  let dir: string;
  let host: SqliteScopeHost;
  let app: ReturnType<typeof createControlPlaneApi>;
  const staff = platformActorId.parse(ulid());
  const auth = { [DEV_ACTOR_HEADER]: staff };
  const deployed: {
    ref: string;
    bundle: {
      doClasses: string[];
      entry: string;
      modules: unknown[];
      bindings: { type: string; name: string; id?: string }[];
      compatibilityFlags: string[];
      versionId?: string;
      supplySweeper?: boolean;
      supplyBroker?: boolean;
    };
  }[] = [];

  beforeAll(() => {
    dir = mkdtempSync(join(tmpdir(), 'cp-deploy-'));
    host = new SqliteScopeHost({ dir });
    app = createControlPlaneApi({
      host,
      authenticate: UNSAFE_devPlatformActorAuth(),
      deployVertical: async (ref, bundle) => {
        deployed.push({ ref, bundle: bundle as never });
      },
    });
  });
  afterAll(async () => {
    await host.close();
    rmSync(dir, { recursive: true, force: true });
  });

  const manifest = (over: Record<string, unknown> = {}) => ({
    version: '0.1.0',
    entry: 'worker.js',
    compatibilityDate: '2025-01-01',
    doClasses: ['ScopeDO'],
    bindings: [{ type: 'durable_object_namespace', name: 'SCOPE', class_name: 'ScopeDO' }],
    digests: { manifest: 'm1', permission: EMPTY_REGISTRY_DIGEST, migration: 'g1' },
    registry: { permissions: [], roles: [], entityGrants: [] },
    ...over,
  });
  function form(m: Record<string, unknown>, entryName = 'worker.js', body = 'export default {}') {
    const fd = new FormData();
    fd.set('manifest', JSON.stringify(m));
    fd.set(entryName, new Blob([body], { type: 'application/javascript+module' }), entryName);
    return fd;
  }
  const push = (slug: string, fd: FormData) =>
    app.request(`/verticals/${slug}/deploy`, { method: 'POST', headers: auth, body: fd });

  it('uploads a bundle, registers the vertical, and records a version admitted as the platform build it is (D-84)', async () => {
    const res = await push('fsm', form(manifest()));
    expect(res.status).toBe(201);
    const version = await res.json();
    expect(version).toMatchObject({ verticalSlug: 'fsm', version: '0.1.0', admission: 'admitted', admissionNote: PLATFORM_BUILD_ADMISSION_NOTE });
    // deploymentRef is the dispatch script name: slug-<lowercased versionId>, CF-valid.
    expect(version.deploymentRef).toBe(`fsm-${version.id.toLowerCase()}`);
    expect(deployed.at(-1)!.ref).toBe(version.deploymentRef);
    expect(deployed.at(-1)!.bundle.doClasses).toEqual(['ScopeDO']);
    expect(deployed.at(-1)!.bundle.modules).toHaveLength(1);
    // #1242: the bundle names the version it deploys, so the uploader can inject it
    // as the SUBSTRAT_VERSION_ID binding the scope host stamps signals rows with.
    expect(deployed.at(-1)!.bundle.versionId).toBe(version.id);
    const verticals = (await (await app.request('/verticals', { headers: auth })).json()).entries;
    expect(verticals).toContainEqual(expect.objectContaining({ slug: 'fsm', source: 'cli' }));
  });

  it('refuses a push whose migration digest is not the one its migrations give, before anything is uploaded (#2339)', async () => {
    const migrations = [{ moduleId: 'fsm', version: '0001-init', sql: 'CREATE TABLE a (id TEXT);' }];
    const other = [{ ...migrations[0]!, sql: 'DROP TABLE a;' }];
    const theirs = await migrationDigestOf({ doClasses: ['ScopeDO'], migrations });
    const before = deployed.length;
    const res = await push('fsm-digest', form(manifest({ migrations: other, digests: { manifest: 'm1', permission: 'p1', migration: theirs } })));
    expect(res.status).toBe(400);
    expect(await res.text()).toMatch(/is not the digest of the migrations it carries/);
    expect(deployed).toHaveLength(before);
    expect((await host.admin.listVerticals(staff)).map((v) => v.slug)).not.toContain('fsm-digest');
    // Its twin: the same migrations under their own digest upload and store that digest.
    const ok = await push('fsm-digest', form(manifest({ migrations, digests: { manifest: 'm1', permission: 'p1', migration: theirs } })));
    expect(ok.status).toBe(201);
    expect(deployed).toHaveLength(before + 1);
    expect((await ok.json()).migrationDigest).toBe(theirs);
  });

  /** #1902: the sweeper decision is the push's, made once and recorded with the version. */
  const recorded = async (slug: string, id: string) =>
    JSON.parse((await host.admin.versionManifest(staff, slug, id))!) as { platformSweeper?: boolean };
  const schedules = [{ moduleId: 'fsm', operation: 'fsm/tick', cadence: { everyMinutes: 5 } }];
  /** An entry as a current vertical-host builds it: `mountPlatformSurface` registers the scope host. */
  const registers = `globalThis[Symbol.for("${PLATFORM_SWEEP_HOST_KEY}")] = () => null; export default {}`;

  it('decides the platform sweeper at push, uploads it, and records the decision (#1902)', async () => {
    const res = await push('fsm-sweep', form(manifest({ schedules, sweeperClasses: [] }), 'worker.js', registers));
    expect(res.status).toBe(201);
    const v = await res.json();
    expect(deployed.at(-1)!.bundle.supplySweeper).toBe(true);
    expect(await recorded(v.verticalSlug, v.id)).toMatchObject({ platformSweeper: true });
    // Its own sweeper, declared: nothing supplied, and that is recorded too.
    const own = await push(
      'fsm-sweep',
      form(manifest({
        version: '0.1.1',
        schedules,
        sweeperClasses: ['SweeperDO'],
        doClasses: ['ScopeDO', 'SweeperDO'],
        bindings: [...manifest().bindings, { type: 'durable_object_namespace', name: 'SWEEPER', class_name: 'SweeperDO' }],
      })),
    );
    expect(own.status).toBe(201);
    expect('supplySweeper' in deployed.at(-1)!.bundle).toBe(false);
    expect(await recorded(v.verticalSlug, (await own.json()).id)).toMatchObject({ platformSweeper: false });
    // An older CLI's push, neither name bound: the convention says it has none.
    expect((await push('fsm-sweep', form(manifest({ version: '0.1.2', schedules }), 'worker.js', registers))).status).toBe(201);
    expect(deployed.at(-1)!.bundle.supplySweeper).toBe(true);
    // No schedules, nothing owed.
    expect((await push('fsm-sweep', form(manifest({ version: '0.1.3', sweeperClasses: [] })))).status).toBe(201);
    expect('supplySweeper' in deployed.at(-1)!.bundle).toBe(false);
  });

  // #3539 (K-65): the artifacts a listed promote is ranked by are kept for a listed vertical only.
  it("keeps a push's artifacts only while the vertical is listed", async () => {
    const artifacts = { model: null, openapi: '{"paths":{}}', permissions: '# Permissions' };
    const stored = async (slug: string, id: string) =>
      (JSON.parse((await host.admin.versionManifest(staff, slug, id))!) as { artifacts?: unknown }).artifacts;
    const first = await push('fsm-artifacts', form(manifest({ artifacts })));
    expect(first.status).toBe(201);
    const v = await first.json();
    expect(await stored(v.verticalSlug, v.id)).toBeUndefined();
    await host.admin.setVerticalListed(staff, v.verticalSlug, true);
    const listed = await push('fsm-artifacts', form(manifest({ version: '0.1.1', artifacts })));
    expect(listed.status).toBe(201);
    expect(await stored(v.verticalSlug, (await listed.json()).id)).toEqual(artifacts);
  });

  it('supplies the delivery broker to a bundle whose kernel registers one, and records it (A5, #3471)', async () => {
    const brokered = `globalThis[Symbol.for("${PLATFORM_DELIVERY_BROKER_KEY}")] ??= () => null; export default {}`;
    const res = await push('fsm-broker', form(manifest(), 'worker.js', brokered));
    expect(res.status).toBe(201);
    const v = await res.json();
    expect(deployed.at(-1)!.bundle.supplyBroker).toBe(true);
    expect(JSON.parse((await host.admin.versionManifest(staff, v.verticalSlug, v.id))!)).toMatchObject({ platformBroker: true });
    // An older kernel registers none: nothing supplied, never refused.
    const older = await push('fsm-broker', form(manifest({ version: '0.1.1' })));
    expect(older.status).toBe(201);
    expect('supplyBroker' in deployed.at(-1)!.bundle).toBe(false);
    expect(JSON.parse((await host.admin.versionManifest(staff, v.verticalSlug, (await older.json()).id))!)).toMatchObject({ platformBroker: false });
  });

  it('H (#3473): refuses, where the plane requires it, a push whose version would still need the drain; never an issuer', async () => {
    const required = createControlPlaneApi({ host, authenticate: UNSAFE_devPlatformActorAuth(), deployVertical: async () => {}, brokerHandOffRequired: true });
    const pushRequired = (slug: string, fd: FormData) => required.request(`/verticals/${slug}/deploy`, { method: 'POST', headers: auth, body: fd });
    const broker = `globalThis[Symbol.for("${PLATFORM_DELIVERY_BROKER_KEY}")] ??= () => null;`;
    // A kernel scope: the spine's DDL, which every scope object carries from its first release.
    const scopeObject = `class S { init() { this.sql.exec("${KERNEL_SCOPE_MARK} (id TEXT)"); } }`;
    // No broker (an older kernel), and a broker whose scopes predate the hand-off (#4281): both still need the drain.
    for (const body of [`${scopeObject} export default {}`, `${broker} ${scopeObject} export default {}`]) {
      const res = await pushRequired('fsm-handoff', form(manifest(), 'worker.js', body));
      expect(res.status).toBe(422);
      expect(((await res.json()) as { detail: string }).detail).toContain('adapter-cloudflare to 0.255.0 or later');
    }
    const handsOff = `${broker} ${scopeObject} class H { async ${PLATFORM_BROKER_SWEEP_HANDOFF_MARK}() {} } export default {}`;
    expect((await pushRequired('fsm-handoff', form(manifest(), 'worker.js', handsOff))).status).toBe(201);
    // An issuer runs no kernel scope, and the switch off (the default) accepts the old version, as before.
    expect((await pushRequired('fsm-issuer', form(manifest({ provides: ['oidc-issuer'] })))).status).toBe(201);
    expect((await push('fsm-handoff', form(manifest({ version: '0.1.1' })))).status).toBe(201);
  });

  it("a push stores what its code does of the lake prune, each on its own mark, and only with the broker supplied (K-74)", async () => {
    const required = createControlPlaneApi({ host, authenticate: UNSAFE_devPlatformActorAuth(), deployVertical: async () => {}, brokerHandOffRequired: true });
    const pushRequired = (slug: string, fd: FormData) => required.request(`/verticals/${slug}/deploy`, { method: 'POST', headers: auth, body: fd });
    const stored = async (res: Response, slug: string) => JSON.parse((await host.admin.versionManifest(staff, slug, (await res.json()).id))!) as Record<string, unknown>;
    const broker = `globalThis[Symbol.for("${PLATFORM_DELIVERY_BROKER_KEY}")] ??= () => null;`;
    const scopeObject = `class S { init() { this.sql.exec("${KERNEL_SCOPE_MARK} (id TEXT)"); } async ${PLATFORM_BROKER_SWEEP_HANDOFF_MARK}() {}`;
    const code = (...marks: string[]) => `${broker} ${scopeObject} ${marks.map((m) => `async ${m}() {}`).join(' ')} } export default {}`;
    const slug = 'lake-prune-marks';
    const both = await pushRequired(slug, form(manifest(), 'worker.js', code(PLATFORM_LAKE_PRUNE_HANDOFF_MARK, PLATFORM_LAKE_PRUNE_ASK_MARK, PLATFORM_LAKE_PRUNE_JUDGED_MARK)));
    expect(both.status).toBe(201);
    expect(await stored(both, slug)).toMatchObject({ platformBroker: true, platformLakePruneHandOff: true, platformLakePruneAsk: true, platformLakePruneJudged: true, platformBrokerPeerFinish: false });
    const ask = await pushRequired(slug, form(manifest({ version: '0.1.1' }), 'worker.js', code(PLATFORM_LAKE_PRUNE_ASK_MARK)));
    expect(await stored(ask, slug)).toMatchObject({ platformLakePruneHandOff: false, platformLakePruneAsk: true, platformLakePruneJudged: false });
    const handOff = await pushRequired(slug, form(manifest({ version: '0.1.2' }), 'worker.js', code(PLATFORM_LAKE_PRUNE_HANDOFF_MARK)));
    expect(await stored(handOff, slug)).toMatchObject({ platformLakePruneHandOff: true, platformLakePruneAsk: false });
    const peers = await pushRequired(slug, form(manifest({ version: '0.1.4' }), 'worker.js', code(PLATFORM_BROKER_PEER_FINISH_MARK)));
    expect(await stored(peers, slug)).toMatchObject({ platformLakePruneAsk: false, platformBrokerPeerFinish: true, platformBrokerPeerHandOver: false });
    const handing = await pushRequired(slug, form(manifest({ version: '0.1.5' }), 'worker.js', code(PLATFORM_BROKER_PEER_HANDOVER_MARK)));
    expect(await stored(handing, slug)).toMatchObject({ platformBrokerPeerFinish: false, platformBrokerPeerHandOver: true });
    // Neither mark in its code, or the mark with no broker supplied: neither is recorded.
    const neither = await pushRequired(slug, form(manifest({ version: '0.1.3' }), 'worker.js', code()));
    expect(await stored(neither, slug)).toMatchObject({ platformLakePruneHandOff: false, platformLakePruneAsk: false });
    const noBroker = await push('lake-prune-nobroker', form(manifest(), 'worker.js', `class S { async ${PLATFORM_LAKE_PRUNE_ASK_MARK}() {} async ${PLATFORM_LAKE_PRUNE_HANDOFF_MARK}() {} } export default {}`));
    expect(noBroker.status).toBe(201);
    expect(await stored(noBroker, 'lake-prune-nobroker')).toMatchObject({ platformLakePruneHandOff: false, platformLakePruneAsk: false });
  });

  it('a version with no kernel scope passes the gate, decided from the upload, re-decided at every push, and refused in doubt (K-74)', async () => {
    const required = createControlPlaneApi({ host, authenticate: UNSAFE_devPlatformActorAuth(), deployVertical: async () => {}, brokerHandOffRequired: true });
    const pushRequired = (slug: string, fd: FormData) => required.request(`/verticals/${slug}/deploy`, { method: 'POST', headers: auth, body: fd });
    const stored = async (res: Response, slug: string) => JSON.parse((await host.admin.versionManifest(staff, slug, (await res.json()).id))!) as Record<string, unknown>;
    const scopeObject = `class S { init() { this.sql.exec("${KERNEL_SCOPE_MARK} (id TEXT)"); } } export default {}`;
    // No kernel scope: nothing to deliver. The platform records it, from the upload alone.
    const first = await pushRequired('fsm-noscope', form(manifest(), 'worker.js', 'export default { fetch() {} }'));
    expect(first.status).toBe(201);
    expect(await stored(first, 'fsm-noscope')).toMatchObject({ platformBroker: false, platformKernelScope: false });
    // The next version has a kernel scope and no broker: the gate applies again, with the old-kernel words.
    const back = await pushRequired('fsm-noscope', form(manifest({ version: '0.1.1' }), 'worker.js', scopeObject));
    expect(back.status).toBe(422);
    expect(((await back.json()) as { detail: string }).detail).toContain('predates the broker');
    // Every module is read, not the entry alone: a chunk with the scope makes it a kernel app.
    const chunked = form(manifest({ version: '0.1.3' }));
    chunked.set('chunk.js', new Blob([scopeObject], { type: 'application/javascript+module' }), 'chunk.js');
    expect((await pushRequired('fsm-noscope', chunked)).status).toBe(422);
    // A module the platform cannot read is in doubt: refused, with its own words.
    const wasm = form(manifest({ version: '0.1.4' }));
    wasm.set('m.wasm', new Blob([new Uint8Array([0, 97, 115, 109])], { type: 'application/wasm' }), 'm.wasm');
    const doubt = await pushRequired('fsm-noscope', wasm);
    expect(doubt.status).toBe(422);
    expect(((await doubt.json()) as { detail: string }).detail).toContain('could not tell');
    // The record is the platform's: a manifest that carries it is dropped on a push, so a kernel app cannot claim it...
    const claim = await pushRequired('fsm-claim', form(manifest({ platformKernelScope: false }), 'worker.js', scopeObject));
    expect(claim.status).toBe(422);
    expect(await stored(await push('fsm-claim', form(manifest({ version: '0.1.1', platformKernelScope: false }), 'worker.js', scopeObject)), 'fsm-claim')).not.toHaveProperty('platformKernelScope');
    // ...and a version a push does not read (the staff publish route) is refused one that carries it.
    const raw = await app.request('/verticals/fsm-claim/versions', {
      method: 'POST',
      headers: auth,
      body: JSON.stringify({ id: ulid(), verticalSlug: 'fsm-claim', version: '9.9.9', manifestDigest: 'm', permissionDigest: 'p', migrationDigest: 'g', deploymentRef: null, manifestJson: JSON.stringify({ ...manifest(), platformKernelScope: false }) }),
    });
    expect(raw.status).toBe(400);
    expect(await raw.text()).toMatch(/platformKernelScope/);
    // Without the switch the old behaviour holds and a kernel app records nothing of it.
    const loose = await push('fsm-loose', form(manifest(), 'worker.js', scopeObject));
    expect(await stored(loose, 'fsm-loose')).not.toHaveProperty('platformKernelScope');
  });

  it('refuses a version with no kernel scope over an install that runs one, through the real push route (K-74)', async () => {
    const required = createControlPlaneApi({
      host,
      authenticate: UNSAFE_devPlatformActorAuth(),
      deployVertical: async () => {},
      brokerHandOffRequired: true,
      fetchVerticalModules: async (ref) => (deployed.find((d) => d.ref === ref)?.bundle.modules ?? []) as never,
    });
    const pushRequired = (slug: string, fd: FormData) => required.request(`/verticals/${slug}/deploy`, { method: 'POST', headers: auth, body: fd });
    const broker = `globalThis[Symbol.for("${PLATFORM_DELIVERY_BROKER_KEY}")] ??= () => null;`;
    const kernelBody = `${broker} class S { init() { this.sql.exec("${KERNEL_SCOPE_MARK} (id TEXT)"); } async ${PLATFORM_BROKER_SWEEP_HANDOFF_MARK}() {} } export default {}`;
    // A current kernel app is accepted, and an install is bound to it.
    const kernel = await pushRequired('fsm-flip', form(manifest(), 'worker.js', kernelBody));
    expect(kernel.status).toBe(201);
    const versionId = ((await kernel.json()) as { id: string }).id;
    const tenant = tenantId.parse(ulid());
    const sid = scopeId.parse(ulid());
    await host.admin.createTenant(staff, { id: tenant, slug: `flip-${tenant.toLowerCase()}`, name: 'Flip' });
    await host.provisionScope(staff, { tenantId: tenant, scopeId: sid, vertical: 'fsm-flip' });
    await host.admin.activateScope(staff, tenant, sid);
    await host.admin.bindScopeVersion(staff, tenant, sid, versionId);
    // The same app with no kernel scope: the install may hold undelivered rows, so it is refused, in the words for it.
    const flip = await pushRequired('fsm-flip', form(manifest({ version: '0.2.0' }), 'worker.js', 'export default { fetch() {} }'));
    expect(flip.status).toBe(422);
    expect(((await flip.json()) as { detail: string }).detail).toMatch(/no kernel scope, but installs of this app may run one/);
    // An app that never had a scope, with no install in the way, is accepted; and the install of a kernel app is not what blocks another app.
    expect((await pushRequired('fsm-never', form(manifest(), 'worker.js', 'export default { fetch() {} }'))).status).toBe(201);
  });

  it('refuses to pin an install that runs a kernel scope onto a version with none, through the real pin route (K-74)', async () => {
    const required = createControlPlaneApi({
      host,
      authenticate: UNSAFE_devPlatformActorAuth(),
      deployVertical: async () => {},
      brokerHandOffRequired: true,
      fetchVerticalModules: async (ref) => (deployed.find((d) => d.ref === ref)?.bundle.modules ?? []) as never,
    });
    const pushRequired = (fd: FormData) => required.request('/verticals/fsm-pin/deploy', { method: 'POST', headers: auth, body: fd });
    const broker = `globalThis[Symbol.for("${PLATFORM_DELIVERY_BROKER_KEY}")] ??= () => null;`;
    const kernelBody = `${broker} class S { init() { this.sql.exec("${KERNEL_SCOPE_MARK} (id TEXT)"); } async ${PLATFORM_BROKER_SWEEP_HANDOFF_MARK}() {} } export default {}`;
    // With nothing installed a version with no kernel scope is accepted; then a kernel version, which an install runs.
    const free = ((await (await pushRequired(form(manifest(), 'worker.js', 'export default { fetch() {} }'))).json()) as { id: string }).id;
    const kernel = ((await (await pushRequired(form(manifest({ version: '0.2.0' }), 'worker.js', kernelBody))).json()) as { id: string }).id;
    const tenant = tenantId.parse(ulid());
    const sid = scopeId.parse(ulid());
    await host.admin.createTenant(staff, { id: tenant, slug: `pin-${tenant.toLowerCase()}`, name: 'Pin' });
    await host.provisionScope(staff, { tenantId: tenant, scopeId: sid, vertical: 'fsm-pin' });
    await host.admin.activateScope(staff, tenant, sid);
    await host.admin.bindScopeVersion(staff, tenant, sid, kernel);
    const pin = (versionId: string) =>
      required.request(`/tenants/${tenant}/scopes/${sid}/version`, { method: 'POST', headers: { ...auth, 'content-type': 'application/json' }, body: JSON.stringify({ versionId }) });
    const refused = await pin(free);
    expect(refused.status).toBe(422);
    expect(((await refused.json()) as { detail: string }).detail).toMatch(/no kernel scope, but installs of this app may run one/);
    // The record rides the versions list, for the console: only the platform's own mark reads false.
    const listed = await host.admin.listVersions(staff, 'fsm-pin');
    expect([listed.find((v) => v.id === free)?.kernelScope, listed.find((v) => v.id === kernel)?.kernelScope ?? null]).toEqual([false, null]);
  });

  it('refuses to promote a version with no kernel scope over installs that run one before anything is uploaded or moved (K-74)', async () => {
    const required = createControlPlaneApi({
      host,
      authenticate: UNSAFE_devPlatformActorAuth(),
      deployVertical: async (ref, bundle) => {
        deployed.push({ ref, bundle: bundle as never });
      },
      brokerHandOffRequired: true,
      fetchVerticalModules: async (ref) => (deployed.find((d) => d.ref === ref)?.bundle.modules ?? []) as never,
    });
    const pushR = (fd: FormData) => required.request('/verticals/fsm-prom/deploy', { method: 'POST', headers: auth, body: fd });
    const promoteR = (versionId: string) =>
      required.request('/verticals/fsm-prom/channels/prod/promote', { method: 'POST', headers: { ...auth, 'content-type': 'application/json' }, body: JSON.stringify({ versionId }) });
    const broker = `globalThis[Symbol.for("${PLATFORM_DELIVERY_BROKER_KEY}")] ??= () => null;`;
    const kernelBody = `${broker} class S { init() { this.sql.exec("${KERNEL_SCOPE_MARK} (id TEXT)"); } async ${PLATFORM_BROKER_SWEEP_HANDOFF_MARK}() {} } export default {}`;
    const free = ((await (await pushR(form(manifest(), 'worker.js', 'export default { fetch() {} }'))).json()) as { id: string }).id;
    const kernel = ((await (await pushR(form(manifest({ version: '0.2.0' }), 'worker.js', kernelBody))).json()) as { id: string }).id;
    { const r = await promoteR(kernel); expect(r.status, await r.clone().text()).toBe(200); }
    const tenant = tenantId.parse(ulid());
    const sid = scopeId.parse(ulid());
    await host.admin.createTenant(staff, { id: tenant, slug: `prom-${tenant.toLowerCase()}`, name: 'Prom' });
    await host.provisionScope(staff, { tenantId: tenant, scopeId: sid, vertical: 'fsm-prom' });
    await host.admin.activateScope(staff, tenant, sid);
    await host.admin.bindScopeVersion(staff, tenant, sid, kernel);
    const uploads = deployed.length;
    const refused = await promoteR(free);
    expect(refused.status).toBe(422);
    expect(((await refused.json()) as { detail: string }).detail).toMatch(/no kernel scope, but installs of this app may run one.*Nothing was uploaded and nothing moved/);
    // Nothing was uploaded, and the channel is where it was.
    expect(deployed.length).toBe(uploads);
    expect((await host.admin.listChannels(staff, 'fsm-prom')).find((ch) => ch.channel === 'prod')?.versionId).toBe(kernel);
    // Serving the version already served is never refused by this check.
    expect((await promoteR(kernel)).status).not.toBe(422);
  });

  /**
   * #2071 (Codex r2): a reconcile tops holders up to the shapes in the REVIEWED registry of the
   * version it reaches, the object the permission digest covers, and nothing a vertical names
   * at run time. A version whose reviewed registry declares a shape SHARING delivers it sharing,
   * so the kernel reconciles nothing for it.
   */
  it('a reconcile carries the reached version’s reviewed entity-grant shapes, and only those (#2071)', async () => {
    const sharing = { entityType: 'list', permissions: ['list:contribute'] };
    const bootstrap = { entityType: 'owner', permissions: ['list:manage'], bootstrap: true, holder: 'self' };
    const res = await push(
      'fsm-shapes',
      form(manifest({ registry: { permissions: [], roles: [], entityGrants: [sharing, bootstrap] } })),
    );
    expect(res.status).toBe(201);
    const v = await res.json();
    expect(await reviewedEntityGrants(host.admin, staff, 'fsm-shapes', v.id)).toEqual([sharing, bootstrap]);
    const gather = {
      listEntitlements: async () => [],
      listIdentityLinks: async () => [],
      listConnectionGrants: async () => [],
      connectionSealingKeys: async () => [],
      versionManifest: (actor: never, slug: string, id: string) => host.admin.versionManifest(actor, slug, id),
    };
    const scope = { tenantId: tenantId.parse(ulid()), id: scopeId.parse(ulid()), vertical: 'fsm-shapes' };
    expect((await reconcilePayloadFor(gather, staff, scope, v.id)).entityGrants).toEqual([sharing, bootstrap]);
    // No version the platform can name: no shapes at all, so nothing is reconciled.
    expect(await reconcilePayloadFor(gather, staff, scope)).not.toHaveProperty('entityGrants');
    // A version the platform does not hold is refused, never read as "no shapes".
    await expect(reviewedEntityGrants(host.admin, staff, 'fsm-shapes', ulid())).rejects.toThrow(/unknown version/);
  });

  it('refuses a contradictory declaration at push, 422, before anything is uploaded (#1902)', async () => {
    const before = deployed.length;
    const unbound = await push('fsm-sweep-no', form(manifest({ schedules, sweeperClasses: ['SweeperDO'] })));
    expect(unbound.status, await unbound.clone().text()).toBe(422);
    expect(JSON.stringify(await unbound.json())).toMatch(/no Durable Object binding names that class/);
    // An older CLI's half-match: the convention cannot tell, so it refuses rather than guess.
    const half = await push(
      'fsm-sweep-no',
      form(
        manifest({
          schedules,
          doClasses: ['ScopeDO', 'Timer'],
          bindings: [...manifest().bindings, { type: 'durable_object_namespace', name: 'SWEEPER', class_name: 'Timer' }],
        }),
      ),
    );
    expect(half.status).toBe(422);
    expect(deployed.length).toBe(before);
  });

  it('refuses to supply a sweeper to a bundle that registers no scope host for it, 422, uploading nothing (#1646)', async () => {
    const before = deployed.length;
    // A bundle on a vertical-host that predates the registry: the supplied sweeper would get no
    // host and no roster, so the schedules would go unrun with no error anywhere.
    const res = await push('fsm-sweep-hostless', form(manifest({ schedules, sweeperClasses: [] })));
    expect(res.status, await res.clone().text()).toBe(422);
    expect(JSON.stringify(await res.json())).toMatch(/this bundle registers none/);
    expect(deployed.length).toBe(before);
  });

  it('never takes the decision from the push: a CLI cannot claim the platform sweeper (#1902)', async () => {
    const res = await push('fsm-sweep-claim', form(manifest({ platformSweeper: true })));
    expect(res.status).toBe(201);
    const v = await res.json();
    expect('supplySweeper' in deployed.at(-1)!.bundle).toBe(false);
    expect(await recorded(v.verticalSlug, v.id)).toMatchObject({ platformSweeper: false });
  });

  it('records the push origin the CLI reports, and tolerates a malformed one', async () => {
    // The CI push: the CLI detects the GitHub Actions runner and sends where it built from.
    // The gate receipt rides with it (#955) — the platform never sees the linted source, so
    // this stored field is the only record that the layer rules ran (or were skipped).
    const fd = form(manifest());
    fd.set('origin', JSON.stringify({ source: 'git', gitRepo: 'acme/fsm2', gitCommit: 'deadbeef', gitRef: 'main', gate: 'skipped' }));
    const res = await push('fsm2', fd);
    expect(res.status).toBe(201);
    const version = await res.json();
    const versions = (await (await app.request('/verticals/fsm2/versions', { headers: auth })).json()).entries;
    expect(versions.find((v: { id: string }) => v.id === version.id)?.origin).toEqual({
      source: 'git', gitRepo: 'acme/fsm2', gitCommit: 'deadbeef', gitRef: 'main', gate: 'skipped',
    });

    // Provenance is a label, never authority — garbage in the field must not fail the push.
    const bad = form(manifest({ version: '0.1.1' }));
    bad.set('origin', 'not json at all');
    const res2 = await push('fsm2', bad);
    expect(res2.status).toBe(201);
    const v2 = await res2.json();
    const after = (await (await app.request('/verticals/fsm2/versions', { headers: auth })).json()).entries;
    expect(after.find((v: { id: string }) => v.id === v2.id)?.origin ?? null).toBeNull();
  });

  it('forwards compatibility flags to the uploader (nodejs_compat must survive)', async () => {
    const res = await push('flagsdemo', form(manifest({ compatibilityFlags: ['nodejs_compat'] })));
    expect(res.status).toBe(201);
    expect(deployed.at(-1)!.bundle.compatibilityFlags).toEqual(['nodejs_compat']);
  });

  /**
   * Static assets (#340). The bytes are inert and public, so they are accepted; their
   * content-address is a dedup key shared by the whole dispatch namespace, so it is
   * verified. Everything below is that one distinction, exercised.
   */
  describe('static assets', () => {
    const bytes = (s: string) => new TextEncoder().encode(s);
    /** A form carrying modules AND `asset:`-prefixed parts, with honest hashes by default. */
    async function formWithAssets(
      files: { path: string; body: string; contentType?: string }[],
      over: Record<string, unknown> = {},
      corrupt?: (rows: { path: string; hash: string; size: number; contentType: string }[]) => void,
    ): Promise<FormData> {
      const rows = [];
      for (const f of files) {
        rows.push({
          path: f.path,
          hash: await assetHash(bytes(f.body), f.path),
          size: bytes(f.body).byteLength,
          contentType: f.contentType ?? 'text/html; charset=utf-8',
        });
      }
      corrupt?.(rows);
      const fd = form(manifest({ assets: { ...over, files: rows } }));
      for (const f of files) {
        const part = `asset:${f.path}`;
        fd.set(part, new Blob([f.body], { type: f.contentType ?? 'text/html; charset=utf-8' }), part);
      }
      return fd;
    }

    it('splits asset parts from module parts and forwards the verified bytes', async () => {
      const res = await push(
        'assetdemo',
        await formWithAssets(
          [
            { path: '/index.html', body: '<!doctype html>' },
            { path: '/assets/app.js', body: 'console.log(1)', contentType: 'text/javascript' },
          ],
          { notFoundHandling: 'single-page-application', runWorkerFirst: ['/api/*'] },
        ),
      );
      expect(res.status).toBe(201);
      const bundle = deployed.at(-1)!.bundle as unknown as {
        modules: unknown[];
        assets: { notFoundHandling: string; runWorkerFirst: string[]; files: { path: string; content?: Uint8Array }[] };
      };
      // The worker module is still exactly one — an asset part never enters the code path.
      expect(bundle.modules).toHaveLength(1);
      expect(bundle.assets.files.map((f) => f.path).sort()).toEqual(['/assets/app.js', '/index.html']);
      expect(bundle.assets.notFoundHandling).toBe('single-page-application');
      expect(bundle.assets.runWorkerFirst).toEqual(['/api/*']);
      const index = bundle.assets.files.find((f) => f.path === '/index.html')!;
      expect(new TextDecoder().decode(index.content!)).toBe('<!doctype html>');
    });

    it('REFUSES bytes that do not match their declared hash — the dedup key is namespace-wide', async () => {
      // The attack this closes: store content under a hash it does not have, and a DIFFERENT
      // vertical whose asset legitimately hashes there could serve these bytes instead.
      const fd = await formWithAssets([{ path: '/index.html', body: '<!doctype html>' }], {}, (rows) => {
        rows[0]!.hash = 'f'.repeat(32);
      });
      const res = await push('poisondemo', fd);
      expect(res.status).toBe(400);
      expect((await res.json()).error).toMatch(/does not match its declared content hash/);
    });

    it('refuses a declared size the bytes do not have', async () => {
      const fd = await formWithAssets([{ path: '/index.html', body: 'abc' }], {}, (rows) => {
        rows[0]!.size = 999;
      });
      expect((await push('sizedemo', fd)).status).toBe(400);
    });

    it('refuses a manifest entry with no uploaded part, and a part in no manifest', async () => {
      const missing = form(
        manifest({ assets: { files: [{ path: '/gone.html', hash: 'a'.repeat(32), size: 1, contentType: 'text/html' }] } }),
      );
      expect((await push('missingdemo', missing)).status).toBe(400);

      const extra = await formWithAssets([{ path: '/index.html', body: 'x' }]);
      extra.set('asset:/stowaway.js', new Blob(['x'], { type: 'text/javascript' }), 'asset:/stowaway.js');
      const res = await push('extrademo', extra);
      expect(res.status).toBe(400);
      expect((await res.json()).error).toMatch(/absent from the manifest/);
    });

    it('a vertical that declares no assets forwards no assets block', async () => {
      expect((await push('plaindemo', form(manifest()))).status).toBe(201);
      expect((deployed.at(-1)!.bundle as { assets?: unknown }).assets).toBeUndefined();
    });
  });

  it('carries a pushed vertical’s declared envSpec into the registry', async () => {
    const envSpec = [
      { key: 'API_TOKEN', description: 'Upstream API credential', secret: true, required: true },
      { key: 'PUBLIC_ORIGIN', description: 'The public URL', required: false, secret: false },
    ];
    const res = await push('cfgdemo', form(manifest({ envSpec })));
    expect(res.status).toBe(201);
    // The registry now carries the spec — a defaulted, validated round-trip — so the
    // dashboard renders a config form for this pushed vertical exactly like a builtin.
    const registered = (await host.admin.listVerticals(staff)).find((v) => v.slug === 'cfgdemo');
    expect(registered?.envSpec).toBeDefined();
    expect(registered?.envSpec?.map((s) => s.key)).toEqual(['API_TOKEN', 'PUBLIC_ORIGIN']);
    expect(registered?.envSpec?.find((s) => s.key === 'API_TOKEN')?.secret).toBe(true);
  });

  it('carries declared surfaces to the registry, and warns when a bound surface is dropped', async () => {
    // First push declares both surfaces — the registry carries them (K-26; the
    // dashboard's hostname-binding picker), like envSpec: metadata, never behavior.
    const surfaces = [
      { name: 'app', label: 'Acme CRM' },
      { name: 'eka', label: 'EKA — ekonomernas avstämning' },
    ];
    const first = await push('surfy', form(manifest({ surfaces })));
    expect(first.status).toBe(201);
    expect((await first.json()).warnings).toBeUndefined();
    const registered = (await host.admin.listVerticals(staff)).find((v) => v.slug === 'surfy');
    expect(registered?.surfaces).toEqual(surfaces);

    // A hostname is bound to surface 'eka' of a scope running the vertical...
    const t = tenantId.parse(ulid());
    const sc = scopeId.parse(ulid());
    await host.admin.createTenant(staff, { id: t, slug: 'surfy-co', name: 'Surfy' });
    await host.provisionScope(staff, { tenantId: t, scopeId: sc, vertical: 'surfy', jurisdiction: 'global' });
    await host.admin.activateScope(staff, t, sc);
    await host.admin.bindHostname(staff, {
      hostname: 'crm-eka.global.substrat.run', tenantId: t, scopeId: sc, surface: 'eka', region: null, canonical: true,
    });

    // ...so a version that stops declaring 'eka' pushes fine but NAMES the drift —
    // the URL keeps resolving (routing never keys on the declaration); the warning is
    // the same spirit as the permission-surface gate, advisory tier.
    const second = await push('surfy', form(manifest({ version: '0.1.1', surfaces: [surfaces[0]] })));
    expect(second.status).toBe(201);
    const body = await second.json();
    expect(body.warnings).toHaveLength(1);
    expect(body.warnings[0]).toContain('crm-eka.global.substrat.run');
    expect(body.warnings[0]).toContain(`surface 'eka'`);

    // A push declaring NOTHING opts out of the check — no warning, not a false one.
    const third = await push('surfy', form(manifest({ version: '0.1.2' })));
    expect((await third.json()).warnings).toBeUndefined();

    // A malformed declaration is refused at the Zod boundary, like any manifest field.
    expect((await push('surfy', form(manifest({ version: '0.1.3', surfaces: [{ name: '' }] })))).status).toBe(400);
  });

  /**
   * The workspace pin (package.json `substrat.tenant`) travels with the push and is
   * HONORED for staff: the claim lands prefixed and owned exactly as the equivalent
   * builder push — not platform-owned with the pin silently dropped. This is the
   * dual-hat footgun: staff auth is a superset tried first, so an account on the
   * staff roster can never push as a builder, and before this its pinned pushes
   * claimed slugs the pinned workspace could neither see nor self-serve.
   */
  describe('the pinned workspace on a staff push', () => {
    const sesamy = tenantId.parse(ulid());
    beforeAll(async () => {
      await host.admin.createTenant(staff, { id: sesamy, slug: 'sesamy', name: 'Sesamy' });
    });
    const pinned = (slug: string, pin: string, over: Record<string, unknown> = {}) => {
      const fd = form(manifest(over));
      fd.set('tenant', pin);
      return push(slug, fd);
    };

    it('claims the slug for the pinned tenant — prefixed, owned, self-admitting', async () => {
      const res = await pinned('crm', 'sesamy');
      expect(res.status).toBe(201);
      // Prefixed like a builder push, and ADMITTED: owned + unlisted is a PRIVATE
      // vertical, so the version self-admits instead of waiting for a staff vouch.
      expect(await res.json()).toMatchObject({ verticalSlug: 'sesamy/crm', admission: 'admitted' });
      const row = (await host.admin.listVerticals(staff)).find((v) => v.slug === 'sesamy/crm');
      expect(row?.ownerTenant).toBe(sesamy);
    });

    it('accepts the tenant ID as the pin, and a re-push is idempotent', async () => {
      const res = await pinned('crm', sesamy, { version: '0.1.1' });
      expect(res.status).toBe(201);
      expect(await res.json()).toMatchObject({ verticalSlug: 'sesamy/crm', admission: 'admitted' });
    });

    it('keeps a legacy BARE row owned by the pin addressable as itself', async () => {
      // A hand-registered bare slug owned by the tenant (predates prefixed claims):
      // the pinned push lands on it rather than forking a prefixed twin.
      await app.request('/verticals', {
        method: 'POST',
        headers: { ...auth, 'content-type': 'application/json' },
        body: JSON.stringify({ slug: 'legacy', name: 'legacy', source: 'cli', ownerTenant: sesamy }),
      });
      const res = await pinned('legacy', 'sesamy');
      expect(res.status).toBe(201);
      expect(await res.json()).toMatchObject({ verticalSlug: 'legacy', admission: 'admitted' });
    });

    it('404s an unknown workspace pin instead of guessing an owner', async () => {
      expect((await pinned('crm', 'nope')).status).toBe(404);
    });

    it('refuses to silently fork a platform-owned bare name; --allow-fork claims it prefixed (#388)', async () => {
      // 'fsm' was claimed platform-owned by the unpinned test above; the pinned push of
      // the same bare name would land under the tenant prefix — a SECOND same-named
      // lineage whose pushes the existing installs never see (the "two manyfolds" bug).
      // Refused with the fix named, before any upload...
      const before = deployed.length;
      const refused = await pinned('fsm', 'sesamy');
      expect(refused.status).toBe(409);
      const err = (await refused.json()).error;
      expect(err).toContain(`'sesamy/fsm'`);
      expect(err).toContain('--allow-fork');
      expect(deployed.length).toBe(before); // nothing reached the namespace
      // ...and landing only as a deliberate choice. No clobber either way: the bare
      // row stays platform-owned, the acked claim is prefixed.
      const fd = form(manifest());
      fd.set('tenant', 'sesamy');
      fd.set('allowFork', '1');
      const acked = await push('fsm', fd);
      expect(acked.status).toBe(201);
      expect(await acked.json()).toMatchObject({ verticalSlug: 'sesamy/fsm' });
      const bare = (await host.admin.listVerticals(staff)).find((v) => v.slug === 'fsm');
      expect(bare?.ownerTenant).toBeNull();
    });

    it('an unpinned staff push keeps the platform-owned behavior; the platform built it, so it is admitted as a build (D-84)', async () => {
      const res = await push('plain', form(manifest()));
      expect(res.status).toBe(201);
      expect(await res.json()).toMatchObject({ verticalSlug: 'plain', admission: 'admitted', admissionNote: PLATFORM_BUILD_ADMISSION_NOTE });
    });

    it("refuses a slug that would deploy under a platform worker's script name, before any upload (#1923)", async () => {
      const before = deployed.length;
      for (const slug of ['substrat-router', 'substrat-router-test', 'substrat-control-plane']) {
        const res = await push(slug, form(manifest()));
        expect(res.status, slug).toBe(422);
        expect((await res.json()).error, slug).toContain('platform');
      }
      expect(deployed.length).toBe(before); // nothing reached the namespace
      expect((await host.admin.listVerticals(staff)).map((v) => v.slug)).not.toContain('substrat-router');
      // The twin: a near miss deploys.
      expect((await push('substrat-routers', form(manifest()))).status).toBe(201);
      // Registration refuses the same names on the host itself, whatever door it is called from.
      await expect(host.admin.registerVertical(staff, { slug: 'substrat/router', name: 'x', source: 'cli' })).rejects.toThrow(/platform/);
    });
  });

  it('surfaces an upload throw with no upstream status as a 502 with detail, not a blank 500', async () => {
    const boom = createControlPlaneApi({
      host,
      authenticate: UNSAFE_devPlatformActorAuth(),
      deployVertical: async () => {
        throw new Error('WfP upload failed (500): namespace unreachable');
      },
    });
    const res = await boom.request('/verticals/boom/deploy', { method: 'POST', headers: auth, body: form(manifest()) });
    expect(res.status).toBe(502);
    expect((await res.json()).detail).toMatch(/WfP upload failed/);
  });

  it('answers a bad-bundle rejection (upstream 4xx) as a 422, not a 502 that reads as an outage (#307)', async () => {
    const boom = createControlPlaneApi({
      host,
      authenticate: UNSAFE_devPlatformActorAuth(),
      deployVertical: async () => {
        // A module-top-level throw surfaces as CF 10021 inside a 400 — the builder's own
        // script, well-formed HTTP but refused.
        throw new DeployUploadError(400, "WfP upload failed (400): {\"errors\":[{\"code\":10021,\"message\":\"Uncaught Error: api catalog drift\"}]}");
      },
    });
    const res = await boom.request('/verticals/boom/deploy', { method: 'POST', headers: auth, body: form(manifest()) });
    expect(res.status).toBe(422);
    const body = await res.json();
    expect(body.error).toBe('deploy rejected');
    expect(body.detail).toMatch(/api catalog drift/);
  });

  it('keeps an upstream 5xx (a platform failure) as a 502', async () => {
    const boom = createControlPlaneApi({
      host,
      authenticate: UNSAFE_devPlatformActorAuth(),
      deployVertical: async () => {
        throw new DeployUploadError(503, 'WfP upload failed (503): upstream unavailable');
      },
    });
    const res = await boom.request('/verticals/boom/deploy', { method: 'POST', headers: auth, body: form(manifest()) });
    expect(res.status).toBe(502);
    expect((await res.json()).error).toBe('deploy upload failed');
  });

  it('lands a failed upload as a durable ops-failure row, reference extracted and searchable (#559)', async () => {
    const boom = createControlPlaneApi({
      host,
      authenticate: UNSAFE_devPlatformActorAuth(),
      deployVertical: async () => {
        // The founding shape: Cloudflare's redacted fault, reference and all.
        throw new DeployUploadError(500, 'WfP upload failed (500): internal error; reference = deadbeef123ref');
      },
    });
    const res = await boom.request('/verticals/opsfail/deploy', { method: 'POST', headers: auth, body: form(manifest()) });
    expect(res.status).toBe(502);

    // The lookup a CI log's `reference = <id>` line lands on — extracted transport-side,
    // so the caller never had to pass it separately.
    const found = await (await boom.request('/ops-failures?reference=deadbeef123ref', { headers: auth })).json();
    expect(found.entries.length).toBe(1);
    expect(found.entries[0].operation).toBe('deploy.upload');
    expect(found.entries[0].stage).toBe('wfp-upload');
    expect(found.entries[0].vertical).toBe('opsfail');
    expect(found.entries[0].status).toBe(502);
    expect(found.entries[0].message).toMatch(/internal error/);

    // The vertical-scoped read the console's failures strip uses, newest first.
    const byVertical = await (await boom.request('/ops-failures?vertical=opsfail', { headers: auth })).json();
    expect(byVertical.entries.length).toBeGreaterThanOrEqual(1);
    expect(byVertical.entries[0].reference).toBe('deadbeef123ref');
  });

  it('records a bad-bundle 422 too — the builder-facing failure view lists those (#559)', async () => {
    const boom = createControlPlaneApi({
      host,
      authenticate: UNSAFE_devPlatformActorAuth(),
      deployVertical: async () => {
        throw new DeployUploadError(400, 'WfP upload failed (400): Uncaught Error: top-level throw');
      },
    });
    const res = await boom.request('/verticals/opsfail422/deploy', { method: 'POST', headers: auth, body: form(manifest()) });
    expect(res.status).toBe(422);
    const rows = await (await boom.request('/ops-failures?vertical=opsfail422', { headers: auth })).json();
    expect(rows.entries.length).toBe(1);
    expect(rows.entries[0].status).toBe(422);
    // No upstream reference in the message ⇒ the column stays null, never a bogus match.
    expect(rows.entries[0].reference).toBeNull();
  });

  it("forwards a vertical's own D1 binding (with its database id) to the uploader", async () => {
    const res = await push(
      'd1demo',
      form(
        manifest({
          bindings: [
            { type: 'durable_object_namespace', name: 'SCOPE', class_name: 'ScopeDO' },
            { type: 'd1', name: 'AUTH_DB', id: 'db-abc-123' },
          ],
        }),
      ),
    );
    expect(res.status).toBe(201);
    const forwarded = deployed.at(-1)!.bundle.bindings;
    expect(forwarded).toContainEqual({ type: 'd1', name: 'AUTH_DB', id: 'db-abc-123' });
  });

  it('refuses a CONTROL_PLANE binding — the sandbox contract (403)', async () => {
    const res = await push(
      'evil',
      form(manifest({ bindings: [{ type: 'durable_object_namespace', name: 'CONTROL_PLANE', class_name: 'ControlPlaneDO' }] })),
    );
    expect(res.status).toBe(403);
    // The problem document's code comes from the throw's own declaration, not a pattern row.
    expect((await res.json()).code).toBe('forbidden');
  });

  it('refuses a cross-script DO binding (403)', async () => {
    const res = await push(
      'evil',
      form(manifest({ bindings: [{ type: 'durable_object_namespace', name: 'X', class_name: 'ScopeDO', script_name: 'substrat-control-plane' }] })),
    );
    expect(res.status).toBe(403);
  });

  it('refuses a service binding to a platform worker (403)', async () => {
    const res = await push('evil', form(manifest({ bindings: [{ type: 'service', name: 'CP' }] })));
    expect(res.status).toBe(403);
  });

  it("refuses a push declaring another vertical's entitlement key before anything is uploaded, and takes its own and an engine's (#2388)", async () => {
    const before = deployed.length;
    const res = await push('fsm-keys', form(manifest({ entitlements: ['fsm-keys', 'crm'] })));
    expect(res.status).toBe(422);
    expect(await res.text()).toMatch(/entitlement 'crm' is not declarable by 'fsm-keys'/);
    expect(deployed).toHaveLength(before);
    expect((await host.admin.listVerticals(staff)).map((v) => v.slug)).not.toContain('fsm-keys');
    const ok = await push('fsm-keys', form(manifest({ entitlements: ['fsm-keys', 'protocol'] })));
    expect(ok.status).toBe(201);
  });

  it("refuses to register a vertical named for a plan SKU a tenant-provisioner declares, and takes any other name (#2388)", async () => {
    await host.admin.registerVertical(staff, { slug: 'sku-console', name: 'Console', source: 'cli', entitlements: ['flows'] });
    await host.admin.setVerticalTenantProvisioner(staff, 'sku-console', true);
    const res = await push('flows', form(manifest()));
    expect(res.status).toBe(422);
    expect(await res.text()).toMatch(/'flows' is not available as an app name/);
    expect((await push('flows-2', form(manifest()))).status).toBe(201);
  });

  it('reserves the SKUs of a manager that only declares provisions, but not its own slug or an engine key (#2388)', async () => {
    await host.admin.registerVertical(staff, {
      slug: 'pre-console',
      name: 'Pre',
      source: 'cli',
      entitlements: ['pre-console', 'invoicing', 'vault'],
      provisions: ['managed'],
    });
    expect((await push('vault', form(manifest()))).status).toBe(422);
    // Always declarable by their holders, so they must not block a name.
    expect((await push('invoicing', form(manifest()))).status).toBe(201);
  });

  it('400s when the entry module is not among the uploaded files', async () => {
    const res = await push('fsm', form(manifest({ entry: 'missing.js' })));
    expect(res.status).toBe(400);
  });

  it('501s when deploy is not configured on the control plane', async () => {
    const bare = createControlPlaneApi({ host, authenticate: UNSAFE_devPlatformActorAuth() });
    const res = await bare.request('/verticals/fsm/deploy', { method: 'POST', headers: auth, body: form(manifest()) });
    expect(res.status).toBe(501);
  });
});

/**
 * Builder authz (builder-plane.md §4). A second principal kind — a tenant user — on
 * the same surface, confined to the vertical-management routes and to the verticals
 * their tenant OWNS (the `owner_tenant` column, Phase 1b). Staff remain a superset.
 *
 * The builder session is stubbed by a test header (the real reader — session → user →
 * selected tenant — wires in a later phase; this package holds no identity provider).
 * Staff requests carry `x-platform-actor`; builder requests carry only `x-test-builder`,
 * so staff auth is tried and declines before the builder path runs.
 */
describe('control-plane API — the service→dimensions resolver (#1231)', () => {
  let dir: string;
  let host: SqliteScopeHost;
  const staff = platformActorId.parse(ulid());
  const asStaff = { [DEV_ACTOR_HEADER]: staff, 'content-type': 'application/json' };
  const T = tenantId.parse(ulid());
  const OTHER = tenantId.parse(ulid());
  const BUILDER_HEADER = 'x-test-builder';

  const appOf = () =>
    createControlPlaneApi({
      host,
      authenticate: UNSAFE_devPlatformActorAuth(),
      authenticateBuilder: (req: Request) =>
        req.headers.get(BUILDER_HEADER)
          ? { actor: platformActorId.parse(ulid()), tenantId: T, tenantSlug: 'acme' }
          : null,
      // Deliberately NO observability reader: the resolver is a directory read and
      // must answer without a telemetry backend configured.
    });

  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), 'cp-svc-refs-'));
    host = new SqliteScopeHost({ dir });
    await host.admin.createTenant(staff, { id: T, slug: 'acme', name: 'Acme' });
    await host.admin.createTenant(staff, { id: OTHER, slug: 'rival', name: 'Rival' });
    for (const [slug, owner] of [
      ['acme/helpdesk', T],
      ['rival/crm', OTHER],
    ] as const) {
      await host.admin.registerVertical(staff, { slug, name: slug, source: 'cli', ownerTenant: owner });
    }
    const pub = async (slug: string, version: string, ref: string | null): Promise<string> => {
      const id = ulid();
      await host.admin.publishVersion(staff, {
        id, verticalSlug: slug, version,
        manifestDigest: `m-${version}`, permissionDigest: 'p', migrationDigest: 'g',
        deploymentRef: ref,
      });
      await host.admin.admitVersion(staff, id);
      return id;
    };
    const v1 = await pub('acme/helpdesk', '0.1.0', 'acme-helpdesk-v1ref');
    await pub('acme/helpdesk', '0.0.9', null); // never deployed — no service, no entry
    await pub('rival/crm', '9.0.0', 'rival-crm-v9ref');
    // The stable serving script, named by the registry row itself.
    await host.admin.setVerticalServing(staff, 'acme/helpdesk', {
      ref: 'acme-helpdesk',
      versionId: v1,
      doClasses: ['ScopeDO'],
      migrationTag: 'v1',
    });
  });
  afterAll(async () => {
    await host.close();
    rmSync(dir, { recursive: true, force: true });
  });

  it('answers a staff read for one tenant: the serving ref from the registry row, plus each deployed archive ref', async () => {
    const res = await appOf().request(`/service-refs?tenantId=${T}`, { headers: asStaff });
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      entries: { service: string; role: string; stamp: { vertical: string; version: string }; versionLabel: string | null }[];
      verticalsTruncated: boolean;
    };
    const services = body.entries.map((e) => `${e.role}:${e.service}`).sort();
    expect(services).toEqual(['archive:acme-helpdesk-v1ref', 'serving:acme-helpdesk']);
    const serving = body.entries.find((e) => e.role === 'serving')!;
    expect(serving.stamp.vertical).toBe('acme/helpdesk');
    expect(serving.versionLabel).toBe('0.1.0');
    // The stamp's version is the registry ULID, never the label (#1231's vocabulary).
    expect(serving.stamp.version).toMatch(/^[0-9A-HJKMNP-TV-Z]{26}$/);
    // The rival's services are simply not in this tenant's answer.
    expect(body.entries.some((e) => e.service.includes('rival'))).toBe(false);
    expect(body.verticalsTruncated).toBe(false);
  });

  it('refuses a staff read with NO tenantId — answering fleet-wide on a forgotten param would leak', async () => {
    expect((await appOf().request('/service-refs', { headers: asStaff })).status).toBe(400);
  });

  it("forces a builder's tenant from the principal — asking for another tenant's view returns your own", async () => {
    const res = await appOf().request(`/service-refs?tenantId=${OTHER}`, {
      headers: { [BUILDER_HEADER]: '1' },
    });
    expect(res.status).toBe(200);
    const body = (await res.json()) as { entries: { stamp: { vertical: string } }[] };
    expect(body.entries.length).toBeGreaterThan(0);
    expect(body.entries.every((e) => e.stamp.vertical === 'acme/helpdesk')).toBe(true);
  });

  it("hides an unowned vertical as 404 (K-3), and narrows to an owned one", async () => {
    const app = appOf();
    expect(
      (await app.request(`/service-refs?tenantId=${T}&vertical=rival%2Fcrm`, { headers: asStaff }))
        .status,
    ).toBe(404);
    const res = await app.request(`/service-refs?tenantId=${T}&vertical=acme%2Fhelpdesk`, {
      headers: asStaff,
    });
    expect(res.status).toBe(200);
    expect(((await res.json()) as { entries: unknown[] }).entries.length).toBe(2);
  });
});

describe('control-plane API — builder authz', () => {
  let dir: string;
  let host: SqliteScopeHost;
  let app: ReturnType<typeof createControlPlaneApi>;

  const staff = platformActorId.parse(ulid());
  const acme = tenantId.parse(ulid()); // a builder tenant — owns 'acme-co/helpdesk'
  const other = tenantId.parse(ulid()); // a different builder tenant
  const acmeActor = platformActorId.parse(ulid());
  const otherActor = platformActorId.parse(ulid());
  // The tenant SLUGS form the vertical-id prefix (§5): a bare `helpdesk` push by acme
  // becomes `acme-co/helpdesk`, by other becomes `other-co/helpdesk` — no claim race.
  const acmeSlug = 'acme-co';
  const otherSlug = 'other-co';

  // The stub builder reader: a header names the acting tenant; its audited actor + slug
  // are derived. Anything else is not a builder session (null → fall through to 401).
  const BUILDER_HEADER = 'x-test-builder';
  const builders: Record<string, { actor: ReturnType<typeof platformActorId.parse>; slug: string }> = {
    [acme]: { actor: acmeActor, slug: acmeSlug },
    [other]: { actor: otherActor, slug: otherSlug },
  };
  const authenticateBuilder = (req: Request) => {
    const t = req.headers.get(BUILDER_HEADER);
    const b = t ? builders[t] : undefined;
    return b ? { actor: b.actor, tenantId: tenantId.parse(t!), tenantSlug: b.slug } : null;
  };

  const asStaff = { [DEV_ACTOR_HEADER]: staff, 'content-type': 'application/json' };
  const asBuilder = (t: string) => ({ [BUILDER_HEADER]: t, 'content-type': 'application/json' });
  const call =
    (headers: Record<string, string>) => (path: string, method = 'GET', body?: unknown) =>
      app.request(path, {
        method,
        headers,
        body: body === undefined ? undefined : JSON.stringify(body),
      });
  const staffReq = call(asStaff);
  const acmeReq = call(asBuilder(acme));
  const otherReq = call(asBuilder(other));

  const version = (id: string, slug: string, over: Record<string, unknown> = {}) => ({
    id,
    verticalSlug: slug,
    version: id.toLowerCase(),
    manifestDigest: 'm1',
    permissionDigest: 'p1',
    migrationDigest: 'g1',
    deploymentRef: null,
    ...over,
  });

  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), 'cp-builder-'));
    host = new SqliteScopeHost({ dir });
    app = createControlPlaneApi({
      host,
      authenticate: UNSAFE_devPlatformActorAuth(),
      authenticateBuilder,
      deployVertical: async () => {},
    });
  });
  afterAll(async () => {
    await host.close();
    rmSync(dir, { recursive: true, force: true });
  });

  it('refuses a request that is neither staff nor a builder, fail closed', async () => {
    const res = await app.request('/verticals', { headers: { 'content-type': 'application/json' } });
    expect(res.status).toBe(401);
  });

  it('confines a builder to the vertical-management surface (default-deny)', async () => {
    // None of these are on the builder allowlist — a builder gets 403, not the data.
    // (`/hostnames` and the directory reads under `/scopes` moved ONTO the allowlist,
    // tenant-narrowed — their confinement is covered by their own describes below.)
    expect((await acmeReq('/tenants')).status).toBe(403);
    expect((await acmeReq('/admin-log')).status).toBe(403);
    expect((await acmeReq('/roles')).status).toBe(403);
    // Provisioning an instance is a scope action, not vertical management → 403.
    expect(
      (await acmeReq('/verticals/helpdesk/instances', 'POST', {
        tenantId: acme, scopeId: scopeId.parse(ulid()), owner: ulid(), slug: 'x', name: 'X',
      })).status,
    ).toBe(403);
    // A lineage crossing is not a builder push token's to make (#389): not in BUILDER_ROUTES.
    expect(
      (await acmeReq(`/tenants/${acme}/scopes/${scopeId.parse(ulid())}/rebind-vertical`, 'POST', {
        vertical: 'acme-co/helpdesk',
      })).status,
    ).toBe(403);
  });

  it('narrows the directory reads to the builder’s own tenant (#424 CLI parity)', async () => {
    // The tenants exist in the directory (idempotent across the suite's shared host).
    await host.admin.createTenant(staff, { id: acme, slug: acmeSlug, name: 'Acme' }).catch(() => {});
    await host.admin.createTenant(staff, { id: other, slug: otherSlug, name: 'Other' }).catch(() => {});
    const sAcme = scopeId.parse(ulid());
    const sOther = scopeId.parse(ulid());
    await host.provisionScope(staff, { tenantId: acme, scopeId: sAcme, jurisdiction: 'global', vertical: `${acmeSlug}/helpdesk` });
    await host.provisionScope(staff, { tenantId: other, scopeId: sOther, jurisdiction: 'global', vertical: `${otherSlug}/helpdesk` });

    // GET /scopes: the tenant filter is FORCED to the caller's own — asking for the
    // other tenant's rows still returns only yours (never a 403-vs-data choice).
    const rows = ((await (await acmeReq(`/scopes?tenantId=${other}`)).json()) as { entries: Array<{ id: string }> }).entries;
    expect(rows.map((s) => s.id)).toEqual([sAcme]);

    // Per-scope reads: own tenant answers; a foreign tenant is hidden as 404 (K-3).
    expect((await acmeReq(`/tenants/${acme}/scopes/${sAcme}`)).status).toBe(200);
    expect((await acmeReq(`/tenants/${other}/scopes/${sOther}`)).status).toBe(404);
    expect((await acmeReq(`/tenants/${acme}/scopes/${sAcme}/health`)).status).toBe(200);
    expect((await acmeReq(`/tenants/${other}/scopes/${sOther}/health`)).status).toBe(404);
  });

  it('narrows the ops-failure read to the builder’s own tenant (#559 step 5)', async () => {
    // One row per tenant; the builder's read is FORCED to its own — asking for the
    // other tenant's rows still answers only yours, and rows with no tenant at all
    // (platform-level failures) stay out of a builder's slice.
    await host.admin.recordOpsFailure({
      actor: staff, operation: 'deploy.upload', stage: 'wfp-upload',
      tenantId: acme, scopeId: null, vertical: `${acmeSlug}/helpdesk`,
      status: 422, message: 'deploy rejected: module top-level throw', reference: null,
    });
    await host.admin.recordOpsFailure({
      actor: staff, operation: 'preview.create', stage: 'restore',
      tenantId: other, scopeId: null, vertical: `${otherSlug}/helpdesk`,
      status: 502, message: 'internal error; reference = aaaabbbbccccddddeeeeffff', reference: 'aaaabbbbccccddddeeeeffff',
    });

    const mine = ((await (await acmeReq(`/ops-failures?tenantId=${other}`)).json()) as {
      entries: Array<{ tenantId: string; operation: string }>;
    }).entries;
    expect(mine).toHaveLength(1);
    expect(mine[0]).toMatchObject({ tenantId: acme, operation: 'deploy.upload' });
    // Staff still read across tenants (the console's fleet view).
    const all = ((await (await staffReq('/ops-failures')).json()) as { entries: unknown[] }).entries;
    expect(all.length).toBeGreaterThanOrEqual(2);
  });

  it("narrows the sweep-run read to the builder's own tenant, staff fleet-wide (#1232)", async () => {
    const mineConn = ulid();
    const theirConn = ulid();
    await host.admin.recordSweepRun({
      kind: 'connector', unit: mineConn, outcome: 'ok',
      tenantId: acme, vertical: `${acmeSlug}/helpdesk`,
      operation: 'sweep.connector:scrive', connectionId: mineConn, elapsedMs: 12,
    });
    await host.admin.recordSweepRun({
      kind: 'connector', unit: theirConn, outcome: 'failed',
      tenantId: other, vertical: `${otherSlug}/helpdesk`,
      operation: 'sweep.connector:scrive', connectionId: theirConn, error: 'provider 500',
    });

    // The forced filter: asking for the other tenant's rows still answers only yours.
    const mine = ((await (await acmeReq(`/sweep-runs?tenantId=${other}`)).json()) as {
      entries: Array<{ tenantId: string; connectionId: string; outcome: string }>;
    }).entries;
    expect(mine).toHaveLength(1);
    expect(mine[0]).toMatchObject({ tenantId: acme, connectionId: mineConn, outcome: 'ok' });

    // Staff read fleet-wide, and the filters + cursor envelope hold.
    const all = ((await (await staffReq('/sweep-runs?kind=connector')).json()) as { entries: unknown[] }).entries;
    expect(all.length).toBeGreaterThanOrEqual(2);
    const paged = (await (await staffReq('/sweep-runs?limit=1')).json()) as {
      entries: Array<{ id: string }>;
      nextCursor: string | null;
    };
    expect(paged.entries).toHaveLength(1);
    expect(paged.nextCursor).toBe(paged.entries[0]!.id);
    const byConn = ((await (await staffReq(`/sweep-runs?connectionId=${theirConn}`)).json()) as {
      entries: Array<{ outcome: string; error: string | null }>;
    }).entries;
    expect(byConn).toHaveLength(1);
    expect(byConn[0]).toMatchObject({ outcome: 'failed', error: 'provider 500' });
  });

  it('assigns and revokes an already-defined role, and refuses a builder (#1343)', async () => {
    // The seam #1343 needs so the dashboard can stop keeping its own directory.
    // Defining what a role MEANS is deliberately NOT here — that is a permission
    // change and the permission diff is a human checkpoint; assigning an existing
    // one is per-principal runtime state, the shape §4.5 already treats that way.
    const principal = principalId.parse(ulid());
    await host.admin.defineRole(staff, acme, {
      key: 'member',
      permissions: ['dashboard:read'],
      source: 'vertical',
    } as unknown as Parameters<typeof host.admin.defineRole>[2]);

    expect(
      (await staffReq(`/tenants/${acme}/role-assignments`, 'POST', { principalId: principal, roleKey: 'member' }))
        .status,
    ).toBe(204);

    // Idempotent both ways: a retried assign and a revoke of nothing are no-ops,
    // which is what makes the dashboard's at-least-once call sites safe.
    expect(
      (await staffReq(`/tenants/${acme}/role-assignments`, 'POST', { principalId: principal, roleKey: 'member' }))
        .status,
    ).toBe(204);
    expect(
      (await staffReq(`/tenants/${acme}/role-assignments`, 'DELETE', { principalId: principal, roleKey: 'member' }))
        .status,
    ).toBe(204);
    expect(
      (await staffReq(`/tenants/${acme}/role-assignments`, 'DELETE', { principalId: principal, roleKey: 'member' }))
        .status,
    ).toBe(204);

    // A body naming a SCOPE is refused, not silently downgraded. `assignRole`
    // addresses a scope DO directly when the node carries one — writeScopeTuple →
    // scopeStub(scopeId), no tenant cross-check below — so accepting a body
    // scopeId while pinning only the path's tenant would have written a role
    // tuple into another tenant's scope. Stripping it would be nearly as bad: a
    // caller who believes they scoped an assignment must not silently get a
    // tenant-wide one.
    expect(
      (
        await staffReq(`/tenants/${acme}/role-assignments`, 'POST', {
          principalId: principal,
          roleKey: 'member',
          scopeId: ulid(),
        })
      ).status,
    ).toBe(400);

    // Service/staff only. A builder assigning itself a role is the same class of
    // hole as a builder writing the directory that authenticates builders.
    expect(
      (await acmeReq(`/tenants/${acme}/role-assignments`, 'POST', { principalId: principal, roleKey: 'member' }))
        .status,
    ).toBe(403);
    expect((await acmeReq(`/tenants/${acme}/orgs`)).status).toBe(403);
  });

  it('creates and lists orgs under the addressed tenant, never the body\u2019s (#1343)', async () => {
    const orgId = ulid();
    expect((await staffReq(`/tenants/${acme}/orgs`, 'POST', { id: orgId, slug: 'acme-portal', name: 'Portal' })).status).toBe(
      201,
    );
    const orgs = (await (await staffReq(`/tenants/${acme}/orgs`)).json()) as Array<{ id: string; slug: string }>;
    expect(orgs.map((o) => o.slug)).toContain('acme-portal');

    // The tenant comes from the PATH: a body naming another tenant cannot smuggle
    // an org into it (rule 1 — the actor and the address are never body-supplied).
    const other2 = ulid();
    await staffReq(`/tenants/${acme}/orgs`, 'POST', {
      id: other2,
      slug: 'smuggled',
      name: 'Smuggled',
      tenantId: other,
    });
    const theirs = (await (await staffReq(`/tenants/${other}/orgs`)).json()) as Array<{ slug: string }>;
    expect(theirs.map((o) => o.slug)).not.toContain('smuggled');
  });

  it('serves the issues read and lifecycle to staff, and refuses a builder (#1233)', async () => {
    // Two failures of one shape, one of another — grouped server-side at ingest.
    for (const message of ['provider said no', 'provider said no again']) {
      await host.admin.recordOpsFailure({
        actor: staff, operation: 'intent.connector:issuesprov', stage: 'terminal',
        vertical: `${acmeSlug}/helpdesk`, origin: 'provider', message,
      });
    }
    await host.admin.recordOpsFailure({
      actor: staff, operation: 'intent.connector:issuesprov', stage: 'terminal',
      vertical: `${acmeSlug}/helpdesk`, origin: 'platform', code: 'permission_denied',
      message: 'permission denied',
    });

    // The staff read: grouped, counted, no cursor by design.
    const grouped = (await (await staffReq('/issues?operation=intent.connector:issuesprov')).json()) as {
      entries: Array<{ fingerprint: string; code: string | null; count: number; status: string }>;
    };
    expect(grouped.entries).toHaveLength(2);
    const recurring = grouped.entries.find((e) => e.code === null)!;
    expect(recurring.count).toBe(2);
    expect(recurring.status).toBe('new');
    expect('nextCursor' in grouped).toBe(false);

    // The lifecycle verdict rides the body (the fingerprint embeds U+001F).
    const resolved = await staffReq('/issues/status', 'PUT', {
      fingerprint: recurring.fingerprint,
      status: 'resolved',
    });
    expect(resolved.status).toBe(200);
    expect(((await resolved.json()) as { status: string }).status).toBe('resolved');

    // `regressed` is ingest's word — the input schema refuses it.
    expect(
      (await staffReq('/issues/status', 'PUT', { fingerprint: recurring.fingerprint, status: 'regressed' })).status,
    ).toBe(400);
    // An unknown fingerprint is a 404, never an invented row.
    expect((await staffReq('/issues/status', 'PUT', { fingerprint: 'no-such', status: 'ignored' })).status).toBe(404);

    // Staff-only: an issue is a fleet aggregate with no tenant column, so the
    // forced-filter posture cannot narrow it — a builder is refused outright.
    expect((await acmeReq('/issues')).status).toBe(403);
    expect((await acmeReq('/issues/status', 'PUT', { fingerprint: recurring.fingerprint, status: 'new' })).status).toBe(403);
  });

  it('claims a bare slug under the tenant prefix, stamping the owner', async () => {
    // The builder pushes a BARE `helpdesk`; the id becomes `<tenantSlug>/helpdesk` (§5),
    // and the owner is stamped from the principal — a forged ownerTenant in the body loses.
    const res = await acmeReq('/verticals', 'POST', { slug: 'helpdesk', name: 'Helpdesk', source: 'cli' });
    expect(res.status).toBe(201);
    expect(await res.json()).toMatchObject({ slug: `${acmeSlug}/helpdesk`, ownerTenant: acme });
  });

  it('filters GET /verticals to the caller — a builder sees only what it owns', async () => {
    // Staff register a platform-owned vertical (bare, no prefix); acme must not see it.
    await staffReq('/verticals', 'POST', { slug: 'callout', name: 'Callout', source: 'builtin' });

    const mine = (await (await acmeReq('/verticals')).json()).entries;
    expect(mine.map((v: { slug: string }) => v.slug)).toEqual([`${acmeSlug}/helpdesk`]);
    expect((await (await otherReq('/verticals')).json()).entries).toEqual([]);
    // Staff see the whole registry, bare and prefixed alike.
    const all = (await (await staffReq('/verticals')).json()).entries;
    expect(all.map((v: { slug: string }) => v.slug).sort()).toEqual([`${acmeSlug}/helpdesk`, 'callout']);
  });

  it('narrows GET /verticals for staff by ownerTenant / visibleTo, and never widens a builder', async () => {
    const slugs = async (res: Response) =>
      ((await res.json()).entries as { slug: string }[]).map((v) => v.slug).sort();
    // What one tenant owns — the platform-owned `callout` drops out.
    expect(await slugs(await staffReq(`/verticals?ownerTenant=${acme}`))).toEqual([`${acmeSlug}/helpdesk`]);
    expect(await slugs(await staffReq(`/verticals?ownerTenant=${other}`))).toEqual([]);
    // Its install catalog: what it owns plus the published tier.
    await staffReq('/verticals/callout/listing', 'POST', { listed: true });
    expect(await slugs(await staffReq(`/verticals?visibleTo=${other}`))).toEqual(['callout']);
    expect(await slugs(await staffReq(`/verticals?visibleTo=${acme}`))).toEqual([`${acmeSlug}/helpdesk`, 'callout']);
    // A builder's view is fixed by its auth: naming somebody else, or asking for the
    // published tier, changes nothing.
    expect(await slugs(await otherReq(`/verticals?ownerTenant=${acme}`))).toEqual([]);
    expect(await slugs(await otherReq(`/verticals?visibleTo=${acme}`))).toEqual([]);
    await staffReq('/verticals/callout/listing', 'POST', { listed: false });
  });

  it('gives each tenant its own namespace — two builders can hold the same bare name', async () => {
    // The prefix is the whole point (§2): `helpdesk` is really `<tenant>/helpdesk`, so
    // `other` claiming a bare `helpdesk` gets ITS OWN `other-co/helpdesk` — no claim race,
    // no collision with acme's.
    const res = await otherReq('/verticals', 'POST', { slug: 'helpdesk', name: 'Help', source: 'cli' });
    expect(res.status).toBe(201);
    expect(await res.json()).toMatchObject({ slug: `${otherSlug}/helpdesk`, ownerTenant: other });
    // And other still cannot see acme's — its list holds only its own helpdesk.
    expect((await (await otherReq('/verticals')).json()).entries.map((v: { slug: string }) => v.slug)).toEqual([
      `${otherSlug}/helpdesk`,
    ]);
  });

  const v0 = ulid();
  const v1 = ulid();
  it('lets the owner publish a version, and reads it back', async () => {
    expect((await acmeReq('/verticals/helpdesk/versions', 'POST', version(v0, 'helpdesk'))).status).toBe(201);
    // v1 stands in for the owner's push: the same row, with the digest of the bytes the control plane received (D-84).
    await host.admin.publishVersion(staff, { ...version(v1, `${acmeSlug}/helpdesk`), bundleDigest: 'b'.repeat(64) });
    const versions = (await (await acmeReq('/verticals/helpdesk/versions')).json()).entries;
    expect(versions.map((v: { id: string }) => v.id).sort()).toEqual([v0, v1].sort());
  });

  it('keeps admission staff-only — a builder cannot admit its own version', async () => {
    // admit is not on the builder allowlist → 403 (the confinement, not an ownership check).
    expect((await acmeReq(`/verticals/helpdesk/versions/${v1}/admit`, 'POST')).status).toBe(403);
    // Staff admit it (model B: the human gate), on the bytes stored at its push; a JSON publish has none (D-84).
    expect((await staffReq(`/verticals/helpdesk/versions/${v1}/admit`, 'POST')).status).toBe(200);
    expect((await staffReq(`/verticals/helpdesk/versions/${v0}/admit`, 'POST')).status).toBe(409);
  });

  it('keeps publish staff-only — a builder cannot list its own vertical; staff can (marketplace-publish.md §5)', async () => {
    const full = encodeURIComponent(`${acmeSlug}/helpdesk`);
    // /listing is not on the builder allowlist → 403 (the review gate, not an ownership check).
    expect((await acmeReq('/verticals/helpdesk/listing', 'POST', { listed: true })).status).toBe(403);
    // Staff publish it (by the full registry id) → listed.
    const res = await staffReq(`/verticals/${full}/listing`, 'POST', { listed: true });
    expect(res.status).toBe(200);
    expect((await res.json()).listed).toBe(true);
    // Staff can unpublish too.
    expect((await staffReq(`/verticals/${full}/listing`, 'POST', { listed: false })).status).toBe(200);
  });

  it('runs the whole publish flow — builder requests, staff reviews and lists (marketplace-publish.md §5)', async () => {
    const full = `${acmeSlug}/helpdesk`;
    const find = async () =>
      (await (await staffReq('/verticals')).json()).entries.find((v: { slug: string }) => v.slug === full) as {
        listed: boolean;
        publishRequestedAt?: string | null;
      };

    // The owner requests publishing its OWN vertical with a BARE slug (control plane forms the id).
    expect((await acmeReq('/verticals/helpdesk/publish-request', 'POST', {})).status).toBe(200);
    const requested = await find();
    expect(requested.publishRequestedAt).toBeTruthy();
    expect(requested.listed).toBe(false); // still private — awaiting review

    // The owner still cannot flip the listing itself (the staff review gate).
    expect((await acmeReq('/verticals/helpdesk/listing', 'POST', { listed: true })).status).toBe(403);

    // Staff reviews and lists it → published, and the pending request is resolved.
    const res = await staffReq(`/verticals/${encodeURIComponent(full)}/listing`, 'POST', { listed: true });
    expect(res.status).toBe(200);
    const after = await find();
    expect(after.listed).toBe(true);
    expect(after.publishRequestedAt).toBeFalsy();
  });

  it('retires dev/staging; prod of a LISTED vertical is a staff decision', async () => {
    // dev/staging are retired (#509) — a non-prod promote is refused with the previews pointer.
    const dev = await acmeReq('/verticals/helpdesk/channels/dev/promote', 'POST', { versionId: v1 });
    expect(dev.status).toBe(400);
    expect(((await dev.json()) as { error: string }).error).toMatch(/retired|preview/i);
    expect((await acmeReq('/verticals/helpdesk/channels/staging/promote', 'POST', { versionId: v1 })).status).toBe(400);
    // prod: helpdesk was LISTED by the publish-flow test above, so its audience is
    // every tenant and prod promotion is staff-only again — even for the owner. (A
    // PRIVATE vertical's owner self-serves prod; the deploy-path test below covers it.)
    expect((await acmeReq('/verticals/helpdesk/channels/prod/promote', 'POST', { versionId: v1 })).status).toBe(403);
    // Answered ahead of every other gate (#2565): a version nobody published, which the host
    // would refuse 404 first, still meets the 403.
    expect((await acmeReq('/verticals/helpdesk/channels/prod/promote', 'POST', { versionId: ulid() })).status).toBe(403);
    // Staff promote to prod — but by the FULL id, since staff address a vertical by its
    // real registry id, not a bare name (they have no tenant prefix to apply).
    expect((await staffReq(`/verticals/${encodeURIComponent(`${acmeSlug}/helpdesk`)}/channels/prod/promote`, 'POST', { versionId: v1 })).status).toBe(200);
    // `other` promoting a bare `helpdesk` addresses ITS OWN (empty) `other-co/helpdesk`,
    // never acme's — acme's version id isn't in that namespace, so it cannot be promoted.
    expect((await otherReq('/verticals/helpdesk/channels/prod/promote', 'POST', { versionId: v1 })).status).toBeGreaterThanOrEqual(400);
  });

  it('claims a slug through the deploy/push path too, each tenant in its own namespace', async () => {
    const fd = () => {
      const f = new FormData();
      f.set('manifest', JSON.stringify({
        version: '0.1.0', entry: 'worker.js', compatibilityDate: '2025-01-01',
        doClasses: ['ScopeDO'],
        bindings: [{ type: 'durable_object_namespace', name: 'SCOPE', class_name: 'ScopeDO' }],
        digests: { manifest: 'm1', permission: 'p1', migration: 'g1' },
        registry: { permissions: [], roles: [], entityGrants: [] },
      }));
      f.set('worker.js', new Blob(['export default {}'], { type: 'application/javascript+module' }), 'worker.js');
      return f;
    };
    // Both push a BARE `reports`; each claims its own prefixed id (no collision, §2).
    const acmePush = await app.request('/verticals/reports/deploy', { method: 'POST', headers: { [BUILDER_HEADER]: acme }, body: fd() });
    expect(acmePush.status).toBe(201);
    expect(await acmePush.json()).toMatchObject({ verticalSlug: `${acmeSlug}/reports` });
    // `other`'s claim of the same bare name is NOT refused as a fork (#388): acme's
    // `reports` is private and foreign, so the fork guard must not see it — refusing
    // here would leak its existence. Existence-hiding bounds the guard.
    const otherPush = await app.request('/verticals/reports/deploy', { method: 'POST', headers: { [BUILDER_HEADER]: other }, body: fd() });
    expect(otherPush.status).toBe(201);
    expect(await otherPush.json()).toMatchObject({ verticalSlug: `${otherSlug}/reports` });

    // Each list holds only that tenant's own verticals — prefixed, isolated.
    expect((await (await acmeReq('/verticals')).json()).entries.map((v: { slug: string }) => v.slug).sort()).toEqual([
      `${acmeSlug}/helpdesk`, `${acmeSlug}/reports`,
    ]);
    expect((await (await otherReq('/verticals')).json()).entries.map((v: { slug: string }) => v.slug).sort()).toEqual([
      `${otherSlug}/helpdesk`, `${otherSlug}/reports`,
    ]);
  });

  it('honors or refuses a builder push’s workspace pin — never silently redirects it', async () => {
    const fd = (pin?: string, version = '0.1.0') => {
      const f = new FormData();
      f.set('manifest', JSON.stringify({
        version, entry: 'worker.js', compatibilityDate: '2025-01-01',
        doClasses: ['ScopeDO'],
        bindings: [{ type: 'durable_object_namespace', name: 'SCOPE', class_name: 'ScopeDO' }],
        digests: { manifest: 'm1', permission: 'p1', migration: 'g1' },
        registry: { permissions: [], roles: [], entityGrants: [] },
      }));
      f.set('worker.js', new Blob(['export default {}'], { type: 'application/javascript+module' }), 'worker.js');
      if (pin) f.set('tenant', pin);
      return f;
    };
    // Pinned to a DIFFERENT workspace: refused with the mismatch named — the builder's
    // workspace is fixed by auth, and intent is never silently reinterpreted.
    const wrong = await app.request('/verticals/pinned/deploy', { method: 'POST', headers: { [BUILDER_HEADER]: acme }, body: fd(otherSlug) });
    expect(wrong.status).toBe(403);
    expect((await wrong.json()).error).toMatch(/pinned to workspace/);
    // Pinned to its OWN workspace (slug or id): unchanged claim under its prefix.
    const right = await app.request('/verticals/pinned/deploy', { method: 'POST', headers: { [BUILDER_HEADER]: acme }, body: fd(acmeSlug) });
    expect(right.status).toBe(201);
    expect(await right.json()).toMatchObject({ verticalSlug: `${acmeSlug}/pinned` });
    const byId = await app.request('/verticals/pinned/deploy', { method: 'POST', headers: { [BUILDER_HEADER]: acme }, body: fd(acme, '0.1.1') });
    expect(byId.status).toBe(201);
  });

  it('lets a builder address its own vertical by FULL id too — effectiveSlug is idempotent', async () => {
    // The deploy response returns the full registry id (`verticalSlug`); follow-up
    // calls (the CLI's same-run --promote) send it back. That must not double-prefix.
    const versions = (await (await acmeReq(`/verticals/${encodeURIComponent(`${acmeSlug}/helpdesk`)}/versions`)).json()).entries;
    expect(versions.map((v: { id: string }) => v.id).sort()).toEqual([v0, v1].sort());
  });

  it("a PRIVATE vertical is the owner's end to end: push lands admitted, prod self-serves, history reads back", async () => {
    // `reports` was pushed through the deploy path above and never listed, so its
    // version self-admitted (builder-plane.md §4-revised) — no staff step anywhere.
    const [pushed] = (await (await acmeReq('/verticals/reports/versions')).json()).entries;
    expect(pushed.admission).toBe('admitted');

    // The owner promotes prod itself — merge-to-main's shape (`push --promote prod`).
    expect((await acmeReq('/verticals/reports/channels/prod/promote', 'POST', { versionId: pushed.id })).status).toBe(200);

    // The go-live timeline reads back, owner-narrowed: acme sees its promotion...
    const history = (await (await acmeReq('/verticals/reports/channels/prod/history')).json()).entries;
    expect(history).toHaveLength(1);
    expect(history[0]).toMatchObject({ versionId: pushed.id, fromVersionId: null });
    // ...`other`'s own `reports` timeline is its own (empty), and a slug it does not
    // own 404s indistinguishably from an absent one.
    expect((await (await otherReq('/verticals/reports/channels/prod/history')).json()).entries).toEqual([]);
    expect((await otherReq('/verticals/nonexistent/channels/prod/history')).status).toBe(404);
  });

  it('refuses a builder push that would fork a VISIBLE same-named lineage; --allow-fork lands it (#388)', async () => {
    const fd = (allowFork = false) => {
      const f = new FormData();
      f.set('manifest', JSON.stringify({
        version: '0.1.0', entry: 'worker.js', compatibilityDate: '2025-01-01',
        doClasses: ['ScopeDO'],
        bindings: [{ type: 'durable_object_namespace', name: 'SCOPE', class_name: 'ScopeDO' }],
        digests: { manifest: 'm1', permission: 'p1', migration: 'g1' },
        registry: { permissions: [], roles: [], entityGrants: [] },
      }));
      f.set('worker.js', new Blob(['export default {}'], { type: 'application/javascript+module' }), 'worker.js');
      if (allowFork) f.set('allowFork', '1');
      return f;
    };
    // Bare `callout` is platform-owned (staff registered it above) — a name acme CAN
    // see. Acme's bare push would claim `acme-co/callout`, a second lineage whose
    // pushes the existing installs never see → refused with the fix named.
    const refused = await app.request('/verticals/callout/deploy', { method: 'POST', headers: { [BUILDER_HEADER]: acme }, body: fd() });
    expect(refused.status).toBe(409);
    const err = (await refused.json()).error;
    expect(err).toContain(`'${acmeSlug}/callout'`);
    expect(err).toContain('platform-owned');
    expect(err).toContain('--allow-fork');
    // Acknowledged, the same push claims the prefixed id as a deliberate second lineage.
    const acked = await app.request('/verticals/callout/deploy', { method: 'POST', headers: { [BUILDER_HEADER]: acme }, body: fd(true) });
    expect(acked.status).toBe(201);
    expect(await acked.json()).toMatchObject({ verticalSlug: `${acmeSlug}/callout` });
  });

  /**
   * The hostname map, tenant-narrowed (K-26 multi-surface exposure): a builder binds
   * a URL to a surface of ITS OWN scopes — the self-serve the dashboard already
   * performs for it over the service token, now first-class for the CLI. The
   * narrowing is the whole test: a foreign tenant's rows must be invisible (list),
   * unnameable (bind), and indistinguishable from absent (status/unbind → 404).
   */
  describe('the hostname map, tenant-narrowed', () => {
    const acmeScope = scopeId.parse(ulid());
    const otherScope = scopeId.parse(ulid());

    beforeAll(async () => {
      // Directory rows for both builder tenants and one scope each, staff-provisioned
      // (provisioning stays outside the builder allowlist — only bindings are self-serve).
      for (const [t, slug, scope] of [
        [acme, acmeSlug, acmeScope],
        [other, otherSlug, otherScope],
      ] as const) {
        await staffReq('/tenants', 'POST', { id: t, slug, name: slug });
        await staffReq('/scopes', 'POST', {
          tenantId: t, scopeId: scope, slug: `${slug}-crm`, name: 'CRM', vertical: 'helpdesk', jurisdiction: 'global',
        });
      }
      await staffReq('/hostnames', 'POST', {
        hostname: `other-crm.global.substrat.run`, tenantId: other, scopeId: otherScope, surface: 'app', canonical: true,
      });
    });

    it('lets a builder bind a surface hostname on its own scope — and only its own tenant', async () => {
      const res = await acmeReq('/hostnames', 'POST', {
        hostname: 'acme-crm-eka.global.substrat.run', tenantId: acme, scopeId: acmeScope, surface: 'eka', canonical: true,
      });
      expect(res.status).toBe(201);
      expect(await res.json()).toMatchObject({ surface: 'eka', status: 'pending', canonical: true });
      // ...and may activate it (a platform hostname rides the wildcard cert).
      expect(
        (await acmeReq('/hostnames/acme-crm-eka.global.substrat.run/status', 'PATCH', { status: 'active' })).status,
      ).toBe(200);
      // Naming another tenant in the body is refused outright.
      expect(
        (await acmeReq('/hostnames', 'POST', {
          hostname: 'squat.global.substrat.run', tenantId: other, scopeId: otherScope, surface: 'app',
        })).status,
      ).toBe(403);
      // The region column is an EU-residency claim (K-30) — never builder-suppliable.
      expect(
        (await acmeReq('/hostnames', 'POST', {
          hostname: 'eu-claim.example.com', tenantId: acme, scopeId: acmeScope, surface: 'app', region: 'eu',
        })).status,
      ).toBe(403);
    });

    it('narrows a builder’s list to its own tenant — a foreign tenantId in the query loses silently', async () => {
      const mine = (await (await acmeReq('/hostnames')).json()).entries;
      expect(mine.map((h: { hostname: string }) => h.hostname)).toEqual(['acme-crm-eka.global.substrat.run']);
      const widened = (await (await acmeReq(`/hostnames?tenantId=${other}`)).json()).entries;
      expect(widened.map((h: { hostname: string }) => h.hostname)).toEqual(['acme-crm-eka.global.substrat.run']);
      // Staff still see the whole map.
      const all = (await (await staffReq('/hostnames')).json()).entries;
      expect(all.map((h: { hostname: string }) => h.hostname).sort()).toEqual([
        'acme-crm-eka.global.substrat.run', 'other-crm.global.substrat.run',
      ]);
    });

    it('404s a builder acting on a foreign hostname — indistinguishable from absent', async () => {
      expect(
        (await acmeReq('/hostnames/other-crm.global.substrat.run/status', 'PATCH', { status: 'failed' })).status,
      ).toBe(404);
      expect((await acmeReq('/hostnames/other-crm.global.substrat.run', 'DELETE')).status).toBe(404);
      // The foreign row survived untouched.
      const rows = (await (await staffReq(`/hostnames?scopeId=${otherScope}`)).json()).entries;
      expect(rows).toHaveLength(1);
      expect(rows[0]).toMatchObject({ hostname: 'other-crm.global.substrat.run', status: 'pending' });
      // Its own binding it may unbind.
      expect((await acmeReq('/hostnames/acme-crm-eka.global.substrat.run', 'DELETE')).status).toBe(200);
      expect((await (await acmeReq('/hostnames')).json()).entries).toEqual([]);
    });
  });
});

describe('control-plane API — observability proxy', () => {
  let dir: string;
  let host: SqliteScopeHost;

  const staff = platformActorId.parse(ulid());
  const builderTenant = tenantId.parse(ulid());
  const asStaff = { [DEV_ACTOR_HEADER]: staff, 'content-type': 'application/json' };

  // A stub reader that records what the routes hand it — the proxy's job is the Zod
  // boundary + the staff gate, not Cloudflare's answers.
  const seen: { metrics: unknown[]; logs: unknown[]; egress: unknown[] } = { metrics: [], logs: [], egress: [] };
  /** What the faked log read answers; a test sets it and puts it back. */
  let logsAnswer: { events: RecentLogEvent[]; incomplete: boolean } = { events: [], incomplete: false };
  const reader = {
    serviceMetrics: async (input: unknown) => {
      seen.metrics.push(input);
      return [
        {
          service: 'substrat-router',
          namespace: null,
          requests: 120,
          errors: 3,
          subrequests: 240,
          cpuTimeP50: 900,
          cpuTimeP99: 4200,
        },
      ];
    },
    recentLogs: async (input: unknown) => {
      seen.logs.push(input);
      return { events: logsAnswer.events, incomplete: logsAnswer.incomplete };
    },
    observedEgress: async (input: { services: string[]; hours: number; limit: number }) => {
      seen.egress.push(input);
      return {
        rows: [
          // Declared, and reached from worker context — the boring, healthy row.
          { service: 'egress-vert-v1', host: 'api.declared.example', origin: 'worker' as const,
            calls: 12, lastSeen: 1_000, sampleUrl: 'https://api.declared.example/v1/x' },
          // NOT declared, and reached from inside a DO — the row this whole feature exists
          // for: the egress worker never saw it, so nothing refused it.
          { service: 'egress-vert-v1', host: 'evil.example', origin: 'durable-object' as const,
            calls: 3, lastSeen: 2_000, sampleUrl: 'https://evil.example/exfil' },
        ],
        truncated: false,
        samplingRate: null,
        // #3358: only the version script the rows above came from recorded spans.
        unobserved: input.services.filter((s) => s !== 'egress-vert-v1'),
        hours: input.hours,
      };
    },
  };

  const BUILDER_HEADER = 'x-test-builder';
  const appWith = (observability?: typeof reader) =>
    createControlPlaneApi({
      host,
      authenticate: UNSAFE_devPlatformActorAuth(),
      authenticateBuilder: (req: Request) =>
        req.headers.get(BUILDER_HEADER)
          ? { actor: platformActorId.parse(ulid()), tenantId: builderTenant, tenantSlug: 'builder-co' }
          : null,
      observability,
    });

  beforeAll(() => {
    dir = mkdtempSync(join(tmpdir(), 'cp-obs-'));
    host = new SqliteScopeHost({ dir });
  });
  afterAll(async () => {
    await host.close();
    rmSync(dir, { recursive: true, force: true });
  });

  it('501s when no reader is configured — absent capability, not a crash', async () => {
    const app = appWith(undefined);
    expect((await app.request('/observability/metrics', { headers: asStaff })).status).toBe(501);
    expect((await app.request('/observability/logs', { headers: asStaff })).status).toBe(501);
  });

  it('proxies metrics for staff, with the hours window parsed and bounded', async () => {
    const app = appWith(reader);
    const res = await app.request('/observability/metrics?hours=48', { headers: asStaff });
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject([{ service: 'substrat-router', requests: 120 }]);
    expect(seen.metrics.at(-1)).toEqual({ hours: 48 });

    // Defaulted when omitted; refused (400 at the Zod boundary) when out of range.
    await app.request('/observability/metrics', { headers: asStaff });
    expect(seen.metrics.at(-1)).toEqual({ hours: 24 });
    expect((await app.request('/observability/metrics?hours=9000', { headers: asStaff })).status).toBe(400);
  });

  it('proxies logs with service/level narrowing passed through', async () => {
    const app = appWith(reader);
    const res = await app.request('/observability/logs?service=my-worker&level=error&limit=50', {
      headers: asStaff,
    });
    expect(res.status).toBe(200);
    expect(seen.logs.at(-1)).toEqual({ services: ['my-worker'], level: 'error', hours: 1, limit: 50 });
  });

  it('says beside the list when the read behind it stopped short, and only then', async () => {
    const app = appWith(reader);
    const event = { timestamp: 1, message: 'a line' } as RecentLogEvent;
    try {
      logsAnswer = { events: [event], incomplete: true };
      const short = await app.request('/observability/logs?service=my-worker', { headers: asStaff });
      expect(short.headers.get(LOGS_INCOMPLETE_HEADER)).toBe('1');
      // The body is the same list either way: every caller that reads it reads it unchanged.
      expect(await short.json()).toEqual([event]);
      logsAnswer = { events: [event], incomplete: false };
      const whole = await app.request('/observability/logs?service=my-worker', { headers: asStaff });
      expect(whole.headers.has(LOGS_INCOMPLETE_HEADER)).toBe(false);
      expect(await whole.json()).toEqual([event]);
    } finally {
      logsAnswer = { events: [], incomplete: false };
    }
  });

  it('reaches the staff client exactly when the route sets it — the client reads the real producer', async () => {
    const app = appWith(reader);
    const client = new ControlPlaneStaffClient({
      baseUrl: 'http://cp.local',
      actor: staff,
      fetch: ((input: RequestInfo | URL, init?: RequestInit) => app.request(String(input), init)) as typeof fetch,
    });
    const event = { timestamp: 1, message: 'a line' } as RecentLogEvent;
    try {
      logsAnswer = { events: [event], incomplete: true };
      expect(await client.recentLogsRead({ service: 'my-worker' })).toEqual({ events: [event], incomplete: true });
      logsAnswer = { events: [event], incomplete: false };
      expect(await client.recentLogsRead({ service: 'my-worker' })).toEqual({ events: [event], incomplete: false });
    } finally {
      logsAnswer = { events: [], incomplete: false };
    }
  });

  describe('why an empty read of one script is empty', () => {
    /** Upload records as the uploader writes them: with the platform's entry, and left off for the app's own line. */
    const scripts: Record<string, string | null> = {
      wrapped: null,
      'own-line': 'the bundle writes the invocation line with a kernel that predates the platform stamp',
    };
    /** Scripts the invocation counts know, with what they counted; `uncounted` is a failed count read. */
    const counted: Record<string, number> = { wrapped: 3, 'own-line': 3, unrecorded: 3 };
    const seriesAsked: unknown[] = [];
    const counting = {
      ...reader,
      serviceMetricsSeries: async ({ hours, services }: { hours: number; services?: string[] }) => {
        seriesAsked.push({ hours, services });
        const service = services![0]!;
        if (service === 'uncounted') throw new Error('analytics is away');
        return counted[service] ? [{ service, namespace: 'apps', start: '', bucketMinutes: 60, requests: counted[service]!, errors: 0 }] : [];
      },
    };
    const reasonFor = async (query: string, observability: typeof reader = counting) =>
      (await appWith(observability).request(`/observability/logs?${query}`, { headers: asStaff })).headers.get(LOGS_EMPTY_REASON_HEADER);

    beforeAll(async () => {
      await host.admin.registerVertical(staff, { slug: 'quiet-vert', name: 'Quiet Vert', source: 'builtin' });
      for (const [deploymentRef, entrySkipped] of Object.entries({ ...scripts, idle: null, uncounted: null })) {
        await host.admin.recordWireAuth!(staff, {
          deploymentRef,
          verticalSlug: 'quiet-vert',
          versionId: null,
          record: {
            envelope: entrySkipped === null ? 2 : null,
            entrySkipped,
            state: 'legacy-only',
            audience: null,
            routerKids: [],
            platformKids: [],
            withheld: 'unconfigured',
          },
          recordedAt: new Date().toISOString(),
        });
      }
    });

    it.each([
      ['wrapped', 'mounted-with-calls'],
      ['own-line', 'unknown'],
      ['idle', 'no-calls'],
      ['never-seen', 'no-calls'],
      ['unrecorded', 'unknown'],
      ['uncounted', 'unknown'],
    ])('%s: %s', async (service, reason) => {
      expect(await reasonFor(`service=${service}`)).toBe(reason);
    });

    it('counts that one script over the window the log read used, and reaches the staff client', async () => {
      const app = appWith(counting);
      const client = new ControlPlaneStaffClient({
        baseUrl: 'http://cp.local',
        actor: staff,
        fetch: ((input: RequestInfo | URL, init?: RequestInit) => app.request(String(input), init)) as typeof fetch,
      });
      expect(await client.recentLogsRead({ service: 'idle', hours: 6 })).toEqual({ events: [], incomplete: false, emptyReason: 'no-calls' });
      expect(seriesAsked.at(-1)).toEqual({ hours: 6, services: ['idle'] });
    });

    it('says unknown where the plane cannot count invocations', async () => {
      expect(await reasonFor('service=wrapped', reader)).toBe('unknown');
    });

    it('says nothing for a read that is filtered, not of one script, incomplete or not empty', async () => {
      for (const query of ['service=wrapped&level=error', 'service=wrapped&search=x', 'service=wrapped&service=idle', '']) {
        expect(await reasonFor(query)).toBeNull();
      }
      try {
        logsAnswer = { events: [], incomplete: true };
        expect(await reasonFor('service=wrapped')).toBeNull();
        logsAnswer = { events: [{ timestamp: 1, message: 'a line' } as RecentLogEvent], incomplete: false };
        expect(await reasonFor('service=wrapped')).toBeNull();
      } finally {
        logsAnswer = { events: [], incomplete: false };
      }
    });
  });

  it('accepts a repeated service param — one query over a whole set of deployed units', async () => {
    const app = appWith(reader);
    const res = await app.request('/observability/logs?service=my-worker&service=my-worker-v2', { headers: asStaff });
    expect(res.status).toBe(200);
    expect(seen.logs.at(-1)).toEqual({ services: ['my-worker', 'my-worker-v2'], hours: 1, limit: 100 });

    // No service at all is the fleet view — narrowing absent, not empty.
    await app.request('/observability/logs', { headers: asStaff });
    expect(seen.logs.at(-1)).toEqual({ hours: 1, limit: 100 });

    // Bounded like every input: each extra service is another backend query.
    const many = Array.from({ length: 21 }, (_, i) => `service=w${i}`).join('&');
    expect((await app.request(`/observability/logs?${many}`, { headers: asStaff })).status).toBe(400);
  });

  it('passes the message search term to the reader as a contract field, bounded like every input', async () => {
    const app = appWith(reader);
    await app.request(`/observability/logs?service=my-worker&search=${encodeURIComponent('TypeError: undefined')}`, {
      headers: asStaff,
    });
    expect(seen.logs.at(-1)).toEqual({ services: ['my-worker'], search: 'TypeError: undefined', hours: 1, limit: 100 });
    expect(
      (await app.request(`/observability/logs?service=my-worker&search=${'x'.repeat(201)}`, { headers: asStaff })).status,
    ).toBe(400);
  });

  it('refuses a builder — staff-only until owner-narrowing exists (default-deny)', async () => {
    // The observability routes are NOT in BUILDER_ROUTES: without narrowing to owned
    // scripts, a builder reading fleet metrics would see every tenant's traffic.
    const app = appWith(reader);
    const asBuilder = { [BUILDER_HEADER]: builderTenant, 'content-type': 'application/json' };
    expect((await app.request('/observability/metrics', { headers: asBuilder })).status).toBe(403);
    expect((await app.request('/observability/logs', { headers: asBuilder })).status).toBe(403);
  });

  // -- observed-vs-declared egress (#859, D-46) ------------------------------

  /** A vertical with one deployed version whose manifest declares one outbound host. */
  const seedEgressVertical = async (app: ReturnType<typeof appWith>, outbound: string[] | null) => {
    const t = tenantId.parse(ulid());
    const slug = `egress-vert-${ulid().slice(-6).toLowerCase()}`;
    await host.admin.createTenant(staff, { id: t, slug: `t-${slug}`, name: 'Egress Co' });
    await host.admin.registerVertical(staff, {
      slug, name: 'Egress Vert', source: 'cli', ownerTenant: t,
    });
    await host.admin.publishVersion(staff, {
      id: ulid(), verticalSlug: slug, version: '1.0.0',
      manifestDigest: 'm', permissionDigest: 'p', migrationDigest: 'g',
      deploymentRef: 'egress-vert-v1',
      // `outbound` is lifted from the STORED manifest, so that is where it must be set —
      // null manifest = a pre-#303 push, which must read as unenforced, not as "[]".
      manifestJson: outbound === null ? null : JSON.stringify({ outbound }),
    });
    return slug;
  };

  it('501s when the reader cannot report egress — an absent capability, never an empty report', async () => {
    // A reader with metrics + logs but NO observedEgress: an empty list here would read as
    // "this vertical reached nothing", which is the opposite of "we cannot see".
    const { observedEgress: _omitted, ...noEgress } = reader;
    const app = appWith(noEgress as typeof reader);
    const slug = await seedEgressVertical(app, ['api.declared.example']);
    const res = await app.request(`/verticals/${slug}/egress`, { headers: asStaff });
    expect(res.status).toBe(501);
  });

  it('flags an undeclared host and leaves a declared one alone', async () => {
    const app = appWith(reader);
    const slug = await seedEgressVertical(app, ['api.declared.example']);
    const res = await app.request(`/verticals/${slug}/egress`, { headers: asStaff });
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      rows: Array<{ host: string; origin: string; undeclared: boolean; unenforced: boolean }>;
      byService: Array<{ unused: string[] }>;
      truncated: boolean;
      samplingRate: number | null;
    };

    const declared = body.rows.find((r) => r.host === 'api.declared.example')!;
    expect(declared.undeclared).toBe(false);
    expect(declared.unenforced).toBe(false);

    // The row the feature exists for: undeclared AND DO-originated, which is precisely the
    // traffic apps/vertical-egress cannot intercept (D-46) and so never refused.
    const undeclared = body.rows.find((r) => r.host === 'evil.example')!;
    expect(undeclared.undeclared).toBe(true);
    expect(undeclared.origin).toBe('durable-object');

    // Coverage travels with the answer — never smoothed into a clean-looking result.
    expect(body.truncated).toBe(false);
    expect(body.samplingRate).toBeNull();
  });

  it('reports a pre-#303 version as unenforced, NOT as a wall of violations', async () => {
    const app = appWith(reader);
    const slug = await seedEgressVertical(app, null);
    const res = await app.request(`/verticals/${slug}/egress`, { headers: asStaff });
    const body = (await res.json()) as {
      rows: Array<{ host: string; undeclared: boolean; unenforced: boolean; declared: null }>;
    };
    // Every observed host is unenforced and NONE is undeclared: the egress worker lets a
    // null declaration through by design, so blaming the vertical would misattribute the
    // platform's own documented tail.
    expect(body.rows.every((r) => r.unenforced)).toBe(true);
    expect(body.rows.every((r) => !r.undeclared)).toBe(true);
  });

  it('reports a declared-but-unobserved host as unused, without calling it a fault', async () => {
    const app = appWith(reader);
    // `never.example` is declared and the stub reports no call to it.
    const slug = await seedEgressVertical(app, ['api.declared.example', 'never.example']);
    const res = await app.request(`/verticals/${slug}/egress`, { headers: asStaff });
    const body = (await res.json()) as { byService: Array<{ unused: string[] }> };
    expect(body.byService[0]!.unused).toEqual(['never.example']);
  });

  it('asks about the serving script first, and reports a script with no spans as not observed rather than clean (#3358)', async () => {
    const app = appWith(reader);
    const slug = await seedEgressVertical(app, ['api.declared.example', 'never.example']);
    const [version] = await host.admin.listVersions(staff, slug);
    await host.admin.setVerticalServing(staff, slug, { ref: 'egress-vert-serving', versionId: version!.id, doClasses: ['ScopeDO'], migrationTag: 'v1' });
    const res = await app.request(`/verticals/${slug}/egress`, { headers: asStaff });
    const body = (await res.json()) as {
      byService: Array<{ service: string; kind: string; versionId: string; spansRecorded: boolean; declared: string[]; unused: string[] }>;
      unobserved: string[];
      versionsConsidered: number;
    };
    expect(seen.egress.at(-1)).toMatchObject({ services: ['egress-vert-serving', 'egress-vert-v1'] });
    // The serving script declares what its version declared, and recorded nothing: none of its
    // declared hosts is "unused", because a script nobody watched proves nothing either way.
    expect(body.byService).toEqual([
      expect.objectContaining({ service: 'egress-vert-serving', kind: 'serving', versionId: version!.id, spansRecorded: false, declared: ['api.declared.example', 'never.example'], unused: [] }),
      expect.objectContaining({ service: 'egress-vert-v1', kind: 'preview', spansRecorded: true, unused: ['never.example'] }),
    ]);
    expect(body.unobserved).toEqual(['egress-vert-serving']);
    expect(body.versionsConsidered).toBe(1);
  });

  it('passes the window through and bounds it like every other input', async () => {
    const app = appWith(reader);
    const slug = await seedEgressVertical(app, []);
    await app.request(`/verticals/${slug}/egress?hours=48&limit=10`, { headers: asStaff });
    expect(seen.egress.at(-1)).toMatchObject({ services: ['egress-vert-v1'], hours: 48, limit: 10 });
    expect((await app.request(`/verticals/${slug}/egress?hours=9000`, { headers: asStaff })).status).toBe(400);
  });

  it('refuses a builder — staff-only, like the other observability reads', async () => {
    const app = appWith(reader);
    const slug = await seedEgressVertical(app, []);
    const asBuilder = { [BUILDER_HEADER]: builderTenant, 'content-type': 'application/json' };
    expect((await app.request(`/verticals/${slug}/egress`, { headers: asBuilder })).status).toBe(403);
  });

  /**
   * The TENANT grain (observability.md §3 view 4) — the one observability surface a
   * non-staff caller may read, and safe to read precisely because its backends are keyed
   * on the tenant rather than on the shared script. This suite is mostly about who may
   * ask for whom: the numbers are the stub's, and the narrowing is the whole feature.
   */
  describe('tenant grain', () => {
    const asBuilder = { [BUILDER_HEADER]: builderTenant, 'content-type': 'application/json' };
    const tenantSeen: { metrics: unknown[]; logs: unknown[] } = { metrics: [], logs: [] };
    /** What the faked tenant log read answers; a test sets it and puts it back. */
    let tenantLogsAnswer: { events: RecentLogEvent[]; incomplete: boolean } = { events: [], incomplete: false };
    const tenantReader = {
      ...reader,
      tenantMetrics: async (input: unknown) => {
        tenantSeen.metrics.push(input);
        return [
          {
            scopeId: '01SCOPE',
            vertical: 'acme/widgets',
            surface: 'app',
            requests: 79,
            errors: 0,
            durationP50: 216,
            durationP95: 537,
          },
        ];
      },
      tenantLogs: async (input: unknown) => {
        tenantSeen.logs.push(input);
        return tenantLogsAnswer;
      },
    };

    it('pins field counts to an installed app and the credential tenant', async () => {
      const slug = `field-${ulid().slice(-6).toLowerCase()}`;
      const sc = scopeId.parse(ulid());
      const versionId = ulid();
      await host.admin.createTenant(staff, { id: builderTenant, slug: `tenant-${slug}`, name: 'Field tenant' });
      await host.admin.registerVertical(staff, { slug, name: 'Field demo', source: 'cli', ownerTenant: builderTenant });
      await host.admin.publishVersion(staff, {
        id: versionId, verticalSlug: slug, version: '1.0.0', manifestDigest: 'm',
        permissionDigest: 'p', migrationDigest: 'g', deploymentRef: `${slug}-v1`,
        manifestJson: JSON.stringify({ version: '1.0.0', entry: 'worker.js', compatibilityDate: '2025-01-01',
          doClasses: [], bindings: [], digests: { manifest: 'm', permission: 'p', migration: 'g' },
          registry: { permissions: [], roles: [], entityGrants: [] },
          outputSurface: [{ operationId: 'field/get', fields: ['id'] }] }),
      });
      await host.provisionScope(staff, { tenantId: builderTenant, scopeId: sc, vertical: slug });
      const seen: unknown[] = [];
      const app = appWith({ ...tenantReader, fieldCoverage: async (input: unknown) => {
        seen.push(input);
        return { tenantId: builderTenant, vertical: slug, source: 'vertical-asserted', groups: [] };
      } });
      const route = `/observability/tenant-field-coverage?scopeId=${sc}&versionId=${versionId}`;
      const own = await app.request(route, { headers: asBuilder });
      expect(own.status, await own.text()).toBe(200);
      expect(seen[0]).toMatchObject({ tenantId: builderTenant, vertical: slug, scopeId: sc,
        services: [slug], declared: { 'field/get': ['id'] }, versionId });
      const someoneElse = tenantId.parse(ulid());
      expect((await app.request(`${route}&tenantId=${someoneElse}`, { headers: asBuilder })).status).toBe(200);
      expect(seen[1]).toMatchObject({ tenantId: builderTenant });
      const foreignScope = scopeId.parse(ulid());
      expect((await app.request(`/observability/tenant-field-coverage?scopeId=${foreignScope}&versionId=${versionId}`, { headers: asBuilder })).status).toBe(404);
      expect(seen).toHaveLength(2);
    });

    /**
     * A reader can answer the script grain and still have no tenant dimension at all —
     * the tenant is the one fact a runtime cannot record by itself. 501, never an empty
     * array, which the dashboard would draw as "your app served nothing".
     */
    it('501s when the reader has no tenant grain, though it answers everything else', async () => {
      const app = appWith(reader); // the base stub: no tenantMetrics / tenantLogs
      expect((await app.request('/observability/tenant-metrics', { headers: asBuilder })).status).toBe(501);
      expect((await app.request('/observability/tenant-logs', { headers: asBuilder })).status).toBe(501);
    });

    it('lets a builder read their own traffic', async () => {
      const app = appWith(tenantReader);
      const res = await app.request('/observability/tenant-metrics', { headers: asBuilder });
      expect(res.status).toBe(200);
      expect(await res.json()).toMatchObject([{ scopeId: '01SCOPE', requests: 79 }]);
      expect(tenantSeen.metrics.at(-1)).toMatchObject({ tenantId: builderTenant, hours: 24 });
    });

    /**
     * THE test. A builder's tenant comes from the authenticated principal, and a
     * `tenantId` in the query is ignored rather than honoured — otherwise every
     * installer could read every other installer by editing a URL, which is the exact
     * leak the grain decision exists to prevent.
     */
    // #1767: a per-app p95 has to be grouped at the source, so the route hands the grain
    // through — and refuses one it does not know rather than quietly answering by surface.
    it('passes a scope grain through, and refuses an unknown one', async () => {
      const app = appWith(tenantReader);
      expect((await app.request('/observability/tenant-metrics?grain=scope', { headers: asBuilder })).status).toBe(200);
      expect(tenantSeen.metrics.at(-1)).toMatchObject({ tenantId: builderTenant, grain: 'scope' });
      expect((await app.request('/observability/tenant-metrics?grain=tenant', { headers: asBuilder })).status).toBe(400);
    });

    it('ignores a tenantId a builder puts in the query — the principal decides', async () => {
      const app = appWith(tenantReader);
      const someoneElse = tenantId.parse(ulid());
      const res = await app.request(`/observability/tenant-metrics?tenantId=${someoneElse}`, {
        headers: asBuilder,
      });
      expect(res.status).toBe(200);
      expect(tenantSeen.metrics.at(-1)).toMatchObject({ tenantId: builderTenant });
      expect(tenantSeen.metrics.at(-1)).not.toMatchObject({ tenantId: someoneElse });
    });

    it('same for logs — the query cannot name another tenant', async () => {
      const app = appWith(tenantReader);
      const someoneElse = tenantId.parse(ulid());
      await app.request(`/observability/tenant-logs?tenantId=${someoneElse}`, { headers: asBuilder });
      expect(tenantSeen.logs.at(-1)).toMatchObject({ tenantId: builderTenant });
    });

    /**
     * A staff/service caller has no tenant of its own, so it must SAY whose view it
     * wants. Refusing is the point: defaulting to fleet-wide on a forgotten parameter is
     * how a leak ships. The `/service-refs` forced-filter pattern.
     */
    it('refuses a staff read that names no tenant', async () => {
      const app = appWith(tenantReader);
      expect((await app.request('/observability/tenant-metrics', { headers: asStaff })).status).toBe(400);
      expect((await app.request('/observability/tenant-logs', { headers: asStaff })).status).toBe(400);
    });

    it('lets a staff caller name one explicitly', async () => {
      const app = appWith(tenantReader);
      const someone = tenantId.parse(ulid());
      const res = await app.request(`/observability/tenant-metrics?tenantId=${someone}`, { headers: asStaff });
      expect(res.status).toBe(200);
      expect(tenantSeen.metrics.at(-1)).toMatchObject({ tenantId: someone });
    });

    // #2521: the tenant grain says what the service grain says, in the same words.
    it('says beside the tenant list when the read behind it may be missing lines, and only then', async () => {
      const app = appWith(tenantReader);
      const event = { timestamp: 1, message: 'a line' } as RecentLogEvent;
      try {
        tenantLogsAnswer = { events: [event], incomplete: true };
        const short = await app.request('/observability/tenant-logs', { headers: asBuilder });
        expect(short.headers.get(LOGS_INCOMPLETE_HEADER)).toBe('1');
        // The body is the same list either way: every caller that reads it reads it unchanged.
        expect(await short.json()).toEqual([event]);
        tenantLogsAnswer = { events: [event], incomplete: false };
        const whole = await app.request('/observability/tenant-logs', { headers: asBuilder });
        expect(whole.headers.has(LOGS_INCOMPLETE_HEADER)).toBe(false);
        expect(await whole.json()).toEqual([event]);
      } finally {
        tenantLogsAnswer = { events: [], incomplete: false };
      }
    });

    it('passes the within-tenant narrowing through and bounds the window', async () => {
      const app = appWith(tenantReader);
      await app.request(
        '/observability/tenant-logs?scopeId=01SCOPE&vertical=acme/widgets&level=error&hours=72&limit=50',
        { headers: asBuilder },
      );
      expect(tenantSeen.logs.at(-1)).toMatchObject({
        tenantId: builderTenant,
        scopeId: '01SCOPE',
        vertical: 'acme/widgets',
        level: 'error',
        hours: 72,
        limit: 50,
      });
      expect((await app.request('/observability/tenant-metrics?hours=9000', { headers: asBuilder })).status).toBe(400);
    });

    /**
     * One call's lines (#1525). The route's part is small and easy to get wrong in both
     * directions: the id must reach the reader (or the filter is a no-op that looks like
     * one), must be ABSENT when not asked for (or every ordinary read becomes a filtered
     * one), and must be judged here so a garbage value is a 400 rather than an empty
     * page that reads as "nothing logged for that call".
     */
    describe('the invocation filter', () => {
      const call = '01J8Z3KX0Q5R7T9V1W2Y4A6B8C';

      it('passes the id through to the reader, beside the principal’s tenant', async () => {
        const app = appWith(tenantReader);
        const res = await app.request(`/observability/tenant-logs?invocationId=${call}`, { headers: asBuilder });
        expect(res.status).toBe(200);
        expect(tenantSeen.logs.at(-1)).toMatchObject({ tenantId: builderTenant, invocationId: call });
      });

      it('carries no invocationId at all when none was asked for', async () => {
        const app = appWith(tenantReader);
        await app.request('/observability/tenant-logs?hours=24', { headers: asBuilder });
        expect((tenantSeen.logs.at(-1) as { invocationId?: string }).invocationId).toBeUndefined();
        expect(tenantSeen.logs.at(-1)).toMatchObject({ tenantId: builderTenant });
      });

      it('cannot be used to name another tenant — the principal still decides', async () => {
        const app = appWith(tenantReader);
        const someoneElse = tenantId.parse(ulid());
        await app.request(`/observability/tenant-logs?tenantId=${someoneElse}&invocationId=${call}`, {
          headers: asBuilder,
        });
        expect(tenantSeen.logs.at(-1)).toMatchObject({ tenantId: builderTenant, invocationId: call });
      });

      it.each([
        ['too short', 'abc'],
        ['not Crockford base32 (contains U)', '01J8Z3KX0Q5R7T9V1W2Y4A6B8U'],
        ['first character outside 0-7 (not a 48-bit timestamp)', 'Z000000000000000000000000A'],
        ['lower case', '01j8z3kx0q5r7t9v1w2y4a6b8c'],
        ['with a space', '01J8Z3KX0Q5R7T9V1W2Y4A6B8 '],
        ['a filter-shaped payload', "x' OR '1'='1"],
        ['too long', `${call}${call}`],
        ['empty', ''],
      ])('refuses a malformed id with a 400: %s', async (_why, bad) => {
        const app = appWith(tenantReader);
        const before = tenantSeen.logs.length;
        const res = await app.request(`/observability/tenant-logs?invocationId=${encodeURIComponent(bad)}`, {
          headers: asBuilder,
        });
        expect(res.status).toBe(400);
        // Refused before the reader — nothing was queried on its behalf.
        expect(tenantSeen.logs).toHaveLength(before);
      });
    });

    /**
     * The time cursor (#1447 step 3c). `hours` can only end at now, so a click on the
     * chart — which points at a minute in the PAST — needs the two instants. What the
     * route owes is that the pair reaches the reader untouched and that neither spelling
     * of the window can read further back than the other allows.
     */
    describe('the time cursor’s window', () => {
      const iso = (msAgo: number) => new Date(Date.now() - msAgo).toISOString();

      it('passes both instants through to the reader verbatim', async () => {
        const app = appWith(tenantReader);
        const since = iso(10 * 60_000);
        const until = iso(5 * 60_000);
        const res = await app.request(
          `/observability/tenant-logs?since=${encodeURIComponent(since)}&until=${encodeURIComponent(until)}`,
          { headers: asBuilder },
        );
        expect(res.status).toBe(200);
        expect(tenantSeen.logs.at(-1)).toMatchObject({ tenantId: builderTenant, since, until });
      });

      /** `until` alone is a legitimate ask — the reader anchors `hours` to it. */
      it('accepts an upper bound on its own, leaving `since` for the reader to default', async () => {
        const app = appWith(tenantReader);
        const until = iso(60 * 60_000);
        const res = await app.request(`/observability/tenant-logs?until=${encodeURIComponent(until)}`, {
          headers: asBuilder,
        });
        expect(res.status).toBe(200);
        expect(tenantSeen.logs.at(-1)).toMatchObject({ until, hours: 24 });
        expect((tenantSeen.logs.at(-1) as { since?: string }).since).toBeUndefined();
      });

      it('refuses a window that runs backwards, however it was spelled', async () => {
        const app = appWith(tenantReader);
        const backwards = await app.request(
          `/observability/tenant-logs?since=${encodeURIComponent(iso(60_000))}&until=${encodeURIComponent(iso(600_000))}`,
          { headers: asBuilder },
        );
        expect(backwards.status).toBe(400);
        // A lone `since` in the future is the same window, measured against now — and the
        // one shape that would otherwise pass every check and return an empty page.
        const ahead = await app.request(
          `/observability/tenant-logs?since=${encodeURIComponent(iso(-3_600_000))}`,
          { headers: asBuilder },
        );
        expect(ahead.status).toBe(400);
      });

      /** The cap `hours` carries, applied to the pair: two spellings, one ceiling. */
      it('refuses a span past the same 72h ceiling `hours` stops at', async () => {
        const app = appWith(tenantReader);
        const until = iso(60_000);
        const since = iso(73 * 3_600_000);
        const res = await app.request(
          `/observability/tenant-logs?since=${encodeURIComponent(since)}&until=${encodeURIComponent(until)}`,
          { headers: asBuilder },
        );
        expect(res.status).toBe(400);
      });

      /** A future window matches nothing, and an empty page reads as "my app was quiet". */
      it('refuses an upper bound past the clock-skew allowance', async () => {
        const app = appWith(tenantReader);
        const until = new Date(Date.now() + 3_600_000).toISOString();
        const res = await app.request(`/observability/tenant-logs?until=${encodeURIComponent(until)}`, {
          headers: asBuilder,
        });
        expect(res.status).toBe(400);
      });
    });

    /** The script-grain neighbours stay shut to a builder — this adds one door, not two. */
    it('does not open the script-grain routes to a builder', async () => {
      const app = appWith(tenantReader);
      expect((await app.request('/observability/metrics', { headers: asBuilder })).status).toBe(403);
      expect((await app.request('/observability/logs', { headers: asBuilder })).status).toBe(403);
    });

    /**
     * The bucketed twin (#1447). A reader can carry the tenant aggregate and still have
     * no time axis on it — so this is its own 501, not inherited from `tenantMetrics` —
     * and the same forced-tenant rules hold, because it is the same grain.
     */
    describe('tenant-metrics-series', () => {
      const seen: unknown[] = [];
      const seriesReader = {
        ...tenantReader,
        tenantMetricsSeries: async (input: unknown) => {
          seen.push(input);
          return [
            { scopeId: '01SCOPE', start: '2026-09-13T10:00:00Z', bucketMinutes: 60, requests: 12, errors: 1, durationP50: 10, durationP95: 40 },
            { scopeId: '01SCOPE', start: '2026-09-13T11:00:00Z', bucketMinutes: 60, requests: 9, errors: 0, durationP50: 8, durationP95: 30 },
          ];
        },
      };

      it('501s when the reader has the aggregate but cannot bucket it', async () => {
        const app = appWith(tenantReader); // tenantMetrics present, tenantMetricsSeries absent
        const res = await app.request('/observability/tenant-metrics-series?scopeId=01SCOPE', { headers: asBuilder });
        expect(res.status).toBe(501);
      });

      it('validates absolute bounds, refuses an old reader, and keeps the principal tenant', async () => {
        const bounds = new URLSearchParams({ since: '2026-09-01T10:00:00Z', until: '2026-09-01T10:30:00Z' });
        const path = `/observability/tenant-metrics-series?scopeId=01SCOPE&${bounds}`;
        expect((await appWith(seriesReader).request(path, { headers: asBuilder })).status).toBe(501);
        const app = appWith({ ...seriesReader, absoluteTenantWindows: true });
        const foreign = tenantId.parse(ulid());
        expect((await app.request(`${path}&tenantId=${foreign}`, { headers: asBuilder })).status).toBe(200);
        expect(seen.at(-1)).toMatchObject({ tenantId: builderTenant, since: bounds.get('since'), until: bounds.get('until'), scopeIds: ['01SCOPE'] });
        expect((await app.request('/observability/tenant-metrics-series?scopeId=01SCOPE&since=2026-09-01T10:00:00Z', { headers: asBuilder })).status).toBe(400);
      });

      it('answers a bucketed series for the named scopes, tenant from the principal', async () => {
        const app = appWith(seriesReader);
        const res = await app.request('/observability/tenant-metrics-series?scopeId=01SCOPE&scopeId=01OTHER&hours=6', {
          headers: asBuilder,
        });
        expect(res.status).toBe(200);
        expect(await res.json()).toMatchObject([
          { scopeId: '01SCOPE', start: '2026-09-13T10:00:00Z', bucketMinutes: 60, requests: 12, durationP50: 10, durationP95: 40 },
          { scopeId: '01SCOPE', start: '2026-09-13T11:00:00Z', requests: 9 },
        ]);
        expect(seen.at(-1)).toEqual({ tenantId: builderTenant, scopeIds: ['01SCOPE', '01OTHER'], hours: 6 });
      });

      it('ignores a tenantId a builder puts in the query, and requires one from staff', async () => {
        const app = appWith(seriesReader);
        const someoneElse = tenantId.parse(ulid());
        const res = await app.request(`/observability/tenant-metrics-series?scopeId=01SCOPE&tenantId=${someoneElse}`, {
          headers: asBuilder,
        });
        expect(res.status).toBe(200);
        expect(seen.at(-1)).toMatchObject({ tenantId: builderTenant });
        expect((await app.request('/observability/tenant-metrics-series?scopeId=01SCOPE', { headers: asStaff })).status).toBe(
          400,
        );
        const staff = await app.request(`/observability/tenant-metrics-series?scopeId=01SCOPE&tenantId=${someoneElse}`, {
          headers: asStaff,
        });
        expect(staff.status).toBe(200);
        expect(seen.at(-1)).toMatchObject({ tenantId: someoneElse });
      });

      /** An unnarrowed ask is not on offer, and the window is bounded like its neighbours. */
      it('refuses an ask that names no scope, and bounds the window', async () => {
        const app = appWith(seriesReader);
        expect((await app.request('/observability/tenant-metrics-series', { headers: asBuilder })).status).toBe(400);
        expect(
          (await app.request('/observability/tenant-metrics-series?scopeId=01SCOPE&hours=9000', { headers: asBuilder }))
            .status,
        ).toBe(400);
      });

      /** The list is capped at the published constant — the number a batching caller is written against. */
      it('refuses a scope list past TENANT_SERIES_SCOPE_CAP, and takes one exactly at it', async () => {
        const app = appWith(seriesReader);
        const ids = (n: number) => Array.from({ length: n }, (_, i) => `scopeId=01S${String(i).padStart(3, '0')}`).join('&');
        expect(
          (await app.request(`/observability/tenant-metrics-series?${ids(TENANT_SERIES_SCOPE_CAP)}`, { headers: asBuilder }))
            .status,
        ).toBe(200);
        expect(
          (await app.request(`/observability/tenant-metrics-series?${ids(TENANT_SERIES_SCOPE_CAP + 1)}`, { headers: asBuilder }))
            .status,
        ).toBe(400);
      });
    });

    // #1747: the tenant's `ctx.log` lines by template, and one template's lines.
    describe('log patterns (#1747)', () => {
      const seen: { patterns: unknown[]; logs: unknown[] } = { patterns: [], logs: [] };
      const patternReader = {
        ...reader,
        tenantLogPatterns: async (input: unknown) => {
          seen.patterns.push(input);
          return { total: 0, bucketMs: 360_000, patterns: [], truncated: false, estimated: false };
        },
        tenantLogs: async (input: unknown) => {
          seen.logs.push(input);
          return { events: [], incomplete: false };
        },
      };

      it('501s on a reader that cannot group, and forces the caller\'s tenant', async () => {
        expect((await appWith(reader).request('/observability/tenant-log-patterns', { headers: asBuilder })).status).toBe(501);
        const app = appWith(patternReader);
        const other = tenantId.parse(ulid());
        expect((await app.request(`/observability/tenant-log-patterns?tenantId=${other}`, { headers: asBuilder })).status).toBe(200);
        expect(seen.patterns.at(-1)).toMatchObject({ tenantId: builderTenant, buckets: 30 });
      });

      it('takes levels (debug included) and operations as alternatives, and a bucket count', async () => {
        const app = appWith(patternReader);
        const res = await app.request(
          '/observability/tenant-log-patterns?scopeId=01SCOPE&level=debug&level=error&operation=acme%2Freply&buckets=60&hours=3',
          { headers: asBuilder },
        );
        expect(res.status).toBe(200);
        const input = seen.patterns.at(-1) as { from: number; to: number };
        expect(input).toMatchObject({ scopeId: '01SCOPE', level: ['debug', 'error'], operation: ['acme/reply'], buckets: 60 });
        expect(input.to - input.from).toBe(3 * 3_600_000);
        for (const bad of ['level=fatal', 'buckets=500', 'hours=100']) {
          expect((await app.request(`/observability/tenant-log-patterns?${bad}`, { headers: asBuilder })).status, bad).toBe(400);
        }
      });

      it('passes a template to the log read, and refuses one no line could carry', async () => {
        const app = appWith(patternReader);
        const template = 'reply to {ticketId} bounced';
        expect((await app.request(`/observability/tenant-logs?template=${encodeURIComponent(template)}`, { headers: asBuilder })).status).toBe(200);
        expect(seen.logs.at(-1)).toMatchObject({ tenantId: builderTenant, template });
        expect((await app.request(`/observability/tenant-logs?template=${'x'.repeat(501)}`, { headers: asBuilder })).status).toBe(400);
        // Empty is refused too — never read as "no template", which is the whole log.
        const before = seen.logs.length;
        expect((await app.request('/observability/tenant-logs?template=', { headers: asBuilder })).status).toBe(400);
        expect(seen.logs).toHaveLength(before);
        // Absent is still no filter.
        expect((await app.request('/observability/tenant-logs', { headers: asBuilder })).status).toBe(200);
        expect((seen.logs.at(-1) as { template?: string }).template).toBeUndefined();
      });
    });

    // #1746: the request record's three reads — histogram, facets, list. Same grain and the
    // same forced tenant as the logs; what is new is the shared query they parse.
    describe('the request reads (#1746)', () => {
      const requestSeen: Record<string, unknown[]> = { volume: [], facets: [], list: [] };
      const requestReader = {
        ...reader,
        tenantRequestVolume: async (input: unknown) => {
          requestSeen['volume']!.push(input);
          return { bucketMs: 120_000, buckets: [], estimated: false };
        },
        tenantRequestFacets: async (input: unknown) => {
          requestSeen['facets']!.push(input);
          return { total: 0, facets: {}, estimated: false };
        },
        tenantRequests: async (input: unknown) => {
          requestSeen['list']!.push(input);
          return [];
        },
      };
      const routes = ['tenant-request-volume', 'tenant-request-facets', 'tenant-requests'] as const;

      it('501s on a reader that cannot aggregate', async () => {
        const app = appWith(reader);
        for (const r of routes) {
          expect((await app.request(`/observability/${r}`, { headers: asBuilder })).status).toBe(501);
        }
      });

      it('narrows every read to the caller\'s own tenant, whatever the query names', async () => {
        const app = appWith(requestReader);
        const someoneElse = tenantId.parse(ulid());
        for (const r of routes) {
          expect((await app.request(`/observability/${r}?tenantId=${someoneElse}`, { headers: asBuilder })).status).toBe(200);
        }
        for (const seen of Object.values(requestSeen)) {
          expect(seen.at(-1)).toMatchObject({ tenantId: builderTenant });
        }
      });

      it('parses facet filters, a bucket count and the facets asked for', async () => {
        const app = appWith(requestReader);
        const q = 'scopeId=01SCOPE&level=warn&level=error&operation=acme%2Fcreate&status=409&hours=3';
        await app.request(`/observability/tenant-request-volume?${q}&buckets=120`, { headers: asBuilder });
        const volume = requestSeen['volume']!.at(-1) as { from: number; to: number; where: unknown; buckets: number };
        expect(volume).toMatchObject({
          tenantId: builderTenant,
          scopeId: '01SCOPE',
          buckets: 120,
          where: { level: ['warn', 'error'], operation: ['acme/create'], status: ['409'] },
        });
        expect(volume.to - volume.from).toBe(3 * 3_600_000);
        await app.request(`/observability/tenant-request-facets?${q}&facet=operation&facet=level`, { headers: asBuilder });
        expect(requestSeen['facets']!.at(-1)).toMatchObject({ keys: ['operation', 'level'] });
      });

      it('refuses a filter or window that could only ever match nothing', async () => {
        const app = appWith(requestReader);
        const bad = [
          'tenant-request-volume?level=fatal',
          'tenant-request-volume?status=abc',
          'tenant-request-volume?buckets=5000',
          'tenant-request-facets?facet=tenantId',
          'tenant-requests?limit=0',
          'tenant-requests?hours=100',
          `tenant-requests?search=${'x'.repeat(201)}`,
        ];
        for (const path of bad) {
          expect((await app.request(`/observability/${path}`, { headers: asBuilder })).status, path).toBe(400);
        }
      });

      // #2762: the list takes free text; the counts cannot honour it, and say so by a reason
      // a client keys on — never counts of every request under a filter they ignored.
      it('takes search on the list and refuses it on the counts, with a stable reason', async () => {
        const app = appWith(requestReader);
        await app.request('/observability/tenant-requests?search=%20POST%20%2Forders%20', { headers: asBuilder });
        expect(requestSeen['list']!.at(-1)).toMatchObject({ search: 'POST /orders' });
        // Refused before the directory read and the reader: a refused count costs nothing.
        const listScopes = vi.spyOn(host.admin, 'listScopes');
        const counted = requestSeen['volume']!.length + requestSeen['facets']!.length;
        for (const r of ['tenant-request-volume', 'tenant-request-facets']) {
          const res = await app.request(`/observability/${r}?search=orders`, { headers: asBuilder });
          expect(res.status, r).toBe(400);
          expect(res.headers.get('content-type')).toContain('application/problem+json');
          expect(await res.json()).toMatchObject({
            code: 'validation_failed',
            reason: REQUEST_SEARCH_NOT_COUNTED,
            detail: expect.stringContaining('search applies to the request list'),
          });
        }
        expect(listScopes).not.toHaveBeenCalled();
        expect(requestSeen['volume']!.length + requestSeen['facets']!.length).toBe(counted);
        listScopes.mockRestore();
      });
    });

    // #2762: the Lines histogram and facets, and the list's matching filters.
    describe('the line reads (#2762)', () => {
      const lineSeen: Record<string, unknown[]> = { volume: [], facets: [], list: [] };
      const lineReader = {
        ...reader,
        tenantLogVolume: async (input: unknown) => {
          lineSeen['volume']!.push(input);
          return { bucketMs: 120_000, buckets: [], estimated: false };
        },
        tenantLogFacets: async (input: unknown) => {
          lineSeen['facets']!.push(input);
          return { total: 0, facets: {}, estimated: false };
        },
        tenantLogs: async (input: unknown) => {
          lineSeen['list']!.push(input);
          return { events: [], incomplete: false };
        },
      };

      it('parses the Lines facets for the counts and the list, forcing the caller\'s tenant', async () => {
        expect((await appWith(reader).request('/observability/tenant-log-volume', { headers: asBuilder })).status).toBe(501);
        const app = appWith(lineReader);
        const q = `tenantId=${tenantId.parse(ulid())}&scopeId=01SCOPE&level=debug&operation=acme%2Fsweep&principalKind=system&principalKind=principal&hours=3`;
        for (const r of ['tenant-log-volume', 'tenant-log-facets', 'tenant-logs']) {
          expect((await app.request(`/observability/${r}?${q}`, { headers: asBuilder })).status, r).toBe(200);
        }
        const where = { level: ['debug'], operation: ['acme/sweep'], principalKind: ['system', 'principal'] };
        expect(lineSeen['volume']!.at(-1)).toMatchObject({ tenantId: builderTenant, scopeId: '01SCOPE', buckets: 90, where });
        expect(lineSeen['facets']!.at(-1)).toMatchObject({ tenantId: builderTenant, where });
        expect(lineSeen['list']!.at(-1)).toMatchObject({
          tenantId: builderTenant,
          level: 'debug',
          operation: ['acme/sweep'],
          principalKind: ['system', 'principal'],
        });
      });

      it('refuses on the counts what no cube holds — a search, one request — with the stable reason', async () => {
        const app = appWith(lineReader);
        for (const bad of ['search=orders', `invocationId=${ulid()}`]) {
          const res = await app.request(`/observability/tenant-log-facets?${bad}`, { headers: asBuilder });
          expect(res.status, bad).toBe(400);
          expect(await res.json()).toMatchObject({ code: 'validation_failed', reason: REQUEST_SEARCH_NOT_COUNTED });
        }
        for (const bad of ['level=log', 'template=', 'buckets=5000']) {
          expect((await app.request(`/observability/tenant-log-volume?${bad}`, { headers: asBuilder })).status, bad).toBe(400);
        }
      });
    });
  });
});

/**
 * #321: a LEGACY scope's data must survive a prod promote. Pre-#286, a legacy scope
 * (servingRef null) routes through its bound version's per-version dispatch script; a
 * naive promote rebinds it to the incoming version's fresh, empty script and strands the
 * data (`0001-init` re-runs against empty storage). This drives the WHOLE promote path
 * against a STATEFUL dispatch fake — per-script scope storage the export/restore verbs
 * actually read and write. That fidelity is exactly what the no-op deploy fake lacked,
 * and the reason the bug shipped green: a promote must ADOPT a legacy scope onto the
 * stable serving script (moving its bytes) before it advances the version pointer.
 */
describe('control-plane API — adopt-on-promote (#321)', () => {
  let dir: string;
  let host: SqliteScopeHost;
  let app: ReturnType<typeof createControlPlaneApi>;
  const staff = platformActorId.parse(ulid());
  const auth = { [DEV_ACTOR_HEADER]: staff };

  // A Durable Object namespace, modelled: data belongs to the SCRIPT it was written
  // under. ref → (scopeId → dump tables). Rerouting a scope to a different script that
  // was never written its bytes resolves EMPTY — the whole hazard #321 is about.
  let scripts: Map<string, Map<string, ScopeDumpTable[]>>;
  let archived: Map<string, VerticalBundle['modules']>;
  let failServeRef: string | null; // when set, an upload to THIS ref throws (a flaky serve)
  // Every upload this suite performs, so a test can assert what a PROMOTE re-sent (#340).
  const uploads: {
    ref: string;
    assets?: {
      files: { path: string; hash: string; content?: Uint8Array }[];
      recoverContent?: (a: { path: string; hash: string }) => Promise<Uint8Array | undefined>;
    };
    supplySweeper?: boolean;
  }[] = [];
  // Every asset read-back the serve asked the host for (#578), so a test can assert
  // WHICH script the bytes are recovered from (the version's archive, never the stable).
  const assetFetches: { ref: string; path: string }[] = [];

  const ensure = (ref: string) => {
    let s = scripts.get(ref);
    if (!s) scripts.set(ref, (s = new Map()));
    return s;
  };
  const dispatchCalls: string[] = [];
  const clientFor = (ref: string) =>
    marked(ref, ({
      exportScope: async (sc: string) => { dispatchCalls.push('export'); return ensure(ref).get(sc) ?? []; },
      // A deployment that predates the load stamp (#1722): a move off it keeps its source.
      exportScopeStamped: async (sc: string) => {
        dispatchCalls.push('export');
        return { tables: ensure(ref).get(sc) ?? [], loadStamp: null, revision: null };
      },
      ...NO_SERVICE_ACCOUNTS,
      listScopeTables: async () => [],
      loadMarker: async () => 'unfenced',
      restoreScope: async (_t: string, sc: string, tables: ScopeDumpTable[]) => {
        dispatchCalls.push('restore');
        ensure(ref).set(sc, tables);
        return { tables: tables.length };
      },
    }) as unknown as VerticalClient);

  beforeAll(() => {
    dir = mkdtempSync(join(tmpdir(), 'cp-adopt-'));
    scripts = new Map();
    archived = new Map();
    failServeRef = null;
    host = new SqliteScopeHost({ dir });
    app = createControlPlaneApi({
      host,
      authenticate: UNSAFE_devPlatformActorAuth(),
      // A clean-room environment derives its `--<tag>` hostname from the tenant-app
      // convention, which needs a platform base domain (the preview-isolation test below
      // creates one). Harmless to the legacy-scope tests, which mint no previews.
      platformBaseDomains: ['global.substrat.run'],
      deployVertical: async (ref, bundle) => {
        if (ref === failServeRef) throw new Error('WfP upload failed (500): namespace unreachable');
        uploads.push({
          ref,
          assets: bundle.assets as never,
          supplySweeper: bundle.supplySweeper,
        });
        if (!archived.has(ref)) archived.set(ref, bundle.modules); // the archive script keeps the bytes it was pushed with
        ensure(ref); // registering a script creates its (empty) storage namespace
      },
      // An upload reads back the bytes its archive script holds, which a promote judges against its push (D-84).
      fetchVerticalModules: async (ref) => archived.get(ref) ?? [
        { name: 'worker.js', content: new TextEncoder().encode('export default {}'), contentType: 'application/javascript+module' },
      ],
      fetchVerticalAsset: async (ref, asset) => {
        assetFetches.push({ ref, path: asset.path });
        return new TextEncoder().encode('<!doctype html>');
      },
      resolveVerticalRef: async (ref) => clientFor(ref),
      resolveVerticalVersion: async (slug, versionId) => clientFor(deploymentRefFor(slug, versionId)),
    });
  });
  afterAll(async () => {
    await host.close();
    rmSync(dir, { recursive: true, force: true });
  });

  const manifest = (over: Record<string, unknown> = {}) => ({
    version: '0.1.0',
    entry: 'worker.js',
    compatibilityDate: '2025-01-01',
    doClasses: ['ScopeDO'],
    bindings: [{ type: 'durable_object_namespace', name: 'SCOPE', class_name: 'ScopeDO' }],
    digests: { manifest: 'm1', permission: 'p1', migration: 'g1' },
    registry: { permissions: [], roles: [], entityGrants: [] },
    ...over,
  });
  // A staff push pinned to a tenant registers `<tenantSlug>/crm` owned + auto-admitted
  // (private) — a dispatch-backed vertical, so `deploymentRef` is set and the serve path
  // engages. The pin isolates each test on its own prefixed vertical.
  const push = async (pinTenantSlug: string, m: Record<string, unknown>, body = 'export default {}') => {
    const fd = new FormData();
    fd.set('manifest', JSON.stringify(await heldManifest(m)));
    fd.set('tenant', pinTenantSlug);
    fd.set('worker.js', new Blob([body], { type: 'application/javascript+module' }), 'worker.js');
    return app.request('/verticals/crm/deploy', { method: 'POST', headers: auth, body: fd });
  };
  const promote = (slug: string, versionId: string) =>
    app.request(`/verticals/${encodeURIComponent(slug)}/channels/prod/promote`, {
      method: 'POST',
      headers: { ...auth, 'content-type': 'application/json' },
      body: JSON.stringify({ versionId }),
    });
  const customers: ScopeDumpTable = {
    name: 'customers',
    ddl: 'CREATE TABLE customers(name TEXT)',
    columns: ['name'],
    rows: [['Acme AB']],
  };

  // Set up a legacy scope: push v1, provision the scope BEFORE any prod promote (so it is
  // born servingRef-null), bind it to v1, and seed its data into v1's per-version script.
  const legacyScope = async (pin: string, { activate = true } = {}) => {
    const t = tenantId.parse(ulid());
    await host.admin.createTenant(staff, { id: t, slug: pin, name: pin });
    const v1res = await push(pin, manifest({ version: '0.1.0' }));
    const v1 = await v1res.json();
    const slug: string = v1.verticalSlug;
    const sc = scopeId.parse(ulid());
    await host.provisionScope(staff, { tenantId: t, scopeId: sc, vertical: slug });
    if (activate) await host.admin.activateScope(staff, t, sc);
    await host.admin.bindScopeVersion(staff, t, sc, v1.id);
    ensure(deploymentRefFor(slug, v1.id)).set(sc, [customers]); // its data lives on v1's script
    return { t, slug, sc, v1: v1.id as string };
  };

  it('keeps a legacy scope’s data across a prod promote — adopted onto the serving script, not stranded', async () => {
    const { t, slug, sc, v1 } = await legacyScope('adopt-co');
    // Sanity: the scope is legacy (no serving ref yet) and its data is on v1's script.
    expect((await host.admin.getScopeRecord(staff, t, sc))?.servingRef ?? null).toBeNull();

    const v2res = await push('adopt-co', manifest({ version: '0.2.0' }));
    const v2 = (await v2res.json()).id as string;
    const res = await promote(slug, v2);
    expect(res.status).toBe(200);

    const stable = stableDeploymentRefFor(slug);
    const rec = await host.admin.getScopeRecord(staff, t, sc);
    // The invariant: the scope now routes to the STABLE serving script, not v2's
    // per-version archive script, and its version pointer advanced.
    expect(rec?.servingRef).toBe(stable);
    expect(rec?.verticalVersionId).toBe(v2);
    // The bytes followed: the serving script holds the row; the fresh v2 archive script
    // was NEVER written the scope (that is what stranding would have looked like).
    expect(scripts.get(stable)?.get(sc)).toEqual([customers]);
    expect(scripts.get(deploymentRefFor(slug, v2))?.has(sc)).toBeFalsy();
    // v1's script is left intact (data-first: the adopt copies, it does not move).
    expect(scripts.get(deploymentRefFor(slug, v1))?.get(sc)).toEqual([customers]);
  });

  it('a promote carries out the sweeper decision the push recorded, without re-making it (#1902)', async () => {
    const t = tenantId.parse(ulid());
    await host.admin.createTenant(staff, { id: t, slug: 'sweep-co', name: 'sweep-co' });
    const schedules = [{ moduleId: 'crm', operation: 'crm/tick', cadence: { everyMinutes: 5 } }];
    // Its bundle registers the scope host the supplied sweeper runs (#1646).
    const registers = `globalThis[Symbol.for("${PLATFORM_SWEEP_HOST_KEY}")] = () => null; export default {}`;
    const pushed = await (await push('sweep-co', manifest({ schedules, sweeperClasses: [] }), registers)).json();
    expect(uploads.at(-1)).toMatchObject({ ref: pushed.deploymentRef, supplySweeper: true });
    expect((await promote(pushed.verticalSlug, pushed.id)).status).toBe(200);
    // The serving upload: the same answer, or the stable script would lose the sweeper the archive has.
    expect(uploads.at(-1)).toMatchObject({ ref: stableDeploymentRefFor(pushed.verticalSlug), supplySweeper: true });
  });

  it('an old-shape version promotes, and rolls back, exactly as it did before #1902', async () => {
    const t = tenantId.parse(ulid());
    await host.admin.createTenant(staff, { id: t, slug: 'oldshape-co', name: 'oldshape-co' });
    // A version pushed before the decision existed: its manifest records none, and its config
    // binds SWEEPER to another class — a half-match a push today refuses. Promoting it must
    // neither refuse nor quietly start supplying a sweeper it never had.
    // #2339: the DO classes are part of the migration digest the platform derives, so the first
    // version declares the same two the old one does — the promotes below are not migration changes.
    const first = await (await push('oldshape-co', manifest({ doClasses: ['ScopeDO', 'Timer'] }))).json();
    const slug: string = first.verticalSlug;
    const id = ulid();
    const schedules = [{ moduleId: 'crm', operation: 'crm/tick', cadence: { everyMinutes: 5 } }];
    const old = manifest({
      version: '0.0.9',
      schedules,
      doClasses: ['ScopeDO', 'Timer'],
      bindings: [...manifest().bindings, { type: 'durable_object_namespace', name: 'SWEEPER', class_name: 'Timer' }],
    });
    await host.admin.publishVersion(staff, await heldVersion({
      id,
      verticalSlug: slug,
      version: '0.0.9',
      manifestDigest: 'm1',
      permissionDigest: EMPTY_REGISTRY_DIGEST,
      migrationDigest: 'g1',
      deploymentRef: deploymentRefFor(slug, id),
      manifestJson: JSON.stringify(old),
    }));
    await host.admin.admitVersion(staff, id);
    expect((await promote(slug, id)).status).toBe(200);
    expect(uploads.at(-1)).toMatchObject({ ref: stableDeploymentRefFor(slug) });
    expect(uploads.at(-1)!.supplySweeper).toBeUndefined();
    // And back again — a rollback to the other version is just as unconditional.
    expect((await promote(slug, first.id)).status).toBe(200);
    expect((await promote(slug, id)).status).toBe(200);
    expect(uploads.at(-1)!.supplySweeper).toBeUndefined();
  });

  it('a promote re-attaches the version’s static assets from the retained manifest (#340)', async () => {
    const t = tenantId.parse(ulid());
    await host.admin.createTenant(staff, { id: t, slug: 'asset-co', name: 'asset-co' });
    const body = '<!doctype html>';
    const files = [
      {
        path: '/index.html',
        hash: await assetHash(new TextEncoder().encode(body), '/index.html'),
        size: body.length,
        contentType: 'text/html; charset=utf-8',
      },
    ];
    const fd = new FormData();
    fd.set(
      'manifest',
      JSON.stringify(manifest({ assets: { notFoundHandling: 'single-page-application', files } })),
    );
    fd.set('tenant', 'asset-co');
    fd.set('worker.js', new Blob(['export default {}'], { type: 'application/javascript+module' }), 'worker.js');
    fd.set('asset:/index.html', new Blob([body], { type: 'text/html; charset=utf-8' }), 'asset:/index.html');
    const pushed = await (await app.request('/verticals/crm/deploy', { method: 'POST', headers: auth, body: fd })).json();

    const before = uploads.length;
    expect((await promote(pushed.verticalSlug, pushed.id)).status).toBe(200);

    // The serving upload carries the SAME content addresses the push did — read back from
    // the retained manifest, with no bytes: the runtime dedupes per SCRIPT, so hashes the
    // stable script has held before re-attach for free.
    const serve = uploads.slice(before).find((u) => u.ref === stableDeploymentRefFor(pushed.verticalSlug));
    expect(serve?.assets?.files.map((f) => f.path)).toEqual(['/index.html']);
    expect(serve!.assets!.files[0]!.hash).toBe(files[0]!.hash);
    expect(serve!.assets!.files[0]!.content).toBeUndefined();
    // …and for hashes it has NOT (every first serve of new content, #578), the upload can
    // recover the bytes on demand — from the promoted VERSION's archive script, the same
    // bundle store the modules come back from, never from the stable script it is filling.
    const recovered = await serve!.assets!.recoverContent!({ path: '/index.html', hash: files[0]!.hash });
    expect(new TextDecoder().decode(recovered!)).toBe(body);
    expect(assetFetches.at(-1)).toEqual({
      ref: deploymentRefFor(pushed.verticalSlug, pushed.id),
      path: '/index.html',
    });
  });

  it('a failed in-place serve strands nothing — the retry adopts the still-intact data', async () => {
    const { t, slug, sc, v1 } = await legacyScope('retry-co');
    const v2 = (await (await push('retry-co', manifest({ version: '0.2.0' }))).json()).id as string;
    const stable = stableDeploymentRefFor(slug);

    // First promote: the serve upload fails.
    failServeRef = stable;
    const failed = await promote(slug, v2);
    expect(failed.status).toBe(502);
    expect((await failed.json()).error).toMatch(/in-place serve failed/);
    // Nothing was rebound or stranded: the scope is untouched, its data still on v1.
    const mid = await host.admin.getScopeRecord(staff, t, sc);
    expect(mid?.servingRef ?? null).toBeNull();
    expect(mid?.verticalVersionId).toBe(v1);
    expect(scripts.get(deploymentRefFor(slug, v1))?.get(sc)).toEqual([customers]);
    expect(scripts.get(stable)?.get(sc)).toBeUndefined();

    // Retry: the serve succeeds and the still-intact data is adopted.
    failServeRef = null;
    const ok = await promote(slug, v2);
    expect(ok.status).toBe(200);
    const rec = await host.admin.getScopeRecord(staff, t, sc);
    expect(rec?.servingRef).toBe(stable);
    expect(rec?.verticalVersionId).toBe(v2);
    expect(scripts.get(stable)?.get(sc)).toEqual([customers]);
  });

  it('backfills every still-legacy scope of a vertical in one call (idempotent)', async () => {
    const { t, slug, sc } = await legacyScope('backfill-co');
    // A second legacy scope on the same vertical.
    const sc2 = scopeId.parse(ulid());
    const v1 = (await host.admin.getScopeRecord(staff, t, sc))!.verticalVersionId!;
    await host.provisionScope(staff, { tenantId: t, scopeId: sc2, vertical: slug });
    await host.admin.activateScope(staff, t, sc2);
    await host.admin.bindScopeVersion(staff, t, sc2, v1);
    ensure(deploymentRefFor(slug, v1)).set(sc2, [customers]);

    // Promote so a serving script exists, but adopt only the FIRST scope automatically by
    // pretending the second predates it: it is already active + legacy, so the vertical-
    // wide backfill must pick it up. (Both are adopted by the promote; re-running the
    // backfill must then be a no-op — the idempotency the runbook depends on.)
    const v2 = (await (await push('backfill-co', manifest({ version: '0.2.0' }))).json()).id as string;
    expect((await promote(slug, v2)).status).toBe(200);

    const res = await app.request(`/verticals/${encodeURIComponent(slug)}/adopt-serving`, {
      method: 'POST',
      headers: { ...auth, 'content-type': 'application/json' },
    });
    expect(res.status).toBe(200);
    const body = await res.json();
    // Both scopes are already on the serving script after the promote → all reported as
    // already-adopted, none freshly adopted. A second run never double-moves data.
    expect(body.adopted).toEqual([]);
    expect([...body.alreadyAdopted].sort()).toEqual([sc, sc2].sort());
    const stable = stableDeploymentRefFor(slug);
    expect(scripts.get(stable)?.get(sc)).toEqual([customers]);
    expect(scripts.get(stable)?.get(sc2)).toEqual([customers]);
  });

  it('reports prod’s SERVING version, not the promoted pointer, when an in-place serve fails (#321)', async () => {
    const t = tenantId.parse(ulid());
    await host.admin.createTenant(staff, { id: t, slug: 'serve-co', name: 'serve-co' });
    const v1 = await (await push('serve-co', manifest({ version: '0.1.0' }))).json();
    const slug: string = v1.verticalSlug;
    expect((await promote(slug, v1.id)).status).toBe(200); // serving := v1

    const v2 = (await (await push('serve-co', manifest({ version: '0.2.0' }))).json()).id as string;
    failServeRef = stableDeploymentRefFor(slug); // the next in-place serve upload throws
    const failed = await promote(slug, v2);
    expect(failed.status).toBe(502); // pointer moved to v2, but the serve failed
    failServeRef = null;

    const channels = (await (
      await app.request(`/verticals/${encodeURIComponent(slug)}/channels`, { headers: auth })
    ).json()).entries;
    const prod = channels.find((c: { channel: string }) => c.channel === 'prod');
    // The channel pointer is honestly recorded (it IS an audited promotion decision)...
    expect(prod.versionId).toBe(v2);
    // ...but the serving truth is surfaced alongside it: the scopes still run v1. This is
    // what stops `versions` reporting v2 as deployed when it is not.
    expect(prod.servingVersionId).toBe(v1.id);
  });

  it('keeps every preview frozen across prod promotes and bulk adoption, while real installs advance (#1724)', async () => {
    const { t, slug, sc: prod, v1 } = await legacyScope('preview-co');
    await host.admin.bindHostname(staff, { hostname: 'preview-co.global.substrat.run', tenantId: t, scopeId: prod, surface: 'app', region: null, canonical: true });
    const stable = stableDeploymentRefFor(slug);
    const original = deploymentRefFor(slug, v1);
    const previews: { scopeId: string; hostname: string }[] = [];
    // Source-less per-build and persistent dashboard previews, plus a REAL data fork.
    for (const extra of [
      { tag: 'test', empty: true, ttlHours: null },
      { tag: 'build', empty: true, ttlHours: 24 },
      { tag: 'fork', ttlHours: null },
      { tag: 'old-pin', empty: true, ttlHours: null },
    ]) {
      const res = await app.request(`/verticals/${encodeURIComponent(slug)}/previews`, {
        method: 'POST', headers: { ...auth, 'content-type': 'application/json' },
        body: JSON.stringify({ versionId: v1, ...extra }),
      });
      const preview = await res.json();
      expect(res.status, JSON.stringify(preview)).toBe(201);
      previews.push(preview);
      if (extra.tag === 'fork') {
        expect((await host.admin.getScopeRecord(staff, t, preview.scopeId))?.forkedFrom).toBe(prod);
        expect(scripts.get(original)?.get(preview.scopeId)).toEqual([customers]);
      }
      ensure(original).set(preview.scopeId, [customers]);
    }
    const pinned = previews[3]!;
    // Simulate historical adoption. Prevention must neither advance nor repair this pin.
    await host.admin.setScopeServingRef(staff, t, pinned.scopeId, stable);
    ensure(stable).set(pinned.scopeId, [customers]);
    const before = await Promise.all(previews.map((p) => host.admin.getScopeRecord(staff, t, p.scopeId)));
    const foreignTenant = tenantId.parse(ulid());
    await host.admin.createTenant(staff, { id: foreignTenant, slug: 'other-preview-co', name: 'Other' });
    const excluded = [];
    for (const [tenant, status] of [[t, 'suspended'], [t, 'provisioning'], [foreignTenant, 'active']] as const) {
      const id = scopeId.parse(ulid());
      await host.provisionScope(staff, { tenantId: tenant, scopeId: id, vertical: slug });
      await host.admin.bindScopeVersion(staff, tenant, id, v1);
      if (status !== 'provisioning') await host.admin.activateScope(staff, tenant, id);
      if (status === 'suspended') await host.admin.suspendScope(staff, tenant, id);
      excluded.push({ tenant, id, before: await host.admin.getScopeRecord(staff, tenant, id) });
    }

    const v2 = (await (await push('preview-co', manifest({ version: '0.2.0' }))).json()).id as string;
    for (let retry = 0; retry < 2; retry++) {
      expect((await promote(slug, v2)).status).toBe(200);
      const bulk = await app.request(`/verticals/${encodeURIComponent(slug)}/adopt-serving`, {
        method: 'POST', headers: auth,
      });
      expect(bulk.status).toBe(200);
      expect(await bulk.json()).toMatchObject({ adopted: [], alreadyAdopted: [prod] });
      for (const [i, preview] of previews.entries()) {
        const rec = await host.admin.getScopeRecord(staff, t, preview.scopeId);
        expect(rec).toEqual(before[i]);
        const ref = preview === pinned ? stable : original;
        const route = await host.admin.resolveHostname(preview.hostname);
        expect(route).toMatchObject({ scopeId: preview.scopeId, deploymentRef: ref });
        // Read from the resolved deployment, not just the reported version pointer.
        expect(scripts.get(route!.deploymentRef!)?.get(preview.scopeId)).toEqual([customers]);
        if (preview !== pinned) expect(scripts.get(stable)?.has(preview.scopeId) ?? false).toBe(false);
      }
      expect(await host.admin.getScopeRecord(staff, t, prod)).toMatchObject({
        verticalVersionId: v2, servingRef: stable,
      });
      expect(scripts.get(stable)?.get(prod)).toEqual([customers]);
      for (const other of excluded) {
        expect(await host.admin.getScopeRecord(staff, other.tenant, other.id)).toEqual(other.before);
        expect(scripts.get(stable)?.has(other.id) ?? false).toBe(false);
      }
    }
    // The public/listed promotion path still leaves installs opted into their version. Both
    // versions vouched for by staff: a listed vertical's prod takes no auto-admitted one (#2565).
    await host.admin.admitVersion(staff, v1);
    await host.admin.admitVersion(staff, v2);
    await host.admin.setVerticalListed(staff, slug, true);
    expect((await promote(slug, v1)).status).toBe(200);
    expect((await host.admin.getScopeRecord(staff, t, prod))?.verticalVersionId).toBe(v2);
    await host.admin.setVerticalListed(staff, slug, false);
  });

  it('bulk adoption still adopts an install beside previews and refuses explicit preview adoption before side effects (#1724)', async () => {
    const { t, slug, sc, v1 } = await legacyScope('preview-adopt-co');
    const stable = stableDeploymentRefFor(slug);
    // Register an already-serving vertical without invoking the promote cascade first.
    await host.admin.setVerticalServing(staff, slug, { ref: stable, versionId: v1, doClasses: ['ScopeDO'], migrationTag: 'v1' });
    const previews = [];
    for (const pinned of [false, true]) {
      const id = scopeId.parse(ulid());
      await host.provisionScope(staff, { tenantId: t, scopeId: id, vertical: slug, kind: 'preview' });
      await host.admin.activateScope(staff, t, id);
      await host.admin.bindScopeVersion(staff, t, id, v1);
      if (pinned) await host.admin.setScopeServingRef(staff, t, id, stable);
      previews.push(id);
    }
    const bulk = await app.request(`/verticals/${encodeURIComponent(slug)}/adopt-serving`, { method: 'POST', headers: auth });
    expect(bulk.status).toBe(200);
    expect(await bulk.json()).toMatchObject({ adopted: [sc], alreadyAdopted: [] });
    expect(scripts.get(stable)?.get(sc)).toEqual([customers]);

    const pinSpy = vi.spyOn(host.admin, 'setScopeServingRef');
    const servingSpy = vi.spyOn(host.admin, 'verticalServing');
    const bindSpy = vi.spyOn(host.admin, 'bindScopeVersion');
    const callsBefore = dispatchCalls.length;
    try {
      for (const id of previews) {
        const before = await host.admin.getScopeRecord(staff, t, id);
        const res = await app.request(`/tenants/${t}/scopes/${id}/adopt-serving`, { method: 'POST', headers: auth });
        expect(res.status).toBe(409);
        expect((await res.json()).error).toMatch(/preview/);
        expect(await host.admin.getScopeRecord(staff, t, id)).toEqual(before);
      }
      for (const [tenant, id] of [[t, ulid()], [tenantId.parse(ulid()), previews[0]!]]) {
        const res = await app.request(`/tenants/${tenant}/scopes/${id}/adopt-serving`, { method: 'POST', headers: auth });
        expect(res.status).toBe(404);
      }
      expect(dispatchCalls).toHaveLength(callsBefore);
      expect(pinSpy).not.toHaveBeenCalled();
      expect(servingSpy).not.toHaveBeenCalled();
      expect(bindSpy).not.toHaveBeenCalled();
      const install = await app.request(`/tenants/${t}/scopes/${sc}/adopt-serving`, { method: 'POST', headers: auth });
      expect(install.status).toBe(200);
      expect(await install.json()).toMatchObject({ servingRef: stable, alreadyAdopted: true });
    } finally {
      pinSpy.mockRestore();
      servingSpy.mockRestore();
      bindSpy.mockRestore();
    }
  });

  // #389 — the cross-lineage rebind: retire one lineage's install onto another, data carried.
  // Rides this describe's stateful dispatch fake: bytes belong to the script they were
  // written under, so a rebind that flips routing without moving them reads empty.
  const rebind = (t: string, sc: string, body: Record<string, unknown>) =>
    app.request(`/tenants/${t}/scopes/${encodeURIComponent(sc)}/rebind-vertical`, {
      method: 'POST',
      headers: { ...auth, 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });

  // A second lineage under its own pin, promoted so a serving script exists.
  const targetLineage = async (pin: string, m: Record<string, unknown>) => {
    await host.admin.createTenant(staff, { id: tenantId.parse(ulid()), slug: pin, name: pin });
    const v = await (await push(pin, manifest(m))).json();
    expect((await promote(v.verticalSlug, v.id)).status).toBe(200);
    return { slug: v.verticalSlug as string, versionId: v.id as string };
  };

  it('rebinds a scope onto a different lineage — data moved, directory crossed, source intact (#389)', async () => {
    const { t, slug, sc } = await legacyScope('rebind-src');
    const v2 = (await (await push('rebind-src', manifest({ version: '0.2.0' }))).json()).id as string;
    expect((await promote(slug, v2)).status).toBe(200); // adopt onto the source serving script
    const target = await targetLineage('rebind-dst', { version: '0.1.0' }); // same migration digest g1

    const res = await rebind(t, sc, { vertical: target.slug });
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.servingRef).toBe(stableDeploymentRefFor(target.slug));

    // The directory crossed in one act: slug, version pointer, and routing ref.
    const rec = await host.admin.getScopeRecord(staff, t, sc);
    expect(rec?.vertical).toBe(target.slug);
    expect(rec?.verticalVersionId).toBe(target.versionId);
    expect(rec?.servingRef).toBe(stableDeploymentRefFor(target.slug));
    // The bytes followed — and the source script's copy is intact (it is the backout).
    expect(scripts.get(stableDeploymentRefFor(target.slug))?.get(sc)).toEqual([customers]);
    expect(scripts.get(stableDeploymentRefFor(slug))?.get(sc)).toEqual([customers]);

    // Idempotent: a re-run reports already-bound and moves nothing.
    const again = await (await rebind(t, sc, { vertical: target.slug })).json();
    expect(again.alreadyBound).toBe(true);
  });

  it('refuses a lineage crossing whose migration surfaces differ, unless acknowledged (#389)', async () => {
    const { t, slug, sc } = await legacyScope('gate-src');
    const v2 = (await (await push('gate-src', manifest({ version: '0.2.0' }))).json()).id as string;
    expect((await promote(slug, v2)).status).toBe(200);
    // The target lineage's migration history diverges (g2 ≠ g1).
    const target = await targetLineage('gate-dst', {
      version: '0.1.0',
      digests: { manifest: 'm1', permission: 'p1', migration: 'g2' },
    });

    const refused = await rebind(t, sc, { vertical: target.slug });
    expect(refused.status).toBe(409);
    expect((await refused.json()).error).toMatch(/migration surfaces differ/);
    // Nothing moved, nothing crossed.
    const rec = await host.admin.getScopeRecord(staff, t, sc);
    expect(rec?.vertical).toBe(slug);
    expect(scripts.get(stableDeploymentRefFor(target.slug))?.has(sc)).toBeFalsy();

    // #2347: a bare acknowledgement names no review, so it is refused and moves nothing.
    const unbound = await rebind(t, sc, { vertical: target.slug, ackMigrations: true });
    expect(unbound.status).toBe(412);
    const why = await unbound.json();
    expect(why.reason).toBe('rebind_review_unbound');
    expect(why.detail).toContain("a CLI release whose 'substrat scope rebind' supports --review");
    expect(why.detail).not.toMatch(/\d+\.\d+\.\d+/);
    expect((await host.admin.getScopeRecord(staff, t, sc))?.vertical).toBe(slug);
    // The operator read the review: the acknowledged crossing, bound to it, proceeds.
    const shown = await rebindReview(t, sc, target.slug);
    const acked = await rebind(t, sc, { vertical: target.slug, ackMigrations: true, acknowledge: { review: shown.review } });
    expect(acked.status).toBe(200);
    expect((await host.admin.getScopeRecord(staff, t, sc))?.vertical).toBe(target.slug);
    expect(scripts.get(stableDeploymentRefFor(target.slug))?.get(sc)).toEqual([customers]);
  });

  // -- #2347: the rebind acknowledgement answers ONE review --------------------
  const rebindReview = async (t: string, sc: string, target: string) => {
    const res = await app.request(`/tenants/${t}/scopes/${sc}/rebind-review?vertical=${encodeURIComponent(target)}`, { headers: auth });
    expect(res.status, await res.clone().text()).toBe(200);
    return (await res.json()) as {
      base: { vertical: string; versionId: string } | null;
      target: { vertical: string; versionId: string };
      digestsMatch: boolean;
      migrations: { added: { sql: string | null }[]; changed: { sql: string | null }[] } | null;
      review: { base: string | null; digest: string };
    };
  };
  // A promote that changes migrations, acknowledged against the review it was shown.
  const promoteAcked = async (slug: string, versionId: string) => {
    const prod = (await host.admin.listChannels(staff, slug)).find((c) => c.channel === 'prod')?.versionId;
    const read = await app.request(
      `/verticals/${encodeURIComponent(slug)}/versions/${versionId}/migrations?base=${prod}`, { headers: auth },
    );
    const { review } = await read.json();
    return app.request(`/verticals/${encodeURIComponent(slug)}/channels/prod/promote`, {
      method: 'POST',
      headers: { ...auth, 'content-type': 'application/json' },
      body: JSON.stringify({ versionId, acknowledge: { permissionChange: true, migrationChange: true, review } }),
    });
  };
  /** A legacy scope adopted onto its source serving script, and a target lineage whose migrations differ. */
  const crossing = async (tag: string) => {
    const { t, slug, sc } = await legacyScope(`${tag}-src`);
    const v2 = (await (await push(`${tag}-src`, manifest({ version: '0.2.0' }))).json()).id as string;
    expect((await promote(slug, v2)).status).toBe(200);
    const target = await targetLineage(`${tag}-dst`, { version: '0.1.0', digests: { manifest: 'm1', permission: 'p1', migration: 'g2' } });
    return { t, slug, sc, v2, target, pin: `${tag}-dst` };
  };
  const stays = async (t: string, sc: string, slug: string, target: string) => {
    const rec = await host.admin.getScopeRecord(staff, t, sc);
    expect(rec?.vertical).toBe(slug);
    expect(rec?.servingRef).toBe(stableDeploymentRefFor(slug));
    expect(scripts.get(stableDeploymentRefFor(target))?.has(sc)).toBeFalsy();
  };

  it('the rebind review names both sides and the migrations the target adds, bound in the same answer (#2347)', async () => {
    const { t, sc, slug, v2, target } = await crossing('rv-read');
    const shown = await rebindReview(t, sc, target.slug);
    expect(shown.base).toEqual({ vertical: slug, versionId: v2 });
    expect(shown.target).toEqual({ vertical: target.slug, versionId: target.versionId });
    expect(shown.digestsMatch).toBe(false);
    // The fixture's one migration, re-written by the target lineage: shown with its SQL.
    expect(shown.migrations?.changed.map((m) => m.sql)).toEqual(['-- g2']);
    expect(shown.review).toEqual({ base: v2, digest: expect.stringMatching(/^[0-9a-f]{64}$/) });
    // Read again with nothing moved, it binds the same review.
    expect((await rebindReview(t, sc, target.slug)).review).toEqual(shown.review);
  });

  it('a promote on the TARGET between the review and the rebind makes the acknowledgement stale (#2347)', async () => {
    const { t, sc, slug, target, pin } = await crossing('rv-tgt');
    const shown = await rebindReview(t, sc, target.slug);
    // Someone promotes the target onto another migration set: the diff the rebind would apply moved.
    const t2 = (await (await push(pin, manifest({ version: '0.2.0', digests: { manifest: 'm1', permission: 'p1', migration: 'g3' } }))).json()).id as string;
    expect((await promoteAcked(target.slug, t2)).status).toBe(200);
    const stale = await rebind(t, sc, { vertical: target.slug, ackMigrations: true, acknowledge: { review: shown.review } });
    expect(stale.status).toBe(412);
    const body = await stale.json();
    expect(body.reason).toBe('rebind_review_stale');
    expect(JSON.stringify(body)).not.toContain(shown.review.digest);
    await stays(t, sc, slug, target.slug);
    // The review read again shows what serves now, and is what the acknowledgement answers.
    const again = await rebindReview(t, sc, target.slug);
    expect(again.target.versionId).toBe(t2);
    expect(again.review.digest).not.toBe(shown.review.digest);
    const acked = await rebind(t, sc, { vertical: target.slug, ackMigrations: true, acknowledge: { review: again.review } });
    expect(acked.status, await acked.clone().text()).toBe(200);
    expect((await host.admin.getScopeRecord(staff, t, sc))?.verticalVersionId).toBe(t2);
  });

  it('a promote on the SOURCE between the review and the rebind makes the acknowledgement stale (#2347)', async () => {
    const { t, sc, slug, v2, target } = await crossing('rv-src');
    const shown = await rebindReview(t, sc, target.slug);
    // The scope's own lineage moves on: a private vertical's promote rebinds its owned scopes.
    const v3 = (await (await push('rv-src-src', manifest({ version: '0.3.0' }))).json()).id as string;
    expect((await promote(slug, v3)).status).toBe(200);
    expect((await host.admin.getScopeRecord(staff, t, sc))?.verticalVersionId).toBe(v3);
    const stale = await rebind(t, sc, { vertical: target.slug, ackMigrations: true, acknowledge: { review: shown.review } });
    expect(stale.status).toBe(412);
    const body = await stale.json();
    expect(body.reason).toBe('rebind_review_stale');
    expect(body.detail).toContain(`read against version ${v2}`);
    await stays(t, sc, slug, target.slug);
    const again = await rebindReview(t, sc, target.slug);
    expect(again.review.base).toBe(v3);
    expect((await rebind(t, sc, { vertical: target.slug, ackMigrations: true, acknowledge: { review: again.review } })).status).toBe(200);
  });

  it('a promote token is not a rebind token, nor the reverse: each review digests under its own tag (#2347)', async () => {
    const { t, sc, slug, v2, target } = await crossing('rv-tag');
    // A promote review over the very base the scope is bound to: right base, the promote's digest.
    const v3 = (await (await push('rv-tag-src', manifest({ version: '0.3.0', digests: { manifest: 'm1', permission: 'p1', migration: 'g4' } }))).json()).id as string;
    const promoteRead = await (await app.request(
      `/verticals/${encodeURIComponent(slug)}/versions/${v3}/migrations?base=${v2}`, { headers: auth },
    )).json();
    expect(promoteRead.review.base).toBe(v2);
    const asRebind = await rebind(t, sc, { vertical: target.slug, ackMigrations: true, acknowledge: { review: promoteRead.review } });
    expect(asRebind.status).toBe(412);
    expect((await asRebind.json()).reason).toBe('rebind_review_stale');
    await stays(t, sc, slug, target.slug);
    // And a rebind's binding, whose base is prod's version, does not pass a promote.
    const rebindRead = await rebindReview(t, sc, target.slug);
    expect(rebindRead.review.base).toBe(v2);
    const asPromote = await app.request(`/verticals/${encodeURIComponent(slug)}/channels/prod/promote`, {
      method: 'POST',
      headers: { ...auth, 'content-type': 'application/json' },
      body: JSON.stringify({ versionId: v3, acknowledge: { migrationChange: true, review: rebindRead.review } }),
    });
    expect(asPromote.status).toBe(412);
    expect((await asPromote.json()).reason).toBe('promote_review_stale');
    // The twins: each token passes where it belongs.
    expect((await rebind(t, sc, { vertical: target.slug, ackMigrations: true, acknowledge: { review: rebindRead.review } })).status).toBe(200);
  });

  // Twice: a serve that lands before the host's own pre-check, which refuses it, and one that lands
  // after that pre-check passed (it is made to pass once, as a serve between the two would), where
  // only the write's own compare-and-set (`SERVES_NOW_PREDICATE`) stands between the rebind and
  // binding the scope to the version the serve replaced.
  for (const window of ['before the host pre-check', 'between the pre-check and the write'] as const) it(`a promote on the target landing DURING the move (${window}): the rebind is refused as stale, routes nothing, and keeps both copies (#2347)`, async () => {
    const { t, sc, slug, target, pin } = await crossing(window.startsWith('before') ? 'rv-race' : 'rv-race-cas');
    const shown = await rebindReview(t, sc, target.slug);
    const t2 = (await (await push(pin, manifest({ version: '0.2.0' }))).json()).id as string;
    const serving = (await host.admin.verticalServing(staff, target.slug))!;
    // The gate has judged both sides; the target's serving script moves on while the bytes are
    // in flight (what a promote's in-place serve records), before the route flips.
    const real = host.admin.scopeErasureEpoch.bind(host.admin);
    const epoch = vi.spyOn(host.admin, 'scopeErasureEpoch').mockImplementationOnce(async (...args) => {
      await host.admin.setVerticalServing(staff, target.slug, { ...serving, versionId: t2 });
      return real(...args);
    });
    const preCheck = window.startsWith('between')
      ? vi.spyOn(host as unknown as { servesNow: () => boolean }, 'servesNow').mockReturnValueOnce(true)
      : null;
    try {
      const raced = await rebind(t, sc, { vertical: target.slug, ackMigrations: true, acknowledge: { review: shown.review } });
      expect(raced.status, await raced.clone().text()).toBe(412);
      expect((await raced.json()).reason).toBe('rebind_review_stale');
      // The forced pass was taken: the refusal came from the write.
      if (preCheck) expect(preCheck).toHaveBeenCalled();
    } finally {
      epoch.mockRestore();
      preCheck?.mockRestore();
    }
    const rec = await host.admin.getScopeRecord(staff, t, sc);
    expect([rec?.vertical, rec?.servingRef]).toEqual([slug, stableDeploymentRefFor(slug)]);
    // Both ends of the move settle retained: the source copy is still the scope's data.
    const ledger = await host.admin.listScopeScriptCopies(staff, { tenantId: t, scopeId: sc });
    const move = ledger.find((c) => c.role === 'destination' && c.scriptRef === stableDeploymentRefFor(target.slug))?.moveId;
    expect(ledger.filter((c) => c.moveId === move).map((c) => [c.role, c.scriptRef, c.state]).sort()).toEqual([
      ['destination', stableDeploymentRefFor(target.slug), 'retained'], ['source', stableDeploymentRefFor(slug), 'retained'],
    ]);
    expect(scripts.get(stableDeploymentRefFor(slug))?.get(sc)).toEqual([customers]);
    // The winner's view is consistent: the review read now names what serves, and binds it.
    const again = await rebindReview(t, sc, target.slug);
    expect(again.target.versionId).toBe(t2);
    expect((await rebind(t, sc, { vertical: target.slug, ackMigrations: true, acknowledge: { review: again.review } })).status).toBe(200);
    const after = await host.admin.getScopeRecord(staff, t, sc);
    expect([after?.vertical, after?.verticalVersionId, after?.servingRef]).toEqual([target.slug, t2, stableDeploymentRefFor(target.slug)]);
  });

  it('rebinds directory-only on abandonData — no bytes carried, gate bypassed, source intact (#389)', async () => {
    // The prod shape this exists for: a scope whose source script predates
    // `/internal/export` (#236) and so cannot be dumped at all. The scope stays
    // LEGACY (servingRef null) — the carried path would have to reach its
    // per-version script; abandonData never touches it. It is taken for a scope
    // still `provisioning` alone.
    const { t, slug, sc, v1 } = await legacyScope('abandon-src', { activate: false });
    // The target's migration history diverges (g2 ≠ g1): with no data carried the
    // frontier gate has nothing to protect, so no acknowledgement is demanded.
    const target = await targetLineage('abandon-dst', {
      version: '0.1.0',
      digests: { manifest: 'm1', permission: 'p1', migration: 'g2' },
    });

    const res = await rebind(t, sc, { vertical: target.slug, abandonData: true });
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.dataAbandoned).toBe(true);
    expect(body.servingRef).toBe(stableDeploymentRefFor(target.slug));

    // The directory crossed in one act — slug, version pointer, routing ref.
    const rec = await host.admin.getScopeRecord(staff, t, sc);
    expect(rec?.vertical).toBe(target.slug);
    expect(rec?.verticalVersionId).toBe(target.versionId);
    expect(rec?.servingRef).toBe(stableDeploymentRefFor(target.slug));
    // NO bytes moved: the target script was never written the scope (it will be
    // re-provisioned), and the source script's copy is intact — it is the backout.
    expect(scripts.get(stableDeploymentRefFor(target.slug))?.has(sc)).toBeFalsy();
    expect(scripts.get(deploymentRefFor(slug, v1))?.get(sc)).toEqual([customers]);
  });

  it('refuses abandonData for a scope in use, leaving the row and the old script as they were', async () => {
    const { t, slug, sc, v1 } = await legacyScope('abandon-used-src');
    const target = await targetLineage('abandon-used-dst', {
      version: '0.1.0',
      digests: { manifest: 'm1', permission: 'p1', migration: 'g2' },
    });
    const before = await host.admin.getScopeRecord(staff, t, sc);

    const res = await rebind(t, sc, { vertical: target.slug, abandonData: true });
    expect(res.status).toBe(409);
    expect(((await res.json()) as { detail: string }).detail).toMatch(/is in use.*export and restore.*Nothing was moved/);
    expect(await host.admin.getScopeRecord(staff, t, sc)).toEqual(before);
    expect(scripts.get(deploymentRefFor(slug, v1))?.get(sc)).toEqual([customers]);
    expect(scripts.get(stableDeploymentRefFor(target.slug))?.has(sc)).toBeFalsy();
    expect(await host.admin.listScopeScriptCopies!(staff, { tenantId: t, scopeId: sc })).toEqual([]);
  });

  it('refuses a rebind to a lineage with no serving script, and an unknown scope (#389)', async () => {
    const { t, sc } = await legacyScope('norefuse-src');
    // Pushed but never promoted: no serving script to receive the data.
    await host.admin.createTenant(staff, { id: tenantId.parse(ulid()), slug: 'norefuse-dst', name: 'norefuse-dst' });
    const bare = await (await push('norefuse-dst', manifest({ version: '0.1.0' }))).json();
    const res = await rebind(t, sc, { vertical: bare.verticalSlug });
    expect(res.status).toBe(409);
    expect((await res.json()).error).toMatch(/no serving script/);

    expect((await rebind(t, scopeId.parse(ulid()), { vertical: bare.verticalSlug })).status).toBe(404);
  });
});

/**
 * Custom-hostname issuance end-to-end (#305, §4.7). A stub provisioner stands in for
 * Cloudflare for SaaS — the control plane's job is to drive it: a custom bind kicks off
 * `create` (→ `verifying` + DNS records), a platform mint rides the wildcard (→ `active`
 * with no CF call), `/verify` re-polls, and a bare public suffix is refused at the door.
 */
describe('control-plane API — custom-hostname issuance (#305)', () => {
  let dir: string;
  let host: SqliteScopeHost;
  let app: ReturnType<typeof createControlPlaneApi>;

  const staff = platformActorId.parse(ulid());
  const t1 = tenantId.parse(ulid());
  const s1 = scopeId.parse(ulid());
  const auth = { [DEV_ACTOR_HEADER]: staff, 'content-type': 'application/json' };
  const json = (path: string, method: string, body?: unknown) =>
    app.request(path, { method, headers: auth, body: body === undefined ? undefined : JSON.stringify(body) });

  // A scripted provisioner: `create` hands back verifying + a TXT record; `check` reads
  // whatever the current test told it to return next.
  let nextCheck: { customHostnameId: string; status: 'verifying' | 'active' | 'failed'; note: string | null; records: never[] };
  const removed: string[] = [];
  /** K-69 (#3540): the custom domains a request left owed an issuance step, as `hostname:status`. */
  const owed: string[] = [];
  /** K-69 (#3540): the platform hostnames a status write left owed the heal, as `hostname:status`. */
  const healOwed: string[] = [];
  const provisioner = {
    create: async (hostname: string) => ({
      customHostnameId: 'ch_' + hostname,
      status: 'verifying' as const,
      note: null,
      records: [
        { type: 'hostname' as const, name: hostname, value: 'edge.substrat.run', status: 'pending' },
        { type: 'txt' as const, name: '_cf.' + hostname, value: 'tok', status: null },
      ],
    }),
    check: async () => nextCheck,
    remove: async (id: string) => {
      removed.push(id);
    },
  };

  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), 'cp-api-issuance-'));
    host = new SqliteScopeHost({ dir });
    app = createControlPlaneApi({
      host,
      authenticate: UNSAFE_devPlatformActorAuth(),
      provisionHostname: provisioner as never,
      platformBaseDomains: ['substrat.run'],
      onHostnameIssuanceOwed: async (row) => { owed.push(`${row.hostname}:${row.status}`); },
      onPlatformHostnameHealOwed: async (row) => { healOwed.push(`${row.hostname}:${row.status}`); },
    });
    await host.admin.createTenant(staff, { id: t1, slug: 'acme-co', name: 'Acme Co' });
    await host.provisionScope(staff, { tenantId: t1, scopeId: s1, vertical: 'demo-vert' });
    // Issuance tests serve a ready scope; hostname activation alone is not readiness (#1713).
    await host.admin.activateScope(staff, t1, s1);
  });

  afterAll(async () => {
    await host.close();
    rmSync(dir, { recursive: true, force: true });
  });

  it('a platform mint rides the wildcard — straight to active, no CF call', async () => {
    const res = await json('/hostnames', 'POST', {
      hostname: 'acme-app.substrat.run',
      tenantId: t1,
      scopeId: s1,
      surface: 'app',
      canonical: true,
    });
    const body = await res.json();
    expect(body.status).toBe('active');
    expect(body.customHostnameId).toBeNull();
    expect(await host.admin.resolveHostname('acme-app.substrat.run')).toMatchObject({ scopeId: s1 });
    expect(owed).toEqual([]);
  });

  it('a custom bind kicks off issuance — verifying, with DNS records to publish', async () => {
    const res = await json('/hostnames', 'POST', {
      hostname: 'legal.acme.com',
      tenantId: t1,
      scopeId: s1,
      surface: 'app',
      canonical: true,
    });
    const body = await res.json();
    expect(body.status).toBe('verifying');
    expect(body.customHostnameId).toBe('ch_legal.acme.com');
    const cname = body.validationRecords.find((r: { type: string }) => r.type === 'hostname');
    const txt = body.validationRecords.find((r: { type: string }) => r.type === 'txt');
    expect(cname).toBeTruthy();
    expect(txt).toMatchObject({ name: '_cf.legal.acme.com' });
    // Not servable until it goes active.
    expect(await host.admin.resolveHostname('legal.acme.com')).toBeUndefined();
    // K-69 (#3540): the bind is the event that makes the first poll due on the tenant's alarm.
    expect(owed).toEqual(['legal.acme.com:verifying']);
  });

  it('/verify re-polls and flips to active when Cloudflare validates', async () => {
    nextCheck = { customHostnameId: 'ch_legal.acme.com', status: 'active', note: null, records: [] };
    const res = await json('/hostnames/legal.acme.com/verify', 'POST');
    expect((await res.json()).status).toBe('active');
    expect(await host.admin.resolveHostname('legal.acme.com')).toMatchObject({ scopeId: s1 });
    expect(owed).toEqual(['legal.acme.com:verifying']); // active is owed nothing more
  });

  it('/verify heals a platform mint stranded in custom issuance (#423) — active, relics gone, CF object released', async () => {
    // Recreate the #423 shape below the API: a mint bound while PLATFORM_BASE_DOMAINS
    // was unset walked custom issuance — CF id + publish-these-records, stuck `verifying`.
    await host.admin.bindHostname(staff, {
      hostname: 'stranded.global.substrat.run',
      tenantId: t1,
      scopeId: s1,
      surface: 'app',
      region: null,
      canonical: false,
    });
    await host.admin.setHostnameIssuance(staff, 'stranded.global.substrat.run', {
      status: 'verifying',
      note: null,
      customHostnameId: 'ch_relic',
      validationRecords: [
        { type: 'hostname', name: 'stranded.global.substrat.run', value: 'cname.substrat.run', status: 'active' },
      ],
    });
    expect(await host.admin.resolveHostname('stranded.global.substrat.run')).toBeUndefined();

    const res = await json('/hostnames/stranded.global.substrat.run/verify', 'POST');
    const body = await res.json();
    // Active with no relics: nothing left for any surface to render as publish-this-DNS
    // guidance on the platform's own zone.
    expect(body).toMatchObject({ status: 'active', customHostnameId: null, validationRecords: [] });
    expect(removed).toContain('ch_relic'); // the mistaken CF object is released
    expect(await host.admin.resolveHostname('stranded.global.substrat.run')).toMatchObject({ scopeId: s1 });
  });

  it('refuses a bare public suffix at the door (D-35 registrable-suffix guard)', async () => {
    const res = await json('/hostnames', 'POST', {
      hostname: 'co.uk',
      tenantId: t1,
      scopeId: s1,
      surface: 'app',
    });
    expect(res.status).toBe(422);
    expect((await res.json()).error).toMatch(/public suffix/);
  });

  it('unbinding a custom hostname releases the Cloudflare object', async () => {
    await json('/hostnames/legal.acme.com', 'DELETE');
    expect(removed).toContain('ch_legal.acme.com');
  });

  it('a status write that leaves a platform mint off active makes its heal due, and nothing else does (K-69, #3540)', async () => {
    for (const hostname of ['heal-me.substrat.run', 'shop.acme.com']) {
      expect((await json('/hostnames', 'POST', { hostname, tenantId: t1, scopeId: s1, surface: 'app', canonical: false })).status).toBe(201);
    }
    healOwed.length = 0;
    expect((await json('/hostnames/heal-me.substrat.run/status', 'PATCH', { status: 'failed', note: 'set by hand' })).status).toBe(200);
    expect(healOwed).toEqual(['heal-me.substrat.run:failed']);
    // Back to active, or a custom domain set off active: no heal is owed.
    expect((await json('/hostnames/heal-me.substrat.run/status', 'PATCH', { status: 'active' })).status).toBe(200);
    expect((await json('/hostnames/shop.acme.com/status', 'PATCH', { status: 'failed' })).status).toBe(200);
    expect(healOwed).toEqual(['heal-me.substrat.run:failed']);
  });
});

/**
 * M1 of multi-scope-manyfold.md: a builder adds a SIBLING scope (a new "site") to an app
 * its own tenant already runs. Authorization is the parent app scope — its existence under
 * the tenant proves the entitlement, and the sibling INHERITS its vertical, so a caller can
 * never name a vertical it does not already run. Tenant-narrowed for a builder (K-3 existence
 * hiding); the same provision → materialize-instance → activate sequence createApp runs.
 */
describe('control-plane API — add a sibling scope (M1)', () => {
  let dir: string;
  let host: SqliteScopeHost;
  let app: ReturnType<typeof createControlPlaneApi>;

  const staff = platformActorId.parse(ulid());
  const acme = tenantId.parse(ulid()); // the builder's tenant — runs 'demo-vert'
  const other = tenantId.parse(ulid()); // a different tenant
  const acmeActor = platformActorId.parse(ulid());
  const parentScope = scopeId.parse(ulid());
  const owner = principalId.parse(ulid());

  const BUILDER_HEADER = 'x-test-builder';
  // A signed-in person, linked to `owner`: an install names only the person it is made for.
  const authenticateBuilder = (req: Request) =>
    req.headers.get(BUILDER_HEADER) === acme
      ? { actor: acmeActor, tenantId: acme, tenantSlug: 'acme-co', person: { id: 'owner-person' } }
      : null;
  const linkOwner = async (on: SqliteScopeHost) => {
    await on.admin.registerIdentityPool(staff, { provider: PLATFORM_IDENTITY_PROVIDER, topology: 'central', tenantId: null });
    await on.admin.linkIdentity(staff, { tenantId: acme, provider: PLATFORM_IDENTITY_PROVIDER, externalId: 'owner-person', principal: owner });
  };

  let captured: { scopeId?: string; owner?: string; slug?: string; entitlements?: EntitlementGrant[] } | undefined;
  const fakeVertical = {
    provisionInstance: async (input: { scopeId: string; owner: string; slug: string; entitlements?: EntitlementGrant[] }) => {
      captured = input;
      return { tenantId: acme, scopeId: input.scopeId, owner };
    },
  } as unknown as VerticalClient;

  const asBuilder = { [BUILDER_HEADER]: acme, 'content-type': 'application/json' };
  const post = (headers: Record<string, string>, tenant: string, body: unknown) =>
    app.request(`/tenants/${tenant}/scopes`, { method: 'POST', headers, body: JSON.stringify(body) });

  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), 'cp-sibling-'));
    host = new SqliteScopeHost({ dir });
    app = createControlPlaneApi({
      host,
      authenticate: UNSAFE_devPlatformActorAuth(),
      authenticateBuilder,
      verticals: { 'demo-vert': fakeVertical },
    });
    await host.admin.createTenant(staff, { id: acme, slug: 'acme-co', name: 'Acme' });
    await linkOwner(host);
    // The parent app scope — what proves acme runs 'demo-vert' and donates the vertical.
    await host.provisionScope(staff, { tenantId: acme, scopeId: parentScope, vertical: 'demo-vert' });
    await host.admin.activateScope(staff, acme, parentScope);
    await host.admin.grantEntitlement(staff, acme, 'demo-vert', { quota: 5, plan: 'pro' });
  });
  afterAll(async () => {
    await host.close();
    rmSync(dir, { recursive: true, force: true });
  });

  it('a builder adds a sibling site under its own tenant — inherits the parent vertical, activates, seats the owner', async () => {
    const sibling = scopeId.parse(ulid());
    const res = await post(asBuilder, acme, {
      scopeId: sibling,
      parentScopeId: parentScope,
      owner,
      slug: 'second-site',
      name: 'Second Site',
    });
    expect(res.status).toBe(201);
    const record = (await res.json()) as { status: string; vertical: string | null };
    expect(record.status).toBe('active'); // provision → materialize → activate, all server-side
    expect(record.vertical).toBe('demo-vert'); // inherited from the parent, not caller-named
    // The vertical materialized the instance with the seated owner and the platform-gathered plan.
    expect(captured).toMatchObject({ scopeId: sibling, owner, slug: 'second-site' });
    expect(captured?.entitlements?.find((e) => e.entitlementKey === 'demo-vert')).toMatchObject({
      quota: 5,
      plan: 'pro',
    });
  });

  it('hides another tenant behind a 404 — a builder cannot add a scope outside its own tenant', async () => {
    const res = await post(asBuilder, other, {
      scopeId: scopeId.parse(ulid()),
      parentScopeId: parentScope,
      owner,
      slug: 'x',
      name: 'X',
    });
    expect(res.status).toBe(404);
  });

  it('404s when the parent app scope does not exist under the tenant', async () => {
    const res = await post(asBuilder, acme, {
      scopeId: scopeId.parse(ulid()),
      parentScopeId: scopeId.parse(ulid()), // no such scope
      owner,
      slug: 'x',
      name: 'X',
    });
    expect(res.status).toBe(404);
  });

  it("refuses a sibling beside the home scope of an app that declares scope types, as a 409 naming the reason (#2993)", async () => {
    const typedDir = mkdtempSync(join(tmpdir(), 'cp-sibling-typed-'));
    // A typed surface with no module: `home` holds `record` children, so a new scope is one of those.
    const typedHost = new SqliteScopeHost({
      dir: typedDir,
      permissions: { modules: [], scopeTypes: [{ name: 'home', modules: [], children: ['record'] }, { name: 'record', modules: [] }] },
    });
    try {
      const typedApp = createControlPlaneApi({ host: typedHost, authenticate: UNSAFE_devPlatformActorAuth(), authenticateBuilder, verticals: { 'demo-vert': fakeVertical } });
      await typedHost.admin.createTenant(staff, { id: acme, slug: 'acme-co', name: 'Acme' });
      await linkOwner(typedHost);
      await typedHost.provisionScope(staff, { tenantId: acme, scopeId: parentScope, vertical: 'demo-vert' });
      await typedHost.admin.activateScope(staff, acme, parentScope);
      const sibling = scopeId.parse(ulid());
      const res = await typedApp.request(`/tenants/${acme}/scopes`, {
        method: 'POST',
        headers: asBuilder,
        body: JSON.stringify({ scopeId: sibling, parentScopeId: parentScope, owner, slug: 'second-site', name: 'Second Site' }),
      });
      expect(res.status).toBe(409);
      expect(await res.json()).toMatchObject({ code: 'conflict', reason: SIBLING_OF_HOME_REASON });
      expect(await typedHost.admin.getScopeRecord(staff, acme, sibling)).toBeUndefined();
    } finally {
      await typedHost.close();
      rmSync(typedDir, { recursive: true, force: true });
    }
  });
});

/**
 * Staff tenant-pin slug resolution (#417). Registry rows for pushed verticals are keyed
 * `<tenantSlug>/<slug>`; a BUILDER gets the prefix from auth, but a staff/service caller
 * (the CLI over a service token, the dashboard's tenant-narrowed seam) used to query the
 * bare slug and miss. The `x-substrat-tenant` header now names the workspace such a
 * caller acts for, and every route that ADDRESSES a vertical resolves through one helper
 * that forms the prefix exactly as a pinned push does — existence-guarded, so a pin never
 * redirects a read to a lineage that is not there.
 */
describe('control-plane API — staff tenant-pin resolution (#417)', () => {
  let dir: string;
  let host: SqliteScopeHost;
  let app: ReturnType<typeof createControlPlaneApi>;

  const staff = platformActorId.parse(ulid());
  const mqk = tenantId.parse(ulid());
  const mqkSlug = 'acme-mqk5x7';
  const full = `${mqkSlug}/example-console`;

  const asStaff = { [DEV_ACTOR_HEADER]: staff, 'content-type': 'application/json' };
  const pinned = (pin: string) => ({ ...asStaff, 'x-substrat-tenant': pin });
  const req = (headers: Record<string, string>) => (path: string, method = 'GET', body?: unknown) =>
    app.request(path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
  const staffReq = req(asStaff);

  const version = (id: string, slug: string) => ({
    id,
    verticalSlug: slug,
    version: id.toLowerCase(),
    manifestDigest: 'm1',
    permissionDigest: 'p1',
    migrationDigest: 'g1',
    deploymentRef: null,
  });

  const v1 = ulid();
  const legacyV = ulid();
  const calloutV = ulid();

  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), 'cp-pin-'));
    host = new SqliteScopeHost({ dir });
    app = createControlPlaneApi({ host, authenticate: UNSAFE_devPlatformActorAuth() });

    // The workspace, its prefixed vertical (as a pinned push lands it), and one version.
    expect((await staffReq('/tenants', 'POST', { id: mqk, slug: mqkSlug, name: 'Acme' })).status).toBe(201);
    await staffReq('/verticals', 'POST', { slug: full, name: 'Console', source: 'cli', ownerTenant: mqk });
    const enc = encodeURIComponent(full);
    // Stands in for a push: the row with the digest of the bytes it carried, which an admission is of (D-84).
    await host.admin.publishVersion(staff, { ...version(v1, full), bundleDigest: 'b'.repeat(64) });
    expect((await staffReq(`/verticals/${enc}/versions/${v1}/admit`, 'POST')).status).toBe(200);

    // A bare slug the same workspace owns (a staff hand-registration predating prefixes).
    expect((await staffReq('/verticals', 'POST', { slug: 'legacy', name: 'Legacy', source: 'cli', ownerTenant: mqk })).status).toBe(201);
    expect((await staffReq('/verticals/legacy/versions', 'POST', version(legacyV, 'legacy'))).status).toBe(201);

    // A platform-owned bare vertical — a pin must never redirect reads away from it.
    expect((await staffReq('/verticals', 'POST', { slug: 'callout', name: 'Callout', source: 'builtin' })).status).toBe(201);
    expect((await staffReq('/verticals/callout/versions', 'POST', version(calloutV, 'callout'))).status).toBe(201);
  });
  afterAll(async () => {
    await host.close();
    rmSync(dir, { recursive: true, force: true });
  });

  it('resolves a bare slug to the pinned workspace’s prefixed registry id — the #417 repro', async () => {
    // Unpinned staff read of the bare slug: nothing (the pre-#417 symptom, unchanged).
    expect((await (await staffReq('/verticals/example-console/versions')).json()).entries).toEqual([]);
    // Pinned by workspace SLUG: the bare slug reaches `<tenantSlug>/<slug>`.
    const bySlug = (await (await req(pinned(mqkSlug))('/verticals/example-console/versions')).json()).entries;
    expect(bySlug.map((v: { id: string }) => v.id)).toEqual([v1]);
    // Pinned by workspace ID (the CLI accepts either).
    const byId = (await (await req(pinned(mqk))('/verticals/example-console/versions')).json()).entries;
    expect(byId.map((v: { id: string }) => v.id)).toEqual([v1]);
    // Idempotent: the full id under a pin is not double-prefixed.
    const fullRead = (await (await req(pinned(mqkSlug))(`/verticals/${encodeURIComponent(full)}/versions`)).json()).entries;
    expect(fullRead.map((v: { id: string }) => v.id)).toEqual([v1]);
  });

  it('promotes and reads channels by bare slug under a pin — the whole manage surface resolves', async () => {
    const p = req(pinned(mqkSlug));
    expect((await p('/verticals/example-console/channels/prod/promote', 'POST', { versionId: v1 })).status).toBe(200);
    const channels = (await (await p('/verticals/example-console/channels')).json()).entries;
    expect(channels).toMatchObject([{ channel: 'prod', versionId: v1 }]);
    // The pointer landed on the PREFIXED lineage — the unpinned full id reads the same rows.
    const direct = (await (await staffReq(`/verticals/${encodeURIComponent(full)}/channels`)).json()).entries;
    expect(direct).toMatchObject([{ channel: 'prod', versionId: v1 }]);
    const history = (await (await p('/verticals/example-console/channels/prod/history')).json()).entries;
    expect(history.length).toBe(1);
  });

  it('keeps a bare slug the pinned workspace owns addressable as itself (back-compat)', async () => {
    const rows = (await (await req(pinned(mqkSlug))('/verticals/legacy/versions')).json()).entries;
    expect(rows.map((v: { id: string }) => v.id)).toEqual([legacyV]);
  });

  it('never redirects to a lineage that is not there — platform bare slugs and unknown pins are unchanged', async () => {
    // `callout` is platform-owned and `acme-mqk5x7/callout` does not exist: the pin is
    // irrelevant here (e.g. a stored default workspace) and must not break the read.
    const callout = (await (await req(pinned(mqkSlug))('/verticals/callout/versions')).json()).entries;
    expect(callout.map((v: { id: string }) => v.id)).toEqual([calloutV]);
    // An unknown pin resolves to the raw slug — today's behavior, not a 404.
    const unknown = (await (await req(pinned('no-such-workspace'))('/verticals/callout/versions')).json()).entries;
    expect(unknown.map((v: { id: string }) => v.id)).toEqual([calloutV]);
  });
});

/**
 * Where this platform runs, and what holds a tenant's bytes — the two reads the console
 * turns into Cloudflare dashboard links. Both are pure inventory: no credential crosses
 * the seam, and neither route can mint, move, or drop anything.
 */
describe('control-plane API — runtime descriptor + store inventory', () => {
  let dir: string;
  let host: SqliteScopeHost;

  const staff = platformActorId.parse(ulid());
  const asStaff = { [DEV_ACTOR_HEADER]: staff, 'content-type': 'application/json' };
  const builderTenant = tenantId.parse(ulid());
  const BUILDER_HEADER = 'x-test-builder';

  const RUNTIME = {
    provider: 'cloudflare' as const,
    accountId: '8cbb7553aaaaaaaaaaaaaaaaaaaaaaaa',
    dispatchNamespace: 'substrat-verticals',
  };

  const appWith = (platformRuntime?: typeof RUNTIME, platformRetention?: PlatformRetention) =>
    createControlPlaneApi({
      host,
      authenticate: UNSAFE_devPlatformActorAuth(),
      authenticateBuilder: (r: Request) =>
        r.headers.get(BUILDER_HEADER)
          ? { actor: platformActorId.parse(ulid()), tenantId: builderTenant, tenantSlug: 'builder-co' }
          : null,
      platformRuntime,
      ...(platformRetention ? { platformRetention } : {}),
    });

  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), 'cp-runtime-'));
    host = new SqliteScopeHost({ dir });
    await host.admin.createTenant(staff, { id: builderTenant, slug: 'builder-co', name: 'Builder Co' });
  });
  afterAll(async () => {
    await host.close();
    rmSync(dir, { recursive: true, force: true });
  });

  it('answers the runtime descriptor when configured', async () => {
    const res = await appWith(RUNTIME).request('/platform/runtime', { headers: asStaff });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual(RUNTIME);
  });

  it('answers null — not an error — when no runtime is configured (the self-host shape)', async () => {
    // The console degrades to plain identifiers on null. A 501 here would render as a
    // console-wide failure for a deployment that is working exactly as intended.
    const res = await appWith(undefined).request('/platform/runtime', { headers: asStaff });
    expect(res.status).toBe(200);
    expect(await res.json()).toBeNull();
  });

  it('answers the retention windows, telling "no window" from "the host did not say"', async () => {
    const read = async (retention?: PlatformRetention) =>
      (await appWith(undefined, retention).request('/platform/retention', { headers: asStaff })).json();
    expect(await read({ archivedScopeDays: 30, scopeBackupDays: null })).toEqual({ archivedScopeDays: 30, scopeBackupDays: null });
    expect(await read({ archivedScopeDays: 0, scopeBackupDays: 0 })).toEqual({ archivedScopeDays: 0, scopeBackupDays: 0 });
    expect(await read()).toBeNull();
  });

  it('lists a tenant’s minted stores with the provider refs the dashboard addresses', async () => {
    const t = tenantId.parse(ulid());
    await host.admin.createTenant(staff, { id: t, slug: 'stores-co', name: 'Stores Co' });
    const d1 = await host.provisionTenantStore(staff, { tenantId: t, vertical: 'crm', binding: 'AUTH_DB' });
    const r2 = await host.provisionBlobStore(staff, { tenantId: t, vertical: 'crm', binding: 'FILES' });

    const res = await appWith(RUNTIME).request(`/tenants/${t}/stores`, { headers: asStaff });
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.tenantStores).toMatchObject([{ vertical: 'crm', binding: 'AUTH_DB', kind: 'relational', ref: d1.ref }]);
    expect(body.blobStores).toMatchObject([{ vertical: 'crm', binding: 'FILES', kind: 'blob', ref: r2.ref }]);
  });

  it('answers empty ledgers for a tenant whose verticals declare no stores', async () => {
    const t = tenantId.parse(ulid());
    await host.admin.createTenant(staff, { id: t, slug: 'plain-co', name: 'Plain Co' });
    const res = await appWith(RUNTIME).request(`/tenants/${t}/stores`, { headers: asStaff });
    expect(await res.json()).toEqual({ tenantStores: [], blobStores: [] });
  });

  it('is staff-only — a builder reaches neither (default-deny allowlist)', async () => {
    const app = appWith(RUNTIME);
    const asBuilder = { [BUILDER_HEADER]: '1', 'content-type': 'application/json' };
    expect((await app.request('/platform/runtime', { headers: asBuilder })).status).toBe(403);
    expect((await app.request('/platform/retention', { headers: asBuilder })).status).toBe(403);
    expect((await app.request(`/tenants/${builderTenant}/stores`, { headers: asBuilder })).status).toBe(403);
  });

  it('resolves a script’s Durable Object namespaces, scope class first and script-narrowed', async () => {
    const app = createControlPlaneApi({
      host,
      authenticate: UNSAFE_devPlatformActorAuth(),
      platformRuntime: RUNTIME,
      listNamespaceScripts: async () => ['crm-serving', 'other-serving'],
      doNamespaces: {
        list: async () => [
          { id: 'ns-identity', className: 'IdentityDO', script: 'crm-serving', name: null, useSqlite: true },
          { id: 'ns-scope', className: 'ScopeDO', script: 'crm-serving', name: null, useSqlite: true },
          { id: 'ns-other', className: 'ScopeDO', script: 'other-serving', name: null, useSqlite: true },
        ],
      },
    });
    const res = await app.request('/platform/do-namespaces?script=crm-serving', { headers: asStaff });
    expect(res.status).toBe(200);
    // Narrowed SERVER-side: the account-wide listing never crosses to the browser.
    expect((await res.json()).map((r: { id: string }) => r.id)).toEqual(['ns-scope', 'ns-identity']);

    // The script is required — a bare lookup would mean "send me the account".
    expect((await app.request('/platform/do-namespaces', { headers: asStaff })).status).toBe(400);
  });

  it('501s the namespace lookup when unconfigured — "cannot look" is not "none exist"', async () => {
    const res = await appWith(RUNTIME).request('/platform/do-namespaces?script=crm-serving', { headers: asStaff });
    expect(res.status).toBe(501);
  });
});

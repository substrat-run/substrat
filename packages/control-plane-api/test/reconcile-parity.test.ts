import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import Database from 'better-sqlite3';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { SqliteScopeHost } from '@substrat-run/adapter-sqlite';
import { ulid } from '@substrat-run/kernel';
import { platformActorId, scopeId, tenantId, type ScopeId } from '@substrat-run/contracts';
import {
  createControlPlaneApi,
  mintTenantToken,
  tenantTokenAuth,
  readReconcileParity,
  DEV_ACTOR_HEADER,
  PLATFORM_SWEEP_ACTOR,
  RECONCILE_ON_WAKE_ACTOR,
  SERVICE_TOKEN_HEADER,
  UNSAFE_devPlatformActorAuth,
} from '../src/index.js';

/**
 * `GET /verticals/:slug/reconcile-parity` (K-69, #3540): the on-wake reconcile against the batched
 * pass, per version, read from a real SQLite directory's scope rows and the admin-log rows its own
 * `markScopeProvisioned` wrote. Every install is pinned, so each runs the version it is bound to.
 */
describe('GET /verticals/:slug/reconcile-parity (K-69)', () => {
  const SECRET = 'reconcile-parity-tenant-secret';
  const serviceActor = platformActorId.parse('01JZ00000000000000000000SV');
  const staff = platformActorId.parse(ulid());
  const builderActor = platformActorId.parse(ulid());
  const BUILDER_HEADER = 'x-test-builder';
  const asStaff = { [DEV_ACTOR_HEADER]: staff };
  const T = tenantId.parse(ulid());
  const SLUG = 'parity';
  const DONE = { retirementsFinished: true, boundShapes: [], entitlements: [] };

  let dir: string;
  let host: SqliteScopeHost;
  let app: ReturnType<typeof createControlPlaneApi>;
  let v1: string;
  let v2: string;
  let since: string;
  const s: Record<string, ScopeId> = {};

  const install = async (name: string, version: string) => {
    const id = scopeId.parse(ulid());
    await host.provisionScope(staff, { tenantId: T, scopeId: id, vertical: SLUG });
    await host.admin.activateScope(staff, T, id);
    await host.admin.bindScopeVersion(staff, T, id, version);
    s[name] = id;
  };
  const publish = async (version: string, slug = SLUG) => {
    const id = ulid();
    await host.admin.publishVersion(staff, {
      id, verticalSlug: slug, version, manifestDigest: 'm', permissionDigest: 'p', migrationDigest: 'g', deploymentRef: `${slug}-${id.toLowerCase()}`,
    });
    return id;
  };
  const read = async (q: string) => {
    const res = await app.request(`/verticals/${SLUG}/reconcile-parity?${q}`, { headers: asStaff });
    expect(res.status).toBe(200);
    return res.json();
  };
  const row = (body: { versions: { versionId: string }[] }, v: string) => body.versions.find((r) => r.versionId === v);

  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), 'cp-reconcile-parity-'));
    host = new SqliteScopeHost({ dir });
    app = createControlPlaneApi({
      host,
      authenticate: UNSAFE_devPlatformActorAuth(),
      authenticateTenantService: tenantTokenAuth(SECRET, serviceActor),
      authenticateBuilder: (req: Request) =>
        req.headers.get(BUILDER_HEADER) === T ? { actor: builderActor, tenantId: T, tenantSlug: 'parity-co' } : null,
    });
    await host.admin.createTenant(staff, { id: T, slug: 'parity-co', name: 'Parity Co' });
    await host.admin.registerVertical(staff, { slug: SLUG, name: 'Parity', source: 'cli', ownerTenant: T });
    v1 = await publish('1.0.0');
    v2 = await publish('2.0.0');
    for (const [name, v] of [['old', v1], ['woke', v2], ['passed', v2], ['moved', v2], ['halfway', v2], ['before', v2]] as const) await install(name, v);

    // Settled before the window opens: counted as settled, by no path the window saw.
    await host.admin.markScopeProvisioned(staff, T, s['before']!, v2, DONE);
    const opened = Date.now();
    while (Date.now() <= opened); // one millisecond tick, so `since` falls strictly after that row
    since = new Date().toISOString();

    await host.admin.markScopeProvisioned(PLATFORM_SWEEP_ACTOR, T, s['old']!, v1, DONE);
    await host.admin.markScopeProvisioned(RECONCILE_ON_WAKE_ACTOR, T, s['woke']!, v2, DONE);
    await host.admin.markScopeProvisioned(PLATFORM_SWEEP_ACTOR, T, s['passed']!, v2, DONE);
    // Reconciled to v1 by its own ask, then moved to v2: that receipt is v1's, not v2's.
    await host.admin.markScopeProvisioned(RECONCILE_ON_WAKE_ACTOR, T, s['moved']!, v1, DONE);
    // Its receipt names v2, but its retirements were not reported finished.
    await host.admin.markScopeProvisioned(PLATFORM_SWEEP_ACTOR, T, s['halfway']!, v2);
  });
  afterAll(async () => {
    await host.close();
    rmSync(dir, { recursive: true, force: true });
  });

  it('counts each version on its own: installs settled and pending, and the receipts by the path that wrote them', async () => {
    const body = await read(`since=${encodeURIComponent(since)}`);
    expect(body).toMatchObject({ vertical: SLUG, servingVersionId: null, since, until: null, unknown: 0, copies: 0, receiptsRead: 5, truncated: false, complete: false });
    expect(row(body, v2)).toEqual({
      versionId: v2,
      installs: 5,
      settled: 3,
      pending: { total: 2, receipt: 1, followUp: 1 },
      receipts: { onWake: 1, pass: 2, other: 0 },
      observedReceiptPaths: { onWake: 1, pass: 2, other: 0 },
      settledBy: { onWake: 1, pass: 1, other: 0, before: 1 },
      passReceiptKinds: { first: 2, followUp: 0, behind: 0, unjudged: 0 },
    });
    // v1 keeps the receipt written for it on an install that runs v2 now, and nothing of v2's.
    expect(row(body, v1)).toEqual({
      versionId: v1,
      installs: 1,
      settled: 1,
      pending: { total: 0, receipt: 0, followUp: 0 },
      receipts: { onWake: 1, pass: 1, other: 0 },
      observedReceiptPaths: { onWake: 1, pass: 1, other: 0 },
      settledBy: { onWake: 0, pass: 1, other: 0, before: 0 },
      passReceiptKinds: { first: 1, followUp: 0, behind: 0, unjudged: 0 },
    });
    expect((await read(`since=${encodeURIComponent(since)}&version=${v1}`)).versions).toEqual([row(body, v1)]);
  });

  it('moves an install from pending to settled under the path of its latest receipt, and `until` closes the window', async () => {
    const until = new Date().toISOString();
    const held = Date.now();
    while (Date.now() <= held);
    await host.admin.markScopeProvisioned(RECONCILE_ON_WAKE_ACTOR, T, s['halfway']!, v2, DONE);
    await host.admin.markScopeProvisioned(RECONCILE_ON_WAKE_ACTOR, T, s['halfway']!, v2, DONE);

    const now = await read(`since=${encodeURIComponent(since)}&version=${v2}`);
    expect(now.versions[0]).toMatchObject({ settled: 4, pending: { total: 1, followUp: 0 }, receipts: { onWake: 2, pass: 1 }, settledBy: { onWake: 2, pass: 1, before: 1 } });
    // The later wake receipt cannot hide earlier pass work on the same install, and a repeated
    // receipt from one path counts only once. The older v1 receipt for `moved` is absent from v2.
    expect(now.versions[0].observedReceiptPaths).toEqual({ onWake: 2, pass: 2, other: 0 });
    // `until` bounds the receipts, not the scope rows: the install is settled now, and inside that
    // window its latest receipt is still the pass's half-done one.
    const then = await read(`since=${encodeURIComponent(since)}&until=${encodeURIComponent(until)}&version=${v2}`);
    expect(then.versions[0]).toMatchObject({ settled: 4, receipts: { onWake: 1, pass: 2 }, settledBy: { onWake: 1, pass: 2, before: 1 } });
    expect(then.versions[0].observedReceiptPaths).toEqual({ onWake: 1, pass: 2, other: 0 });
    expect(then.until).toBe(until);
  });

  it('says it is truncated past its row cap, which another tenant\'s busy vertical in the same window does not spend', async () => {
    // Another tenant installs another vertical, and its promote writes more receipts in the window
    // than the whole cap below. A receipt's row names no vertical, so only a per-tenant read keeps them out.
    const other = tenantId.parse(ulid());
    await host.admin.createTenant(staff, { id: other, slug: 'busy-co', name: 'Busy Co' });
    await host.admin.registerVertical(staff, { slug: 'busy', name: 'Busy', source: 'cli', ownerTenant: other });
    const busyVersion = await publish('1.0.0', 'busy');
    const busy = scopeId.parse(ulid());
    await host.provisionScope(staff, { tenantId: other, scopeId: busy, vertical: 'busy' });
    await host.admin.activateScope(staff, other, busy);
    await host.admin.bindScopeVersion(staff, other, busy, busyVersion);
    for (let i = 0; i < 8; i += 1) await host.admin.markScopeProvisioned(PLATFORM_SWEEP_ACTOR, other, busy, busyVersion, DONE);

    const inWindow = (await host.admin.auditLog(staff, { tenantId: T, action: 'markScopeProvisioned', since })).length;
    expect(await readReconcileParity(host.admin, staff, SLUG, { since }, { page: 2, pages: 2 })).toMatchObject({ receiptsRead: 4, truncated: true });
    const whole = await readReconcileParity(host.admin, staff, SLUG, { since }, { page: inWindow, pages: 1 });
    expect(whole).toMatchObject({ receiptsRead: inWindow, truncated: false });
    expect(whole.versions.find((r) => r.versionId === v1)).toMatchObject({ receipts: { onWake: 1, pass: 1 } });
  });

  it('reads the whole log once a vertical is installed in more tenants than its pages, so its calls stay bounded', async () => {
    const wide = 'wide';
    const tenants = [tenantId.parse(ulid()), tenantId.parse(ulid()), tenantId.parse(ulid())] as const;
    for (const [i, t] of tenants.entries()) await host.admin.createTenant(staff, { id: t, slug: `wide-${i}`, name: `Wide ${i}` });
    await host.admin.registerVertical(staff, { slug: wide, name: 'Wide', source: 'cli', ownerTenant: tenants[0] });
    const version = await publish('1.0.0', wide);
    for (const t of tenants) {
      const id = scopeId.parse(ulid());
      await host.provisionScope(staff, { tenantId: t, scopeId: id, vertical: wide });
      await host.admin.activateScope(staff, t, id);
      await host.admin.bindScopeVersion(staff, t, id, version);
      await host.admin.markScopeProvisioned(RECONCILE_ON_WAKE_ACTOR, t, id, version, DONE);
    }
    // Every directory read the reading makes, by the tenant it was narrowed to (none: the whole log).
    const calls: (string | undefined)[] = [];
    const admin: Parameters<typeof readReconcileParity>[0] = {
      listScopes: (...a) => host.admin.listScopes(...a),
      verticalServing: (...a) => host.admin.verticalServing(...a),
      auditLog: (a, q) => {
        calls.push(q?.tenantId);
        return host.admin.auditLog(a, q);
      },
    };
    const settled = { installs: 3, settled: 3, receipts: { onWake: 3, pass: 0 }, settledBy: { onWake: 3, before: 0 } };

    // More installing tenants than pages: one read of the whole log, the other verticals' receipts in it left out.
    const whole = await readReconcileParity(admin, staff, wide, { since }, { pages: 2 });
    expect(calls).toEqual([undefined]);
    expect(whole).toMatchObject({ truncated: false, versions: [{ versionId: version, ...settled }] });
    // As many as pages: one read per tenant, and the same reading.
    calls.length = 0;
    const perTenant = await readReconcileParity(admin, staff, wide, { since }, { pages: 3 });
    expect(calls).toEqual([...tenants].sort());
    expect(perTenant).toMatchObject({ receiptsRead: 3, truncated: false, versions: [{ versionId: version, ...settled }] });
  });

  it('splits the pass receipts by why the pass wrote them, judged from the row before each on its install (#3540)', async () => {
    // Its own tenant and app, so the other cases' counts stay as they are.
    const K = tenantId.parse(ulid());
    const app = 'kinds';
    await host.admin.createTenant(staff, { id: K, slug: 'kinds-co', name: 'Kinds Co' });
    await host.admin.registerVertical(staff, { slug: app, name: 'Kinds', source: 'cli', ownerTenant: K });
    const k1 = await publish('1.0.0', app);
    const k2 = await publish('2.0.0', app);
    const at: Record<string, ScopeId> = {};
    const put = async (name: string, version: string) => {
      const id = scopeId.parse(ulid());
      await host.provisionScope(staff, { tenantId: K, scopeId: id, vertical: app });
      await host.admin.activateScope(staff, K, id);
      await host.admin.bindScopeVersion(staff, K, id, version);
      at[name] = id;
    };
    for (const name of ['fresh', 'again', 'switched', 'unsure', 'capped']) await put(name, k2);
    for (const name of ['lagged', 'woke']) await put(name, k1);
    // Behind on a receipt: it names the version the install ran before its promote.
    await host.admin.markScopeProvisioned(RECONCILE_ON_WAKE_ACTOR, K, at['lagged']!, k1, DONE);
    await host.admin.markScopeProvisioned(PLATFORM_SWEEP_ACTOR, K, at['woke']!, k1, DONE);
    for (const name of ['switched', 'unsure']) await host.admin.markScopeProvisioned(PLATFORM_SWEEP_ACTOR, K, at[name]!, k2, DONE);
    for (const name of ['lagged', 'woke']) await host.admin.bindScopeVersion(staff, K, at[name]!, k2);
    const opened = Date.now();
    while (Date.now() <= opened);
    const from = new Date().toISOString();

    await host.admin.markScopeProvisioned(PLATFORM_SWEEP_ACTOR, K, at['fresh']!, k2, DONE); // no receipt before it: first
    await host.admin.markScopeProvisioned(PLATFORM_SWEEP_ACTOR, K, at['again']!, k2); // first…
    await host.admin.markScopeProvisioned(PLATFORM_SWEEP_ACTOR, K, at['again']!, k2, DONE); // …then a follow-up
    await host.admin.markScopeProvisioned(PLATFORM_SWEEP_ACTOR, K, at['lagged']!, k2, DONE); // behind on a receipt
    await host.admin.markScopeProvisioned(RECONCILE_ON_WAKE_ACTOR, K, at['woke']!, k2, DONE); // the wake's: not split
    // A kill switch cleared these two receipts between their earlier one and the pass's (stood in below).
    await host.admin.markScopeProvisioned(PLATFORM_SWEEP_ACTOR, K, at['switched']!, k2, DONE);
    await host.admin.markScopeProvisioned(PLATFORM_SWEEP_ACTOR, K, at['unsure']!, k2, DONE);
    await host.admin.markScopeProvisioned(PLATFORM_SWEEP_ACTOR, K, at['capped']!, k2, DONE);

    // The switch rows stand in through the read: an applied one cleared the receipt, so the pass's
    // next is a first receipt; one whose outcome never landed may or may not have, so it is unjudged.
    const lookups: string[] = [];
    const admin: Parameters<typeof readReconcileParity>[0] = {
      listScopes: (...a) => host.admin.listScopes(...a),
      verticalServing: (...a) => host.admin.verticalServing(...a),
      auditLog: (...a) => host.admin.auditLog(...a),
      passReceiptPrior: async (a, t, scope, receipt) => {
        const switched = scope === at['switched'] ? 'applied' : scope === at['unsure'] ? 'intent' : null;
        lookups.push(scope);
        if (switched) return { prior: { adminId: ulid(), action: 'revokeFromSystem', versionId: null, phase: switched } };
        return host.admin.passReceiptPrior!(a, t, scope, receipt);
      },
    };
    const kinds = async (opts?: Parameters<typeof readReconcileParity>[4]) =>
      (await readReconcileParity(admin, staff, app, { since: from }, opts)).versions.find((r) => r.versionId === k2)?.passReceiptKinds;
    // `again` counts once, under the later of its two kinds; `capped`'s first receipt has none before it.
    expect(await kinds()).toEqual({ first: 3, followUp: 1, behind: 1, unjudged: 1 });
    // One lookup per pass receipt in the window, never one for the wake's.
    expect(lookups).toHaveLength(7);
    expect(lookups).not.toContain(at['woke']);
    // Past its cap, a receipt is unjudged rather than guessed.
    expect(await kinds({ lookups: 0 })).toEqual({ first: 0, followUp: 0, behind: 0, unjudged: 6 });
  });

  it('judges each pass receipt the same once the admin log no longer holds the row before it (K-70)', async () => {
    const P = tenantId.parse(ulid());
    const app = 'pruned';
    await host.admin.createTenant(staff, { id: P, slug: 'pruned-co', name: 'Pruned Co' });
    await host.admin.registerVertical(staff, { slug: app, name: 'Pruned', source: 'cli', ownerTenant: P });
    const p1 = await publish('1.0.0', app);
    const p2 = await publish('2.0.0', app);
    const at: Record<string, ScopeId> = {};
    for (const name of ['again', 'lagged']) {
      const id = scopeId.parse(ulid());
      await host.provisionScope(staff, { tenantId: P, scopeId: id, vertical: app });
      await host.admin.activateScope(staff, P, id);
      await host.admin.bindScopeVersion(staff, P, id, name === 'lagged' ? p1 : p2);
      at[name] = id;
    }
    // The rows before the window: a receipt for the version each ran then.
    await host.admin.markScopeProvisioned(PLATFORM_SWEEP_ACTOR, P, at['again']!, p2, DONE);
    await host.admin.markScopeProvisioned(RECONCILE_ON_WAKE_ACTOR, P, at['lagged']!, p1, DONE);
    await host.admin.bindScopeVersion(staff, P, at['lagged']!, p2);
    const opened = Date.now();
    while (Date.now() <= opened);
    const from = new Date().toISOString();
    await host.admin.markScopeProvisioned(PLATFORM_SWEEP_ACTOR, P, at['again']!, p2, DONE); // a follow-up
    await host.admin.markScopeProvisioned(PLATFORM_SWEEP_ACTOR, P, at['lagged']!, p2, DONE); // behind on a receipt
    const kinds = async () => (await readReconcileParity(host.admin, staff, app, { since: from })).versions.find((r) => r.versionId === p2)?.passReceiptKinds;
    expect(await kinds()).toEqual({ first: 0, followUp: 1, behind: 1, unjudged: 0 });
    // The window prunes the rows before `from`; each receipt's own record keeps what was before it.
    const directory = new Database(join(dir, '_directory.sqlite'));
    const pruned = directory.prepare(`DELETE FROM _substrat_admin_log WHERE action = 'markScopeProvisioned' AND tenant_id = ? AND at < ?`).run(P, from);
    directory.close();
    expect(pruned.changes).toBe(2);
    expect(await kinds()).toEqual({ first: 0, followUp: 1, behind: 1, unjudged: 0 });
  });

  it('spends its lookups on the version asked for, whichever version the walk meets first (#3540)', async () => {
    const V = tenantId.parse(ulid());
    const app = 'one-version';
    await host.admin.createTenant(staff, { id: V, slug: 'one-version-co', name: 'One Version Co' });
    await host.admin.registerVertical(staff, { slug: app, name: 'One version', source: 'cli', ownerTenant: V });
    const p1 = await publish('1.0.0', app);
    const p2 = await publish('2.0.0', app);
    const at: ScopeId[] = [];
    for (const version of [p2, p2, p1]) {
      const id = scopeId.parse(ulid());
      await host.provisionScope(staff, { tenantId: V, scopeId: id, vertical: app });
      await host.admin.activateScope(staff, V, id);
      await host.admin.bindScopeVersion(staff, V, id, version);
      at.push(id);
    }
    const opened = Date.now();
    while (Date.now() <= opened);
    const from = new Date().toISOString();
    // The newest receipt is the earlier version's, so the walk, newest first, meets that version first.
    for (const [i, version] of [p2, p2, p1].entries()) await host.admin.markScopeProvisioned(PLATFORM_SWEEP_ACTOR, V, at[i]!, version, DONE);

    const reading = await readReconcileParity(host.admin, staff, app, { since: from, version: p2 }, { lookups: 2 });
    expect(reading.versions.map((r) => [r.versionId, r.passReceiptKinds])).toEqual([
      [p2, { first: 2, followUp: 0, behind: 0, unjudged: 0 }],
    ]);
  });

  it('is staff-only, and refuses a reading with no window or one that ends before it starts', async () => {
    const url = `/verticals/${SLUG}/reconcile-parity?since=${encodeURIComponent(since)}`;
    expect((await app.request(url, { headers: { [BUILDER_HEADER]: T } })).status).toBe(403);
    const token = await mintTenantToken(SECRET, { tenantId: T });
    expect((await app.request(url, { headers: { [SERVICE_TOKEN_HEADER]: token } })).status).toBe(403);
    expect((await app.request(url)).status).toBe(401);
    expect((await app.request(`/verticals/${SLUG}/reconcile-parity`, { headers: asStaff })).status).toBe(400);
    const before = new Date(Date.parse(since) - 60_000).toISOString();
    expect((await app.request(`${url}&until=${encodeURIComponent(before)}`, { headers: asStaff })).status).toBe(400);
  });
});

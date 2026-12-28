import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { SqliteScopeHost } from '@substrat-run/adapter-sqlite';
import { ulid } from '@substrat-run/kernel';
import { platformActorId, scopeId, tenantId, type PromoteSafetyCopy, type ScopeDumpTable, type ScopeId, type TenantId } from '@substrat-run/contracts';
import {
  createR2BackupStore,
  deploymentRefFor,
  DEV_ACTOR_HEADER,
  stableDeploymentRefFor,
  UNSAFE_devPlatformActorAuth,
  type VerticalClient,
} from '../src/index.js';
import { createControlPlaneApi } from './setup/build-fixtures.js';
import { fakeBucket } from './fake-r2-bucket.js';
import { fakeStoreDriver, platformOver, storeObject } from './helpers/store-fakes.js';
import { heldManifest } from './held-manifest.js';

/**
 * K-79 (amended 2026-12-26): a platform-owned app's installs, in every team, are copied before a
 * release that changes the database, up to a cap; past it, and for a listed app, no copy is taken,
 * and the promote is refused until a person acknowledges how many installs in how many teams.
 */
describe('a promote of an app that is not one team’s own (K-79, amended)', () => {
  const staff = platformActorId.parse(ulid());
  /** The service token: staff, but no person signed in. */
  const asToken = { [DEV_ACTOR_HEADER]: staff, 'content-type': 'application/json' };
  const asPerson = { ...asToken, 'x-test-staff-person': '1' };
  const CAP = 3;
  /** The copies' budget, read at each promote, so a test may narrow one bound. */
  const budget = { ms: 100, pages: 1000 };
  /** The clock the copies' budget reads, and how far each page read moves it (0: copies take no time). */
  let clock = 0;
  let pageMs = 0;
  let snapshotMs = 0;
  let dir: string;
  let host: SqliteScopeHost;
  let app: ReturnType<typeof createControlPlaneApi>;
  const { bucket, objects } = fakeBucket();
  /** A store driver that cuts a page at 10 rows, for the app that declares a store. */
  const driver = fakeStoreDriver({ pageRows: 10 });
  const backups = createR2BackupStore(bucket);
  const scripts = new Map<string, Map<string, ScopeDumpTable[]>>();
  const at = (ref: string) => {
    if (!scripts.has(ref)) scripts.set(ref, new Map());
    return scripts.get(ref)!;
  };
  const clientFor = (ref: string) =>
    ({
      exportScope: async (sc: string) => at(ref).get(sc) ?? [],
      // Two pages: the install's rows, then nothing more.
      exportScopePage: async (sc: string, cursor: string | null) => {
        clock += pageMs;
        return { tables: cursor === null ? (at(ref).get(sc) ?? []) : [], next: cursor === null ? 'p1' : null, loadStamp: null, revision: 'r0' };
      },
      exportScopeStamped: async (sc: string) => ({ tables: at(ref).get(sc) ?? [], loadStamp: null }),
      snapshotScope: async ({ sourceScopeId, newScopeId }: { sourceScopeId: string; newScopeId: string }) => {
        clock += snapshotMs;
        at(ref).set(newScopeId, structuredClone(at(ref).get(sourceScopeId) ?? []));
        return { tables: 1 };
      },
      wipeCarriedCopy: async () => 'unfenced',
      loadMarker: async () => 'unfenced',
      keptCopy: async () => null,
      readTombstoneTable: async () => ({ table: '_substrat_meta', columns: ['key', 'value'], rows: [] }),
      restoreScope: async (_t: string, sc: string, tables: ScopeDumpTable[]) => {
        at(ref).set(sc, tables);
        return { tables: tables.length };
      },
    }) as unknown as VerticalClient;

  beforeAll(() => {
    dir = mkdtempSync(join(tmpdir(), 'cp-no-copy-'));
    host = new SqliteScopeHost({ dir });
    app = createControlPlaneApi({
      host,
      authenticate: UNSAFE_devPlatformActorAuth(),
      deployVertical: async (ref) => void at(ref),
      fetchVerticalModules: async () => [{ name: 'worker.js', content: new TextEncoder().encode('export default {}'), contentType: 'application/javascript+module' }],
      resolveVerticalRef: async (ref) => clientFor(ref),
      resolveVerticalVersion: async (slug, versionId) => clientFor(deploymentRefFor(slug, versionId)),
      scopeBackups: backups,
      platformCopyInstallCap: CAP,
      platformCopyBudget: budget,
      platformScopeStores: platformOver(driver),
      storeDrivers: [{ driver: 'graph', isolationBasis: { kind: 'writtenInRepo' }, dumpPageMaxBytes: 900_000 }],
      ensureScopeStores: async () => ({ uploaded: 0 }),
      platformCopyClock: () => clock,
      humanStaffActor: async (req) => (req.headers.get('x-test-staff-person') === '1' ? platformActorId.parse(req.headers.get(DEV_ACTOR_HEADER)) : null),
    });
  });
  afterAll(async () => {
    await host.close();
    rmSync(dir, { recursive: true, force: true });
  });

  const prodOf = async (slug: string) => (await host.admin.listChannels(staff, slug)).find((c) => c.channel === 'prod')?.versionId;

  /** A platform-owned app (a staff push with no team), served on prod at migration digest `g1`, and two teams. */
  const world = async (opts: { store?: true; private?: true } = {}) => {
    const name = `shared-${ulid().slice(-8).toLowerCase()}`;
    let slug = name;
    const teams: TenantId[] = [];
    for (const name of ['a', 'b']) {
      const t = tenantId.parse(ulid());
      await host.admin.createTenant(staff, { id: t, slug: `${slug}-${name}`, name });
      teams.push(t);
    }
    const push = async (version: string, migration: string) => {
      const manifest = {
        version,
        entry: 'worker.js',
        compatibilityDate: '2025-01-01',
        doClasses: ['ScopeDO'],
        bindings: [{ type: 'durable_object_namespace', name: 'SCOPE', class_name: 'ScopeDO' }],
        digests: { manifest: `m-${version}`, permission: 'p', migration },
        registry: { permissions: [], roles: [], entityGrants: [] },
        ...(opts.store ? { scopeStores: [{ binding: 'GRAPH', driver: 'graph' }] } : {}),
      };
      const fd = new FormData();
      fd.set('manifest', JSON.stringify(await heldManifest(manifest)));
      // `private`: the first team's own app instead.
      if (opts.private) fd.set('tenant', `${name}-a`);
      fd.set('worker.js', new Blob(['export default {}'], { type: 'application/javascript+module' }), 'worker.js');
      const res = await app.request(`/verticals/${name}/deploy`, { method: 'POST', headers: { [DEV_ACTOR_HEADER]: staff }, body: fd });
      expect(res.status, await res.clone().text()).toBeLessThan(300);
      return (await res.json()) as { id: string; verticalSlug: string };
    };
    const promote = (versionId: string, acknowledge?: object, headers: Record<string, string> = asToken) =>
      app.request(`/verticals/${encodeURIComponent(slug)}/channels/prod/promote`, {
        method: 'POST', headers, body: JSON.stringify({ versionId, ...(acknowledge ? { acknowledge } : {}) }),
      });
    const acked = async (versionId: string) => {
      const base = (await host.admin.listChannels(staff, slug)).find((c) => c.channel === 'prod')?.versionId;
      const res = await app.request(`/verticals/${encodeURIComponent(slug)}/versions/${versionId}/migrations?base=${base}`, { headers: asToken });
      return { migrationChange: true, review: ((await res.json()) as { review: object }).review };
    };
    const v1 = await push('0.1.0', 'g1');
    slug = v1.verticalSlug;
    expect((await promote(v1.id)).status).toBe(200);
    const stable = stableDeploymentRefFor(slug);
    const install = async (t: TenantId, jurisdiction?: 'eu'): Promise<ScopeId> => {
      const s = scopeId.parse(ulid());
      await host.provisionScope(staff, { tenantId: t, scopeId: s, vertical: slug, ...(jurisdiction ? { jurisdiction } : {}) });
      await host.admin.activateScope(staff, t, s);
      await host.admin.bindScopeVersion(staff, t, s, v1.id);
      at(stable).set(s, [{ name: 'notes', ddl: 'CREATE TABLE notes(body TEXT)', columns: ['body'], rows: [[s]] }]);
      return s;
    };
    const version = async (t: TenantId, s: ScopeId) => (await host.admin.getScopeRecord(staff, t, s))?.verticalVersionId;
    return { slug, teams, v1, push, promote, acked, install, version };
  };

  it('copies a platform-owned app’s installs in every team, and a deploy from a token needs no person', async () => {
    const w = await world();
    const [a, b] = w.teams as [TenantId, TenantId];
    const installs = [[a, await w.install(a)], [b, await w.install(b)]] as const;
    const v2 = await w.push('0.2.0', 'g2');
    const res = await w.promote(v2.id, await w.acked(v2.id));
    expect(res.status, await res.clone().text()).toBe(200);
    const body = (await res.json()) as { safetyCopies?: PromoteSafetyCopy[]; noCopyTaken?: unknown };
    expect(body.safetyCopies?.map((x) => x.scopeId).sort()).toEqual(installs.map(([, s]) => s).sort());
    expect(body).not.toHaveProperty('noCopyTaken');
    for (const [t, s] of installs) expect(await backups.list({ tenantId: t, scopeId: s })).toHaveLength(1);
  });

  it('past the cap, copies nothing and asks a person for both counts, again when one grows', async () => {
    const w = await world();
    const [a, b] = w.teams as [TenantId, TenantId];
    for (const t of [a, a, b]) await w.install(t);
    const first = await w.install(b);
    const v2 = await w.push('0.2.0', 'g2');
    const ack = await w.acked(v2.id);
    const refused = await w.promote(v2.id, ack, asPerson);
    expect(refused.status, await refused.clone().text()).toBe(412);
    const problem = (await refused.json()) as { reason?: string; noCopy?: unknown };
    expect(problem).toMatchObject({ reason: 'pre_promote_no_copy', noCopy: { installs: 4, teams: 2 } });
    // Counts only: no install or team is named.
    expect(JSON.stringify(problem)).not.toContain(first);
    expect(JSON.stringify(problem)).not.toContain(b);
    // A token may not give it, and a count a fifth install outgrew is asked again.
    expect((await w.promote(v2.id, { ...ack, noCopy: { installs: 4, teams: 2 } })).status).toBe(403);
    await w.install(a);
    const grown = await w.promote(v2.id, { ...ack, noCopy: { installs: 4, teams: 2 } }, asPerson);
    expect(grown.status, await grown.clone().text()).toBe(412);
    expect(await grown.json()).toMatchObject({ noCopy: { installs: 5, teams: 2 } });
    expect(await w.version(b, first)).toBe(w.v1.id);

    // Never a yes in advance: counts above what the release migrates are refused, though they cover it,
    // above in installs alone or in teams alone.
    for (const noCopy of [{ installs: 6, teams: 2 }, { installs: 5, teams: 3 }]) {
      const inAdvance = await w.promote(v2.id, { ...ack, noCopy }, asPerson);
      expect(inAdvance.status, await inAdvance.clone().text()).toBe(412);
      expect(await inAdvance.json()).toMatchObject({ noCopy: { installs: 5, teams: 2 } });
    }
    // Only a team added (an install in a third team, acknowledged in installs and not in teams): asked again.
    const c = tenantId.parse(ulid());
    await host.admin.createTenant(staff, { id: c, slug: `${w.slug}-c`, name: 'c' });
    await w.install(c);
    const teamAdded = await w.promote(v2.id, { ...ack, noCopy: { installs: 6, teams: 2 } }, asPerson);
    expect(teamAdded.status, await teamAdded.clone().text()).toBe(412);
    expect(await teamAdded.json()).toMatchObject({ noCopy: { installs: 6, teams: 3 } });
    // A `counted` sent by the client is replaced by what the control plane counted.
    const res = await w.promote(v2.id, { ...ack, noCopy: { installs: 6, teams: 3, counted: { installs: 0, teams: 0 } } }, asPerson);
    expect(res.status, await res.clone().text()).toBe(200);
    const body = (await res.json()) as { safetyCopies?: unknown; noCopyTaken?: unknown };
    expect(body).toMatchObject({ noCopyTaken: { installs: 6, teams: 3 } });
    expect(body).not.toHaveProperty('safetyCopies');
    expect(await backups.list({ tenantId: b, scopeId: first })).toEqual([]);
    const audit = (await host.admin.auditLog(staff, {})).filter((e) => e.action === 'promoteVersion' && JSON.stringify(e.after).includes(v2.id));
    // What the person acknowledged, and what was counted.
    expect(audit.map((e) => (e.after as { acknowledged?: { noCopy?: unknown } }).acknowledged?.noCopy))
      .toEqual([{ installs: 6, teams: 3, counted: { installs: 6, teams: 3 } }]);
  });

  it('a listed app’s release that changes the database asks for the counts; one that does not is not asked', async () => {
    const w = await world();
    const [a, b] = w.teams as [TenantId, TenantId];
    await w.install(a);
    await w.install(b);
    const same = await w.push('0.1.1', 'g1');
    const v2 = await w.push('0.2.0', 'g2');
    await host.admin.setVerticalListed(staff, w.slug, true);
    const unchanged = await w.promote(same.id);
    expect(unchanged.status, await unchanged.clone().text()).toBe(200);
    expect(await unchanged.json()).not.toHaveProperty('noCopyTaken');
    const refused = await w.promote(v2.id, await w.acked(v2.id), asPerson);
    expect(refused.status, await refused.clone().text()).toBe(412);
    expect(await refused.json()).toMatchObject({ reason: 'pre_promote_no_copy', noCopy: { installs: 2, teams: 2 } });
    expect((await backups.list({ tenantId: a, scopeId: (await host.admin.listScopes(staff, { tenantId: a }))[0]!.id }))).toEqual([]);
  });

  // One large install can use the whole budget by itself, so it is judged page by page as well, on
  // time and on the pages stored. Either way the first install's two pages fit and the second's do not.
  it.each([
    ['time', () => void (pageMs = 30)],
    ['pages', () => void (budget.pages = 3)],
  ])('copies that run out of %s part way move nothing until a person acknowledges the installs left', async (_, narrow) => {
    const w = await world();
    const [a, b] = w.teams as [TenantId, TenantId];
    const installs = [[a, await w.install(a)], [b, await w.install(b)], [b, await w.install(b)]] as const;
    const v2 = await w.push('0.2.0', 'g2');
    const ack = await w.acked(v2.id);
    narrow();
    try {
      const refused = await w.promote(v2.id, ack, asPerson);
      expect(refused.status, await refused.clone().text()).toBe(412);
      const problem = (await refused.json()) as { detail: string; noCopy: { installs: number; teams: number } };
      expect(problem).toMatchObject({ reason: 'pre_promote_no_copy', copiesDidNotFit: true, noCopy: { installs: 2 } });
      // What a deploy that stops here prints first: one line.
      expect(problem.detail).toMatch(/^nothing was changed: the safety copies did not fit in what one release's request has for them; 1 was taken[^\n]*$/);
      const lists = await Promise.all(installs.map(([t, s]) => backups.list({ tenantId: t, scopeId: s })));
      expect(lists.map((l) => l.length)).toEqual([1, 0, 0]);
      // The copy taken keeps its ordinary end date; no page of the one cut short is left in the store.
      expect(lists[0]![0]!.expiresAt).toBeDefined();
      // Its end marker alone stays, filed before its first page so the pass that ends copies sweeps it.
      const left = [...objects.keys()].filter((k) => k.includes(installs[1][1]));
      expect(left).toHaveLength(1);
      expect(left[0]).toMatch(/^scope-backup-expiry\//);
      expect(await prodOf(w.slug)).toBe(w.v1.id);

      const res = await w.promote(v2.id, { ...ack, noCopy: problem.noCopy }, asPerson);
      expect(res.status, await res.clone().text()).toBe(200);
      expect(await res.json()).toMatchObject({ noCopyTaken: problem.noCopy, safetyCopies: [{ scopeId: installs[0][1] }] });
      expect(await prodOf(w.slug)).toBe(v2.id);
    } finally {
      pageMs = 0;
      budget.pages = 1000;
    }
  });

  // A private app's own installs are copied whatever they take; what other teams have of it is held to both limits.
  it('past the cap, other teams’ installs of a private app are asked for in counts, and the owner’s are copied', async () => {
    const w = await world({ private: true });
    const [own, other] = w.teams as [TenantId, TenantId];
    const mine: ScopeId[] = [];
    const theirs: ScopeId[] = [];
    for (let i = 0; i <= CAP; i++) {
      mine.push(await w.install(own));
      theirs.push(await w.install(other));
    }
    const v2 = await w.push('0.2.0', 'g2');
    const ack = await w.acked(v2.id);
    const refused = await w.promote(v2.id, ack, asPerson);
    expect(refused.status, await refused.clone().text()).toBe(412);
    expect(await refused.json()).toMatchObject({ reason: 'pre_promote_no_copy', noCopy: { installs: CAP + 1, teams: 1 } });
    const res = await w.promote(v2.id, { ...ack, noCopy: { installs: CAP + 1, teams: 1 } }, asPerson);
    expect(res.status, await res.clone().text()).toBe(200);
    const body = (await res.json()) as { safetyCopies: PromoteSafetyCopy[]; noCopyTaken: unknown };
    expect(body.safetyCopies.map((x) => x.scopeId).sort()).toEqual([...mine].sort());
    expect(body.noCopyTaken).toEqual({ installs: CAP + 1, teams: 1 });
    expect(JSON.stringify(body)).not.toMatch(new RegExp(theirs.join('|')));
  });

  it('an owner going on without a copy does not answer for other teams’ installs: those are asked for in counts', async () => {
    const w = await world({ private: true });
    const [own, other] = w.teams as [TenantId, TenantId];
    await w.install(own);
    const theirs = await w.install(other);
    const v2 = await w.push('0.2.0', 'g2');
    const ack = { ...(await w.acked(v2.id)), withoutCopy: true };
    const refused = await w.promote(v2.id, ack, asPerson);
    const said = await refused.text();
    expect(refused.status, said).toBe(412);
    expect(JSON.parse(said)).toMatchObject({ reason: 'pre_promote_no_copy', noCopy: { installs: 1, teams: 1 } });
    expect(await prodOf(w.slug)).toBe(w.v1.id);
    const released = await w.promote(v2.id, { ...ack, noCopy: { installs: 1, teams: 1 } }, asPerson);
    const answer = await released.text();
    expect(released.status, answer).toBe(200);
    expect(JSON.parse(answer)).toMatchObject({ noCopyTaken: { installs: 1, teams: 1 } });
    expect(said + answer).not.toContain(theirs);
    expect(await backups.list({ tenantId: other, scopeId: theirs })).toEqual([]);
  });

  it('the copies’ budget stops at another team’s install of a private app, never at the owner’s', async () => {
    const w = await world({ private: true });
    const [own, other] = w.teams as [TenantId, TenantId];
    const mine = [await w.install(own), await w.install(own)];
    await w.install(other);
    const v2 = await w.push('0.2.0', 'g2');
    pageMs = 60;
    try {
      const refused = await w.promote(v2.id, await w.acked(v2.id), asPerson);
      expect(refused.status, await refused.clone().text()).toBe(412);
      expect(await refused.json()).toMatchObject({ copiesDidNotFit: true, noCopy: { installs: 1, teams: 1 } });
      for (const s of mine) expect(await backups.list({ tenantId: own, scopeId: s })).toHaveLength(1);
      expect(await prodOf(w.slug)).toBe(w.v1.id);
    } finally {
      pageMs = 0;
    }
  });

  // A pinned install is copied inside its own script in one call, so it is judged when that returns.
  it('a snapshot that uses the budget is kept, and the installs after it have none', async () => {
    const w = await world();
    const [a, b] = w.teams as [TenantId, TenantId];
    const pinned = await w.install(a, 'eu');
    const next = await w.install(b, 'eu');
    const v2 = await w.push('0.2.0', 'g2');
    snapshotMs = 120;
    try {
      const refused = await w.promote(v2.id, await w.acked(v2.id), asPerson);
      expect(refused.status, await refused.clone().text()).toBe(412);
      expect(await refused.json()).toMatchObject({ copiesDidNotFit: true, noCopy: { installs: 1, teams: 1 } });
      const forks = [...(await host.admin.listScopes(staff, { tenantId: a })), ...(await host.admin.listScopes(staff, { tenantId: b }))]
        .filter((s) => s.forkedFrom === pinned || s.forkedFrom === next);
      expect(forks).toHaveLength(1);
      expect(await prodOf(w.slug)).toBe(w.v1.id);
    } finally {
      snapshotMs = 0;
    }
  });

  // A store's pages are copied with its install, and count against the same budget.
  it('an install’s store counts against the copies’ budget', async () => {
    const w = await world({ store: true });
    const [a, b] = w.teams as [TenantId, TenantId];
    const installs = [[a, await w.install(a)], [b, await w.install(b)]] as const;
    for (const [t, s] of installs) driver.put(storeObject(t, w.slug, s, 'GRAPH'), 25);
    const v2 = await w.push('0.2.0', 'g2');
    // Each install: two scope pages and three store pages. Seven fit the first and the second's scope only.
    budget.pages = 7;
    try {
      const refused = await w.promote(v2.id, await w.acked(v2.id), asPerson);
      expect(refused.status, await refused.clone().text()).toBe(412);
      expect(await refused.json()).toMatchObject({ copiesDidNotFit: true, noCopy: { installs: 1, teams: 1 } });
      expect((await backups.list({ tenantId: a, scopeId: installs[0][1] }))).toHaveLength(1);
      expect((await backups.list({ tenantId: b, scopeId: installs[1][1] }))).toEqual([]);
      expect(await prodOf(w.slug)).toBe(w.v1.id);
    } finally {
      budget.pages = 1000;
    }
  });
});

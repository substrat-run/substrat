import { besideParent, familyNow } from './support/family.js';
import { createControlPlaneApi } from './setup/build-fixtures.js';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { SqliteScopeHost } from '@substrat-run/adapter-sqlite';
import { previewScopeSlug, supersedeMajor, ulid } from '@substrat-run/kernel';
import {
  migrationDigestOf,
  platformActorId,
  principalId,
  scopeId,
  tenantId,
  type AppEnvironmentView,
  type DeclaredMigration,
  type ScopeDumpTable,
  type ScopeId,
} from '@substrat-run/contracts';
import { heldManifest, SCOPE_STORE_BINDING } from './held-manifest.js';
import {
  createWfpUploader,
  DEV_ACTOR_HEADER,
  majorServingRefFor,
  provisionChildScope,
  SERVICE_TOKEN_HEADER,
  stableDeploymentRefFor,
  tenantTokenAuth,
  UNSAFE_devPlatformActorAuth,
  type VerticalClient,
} from '../src/index.js';
import { NO_SERVICE_ACCOUNTS } from './no-service-accounts.js';
import { storeMarks } from './helpers/store-marks.js';

const marked = storeMarks();

/**
 * K-64: a child scope follows its parent onto another script. It is born on its
 * parent's script, moves after its parent between majors and onto an environment's own script, and
 * never moves between majors alone. Each serving script is a fake deployment holding its own store
 * per scope, so what is asserted is where each scope's rows are, and which script the directory
 * routes it to.
 */

/** A host that declares its scope types: `home` holds `record` children. */
const TYPED = { modules: [], scopeTypes: [{ name: 'home', modules: [], children: ['record'] }, { name: 'record', modules: [] }] };

const rows = (...ids: string[]): ScopeDumpTable[] => [
  { name: 'books', ddl: 'CREATE TABLE books (id TEXT PRIMARY KEY)', columns: ['id'], rows: ids.map((id) => [id]) },
];

/** Fake deployments, one store per script and scope. */
function deployments() {
  const stores = new Map<string, Map<string, ScopeDumpTable[]>>();
  /** Where each scope's store was deleted, as `script scope`. */
  const deleted: string[] = [];
  const storeOf = (ref: string) => {
    if (!stores.has(ref)) stores.set(ref, new Map());
    return stores.get(ref)!;
  };
  const deployment = (ref: string): VerticalClient =>
    marked(ref, ({
      exportScope: async (sid: string) => storeOf(ref).get(sid) ?? [],
      exportScopeStamped: async (sid: string) => ({ tables: storeOf(ref).get(sid) ?? [], loadStamp: null, revision: null }),
      databaseSize: async () => 1024,
      ...NO_SERVICE_ACCOUNTS,
      restoreScope: async (_t: string, sid: string, tables: ScopeDumpTable[]) => {
        storeOf(ref).set(sid, tables);
        return { tables: tables.length };
      },
      snapshotScope: async (input: { sourceScopeId: string; newScopeId: string }) => {
        storeOf(ref).set(input.newScopeId, storeOf(ref).get(input.sourceScopeId) ?? []);
        return { tables: 1 };
      },
      configureInstance: async () => undefined,
      provisionInstance: async (input: { tenantId: string; scopeId: string; owner: string }) => input,
      listScopeTables: async () => [],
      loadMarker: async () => 'unfenced',
      wipeCarriedCopy: async () => 'unfenced',
      keptCopy: async () => null,
      deleteScope: async (input: { scopeId: string }) => void deleted.push(`${ref} ${input.scopeId}`),
    }) as unknown as VerticalClient);
  return { storeOf, deployment, deleted };
}

describe('a child scope follows its parent between majors (K-64)', () => {
  const staff = platformActorId.parse(ulid());
  const SECRET = 'child-follow-tenant-secret';
  const asStaff = { [DEV_ACTOR_HEADER]: staff, 'content-type': 'application/json' };
  const t = tenantId.parse(ulid());
  const slug = 'clinic';
  const stem = stableDeploymentRefFor(slug);
  const m2 = majorServingRefFor(slug, 2);
  const MIGRATION: DeclaredMigration = { moduleId: 'clinic', version: '0001-init', sql: 'CREATE TABLE books (id TEXT PRIMARY KEY)' };
  const { storeOf, deployment } = deployments();
  let dir: string;
  let host: SqliteScopeHost;
  let app: ReturnType<typeof createControlPlaneApi>;
  let v100: string;
  let v200: string;

  const publish = async (version: string): Promise<string> => {
    const id = ulid();
    const doClasses = ['ScopeDO'];
    const migrationDigest = await migrationDigestOf({ doClasses, migrations: [MIGRATION] });
    // A stored manifest whole enough to read: provision-child reads the tenant's stores from it.
    const manifest = {
      version, entry: 'worker.js', compatibilityDate: '2025-01-01', doClasses, migrations: [MIGRATION],
      bindings: [SCOPE_STORE_BINDING],
      digests: { manifest: `m-${version}`, permission: 'p', migration: migrationDigest },
    };
    await host.admin.publishVersion(staff, {
      id, verticalSlug: slug, version, manifestDigest: `m-${version}`, permissionDigest: 'p', migrationDigest,
      deploymentRef: `${slug}-${id.toLowerCase()}`, manifestJson: JSON.stringify(manifest),
    });
    await host.admin.admitVersion(staff, id).catch(() => undefined);
    return id;
  };
  const scope = async (s: ScopeId) => (await host.admin.getScopeRecord(staff, t, s))!;
  const forksOf = async (s: ScopeId) => (await host.admin.listScopes(staff, { tenantId: t })).filter((x) => x.forkedFrom === s);
  const adoptMajor = (s: ScopeId, headers: Record<string, string> = asStaff) =>
    app.request(`/tenants/${t}/scopes/${s}/adopt-major`, { method: 'POST', headers, body: JSON.stringify({ major: 2 }) });
  /** A child of `parent`, provisioned as the provision-child drain does. */
  const child = async (parent: ScopeId, data: ScopeDumpTable[]): Promise<ScopeId> => {
    const id = scopeId.parse(ulid());
    const born = await provisionChildScope(
      { host, actor: staff, resolveVerticalForScope: async (s) => deployment(s.servingRef!) },
      { tenantId: t, parentScopeId: parent, scopeId: id, slug: `r-${id.toLowerCase()}`, name: 'Record', owner: principalId.parse(ulid()), scopeType: 'record', asker: { kind: 'pass' } },
    );
    expect(born).toMatchObject({ ok: true });
    storeOf((await scope(id)).servingRef!).set(id, data);
    return id;
  };

  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), 'cp-child-follows-'));
    host = new SqliteScopeHost({ dir, permissions: TYPED });
    app = createControlPlaneApi({
      host,
      authenticate: UNSAFE_devPlatformActorAuth(),
      authenticateTenantService: tenantTokenAuth(SECRET, platformActorId.parse(ulid())),
      tenantTokenSecret: SECRET,
      provisionRetryDelaysMs: [1],
      resolveVerticalRef: async (ref: string) => deployment(ref),
    });
    const publisher = tenantId.parse(ulid());
    await host.admin.createTenant(staff, { id: t, slug: 'acme', name: 'Acme' });
    await host.admin.createTenant(staff, { id: publisher, slug: 'publisher', name: 'Publisher' });
    await host.admin.registerVertical(staff, { slug, name: 'Clinic', source: 'cli', ownerTenant: publisher, listed: true });
    v100 = await publish('1.0.0');
    v200 = await publish('2.0.0');
    // Its script was given a class of the app's own by an earlier 1.x.
    await host.admin.setVerticalServing(staff, slug, { ref: stem, versionId: v100, doClasses: ['ScopeDO', 'NotesDO'], migrationTag: 'v1' });
  });
  afterAll(async () => {
    await host.close();
    rmSync(dir, { recursive: true, force: true });
  });

  it("is born on its parent's earlier major, moves after it, and never moves alone", async () => {
    const parent = scopeId.parse(ulid());
    await host.provisionScope(staff, { tenantId: t, scopeId: parent, vertical: slug });
    await host.admin.activateScope(staff, t, parent);
    await host.admin.bindScopeVersion(staff, t, parent, v100);
    expect(await scope(parent)).toMatchObject({ servingRef: stem, verticalVersionId: v100 });
    storeOf(stem).set(parent, rows('p'));
    // Major 2 serves new installs from its own script; the parent stays on major 1.
    const before = await host.admin.verticalServing(staff, slug);
    await host.admin.setVerticalServing(
      staff, slug, { ref: m2, versionId: v200, doClasses: ['ScopeDO'], migrationTag: 'v1' },
      { ref: before!.ref, versionId: before!.versionId, doClasses: before!.doClasses, migrationTag: before!.migrationTag },
      { supersede: supersedeMajor(1, new Date().toISOString(), '2099-01-01T00:00:00.000Z') },
    );

    // Born beside its parent, not on the script that serves new installs.
    const record = await child(parent, rows('r'));
    expect(await scope(record)).toMatchObject({ status: 'active', parentScopeId: parent, servingRef: stem, verticalVersionId: v100 });

    // A child is never moved alone.
    const alone = await adoptMajor(record);
    expect(alone.status, await alone.clone().text()).toBe(409);
    expect(await scope(record)).toMatchObject({ servingRef: stem });

    // A reaped child holds nothing: here one that never ran a version, off its parent's script.
    const gone = scopeId.parse(ulid());
    await host.provisionScope(staff, { tenantId: t, scopeId: gone, vertical: slug, scopeType: 'record', parentScopeId: parent });
    await host.admin.setScopeServingRef(staff, t, gone, null, { family: await familyNow(host, staff, t, gone) });
    await host.admin.archiveScope(staff, t, gone);
    await host.admin.reapScope(staff, t, gone, { force: true });
    const reaped = await scope(gone);
    expect([reaped.status, reaped.parentScopeId, reaped.servingRef ?? null, reaped.verticalVersionId ?? null]).toEqual(['reaped', parent, null, null]);

    // A child that is not active refuses its parent's move by name, before anything moves; an archived one stays behind.
    const resting = await child(parent, rows('x'));
    await host.admin.suspendScope(staff, t, resting);
    const held = await adoptMajor(parent);
    expect(held.status).toBe(409);
    expect(await held.text()).toContain(`the child ${resting} of scope ${parent} is suspended`);
    expect(await scope(parent)).toMatchObject({ servingRef: stem, verticalVersionId: v100 });
    expect(await forksOf(parent)).toEqual([]);
    await host.admin.archiveScope(staff, t, resting);

    // The parent moves, then its child, each data-first with a rollback point on major 1.
    // Asked by the team that installed the app, which is told of each that something of the app's own stayed, and not what.
    const minted = await app.request('/tenant-tokens', { method: 'POST', headers: asStaff, body: JSON.stringify({ tenantId: t }) });
    const moved = await adoptMajor(parent, { [SERVICE_TOKEN_HEADER]: ((await minted.json()) as { token: string }).token, 'content-type': 'application/json' });
    expect(moved.status, await moved.clone().text()).toBe(200);
    const classesLeft = { withheld: true };
    expect(await moved.json()).toMatchObject({ moved: parent, major: 2, servingRef: m2, classesLeft, children: [{ scopeId: record, tables: 1, classesLeft }] });
    for (const [s, data] of [[parent, rows('p')], [record, rows('r')]] as const) {
      expect(await scope(s)).toMatchObject({ servingRef: m2, verticalVersionId: v200 });
      expect(storeOf(m2).get(s)).toEqual(data);
      expect(await forksOf(s)).toHaveLength(1);
    }
    expect(await scope(resting)).toMatchObject({ status: 'archived', servingRef: stem });
  });
});

describe("a child scope follows an environment's preview onto the environment's script (K-64)", () => {
  const staff = platformActorId.parse(ulid());
  const headers = { [DEV_ACTOR_HEADER]: staff, 'content-type': 'application/json' };
  const t = tenantId.parse(ulid());
  const BUILDER_HEADER = 'x-test-builder';
  const builder = platformActorId.parse(ulid());
  const { storeOf, deployment, deleted } = deployments();
  let dir: string;
  let host: SqliteScopeHost;
  let app: ReturnType<typeof createControlPlaneApi>;

  const push = async (version: string, own: readonly string[] = [], name = 'desk'): Promise<{ id: string; verticalSlug: string }> => {
    const fd = new FormData();
    fd.set('manifest', JSON.stringify(await heldManifest({
      version, entry: 'worker.js', compatibilityDate: '2025-01-01', doClasses: ['ScopeDO', ...own],
      bindings: [SCOPE_STORE_BINDING, ...own.map((cls) => ({ type: 'durable_object_namespace', name: 'AUTH', class_name: cls }))],
      digests: { manifest: `m-${version}`, permission: 'p1', migration: 'g1' },
      registry: { permissions: [], roles: [], entityGrants: [] },
    })));
    fd.set('tenant', 'acme');
    fd.set('worker.js', new Blob(['export default {}'], { type: 'application/javascript+module' }), 'worker.js');
    const res = await app.request(`/verticals/${name}/deploy`, { method: 'POST', headers: { [DEV_ACTOR_HEADER]: staff }, body: fd });
    expect(res.status, await res.clone().text()).toBe(201);
    return (await res.json()) as { id: string; verticalSlug: string };
  };
  const archiveOf = async (slug: string, id: string) => (await host.admin.getVersion(staff, id, slug))!.deploymentRef!;

  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), 'cp-child-follows-env-'));
    host = new SqliteScopeHost({ dir, permissions: TYPED });
    app = createControlPlaneApi({
      host,
      authenticate: UNSAFE_devPlatformActorAuth(),
      authenticateBuilder: (req: Request) =>
        req.headers.get(BUILDER_HEADER) === t ? { actor: builder, tenantId: t, tenantSlug: 'acme' } : null,
      deployVertical: createWfpUploader({ accountId: 'acct', namespace: 'ns', apiToken: 'tok' }),
      fetchVerticalModules: async () => [
        { name: 'worker.js', content: new TextEncoder().encode('export default {}'), contentType: 'application/javascript+module' },
      ],
      resolveVerticalRef: async (ref: string) => deployment(ref),
      resolveVerticalVersion: async (slug: string, versionId: string) => deployment(await archiveOf(slug, versionId)),
      platformBaseDomains: ['global.substrat.run'],
    });
    await host.admin.createTenant(staff, { id: t, slug: 'acme', name: 'acme' });
  });
  afterAll(async () => {
    await host.close();
    rmSync(dir, { recursive: true, force: true });
  });
  afterEach(() => vi.unstubAllGlobals());

  it("moves the preview's child onto the environment's script after the preview, on its first serve", async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response('{}', { status: 200 })));
    const v1 = await push('1.0.0');
    const slug = v1.verticalSlug;
    const v2 = await push('1.1.0');
    const base = `/verticals/${encodeURIComponent(slug)}`;
    const v1Script = await archiveOf(slug, v1.id);

    const stage: ScopeId = scopeId.parse(ulid());
    await host.provisionScope(staff, { tenantId: t, scopeId: stage, vertical: slug, kind: 'preview', slug: previewScopeSlug(slug, 'staging') });
    await host.admin.activateScope(staff, t, stage);
    await host.admin.bindScopeVersion(staff, t, stage, v1.id);
    storeOf(v1Script).set(stage, rows('a'));
    // A child of the preview, beside it on v1's script.
    const record = scopeId.parse(ulid());
    await host.provisionScope(staff, { tenantId: t, scopeId: record, vertical: slug, scopeType: 'record', parentScopeId: stage });
    await besideParent(host, staff, t, record);
    await host.admin.activateScope(staff, t, record);
    storeOf(v1Script).set(record, rows('r'));

    expect((await app.request(`${base}/environments`, { method: 'POST', headers, body: JSON.stringify({ name: 'staging' }) })).status).toBe(201);
    const served = await app.request(`${base}/environments/staging/serve`, {
      method: 'POST', headers: { [BUILDER_HEADER]: t, 'content-type': 'application/json' }, body: JSON.stringify({ versionId: v2.id }),
    });
    expect(served.status, await served.clone().text()).toBe(200);
    const env = ((await (await app.request(`${base}/environments`, { headers })).json()) as AppEnvironmentView[]).find((e) => e.name === 'staging')!;
    const ref = env.serving!.ref;
    for (const [s, data] of [[stage, rows('a')], [record, rows('r')]] as const) {
      expect(await host.admin.getScopeRecord(staff, t, s)).toMatchObject({ servingRef: ref, verticalVersionId: v2.id });
      expect(storeOf(ref).get(s)).toEqual(data);
    }
  });

  /** A scope on the script of the version it is bound to, with its data there. */
  const born = async (v: { id: string; verticalSlug: string }, extra: { kind?: 'preview'; slug?: string; scopeType?: string; parentScopeId?: ScopeId } = {}): Promise<ScopeId> => {
    const s = scopeId.parse(ulid());
    await host.provisionScope(staff, { tenantId: t, scopeId: s, vertical: v.verticalSlug, ...extra });
    await besideParent(host, staff, t, s);
    await host.admin.activateScope(staff, t, s);
    const family = await familyNow(host, staff, t, s);
    await host.admin.setScopeServingRef(staff, t, s, null, { family });
    await host.admin.bindScopeVersion(staff, t, s, v.id, { family });
    storeOf(await archiveOf(v.verticalSlug, v.id)).set(s, rows('a'));
    return s;
  };
  const refOf = async (s: ScopeId) => (await host.admin.getScopeRecord(staff, t, s))!.servingRef ?? null;
  const post = async (path: string, body: unknown, as: Record<string, string> = headers) => {
    const res = await app.request(path, { method: 'POST', headers: as, body: JSON.stringify(body) });
    return { status: res.status, body: (await res.json()) as Record<string, unknown> };
  };

  it('names the script a child was seated in while it is not active, and reaps it there', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response('{}', { status: 200 })));
    const [v1, v2] = [await push('3.0.0'), await push('3.0.1')];
    const slug = v1.verticalSlug;
    const parent = await born(v1);
    const before = await host.admin.verticalServing(staff, slug);
    await host.admin.setVerticalServing(staff, slug, { ref: stableDeploymentRefFor(slug), versionId: v2.id, doClasses: ['ScopeDO'], migrationTag: 'v1' }, before ?? undefined);

    const record = scopeId.parse(ulid());
    const seatedIn: string[] = [];
    const script = await archiveOf(slug, v1.id);
    const activate = vi.spyOn(host.admin, 'activateScope').mockRejectedValueOnce(new Error('not now'));
    await expect(provisionChildScope(
      {
        host, actor: staff,
        resolveVerticalForScope: async (s) => {
          seatedIn.push(s.servingRef ?? (await archiveOf(slug, s.verticalVersionId!)));
          return deployment(seatedIn.at(-1)!);
        },
      },
      { tenantId: t, parentScopeId: parent, scopeId: record, slug: `r-${record.toLowerCase()}`, name: 'Record', owner: principalId.parse(ulid()), scopeType: 'record', asker: { kind: 'pass' } },
    )).rejects.toThrow('could not be activated').finally(() => activate.mockRestore());
    expect([seatedIn, await host.admin.getScopeRecord(staff, t, record)]).toMatchObject([[script], { status: 'provisioning', verticalVersionId: v1.id }]);

    expect((await post(`/tenants/${t}/scopes/${record}/archive`, {})).status).toBe(200);
    // It never started, so it is not restored, whatever version is on its record.
    expect((await post(`/tenants/${t}/scopes/${record}/unarchive`, {})).status).toBe(409);
    const reaped = await post(`/tenants/${t}/scopes/${record}/reap`, { backup: false });
    expect(reaped.status, JSON.stringify(reaped.body)).toBe(200);
    expect(deleted).toContain(`${script} ${record}`);
  });

  it.each(['before its row is there', 'while it is seated', 'behind the rule, while it is seated'])('is made beside its parent, where that one is moved %s', async (when) => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response('{}', { status: 200 })));
    const name = `born-${ulid().toLowerCase()}`;
    const [v1, v2] = [await push('1.0.0', [], name), await push('1.1.0', [], name)];
    const slug = v1.verticalSlug;
    const parent = await born(v1);
    const record = scopeId.parse(ulid());
    const seatedIn: string[] = [];
    const move = () => host.admin.bindScopeVersion(staff, t, parent, v2.id);
    const refusals: unknown[] = [];
    let moving = true;
    const make = () => provisionChildScope(
      {
        host: new Proxy(host, { get: (o, k) => {
          const held = Reflect.get(o, k, o) as unknown;
          if (k !== 'provisionScope') return typeof held === 'function' ? held.bind(o) : held;
          return async (...args: Parameters<SqliteScopeHost['provisionScope']>) => {
            if (moving && when === 'before its row is there') await move();
            return o.provisionScope(...args);
          };
        } }),
        actor: staff,
        resolveVerticalForScope: async (s) => {
          seatedIn.push(s.servingRef ?? (await archiveOf(slug, s.verticalVersionId!)));
          if (moving && when === 'while it is seated') await move().catch((e: Error) => refusals.push(e.message));
          // A mover from before the rule, which looks at no child.
          if (moving && when.startsWith('behind')) {
            (host as unknown as { directory: { prepare(q: string): { run(...a: string[]): unknown } } }).directory.prepare('UPDATE scopes SET vertical_version_id = ? WHERE scope_id = ?').run(v2.id, parent);
          }
          return deployment(seatedIn.at(-1)!);
        },
      },
      { tenantId: t, parentScopeId: parent, scopeId: record, slug: `r-${record.toLowerCase()}`, name: 'Record', owner: principalId.parse(ulid()), scopeType: 'record', asker: { kind: 'pass' } },
    );
    const [one, two] = [await archiveOf(slug, v1.id), await archiveOf(slug, v2.id)];
    const made = () => host.admin.getScopeRecord(staff, t, record);
    if (when.startsWith('behind')) {
      await expect(make()).rejects.toThrow();
      expect(await made()).toMatchObject({ status: 'provisioning', verticalVersionId: v1.id });
      moving = false; // the request is run again
    }
    expect(await make()).toEqual({ ok: true, scopeId: record });
    expect(await made()).toMatchObject({ status: 'active', verticalVersionId: when === 'while it is seated' ? v1.id : v2.id });
    expect((await host.admin.getScopeRecord(staff, t, parent))!.verticalVersionId).toBe((await made())!.verticalVersionId);
    expect([seatedIn, refusals]).toEqual([
      when === 'while it is seated' ? [one] : when.startsWith('behind') ? [one, two] : [two],
      when === 'while it is seated' ? [expect.stringContaining(`the child ${record} of scope ${parent} is still being set up`)] : [],
    ]);
  });

  it('refuses a first serve while the preview, or the child that follows it, holds state the move does not carry, before anything is uploaded', async () => {
    const uploads: string[] = [];
    vi.stubGlobal('fetch', vi.fn(async (url: string, init?: { method?: string }) => {
      if (init?.method === 'PUT') uploads.push(url);
      return new Response('{}', { status: 200 });
    }));
    const holds = await push('2.0.0', ['NotesDO']);
    const plain = await push('2.0.1');
    const base = `/verticals/${encodeURIComponent(plain.verticalSlug)}`;
    for (const [name, previewOn, childOn] of [['own', holds, plain], ['child', plain, holds]] as const) {
      const preview = await born(previewOn, { kind: 'preview', slug: previewScopeSlug(plain.verticalSlug, name) });
      const child = await born(childOn, { scopeType: 'record', parentScopeId: preview });
      expect((await post(`${base}/environments`, { name })).status).toBe(201);
      uploads.length = 0;
      const served = await post(`${base}/environments/${name}/serve`, { versionId: previewOn.id }, { [BUILDER_HEADER]: t, 'content-type': 'application/json' });
      expect([served.status, served.body.detail]).toEqual([409, expect.stringMatching(new RegExp(`scope ${name === 'own' ? preview : child} was not moved.*holds state the platform cannot move.*cannot serve an environment from a new script yet`))]);
      expect(uploads).toEqual([]);
      expect([await refOf(preview), await refOf(child)]).toEqual([null, null]);
    }
  });

  it('is parted from its parent by no move that takes one scope alone: adopt-serving and a rebind refuse each of them', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response('{}', { status: 200 })));
    const one = await push('3.0.0', [], 'pair');
    const two = await push('3.0.0', [], 'pair-two');
    for (const v of [one, two]) {
      await host.admin.setVerticalServing(staff, v.verticalSlug, { ref: `${v.verticalSlug}-serving`, versionId: v.id, doClasses: ['ScopeDO'], migrationTag: 'v1' });
    }
    const parent = await born(one);
    const child = await born(one, { scopeType: 'record', parentScopeId: parent });
    for (const [s, why] of [[parent, `does not take its child scopes along (1, the first ${child})`], [child, `its parent ${parent} is not on that script`]] as const) {
      for (const [action, body] of [['adopt-serving', {}], ['rebind-vertical', { vertical: two.verticalSlug }], ['rebind-vertical', { vertical: two.verticalSlug, abandonData: true }]] as const) {
        const res = await post(`/tenants/${t}/scopes/${s}/${action}`, body);
        expect([res.status, res.body.detail]).toEqual([409, expect.stringContaining(why)]);
      }
    }
    expect([await refOf(parent), await refOf(child)]).toEqual([null, null]);
    // An archived child does not follow its parent (K-64), so it holds no move; and a child joins a parent already there.
    await host.admin.archiveScope(staff, t, child);
    expect((await post(`/tenants/${t}/scopes/${parent}/adopt-serving`, {})).status).toBe(200);
    await host.admin.unarchiveScope(staff, t, child);
    expect((await post(`/tenants/${t}/scopes/${child}/adopt-serving`, {})).status).toBe(200);
    expect(await refOf(child)).toBe(await refOf(parent));
  });
});

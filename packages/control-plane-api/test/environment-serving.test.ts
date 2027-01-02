import { createControlPlaneApi } from './setup/build-fixtures.js';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { SqliteScopeHost } from '@substrat-run/adapter-sqlite';
import { SIGN_IN_RECORDS_MOVE_ID, previewScopeSlug, ulid } from '@substrat-run/kernel';
import { platformActorId, scopeId, tenantId, type AppEnvironmentView, type ScopeDumpTable, type ScopeId } from '@substrat-run/contracts';
import { heldManifest } from './held-manifest.js';
import {
  ControlPlaneError,
  createWfpScriptDeleter,
  createWfpUploader,
  DEV_ACTOR_HEADER,
  stableDeploymentRefFor,
  UNSAFE_devPlatformActorAuth,
  type VerticalClient,
} from '../src/index.js';
import { NO_SERVICE_ACCOUNTS } from './no-service-accounts.js';
import { ScriptMissingError } from '../src/wfp.js';

/**
 * D-83, #3530 step 4: a named environment serves from a script of its own, in place. Driven through
 * the REAL uploader (Cloudflare stubbed at `fetch`), so what is asserted is what the runtime would be
 * sent, and over fake deployments that each hold their own store per scope, so what is asserted is
 * where the environment's data is after each serve: moved onto its script once, then never copied
 * again, and production's script never uploaded to.
 */
describe('an environment serving from a script of its own (D-83, #3530 step 4)', () => {
  const staff = platformActorId.parse(ulid());
  const headers = { [DEV_ACTOR_HEADER]: staff, 'content-type': 'application/json' };
  const t = tenantId.parse(ulid());
  const elsewhere = tenantId.parse(ulid());
  // A CLI session is a builder's: the owner's own tenant, and another one's.
  const BUILDER_HEADER = 'x-test-builder';
  const builders: Record<string, { actor: ReturnType<typeof platformActorId.parse>; slug: string }> = {
    [t]: { actor: platformActorId.parse(ulid()), slug: 'acme' },
    [elsewhere]: { actor: platformActorId.parse(ulid()), slug: 'elsewhere' },
  };
  const asBuilder = (tenant: string) => ({ [BUILDER_HEADER]: tenant, 'content-type': 'application/json' });
  let dir: string;
  let host: SqliteScopeHost;
  let app: ReturnType<typeof createControlPlaneApi>;
  const puts: { script: string; meta: Record<string, any> }[] = [];
  /** The scripts the namespace was asked to delete (D-83, #3530), as the runtime would be sent them. */
  const deletes: string[] = [];
  /** Scripts whose scope wipe answers 501, as one that predates the verb does (#248). */
  const stranding = new Set<string>();

  /** Each script's store, per scope: the rows a scope holds where it lives. */
  const stores = new Map<string, Map<string, ScopeDumpTable[]>>();
  const storeOf = (ref: string) => {
    if (!stores.has(ref)) stores.set(ref, new Map());
    return stores.get(ref)!;
  };
  /** Run once, as a scope is read for a move; and the loads that landed on a copy, which its marker counts. */
  let reading: (() => void) | undefined;
  const loads = new Map<string, number>();
  /** The stamp the last load left in each script's copy. */
  const stamps = new Map<string, string | null>();
  /** The scripts the runtime does not find, what the namespace lists, whether scripts can be read, and how often a marker was. */
  const notFound = new Set<string>();
  let markersRead = 0;
  let listed: () => Promise<string[]> = async () => ['another'];
  let unreadable = false;
  const unfound = new Proxy({}, {
    get: (_none, name) => name === 'then' ? undefined : async () => { throw new ControlPlaneError(502, 'app is not reachable: Worker not found.'); },
  }) as VerticalClient;
  const deployment = (ref: string): VerticalClient => notFound.has(ref) ? unfound :
    ({
      exportScope: async (sid: string) => storeOf(ref).get(sid) ?? [],
      exportScopeStamped: async (sid: string) => {
        const run = reading;
        reading = undefined;
        run?.();
        return { tables: storeOf(ref).get(sid) ?? [], loadStamp: stamps.get(`${ref} ${sid}`) ?? null, revision: String(loads.get(sid) ?? 0) };
      },
      databaseSize: async () => 1024,
      ...NO_SERVICE_ACCOUNTS,
      restoreScope: async (_t: string, sid: string, tables: ScopeDumpTable[], opts?: { loadStamp?: string; expect?: { revision: string | null } }) => {
        if (opts?.expect && opts.expect.revision !== String(loads.get(sid) ?? 0)) throw new ControlPlaneError(412, 'scope store changed since it was read; nothing was loaded');
        storeOf(ref).set(sid, tables);
        stamps.set(`${ref} ${sid}`, opts?.loadStamp ?? null);
        return { tables: tables.length };
      },
      configureInstance: async () => undefined,
      listScopeTables: async () => [],
      loadMarker: async (sid: string) => (markersRead += 1, { loadStamp: stamps.get(`${ref} ${sid}`) ?? null, revision: String(loads.get(sid) ?? 0) }),
      wipeCarriedCopy: async () => 'unfenced',
      keptCopy: async () => null,
      snapshotScope: async ({ sourceScopeId, newScopeId }: { sourceScopeId: string; newScopeId: string }) => {
        storeOf(ref).set(newScopeId, storeOf(ref).get(sourceScopeId) ?? []);
        return { tables: 1 };
      },
      deleteScope: async ({ scopeId: sid }: { scopeId: string }) => {
        if (stranding.has(ref)) throw new ControlPlaneError(501, 'deleteScope predates this script');
        storeOf(ref).delete(sid);
      },
    }) as unknown as VerticalClient;
  const rows = (...ids: string[]): ScopeDumpTable[] => [
    { name: 'books', ddl: 'CREATE TABLE books (id TEXT PRIMARY KEY)', columns: ['id'], rows: ids.map((id) => [id]) },
  ];

  const call = (path: string, init: RequestInit = {}) => app.request(path, { headers, ...init });
  const push = async (version: string, migration = 'g1', name = 'desk', own: readonly string[] = []): Promise<{ id: string; verticalSlug: string }> => {
    const fd = new FormData();
    fd.set('manifest', JSON.stringify(await heldManifest({
      version, entry: 'worker.js', compatibilityDate: '2025-01-01', doClasses: ['ScopeDO', ...own],
      bindings: [{ type: 'durable_object_namespace', name: 'SCOPE', class_name: 'ScopeDO' }, ...own.map((cls) => ({ type: 'durable_object_namespace', name: 'OWN', class_name: cls }))],
      digests: { manifest: `m-${version}`, permission: 'p1', migration },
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
    dir = mkdtempSync(join(tmpdir(), 'cp-environment-serving-'));
    host = new SqliteScopeHost({ dir });
    app = createControlPlaneApi({
      host,
      authenticate: UNSAFE_devPlatformActorAuth(),
      authenticateBuilder: (req: Request) => {
        const b = builders[req.headers.get(BUILDER_HEADER) ?? ''];
        return b ? { actor: b.actor, tenantId: tenantId.parse(req.headers.get(BUILDER_HEADER)!), tenantSlug: b.slug } : null;
      },
      deployVertical: createWfpUploader({ accountId: 'acct', namespace: 'ns', apiToken: 'tok' }),
      deleteVerticalScript: createWfpScriptDeleter({ accountId: 'acct', namespace: 'ns', apiToken: 'tok' }),
      fetchVerticalModules: async (ref: string) => {
        if (unreadable) throw new Error('the namespace does not answer');
        if (notFound.has(ref)) throw new ScriptMissingError('gone');
        return [{ name: 'worker.js', content: new TextEncoder().encode('export default {}'), contentType: 'application/javascript+module' }];
      },
      listNamespaceScripts: () => listed(),
      provisionRetryDelaysMs: [0, 0],
      resolveVerticalRef: async (ref: string) => deployment(ref),
      resolveVerticalVersion: async (slug: string, versionId: string) => deployment(await archiveOf(slug, versionId)),
      platformBaseDomains: ['global.substrat.run'],
    });
    await host.admin.createTenant(staff, { id: t, slug: 'acme', name: 'acme' });
    await host.admin.createTenant(staff, { id: elsewhere, slug: 'elsewhere', name: 'elsewhere' });
  });
  afterAll(async () => {
    await host.close();
    rmSync(dir, { recursive: true, force: true });
  });
  afterEach(() => vi.unstubAllGlobals());

  it('moves the data onto its script once, serves every later version in place, and never touches production', async () => {
    vi.stubGlobal('fetch', vi.fn(async (url: string, init?: { method?: string; body?: FormData }) => {
      if (init?.method === 'PUT' && init.body instanceof FormData) {
        const script = decodeURIComponent(url.slice(url.lastIndexOf('/scripts/') + '/scripts/'.length).split('/')[0]!);
        puts.push({ script, meta: JSON.parse(await (init.body.get('metadata') as File).text()) });
      }
      if (init?.method === 'DELETE') deletes.push(url.slice(url.lastIndexOf('/scripts/') + '/scripts/'.length));
      return new Response('{}', { status: 200 });
    }));
    const v1 = await push('1.0.0');
    const slug = v1.verticalSlug;
    const v2 = await push('1.1.0');
    const v3 = await push('1.2.0');
    const base = `/verticals/${encodeURIComponent(slug)}`;

    // The environment's preview, provisioned as a pinned preview is today, holding its data on v1's script.
    const stage: ScopeId = scopeId.parse(ulid());
    await host.provisionScope(staff, { tenantId: t, scopeId: stage, vertical: slug, kind: 'preview', slug: previewScopeSlug(slug, 'staging') });
    await host.admin.activateScope(staff, t, stage);
    await host.admin.bindScopeVersion(staff, t, stage, v1.id);
    storeOf(await archiveOf(slug, v1.id)).set(stage, rows('a', 'b'));
    expect((await call(`${base}/environments`, { method: 'POST', body: JSON.stringify({ name: 'staging' }) })).status).toBe(201);
    const serve = (versionId: string, as: Record<string, string> = asBuilder(t)) =>
      app.request(`${base}/environments/staging/serve`, { method: 'POST', headers: as, body: JSON.stringify({ versionId }) });
    const scope = async () => (await host.admin.getScopeRecord(staff, t, stage))!;
    const named = async () => ((await (await call(`${base}/environments`)).json()) as AppEnvironmentView[]).find((e) => e.name === 'staging')!;

    // Another tenant's session finds no such app (404), and nothing is uploaded; the owner's own serves.
    const pushed = puts.length;
    expect((await serve(v2.id, asBuilder(elsewhere))).status).toBe(404);
    expect(puts.length).toBe(pushed);
    // One serve at a time: while another holds the environment's lease, a serve uploads nothing.
    const held = ulid();
    const input = { tenantId: t, vertical: slug, name: 'staging' };
    expect(await host.admin.claimEnvironmentServe(staff, input, held, 60_000)).toBe(true);
    expect((await serve(v2.id)).status).toBe(409);
    expect(puts.length).toBe(pushed);
    await host.admin.releaseEnvironmentServe(staff, input, held);
    // Nor while its preview is back at an earlier point and staff have not ended that (K-87).
    const at = { id: 'p1', takenAt: new Date().toISOString() };
    const back = { change: 'rewind' as const, tenantId: t, scopeId: stage, operationId: ulid(), point: at, undo: at, note: '' };
    await host.admin.recordIssuerRewind(staff, { ...back, phase: 'intent' });
    const closed = await serve(v2.id);
    expect(closed.status).toBe(409);
    expect(await closed.text()).toContain('nothing was moved');
    expect(puts.length).toBe(pushed);
    await host.admin.recordIssuerRewind(staff, { ...back, phase: 'refused', error: 'it did not go back' });

    // The first serve: a fresh script with its full class set, and the data moved onto it once.
    const first = await serve(v2.id);
    expect(first.status, await first.clone().text()).toBe(200);
    const ref = (await named()).serving!.ref;
    expect(ref).toMatch(new RegExp(`^${stableDeploymentRefFor(slug)}_e[0-9a-z]{26}$`));
    expect(puts.slice(pushed).map((p) => p.script)).toEqual([ref]);
    expect(puts.at(-1)!.meta['migrations']).toEqual({ new_tag: 'v1', new_sqlite_classes: ['ScopeDO'] });
    expect(puts.at(-1)!.meta).not.toHaveProperty('keep_bindings');
    expect(await scope()).toMatchObject({ servingRef: ref, verticalVersionId: v2.id, expiresAt: null });
    expect(storeOf(ref).get(stage)).toEqual(rows('a', 'b'));
    expect(await named()).toMatchObject({ versionId: v2.id, serving: { ref, versionId: v2.id, doClasses: ['ScopeDO'], migrationTag: 'v1' } });
    expect(((await first.json()) as { notes: string[] }).notes[0]).toContain('now serves from a script of its own');

    // A later serve, through the preview route CI already calls: in place, and nothing copied.
    storeOf(ref).set(stage, rows('a', 'b', 'c'));
    const again = await call(`${base}/previews`, { method: 'POST', body: JSON.stringify({ tag: 'staging', versionId: v3.id, empty: true }) });
    expect(again.status, await again.clone().text()).toBe(200);
    expect(puts.at(-1)).toMatchObject({ script: ref, meta: { keep_bindings: ['secret_text', 'secret_key'] } });
    expect(puts.at(-1)!.meta).not.toHaveProperty('migrations');
    expect(await scope()).toMatchObject({ servingRef: ref, verticalVersionId: v3.id, expiresAt: null });
    expect(storeOf(ref).get(stage)).toEqual(rows('a', 'b', 'c'));
    expect(storeOf(await archiveOf(slug, v3.id)).has(stage)).toBe(false);
    expect((await named()).serving).toMatchObject({ ref, versionId: v3.id });
    // A private app's environment serves a newer major in place on its one script (D-83 with K-65).
    const v9 = await push('9.0.0');
    expect((await serve(v9.id)).status).toBe(200);
    expect(puts.at(-1)!.script).toBe(ref);
    expect(await named()).toMatchObject({ serving: { ref, versionId: v9.id }, earlierMajors: [] });

    // Production's script was never uploaded to, and its channel never moved.
    expect(puts.map((p) => p.script)).not.toContain(stableDeploymentRefFor(slug));
    expect(await host.admin.verticalServing(staff, slug)).toBeNull();

    // An environment on its own script is not forked afresh, and its name goes only with its data.
    const refresh = await call(`${base}/previews`, { method: 'POST', body: JSON.stringify({ tag: 'staging', versionId: v3.id, empty: true, refresh: true }) });
    expect(refresh.status).toBe(409);
    expect((await call(`${base}/environments/staging`, { method: 'DELETE' })).status).toBe(409);
    // D-83 (#3530): a serve in progress holds the lease, so nothing is reaped or deleted under it.
    expect(await host.admin.claimEnvironmentServe(staff, input, held, 60_000)).toBe(true);
    expect((await call(`${base}/environments/staging?deleteData=true`, { method: 'DELETE' })).status).toBe(409);
    expect(storeOf(ref).get(stage)).toEqual(rows('a', 'b', 'c'));
    await host.admin.releaseEnvironmentServe(staff, input, held);
    // Sign-in records a removed scope left on the script go with it.
    const removed = scopeId.parse(ulid());
    await host.provisionScope(staff, { tenantId: t, scopeId: removed, vertical: slug });
    await host.admin.archiveScope(staff, t, removed);
    await host.admin.reapScope(staff, t, removed, { force: true });
    await host.admin.settleScopeScriptCopy(staff, t, removed, ref, SIGN_IN_RECORDS_MOVE_ID, 'eligible');
    const deleted = await call(`${base}/environments/staging?deleteData=true`, { method: 'DELETE' });
    expect(await deleted.json()).toMatchObject({ removed: true, deleted: stage, scriptDeleted: ref });
    expect(storeOf(ref).has(stage)).toBe(false);
    expect(await host.admin.getScopeRecord(staff, t, stage)).toBeUndefined();
    // Its own script, once, with its classes: never production's, never a version's archive script.
    expect(deletes).toEqual([`${ref}?force=true`]);
    expect(await host.admin.listScopeScriptCopies(staff, { tenantId: t, scopeId: removed })).toMatchObject([{ state: 'done' }]);
  });

  it('refuses a move whose script changed while the data was read, routes nothing, and the next serve moves it', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response('{}', { status: 200 })));
    const v1 = await push('4.5.0');
    const slug = v1.verticalSlug;
    const base = `/verticals/${encodeURIComponent(slug)}`;
    const late: ScopeId = scopeId.parse(ulid());
    await host.provisionScope(staff, { tenantId: t, scopeId: late, vertical: slug, kind: 'preview', slug: previewScopeSlug(slug, 'late') });
    await host.admin.activateScope(staff, t, late);
    await host.admin.bindScopeVersion(staff, t, late, v1.id);
    storeOf(await archiveOf(slug, v1.id)).set(late, rows('a'));
    expect((await call(`${base}/environments`, { method: 'POST', body: JSON.stringify({ name: 'late' }) })).status).toBe(201);
    const serve = () => app.request(`${base}/environments/late/serve`, { method: 'POST', headers: asBuilder(t), body: JSON.stringify({ versionId: v1.id }) });

    reading = () => void loads.set(late, 1);
    const refused = await serve();
    expect(refused.status, await refused.clone().text()).toBe(412);
    expect(await refused.json()).toMatchObject({ detail: expect.stringContaining('changed while its data was being moved') });
    expect((await host.admin.getScopeRecord(staff, t, late))!.servingRef ?? null).toBeNull();

    expect((await serve()).status).toBe(200);
    expect(storeOf((await host.admin.getScopeRecord(staff, t, late))!.servingRef!).get(late)).toEqual(rows('a'));
  });

  it('keeps the script when the reap leaves storage stranded on it, and still takes the name off (D-83, #3530)', async () => {
    vi.stubGlobal('fetch', vi.fn(async (url: string, init?: { method?: string }) => {
      if (init?.method === 'DELETE') deletes.push(url);
      return new Response('{}', { status: 200 });
    }));
    const v1 = await push('4.0.0');
    const slug = v1.verticalSlug;
    const base = `/verticals/${encodeURIComponent(slug)}`;
    const demo: ScopeId = scopeId.parse(ulid());
    await host.provisionScope(staff, { tenantId: t, scopeId: demo, vertical: slug, kind: 'preview', slug: previewScopeSlug(slug, 'demo') });
    await host.admin.activateScope(staff, t, demo);
    await host.admin.bindScopeVersion(staff, t, demo, v1.id);
    expect((await call(`${base}/environments`, { method: 'POST', body: JSON.stringify({ name: 'demo' }) })).status).toBe(201);
    const served = await app.request(`${base}/environments/demo/serve`, { method: 'POST', headers: asBuilder(t), body: JSON.stringify({ versionId: v1.id }) });
    expect(served.status, await served.clone().text()).toBe(200);
    const ref = (await host.admin.getScopeRecord(staff, t, demo))!.servingRef!;
    stranding.add(ref);
    const before = deletes.length;

    const res = await call(`${base}/environments/demo?deleteData=true`, { method: 'DELETE' });
    expect(await res.json()).toMatchObject({ removed: true, deleted: demo, storageStranded: true, scriptKept: expect.stringContaining('stranded') });
    expect(deletes.length).toBe(before);
  });

  it('refuses a serve that changes migrations against what the environment serves until it is acknowledged there (#3638)', async () => {
    vi.stubGlobal('fetch', vi.fn(async (url: string, init?: { method?: string; body?: FormData }) => {
      if (init?.method === 'PUT' && init.body instanceof FormData) puts.push({ script: url, meta: {} });
      return new Response('{}', { status: 200 });
    }));
    const since = new Date(Date.now() - 1_000).toISOString();
    const v1 = await push('2.0.0');
    const slug = v1.verticalSlug;
    const v2 = await push('2.1.0', 'g2');
    const base = `/verticals/${encodeURIComponent(slug)}`;
    const qa: ScopeId = scopeId.parse(ulid());
    await host.provisionScope(staff, { tenantId: t, scopeId: qa, vertical: slug, kind: 'preview', slug: previewScopeSlug(slug, 'qa') });
    await host.admin.activateScope(staff, t, qa);
    await host.admin.bindScopeVersion(staff, t, qa, v1.id);
    storeOf(await archiveOf(slug, v1.id)).set(qa, rows('a'));
    expect((await call(`${base}/environments`, { method: 'POST', body: JSON.stringify({ name: 'qa' }) })).status).toBe(201);
    const serve = (acknowledge?: Record<string, unknown>) => app.request(`${base}/environments/qa/serve`, {
      method: 'POST', headers: asBuilder(t), body: JSON.stringify({ versionId: v2.id, ...(acknowledge ? { acknowledge } : {}) }),
    });

    // Judged against v1, which the environment's preview serves before its first serve, and refused before any upload.
    const pushed = puts.length;
    const refused = await serve();
    expect(refused.status).toBe(409);
    expect(await refused.json()).toMatchObject({ reason: 'environment_checkpoint', environment: 'qa', base: v1.id, checkpoints: ['migrations'] });
    // A bare flag answers no review (#2333), so it is refused too.
    const unbound = await serve({ migrationChange: true });
    expect(unbound.status).toBe(412);
    expect(await unbound.json()).toMatchObject({ reason: 'promote_review_unbound' });
    expect(puts.length).toBe(pushed);
    expect((await host.admin.getScopeRecord(staff, t, qa))!.verticalVersionId).toBe(v1.id);

    // The review read against the environment's own version is the one it answers.
    const { review } = (await (await call(`${base}/versions/${v2.id}/migrations?base=${v1.id}`)).json()) as { review: unknown };
    const served = await serve({ migrationChange: true, review });
    expect(served.status, await served.clone().text()).toBe(200);
    expect((await host.admin.getScopeRecord(staff, t, qa))!.verticalVersionId).toBe(v2.id);
    const rows_ = (await host.admin.auditLog(staff, { action: ['setEnvironmentServing'], since })).filter((r) => r.scopeId === qa);
    expect(rows_.map((r) => r.after)).toEqual([expect.objectContaining({ versionId: v2.id, acknowledged: { migrationChange: true, review } })]);
  });

  it('judges a push carried onto an environment that has no script of its own against its preview\'s version, before any copy (#3638)', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response('{}', { status: 200 })));
    const since = new Date(Date.now() - 1_000).toISOString();
    const v1 = await push('3.0.0');
    const slug = v1.verticalSlug;
    const v2 = await push('3.1.0', 'g3');
    const base = `/verticals/${encodeURIComponent(slug)}`;
    const uat: ScopeId = scopeId.parse(ulid());
    await host.provisionScope(staff, { tenantId: t, scopeId: uat, vertical: slug, kind: 'preview', slug: previewScopeSlug(slug, 'uat') });
    await host.admin.activateScope(staff, t, uat);
    await host.admin.bindScopeVersion(staff, t, uat, v1.id);
    storeOf(await archiveOf(slug, v1.id)).set(uat, rows('a'));
    expect((await call(`${base}/environments`, { method: 'POST', body: JSON.stringify({ name: 'uat' }) })).status).toBe(201);
    const create = (tag: string, acknowledge?: Record<string, unknown>) => call(`${base}/previews`, {
      // `empty`: this fixture has no install to fork, and a push onto an existing preview reads it not.
      method: 'POST', body: JSON.stringify({ tag, versionId: v2.id, empty: true, ...(acknowledge ? { acknowledge } : {}) }),
    });

    // Refused against v1, the version its preview serves, before its data is copied onto v2's script.
    const refused = await create('uat');
    expect(refused.status).toBe(409);
    expect(await refused.json()).toMatchObject({ reason: 'environment_checkpoint', environment: 'uat', base: v1.id, checkpoints: ['migrations'] });
    expect(storeOf(await archiveOf(slug, v2.id)).has(uat)).toBe(false);
    expect((await host.admin.getScopeRecord(staff, t, uat))!.verticalVersionId).toBe(v1.id);
    // An ordinary preview has no checkpoints, so an acknowledgement for one answers nothing.
    expect((await create('pr-9', { migrationChange: true })).status).toBe(400);

    // The review read against the preview's version is the one it answers; the push is then carried as before.
    const { review } = (await (await call(`${base}/versions/${v2.id}/migrations?base=${v1.id}`)).json()) as { review: unknown };
    const carried = await create('uat', { migrationChange: true, review });
    expect(carried.status, await carried.clone().text()).toBe(200);
    expect((await host.admin.getScopeRecord(staff, t, uat))!.verticalVersionId).toBe(v2.id);
    expect(storeOf(await archiveOf(slug, v2.id)).get(uat)).toEqual(rows('a'));
    expect(((await (await call(`${base}/environments`)).json()) as AppEnvironmentView[]).find((e) => e.name === 'uat')?.serving).toBeNull();
    const bound = (await host.admin.auditLog(staff, { action: ['bindScopeVersion'], since })).filter((r) => r.scopeId === uat && (r.after as { versionId?: string }).versionId === v2.id);
    expect(bound.map((r) => r.after)).toEqual([expect.objectContaining({ versionId: v2.id, acknowledged: { migrationChange: true, review } })]);
  });

  it('serves a listed app\'s newer major from a fresh script, keeps the one it left while a living scope was moved from it, and deletes one nothing names (D-83 with K-65)', async () => {
    let deleteFails = false;
    vi.stubGlobal('fetch', vi.fn(async (url: string, init?: { method?: string; body?: FormData }) => {
      if (init?.method === 'PUT' && init.body instanceof FormData) {
        const script = decodeURIComponent(url.slice(url.lastIndexOf('/scripts/') + '/scripts/'.length).split('/')[0]!);
        puts.push({ script, meta: JSON.parse(await (init.body.get('metadata') as File).text()) });
      }
      if (init?.method === 'DELETE') {
        if (deleteFails) return new Response('upstream unavailable', { status: 500 });
        deletes.push(url.slice(url.lastIndexOf('/scripts/') + '/scripts/'.length));
      }
      return new Response('{}', { status: 200 });
    }));
    const v5 = await push('5.0.0');
    const slug = v5.verticalSlug;
    await host.admin.setVerticalListed(staff, slug, true);
    const [v6, v61, v62, v63] = [await push('6.0.0'), await push('6.1.0'), await push('6.2.0'), await push('6.3.0')];
    const base = `/verticals/${encodeURIComponent(slug)}`;
    const env: ScopeId = scopeId.parse(ulid());
    await host.provisionScope(staff, { tenantId: t, scopeId: env, vertical: slug, kind: 'preview', slug: previewScopeSlug(slug, 'major') });
    await host.admin.activateScope(staff, t, env);
    await host.admin.bindScopeVersion(staff, t, env, v5.id);
    storeOf(await archiveOf(slug, v5.id)).set(env, rows('a'));
    expect((await call(`${base}/environments`, { method: 'POST', body: JSON.stringify({ name: 'major' }) })).status).toBe(201);
    const serve = async (versionId: string) => {
      const res = await app.request(`${base}/environments/major/serve`, { method: 'POST', headers: asBuilder(t), body: JSON.stringify({ versionId }) });
      expect(res.status, await res.clone().text()).toBe(200);
    };
    const named = async () => ((await (await call(`${base}/environments`)).json()) as AppEnvironmentView[]).find((e) => e.name === 'major')!;
    await serve(v5.id);
    const ref5 = (await named()).serving!.ref;

    // Major 6: a fresh script with its full class set, the data moved there once, and the script left kept.
    await serve(v6.id);
    const ref6 = (await named()).serving!.ref;
    expect(ref6).not.toBe(ref5);
    expect(puts.at(-1)).toMatchObject({ script: ref6, meta: { migrations: { new_tag: 'v1', new_sqlite_classes: ['ScopeDO'] } } });
    expect(await host.admin.getScopeRecord(staff, t, env)).toMatchObject({ servingRef: ref6, verticalVersionId: v6.id });
    expect(storeOf(ref6).get(env)).toEqual(rows('a'));
    expect((await named()).earlierMajors).toEqual([expect.objectContaining({ major: 5, ref: ref5, versionId: v5.id })]);
    // Its rollback point: a snapshot on the script it left, which holds that script while it lives.
    const snapshot = (await host.admin.listScopes(staff, { tenantId: t, vertical: slug })).find((x) => x.forkedFrom === env)!;
    expect(storeOf(ref5).get(snapshot.id)).toEqual(rows('a'));
    await serve(v61.id);
    expect(puts.at(-1)!.script).toBe(ref6);
    expect(deletes).not.toContain(`${ref5}?force=true`);
    // The environment is not deleted while it holds one: nothing is reaped.
    expect((await call(`${base}/environments/major?deleteData=true`, { method: 'DELETE' })).status).toBe(409);
    expect(storeOf(ref6).get(env)).toEqual(rows('a'));

    // The rollback point goes, and the move's copy on it is swept.
    expect((await call(`/tenants/${t}/scopes/${snapshot.id}`, { method: 'DELETE' })).status).toBe(200);
    for (const copy of await host.admin.listScopeScriptCopies(staff, { tenantId: t, scopeId: env })) {
      if (copy.scriptRef === ref5 && copy.state !== 'done') await host.admin.settleScopeScriptCopy(staff, t, env, ref5, copy.moveId, 'done');
    }
    // Not while the scope that was moved from it lives, whatever the ledger says of its copy there.
    await serve(v62.id);
    expect(await host.admin.getScopeRecord(staff, t, env)).toMatchObject({ servingRef: ref6, verticalVersionId: v62.id });
    expect(deletes.filter((d) => d.startsWith(ref5))).toEqual([]);
    expect((await named()).earlierMajors).toEqual([expect.objectContaining({ ref: ref5 })]);
    // A script the ledger names for no living scope goes. No flow drops an entry, so the test does.
    const directory = (host as unknown as { directory: { prepare(q: string): { run(...a: unknown[]): unknown } } }).directory;
    directory.prepare('DELETE FROM scope_script_copies WHERE scope_id = ? AND script_ref = ?').run(env, ref5);
    // One that is another app's by now is in no list of this app's scopes: the scripts are asked for by name.
    const away = (scriptRef: string) => {
      const at = { tenantId: t, scopeId: scopeId.parse(ulid()) };
      return { copies: [{ ...at, scriptRef, state: 'done' as const }], scopes: [{ id: at.scopeId, tenantId: t, status: 'active' as const, servingRef: 'elsewhere', vertical: 'other' }], environmentRefs: [] };
    };
    const holds = vi.spyOn(host.admin, 'scriptHolds').mockImplementation(async (_actor, input) => away(input.refs.find((r) => r === ref5) ?? 'none'));
    await serve(v62.id);
    expect((await named()).earlierMajors).toEqual([expect.objectContaining({ ref: ref5 })]);
    expect((await call(`${base}/environments/major?deleteData=true`, { method: 'DELETE' })).status).toBe(409);
    expect(await host.admin.getScopeRecord(staff, t, env)).toMatchObject({ status: 'active' });
    holds.mockRestore();
    // A delete the namespace fails never fails the serve (the review on #4036): served, and the script kept for the next one.
    deleteFails = true;
    await serve(v62.id);
    expect(await host.admin.getScopeRecord(staff, t, env)).toMatchObject({ servingRef: ref6, verticalVersionId: v62.id });
    expect((await named()).earlierMajors).toEqual([expect.objectContaining({ ref: ref5 })]);
    deleteFails = false;
    await serve(v63.id);
    expect(deletes.filter((d) => d.startsWith(ref5))).toEqual([`${ref5}?force=true`]);
    expect((await named()).earlierMajors).toEqual([]);
    expect(deletes).not.toContain(`${ref6}?force=true`);

    // Asked again after the reap: a scope moved off the script meanwhile keeps it, and the name still goes.
    vi.spyOn(host.admin, 'scriptHolds').mockResolvedValueOnce({ copies: [], scopes: [], environmentRefs: [] })
      .mockImplementationOnce(async (_actor, input) => away(input.refs.find((r) => r === ref6) ?? 'none'));
    const gone = await call(`${base}/environments/major?deleteData=true`, { method: 'DELETE' });
    expect([gone.status, await gone.json()]).toEqual([200, expect.objectContaining({ removed: true, scriptKept: expect.stringContaining('was moved from it') })]);
    expect(deletes).not.toContain(`${ref6}?force=true`);
    vi.restoreAllMocks();
  });

  it('serves a newer major to an environment whose script was given a class an earlier version declared, and names it', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response('{}', { status: 200 })));
    const v1 = await push('1.0.0', 'g1', 'ledger');
    const slug = v1.verticalSlug;
    await host.admin.setVerticalListed(staff, slug, true);
    const [v11, v12, v2] = [await push('1.1.0', 'g1', 'ledger', ['NotesDO']), await push('1.2.0', 'g1', 'ledger'), await push('2.0.0', 'g1', 'ledger')];
    const base = `/verticals/${encodeURIComponent(slug)}`;
    const env: ScopeId = scopeId.parse(ulid());
    await host.provisionScope(staff, { tenantId: t, scopeId: env, vertical: slug, kind: 'preview', slug: previewScopeSlug(slug, 'next') });
    await host.admin.activateScope(staff, t, env);
    await host.admin.bindScopeVersion(staff, t, env, v1.id);
    storeOf(await archiveOf(slug, v1.id)).set(env, rows('a'));
    expect((await call(`${base}/environments`, { method: 'POST', body: JSON.stringify({ name: 'next' }) })).status).toBe(201);
    /** Served over `from`, whose classes it changes, under the review of that change. */
    const serve = async (versionId: string, from?: string) => {
      const review = from && ((await (await call(`${base}/versions/${versionId}/migrations?base=${from}`)).json()) as { review: unknown }).review;
      const res = await app.request(`${base}/environments/next/serve`, {
        method: 'POST', headers: asBuilder(t), body: JSON.stringify({ versionId, ...(review ? { acknowledge: { migrationChange: true, review } } : {}) }),
      });
      expect(res.status, await res.clone().text()).toBe(200);
      return (await res.json()) as Record<string, unknown>;
    };
    // 1.1.0 gives its script the class and 1.2.0 declares it no longer: served in place, so nothing is left.
    await serve(v1.id);
    await serve(v11.id, v1.id);
    expect(await serve(v12.id, v11.id)).not.toHaveProperty('classesLeft');
    const script = (await host.admin.getScopeRecord(staff, t, env))!.servingRef!;
    const next = await serve(v2.id);
    expect(next).toMatchObject({ classesLeft: { vertical: slug, script, classes: ['NotesDO'] } });
    expect(next.notes).toContain(`Left behind: what NotesDO holds, which an earlier version declared, stays on the script it left (${script}).`);
    expect(await host.admin.getScopeRecord(staff, t, env)).toMatchObject({ verticalVersionId: v2.id });
  });

  describe('a version whose script the namespace no longer has', () => {
    const PUSH_AGAIN = /its script is gone; .*Push the app again as a new version/;
    let slug: string;
    let base: string;
    let v1: string;
    let v2: string;
    /** An install or a preview, bound to 1.0.0 and up, unless it has no script yet: it is still provisioning then. */
    const install = async (opts: { tag?: string; bound?: boolean } = {}): Promise<ScopeId> => {
      const id = scopeId.parse(ulid());
      await host.provisionScope(staff, { tenantId: t, scopeId: id, vertical: slug, ...(opts.tag ? { kind: 'preview' as const, slug: previewScopeSlug(slug, opts.tag) } : {}) });
      if (opts.bound !== false) {
        await host.admin.activateScope(staff, t, id);
        await host.admin.bindScopeVersion(staff, t, id, v1);
        storeOf(await archiveOf(slug, v1)).set(id, rows('a'));
      }
      return id;
    };
    const bind = (id: ScopeId) => call(`/tenants/${t}/scopes/${id}/version`, { method: 'POST', body: JSON.stringify({ versionId: v2 }) });
    const boundTo = async (id: ScopeId) => (await host.admin.getScopeRecord(staff, t, id))!.verticalVersionId;

    beforeAll(async () => {
      vi.stubGlobal('fetch', vi.fn(async () => new Response('{}', { status: 200 })));
      const first = await push('1.0.0', 'g1', 'shelf');
      slug = first.verticalSlug;
      base = `/verticals/${encodeURIComponent(slug)}`;
      v1 = first.id;
      v2 = (await push('1.1.0', 'g1', 'shelf')).id;
      notFound.add(await archiveOf(slug, v2));
      vi.unstubAllGlobals();
    });
    afterEach(() => { listed = async () => ['another']; unreadable = false; });

    it.each([['no script yet', false], ['data on another script', true]])('a bind of an install with %s is refused, and says to push again', async (_, bound) => {
      const id = await install({ bound });
      const res = await bind(id);
      expect([res.status, await res.text()]).toEqual([409, expect.stringMatching(PUSH_AGAIN)]);
      expect(await boundTo(id)).toBe(bound ? v1 : null);
      expect(await host.admin.listScopeScriptCopies(staff, { tenantId: t, scopeId: id })).toEqual([]);
    });

    it.each([
      ['still lists it, as it does one just pushed', async () => ['another', await archiveOf(slug, v2)]],
      ['cannot be read', async () => { throw new Error('the list cannot be read'); }],
    ])('a bind that moves no data goes on where the namespace %s', async (_, list) => {
      listed = list;
      const id = await install({ bound: false });
      expect((await bind(id)).status).toBe(200);
      expect(await boundTo(id)).toBe(v2);
    });

    it.each([
      ['an install pinned to a serving script is bound to it, and keeps running there', undefined, 200],
      ['a preview pinned to a serving script is not, since its bind takes the pin off', 'pr-pinned', 409],
    ])('%s', async (_, tag, status) => {
      const id = await install({ tag });
      await host.admin.setScopeServingRef(staff, t, id, 'shelf-serving');
      const res = await bind(id);
      expect([res.status, await res.text()]).toEqual([status, status === 409 ? expect.stringMatching(PUSH_AGAIN) : expect.any(String)]);
      expect(await host.admin.getScopeRecord(staff, t, id)).toMatchObject({ verticalVersionId: status === 409 ? v1 : v2, servingRef: 'shelf-serving' });
    });

    it('a bind onto a script that is there asks it once, and never reads the list', async () => {
      const id = await install({ bound: false });
      const list = vi.fn(async () => ['another']);
      listed = list;
      const was = markersRead;
      const res = await call(`/tenants/${t}/scopes/${id}/version`, { method: 'POST', body: JSON.stringify({ versionId: v1 }) });
      expect([res.status, list.mock.calls.length, markersRead - was]).toEqual([200, 0, 1]);
    });

    it('an environment is not served from it, nor from one that cannot be read, and nothing is uploaded', async () => {
      const stage = await install({ tag: 'shelf-stage' });
      expect((await call(`${base}/environments`, { method: 'POST', body: JSON.stringify({ name: 'shelf-stage' }) })).status).toBe(201);
      const put = vi.fn(async () => new Response('{}', { status: 200 }));
      vi.stubGlobal('fetch', put);
      const serve = () => app.request(`${base}/environments/shelf-stage/serve`, { method: 'POST', headers: asBuilder(t), body: JSON.stringify({ versionId: v2 }) });
      const gone = await serve();
      expect([gone.status, await gone.text()]).toEqual([409, expect.stringMatching(PUSH_AGAIN)]);
      unreadable = true;
      const silent = await serve();
      expect([silent.status, await silent.text()]).toEqual([503, expect.stringContaining('Try again')]);
      expect(put).not.toHaveBeenCalled();
      expect(await boundTo(stage)).toBe(v1);
    });

    it('a preview is not made on it, and says to push again', async () => {
      const res = await call(`${base}/previews`, { method: 'POST', body: JSON.stringify({ tag: 'pr-1', versionId: v2, empty: true }) });
      expect([res.status, await res.text()]).toEqual([409, expect.stringMatching(PUSH_AGAIN)]);
    });
  });

  it('refuses a serve for a name that is no environment, before anything is uploaded', async () => {
    const pushed = puts.length;
    const res = await call('/verticals/desk/environments/nowhere/serve', { method: 'POST', body: JSON.stringify({ versionId: ulid() }) });
    expect(res.status).toBe(404);
    expect(puts.length).toBe(pushed);
  });
});

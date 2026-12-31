import { createControlPlaneApi } from './setup/build-fixtures.js';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { SqliteScopeHost } from '@substrat-run/adapter-sqlite';
import { previewScopeSlug, ulid } from '@substrat-run/kernel';
import { KERNEL_SCOPE_MARK, PLATFORM_BROKER_SWEEP_HANDOFF_MARK, PLATFORM_DELIVERY_BROKER_KEY, platformActorId, scopeId, tenantId, type ScopeDumpTable, type ScopeId } from '@substrat-run/contracts';
import { heldManifest } from './held-manifest.js';
import { createWfpUploader, DEV_ACTOR_HEADER, UNSAFE_devPlatformActorAuth, type VerticalClient } from '../src/index.js';
import { NO_SERVICE_ACCOUNTS } from './no-service-accounts.js';

/**
 * K-74: a version with no kernel scope is judged where it comes into use, BEFORE its code is uploaded or a channel moves. Driven
 * through the real routes and the real uploader (Cloudflare stubbed at `fetch`), so "nothing was uploaded" is read off the script
 * PUTs the runtime would have been sent, and where a scope's data is off the fake deployments' stores.
 */
describe('a version with no kernel scope, served over an install that runs a kernel scope (K-74)', () => {
  const staff = platformActorId.parse(ulid());
  const headers = { [DEV_ACTOR_HEADER]: staff, 'content-type': 'application/json' };
  const t = tenantId.parse(ulid());
  const BUILDER_HEADER = 'x-test-builder';
  const builder = { actor: platformActorId.parse(ulid()), slug: 'acme' };
  const asBuilder = { [BUILDER_HEADER]: t, 'content-type': 'application/json' };
  const broker = `globalThis[Symbol.for("${PLATFORM_DELIVERY_BROKER_KEY}")] ??= () => null;`;
  const BODIES = {
    free: 'export default { fetch() {} }',
    kernel: `${broker} class S { init() { this.sql.exec("${KERNEL_SCOPE_MARK} (id TEXT)"); } async ${PLATFORM_BROKER_SWEEP_HANDOFF_MARK}() {} } export default {}`,
  };
  let dir: string;
  let host: SqliteScopeHost;
  let app: ReturnType<typeof createControlPlaneApi>;
  const puts: string[] = [];
  let slug = 'desk';
  const bodyOfRef = new Map<string, string>();
  const stores = new Map<string, Map<string, ScopeDumpTable[]>>();
  const storeOf = (ref: string) => {
    if (!stores.has(ref)) stores.set(ref, new Map());
    return stores.get(ref)!;
  };
  const deployment = (ref: string): VerticalClient =>
    ({
      exportScope: async (sid: string) => storeOf(ref).get(sid) ?? [],
      exportScopeStamped: async (sid: string) => ({ tables: storeOf(ref).get(sid) ?? [], loadStamp: null, revision: null }),
      databaseSize: async () => 1024,
      ...NO_SERVICE_ACCOUNTS,
      restoreScope: async (_t: string, sid: string, tables: ScopeDumpTable[]) => {
        storeOf(ref).set(sid, tables);
        return { tables: tables.length };
      },
      configureInstance: async () => undefined,
      listScopeTables: async () => [],
      loadMarker: async () => 'unfenced',
      wipeCarriedCopy: async () => 'unfenced',
      keptCopy: async () => null,
    }) as unknown as VerticalClient;
  const archiveOf = async (slug: string, id: string) => (await host.admin.getVersion(staff, id, slug))!.deploymentRef!;

  const push = async (version: string, kind: keyof typeof BODIES, name = 'desk'): Promise<string> => {
    const fd = new FormData();
    fd.set('manifest', JSON.stringify(await heldManifest({
      version, entry: 'worker.js', compatibilityDate: '2025-01-01', doClasses: ['ScopeDO'],
      bindings: [{ type: 'durable_object_namespace', name: 'SCOPE', class_name: 'ScopeDO' }],
      digests: { manifest: `m-${version}`, permission: 'p1', migration: 'g1' },
      registry: { permissions: [], roles: [], entityGrants: [] },
    })));
    fd.set('tenant', 'acme');
    fd.set('worker.js', new Blob([BODIES[kind]], { type: 'application/javascript+module' }), 'worker.js');
    const res = await app.request(`/verticals/${name}/deploy`, { method: 'POST', headers: { [DEV_ACTOR_HEADER]: staff }, body: fd });
    expect(res.status, await res.clone().text()).toBe(201);
    const v = (await res.json()) as { id: string; verticalSlug: string };
    slug = v.verticalSlug;
    bodyOfRef.set(await archiveOf(slug, v.id), BODIES[kind]);
    return v.id;
  };

  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), 'cp-kernel-free-serve-'));
    host = new SqliteScopeHost({ dir });
    app = createControlPlaneApi({
      host,
      authenticate: UNSAFE_devPlatformActorAuth(),
      authenticateBuilder: (req: Request) => (req.headers.get(BUILDER_HEADER) === t ? { actor: builder.actor, tenantId: t, tenantSlug: builder.slug } : null),
      deployVertical: createWfpUploader({ accountId: 'acct', namespace: 'ns', apiToken: 'tok' }),
      brokerHandOffRequired: true,
      fetchVerticalModules: async (ref: string) => [
        { name: 'worker.js', content: new TextEncoder().encode(bodyOfRef.get(ref) ?? BODIES.free), contentType: 'application/javascript+module' },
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

  it('is refused by an environment serve and by adopt-serving, with nothing uploaded and no data moved', async () => {
    vi.stubGlobal('fetch', vi.fn(async (url: string, init?: { method?: string; body?: unknown }) => {
      if (init?.method === 'PUT' && init.body instanceof FormData) puts.push(decodeURIComponent(String(url).split('/scripts/')[1] ?? ''));
      return new Response('{}', { status: 200 });
    }));
    // Nothing is installed yet, so a version with no kernel scope is accepted and served; a kernel version follows.
    const free = await push('1.0.0', 'free');
    const kernel = await push('1.1.0', 'kernel');
    const promoted = await app.request(`/verticals/${encodeURIComponent(slug)}/channels/prod/promote`, { method: 'POST', headers, body: JSON.stringify({ versionId: free }) });
    expect(promoted.status, await promoted.clone().text()).toBe(200);

    // An environment's preview, and an install on its own script: both run the kernel version and hold data.
    const stage: ScopeId = scopeId.parse(ulid());
    await host.provisionScope(staff, { tenantId: t, scopeId: stage, vertical: slug, kind: 'preview', slug: previewScopeSlug(slug, 'staging') });
    await host.admin.activateScope(staff, t, stage);
    await host.admin.bindScopeVersion(staff, t, stage, kernel);
    const install: ScopeId = scopeId.parse(ulid());
    await host.provisionScope(staff, { tenantId: t, scopeId: install, vertical: slug });
    await host.admin.activateScope(staff, t, install);
    await host.admin.bindScopeVersion(staff, t, install, kernel);
    // A scope provisioned before the app was served runs on its own script, which is what adopt-serving moves.
    await host.admin.setScopeServingRef(staff, t, install, null);
    const rows: ScopeDumpTable[] = [{ name: 'books', ddl: 'CREATE TABLE books (id TEXT PRIMARY KEY)', columns: ['id'], rows: [['a']] }];
    storeOf(await archiveOf(slug, kernel)).set(stage, rows);
    storeOf(await archiveOf(slug, kernel)).set(install, rows);
    expect((await app.request(`/verticals/${encodeURIComponent(slug)}/environments`, { method: 'POST', headers, body: JSON.stringify({ name: 'staging' }) })).status).toBe(201);

    const uploads = puts.length;
    const served = await app.request(`/verticals/${encodeURIComponent(slug)}/environments/staging/serve`, { method: 'POST', headers: asBuilder, body: JSON.stringify({ versionId: free }) });
    expect(served.status).toBe(422);
    expect(((await served.json()) as { detail: string }).detail).toMatch(/no kernel scope, but installs of this app may run one.*Nothing was uploaded/);
    const adopted = await app.request(`/tenants/${t}/scopes/${install}/adopt-serving`, { method: 'POST', headers, body: '{}' });
    expect(adopted.status, await adopted.clone().text()).toBe(422);
    expect(((await adopted.json()) as { detail: string }).detail).toMatch(/no kernel scope, but installs of this app may run one.*Nothing was uploaded/);
    // Nothing was uploaded, the scopes still run the kernel version, and the install's data did not move onto the serving script.
    expect(puts.length).toBe(uploads);
    expect((await host.admin.getScopeRecord(staff, t, stage))!.verticalVersionId).toBe(kernel);
    expect((await host.admin.getScopeRecord(staff, t, install))!.verticalVersionId).toBe(kernel);
    const serving = (await host.admin.verticalServing(staff, slug))!;
    expect(storeOf(serving.ref).get(install)).toBeUndefined();
  });

  it('judges what a scope RUNS, not what it is bound to: bound to a kernel-free version, on a serving script that runs a kernel version', async () => {
    vi.stubGlobal('fetch', vi.fn(async (url: string, init?: { method?: string; body?: unknown }) => {
      if (init?.method === 'PUT' && init.body instanceof FormData) puts.push(decodeURIComponent(String(url).split('/scripts/')[1] ?? ''));
      return new Response('{}', { status: 200 });
    }));
    // Kernel-free versions are pushed while nothing is installed; the app is served at the first, and an install joins it.
    const first = await push('1.0.0', 'free', 'lag');
    const second = await push('1.1.0', 'free', 'lag');
    const kernel = await push('1.2.0', 'kernel', 'lag').catch(() => null);
    expect(kernel).not.toBeNull();
    const base = `/verticals/${encodeURIComponent(slug)}`;
    const promote = (versionId: string) => app.request(`${base}/channels/prod/promote`, { method: 'POST', headers, body: JSON.stringify({ versionId }) });
    expect((await promote(first)).status).toBe(200);
    const sid: ScopeId = scopeId.parse(ulid());
    await host.provisionScope(staff, { tenantId: t, scopeId: sid, vertical: slug });
    await host.admin.activateScope(staff, t, sid);
    await host.admin.bindScopeVersion(staff, t, sid, first);
    // The kernel version is served: the install runs it from the serving script, though its own record may still name the first.
    expect((await promote(kernel!)).status).toBe(200);
    await host.admin.bindScopeVersion(staff, t, sid, first);
    const record = (await host.admin.getScopeRecord(staff, t, sid))!;
    expect(record.servingRef).toBeTruthy();
    expect(record.verticalVersionId).toBe(first);
    const uploads = puts.length;
    // A kernel-free version over it is refused, by the promote and by the push, though every BOUND version is kernel-free.
    const refused = await promote(second);
    expect(refused.status).toBe(422);
    expect(((await refused.json()) as { detail: string }).detail).toMatch(/Nothing was uploaded and nothing moved/);
    expect(puts.length).toBe(uploads);
    expect((await host.admin.listChannels(staff, slug)).find((ch) => ch.channel === 'prod')?.versionId).toBe(kernel);
    const pushed = await app.request(`/verticals/lag/deploy`, { method: 'POST', headers: { [DEV_ACTOR_HEADER]: staff }, body: (() => {
      const fd = new FormData();
      fd.set('manifest', JSON.stringify({ version: '1.3.0', entry: 'worker.js', compatibilityDate: '2025-01-01', doClasses: ['ScopeDO'], bindings: [{ type: 'durable_object_namespace', name: 'SCOPE', class_name: 'ScopeDO' }], digests: { manifest: 'm-1.3.0', permission: 'p1', migration: 'g1' }, registry: { permissions: [], roles: [], entityGrants: [] } }));
      fd.set('tenant', 'acme');
      fd.set('worker.js', new Blob([BODIES.free], { type: 'application/javascript+module' }), 'worker.js');
      return fd;
    })() });
    expect(pushed.status, await pushed.clone().text()).toBe(422);
  });

  it('judges a rebind onto another app by the scope\'s own running version against the target app\'s, before its pointer flips', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response('{}', { status: 200 })));
    const dest = await push('1.0.0', 'free', 'dest');
    const destSlug = slug;
    expect((await app.request(`/verticals/${encodeURIComponent(destSlug)}/channels/prod/promote`, { method: 'POST', headers, body: JSON.stringify({ versionId: dest }) })).status).toBe(200);
    const kernel = await push('1.0.0', 'kernel', 'origin');
    const sid: ScopeId = scopeId.parse(ulid());
    await host.provisionScope(staff, { tenantId: t, scopeId: sid, vertical: slug });
    await host.admin.activateScope(staff, t, sid);
    await host.admin.bindScopeVersion(staff, t, sid, kernel);
    const before = await host.admin.getScopeRecord(staff, t, sid);
    const res = await app.request(`/tenants/${t}/scopes/${sid}/rebind-vertical`, { method: 'POST', headers, body: JSON.stringify({ vertical: destSlug, abandonData: true }) });
    expect(res.status, await res.clone().text()).toBe(422);
    expect(((await res.json()) as { detail: string }).detail).toMatch(/Nothing was uploaded and nothing moved/);
    expect(await host.admin.getScopeRecord(staff, t, sid)).toEqual(before);
  });

  it('serves an environment kernel-free versions in a row, and an environment on its own script stops no push (H3)', async () => {
    vi.stubGlobal('fetch', vi.fn(async (url: string, init?: { method?: string; body?: unknown }) => {
      if (init?.method === 'PUT' && init.body instanceof FormData) puts.push(decodeURIComponent(String(url).split('/scripts/')[1] ?? ''));
      return new Response('{}', { status: 200 });
    }));
    const v1 = await push('1.0.0', 'free', 'envfree');
    const v2 = await push('1.1.0', 'free', 'envfree');
    const v3 = await push('1.2.0', 'free', 'envfree');
    const base = `/verticals/${encodeURIComponent(slug)}`;
    const stage: ScopeId = scopeId.parse(ulid());
    await host.provisionScope(staff, { tenantId: t, scopeId: stage, vertical: slug, kind: 'preview', slug: previewScopeSlug(slug, 'qa') });
    await host.admin.activateScope(staff, t, stage);
    await host.admin.bindScopeVersion(staff, t, stage, v1);
    expect((await app.request(`${base}/environments`, { method: 'POST', headers, body: JSON.stringify({ name: 'qa' }) })).status).toBe(201);
    const serve = (versionId: string) => app.request(`${base}/environments/qa/serve`, { method: 'POST', headers: asBuilder, body: JSON.stringify({ versionId }) });
    expect((await serve(v2)).status).toBe(200);
    // The environment runs kernel-free v2 on a script of its own: another kernel-free version is no new risk.
    const second = await serve(v3);
    expect(second.status, await second.clone().text()).toBe(200);
    // And the environment, standing on its own script, stops no push of another kernel-free version of the app.
    const fourth = await push('1.3.0', 'free', 'envfree').catch((e) => e);
    expect(typeof fourth).toBe('string');
  });

  it('judges a re-push onto an existing preview before any stage or carry (H1)', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response('{}', { status: 200 })));
    const kernel = await push('1.0.0', 'kernel', 'prev');
    const base = `/verticals/${encodeURIComponent(slug)}`;
    const free = await (async () => {
      // Pushed while the preview is not yet made, so nothing installed runs the kernel version.
      return push('1.1.0', 'free', 'prev');
    })();
    const pv: ScopeId = scopeId.parse(ulid());
    await host.provisionScope(staff, { tenantId: t, scopeId: pv, vertical: slug, kind: 'preview', slug: previewScopeSlug(slug, 'pv') });
    await host.admin.activateScope(staff, t, pv);
    await host.admin.bindScopeVersion(staff, t, pv, kernel);
    const before = await host.admin.getScopeRecord(staff, t, pv);
    const res = await app.request(`${base}/previews`, { method: 'POST', headers: asBuilder, body: JSON.stringify({ tag: 'pv', versionId: free, empty: true }) });
    expect(res.status, await res.clone().text()).toBe(422);
    expect(((await res.json()) as { detail: string }).detail).toMatch(/no kernel scope, but installs of this app may run one/);
    expect(await host.admin.getScopeRecord(staff, t, pv)).toEqual(before);
  });

  it('refuses to repair a preview pinned to a kernel serving script onto its kernel-free bound version, and lists it as failed or skipped (H2)', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response('{}', { status: 200 })));
    const free = await push('1.0.0', 'free', 'rp');
    const kernel = await push('1.1.0', 'kernel', 'rp');
    const base = `/verticals/${encodeURIComponent(slug)}`;
    expect((await app.request(`${base}/channels/prod/promote`, { method: 'POST', headers, body: JSON.stringify({ versionId: kernel }) })).status).toBe(200);
    const serving = (await host.admin.verticalServing(staff, slug))!;
    const sid: ScopeId = scopeId.parse(ulid());
    await host.provisionScope(staff, { tenantId: t, scopeId: sid, vertical: slug, kind: 'preview', slug: previewScopeSlug(slug, 'old') });
    await host.admin.activateScope(staff, t, sid);
    await host.admin.bindScopeVersion(staff, t, sid, free);
    await host.admin.setScopeServingRef(staff, t, sid, serving.ref);
    const rows: ScopeDumpTable[] = [{ name: 'books', ddl: 'CREATE TABLE books (id TEXT PRIMARY KEY)', columns: ['id'], rows: [['a']] }];
    storeOf(serving.ref).set(sid, rows);
    const before = await host.admin.getScopeRecord(staff, t, sid);
    const r = await app.request('/previews/repair-serving-pins', { method: 'POST', headers, body: JSON.stringify({}) });
    expect(r.status, await r.clone().text()).toBe(200);
    // Judged before its carry: this preview is not among those repaired (it is skipped, or listed as failed).
    const answer = (await r.json()) as { repaired: { scopeId: string }[] };
    expect(answer.repaired.map((x) => x.scopeId)).not.toContain(sid);
    expect(await host.admin.getScopeRecord(staff, t, sid)).toEqual(before);
    expect(storeOf(await archiveOf(slug, free)).get(sid)).toBeUndefined();
  });

  it('refuses a push and an environment serve of a kernel-free version while an environment runs a kernel version (H3)', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response('{}', { status: 200 })));
    const free = await push('1.0.0', 'free', 'envk');
    const kernel = await push('1.1.0', 'kernel', 'envk');
    const base = `/verticals/${encodeURIComponent(slug)}`;
    const stage: ScopeId = scopeId.parse(ulid());
    await host.provisionScope(staff, { tenantId: t, scopeId: stage, vertical: slug, kind: 'preview', slug: previewScopeSlug(slug, 'qa') });
    await host.admin.activateScope(staff, t, stage);
    await host.admin.bindScopeVersion(staff, t, stage, kernel);
    expect((await app.request(`${base}/environments`, { method: 'POST', headers, body: JSON.stringify({ name: 'qa' }) })).status).toBe(201);
    const serve = (versionId: string) => app.request(`${base}/environments/qa/serve`, { method: 'POST', headers: asBuilder, body: JSON.stringify({ versionId }) });
    const served = await serve(kernel);
    expect(served.status, await served.clone().text()).toBe(200);
    const refused = await serve(free);
    expect(refused.status).toBe(422);
    const fd = new FormData();
    fd.set('manifest', JSON.stringify(await heldManifest({ version: '1.2.0', entry: 'worker.js', compatibilityDate: '2025-01-01', doClasses: ['ScopeDO'], bindings: [{ type: 'durable_object_namespace', name: 'SCOPE', class_name: 'ScopeDO' }], digests: { manifest: 'm-1.2.0', permission: 'p1', migration: 'g1' }, registry: { permissions: [], roles: [], entityGrants: [] } })));
    fd.set('tenant', 'acme');
    fd.set('worker.js', new Blob([BODIES.free], { type: 'application/javascript+module' }), 'worker.js');
    expect((await app.request('/verticals/envk/deploy', { method: 'POST', headers: { [DEV_ACTOR_HEADER]: staff }, body: fd })).status).toBe(422);
  });
});

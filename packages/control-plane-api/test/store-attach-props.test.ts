import { createControlPlaneApi } from './setup/build-fixtures.js';
/**
 * A store attached to a script never leaves its doors naming no app. The settings endpoint the patcher
 * writes through never answers a service binding's `props` (#4792), so writing a script's bindings back
 * would strip every door the upload gave it, for every tenant of the script. The patcher writes nothing
 * then (`StoreAttachRefused`), and a path that can upload attaches the store by uploading the script
 * again, which carries every ledger store binding with the doors' props; one that cannot fails the step.
 *
 * Driven through the real routes with the real uploader (the drain door, `scopePrompts`) and the real
 * patcher, Cloudflare stubbed at `fetch`: an upload replaces a script's bindings, a settings read answers
 * them as Cloudflare does (no `props`), and a settings write is recorded and applied.
 */
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { SqliteScopeHost } from '@substrat-run/adapter-sqlite';
import { supersedeMajor, ulid } from '@substrat-run/kernel';
import { platformActorId, SCOPE_PROMPTS_BINDING, SCOPE_PROMPTS_ENTRYPOINT, scopeId, tenantId, tenantStoreBindingName, type TenantId } from '@substrat-run/contracts';
import { deploymentCredentialDigest } from '@substrat-run/contracts/wire-auth';
import { generateScopeStoreKeyPair } from '@substrat-run/contracts/scope-store-envelope';
import {
  createWfpBindingsPatcher,
  createWfpUploader,
  DEV_ACTOR_HEADER,
  majorServingRefFor,
  stableDeploymentRefFor,
  UNSAFE_devPlatformActorAuth,
  type VerticalClient,
} from '../src/index.js';
import { provisionSiblingScope } from '../src/platform-drain.js';
import { PLATFORM_ENTRY_MODULE } from '../src/platform-entry.js';
import { heldManifest } from './held-manifest.js';
import { storeMarks } from './helpers/store-marks.js';

const marked = storeMarks();

/** No app provisioned through this field here has an earlier major, so there is no script to ask. `move-source-changed.test.ts` holds the question. */
const askEarlierMajors = null;

type Binding = { type: string; name: string; [k: string]: unknown };

/** A vertical module whose scope host keeps nonces, as `wireNonceStoreOf` reads one. */
const KEEPS_NONCES = "export default {}; globalThis[Symbol.for('substrat.scope-sweep-host')] = () => host; const host = { claimWireNonceLocal() {} }; const sql = 'CREATE TABLE _substrat_wire_nonces (nonce TEXT)';";

describe('a store attach keeps the doors an upload gave a script', () => {
  let dir: string;
  let host: SqliteScopeHost;
  const staff = platformActorId.parse(ulid());
  const auth = { [DEV_ACTOR_HEADER]: staff };
  /** What the runtime holds per script: the bindings its last upload sent, then any settings write. */
  let scripts: Map<string, Binding[]>;
  let uploads: string[];
  let settingsWrites: string[];
  const patcher = createWfpBindingsPatcher({ accountId: 'acct', namespace: 'ns', apiToken: 'tok' });
  const owner = '01JZ00000000000000000000OW';
  /** Every script's deployment: provision and reconcile answer, and a move between majors (K-65) finds an empty scope. */
  const fakeVertical = {
    provisionInstance: async (input: { tenantId: string }) => ({ tenantId: input.tenantId }),
    reconcileInstance: async (input: { tenantId: string; scopeId?: string }) => ({ tenantId: input.tenantId, scopeId: input.scopeId, owner }),
    listScopeTables: async () => [{ name: '_substrat_roles', rowCount: 4, system: true }],
    exportScopeStamped: async () => ({ tables: [], loadStamp: null, revision: null }),
    exportScope: async () => [],
    databaseSize: async () => 1024,
    restoreScope: async () => ({ tables: 0 }),
    snapshotScope: async () => ({ tables: 0 }),
    loadMarker: async () => 'unfenced',
    wipeCarriedCopy: async () => 'unfenced',
    keptCopy: async () => null,
    deleteScope: async () => undefined,
  } as unknown as VerticalClient;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'cp-store-props-'));
    host = new SqliteScopeHost({ dir });
    scripts = new Map();
    uploads = [];
    settingsWrites = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string, init?: { method?: string; body?: FormData }) => {
        const script = decodeURIComponent(url.split('/scripts/')[1]?.split('/')[0] ?? '');
        if (url.endsWith('/settings')) {
          if (!init?.method || init.method === 'GET') {
            // As Cloudflare answers: a service binding's props are never in the read.
            const read = (scripts.get(script) ?? []).map(({ props: _props, ...b }) => b);
            return new Response(JSON.stringify({ result: { bindings: read } }), { status: 200 });
          }
          settingsWrites.push(script);
          const body = JSON.parse(await (init.body!.get('settings') as File).text()) as { bindings: Binding[] };
          scripts.set(script, body.bindings);
          return new Response('{}', { status: 200 });
        }
        if (init?.method === 'PUT' && init.body instanceof FormData) {
          const meta = JSON.parse(await (init.body.get('metadata') as File).text()) as { bindings?: Binding[] };
          uploads.push(script);
          scripts.set(script, meta.bindings ?? []);
        }
        return new Response('{}', { status: 200 });
      }),
    );
  });
  afterEach(async () => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    await host.close();
    rmSync(dir, { recursive: true, force: true });
  });

  /** The bundle a push sends, which an upload reads back from the archive script (D-84). */
  let source = 'export default {}';
  const appOf = (over: Partial<Parameters<typeof createControlPlaneApi>[0]> = {}) =>
    createControlPlaneApi({
      host,
      authenticate: UNSAFE_devPlatformActorAuth(),
      deployVertical: createWfpUploader({ accountId: 'acct', namespace: 'ns', apiToken: 'tok', scopePrompts: { service: 'substrat-control-plane' } }),
      fetchVerticalModules: async () => {
        const kind = 'application/javascript+module';
        return [
          { name: PLATFORM_ENTRY_MODULE, content: new TextEncoder().encode('export default {}'), contentType: kind },
          { name: 'worker.js', content: new TextEncoder().encode(source), contentType: kind },
        ];
      },
      resolveVertical: async () => fakeVertical,
      resolveVerticalRef: async (ref) => marked(ref, fakeVertical),
      patchScriptBindings: patcher,
      ...over,
    });
  const manifest = (version: string, stores: boolean) => ({
    version,
    entry: 'worker.js',
    compatibilityDate: '2025-01-01',
    doClasses: ['ScopeDO'],
    bindings: [{ type: 'durable_object_namespace', name: 'SCOPE', class_name: 'ScopeDO' }],
    tenantStores: stores ? [{ binding: 'AUTH_DB', kind: 'relational' }] : [],
    digests: { manifest: 'm1', permission: 'p1', migration: 'g1' },
    registry: { permissions: [], roles: [], entityGrants: [] },
  });
  /** A version pushed, not served. */
  const pushed = async (app: ReturnType<typeof appOf>, pin: string, version: string, stores: boolean) => {
    const fd = new FormData();
    fd.set('manifest', JSON.stringify(await heldManifest(manifest(version, stores))));
    fd.set('tenant', pin);
    fd.set('worker.js', new Blob([source], { type: 'application/javascript+module' }), 'worker.js');
    const res = await app.request('/verticals/notes/deploy', { method: 'POST', headers: auth, body: fd });
    expect(res.status, await res.clone().text()).toBe(201);
    return (await res.json()) as { id: string; verticalSlug: string };
  };
  /** A version pushed and served: the app's slug and the serving script. */
  const served = async (app: ReturnType<typeof appOf>, pin: string, version: string, stores: boolean) => {
    const v = await pushed(app, pin, version, stores);
    const res = await app.request(`/verticals/${encodeURIComponent(v.verticalSlug)}/channels/prod/promote`, {
      method: 'POST', headers: { ...auth, 'content-type': 'application/json' }, body: JSON.stringify({ versionId: v.id }),
    });
    expect(res.status, await res.clone().text()).toBe(200);
    return { slug: v.verticalSlug, stem: stableDeploymentRefFor(v.verticalSlug) };
  };
  const tenant = async (name: string): Promise<TenantId> => {
    const id = tenantId.parse(ulid());
    await host.admin.createTenant(staff, { id, slug: name, name });
    return id;
  };
  /** A scope's row, written before it is provisioned, as every caller of the install route does. */
  const recorded = async (t: TenantId, vertical: string) => {
    const s = scopeId.parse(ulid());
    await host.provisionScope(staff, { tenantId: t, scopeId: s, vertical } as never);
    return s;
  };
  const door = (script: string) => (scripts.get(script) ?? []).find((b) => b.name === SCOPE_PROMPTS_BINDING);
  /** The tenant's store binding as the ledger holds it, as an upload sends it. */
  const storeBinding = async (t: TenantId, slug: string) => {
    const [row] = await host.admin.listTenantStores(staff, { tenantId: t, vertical: slug });
    expect(row).toBeDefined();
    return { type: 'd1', name: tenantStoreBindingName('AUTH_DB', t), id: row!.ref };
  };
  /** The script holds the store, and its door still names the app: an upload's bindings, not a settings write. */
  const attachedByUpload = async (script: string, t: TenantId, slug: string, uploadsBefore: number) => {
    expect(settingsWrites).toEqual([]);
    expect(uploads.slice(uploadsBefore)).toEqual([script]);
    expect(scripts.get(script)).toContainEqual(await storeBinding(t, slug));
    expect(door(script)).toMatchObject({ type: 'service', entrypoint: SCOPE_PROMPTS_ENTRYPOINT, props: { app: slug } });
  };

  it('a new install: the store reaches the serving script by an upload, its door keeps its props, and no settings are written', async () => {
    const app = appOf();
    const t = await tenant('install-co');
    const { slug, stem } = await served(app, 'install-co', '0.1.0', true);
    expect(door(stem)).toMatchObject({ props: { app: slug } });
    const before = uploads.length;
    const res = await app.request(`/verticals/${encodeURIComponent(slug)}/instances`, {
      method: 'POST', headers: { ...auth, 'content-type': 'application/json' },
      body: JSON.stringify({ tenantId: t, scopeId: await recorded(t, slug), owner, slug: 'main', name: 'Main' }),
    });
    expect(res.status, await res.clone().text()).toBe(201);
    await attachedByUpload(stem, t, slug, before);
  });

  it('a scope provision (the repair) and a promote that first declares a store attach it the same way', async () => {
    const app = appOf();
    const late = await tenant('late-co');
    const { slug, stem } = await served(app, 'late-co', '0.1.0', false);
    // Installed while the app declared no store: the promote that first declares one mints it for this tenant.
    const s = scopeId.parse(ulid());
    await host.provisionScope(staff, { tenantId: late, scopeId: s, vertical: slug } as never);
    await host.admin.activateScope(staff, late, s);
    let before = uploads.length;
    await served(app, 'late-co', '0.2.0', true);
    // The promote's own serving upload, then the backfill's upload of the same script.
    expect(uploads.slice(before).filter((u) => u === stem)).toEqual([stem, stem]);
    expect(settingsWrites).toEqual([]);
    expect(scripts.get(stem)).toContainEqual(await storeBinding(late, slug));
    expect(door(stem)).toMatchObject({ props: { app: slug } });

    // A tenant whose scope the directory holds without a store: the repair lever mints and attaches it.
    const repaired = await tenant('repair-co');
    const r = scopeId.parse(ulid());
    await host.provisionScope(staff, { tenantId: repaired, scopeId: r, vertical: slug } as never);
    await host.admin.activateScope(staff, repaired, r);
    before = uploads.length;
    const repair = await app.request(`/tenants/${repaired}/scopes/${r}/provision`, { method: 'POST', headers: auth });
    expect(repair.status, await repair.clone().text()).toBe(200);
    await attachedByUpload(stem, repaired, slug, before);
  });

  it('a move onto the newest major attaches the store to that major\'s script the same way (K-65)', async () => {
    const app = appOf();
    await tenant('major-co');
    const mover = await tenant('mover-co');
    // A listed app: major 1 served from its stem, then major 2, which first declares a store, from a script of its own.
    const v1 = await pushed(app, 'major-co', '1.0.0', false);
    const v2 = await pushed(app, 'major-co', '2.0.0', true);
    const slug = v1.verticalSlug;
    const stem = stableDeploymentRefFor(slug);
    const m2 = majorServingRefFor(slug, 2);
    await host.admin.setVerticalListed(staff, slug, true);
    await host.admin.setVerticalServing(staff, slug, { ref: stem, versionId: v1.id, doClasses: ['ScopeDO'], migrationTag: 'v1' });
    const s = scopeId.parse(ulid());
    await host.provisionScope(staff, { tenantId: mover, scopeId: s, vertical: slug } as never);
    await host.admin.activateScope(staff, mover, s);
    await host.admin.bindScopeVersion(staff, mover, s, v1.id);
    expect((await host.admin.getScopeRecord(staff, mover, s))?.servingRef).toBe(stem);
    const before = await host.admin.verticalServing(staff, slug);
    await host.admin.setVerticalServing(
      staff, slug, { ref: m2, versionId: v2.id, doClasses: ['ScopeDO'], migrationTag: 'v1' },
      { ref: before!.ref, versionId: before!.versionId, doClasses: before!.doClasses, migrationTag: before!.migrationTag },
      { supersede: supersedeMajor(1, new Date().toISOString(), '2099-01-01T00:00:00.000Z') },
    );
    // Major 2's script as its upload left it: the drain door naming the app.
    scripts.set(m2, [
      { type: 'durable_object_namespace', name: 'SCOPE', class_name: 'ScopeDO' },
      { type: 'service', name: SCOPE_PROMPTS_BINDING, service: 'substrat-control-plane', entrypoint: SCOPE_PROMPTS_ENTRYPOINT, props: { app: slug } },
    ]);
    const uploadsBefore = uploads.length;
    // The move attaches the tenant's stores to the new script before the scope runs on it.
    const moved = await app.request(`/tenants/${mover}/scopes/${s}/adopt-major`, {
      method: 'POST', headers: { ...auth, 'content-type': 'application/json' }, body: JSON.stringify({ major: 2 }),
    });
    expect(moved.status, await moved.clone().text()).toBe(200);
    await attachedByUpload(m2, mover, slug, uploadsBefore);
  });

  /** The version a script's last upload says it runs. */
  const runs = (script: string) => (scripts.get(script) ?? []).find((b) => b.name === 'SUBSTRAT_VERSION_ID')?.text;
  const promote = async (app: ReturnType<typeof appOf>, slug: string, versionId: string) => {
    const res = await app.request(`/verticals/${encodeURIComponent(slug)}/channels/prod/promote`, {
      method: 'POST', headers: { ...auth, 'content-type': 'application/json' }, body: JSON.stringify({ versionId }),
    });
    expect(res.status, await res.clone().text()).toBe(200);
  };
  const install = async (app: ReturnType<typeof appOf>, slug: string, t: TenantId) => {
    const body = JSON.stringify({ tenantId: t, scopeId: await recorded(t, slug), owner, slug: 'main', name: 'Main' });
    return app.request(`/verticals/${encodeURIComponent(slug)}/instances`, {
      method: 'POST', headers: { ...auth, 'content-type': 'application/json' }, body,
    });
  };
  /**
   * A plane whose uploader runs `during` ahead of the first upload of `versionId` to `script` once armed, so a
   * promote's upload and record land while the store attach's upload is in flight and the attach's lands last.
   */
  const racing = () => {
    const real = createWfpUploader({ accountId: 'acct', namespace: 'ns', apiToken: 'tok', scopePrompts: { service: 'substrat-control-plane' } });
    const hooks: { script: string; versionId: string; during: () => Promise<void> }[] = [];
    const app = appOf({
      deployVertical: async (ref, bundle, inPlace) => {
        const at = hooks.findIndex((h) => h.script === ref && h.versionId === bundle.versionId);
        if (at >= 0) await hooks.splice(at, 1)[0]!.during();
        return real(ref, bundle, inPlace);
      },
    });
    return { app, hooks };
  };

  it('a store attach never serves a version the record no longer names: refused before its upload once a promote has moved it', async () => {
    let stale: Awaited<ReturnType<typeof host.admin.verticalServing>> | undefined;
    const app = appOf({ patchScriptBindings: async (...a) => { stale = staleRecord; return patcher(...a); } });
    const t = await tenant('stale-co');
    const { slug, stem } = await served(app, 'stale-co', '0.1.0', true);
    const staleRecord = await host.admin.verticalServing(staff, slug);
    const v2 = await pushed(app, 'stale-co', '0.2.0', true);
    await promote(app, slug, v2.id);
    // The fallback read the record before the promote's write: it names the version served before.
    const read = host.admin.verticalServing.bind(host.admin);
    vi.spyOn(host.admin, 'verticalServing').mockImplementation(async (...a) => {
      const once = stale;
      stale = undefined;
      return once ?? read(...a);
    });
    const held = structuredClone(scripts.get(stem));
    const before = uploads.length;
    const res = await install(app, slug, t);
    expect(res.status).toBe(409);
    expect(await res.text()).toContain(`is served at version ${v2.id} now, not ${staleRecord!.versionId}: nothing was uploaded`);
    expect(uploads.length).toBe(before);
    expect(settingsWrites).toEqual([]);
    expect(scripts.get(stem)).toEqual(held);
    expect(runs(stem)).toBe(v2.id);
  });

  it('on an earlier major\'s script, likewise refused once a release into that major has moved its entry (K-65)', async () => {
    let stale: Awaited<ReturnType<typeof host.admin.listVerticals>> | undefined;
    const app = appOf({ patchScriptBindings: async (...a) => { stale = staleList; return patcher(...a); } });
    const t = await tenant('older-co');
    const v1 = await pushed(app, 'older-co', '1.0.0', true);
    const v2 = await pushed(app, 'older-co', '2.0.0', true);
    const v1b = await pushed(app, 'older-co', '1.1.0', true);
    const slug = v1.verticalSlug;
    const stem = stableDeploymentRefFor(slug);
    await host.admin.setVerticalListed(staff, slug, true);
    const major1 = { ref: stem, versionId: v1.id, doClasses: ['ScopeDO'], migrationTag: 'v1' };
    await host.admin.setVerticalServing(staff, slug, major1);
    const s = scopeId.parse(ulid());
    await host.provisionScope(staff, { tenantId: t, scopeId: s, vertical: slug } as never);
    await host.admin.activateScope(staff, t, s);
    await host.admin.bindScopeVersion(staff, t, s, v1.id);
    await host.admin.setVerticalServing(
      staff, slug, { ref: majorServingRefFor(slug, 2), versionId: v2.id, doClasses: ['ScopeDO'], migrationTag: 'v1' }, major1,
      { supersede: supersedeMajor(1, new Date().toISOString(), '2099-01-01T00:00:00.000Z') },
    );
    // The fallback read major 1's entry before a release into that major moved it.
    const staleList = await host.admin.listVerticals(staff);
    await host.admin.setVerticalServing(staff, slug, { ...major1, versionId: v1b.id }, major1, { earlierMajor: 1 });
    const list = host.admin.listVerticals.bind(host.admin);
    vi.spyOn(host.admin, 'listVerticals').mockImplementation(async (...a) => {
      const once = stale;
      stale = undefined;
      return once ?? list(...a);
    });
    scripts.set(stem, [{ type: 'service', name: SCOPE_PROMPTS_BINDING, service: 'substrat-control-plane', entrypoint: SCOPE_PROMPTS_ENTRYPOINT, props: { app: slug } }]);
    const held = structuredClone(scripts.get(stem));
    const before = uploads.length;
    const res = await app.request(`/tenants/${t}/scopes/${s}/provision`, { method: 'POST', headers: auth });
    // The repair answers what the store step met beside the provision, which itself stands.
    expect(res.status, await res.clone().text()).toBe(200);
    expect(((await res.json()) as { storeError?: string }).storeError).toContain(
      `major 1 of '${slug}' is served at version ${v1b.id} now, not ${v1.id}: nothing was uploaded`,
    );
    expect(uploads.length).toBe(before);
    expect(settingsWrites).toEqual([]);
    expect(scripts.get(stem)).toEqual(held);
  });

  it('a promote recorded while the store attach uploads: the script is served the recorded version again, and the record keeps it', async () => {
    const { app, hooks } = racing();
    const t = await tenant('race-co');
    const { slug, stem } = await served(app, 'race-co', '0.1.0', true);
    const v1 = (await host.admin.verticalServing(staff, slug))!.versionId;
    const v2 = await pushed(app, 'race-co', '0.2.0', true);
    hooks.push({ script: stem, versionId: v1, during: () => promote(app, slug, v2.id) });
    const warn = vi.spyOn(console, 'warn');
    const res = await install(app, slug, t);
    expect(res.status, await res.clone().text()).toBe(201);
    expect(hooks).toEqual([]);
    // The record names what the promote served, and so does the script, with the store and the door's props.
    expect((await host.admin.verticalServing(staff, slug))?.versionId).toBe(v2.id);
    expect(runs(stem)).toBe(v2.id);
    expect(scripts.get(stem)).toContainEqual(await storeBinding(t, slug));
    expect(door(stem)).toMatchObject({ props: { app: slug } });
    expect(settingsWrites).toEqual([]);
    expect(warn.mock.calls.flat().join('\n')).toContain('serving the recorded version again');
  });

  it('a serve recorded during that repair too fails the step loudly, naming the script and both versions', async () => {
    const { app, hooks } = racing();
    const t = await tenant('loud-co');
    const { slug, stem } = await served(app, 'loud-co', '0.1.0', true);
    const v1 = (await host.admin.verticalServing(staff, slug))!.versionId;
    const v2 = await pushed(app, 'loud-co', '0.2.0', true);
    const v3 = await pushed(app, 'loud-co', '0.3.0', true);
    hooks.push({
      script: stem,
      versionId: v1,
      during: async () => {
        await promote(app, slug, v2.id);
        // The next upload of v2 is the repair's.
        hooks.push({ script: stem, versionId: v2.id, during: () => promote(app, slug, v3.id) });
      },
    });
    const error = vi.spyOn(console, 'error');
    const res = await install(app, slug, t);
    expect(res.status).toBe(500);
    expect(await res.text()).toContain(`the script '${stem}' of '${slug}' may run version ${v2.id}, which its serving record no longer names (it names ${v3.id})`);
    expect(error.mock.calls.flat().join('\n')).toContain('a script may run a version its serving record no longer names');
  });

  it('the drain, which has no upload to fall back to, fails the sibling provision and writes nothing', async () => {
    const app = appOf();
    const t = await tenant('drain-co');
    const { slug, stem } = await served(app, 'drain-co', '0.1.0', true);
    // A scope the directory holds without the tenant's store; its sibling is the first to need one.
    const parent = scopeId.parse(ulid());
    await host.provisionScope(staff, { tenantId: t, scopeId: parent, vertical: slug } as never);
    await host.admin.activateScope(staff, t, parent);
    const held = structuredClone(scripts.get(stem));
    const before = uploads.length;
    const result = await provisionSiblingScope(
      { askEarlierMajors, host, actor: staff, resolveVerticalForScope: async () => fakeVertical, patchScriptBindings: patcher },
      { tenantId: t, parentScopeId: parent, scopeId: scopeId.parse(ulid()), slug: 'second', name: 'Second', owner, asker: { kind: 'pass' } },
    ).catch((e: Error) => ({ ok: false, error: e.message }));
    expect(result).toMatchObject({ ok: false, error: expect.stringContaining('naming no app') });
    expect(settingsWrites).toEqual([]);
    expect(uploads.length).toBe(before);
    expect(scripts.get(stem)).toEqual(held);
  });

  it('a script holding values of its own is not given the shared ones back: refused, unless the withdrawal names the app and the upload mints its own', async () => {
    const app = appOf();
    const t = await tenant('own-co');
    // A bundle whose scope host keeps nonces, so the envelope alone proves every call below.
    source = KEEPS_NONCES;
    onTestFinished(() => {
      source = 'export default {}';
    });
    const { slug, stem } = await served(app, 'own-co', '0.1.0', true);
    // The serving script was re-wrapped: its record holds values of its own (read so here, since a
    // record of them needs key lists and an entry that verifies, which this plane does not give).
    const perDeployment = { routerDigest: await deploymentCredentialDigest('own-router'), platformDigest: await deploymentCredentialDigest('own-platform') };
    const list = host.admin.listWireAuth!.bind(host.admin);
    vi.spyOn(host.admin, 'listWireAuth').mockImplementation(async (...a: Parameters<typeof list>) =>
      (await list(...a)).map((r) => (r.deploymentRef === stem ? { ...r, record: { ...r.record, perDeployment } } : r)),
    );
    expect((await host.admin.listWireAuth!(staff, { reach: { fleet: true }, verticalSlug: slug, deploymentRef: stem, limit: 1 })).length).toBe(1);
    const held = structuredClone(scripts.get(stem));
    const before = uploads.length;
    const res = await app.request(`/verticals/${encodeURIComponent(slug)}/instances`, {
      method: 'POST', headers: { ...auth, 'content-type': 'application/json' },
      body: JSON.stringify({ tenantId: t, scopeId: await recorded(t, slug), owner, slug: 'main', name: 'Main' }),
    });
    expect(res.status).toBe(409);
    expect(await res.text()).toContain('values of its own');
    expect(settingsWrites).toEqual([]);
    expect(uploads.length).toBe(before);
    expect(scripts.get(stem)).toEqual(held);

    // Where the withdrawal names the app, the upload is given new values of its own, as its push and promote
    // are; one that could not hold them (no key lists here) refuses rather than carry the shared ones.
    const installAs = async (plane: ReturnType<typeof appOf>, name: string) => {
      const body = JSON.stringify({ tenantId: t, scopeId: await recorded(t, slug), owner, slug: name, name });
      return plane.request(`/verticals/${encodeURIComponent(slug)}/instances`, {
        method: 'POST', headers: { ...auth, 'content-type': 'application/json' }, body,
      });
    };
    const unheld = await installAs(appOf({ wireCredentialWithdraw: 'fleet' }), 'second');
    expect(unheld.status).toBe(409);
    expect(await unheld.text()).toContain('cannot hold values of its own');
    expect(uploads.length).toBe(before);
    expect(scripts.get(stem)).toEqual(held);
    const [r1, r2, p1, p2] = await Promise.all([1, 2, 3, 4].map(() => generateScopeStoreKeyPair()));
    const holding = appOf({
      deployVertical: createWfpUploader({
        accountId: 'acct', namespace: 'ns', apiToken: 'tok', scopePrompts: { service: 'substrat-control-plane' },
        injectSecrets: { SHARED_ROUTER: 'shared-router-value', SHARED_PLATFORM: 'shared-platform-value' },
        legacyCredentialNames: { router: 'SHARED_ROUTER', platform: 'SHARED_PLATFORM' },
      }),
      wireCredentialWithdraw: 'fleet',
      wireUpload: { rollout: 'fleet', routerKeys: `${r1!.publicKey},${r2!.publicKey}`, platformKeys: `${p1!.publicKey},${p2!.publicKey}` },
    });
    const minted = await installAs(holding, 'third');
    expect(minted.status, await minted.clone().text()).toBe(201);
    await attachedByUpload(stem, t, slug, before);
    vi.mocked(host.admin.listWireAuth!).mockRestore();
    const [after] = await host.admin.listWireAuth!(staff, { reach: { fleet: true }, verticalSlug: slug, deploymentRef: stem, limit: 1 });
    expect(after!.record.perDeployment).toMatchObject({ routerDigest: expect.any(String), platformDigest: expect.any(String) });
    expect(after!.record.perDeployment).not.toEqual(perDeployment);
  });
});

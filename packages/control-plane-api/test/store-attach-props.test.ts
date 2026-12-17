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
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { SqliteScopeHost } from '@substrat-run/adapter-sqlite';
import { ulid } from '@substrat-run/kernel';
import { platformActorId, SCOPE_PROMPTS_BINDING, SCOPE_PROMPTS_ENTRYPOINT, scopeId, tenantId, tenantStoreBindingName, type TenantId } from '@substrat-run/contracts';
import { deploymentCredentialDigest } from '@substrat-run/contracts/wire-auth';
import {
  createWfpBindingsPatcher,
  createWfpUploader,
  DEV_ACTOR_HEADER,
  stableDeploymentRefFor,
  UNSAFE_devPlatformActorAuth,
  type VerticalClient,
} from '../src/index.js';
import { provisionSiblingScope } from '../src/platform-drain.js';
import { PLATFORM_ENTRY_MODULE } from '../src/platform-entry.js';
import { heldManifest } from './held-manifest.js';

type Binding = { type: string; name: string; [k: string]: unknown };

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
  const fakeVertical = {
    provisionInstance: async (input: { tenantId: string }) => ({ tenantId: input.tenantId }),
    reconcileInstance: async (input: { tenantId: string; scopeId?: string }) => ({ tenantId: input.tenantId, scopeId: input.scopeId, owner }),
    listScopeTables: async () => [{ name: '_substrat_roles', rowCount: 4, system: true }],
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

  const appOf = () =>
    createControlPlaneApi({
      host,
      authenticate: UNSAFE_devPlatformActorAuth(),
      deployVertical: createWfpUploader({ accountId: 'acct', namespace: 'ns', apiToken: 'tok', scopePrompts: { service: 'substrat-control-plane' } }),
      fetchVerticalModules: async () => {
        const kind = 'application/javascript+module';
        return [
          { name: PLATFORM_ENTRY_MODULE, content: new TextEncoder().encode('export default {}'), contentType: kind },
          { name: 'worker.js', content: new TextEncoder().encode('export default {}'), contentType: kind },
        ];
      },
      resolveVertical: async () => fakeVertical,
      patchScriptBindings: patcher,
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
  /** A version pushed and served: the app's slug and the serving script. */
  const served = async (app: ReturnType<typeof appOf>, pin: string, version: string, stores: boolean) => {
    const fd = new FormData();
    fd.set('manifest', JSON.stringify(await heldManifest(manifest(version, stores))));
    fd.set('tenant', pin);
    fd.set('worker.js', new Blob(['export default {}'], { type: 'application/javascript+module' }), 'worker.js');
    const pushed = await app.request('/verticals/notes/deploy', { method: 'POST', headers: auth, body: fd });
    expect(pushed.status, await pushed.clone().text()).toBe(201);
    const v = (await pushed.json()) as { id: string; verticalSlug: string };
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
      body: JSON.stringify({ tenantId: t, scopeId: scopeId.parse(ulid()), owner, slug: 'main', name: 'Main' }),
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
      { host, actor: staff, resolveVerticalForScope: async () => fakeVertical, patchScriptBindings: patcher },
      { tenantId: t, parentScopeId: parent, scopeId: scopeId.parse(ulid()), slug: 'second', name: 'Second', owner },
    ).catch((e: Error) => ({ ok: false, error: e.message }));
    expect(result).toMatchObject({ ok: false, error: expect.stringContaining('naming no app') });
    expect(settingsWrites).toEqual([]);
    expect(uploads.length).toBe(before);
    expect(scripts.get(stem)).toEqual(held);
  });

  it('a script holding values of its own is not uploaded with the shared ones: the attach is refused, and nothing is written', async () => {
    const app = appOf();
    const t = await tenant('own-co');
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
      body: JSON.stringify({ tenantId: t, scopeId: scopeId.parse(ulid()), owner, slug: 'main', name: 'Main' }),
    });
    expect(res.status).toBe(409);
    expect(await res.text()).toContain('values of its own');
    expect(settingsWrites).toEqual([]);
    expect(uploads.length).toBe(before);
    expect(scripts.get(stem)).toEqual(held);
  });
});

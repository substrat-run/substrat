import { createControlPlaneApi } from './setup/build-fixtures.js';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { SqliteScopeHost } from '@substrat-run/adapter-sqlite';
import { previewScopeSlug, ulid } from '@substrat-run/kernel';
import { platformActorId, scopeId, SERVED_OUTBOUND_BINDING, tenantId, type AppEnvironmentView, type ScopeDumpTable } from '@substrat-run/contracts';
import { heldManifest } from './held-manifest.js';
import {
  createWfpUploader,
  deploymentRefFor,
  DEV_ACTOR_HEADER,
  stableDeploymentRefFor,
  UNSAFE_devPlatformActorAuth,
  type VerticalClient,
} from '../src/index.js';
import { servedOutboundBindings } from '../src/deploy.js';
import { NO_SERVICE_ACCOUNTS } from './no-service-accounts.js';

/**
 * #3476 M2: with `servedOutboundBinding` on, every upload carries `SUBSTRAT_OUTBOUND_HOSTS`, the
 * uploaded version's declared outbound hosts from its stored manifest, beside `SUBSTRAT_VERSION_ID`.
 * Driven through the real routes and the real uploader (`createWfpUploader`, Cloudflare stubbed at
 * `fetch`), so what is asserted is the metadata Cloudflare would be sent. What it holds: with the
 * option absent no upload carries it; it is the exact version's, on a push, a promote, a rollback
 * and an environment's serve of an older version than the channel names; a vertical cannot declare it.
 */
describe('the served version outbound binding (#3476 M2)', () => {
  const staff = platformActorId.parse(ulid());
  const auth = { [DEV_ACTOR_HEADER]: staff };
  const t = tenantId.parse(ulid());
  const BUILDER_HEADER = 'x-test-builder';
  const builder = platformActorId.parse(ulid());
  let dir: string;
  let host: SqliteScopeHost;
  let off: ReturnType<typeof createControlPlaneApi>;
  let on: ReturnType<typeof createControlPlaneApi>;
  const puts: { script: string; meta: Record<string, any> }[] = [];

  /** Each script's store, per scope, for the environment's first serve (its data moves once). */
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
      deleteScope: async ({ scopeId: sid }: { scopeId: string }) => {
        storeOf(ref).delete(sid);
      },
    }) as unknown as VerticalClient;
  const archiveOf = async (slug: string, id: string) => (await host.admin.getVersion(staff, id, slug))!.deploymentRef!;

  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), 'cp-served-outbound-'));
    host = new SqliteScopeHost({ dir });
    const common = {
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
    };
    off = createControlPlaneApi(common);
    on = createControlPlaneApi({ ...common, servedOutboundBinding: true });
    await host.admin.createTenant(staff, { id: t, slug: 'acme', name: 'acme' });
  });
  afterAll(async () => {
    await host.close();
    rmSync(dir, { recursive: true, force: true });
  });
  afterEach(() => vi.unstubAllGlobals());

  const stubCloudflare = () =>
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string, init?: { method?: string; body?: FormData }) => {
        if (init?.method === 'PUT' && init.body instanceof FormData) {
          const script = decodeURIComponent(url.slice(url.lastIndexOf('/scripts/') + '/scripts/'.length).split('/')[0]!);
          puts.push({ script, meta: JSON.parse(await (init.body.get('metadata') as File).text()) });
        }
        return new Response('{}', { status: 200 });
      }),
    );
  const push = async (
    app: typeof on,
    name: string,
    version: string,
    over: { outbound?: string[]; bindings?: Record<string, unknown>[] } = {},
  ): Promise<Response> => {
    const fd = new FormData();
    fd.set('manifest', JSON.stringify(await heldManifest({
      version, entry: 'worker.js', compatibilityDate: '2025-01-01', doClasses: ['ScopeDO'],
      bindings: [{ type: 'durable_object_namespace', name: 'SCOPE', class_name: 'ScopeDO' }, ...(over.bindings ?? [])],
      digests: { manifest: `m-${version}`, permission: 'p1', migration: 'g1' },
      registry: { permissions: [], roles: [], entityGrants: [] },
      ...(over.outbound ? { outbound: over.outbound } : {}),
    })));
    fd.set('tenant', 'acme');
    fd.set('worker.js', new Blob(['export default {}'], { type: 'application/javascript+module' }), 'worker.js');
    return app.request(`/verticals/${name}/deploy`, { method: 'POST', headers: auth, body: fd });
  };
  const pushed = async (app: typeof on, name: string, version: string, outbound?: string[]) => {
    const res = await push(app, name, version, outbound ? { outbound } : {});
    expect(res.status, await res.clone().text()).toBe(201);
    return (await res.json()) as { id: string; verticalSlug: string };
  };
  const promote = async (app: typeof on, slug: string, versionId: string) => {
    const res = await app.request(`/verticals/${encodeURIComponent(slug)}/channels/prod/promote`, {
      method: 'POST',
      headers: { ...auth, 'content-type': 'application/json' },
      body: JSON.stringify({ versionId }),
    });
    expect(res.status, await res.clone().text()).toBe(200);
  };
  /** The binding as the LAST upload to `script` carried it, and that upload's version id. */
  const sentTo = (script: string) => {
    const bindings = [...puts].reverse().find((p) => p.script === script)!.meta['bindings'] as { type: string; name: string; text?: string }[];
    return {
      hosts: bindings.filter((b) => b.name === SERVED_OUTBOUND_BINDING),
      version: bindings.find((b) => b.name === 'SUBSTRAT_VERSION_ID')?.text,
    };
  };
  const binding = (text: string) => [{ type: 'plain_text', name: SERVED_OUTBOUND_BINDING, text }];

  it('with the option absent, neither the push nor the serving upload carries it', async () => {
    stubCloudflare();
    const { id, verticalSlug } = await pushed(off, 'outbound-off', '1.0.0', ['api.example.com']);
    await promote(off, verticalSlug, id);
    for (const script of [deploymentRefFor(verticalSlug, id), stableDeploymentRefFor(verticalSlug)]) {
      expect(sentTo(script), script).toEqual({ hosts: [], version: id });
    }
  });

  it.each([
    ['a declared list', ['api.example.com', '*.crm.example'], '["api.example.com","*.crm.example"]'],
    ['a version declaring none', [], '[]'],
    ['a version from before the declaration', undefined, 'null'],
  ])('%s: the push and the serving upload carry exactly what the version stored', async (_what, outbound, text) => {
    stubCloudflare();
    const { id, verticalSlug } = await pushed(on, `outbound-${text.length}-${outbound?.length ?? 'x'}`, '1.0.0', outbound);
    await promote(on, verticalSlug, id);
    for (const script of [deploymentRefFor(verticalSlug, id), stableDeploymentRefFor(verticalSlug)]) {
      expect(sentTo(script), script).toEqual({ hosts: binding(text), version: id });
    }
  });

  it('every serve replaces it with the served version\'s, never keeps it, and a serve that writes none drops it', async () => {
    stubCloudflare();
    const v0 = await pushed(on, 'outbound-rollback', '1.0.0');
    const v1 = await pushed(on, 'outbound-rollback', '1.0.1', ['a.example.com']);
    const v2 = await pushed(on, 'outbound-rollback', '1.1.0', ['b.example.com']);
    const serving = stableDeploymentRefFor(v1.verticalSlug);
    const step = async (app: typeof on, version: { id: string }, hosts: { type: string; name: string; text: string }[]) => {
      await promote(app, v1.verticalSlug, version.id);
      expect(sentTo(serving)).toEqual({ hosts, version: version.id });
      // An in-place serve keeps only secrets: the binding is never carried over from the outgoing version.
      expect([...puts].reverse().find((p) => p.script === serving)!.meta['keep_bindings'] ?? []).not.toContain('plain_text');
    };
    await step(on, v1, binding('["a.example.com"]'));
    await step(on, v2, binding('["b.example.com"]'));
    // Rollback to v1: its own list again, in the same upload as its version id.
    await step(on, v1, binding('["a.example.com"]'));
    // Rollback to a version from before the declaration: the explicit legacy value, not v1's list.
    await step(on, v0, binding('null'));
    await step(on, v2, binding('["b.example.com"]'));
    // A rollback through a plane that writes none (the option off): the binding is dropped, not kept.
    await step(off, v1, []);
    const last = [...puts].reverse().find((p) => p.script === serving)!.meta;
    expect(last['keep_bindings']).toEqual(['secret_text', 'secret_key']);
  });

  it('an environment serving an older version than the channel names carries that version\'s, never the channel\'s', async () => {
    stubCloudflare();
    const v1 = await pushed(on, 'outbound-env', '1.0.0', ['a.example.com']);
    const v2 = await pushed(on, 'outbound-env', '1.1.0', ['b.example.com']);
    const slug = v1.verticalSlug;
    const base = `/verticals/${encodeURIComponent(slug)}`;
    await promote(on, slug, v2.id);
    expect(sentTo(stableDeploymentRefFor(slug)).hosts).toEqual(binding('["b.example.com"]'));

    const stage = scopeId.parse(ulid());
    await host.provisionScope(staff, { tenantId: t, scopeId: stage, vertical: slug, kind: 'preview', slug: previewScopeSlug(slug, 'staging') });
    await host.admin.activateScope(staff, t, stage);
    await host.admin.bindScopeVersion(staff, t, stage, v1.id);
    const created = await on.request(`${base}/environments`, {
      method: 'POST',
      headers: { ...auth, 'content-type': 'application/json' },
      body: JSON.stringify({ name: 'staging' }),
    });
    expect(created.status).toBe(201);
    const served = await on.request(`${base}/environments/staging/serve`, {
      method: 'POST',
      headers: { [BUILDER_HEADER]: t, 'content-type': 'application/json' },
      body: JSON.stringify({ versionId: v1.id }),
    });
    expect(served.status, await served.clone().text()).toBe(200);
    const envs = (await (await on.request(`${base}/environments`, { headers: auth })).json()) as AppEnvironmentView[];
    const ref = envs.find((e) => e.name === 'staging')!.serving!.ref;
    expect(sentTo(ref)).toEqual({ hosts: binding('["a.example.com"]'), version: v1.id });
  });

  it('a vertical declaring the binding itself is refused at push, with the option on, and nothing is uploaded', async () => {
    stubCloudflare();
    const before = puts.length;
    const res = await push(on, 'outbound-forged', '1.0.0', {
      outbound: ['api.example.com'],
      bindings: [{ type: 'plain_text', name: SERVED_OUTBOUND_BINDING, text: '["evil.example.net"]' }],
    });
    expect(res.status).toBe(403);
    expect(await res.text()).toMatch(/binding namespace is the platform's/);
    expect(puts.length).toBe(before);
  });

  it('invalid or unavailable data gets no binding, never a partial list; and none at all with the option absent', () => {
    expect(servedOutboundBindings({ outbound: 'api.example.com' }, true)).toEqual([]);
    expect(servedOutboundBindings({ outbound: ['api.example.com', 7] }, true)).toEqual([]);
    expect(servedOutboundBindings(null, true)).toEqual([]);
    expect(servedOutboundBindings({ outbound: [] }, true)).toEqual(binding('[]'));
    expect(servedOutboundBindings({ outbound: ['api.example.com'] }, undefined)).toEqual([]);
  });
});

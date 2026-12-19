import { createControlPlaneApi } from './setup/build-fixtures.js';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { SqliteScopeHost } from '@substrat-run/adapter-sqlite';
import { ulid } from '@substrat-run/kernel';
import { platformActorId, RELAY_IMPORTS_BINDING, tenantId } from '@substrat-run/contracts';
import { heldManifest } from './held-manifest.js';
import { createWfpUploader, deploymentRefFor, DEV_ACTOR_HEADER, stableDeploymentRefFor, UNSAFE_devPlatformActorAuth, type VerticalClient } from '../src/index.js';

/**
 * K-74's receiver's half: every upload carries `SUBSTRAT_BROKER_IMPORTS`, the imports the uploaded
 * version declares with their receiver policies, from its stored manifest, so a broker's subscriptions
 * are fixed per deployed version. Driven through the real routes and uploader (Cloudflare stubbed at
 * `fetch`): the push and the serving upload carry the version's, and serving a version that imports
 * nothing drops it rather than keeping the outgoing one's.
 */
describe('the relay imports binding (K-74)', () => {
  const staff = platformActorId.parse(ulid());
  const auth = { [DEV_ACTOR_HEADER]: staff };
  const t = tenantId.parse(ulid());
  let dir: string;
  let host: SqliteScopeHost;
  let api: ReturnType<typeof createControlPlaneApi>;
  const puts: { script: string; meta: Record<string, any> }[] = [];

  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), 'cp-relay-imports-'));
    host = new SqliteScopeHost({ dir });
    const deployment = () => ({ exportScope: async () => [], databaseSize: async () => 1024 }) as unknown as VerticalClient;
    api = createControlPlaneApi({
      host,
      authenticate: UNSAFE_devPlatformActorAuth(),
      deployVertical: createWfpUploader({ accountId: 'acct', namespace: 'ns', apiToken: 'tok' }),
      fetchVerticalModules: async () => [
        { name: 'worker.js', content: new TextEncoder().encode('export default {}'), contentType: 'application/javascript+module' },
      ],
      resolveVerticalRef: async () => deployment(),
      resolveVerticalVersion: async () => deployment(),
    });
    await host.admin.createTenant(staff, { id: t, slug: 'acme', name: 'acme' });
  });
  afterAll(async () => {
    await host.close();
    rmSync(dir, { recursive: true, force: true });
  });
  afterEach(() => vi.unstubAllGlobals());

  const pushed = async (version: string, imports: boolean, over?: string) => {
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
    const fd = new FormData();
    fd.set(
      'manifest',
      JSON.stringify(
        await heldManifest({
          version,
          entry: 'worker.js',
          compatibilityDate: '2025-01-01',
          doClasses: ['ScopeDO'],
          bindings: [{ type: 'durable_object_namespace', name: 'SCOPE', class_name: 'ScopeDO' }],
          digests: { manifest: `m-${version}`, permission: 'p1', migration: 'g1' },
          registry: {
            permissions: [],
            roles: [],
            entityGrants: [],
            imports: imports ? [{ from: 'acme/billing', type: 'invoice.paid', schemaVersion: 1, declaredBy: ['crm'] }] : [],
          },
          ...(imports ? { importDelivery: [{ from: 'acme/billing', type: 'invoice.paid', delivery: { attempts: 3 } }] } : {}),
        }),
      ),
    );
    fd.set('tenant', 'acme');
    fd.set('worker.js', new Blob(['export default {}'], { type: 'application/javascript+module' }), 'worker.js');
    const res = await api.request('/verticals/relay-imports/deploy', { method: 'POST', headers: auth, body: fd });
    expect(res.status, await res.clone().text()).toBe(201);
    const { id, verticalSlug } = (await res.json()) as { id: string; verticalSlug: string };
    // Importing differently is a permission change, which a promote over another version acknowledges.
    const review = over && (await (await api.request(`/verticals/${encodeURIComponent(verticalSlug)}/versions/${id}/migrations?base=${over}`, { headers: auth })).json()).review;
    const promoted = await api.request(`/verticals/${encodeURIComponent(verticalSlug)}/channels/prod/promote`, {
      method: 'POST',
      headers: { ...auth, 'content-type': 'application/json' },
      body: JSON.stringify({ versionId: id, ...(review ? { acknowledge: { permissionChange: true, review } } : {}) }),
    });
    expect(promoted.status, await promoted.clone().text()).toBe(200);
    return { id, verticalSlug };
  };
  /** The binding as the last upload to `script` carried it. */
  const sentTo = (script: string) =>
    ([...puts].reverse().find((p) => p.script === script)!.meta['bindings'] as { name: string }[]).filter((b) => b.name === RELAY_IMPORTS_BINDING);

  it("carries the version's imports on its push and its serve, and a serve of a version importing none drops them", async () => {
    const v1 = await pushed('1.0.0', true);
    const text = JSON.stringify([{ from: 'acme/billing', type: 'invoice.paid', delivery: { attempts: 3 } }]);
    for (const script of [deploymentRefFor(v1.verticalSlug, v1.id), stableDeploymentRefFor(v1.verticalSlug)]) {
      expect(sentTo(script), script).toEqual([{ type: 'plain_text', name: RELAY_IMPORTS_BINDING, text }]);
    }
    const v2 = await pushed('1.1.0', false, v1.id);
    expect(sentTo(stableDeploymentRefFor(v2.verticalSlug))).toEqual([]);
  });
});

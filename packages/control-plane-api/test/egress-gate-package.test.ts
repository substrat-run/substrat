import { createControlPlaneApi } from './setup/build-fixtures.js';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { SqliteScopeHost } from '@substrat-run/adapter-sqlite';
import { ulid } from '@substrat-run/kernel';
import { platformActorId, PLATFORM_PASSES_MODULE, PLATFORM_SCOPE_FACET_MODULE, tenantId } from '@substrat-run/contracts';
import { heldManifest } from './held-manifest.js';
import { createWfpUploader, DEV_ACTOR_HEADER, UNSAFE_devPlatformActorAuth } from '../src/index.js';
import { PLATFORM_EGRESS_GATE_MODULE, PLATFORM_EGRESS_GATE_SOURCE, PLATFORM_ENTRY_MODULE, PLATFORM_ENTRY_SOURCE } from '../src/platform-entry.generated.js';
import { withPlatformEntry } from '../src/platform-entry.js';

/**
 * #3476 M3: the egress gate is packaged (`PLATFORM_EGRESS_GATE_SOURCE`) and carried by no upload. No
 * bundle `withPlatformEntry` builds holds it, whatever the platform supplies beside the entry, and
 * no upload the routes send (a push, a promote, a rollback) holds it either: neither its module nor
 * its bytes, and the entry names nothing of it. Its behaviour is held in workerd, from these same
 * bytes (adapter-cloudflare `egress-gate/gate.test.ts`).
 */
const GATE_MARK = 'defineEgressGate';
const js = (name: string, text: string) => ({ name, content: new TextEncoder().encode(text), contentType: 'application/javascript+module' });
const textOf = (content: Uint8Array) => new TextDecoder().decode(content);

describe('the packaged egress gate is in no upload (#3476 M3)', () => {
  it('is a module of its own that exports the factory alone, and the entry names nothing of it', () => {
    expect(PLATFORM_EGRESS_GATE_SOURCE).toContain(GATE_MARK);
    expect(PLATFORM_ENTRY_SOURCE).not.toContain(GATE_MARK);
    expect(PLATFORM_ENTRY_SOURCE).not.toContain(PLATFORM_EGRESS_GATE_MODULE);
  });

  it.each([
    ['a plain bundle', {}],
    ['with the sweeper and the broker supplied', { supplySweeper: true, supplyBroker: true }],
    ['with the pass box supplied', { supplyPasses: true, extra: [js(PLATFORM_PASSES_MODULE, 'export {};')] }],
    ['with the scope facet supplied', { supplyScopeFacet: true, extra: [js(PLATFORM_SCOPE_FACET_MODULE, 'export default {};')] }],
  ])('withPlatformEntry, %s, adds no gate', (_what, over: { extra?: ReturnType<typeof js>[] } & Record<string, unknown>) => {
    const { extra = [], ...flags } = over;
    const out = withPlatformEntry({ entry: 'worker.js', modules: [js('worker.js', 'export default { fetch() { return new Response("ok") } }'), ...extra], ...flags });
    expect(out.modules.map((m) => m.name)).not.toContain(PLATFORM_EGRESS_GATE_MODULE);
    for (const m of out.modules) expect(textOf(m.content), m.name).not.toContain(GATE_MARK);
  });

  describe('through the routes', () => {
    const staff = platformActorId.parse(ulid());
    const auth = { [DEV_ACTOR_HEADER]: staff };
    let dir: string;
    let host: SqliteScopeHost;
    let app: ReturnType<typeof createControlPlaneApi>;
    /** Every module part of every script upload: its name and its text. */
    const uploaded: { script: string; name: string; text: string }[] = [];

    beforeAll(async () => {
      dir = mkdtempSync(join(tmpdir(), 'cp-egress-gate-package-'));
      host = new SqliteScopeHost({ dir });
      app = createControlPlaneApi({
        host,
        authenticate: UNSAFE_devPlatformActorAuth(),
        deployVertical: createWfpUploader({ accountId: 'acct', namespace: 'ns', apiToken: 'tok' }),
        fetchVerticalModules: async () => [
          { name: 'worker.js', content: new TextEncoder().encode('export default {}'), contentType: 'application/javascript+module' },
        ],
      });
      await host.admin.createTenant(staff, { id: tenantId.parse(ulid()), slug: 'acme', name: 'acme' });
    });
    afterAll(async () => {
      await host.close();
      rmSync(dir, { recursive: true, force: true });
    });
    afterEach(() => vi.unstubAllGlobals());

    const push = async (version: string) => {
      const fd = new FormData();
      fd.set('manifest', JSON.stringify(await heldManifest({
        version, entry: 'worker.js', compatibilityDate: '2025-01-01', doClasses: ['ScopeDO'],
        bindings: [{ type: 'durable_object_namespace', name: 'SCOPE', class_name: 'ScopeDO' }],
        digests: { manifest: `m-${version}`, permission: 'p1', migration: 'g1' },
        registry: { permissions: [], roles: [], entityGrants: [] },
        outbound: ['api.example.com'],
      })));
      fd.set('tenant', 'acme');
      fd.set('worker.js', new Blob(['export default {}'], { type: 'application/javascript+module' }), 'worker.js');
      const res = await app.request('/verticals/gate-package/deploy', { method: 'POST', headers: auth, body: fd });
      expect(res.status, await res.clone().text()).toBe(201);
      return (await res.json()) as { id: string; verticalSlug: string };
    };
    const promote = async (slug: string, versionId: string) => {
      const res = await app.request(`/verticals/${encodeURIComponent(slug)}/channels/prod/promote`, {
        method: 'POST',
        headers: { ...auth, 'content-type': 'application/json' },
        body: JSON.stringify({ versionId }),
      });
      expect(res.status, await res.clone().text()).toBe(200);
    };

    it('a push, a promote and a rollback upload no gate module and none of its bytes', async () => {
      vi.stubGlobal('fetch', vi.fn(async (url: string, init?: { method?: string; body?: FormData }) => {
        if (init?.method === 'PUT' && init.body instanceof FormData) {
          const script = decodeURIComponent(url.slice(url.lastIndexOf('/scripts/') + '/scripts/'.length).split('/')[0]!);
          for (const [name, part] of init.body.entries()) {
            if (name !== 'metadata' && part instanceof Blob) uploaded.push({ script, name, text: await part.text() });
          }
        }
        return new Response('{}', { status: 200 });
      }));
      const v1 = await push('1.0.0');
      const v2 = await push('1.1.0');
      await promote(v1.verticalSlug, v1.id);
      await promote(v1.verticalSlug, v2.id);
      await promote(v1.verticalSlug, v1.id);
      // Two version scripts and three serving uploads, each with the platform's entry in front.
      expect(new Set(uploaded.map((u) => u.script)).size).toBe(3);
      expect(uploaded.filter((u) => u.name === PLATFORM_ENTRY_MODULE).length).toBeGreaterThanOrEqual(5);
      expect(uploaded.map((u) => u.name)).not.toContain(PLATFORM_EGRESS_GATE_MODULE);
      for (const u of uploaded) expect(u.text, `${u.script}/${u.name}`).not.toContain(GATE_MARK);
    });
  });
});

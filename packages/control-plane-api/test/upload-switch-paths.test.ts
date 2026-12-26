import { createControlPlaneApi } from './setup/build-fixtures.js';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { SqliteScopeHost } from '@substrat-run/adapter-sqlite';
import { platformActorId, tenantId } from '@substrat-run/contracts';
import { ulid } from '@substrat-run/kernel';
import { createWfpUploader, DEV_ACTOR_HEADER, UNSAFE_devPlatformActorAuth, type VerticalBundle } from '../src/index.js';
import { heldManifest } from './held-manifest.js';

/**
 * K-69: the per-app switches (`SUBSTRAT_EXECUTOR_FIRST_DUE`, `SUBSTRAT_SWEEP_NET`) are decided by the
 * uploader from the app the bundle's reserved `SUBSTRAT_VERTICAL` binding names. So an app keeps them
 * across every upload only if every upload path hands the uploader that binding with the app's own slug.
 * The upload paths of a vertical's script, all through `deployVerticalScript`:
 *
 * - the push (the version's own script),
 * - the in-place serve (`serveVersionInPlace`): a promote, a rollback (a promote of an earlier version),
 *   a promote retried after a slow startup, a release into an earlier major, a store attach's re-serve,
 *   and the fleet walk re-wrapping a serving script,
 * - a named environment's serve (`serveEnvironmentClaimed`),
 * - a version's own script uploaded again onto itself (the re-wrap, `rewrapVersionScript`).
 *
 * A scope rebind moves a scope between scripts already uploaded and uploads nothing; the store
 * patcher and the wire-settings write resend a script's current bindings as they are.
 */
describe('every upload of an app gives it the same per-app switches (K-69)', () => {
  let dir: string;
  let host: SqliteScopeHost;
  let app: ReturnType<typeof createControlPlaneApi>;
  const staff = platformActorId.parse(ulid());
  const auth = { [DEV_ACTOR_HEADER]: staff };
  const uploads: { ref: string; bundle: VerticalBundle }[] = [];
  const sent = new Map<string, VerticalBundle['modules']>();

  beforeAll(() => {
    dir = mkdtempSync(join(tmpdir(), 'cp-upload-switch-paths-'));
    host = new SqliteScopeHost({ dir });
    app = createControlPlaneApi({
      host,
      authenticate: UNSAFE_devPlatformActorAuth(),
      deployVertical: async (ref: string, bundle: VerticalBundle) => {
        uploads.push({ ref, bundle });
        sent.set(ref, bundle.modules);
      },
      fetchVerticalModules: async (ref: string) => sent.get(ref) ?? [],
    });
  });
  afterAll(async () => {
    vi.unstubAllGlobals();
    await host.close();
    rmSync(dir, { recursive: true, force: true });
  });

  const push = async (tenant: string): Promise<string> => {
    const fd = new FormData();
    const manifest = await heldManifest({
      version: `0.1.${ulid().toLowerCase()}`,
      entry: 'worker.js',
      compatibilityDate: '2025-01-01',
      doClasses: ['ScopeDO'],
      bindings: [{ type: 'durable_object_namespace', name: 'SCOPE', class_name: 'ScopeDO' }],
      digests: { manifest: 'm', permission: 'p1', migration: 'g1' },
      registry: { permissions: [], roles: [], entityGrants: [] },
    });
    fd.set('manifest', JSON.stringify(manifest));
    fd.set('tenant', tenant);
    fd.set('worker.js', new Blob(['export default { fetch() { return new Response("ok") } }'], { type: 'application/javascript+module' }), 'worker.js');
    const res = await app.request('/verticals/crm/deploy', { method: 'POST', headers: auth, body: fd });
    expect(res.status, await res.clone().text()).toBe(201);
    return ((await res.json()) as { id: string }).id;
  };
  const promoted = async (slug: string, versionId: string) => {
    const res = await app.request(`/verticals/${encodeURIComponent(slug)}/channels/prod/promote`, {
      method: 'POST',
      headers: { ...auth, 'content-type': 'application/json' },
      body: JSON.stringify({ versionId }),
    });
    expect(res.status, await res.clone().text()).toBe(200);
  };
  /** The switch bindings the real uploader gives a bundle, with both settings naming `named`. */
  const switchesOf = async (bundle: VerticalBundle, named: string) => {
    let body: FormData | undefined;
    vi.stubGlobal('fetch', vi.fn(async (_url: unknown, init: { body?: FormData }) => {
      body = init.body;
      return new Response('{}', { status: 200 });
    }));
    const apps = new Set([named]);
    await createWfpUploader({ accountId: 'acct', namespace: 'ns', apiToken: 'tok', executorFirstDueApps: apps, sweepNet: { mode: 'compare', apps } })('ref', bundle);
    const meta = JSON.parse(await (body!.get('metadata') as File).text()) as { bindings: { name: string; text?: string }[] };
    return meta.bindings.filter((b) => b.name === 'SUBSTRAT_EXECUTOR_FIRST_DUE' || b.name === 'SUBSTRAT_SWEEP_NET');
  };

  it('a push, a promote, a second promote and a rollback each hand the uploader the app, so each is given both switches', async () => {
    const tenant = `switch-paths-${ulid().toLowerCase().slice(-6)}`;
    await host.admin.createTenant(staff, { id: tenantId.parse(ulid()), slug: tenant, name: tenant });
    const slug = `${tenant}/crm`;
    const v1 = await push(tenant);
    await promoted(slug, v1);
    const v2 = await push(tenant);
    await promoted(slug, v2);
    await promoted(slug, v1);
    // Two version scripts, then the serving script three times.
    expect(uploads.length).toBeGreaterThanOrEqual(5);
    const both = [
      { name: 'SUBSTRAT_EXECUTOR_FIRST_DUE', type: 'plain_text', text: 'alarm' },
      { name: 'SUBSTRAT_SWEEP_NET', type: 'plain_text', text: 'compare' },
    ];
    for (const { ref, bundle } of uploads) {
      expect({ ref, switches: await switchesOf(bundle, slug) }).toEqual({ ref, switches: both });
    }
  });

  it('every other upload site of a vertical’s script adds the app’s reserved binding, through the one upload function', () => {
    const source = readFileSync(new URL('../src/api.ts', import.meta.url), 'utf8');
    const sites = [...source.matchAll(/deployVerticalScript\(/g)].map((m) => m.index!);
    // The in-place serve, the environment serve, the push and the re-wrap.
    expect(sites).toHaveLength(4);
    for (const at of sites) {
      const call = source.slice(at, at + 1_500);
      expect(call, source.slice(at, at + 120)).toMatch(/scopeWorkBindings\(slug, '(?:live|preview)'\)/);
    }
    // No other path reaches the uploader: it is called directly only inside `deployVerticalScript`, and
    // nothing calls `options.deployVertical` itself.
    expect([...source.matchAll(/\bawait deploy\(ref, /g)]).toHaveLength(1);
    expect(source).not.toMatch(/[^\w.]deployVertical\(|\.deployVertical\(/);
  });
});

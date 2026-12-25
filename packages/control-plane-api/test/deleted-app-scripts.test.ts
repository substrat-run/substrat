import { createControlPlaneApi } from './setup/build-fixtures.js';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { SqliteScopeHost } from '@substrat-run/adapter-sqlite';
import { ulid } from '@substrat-run/kernel';
import { platformActorId, scopeId, tenantId } from '@substrat-run/contracts';
import { heldManifest } from './held-manifest.js';
import {
  createWfpScriptDeleter,
  createWfpUploader,
  DEV_ACTOR_HEADER,
  deletedAppScriptDeleteRefusal,
  majorServingRefFor,
  stableDeploymentRefFor,
  STALE_SERVING_SCRIPT_REASON,
  UNSAFE_devPlatformActorAuth,
} from '../src/index.js';

/**
 * #5254: deleting an app left its serving script in the namespace, and that script is named after the
 * slug alone. A push of the same slug then sent `new_tag: v1` for a script the runtime still held, and
 * every promote failed with a retryable-looking 502. Driven through the REAL uploader and deleter, with
 * Cloudflare stubbed at `fetch` as a namespace that keeps each script's tag and refuses a migration whose
 * `old_tag` is not the script's own, as the runtime does (412, code 10079).
 */
describe('a deleted app leaves no script its slug serves from (#5254)', () => {
  const ENTRY = 'export default {}';
  let dir: string;
  let host: SqliteScopeHost;
  let app: ReturnType<typeof createControlPlaneApi>;
  const staff = platformActorId.parse(ulid());
  const auth = { [DEV_ACTOR_HEADER]: staff };
  /** The namespace: each script's migration tag. */
  const namespace = new Map<string, string | null>();

  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), 'cp-deleted-app-scripts-'));
    host = new SqliteScopeHost({ dir });
    const cf = { accountId: 'acct', namespace: 'ns', apiToken: 'tok' };
    app = createControlPlaneApi({
      host,
      authenticate: UNSAFE_devPlatformActorAuth(),
      deployVertical: createWfpUploader(cf),
      deleteVerticalScript: createWfpScriptDeleter(cf),
      fetchVerticalModules: async () => [
        { name: 'worker.js', content: new TextEncoder().encode(ENTRY), contentType: 'application/javascript+module' },
      ],
    });
    await host.admin.createTenant(staff, { id: tenantId.parse(ulid()), slug: 'gone', name: 'gone' });
    vi.stubGlobal('fetch', vi.fn(async (url: string, init?: { method?: string; body?: FormData }) => {
      const script = decodeURIComponent(new URL(url).pathname.split('/scripts/')[1] ?? '');
      if (init?.method === 'DELETE') {
        if (!namespace.has(script)) return new Response('{}', { status: 404 });
        namespace.delete(script);
        return new Response('{}', { status: 200 });
      }
      if (init?.method === 'PUT' && init.body instanceof FormData) {
        const meta = JSON.parse(await (init.body.get('metadata') as File).text()) as { migrations?: { old_tag?: string; new_tag: string } };
        const m = meta.migrations;
        if (m && namespace.has(script) && (m.old_tag ?? null) !== namespace.get(script)) {
          return new Response(JSON.stringify({ success: false, errors: [{ code: 10079, message: 'migration tag precondition failed' }] }), { status: 412 });
        }
        namespace.set(script, m ? m.new_tag : (namespace.get(script) ?? null));
      }
      return new Response('{}', { status: 200 });
    }));
  });
  afterAll(async () => {
    vi.unstubAllGlobals();
    await host.close();
    rmSync(dir, { recursive: true, force: true });
  });

  const manifest = (version: string) => ({
    version,
    entry: 'worker.js',
    compatibilityDate: '2025-01-01',
    doClasses: ['ScopeDO'],
    bindings: [{ type: 'durable_object_namespace', name: 'SCOPE', class_name: 'ScopeDO' }],
    digests: { manifest: 'm1', permission: 'p1', migration: 'g1' },
    registry: { permissions: [], roles: [], entityGrants: [] },
  });
  const push = async (name: string, version: string): Promise<{ id: string; verticalSlug: string }> => {
    const fd = new FormData();
    fd.set('manifest', JSON.stringify(await heldManifest(manifest(version))));
    fd.set('tenant', 'gone');
    fd.set('worker.js', new Blob([ENTRY], { type: 'application/javascript+module' }), 'worker.js');
    const res = await app.request(`/verticals/${name}/deploy`, { method: 'POST', headers: auth, body: fd });
    expect(res.status, await res.clone().text()).toBe(201);
    return res.json();
  };
  const promote = (slug: string, versionId: string) =>
    app.request(`/verticals/${encodeURIComponent(slug)}/channels/prod/promote`, {
      method: 'POST',
      headers: { ...auth, 'content-type': 'application/json' },
      body: JSON.stringify({ versionId }),
    });
  const del = (slug: string) => app.request(`/verticals/${encodeURIComponent(slug)}`, { method: 'DELETE', headers: auth });

  it('deletes the serving script with the app, so the same slug pushed again promotes', async () => {
    const v1 = await push('again', '0.1.0');
    const slug = v1.verticalSlug;
    expect((await promote(slug, v1.id)).status).toBe(200);
    expect(namespace.get(stableDeploymentRefFor(slug))).toBe('v1');

    const gone = await del(slug);
    expect(gone.status, await gone.clone().text()).toBe(200);
    expect(await gone.json()).toMatchObject({ slug, deleted: true, scripts: { deleted: [stableDeploymentRefFor(slug)], kept: [] } });
    expect(namespace.has(stableDeploymentRefFor(slug))).toBe(false);

    const v2 = await push('again', '0.1.0');
    const res = await promote(slug, v2.id);
    expect(res.status, await res.clone().text()).toBe(200);
  });

  it('refuses a promote onto a script an earlier app of the slug left, in words a builder can act on', async () => {
    const v1 = await push('leftover', '0.1.0');
    // What an app deleted before #5254 left: the slug's serving script, at a later tag, and no record.
    namespace.set(stableDeploymentRefFor(v1.verticalSlug), 'v3');
    const res = await promote(v1.verticalSlug, v1.id);
    expect(res.status, await res.clone().text()).toBe(409);
    const body = (await res.json()) as { reason?: string; detail?: string; title?: string };
    expect(body.reason).toBe(STALE_SERVING_SCRIPT_REASON);
    expect(JSON.stringify(body)).toMatch(/earlier app named/);
    expect(JSON.stringify(body)).not.toMatch(/10079|precondition/);
  });
});

describe('deletedAppScriptDeleteRefusal: what keeps a deleted app\'s script (#5254)', () => {
  const slug = 'acme/crm';
  const stem = stableDeploymentRefFor(slug);
  const t = tenantId.parse(ulid());
  const s = scopeId.parse(ulid());
  const clear = { slug, registered: false, scopes: [], copies: [], environments: [] };

  it.each([
    ['the serving script', stem, {}, null],
    ['an earlier major\'s script', majorServingRefFor(slug, 1), {}, null],
    ['a script whose name is not the slug\'s alone', `${stem}-${ulid().toLowerCase()}`, {}, /not a script named after/],
    ['another app\'s script', stableDeploymentRefFor('acme/other'), {}, /not a script named after/],
    ['a slug registered again', stem, { registered: true }, /registered again/],
    ['a scope not reaped', stem, { scopes: [{ id: s, tenantId: t, status: 'archived', servingRef: stem }] }, /archived/],
    ['a reaped scope', stem, { scopes: [{ id: s, tenantId: t, status: 'reaped', servingRef: stem }] }, null],
    ['a copy not done', stem, { copies: [{ scopeId: s, scriptRef: stem, state: 'kept' }] }, /kept copy/],
    ['a done copy', stem, { copies: [{ scopeId: s, scriptRef: stem, state: 'done' }] }, null],
    ['an environment serving from it', stem, { environments: [{ serving: { ref: stem }, earlierMajors: [] }] }, /environment/],
  ] as const)('%s', (_name, ref, over, expected) => {
    const refusal = deletedAppScriptDeleteRefusal({ ...clear, ...over, ref } as Parameters<typeof deletedAppScriptDeleteRefusal>[0]);
    if (expected === null) expect(refusal).toBeNull();
    else expect(refusal).toMatch(expected);
  });
});

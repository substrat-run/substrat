import { createControlPlaneApi } from './setup/build-fixtures.js';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { SqliteScopeHost } from '@substrat-run/adapter-sqlite';
import { SIGN_IN_RECORDS_MOVE_ID, ulid } from '@substrat-run/kernel';
import { platformActorId, scopeId, tenantId } from '@substrat-run/contracts';
import { heldManifest } from './held-manifest.js';
import {
  ControlPlaneError,
  createWfpScriptDeleter,
  createWfpUploader,
  DEV_ACTOR_HEADER,
  deletedAppScriptDeleteRefusal,
  majorServingRefFor,
  stableDeploymentRefFor,
  UNRECORDED_SERVING_SCRIPT_REASON,
  UNSAFE_devPlatformActorAuth,
  type VerticalClient,
} from '../src/index.js';

/**
 * #5254: deleting an app left its serving script in the namespace, and that script is named after the
 * slug alone. A push of the same slug then sent `new_tag: v1` for a script the runtime still held, and
 * every promote failed with a retryable-looking 502. Driven through the REAL uploader and deleter, with
 * Cloudflare stubbed at `fetch` as a namespace that keeps each script's tag and refuses a migration whose
 * `old_tag` is not the script's own, as the runtime does (412, code 10079).
 */
describe('a deleted app leaves no script its slug serves from (#5254)', () => {
  const t = tenantId.parse(ulid());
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
    await host.admin.createTenant(staff, { id: t, slug: 'gone', name: 'gone' });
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

  const manifest = (version: string, own: readonly string[]) => ({
    version,
    entry: 'worker.js',
    compatibilityDate: '2025-01-01',
    doClasses: ['ScopeDO', ...own],
    bindings: [{ type: 'durable_object_namespace', name: 'SCOPE', class_name: 'ScopeDO' }, ...own.map((cls) => ({ type: 'durable_object_namespace', name: 'OWN', class_name: cls }))],
    digests: { manifest: 'm1', permission: 'p1', migration: 'g1' },
    registry: { permissions: [], roles: [], entityGrants: [] },
  });
  const push = async (name: string, version: string, own: readonly string[] = []): Promise<{ id: string; verticalSlug: string }> => {
    const fd = new FormData();
    fd.set('manifest', JSON.stringify(await heldManifest(manifest(version, own))));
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

    // Sign-in records a removed scope left on the script go with it.
    const removed = scopeId.parse(ulid());
    await host.provisionScope(staff, { tenantId: t, scopeId: removed, vertical: slug });
    await host.admin.archiveScope(staff, t, removed);
    await host.admin.reapScope(staff, t, removed, { force: true });
    await host.admin.settleScopeScriptCopy(staff, t, removed, stableDeploymentRefFor(slug), SIGN_IN_RECORDS_MOVE_ID, 'eligible');

    const gone = await del(slug);
    expect(gone.status, await gone.clone().text()).toBe(200);
    expect(await gone.json()).toMatchObject({ slug, deleted: true, scripts: { deleted: [stableDeploymentRefFor(slug)], kept: [] } });
    expect(namespace.has(stableDeploymentRefFor(slug))).toBe(false);
    expect(await host.admin.listScopeScriptCopies(staff, { tenantId: t, scopeId: removed })).toMatchObject([{ state: 'done' }]);

    const v2 = await push('again', '0.1.0');
    const res = await promote(slug, v2.id);
    expect(res.status, await res.clone().text()).toBe(200);
  });

  it('leaves what a removed scope left on a script not found to the list of scripts, and the team ends by it in one run', async () => {
    const team = tenantId.parse(ulid());
    await host.admin.createTenant(staff, { id: team, slug: 'gone-first', name: 'gone-first' });
    const v = await push('gone-first', '0.1.0');
    const ref = stableDeploymentRefFor(v.verticalSlug);
    expect((await promote(v.verticalSlug, v.id)).status).toBe(200);
    const removed = scopeId.parse(ulid());
    await host.provisionScope(staff, { tenantId: team, scopeId: removed, vertical: v.verticalSlug });
    await host.admin.archiveScope(staff, team, removed);
    await host.admin.reapScope(staff, team, removed, { force: true });
    await host.admin.settleScopeScriptCopy(staff, team, removed, ref, SIGN_IN_RECORDS_MOVE_ID, 'eligible');
    namespace.delete(ref);
    expect(await (await del(v.verticalSlug)).json()).toMatchObject({ scripts: { deleted: [], kept: [] } });
    const left = async () => (await host.admin.listScopeScriptCopies(staff, { tenantId: team, scopeId: removed })).map((c) => c.state);
    expect(await left()).toEqual(['eligible']);

    await host.admin.setTenantStatus(staff, team, 'deleting');
    const none = async () => { throw new ControlPlaneError(502, 'app unreachable during sign-in-records clear: Worker not found.'); };
    const listNamespaceScripts = vi.fn(async (): Promise<readonly string[]> => ['another']);
    const removal = createControlPlaneApi({
      host, authenticate: UNSAFE_devPlatformActorAuth(), listNamespaceScripts,
      resolveVerticalRef: async () => new Proxy({ scriptRef: ref }, { get: (of, key) => (key in of ? ref : key === 'then' ? undefined : none) }) as unknown as VerticalClient,
    });
    const end = () => removal.request(`/tenants/${team}/reap`, { method: 'POST', headers: { ...auth, 'content-type': 'application/json' }, body: JSON.stringify({ backup: false }) });
    listNamespaceScripts.mockResolvedValueOnce(['another', ref]);
    expect([(await end()).ok, await left(), (await host.admin.getTenant(staff, team))?.status]).toEqual([false, ['eligible'], 'deleting']);
    const ended = await end();
    expect([ended.status, await left(), (await host.admin.getTenant(staff, team))?.status], await ended.text()).toEqual([200, ['done'], 'reaped']);
  });

  it('keeps the scripts of an app older than what the ledger covers, where they hold more than its scopes\' stores', async () => {
    const directory = (host as unknown as { directory: { prepare(q: string): { run(...a: unknown[]): unknown } } }).directory;
    for (const [name, own, kept] of [['old-own', ['OwnDO'], true], ['old-plain', [], false]] as const) {
      const v = await push(name, '0.1.0', own);
      const ref = stableDeploymentRefFor(v.verticalSlug);
      expect((await promote(v.verticalSlug, v.id)).status).toBe(200);
      directory.prepare('UPDATE verticals SET created_at = ? WHERE slug = ?').run('2026-10-01T00:00:00.000Z', v.verticalSlug);
      expect(await (await del(v.verticalSlug)).json()).toMatchObject({
        scripts: kept ? { deleted: [], kept: [{ ref, reason: expect.stringMatching(/older than the record of moves/) }] } : { deleted: [ref], kept: [] },
      });
      expect(namespace.has(ref)).toBe(kept);
    }
  });

  it('keeps a script another registered app records', async () => {
    const a = await push('held-a', '0.1.0');
    const b = await push('held-b', '0.1.0');
    const ref = stableDeploymentRefFor(a.verticalSlug);
    namespace.set(ref, 'v1');
    await host.admin.setVerticalServing(staff, b.verticalSlug, { ref, versionId: b.id, doClasses: ['ScopeDO'], migrationTag: 'v1' }, null);

    const gone = await del(a.verticalSlug);
    expect(gone.status, await gone.clone().text()).toBe(200);
    expect(await gone.json()).toMatchObject({ scripts: { deleted: [], kept: [{ ref, reason: expect.stringMatching(/registered app/) }] } });
    expect(namespace.has(ref)).toBe(true);
  });

  it('keeps a script a copy names, whatever app the copy\'s scope is bound to now', async () => {
    const a = await push('copied-a', '0.1.0');
    const b = await push('copied-b', '0.1.0');
    const ref = stableDeploymentRefFor(a.verticalSlug);
    namespace.set(ref, 'v1');
    // A scope of another app whose only copy of some data is still on the deleted app's script, as a
    // rebind that abandons the data or moves off a deployment without a stamped export leaves it.
    const tenant = (await host.admin.listTenants(staff)).find((x) => x.slug === 'gone')!.id;
    const s = scopeId.parse(ulid());
    await host.provisionScope(staff, { tenantId: tenant, scopeId: s, vertical: b.verticalSlug });
    expect(await host.admin.backfillScopeScriptCopy(staff, tenant, s, ref)).toBe('recorded');

    const gone = await del(a.verticalSlug);
    expect(gone.status, await gone.clone().text()).toBe(200);
    expect(await gone.json()).toMatchObject({ scripts: { deleted: [], kept: [{ ref, reason: expect.stringMatching(/retained copy/) }] } });
    expect(namespace.has(ref)).toBe(true);
  });

  it.each([
    ['its first read', 'raced', 1],
    // #5265: the last read before the delete. The registry is read after the holds, so a promote that lands
    // while the holds are read is in it.
    ['the read immediately before the delete', 'raced-last', 2],
  ] as const)('keeps the script a promote of the same slug creates during %s of the directory', async (_name, name, call) => {
    const a = await push(name, '0.1.0');
    const ref = stableDeploymentRefFor(a.verticalSlug);
    expect(namespace.has(ref)).toBe(false);
    // The same slug pushed again and promoted while the guard reads the directory: that first promote
    // creates the script, and nothing about it is in the holds the read answers.
    const list = host.admin.scriptHolds.bind(host.admin);
    const race = async (...args: Parameters<typeof list>) => {
      const again = await push(name, '0.1.0');
      const promoted = await promote(again.verticalSlug, again.id);
      expect(promoted.status, await promoted.clone().text()).toBe(200);
      return list(...args);
    };
    const spy = vi.spyOn(host.admin, 'scriptHolds');
    if (call === 2) spy.mockImplementationOnce(list);
    spy.mockImplementationOnce(race);
    try {
      const gone = await del(a.verticalSlug);
      expect(gone.status, await gone.clone().text()).toBe(200);
      expect(await gone.json()).toMatchObject({ scripts: { deleted: [], kept: [{ ref, reason: expect.stringMatching(/registered app/) }] } });
      expect(namespace.get(ref)).toBe('v1');
    } finally {
      spy.mockRestore();
    }
  });

  // #5265: one case per holder the read by script name answers for, each in a tenant other than the app's,
  // planted in the directory as another app's scope, copy or environment would leave it.
  const directory = () => (host as unknown as { directory: { prepare(sql: string): { run(...a: unknown[]): unknown } } }).directory;
  const otherTenant = (): string => {
    const id = ulid();
    directory().prepare("INSERT INTO tenants (tenant_id, slug, name, status, created_at) VALUES (?, ?, 'other', 'active', ?)")
      .run(id, `other-${id.toLowerCase()}`, new Date().toISOString());
    return id;
  };
  const scopeIn = (tenant: string, status: string, servingRef: string | null): string => {
    const id = ulid();
    directory().prepare("INSERT INTO scopes (scope_id, tenant_id, slug, kind, name, vertical, status, serving_ref, created_at) VALUES (?, ?, ?, 'install', 'n', 'acme/other', ?, ?, ?)")
      .run(id, tenant, `s-${id.toLowerCase()}`, status, servingRef, new Date().toISOString());
    return id;
  };
  const doneCopy = (tenant: string, scope: string, ref: string) =>
    directory().prepare("INSERT INTO scope_script_copies (tenant_id, scope_id, script_ref, move_id, state) VALUES (?, ?, ?, ?, 'done')").run(tenant, scope, ref, ulid());
  it.each([
    ['an active scope of another app served from it', 'holder-active', (ref: string) => { scopeIn(otherTenant(), 'active', ref); }, /\(active\) is served from it/],
    ['an archived scope of another app served from it', 'holder-archived', (ref: string) => { scopeIn(otherTenant(), 'archived', ref); }, /\(archived\) is served from it/],
    ['an environment in another tenant serving from it', 'holder-env', (ref: string) => {
      directory().prepare("INSERT INTO app_environments (tenant_id, vertical, name, created_at, created_by, serving_ref) VALUES (?, 'acme/other', 'staging', ?, 'x', ?)")
        .run(otherTenant(), new Date().toISOString(), ref);
    }, /registered app/],
    ['a done copy of a live scope', 'holder-done-live', (ref: string) => { const t = otherTenant(); doneCopy(t, scopeIn(t, 'active', null), ref); }, /has a copy on it and is active/],
    ['a done copy of a reaped scope', 'holder-done-reaped', (ref: string) => { const t = otherTenant(); doneCopy(t, scopeIn(t, 'reaped', ref), ref); }, null],
    // An environment's earlier majors that do not read as a list: a hold where the text may name the script,
    // and nothing anywhere else, so one bad record cannot keep every app's scripts.
    ['an unreadable earlier-majors record naming it', 'holder-unread-named', (ref: string) => {
      directory().prepare("INSERT INTO app_environments (tenant_id, vertical, name, created_at, created_by, earlier_majors) VALUES (?, 'acme/else', 'staging', ?, 'x', ?)")
        .run(otherTenant(), new Date().toISOString(), `[{"major":1,"ref":"${ref}"`);
    }, /could not be read: .*earlier majors naming the scripts/],
    ['an unreadable earlier-majors record naming another script', 'holder-unread-other', () => {
      directory().prepare("INSERT INTO app_environments (tenant_id, vertical, name, created_at, created_by, earlier_majors) VALUES (?, 'acme/else', 'staging', ?, 'x', ?)")
        .run(otherTenant(), new Date().toISOString(), `[{"major":1,"ref":"elsewhere-${ulid().toLowerCase()}"`);
    }, null],
  ] as const)('the delete judges %s (#5265)', async (_name, app, plant, kept) => {
    const a = await push(app, '0.1.0');
    const ref = stableDeploymentRefFor(a.verticalSlug);
    namespace.set(ref, 'v1');
    plant(ref);
    const gone = await del(a.verticalSlug);
    expect(gone.status, await gone.clone().text()).toBe(200);
    if (kept === null) {
      expect(await gone.json()).toMatchObject({ scripts: { deleted: [ref], kept: [] } });
      expect(namespace.has(ref)).toBe(false);
    } else {
      expect(await gone.json()).toMatchObject({ scripts: { deleted: [], kept: [{ ref, reason: expect.stringMatching(kept) }] } });
      expect(namespace.has(ref)).toBe(true);
    }
  });

  it('reads the directory by script name, whatever the number of tenants (#5265)', async () => {
    // More tenants than a walk of two reads per tenant fits in one request, written in one batch.
    const now = new Date().toISOString();
    const db = (host as unknown as { directory: { prepare(sql: string): { run(...a: unknown[]): unknown } } }).directory;
    const insert = db.prepare("INSERT INTO tenants (tenant_id, slug, name, status, created_at) VALUES (?, ?, ?, 'active', ?)");
    for (let i = 0; i < 250; i++) insert.run(ulid(), `many-${i}`, `many-${i}`, now);
    const a = await push('many', '0.1.0');
    expect((await promote(a.verticalSlug, a.id)).status).toBe(200);
    const perTenant = [vi.spyOn(host.admin, 'listScopes'), vi.spyOn(host.admin, 'listScopeScriptCopies'), vi.spyOn(host.admin, 'listTenants')];
    try {
      const gone = await del(a.verticalSlug);
      expect(gone.status, await gone.clone().text()).toBe(200);
      expect(await gone.json()).toMatchObject({ scripts: { deleted: [stableDeploymentRefFor(a.verticalSlug)], kept: [] } });
      for (const spy of perTenant) expect(spy).not.toHaveBeenCalled();
    } finally {
      for (const spy of perTenant) spy.mockRestore();
    }
  });

  it('keeps a script an environment in any tenant records, and keeps every script on a read that fills its page', async () => {
    const a = await push('env-held', '0.1.0');
    const ref = stableDeploymentRefFor(a.verticalSlug);
    namespace.set(ref, 'v1');
    const db = (host as unknown as { directory: { prepare(sql: string): { run(...a: unknown[]): unknown } } }).directory;
    const other = ulid();
    db.prepare("INSERT INTO tenants (tenant_id, slug, name, status, created_at) VALUES (?, 'env-other', 'env-other', 'active', ?)").run(other, new Date().toISOString());
    db.prepare("INSERT INTO app_environments (tenant_id, vertical, name, created_at, created_by, earlier_majors) VALUES (?, 'acme/else', 'staging', ?, 'x', ?)")
      .run(other, new Date().toISOString(), JSON.stringify([{ major: 1, ref }]));
    expect((await host.admin.scriptHolds(staff, { refs: [ref], vertical: a.verticalSlug, limit: 10 })).environmentRefs).toEqual([ref]);
    // A statement answering as many rows as the page holds is refused, never read as the whole answer.
    await expect(host.admin.scriptHolds(staff, { refs: [ref], vertical: a.verticalSlug, limit: 1 })).rejects.toThrow(/1 or more environments/);

    const gone = await del(a.verticalSlug);
    expect(gone.status, await gone.clone().text()).toBe(200);
    expect(await gone.json()).toMatchObject({ scripts: { deleted: [], kept: [{ ref, reason: expect.stringMatching(/registered app/) }] } });
    expect(namespace.has(ref)).toBe(true);
  });

  it('refuses a promote onto a script the platform has no record of, in words a builder can act on', async () => {
    const v1 = await push('leftover', '0.1.0');
    // A script of the slug's name at a later tag, and no serving record: what a delete before #5254 left.
    namespace.set(stableDeploymentRefFor(v1.verticalSlug), 'v3');
    const res = await promote(v1.verticalSlug, v1.id);
    expect(res.status, await res.clone().text()).toBe(409);
    const body = (await res.json()) as { reason?: string; detail?: string; title?: string };
    expect(body.reason).toBe(UNRECORDED_SERVING_SCRIPT_REASON);
    expect(JSON.stringify(body)).toMatch(/already exists and the platform has no record of it/);
    expect(JSON.stringify(body)).not.toMatch(/[Dd]elete this app/);
    expect(JSON.stringify(body)).not.toMatch(/10079|precondition/);
  });
});

describe('deletedAppScriptDeleteRefusal: what keeps a deleted app\'s script (#5254)', () => {
  const slug = 'acme/crm';
  const stem = stableDeploymentRefFor(slug);
  const t = tenantId.parse(ulid());
  const s = scopeId.parse(ulid());
  const clear = { slug, registeredRefs: new Set<string>(), scopes: [], copies: [] };
  const scope = (status: string, over: object = {}) => ({ id: s, tenantId: t, status, servingRef: null, vertical: slug, ...over });

  it.each([
    ['the serving script', stem, {}, null],
    ['an earlier major\'s script', majorServingRefFor(slug, 1), {}, null],
    ['a script whose name is not the slug\'s alone', `${stem}-${ulid().toLowerCase()}`, {}, /not a script named after/],
    ['another app\'s script', stableDeploymentRefFor('acme/other'), {}, /not a script named after/],
    ['a registered app derives or records it', stem, { registeredRefs: new Set([stem]) }, /registered app/],
    ['a scope of the slug not reaped', stem, { scopes: [scope('archived')] }, /archived/],
    ['a reaped scope served from it', stem, { scopes: [scope('reaped', { servingRef: stem })] }, null],
    ['another app\'s scope served from it', stem, { scopes: [scope('active', { vertical: 'acme/other', servingRef: stem })] }, /served from it/],
    ['a copy not done, of another app\'s scope', stem, { scopes: [scope('active', { vertical: 'acme/other' })], copies: [{ tenantId: t, scopeId: s, scriptRef: stem, state: 'kept' }] }, /kept copy/],
    ['a done copy of a reaped scope', stem, { scopes: [scope('reaped')], copies: [{ tenantId: t, scopeId: s, scriptRef: stem, state: 'done' }] }, null],
    ['a stranded copy of a reaped scope (#5537)', stem, { scopes: [scope('reaped')], copies: [{ tenantId: t, scopeId: s, scriptRef: stem, state: 'stranded' }] }, null],
    ['sign-in records a removed scope left there', stem, { copies: [{ tenantId: t, scopeId: s, scriptRef: stem, moveId: SIGN_IN_RECORDS_MOVE_ID, state: 'eligible' }] }, null],
    ['a done copy of a live scope', stem, { scopes: [scope('active', { vertical: 'acme/other' })], copies: [{ tenantId: t, scopeId: s, scriptRef: stem, state: 'done' }] }, /is active/],
    ['a done copy of a scope no longer listed', stem, { copies: [{ tenantId: t, scopeId: s, scriptRef: stem, state: 'done' }] }, /not listed/],
  ] as const)('%s', (_name, ref, over, expected) => {
    const refusal = deletedAppScriptDeleteRefusal({ ...clear, ...over, ref } as Parameters<typeof deletedAppScriptDeleteRefusal>[0]);
    if (expected === null) expect(refusal).toBeNull();
    else expect(refusal).toMatch(expected);
  });
});

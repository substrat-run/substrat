import { createControlPlaneApi } from './setup/build-fixtures.js';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { SqliteScopeHost } from '@substrat-run/adapter-sqlite';
import { CARRIED_AWAY_KEY, previewScopeSlug, ulid } from '@substrat-run/kernel';
import {
  FACET_SCOPES_NEED_CLASS_REASON, PLATFORM_SCOPE_FACET_KEY, PLATFORM_SCOPE_FACET_MODULE, platformActorId, scopeId, SUPERVISED_SCOPE_CLASS, tenantId,
  type ScopeId, type TenantId,
} from '@substrat-run/contracts';
import { ControlPlaneError, DEV_ACTOR_HEADER, UNSAFE_devPlatformActorAuth, type VerticalBundle, type VerticalClient } from '../src/index.js';
import { heldManifest } from './held-manifest.js';
import { NO_SERVICE_ACCOUNTS } from './no-service-accounts.js';

/**
 * scope-facets.md §5: a script whose version serves every scope from a facet, with no object form, takes another version
 * of that form only while it holds a scope or a copy of one. Through the real push, promote and environment serve routes;
 * the uploader keeps what each script was sent, which a version's form is read back from where its push recorded none.
 */
describe('a script that serves every scope from a facet takes only a version that does', () => {
  const staff = platformActorId.parse(ulid());
  const auth = { [DEV_ACTOR_HEADER]: staff };
  const json = { ...auth, 'content-type': 'application/json' };
  let dir: string;
  let host: SqliteScopeHost;
  let app: ReturnType<typeof createControlPlaneApi>;
  const uploads: string[] = [];
  const sent = new Map<string, VerticalBundle['modules']>();
  const unreadable = new Set<string>();
  /** Scripts that are read and hold no module. */
  const empty = new Set<string>();
  const asked: string[] = [];
  /** What a scope's script answers of its form; one that is not named does not answer. */
  const stands = new Map<string, 'object' | 'supervised'>();
  /** What the mark on a scope's store names, where it has one. */
  const marks = new Map<string, string>();
  const deployment = {
    exportScope: async () => [],
    exportScopeStamped: async () => ({ tables: [], loadStamp: null, revision: null }),
    databaseSize: async () => 1024,
    ...NO_SERVICE_ACCOUNTS,
    restoreScope: async () => ({ tables: 0 }),
    seatEnvironment: async () => undefined,
    configureInstance: async () => undefined,
    listScopeTables: async () => [],
    loadMarker: async () => 'unfenced',
    wipeCarriedCopy: async () => 'unfenced',
    keptCopy: async () => null,
    facetMoveState: async (s: string) => {
      asked.push(s);
      const cls = stands.get(s);
      if (!cls) throw new ControlPlaneError(501, 'no facet moves');
      return { class: cls, registration: null };
    },
    readTombstoneTable: async (s: string) => ({
      columns: ['key', 'value'], rows: marks.has(s) ? [[CARRIED_AWAY_KEY, JSON.stringify({ to: marks.get(s), at: '2026-12-26T00:00:00.000Z' })]] : [],
    }),
  } as unknown as VerticalClient;

  beforeAll(() => {
    dir = mkdtempSync(join(tmpdir(), 'cp-supervised-form-'));
    host = new SqliteScopeHost({ dir });
    app = createControlPlaneApi({
      host,
      authenticate: UNSAFE_devPlatformActorAuth(),
      humanStaffActor: async () => staff,
      deployVertical: async (ref: string, bundle: VerticalBundle) => { uploads.push(ref); sent.set(ref, bundle.modules); },
      fetchVerticalModules: async (ref: string) => {
        if (unreadable.has(ref)) throw new Error('not readable');
        return empty.has(ref) ? [] : (sent.get(ref) ?? []);
      },
      deleteVerticalScript: async () => undefined,
      resolveVerticalRef: async () => deployment,
      resolveVerticalVersion: async () => deployment,
      platformBaseDomains: ['global.substrat.run'],
      scopeFacetApps: 'all',
    });
  });
  afterAll(async () => {
    await host.close();
    rmSync(dir, { recursive: true, force: true });
  });
  beforeEach(() => { asked.length = 0; stands.clear(); unreadable.clear(); empty.clear(); });

  type Form = 'supervised' | 'new-supervised' | 'object';
  const push = async (tenant: string, form: Form): Promise<string> => {
    const both = form === 'new-supervised';
    const fd = new FormData();
    fd.set('manifest', JSON.stringify(await heldManifest({
      version: `0.1.${ulid().toLowerCase()}`,
      entry: 'worker.js',
      compatibilityDate: '2025-01-01',
      doClasses: ['ScopeDO', ...(both ? [SUPERVISED_SCOPE_CLASS] : [])],
      bindings: [
        { type: 'durable_object_namespace', name: 'SCOPE', class_name: 'ScopeDO' },
        ...(both ? [{ type: 'durable_object_namespace', name: 'SCOPE_SUPERVISED', class_name: SUPERVISED_SCOPE_CLASS }] : []),
      ],
      digests: { manifest: 'm', permission: 'p1', migration: 'g1' },
      registry: { permissions: [], roles: [], entityGrants: [] },
    })));
    fd.set('tenant', tenant);
    const reads = form === 'object' ? '' : `globalThis[Symbol.for("${PLATFORM_SCOPE_FACET_KEY}")]; `;
    fd.set('worker.js', new Blob([`${reads}export default { fetch() { return new Response("ok") } }`], { type: 'application/javascript+module' }), 'worker.js');
    if (form !== 'object') fd.set(PLATFORM_SCOPE_FACET_MODULE, new Blob(['export class ScopeFacet {}'], { type: 'text/plain' }), PLATFORM_SCOPE_FACET_MODULE);
    const res = await app.request('/verticals/desk/deploy', { method: 'POST', headers: auth, body: fd });
    expect(res.status, await res.clone().text()).toBe(201);
    return ((await res.json()) as { id: string }).id;
  };
  /** As a version whose push recorded no form, pushed at `at` where that is given. */
  const unrecorded = (versionId: string, at?: string) => {
    const db = (host as unknown as { directory: { prepare(q: string): { get(...a: unknown[]): unknown; run(...a: unknown[]): unknown } } }).directory;
    const { manifest_json } = db.prepare('SELECT manifest_json FROM vertical_versions WHERE id = ?').get(versionId) as { manifest_json: string };
    const { platformScopeFacet: _, platformBrokerFacet: __, ...rest } = JSON.parse(manifest_json) as Record<string, unknown>;
    db.prepare('UPDATE vertical_versions SET manifest_json = ? WHERE id = ?').run(JSON.stringify(rest), versionId);
    if (at) db.prepare('UPDATE vertical_versions SET created_at = ? WHERE id = ?').run(at, versionId);
  };
  const promote = async (slug: string, versionId: string) => {
    const base = (await host.admin.listChannels(staff, slug)).find((ch) => ch.channel === 'prod')?.versionId;
    let acknowledge: object | undefined;
    if (base && base !== versionId) {
      const shown = await app.request(`/verticals/${encodeURIComponent(slug)}/versions/${versionId}/migrations?base=${base}`, { headers: auth });
      acknowledge = { migrationChange: true, review: ((await shown.json()) as { review: object }).review, withoutCopy: true };
    }
    return app.request(`/verticals/${encodeURIComponent(slug)}/channels/prod/promote`, {
      method: 'POST', headers: json, body: JSON.stringify({ versionId, ...(acknowledge ? { acknowledge } : {}) }),
    });
  };
  const install = async (t: TenantId, slug: string, ref: string): Promise<ScopeId> => {
    const s = scopeId.parse(ulid());
    await host.provisionScope(staff, { tenantId: t, scopeId: s, vertical: slug });
    await host.admin.activateScope(staff, t, s);
    await host.admin.setScopeServingRef(staff, t, s, ref);
    return s;
  };
  /** An app served at a version of `form`, with one install on its script. */
  const world = async (form: Form, installs = 1) => {
    const tenant = `form-${ulid().toLowerCase()}`;
    const t = tenantId.parse(ulid());
    await host.admin.createTenant(staff, { id: t, slug: tenant, name: tenant });
    const slug = `${tenant}/desk`;
    const running = await push(tenant, form);
    const first = await promote(slug, running);
    expect(first.status, await first.clone().text()).toBe(200);
    const ref = (await host.admin.verticalServing(staff, slug))!.ref;
    const scopes: ScopeId[] = [];
    for (let i = 0; i < installs; i++) scopes.push(await install(t, slug, ref));
    return { tenant, t, slug, running, ref, scopes };
  };
  const archiveOf = async (slug: string, id: string) => (await host.admin.getVersion(staff, id, slug))!.deploymentRef!;
  const refused = async (w: { slug: string; running: string }, versionId: string, text: string) => {
    const before = uploads.length;
    const res = await promote(w.slug, versionId);
    const body = (await res.json()) as { error: string; reason?: string };
    expect([res.status, body.reason], body.error).toEqual([409, FACET_SCOPES_NEED_CLASS_REASON]);
    expect(body.error).toContain(text);
    expect(uploads.length).toBe(before);
    expect((await host.admin.listChannels(staff, w.slug)).find((ch) => ch.channel === 'prod')?.versionId).toBe(w.running);
  };
  const served = async (slug: string, versionId: string) => {
    const res = await promote(slug, versionId);
    expect(res.status, await res.clone().text()).toBe(200);
  };

  it.each(['object', 'new-supervised'] as const)('refuses a version of the form %s over an install, asks no scope, and serves another of its own form', async (form) => {
    const w = await world('supervised');
    await refused(w, await push(w.tenant, form), 'the script holds 1 install.');
    expect(asked).toEqual([]);
    await served(w.slug, await push(w.tenant, 'supervised'));
  });

  it.each([
    ['from before the form existed', '2026-11-20T00:00:00.000Z'],
    ['from after it', undefined],
  ])('refuses an object-form version with no record, %s', async (_name, at) => {
    const w = await world('supervised');
    const back = await push(w.tenant, 'object');
    unrecorded(back, at);
    await refused(w, back, 'the script holds 1 install.');
  });

  it('counts an install that no script and no version is on record for, as one that could not be read', async () => {
    const w = await world('supervised', 0);
    const s = await install(w.t, w.slug, w.ref);
    (host as unknown as { directory: { prepare(q: string): { run(...a: unknown[]): unknown } } }).directory
      .prepare('UPDATE scopes SET serving_ref = NULL, vertical_version_id = NULL WHERE scope_id = ?').run(s);
    await refused(w, await push(w.tenant, 'object'), 'where 1 install keeps its data could not be read');
  });

  it('reads the running version\'s bundle where its push recorded no form', async () => {
    const w = await world('supervised');
    unrecorded(w.running);
    await refused(w, await push(w.tenant, 'object'), 'the script holds 1 install.');
    expect(asked).toEqual([]);
  });

  it('refuses it over the copy of an install served elsewhere, and while one is on its way, and serves it once the copy was emptied', async () => {
    const w = await world('supervised', 0);
    const s = await install(w.t, w.slug, `${w.ref}-elsewhere`);
    const move = ulid();
    await host.admin.recordScopeScriptCopy(staff, w.t, s, w.ref, move, { role: 'source' });
    const object = await push(w.tenant, 'object');
    await refused(w, object, 'a move of 1 install to or from this script is under way');
    await host.admin.settleScopeScriptCopy(staff, w.t, s, w.ref, move, 'retained', { loadStamp: null, revision: null });
    for (const mark of [undefined, 'scope-class:object']) {
      if (mark) marks.set(s, mark);
      await refused(w, object, 'the script holds 1 old copy of installs that were moved to another script.');
    }
    // Emptied, and its entry kept for the sign-in records the script still has.
    marks.set(s, 'another-script');
    await served(w.slug, object);
  });

  it('an app in the object form is promoted as before, recorded or not, and no scope of it is asked', async () => {
    const w = await world('object', 2);
    unrecorded(w.running);
    const next = await push(w.tenant, 'object');
    unrecorded(next);
    await served(w.slug, next);
    await served(w.slug, await push(w.tenant, 'object'));
    expect(asked).toEqual([]);
  });

  it('asks the scopes only where the running version\'s bundle cannot be read: in an object is served, in a facet or silent is refused', async () => {
    const w = await world('supervised');
    unrecorded(w.running);
    unreadable.add(await archiveOf(w.slug, w.running));
    const object = await push(w.tenant, 'object');
    await refused(w, object, 'could not be read');
    unreadable.clear();
    empty.add(await archiveOf(w.slug, w.running));
    await refused(w, object, 'could not be read');
    stands.set(w.scopes[0]!, 'supervised');
    await refused(w, object, 'the script holds 1 install.');
    stands.set(w.scopes[0]!, 'object');
    await served(w.slug, object);
    expect(new Set(asked)).toEqual(new Set(w.scopes));
  });

  it('holds against an install that lands after the promote\'s own check: judged again right before the upload', async () => {
    const w = await world('supervised', 0);
    const object = await push(w.tenant, 'object');
    const holds = host.admin.scriptHolds.bind(host.admin);
    const spy = vi.spyOn(host.admin, 'scriptHolds');
    spy.mockImplementationOnce(async (...args) => {
      const before = await holds(...args);
      await install(w.t, w.slug, w.ref);
      return before;
    });
    const before = uploads.length;
    const res = await promote(w.slug, object);
    spy.mockRestore();
    expect([res.status, uploads.length], await res.clone().text()).toEqual([409, before]);
    expect(await res.text()).toContain('the script holds 1 install.');
  });

  it('refuses the same at an environment serve, over its preview', async () => {
    const w = await world('supervised', 0);
    const base = `/verticals/${encodeURIComponent(w.slug)}/environments`;
    const stage = scopeId.parse(ulid());
    await host.provisionScope(staff, { tenantId: w.t, scopeId: stage, vertical: w.slug, kind: 'preview', slug: previewScopeSlug(w.slug, 'staging') });
    await host.admin.activateScope(staff, w.t, stage);
    await host.admin.bindScopeVersion(staff, w.t, stage, w.running);
    expect((await app.request(base, { method: 'POST', headers: json, body: JSON.stringify({ name: 'staging' }) })).status).toBe(201);
    const serve = (versionId: string) => app.request(`${base}/staging/serve`, { method: 'POST', headers: json, body: JSON.stringify({ versionId }) });
    const first = await serve(w.running);
    expect(first.status, await first.clone().text()).toBe(200);
    const object = await push(w.tenant, 'object');
    const { versionManifest } = host.admin;
    const before = uploads.length;
    const back = await serve(object);
    expect(back.status).toBe(409);
    expect(((await back.json()) as { error: string }).error).toContain('the script holds 1 install.');
    expect(uploads.length).toBe(before);

    // What the environment runs has a manifest that does not read: its installs are asked instead.
    const stored = vi.spyOn(host.admin, 'versionManifest').mockImplementation(async (actor, slug, versionId) =>
      versionId === w.running ? '{' : versionManifest.call(host.admin, actor, slug, versionId));
    try {
      const unread = await serve(object);
      expect(unread.status).toBe(409);
      expect(((await unread.json()) as { error: string }).error).toContain('Whether the version the script runs serves every scope from a facet could not be read');
    } finally {
      stored.mockRestore();
    }
    expect(uploads.length).toBe(before);
  });
});

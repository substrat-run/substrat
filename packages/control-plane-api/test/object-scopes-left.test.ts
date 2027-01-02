import { createControlPlaneApi } from './setup/build-fixtures.js';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { SqliteScopeHost } from '@substrat-run/adapter-sqlite';
import { previewScopeSlug, ulid, type HostAdmin } from '@substrat-run/kernel';
import {
  FACET_SCOPES_NEED_CLASS_REASON, OBJECT_SCOPES_LEFT_REASON, PLATFORM_SCOPE_FACET_KEY, PLATFORM_SCOPE_FACET_MODULE, platformActorId, scopeId,
  SUPERVISED_SCOPE_CLASS, tenantId, type ScopeId,
} from '@substrat-run/contracts';
import { DEV_ACTOR_HEADER, UNSAFE_devPlatformActorAuth, type VerticalBundle, type VerticalClient } from '../src/index.js';
import { objectScopesLeftOn } from '../src/object-scopes-left.js';
import { heldManifest } from './held-manifest.js';
import { NO_SERVICE_ACCOUNTS } from './no-service-accounts.js';

/**
 * Track B: a version that runs every scope in a facet, and ships no object form, opens the storage of the scopes
 * on the script it replaces with a class that refuses each of them. Only the runtime said so, with every such
 * install down. Here through the real push, promote and environment serve routes over the pure host: each door
 * that would put one over scopes in the object form refuses it with how many there are, and nothing is written.
 */
type Form = 'object' | 'both' | 'alone';
const OK = 'export default { fetch() { return new Response("ok") } }';
const WITH_FACET = `globalThis[Symbol.for("${PLATFORM_SCOPE_FACET_KEY}")]; ${OK}`;
const SCOPE = { type: 'durable_object_namespace', name: 'SCOPE', class_name: 'ScopeDO' };
const SUPERVISED = { type: 'durable_object_namespace', name: 'SCOPE_SUPERVISED', class_name: SUPERVISED_SCOPE_CLASS };

describe('a version that runs every scope in a facet is refused while scopes are in the object form', () => {
  const staff = platformActorId.parse(ulid());
  const t = tenantId.parse(ulid());
  const auth = { [DEV_ACTOR_HEADER]: staff };
  const json = { ...auth, 'content-type': 'application/json' };
  let dir: string;
  let host: SqliteScopeHost;
  let app: ReturnType<typeof createControlPlaneApi>;
  const uploads: string[] = [];
  const sent = new Map<string, VerticalBundle['modules']>();
  const unreadable = new Set<string>();
  const inFacet = new Set<string>();
  const asked: string[] = [];
  const deployment = {
    databaseSize: async () => 1024,
    loadMarker: async () => 'unfenced',
    listScopeTables: async () => [],
    ...NO_SERVICE_ACCOUNTS,
    facetMoveState: async (s: string) => {
      asked.push(s);
      return { class: inFacet.has(s) ? 'supervised' : 'object', registration: null, keptCopy: null };
    },
  } as unknown as VerticalClient;

  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), 'cp-object-scopes-left-'));
    host = new SqliteScopeHost({ dir });
    app = createControlPlaneApi({
      host,
      authenticate: UNSAFE_devPlatformActorAuth(),
      humanStaffActor: async () => staff,
      deployVertical: async (ref: string, bundle: VerticalBundle) => {
        uploads.push(ref);
        sent.set(ref, bundle.modules);
      },
      fetchVerticalModules: async (ref: string) => {
        if (unreadable.has(ref)) throw new Error('not readable');
        return sent.get(ref) ?? [];
      },
      resolveVerticalRef: async () => deployment,
      resolveVerticalVersion: async () => deployment,
      scopeFacetApps: 'all',
      platformBaseDomains: ['global.substrat.run'],
    });
    await host.admin.createTenant(staff, { id: t, slug: 'left', name: 'left' });
  });
  afterAll(async () => {
    await host.close();
    rmSync(dir, { recursive: true, force: true });
  });

  const push = async (name: string, version: string, form: Form) => {
    const bindings = form === 'both' ? [SCOPE, SUPERVISED] : [SCOPE];
    const fd = new FormData();
    fd.set('manifest', JSON.stringify(await heldManifest({
      version, entry: 'worker.js', compatibilityDate: '2025-01-01', doClasses: bindings.map((b) => b.class_name), bindings,
      digests: { manifest: 'm', permission: 'p1', migration: 'g1' }, registry: { permissions: [], roles: [], entityGrants: [] },
    })));
    fd.set('tenant', 'left');
    fd.set('worker.js', new Blob([form === 'object' ? OK : WITH_FACET], { type: 'application/javascript+module' }), 'worker.js');
    if (form !== 'object') fd.set(PLATFORM_SCOPE_FACET_MODULE, new Blob(['export class ScopeFacet {}'], { type: 'text/plain' }), PLATFORM_SCOPE_FACET_MODULE);
    const res = await app.request(`/verticals/${name}/deploy`, { method: 'POST', headers: auth, body: fd });
    expect(res.status, await res.clone().text()).toBe(201);
    return (await res.json()) as { id: string; verticalSlug: string };
  };
  const at = (slug: string) => `/verticals/${encodeURIComponent(slug)}`;
  /** The migration checkpoint, answered as its review asks, so that what refuses is this guard. */
  const acknowledged = async (slug: string, versionId: string, base: string) => {
    const shown = await app.request(`${at(slug)}/versions/${versionId}/migrations?base=${base}`, { headers: auth });
    return { migrationChange: true, review: ((await shown.json()) as { review: object }).review };
  };
  const prodOf = async (slug: string) => (await host.admin.listChannels(staff, slug)).find((ch) => ch.channel === 'prod')?.versionId;
  const promote = async (slug: string, versionId: string, more: object = {}, ack: object = { withoutCopy: true }) => {
    const base = await prodOf(slug);
    const acknowledge = base && base !== versionId ? { ...(await acknowledged(slug, versionId, base)), ...ack } : undefined;
    return app.request(`${at(slug)}/channels/prod/promote`, { method: 'POST', headers: json, body: JSON.stringify({ versionId, ...(acknowledge ? { acknowledge } : {}), ...more }) });
  };
  const scopeOn = async (slug: string, ref: string, over: object = {}): Promise<ScopeId> => {
    const s = scopeId.parse(ulid());
    await host.provisionScope(staff, { tenantId: t, scopeId: s, vertical: slug, ...over });
    await host.admin.activateScope(staff, t, s);
    await host.admin.setScopeServingRef(staff, t, s, ref);
    return s;
  };
  const world = async (name: string, form: Form, installs: number) => {
    const now = await push(name, '0.1.0', form);
    const slug = now.verticalSlug;
    const first = await promote(slug, now.id);
    expect(first.status, await first.clone().text()).toBe(200);
    const { ref } = (await host.admin.verticalServing(staff, slug))!;
    const scopes: ScopeId[] = [];
    for (let i = 0; i < installs; i++) scopes.push(await scopeOn(slug, ref));
    return { name, slug, now, ref, scopes };
  };
  const refusedWith = async (res: Response, text: string, reason = OBJECT_SCOPES_LEFT_REASON) => {
    const body = (await res.json()) as { error: string; reason?: string };
    expect([res.status, body.reason], body.error).toEqual([409, reason]);
    expect(body.error).toContain(text);
    return body.error;
  };
  /** As a version pushed before pushes recorded what they ship. */
  const forgetRecord = (versionId: string) => {
    const db = (host as unknown as { directory: { prepare(q: string): { get(...a: unknown[]): unknown; run(...a: unknown[]): unknown } } }).directory;
    const { manifest_json } = db.prepare('SELECT manifest_json FROM vertical_versions WHERE id = ?').get(versionId) as { manifest_json: string };
    const { platformScopeFacet: _, platformBrokerFacet: __, ...rest } = JSON.parse(manifest_json) as Record<string, unknown>;
    db.prepare('UPDATE vertical_versions SET manifest_json = ? WHERE id = ?').run(JSON.stringify(rest), versionId);
  };

  it('refuses the promote with how many are left and the way forward: nothing uploaded, no channel or record moved, no deployment asked', async () => {
    const w = await world('promote', 'object', 3);
    await host.admin.archiveScope(staff, t, w.scopes[2]!);
    // One served from elsewhere by now, its copy still kept here.
    const gone = await scopeOn(w.slug, 'another-script');
    await host.admin.recordScopeScriptCopy(staff, t, gone, w.ref, ulid());
    const next = await push(w.name, '0.2.0', 'alone');
    const before = uploads.length;
    asked.length = 0;
    const said = await refusedWith(await promote(w.slug, next.id), '3 installs of this app and 1 kept copy of installs served elsewhere are still in the object form');
    expect(said).toContain('declares substrat.entry.scopes: "new-supervised" and promote it');
    expect(said).toContain('Moving installs into facets is done by platform staff');
    expect([uploads.length, asked, await prodOf(w.slug), (await host.admin.verticalServing(staff, w.slug))?.versionId]).toEqual([before, [], w.now.id, w.now.id]);
    // The way forward it names goes through.
    const forward = await push(w.name, '0.3.0', 'both');
    const went = await promote(w.slug, forward.id);
    expect(went.status, await went.clone().text()).toBe(200);
  });

  it('refuses over a script that runs both forms too, and leaves one with a scope in a facet to the refusal that was there', async () => {
    const w = await world('both', 'both', 2);
    const next = await push(w.name, '0.2.0', 'alone');
    await refusedWith(await promote(w.slug, next.id), '2 installs of this app are still in the object form');
    inFacet.add(w.scopes[0]!);
    await refusedWith(await promote(w.slug, next.id), '1 install of this app lives in a facet', FACET_SCOPES_NEED_CLASS_REASON);
  });

  it('serves it where no scope is in the object form: a script with none, and one whose version runs them all in facets', async () => {
    const w = await world('fresh', 'object', 0);
    const alone = await push(w.name, '0.2.0', 'alone');
    const first = await promote(w.slug, alone.id);
    expect(first.status, await first.clone().text()).toBe(200);
    await scopeOn(w.slug, w.ref);
    const again = await promote(w.slug, (await push(w.name, '0.3.0', 'alone')).id);
    expect(again.status, await again.clone().text()).toBe(200);
  });

  it('counts again right before the upload: an install begun after the promote\'s own check', async () => {
    const w = await world('late', 'object', 0);
    const next = await push(w.name, '0.2.0', 'alone');
    const real = host.admin.promoteVersion.bind(host.admin);
    const spy = vi.spyOn(host.admin, 'promoteVersion').mockImplementation(async (...args) => {
      const moved = await real(...args);
      await scopeOn(w.slug, w.ref);
      return moved;
    });
    const before = uploads.length;
    try {
      const said = await refusedWith(await promote(w.slug, next.id), '1 install of this app is still in the object form');
      expect(said).toContain('Nothing was uploaded: the version that ran before still serves, though the channel now names this one');
    } finally {
      spy.mockRestore();
    }
    expect([uploads.length, (await host.admin.verticalServing(staff, w.slug))?.versionId]).toEqual([before, w.now.id]);
  });

  it('reads the bundle of a version whose push recorded nothing, and refuses one it cannot read', async () => {
    const w = await world('unrecorded', 'object', 1);
    const next = await push(w.name, '0.2.0', 'alone');
    forgetRecord(next.id);
    await refusedWith(await promote(w.slug, next.id), 'This version runs every scope in a facet');
    const archive = (await host.admin.getVersion(staff, next.id, w.slug))!.deploymentRef!;
    unreadable.add(archive);
    await refusedWith(await promote(w.slug, next.id), 'Whether this version can serve scopes in the object form could not be read');
    expect(await prodOf(w.slug)).toBe(w.now.id);
  });

  it('judges a release into an earlier major by that major\'s script', async () => {
    const name = 'majors';
    const admitted = async (version: string, form: Form) => {
      const v = await push(name, version, form);
      if ((await host.admin.getVersion(staff, v.id, v.verticalSlug))?.admission !== 'admitted') await host.admin.admitVersion(staff, v.id);
      return v;
    };
    const first = await admitted('0.0.1', 'object');
    const slug = first.verticalSlug;
    await host.admin.setVerticalListed(staff, slug, true);
    const one = await admitted('1.0.0', 'object');
    expect((await promote(slug, one.id)).status).toBe(200);
    const stem = (await host.admin.verticalServing(staff, slug))!.ref;
    await scopeOn(slug, stem);
    // The new major has a script of its own, which holds nothing: facets alone are fine there.
    const next = await promote(slug, (await admitted('2.0.0', 'alone')).id, { earlierMajorEndsAt: '2099-01-01T00:00:00.000Z' }, {});
    expect(next.status, await next.clone().text()).toBe(200);
    const back = await admitted('1.1.0', 'alone');
    const before = uploads.length;
    const res = await app.request(`${at(slug)}/channels/prod/promote`, {
      method: 'POST', headers: json,
      body: JSON.stringify({ versionId: back.id, earlierMajor: 1, acknowledge: { ...(await acknowledged(slug, back.id, one.id)), noCopy: { installs: 1, teams: 1 } } }),
    });
    await refusedWith(res, '1 install of this app is still in the object form');
    expect(uploads.length).toBe(before);
  });

  it('refuses an environment\'s serve over its own script, before anything is uploaded', async () => {
    const w = await world('env', 'object', 0);
    const ref = `${w.ref}-staging`;
    const s = await scopeOn(w.slug, ref, { kind: 'preview', slug: previewScopeSlug(w.slug, 'staging') });
    await host.admin.bindScopeVersion(staff, t, s, w.now.id);
    await host.admin.setScopeServingRef(staff, t, s, ref);
    expect((await app.request(`${at(w.slug)}/environments`, { method: 'POST', headers: json, body: JSON.stringify({ name: 'staging' }) })).status).toBe(201);
    const env = { tenantId: t, vertical: w.slug, name: 'staging' };
    const claim = ulid();
    expect(await host.admin.claimEnvironmentServe(staff, env, claim, 60_000)).toBe(true);
    await host.admin.setEnvironmentServing(staff, env, { ref, versionId: w.now.id, doClasses: ['ScopeDO'], migrationTag: 'v1' }, null, claim);
    await host.admin.releaseEnvironmentServe(staff, env, claim);
    const next = await push(w.name, '0.2.0', 'alone');
    const before = uploads.length;
    const res = await app.request(`${at(w.slug)}/environments/staging/serve`, {
      method: 'POST', headers: json, body: JSON.stringify({ versionId: next.id, acknowledge: await acknowledged(w.slug, next.id, w.now.id) }),
    });
    await refusedWith(res, '1 install of this app is still in the object form');
    expect(uploads.length).toBe(before);
  });
});

describe('what the refusal reads', () => {
  const actor = platformActorId.parse(ulid());
  const script = { ref: 'desk', versionId: 'now' };
  const admin = (over: object = {}) => ({
    versionManifest: async (_a: unknown, _s: string, id: string) => JSON.stringify({ doClasses: ['ScopeDO'], platformScopeFacet: id === 'alone' }),
    getVersion: async () => undefined,
    scriptHolds: vi.fn(async () => ({
      scopes: [{ id: 'a', servingRef: 'desk', status: 'active' }, { id: 'b', servingRef: 'desk', status: 'reaped' }, { id: 'c', servingRef: 'other', status: 'active' }],
      copies: [{ scopeId: 'a', scriptRef: 'desk', moveId: 'm', state: 'kept' }, { scopeId: 'c', scriptRef: 'desk', moveId: 'm', state: 'done' }],
      environmentRefs: [],
    })),
    ...over,
  }) as unknown as HostAdmin & { scriptHolds: ReturnType<typeof vi.fn> };

  it('lists nothing for a version with the object form', async () => {
    const reads = admin();
    expect(await objectScopesLeftOn({ admin: reads, actor }, 'desk', script, 'plain')).toBeNull();
    expect(reads.scriptHolds).not.toHaveBeenCalled();
  });

  it('counts a scope once, and neither a reaped one nor a wiped copy', async () => {
    expect((await objectScopesLeftOn({ admin: admin(), actor }, 'desk', script, 'alone'))?.message).toContain('object form: 1 install of this app is still');
  });

  it('refuses when the script\'s scopes cannot be listed whole', async () => {
    const full = admin({ scriptHolds: async () => { throw new Error('1000 or more'); } });
    expect((await objectScopesLeftOn({ admin: full, actor }, 'desk', script, 'alone'))?.message).toContain('how many installs of this app are still in the object form could not be read');
  });

  it.each([['supervised', null], ['turning', 409]] as const)('leaves a script turned to the end form to its own judgement, once the turn is done (%s)', async (state, status) => {
    const turned = admin({ scriptScopeForm: async () => ({ state }) });
    expect((await objectScopesLeftOn({ admin: turned, actor }, 'desk', script, 'alone')) === null ? null : 409).toBe(status);
  });
});

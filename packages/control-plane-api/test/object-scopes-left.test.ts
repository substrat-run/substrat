import { createControlPlaneApi } from './setup/build-fixtures.js';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { SqliteScopeHost } from '@substrat-run/adapter-sqlite';
import { previewScopeSlug, ulid, type HostAdmin } from '@substrat-run/kernel';
import {
  FACET_SCOPES_NEED_CLASS_REASON, OBJECT_BROKERS_LEFT_REASON, OBJECT_SCOPES_LEFT_REASON, PLATFORM_BROKER_CLASS, PLATFORM_BROKER_FACET_KEY, PLATFORM_BROKER_FACET_MODULE, PLATFORM_DELIVERY_BROKER_KEY,
  PLATFORM_HOST_DATA_MODULE, PLATFORM_HOST_DATA_VERSION, PLATFORM_HOST_MODULE, PLATFORM_ROUTES_DOOR_KEY, PLATFORM_ROUTES_FACET_MODULE,
  PLATFORM_SCOPE_FACET_KEY, PLATFORM_SCOPE_FACET_MODULE, platformActorId, scopeId,
  SUPERVISED_SCOPE_CLASS, tenantId, type ScopeId,
} from '@substrat-run/contracts';
import { ControlPlaneError, DEV_ACTOR_HEADER, UNSAFE_devPlatformActorAuth, type VerticalBundle, type VerticalClient } from '../src/index.js';
import { objectBrokersLeftOn } from '../src/object-brokers-left.js';
import { objectScopesLeftOn } from '../src/object-scopes-left.js';
import { heldManifest } from './held-manifest.js';
import { NO_SERVICE_ACCOUNTS } from './no-service-accounts.js';

/**
 * Track B: a version that runs every scope in a facet, and ships no object form, opens the storage of the scopes
 * on the script it replaces with a class that refuses each of them. Only the runtime said so, with every such
 * install down. Here through the real push, promote and environment serve routes over the pure host: each door
 * that would put one over scopes in the object form refuses it with how many there are, and nothing is written.
 */
/** `broker`: facets alone, its broker still the platform's object. `brokerFacet`: its broker in a facet too. `host`: on the platform's host. */
type Form = 'object' | 'both' | 'alone' | 'broker' | 'brokerFacet' | 'host';
const OK = 'export default { fetch() { return new Response("ok") } }';
const WITH_FACET = `globalThis[Symbol.for("${PLATFORM_SCOPE_FACET_KEY}")]; ${OK}`;
const WITH_BROKER = `globalThis[Symbol.for("${PLATFORM_DELIVERY_BROKER_KEY}")]; globalThis[Symbol.for("${PLATFORM_ROUTES_DOOR_KEY}")]; ${WITH_FACET}`;
const WITH_BROKER_FACET = `globalThis[Symbol.for("${PLATFORM_BROKER_FACET_KEY}")]; ${WITH_BROKER}`;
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
  const brokerAsked: unknown[][] = [];
  let broker: unknown = { form: 'object', moving: null };
  /** The script is from before the read of a broker's form: it knows no such address. */
  let noSuchRead = false;
  const deployment = {
    databaseSize: async () => 1024,
    loadMarker: async () => 'unfenced',
    listScopeTables: async () => [],
    ...NO_SERVICE_ACCOUNTS,
    facetMoveState: async (s: string) => {
      asked.push(s);
      return { class: inFacet.has(s) ? 'supervised' : 'object', registration: null, keptCopy: null };
    },
    brokerMove: async (...args: unknown[]) => {
      brokerAsked.push(args);
      return noSuchRead ? null : { answer: broker };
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
      resolveVertical: async () => deployment,
      resolveVerticalRef: async () => deployment,
      resolveVerticalVersion: async () => deployment,
      scopeFacetApps: 'all',
      brokerFacetApps: 'all',
      routesFacets: true,
      platformHost: true,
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
      version, entry: form === 'host' ? PLATFORM_HOST_MODULE : 'worker.js', compatibilityDate: '2025-01-01', doClasses: bindings.map((b) => b.class_name), bindings,
      digests: { manifest: 'm', permission: 'p1', migration: 'g1' }, registry: { permissions: [], roles: [], entityGrants: [] },
    })));
    fd.set('tenant', 'left');
    const main = form === 'host' ? PLATFORM_HOST_MODULE : 'worker.js';
    const text = form === 'object' ? OK : form === 'brokerFacet' ? WITH_BROKER_FACET : form === 'host' || form === 'broker' ? WITH_BROKER : WITH_FACET;
    fd.set(main, new Blob([text], { type: 'application/javascript+module' }), main);
    if (form === 'host') {
      fd.set(PLATFORM_HOST_DATA_MODULE, new Blob([JSON.stringify({ v: PLATFORM_HOST_DATA_VERSION })], { type: 'text/plain' }), PLATFORM_HOST_DATA_MODULE);
      fd.set(PLATFORM_ROUTES_FACET_MODULE, new Blob(['export default {}'], { type: 'text/plain' }), PLATFORM_ROUTES_FACET_MODULE);
    }
    if (form === 'brokerFacet') fd.set(PLATFORM_BROKER_FACET_MODULE, new Blob(['export class BrokerFacet {}'], { type: 'text/plain' }), PLATFORM_BROKER_FACET_MODULE);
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
    expect(said).toContain('declares substrat.entry.scopes: "new-supervised" and promote it, and keep that declaration, also once every install is in a facet');
    expect(said).toContain('then turn the script to facets alone, which takes no push');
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

  it('counts an install that names its app without the team\'s prefix, and none of another team by that name', async () => {
    const w = await world('named-bare', 'object', 0);
    const next = await push(w.name, '0.2.0', 'alone');
    const other = tenantId.parse(ulid());
    await host.admin.createTenant(staff, { id: other, slug: `o-${other.toLowerCase()}`, name: 'other' });
    await host.provisionScope(staff, { tenantId: other, scopeId: scopeId.parse(ulid()), vertical: w.name });
    const s = scopeId.parse(ulid());
    await host.provisionScope(staff, { tenantId: t, scopeId: s, vertical: w.name });
    await refusedWith(await promote(w.slug, next.id), 'where 1 install of this app keeps its data could not be read');
    await host.admin.setScopeServingRef(staff, t, s, w.ref);
    await refusedWith(await promote(w.slug, next.id), '1 install of this app is still in the object form');
    await host.admin.setScopeServingRef(staff, t, s, 'elsewhere');
    const went = await promote(w.slug, next.id);
    expect(went.status, await went.clone().text()).toBe(200);
  });

  it('counts one that names its app so in a facet as well, for a version of facets alone and for one of the object form alone', async () => {
    const w = await world('bare-in-facet', 'both', 0);
    const s = await scopeOn(w.name, w.ref);
    inFacet.add(s);
    const before = uploads.length + 2;
    for (const [version, form] of [['0.2.0', 'alone'], ['0.3.0', 'object']] as const) {
      const next = await push(w.name, version, form);
      await refusedWith(await promote(w.slug, next.id), '1 install of this app lives in a facet', FACET_SCOPES_NEED_CLASS_REASON);
    }
    expect([uploads.length, await prodOf(w.slug)]).toEqual([before, w.now.id]);
    // One of that name served from elsewhere is none of this script's.
    await host.admin.setScopeServingRef(staff, t, s, 'elsewhere');
    const went = await promote(w.slug, (await push(w.name, '0.4.0', 'object')).id);
    expect(went.status, await went.clone().text()).toBe(200);
  });

  it('counts one in a facet that no script is on record for, under either name, unless its version says another script or it is another team\'s', async () => {
    const w = await world('unplaced-in-facet', 'both', 0);
    const other = tenantId.parse(ulid());
    await host.admin.createTenant(staff, { id: other, slug: `o-${other.toLowerCase()}`, name: 'other' });
    // As one provisioned before the script it runs on was recorded.
    const noScript = (s: ScopeId) => (host as unknown as { directory: { prepare(q: string): { run(...a: unknown[]): unknown } } }).directory
      .prepare('UPDATE scopes SET serving_ref = NULL WHERE scope_id = ?').run(s);
    const unplaced = async (tenant: typeof t, vertical: string) => {
      const s = scopeId.parse(ulid());
      await host.provisionScope(staff, { tenantId: tenant, scopeId: s, vertical });
      noScript(s);
      inFacet.add(s);
      return s;
    };
    await unplaced(other, w.name);
    // On its version's own script, which this promote does not replace.
    const own = await unplaced(t, w.slug);
    await host.admin.bindScopeVersion(staff, t, own, (await push(w.name, '0.1.1', 'both')).id);
    noScript(own);
    const next = await push(w.name, '0.2.0', 'object');
    for (const vertical of [w.slug, w.name]) {
      const s = await unplaced(t, vertical);
      await refusedWith(await promote(w.slug, next.id), '1 install of this app lives in a facet', FACET_SCOPES_NEED_CLASS_REASON);
      inFacet.delete(s);
    }
    const went = await promote(w.slug, next.id);
    expect(went.status, await went.clone().text()).toBe(200);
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

  it.each([
    ['its install is an object', 'env', 'object', 'alone', '1 install of this app is still in the object form', OBJECT_SCOPES_LEFT_REASON, 0],
    ['its own delivery broker is an object', 'env-broker', 'broker', 'host', '1 delivery broker of this app is still in the object form', OBJECT_BROKERS_LEFT_REASON, 1],
  ] as const)('refuses an environment\'s serve over its own script while %s, before anything is uploaded', async (_, name, form, to, text, reason, brokers) => {
    broker = { form: 'object', moving: null };
    const w = await world(name, form, 0);
    const { doClasses } = (await host.admin.verticalServing(staff, w.slug))!;
    const ref = `${w.ref}-staging`;
    const s = await scopeOn(w.slug, ref, { kind: 'preview', slug: previewScopeSlug(w.slug, 'staging') });
    await host.admin.bindScopeVersion(staff, t, s, w.now.id);
    await host.admin.setScopeServingRef(staff, t, s, ref);
    expect((await app.request(`${at(w.slug)}/environments`, { method: 'POST', headers: json, body: JSON.stringify({ name: 'staging' }) })).status).toBe(201);
    const env = { tenantId: t, vertical: w.slug, name: 'staging' };
    const claim = ulid();
    expect(await host.admin.claimEnvironmentServe(staff, env, claim, 60_000)).toBe(true);
    await host.admin.setEnvironmentServing(staff, env, { ref, versionId: w.now.id, doClasses, migrationTag: 'v1' }, null, claim);
    await host.admin.releaseEnvironmentServe(staff, env, claim);
    const next = await push(w.name, '0.2.0', to);
    const before = uploads.length;
    brokerAsked.length = 0;
    const res = await app.request(`${at(w.slug)}/environments/staging/serve`, {
      method: 'POST', headers: json, body: JSON.stringify({ versionId: next.id, acknowledge: await acknowledged(w.slug, next.id, w.now.id) }),
    });
    await refusedWith(res, text, reason);
    // The environment's broker, never production's.
    expect(brokerAsked).toEqual(Array.from({ length: brokers }, () => [t, { do: 'state' }, 'staging']));
    expect(uploads.length).toBe(before);
  });

  it.each([
    ['on the platform\'s host', 'host', 'push a version without substrat.entry.platformHost'],
    ['that ships the broker\'s facet and no object form', 'brokerFacet', 'substrat.entry.scopes: "new-supervised"'],
  ] as const)('refuses a version %s while a delivery broker of the app is an object, or its script cannot say, and serves it once it is not', async (_, form, way) => {
    broker = { form: 'object', moving: null };
    const w = await world(form.toLowerCase(), 'broker', 2);
    expect((await host.admin.verticalServing(staff, w.slug))?.doClasses).toContain(PLATFORM_BROKER_CLASS);
    const next = await push(w.name, '0.2.0', form);
    const before = uploads.length;
    brokerAsked.length = 0;
    const said = await refusedWith(await promote(w.slug, next.id), '1 delivery broker of this app is still in the object form', OBJECT_BROKERS_LEFT_REASON);
    expect(said.toLowerCase()).toContain(way.toLowerCase());
    // One team, one broker, however many installs.
    expect(brokerAsked).toEqual([[t, { do: 'state' }, undefined]]);
    expect([uploads.length, await prodOf(w.slug)]).toEqual([before, w.now.id]);
    broker = { form: 'facet', moving: null };
    noSuchRead = true;
    await refusedWith(await promote(w.slug, next.id), 'the form of 1 delivery broker could not be read', OBJECT_BROKERS_LEFT_REASON);
    expect([uploads.length, await prodOf(w.slug)]).toEqual([before, w.now.id]);
    noSuchRead = false;
    const went = await promote(w.slug, next.id);
    expect(went.status, await went.clone().text()).toBe(200);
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
  const clientFor = async () => undefined;
  const scopesLeft = (reads: HostAdmin, versionId = 'alone') => objectScopesLeftOn({ admin: reads, actor }, 'desk', script, versionId);

  it('lists nothing for a version with the object form', async () => {
    const reads = admin();
    expect(await scopesLeft(reads, 'plain')).toBeNull();
    expect(reads.scriptHolds).not.toHaveBeenCalled();
  });

  it('counts a scope once, and neither a reaped one nor a wiped copy', async () => {
    expect((await scopesLeft(admin()))?.message).toContain('object form: 1 install of this app is still');
  });

  it('refuses when the script\'s scopes cannot be listed whole', async () => {
    const full = admin({ scriptHolds: async () => { throw new Error('1000 or more'); } });
    expect((await scopesLeft(full))?.message).toContain('how many installs of this app are still in the object form could not be read');
  });

  it.each([['supervised', null], ['turning', 409]] as const)('leaves a script turned to the end form to its own judgement, once the turn is done (%s)', async (state, status) => {
    const turned = admin({ scriptScopeForm: async () => ({ state }) });
    expect((await scopesLeft(turned)) === null ? null : 409).toBe(status);
  });

  it('counts a scope the directory places on no script as one it could not read', async () => {
    const adrift = admin({
      scriptHolds: async () => ({ scopes: [{ id: 'd', tenantId: 't1', servingRef: null, status: 'provisioning', vertical: 'desk' }], copies: [], environmentRefs: [] }),
      getScopeRecord: async () => ({ vertical: 'desk' }),
    });
    expect((await scopesLeft(adrift))?.message).toContain('where 1 install of this app keeps its data could not be read');
  });

  describe('of delivery brokers', () => {
    const classes = ['ScopeDO', PLATFORM_BROKER_CLASS];
    const manifests: Record<string, object> = {
      now: { entry: 'worker.js', doClasses: classes, platformScopeFacet: true, platformBrokerFacet: false },
      next: { entry: 'worker.js', doClasses: classes, platformScopeFacet: true, platformBrokerFacet: false },
      both: { entry: 'worker.js', doClasses: [...classes, SUPERVISED_SCOPE_CLASS], platformScopeFacet: true, platformBrokerFacet: true },
      supervised: { entry: 'worker.js', doClasses: classes, platformScopeFacet: true, platformBrokerFacet: true },
      silent: { entry: 'worker.js', doClasses: classes, platformScopeFacet: true },
      host: { entry: PLATFORM_HOST_MODULE, doClasses: classes, platformScopeFacet: true, platformBrokerFacet: false },
    };
    const on = (tenantId: string, id: string) => ({ id, tenantId, servingRef: 'desk', status: 'active', vertical: 'desk' });
    const reads = (over: object = {}) => admin({
      versionManifest: async (_a: unknown, _s: string, id: string) => JSON.stringify(manifests[id]),
      scriptHolds: async () => ({ scopes: [on('t1', 'a'), on('t1', 'b'), on('t2', 'c'), on('t3', 'd')], copies: [], environmentRefs: [] }),
      ...over,
    });
    const judge = async (answers: Record<string, unknown>, from = 'now', to = 'host', over: { admin?: HostAdmin; doClasses?: string[] } = {}) => {
      const asked: unknown[][] = [];
      const brokerMove = async (team: string, ...rest: unknown[]) => {
        asked.push([team, ...rest]);
        if (answers[team] instanceof Error) throw answers[team];
        return answers[team] === null ? null : { answer: answers[team] };
      };
      const refusal = await objectBrokersLeftOn(
        { admin: over.admin ?? reads(), actor, clientFor: async () => ({ brokerMove }) as unknown as VerticalClient },
        'desk', { ref: 'desk', versionId: from, doClasses: over.doClasses ?? classes }, to, 'staging',
      );
      return { said: refusal?.message ?? null, asked };
    };
    const facet = { form: 'facet', moving: null };

    it('asks each team\'s broker once, in the environment whose script it is, and passes where each is in its facet', async () => {
      expect(await judge({ t1: facet, t2: facet, t3: facet })).toEqual({
        said: null, asked: ['t1', 't2', 't3'].map((team) => [team, { do: 'state' }, 'staging']),
      });
    });

    it('counts one on its way between the forms as left, and one that does not answer or read as unread', async () => {
      const { said } = await judge({ t1: { form: 'facet', moving: { to: 'object' } }, t2: new ControlPlaneError(501, 'one form only'), t3: { form: 'other' } });
      expect(said).toContain('1 delivery broker of this app is still in the object form, or being moved, and the form of 2 delivery brokers could not be read');
    });

    it('counts a script that knows no such address as unread, and a scope on no script as one whose broker may be there', async () => {
      expect((await judge({ t1: facet, t2: facet, t3: null })).said).toContain('the form of 1 delivery broker could not be read');
      const adrift = reads({
        scriptHolds: async () => ({ scopes: [on('t1', 'a'), { ...on('t2', 'b'), servingRef: null }], copies: [], environmentRefs: [] }),
        getScopeRecord: async () => ({ vertical: 'desk' }),
      });
      expect((await judge({ t1: facet }, 'now', 'host', { admin: adrift })).said).toContain('alone: where 1 install of this app keeps its data could not be read');
    });

    it.each([
      ['ships the broker\'s facet and no object form', 'supervised', undefined, 'This version serves delivery brokers in their facet alone'],
      ['recorded no form for its broker', 'silent', '2026-12-20T00:00:00.000Z', 'Whether this version can serve a delivery broker in the object form could not be read'],
    ])('asks for a version off the host that %s', async (_name, to, createdAt, lead) => {
      const { said } = await judge({ t1: { form: 'object', moving: null }, t2: facet, t3: facet }, 'now', to, { admin: reads({ getVersion: async () => ({ createdAt }) }) });
      expect(said).toContain(lead);
      expect(said).toContain('1 delivery broker of this app is still in the object form');
    });

    it('refuses where the client has no such read, and where the teams cannot be listed', async () => {
      const without = await objectBrokersLeftOn({ admin: reads(), actor, clientFor }, 'desk', { ...script, doClasses: classes }, 'host');
      expect(without?.message).toContain('the form of 3 delivery brokers could not be read');
      const full = reads({ scriptHolds: async () => { throw new Error('1000 or more'); } });
      expect((await judge({}, 'now', 'host', { admin: full })).said).toContain('which delivery brokers this app has could not be read');
    });

    it.each([
      ['a version that ships no facet of its broker', 'now', 'next', classes],
      ['a version that serves brokers in both forms', 'now', 'both', classes],
      ['a script that never ran the platform\'s broker', 'now', 'host', ['ScopeDO']],
      ['a script already on the host', 'host', 'host', classes],
      ['a script whose version serves every broker in its facet', 'supervised', 'host', classes],
    ])('asks nothing for %s', async (_name, from, to, doClasses) => {
      expect(await judge({}, from, to, { doClasses })).toEqual({ said: null, asked: [] });
    });

    it('asks where the script\'s version keeps both forms: it ships the broker\'s facet and still serves objects', async () => {
      expect((await judge({ t1: { form: 'object', moving: null }, t2: facet, t3: facet }, 'both')).said).toContain('1 delivery broker of this app is still');
    });
  });
});

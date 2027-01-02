import { createControlPlaneApi } from './setup/build-fixtures.js';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createHash } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { SqliteScopeHost } from '@substrat-run/adapter-sqlite';
import { previewScopeSlug, ulid } from '@substrat-run/kernel';
import {
  FACET_SCOPES_NEED_CLASS_REASON, MOVED_APP_HOST_FLOOR, OBJECT_BROKERS_LEFT_REASON, PLATFORM_BROKER_FACET_KEY, PLATFORM_BROKER_FACET_MODULE, PLATFORM_BROKER_TWO_FORMS_KEY,
  PLATFORM_DELIVERY_BROKER_KEY, PLATFORM_HOST_DATA_MODULE, PLATFORM_HOST_DATA_VERSION, PLATFORM_HOST_MODULE, PLATFORM_ROUTES_DOOR_KEY, PLATFORM_ROUTES_FACET_MODULE,
  PLATFORM_SCOPE_FACET_KEY, PLATFORM_SCOPE_FACET_MODULE, platformActorId, SCOPE_END_FORM_MARK, scopeId, tenantId, type PlatformHostBuild, type ScopeId,
} from '@substrat-run/contracts';
import { createWfpUploader, DEV_ACTOR_HEADER, UNSAFE_devPlatformActorAuth, type VerticalBundle, type VerticalClient } from '../src/index.js';
import { archiveScriptHoldsOf } from '../src/archive-script-retention.js';
import { strandedClassOf } from '../src/scope-copy-cleanup.js';
import { SCOPE_END_FORM_REASON } from '../src/script-form-hold.js';
import { scriptClassesHeld } from '../src/uncarried-state.js';
import { heldManifest } from './held-manifest.js';
import { storeMarks } from './helpers/store-marks.js';
import { NO_SERVICE_ACCOUNTS } from './no-service-accounts.js';
import { brokerScriptHoldKey } from '../src/broker-script-hold.js';

const marked = storeMarks();

/**
 * Track B (scope-facets.md §7 and §9): the platform's own host over an app whose scopes were moved into facets and
 * whose script was turned. Through the real push, promote, environment and end form routes and the real uploader,
 * with Cloudflare stubbed at `fetch`: what a script's last upload bound is what the next call meets.
 */
type Binding = { type: string; name: string; class_name?: string };
const SCOPE: Binding = { type: 'durable_object_namespace', name: 'SCOPE', class_name: 'ScopeDO' };
const SUPERVISED: Binding = { type: 'durable_object_namespace', name: 'SCOPE_SUPERVISED', class_name: 'SupervisedScopeDO' };
const key = (k: string) => `globalThis[Symbol.for("${k}")];`;
const FACETS = `${key(PLATFORM_SCOPE_FACET_KEY)}${key(PLATFORM_DELIVERY_BROKER_KEY)}${key(PLATFORM_ROUTES_DOOR_KEY)}${key(PLATFORM_BROKER_FACET_KEY)} export default {};`;
const BOTH = `${key(PLATFORM_BROKER_TWO_FORMS_KEY)}${key(SCOPE_END_FORM_MARK)}${FACETS}`;
/** One host text a build: judged by its digest. None carries the end form's mark but the unknown one, whom it does not help. */
const hostText = (build: string) => `${build === 'unknown' ? BOTH : FACETS} // ${build}`;
const BUILDS = { good: MOVED_APP_HOST_FLOOR, next: '0.999.0', old: '0.313.9', revoked: '0.998.0' } as const;
type HostBuild = keyof typeof BUILDS | 'unknown';

describe('the platform\'s host on a script turned to the end form', () => {
  const staff = platformActorId.parse(ulid());
  const t = tenantId.parse(ulid());
  const auth = { [DEV_ACTOR_HEADER]: staff };
  const json = { ...auth, 'content-type': 'application/json' };
  let dir: string;
  let host: SqliteScopeHost;
  let hostBuilds: PlatformHostBuild[];
  let app: ReturnType<typeof createControlPlaneApi>;
  const live = new Map<string, Binding[]>();
  const uploads: { ref: string; entry: string }[] = [];
  const stored = new Map<string, VerticalBundle['modules']>();
  const facets = new Set<string>();
  const copied: string[] = [];
  let broker: object = { form: 'facet', moving: null };
  const ended = (ref: string) => live.get(ref)?.find((b) => b.name === 'SCOPE')?.class_name === 'SupervisedScopeDO';
  const deployment = (ref: string) => ({
    databaseSize: async () => 1024,
    loadMarker: async () => 'unfenced',
    listScopeTables: async () => [],
    ...NO_SERVICE_ACCOUNTS,
    facetMoveState: async (s: string) => ({ class: facets.has(s) ? 'supervised' : ended(ref) ? 'none' : 'object', registration: null, rollback: null, keptCopy: null }),
    switchHolds: async () => ({ class: ended(ref) ? 'supervised' : 'object', holds: [] }),
    brokerMove: async () => ({ answer: broker }),
    // A move between scripts is followed to its copy, and no further.
    ...Object.fromEntries(['exportScope', 'exportScopeStamped'].map((read) => [read, async (s: string) => {
      copied.push(s);
      throw new Error('this fake copies nothing');
    }])),
    reconcileInstance: async () => ({}),
    connectorGrants: async () => [],
    scriptRef: ref,
  }) as unknown as VerticalClient;

  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), 'cp-host-on-turned-'));
    host = new SqliteScopeHost({ dir });
    hostBuilds = Object.entries(BUILDS).map(([name, version]) => ({
      digest: createHash('sha256').update(hostText(name)).digest('hex'), version, ...(name === 'revoked' ? { state: 'revoked', revokedAt: '2026-12-01', reason: 'a test' } : { state: 'trusted' }),
    }) as PlatformHostBuild);
    app = createControlPlaneApi({
      host,
      hostBuilds,
      authenticate: UNSAFE_devPlatformActorAuth(),
      humanStaffActor: async () => staff,
      deployVertical: createWfpUploader({ accountId: 'acct', namespace: 'ns', apiToken: 'tok' }),
      fetchVerticalModules: async (ref: string) => stored.get(ref) ?? [],
      readScriptBindings: async (ref: string) => live.get(ref) ?? [],
      resolveVerticalRef: async (ref: string) => marked(ref, deployment(ref)),
      resolveVertical: async (slug: string) => deployment((await host.admin.verticalServing(staff, slug))!.ref),
      resolveVerticalVersion: async (slug: string) => deployment((await host.admin.verticalServing(staff, slug))!.ref),
      scopeFacetApps: 'all', brokerFacetApps: 'all', routesFacets: true, platformHost: true,
      scopeFacetMoveApps: 'all', scopeEndFormApps: 'all', scopeFormSettleMs: 0,
      platformBaseDomains: ['global.substrat.run'],
    });
    await host.admin.createTenant(staff, { id: t, slug: 'acme', name: 'acme' });
  });
  afterAll(async () => {
    await host.close();
    rmSync(dir, { recursive: true, force: true });
  });
  beforeEach(() => {
    broker = { form: 'facet', moving: null };
    vi.stubGlobal('fetch', vi.fn(async (url: string, init?: { method?: string; body?: unknown }) => {
      if (init?.method !== 'PUT' || !(init.body instanceof FormData)) return new Response('{}', { status: 200 });
      const ref = decodeURIComponent(String(url).split('/scripts/')[1] ?? '');
      const textOf = async (part: unknown) => (typeof part === 'string' ? part : (part as Blob).text());
      const meta = JSON.parse(await textOf(init.body.get('metadata'))) as { main_module: string; bindings: Binding[] };
      live.set(ref, meta.bindings);
      uploads.push({ ref, entry: await textOf(init.body.get(meta.main_module)) });
      return new Response('{}', { status: 200 });
    }));
  });
  afterEach(() => vi.unstubAllGlobals());

  type Form = 'both' | 'alone' | HostBuild;
  const push = async (name: string, version: string, form: Form, classes: string[] = []) => {
    const onHost = form !== 'both' && form !== 'alone';
    const main = onHost ? PLATFORM_HOST_MODULE : 'worker.js';
    const own = classes.map((c) => ({ type: 'durable_object_namespace', name: c.toUpperCase(), class_name: c }));
    const bindings = [...(form === 'both' ? [SCOPE, SUPERVISED] : [SCOPE]), ...own];
    const parts: Record<string, { text: string; type: string }> = {
      [main]: { text: onHost ? hostText(form) : form === 'both' ? BOTH : FACETS, type: 'application/javascript+module' },
      [PLATFORM_SCOPE_FACET_MODULE]: { text: 'export class ScopeFacet {}', type: 'text/plain' },
      [PLATFORM_BROKER_FACET_MODULE]: { text: 'export class BrokerFacet {}', type: 'text/plain' },
      ...(onHost ? {
        [PLATFORM_HOST_DATA_MODULE]: { text: JSON.stringify({ v: PLATFORM_HOST_DATA_VERSION, broker: true }), type: 'text/plain' },
        [PLATFORM_ROUTES_FACET_MODULE]: { text: 'export default {}', type: 'text/plain' },
      } : {}),
    };
    const fd = new FormData();
    fd.set('manifest', JSON.stringify(await heldManifest({
      version, entry: main, compatibilityDate: '2026-08-06', doClasses: bindings.map((b) => b.class_name), bindings,
      digests: { manifest: 'm1', permission: 'p1', migration: 'g1' }, registry: { permissions: [], roles: [], entityGrants: [] },
    })));
    fd.set('tenant', 'acme');
    for (const [file, { text, type }] of Object.entries(parts)) fd.set(file, new Blob([text], { type }), file);
    const res = await app.request(`/verticals/${name}/deploy`, { method: 'POST', headers: auth, body: fd });
    expect(res.status, await res.clone().text()).toBe(201);
    const v = (await res.json()) as { id: string; verticalSlug: string };
    stored.set((await host.admin.getVersion(staff, v.id, v.verticalSlug))!.deploymentRef!,
      Object.entries(parts).map(([file, { text, type }]) => ({ name: file, content: new TextEncoder().encode(text), contentType: type })));
    return v;
  };
  const at = (slug: string) => `/verticals/${encodeURIComponent(slug)}`;
  const acknowledged = async (slug: string, versionId: string, base: string) => {
    const shown = await app.request(`${at(slug)}/versions/${versionId}/migrations?base=${base}`, { headers: auth });
    return { migrationChange: true, review: ((await shown.json()) as { review: object }).review };
  };
  const prodOf = async (slug: string) => (await host.admin.listChannels(staff, slug)).find((ch) => ch.channel === 'prod')?.versionId;
  const promote = async (slug: string, versionId: string) => {
    const base = await prodOf(slug);
    const acknowledge = base ? { ...(await acknowledged(slug, versionId, base)), withoutCopy: true } : undefined;
    return app.request(`${at(slug)}/channels/prod/promote`, { method: 'POST', headers: json, body: JSON.stringify({ versionId, ...(acknowledge ? { acknowledge } : {}) }) });
  };
  const change = (slug: string, script: string, to: 'supervised' | 'object') =>
    app.request(`${at(slug)}/scope-form`, { method: 'POST', headers: json, body: JSON.stringify({ script, to }) });
  const ok = async (res: Response | Promise<Response>) => {
    const r = await res;
    expect(r.status, await r.clone().text()).toBe(200);
  };
  const refused = async (res: Response | Promise<Response>, reason: string, text: string) => {
    const r = await res;
    const body = (await r.json()) as { error: string; reason?: string };
    expect([r.status, body.reason], body.error).toEqual([409, reason]);
    expect(body.error).toContain(text);
  };
  const scopeOn = async (slug: string, ref: string, over: object = {}): Promise<ScopeId> => {
    const s = scopeId.parse(ulid());
    await host.provisionScope(staff, { tenantId: t, scopeId: s, vertical: slug, ...over });
    await host.admin.activateScope(staff, t, s);
    await host.admin.setScopeServingRef(staff, t, s, ref);
    facets.add(s);
    return s;
  };
  /** An app that runs both forms, its two installs moved into facets. */
  const moved = async (name: string, classes: string[] = []) => {
    const both = await push(name, '0.1.0', 'both', classes);
    const slug = both.verticalSlug;
    await ok(promote(slug, both.id));
    const { ref } = (await host.admin.verticalServing(staff, slug))!;
    const scopes = [await scopeOn(slug, ref), await scopeOn(slug, ref)];
    return { name, slug, ref, both, scopes };
  };
  const turned = async (name: string, classes?: string[]) => {
    const w = await moved(name, classes);
    await ok(change(w.slug, w.ref, 'supervised'));
    return w;
  };
  const scopeClass = (ref: string) => live.get(ref)!.filter((b) => b.name.startsWith('SCOPE') && b.class_name).map((b) => `${b.name}=${b.class_name}`);
  const record = async (w: { slug: string; ref: string }, next: object) => {
    const form = (await formOf(w.ref))!;
    await host.admin.setScriptScopeForm!(staff, { deploymentRef: w.ref, verticalSlug: w.slug, expected: form.state, next: { ...form, ...next } });
  };
  /** A build's row in the table, changed for the length of `work`. */
  const withBuild = async (build: HostBuild, row: Partial<PlatformHostBuild> | null, work: () => Promise<void>) => {
    const at = hostBuilds.findIndex((b) => b.version === BUILDS[build as 'next']);
    const [was] = hostBuilds.splice(at, 1, ...(row ? [{ ...hostBuilds[at]!, ...row }] : []));
    try {
      await work();
    } finally {
      hostBuilds.splice(at, row ? 1 : 0, was!);
    }
  };
  const formOf = (ref: string) => host.admin.scriptScopeForm!(staff, ref);
  const stub = /export class (\w+) extends __SubstratKeptObject/g;
  const keptIn = (entry: string) => [...entry.matchAll(stub)].map((m) => m[1]);

  it('is refused before the turn and while a broker is an object, then served with SCOPE on the supervisor, and comes back through both forms', async () => {
    const w = await moved('whole');
    const onHost = await push(w.name, '0.2.0', 'good');
    await refused(promote(w.slug, onHost.id), FACET_SCOPES_NEED_CLASS_REASON, '2 installs of this app live in a facet');
    await ok(change(w.slug, w.ref, 'supervised'));
    const before = uploads.length;
    broker = { form: 'object', moving: null };
    await refused(promote(w.slug, onHost.id), OBJECT_BROKERS_LEFT_REASON, '1 delivery broker of this app is still in the object form');
    expect([uploads.length, await prodOf(w.slug)]).toEqual([before, w.both.id]);

    broker = { form: 'facet', moving: null };
    await ok(promote(w.slug, onHost.id));
    expect(scopeClass(w.ref)).toEqual(['SCOPE=SupervisedScopeDO']);
    // The objects the scopes were moved out of meet the platform's kept class, and the host's supervisor is not one.
    expect(keptIn(uploads.at(-1)!.entry)).toEqual(['ScopeDO']);
    expect(await formOf(w.ref)).toMatchObject({ state: 'supervised', wayBack: w.both.id });
    expect((await host.admin.verticalServing(staff, w.slug))?.doClasses).toEqual(expect.arrayContaining(['ScopeDO', 'SupervisedScopeDO']));
    // The next release on the host keeps the version the way back goes through, and so does the retention.
    await ok(promote(w.slug, (await push(w.name, '0.3.0', 'next')).id));
    expect(await formOf(w.ref)).toMatchObject({ wayBack: w.both.id });
    const vertical = (await host.admin.listVerticals(staff)).find((v) => v.slug === w.slug)!;
    expect([...(await archiveScriptHoldsOf(host.admin, staff, vertical)).wayBacks]).toEqual([w.both.id]);

    await refused(change(w.slug, w.ref, 'object'), SCOPE_END_FORM_REASON, `Promote a version with both scope classes first (version ${w.both.id} is kept for that)`);
    expect(await formOf(w.ref)).toMatchObject({ state: 'supervised' });
    await ok(promote(w.slug, w.both.id));
    expect([scopeClass(w.ref), keptIn(uploads.at(-1)!.entry)]).toEqual([['SCOPE=SupervisedScopeDO'], []]);
    await ok(change(w.slug, w.ref, 'object'));
    expect([scopeClass(w.ref), await formOf(w.ref)]).toEqual([['SCOPE=ScopeDO', 'SCOPE_SUPERVISED=SupervisedScopeDO'], null]);
  });

  it.each<[Form, string, string]>([
    ['old', SCOPE_END_FORM_REASON, 'from before the host could serve an app whose scopes were moved'],
    ['revoked', SCOPE_END_FORM_REASON, 'its build of the host was revoked'],
    ['unknown', SCOPE_END_FORM_REASON, 'not one this platform trusts'],
    ['alone', FACET_SCOPES_NEED_CLASS_REASON, '2 installs of this app live in a facet'],
  ])('takes no other version with SCOPE over ScopeDO alone (%s): no channel moved, nothing uploaded', async (form, reason, text) => {
    const w = await turned(`other-${form}`);
    const next = await push(w.name, '0.2.0', form);
    const before = uploads.length;
    await refused(promote(w.slug, next.id), reason, text);
    expect([uploads.length, await prodOf(w.slug), (await formOf(w.ref))?.wayBack]).toEqual([before, w.both.id, undefined]);
  });

  it('is refused while the record names a scope with a second copy in its old object or an unfinished change, and taken once neither', async () => {
    const w = await turned('left');
    await record(w, { left: [w.scopes[0]!] });
    const next = await push(w.name, '0.2.0', 'good');
    const before = uploads.length;
    await refused(promote(w.slug, next.id), SCOPE_END_FORM_REASON, '1 scope has a second copy in an old object there');
    // Nor while the script's form is being changed, either way: its scopes still need the supervisor's own binding.
    for (const state of ['returning', 'turning']) {
      await record(w, { state, left: [] });
      await refused(promote(w.slug, next.id), FACET_SCOPES_NEED_CLASS_REASON, '2 installs of this app live in a facet');
    }
    expect([uploads.length, await prodOf(w.slug)]).toEqual([before, w.both.id]);
    await record(w, { state: 'supervised', left: [] });
    await ok(promote(w.slug, next.id));
  });

  it.each<[string, Partial<PlatformHostBuild>, string]>([
    ['was revoked', { state: 'revoked', revoked: { on: '2026-12-01', reason: 'a test' } }, 'its build of the host was revoked'],
    ['is from before a floor that rose', { version: BUILDS.old }, 'from before the host could serve an app whose scopes were moved'],
  ])('is uploaded again once its build %s, as the version the script runs and no other, and never once nobody knows it', async (how, row, why) => {
    const w = await turned(how.split(' ').at(-1)!);
    const runs = await push(w.name, '0.2.0', 'next');
    await ok(promote(w.slug, runs.id));
    const sent = () => uploads.filter((u) => u.ref === w.ref).length;
    const before = sent();
    await withBuild('next', row, async () => {
      await ok(promote(w.slug, runs.id));
      expect([sent(), scopeClass(w.ref)]).toEqual([before + 1, ['SCOPE=SupervisedScopeDO']]);
      const other = await push(w.name, '0.3.0', 'next');
      await refused(promote(w.slug, other.id), SCOPE_END_FORM_REASON, why);
      await refused(promote(w.slug, other.id), SCOPE_END_FORM_REASON, `or promote version ${w.both.id}, which has both scope classes`);
    });
    await withBuild('next', null, () => refused(promote(w.slug, runs.id), SCOPE_END_FORM_REASON, 'not one this platform trusts'));
    expect(sent()).toBe(before + 1);
  });

  it('is not turned itself: refused before the record changes, on a script that never was and on one whose record says it was', async () => {
    const fresh = await push('never', '0.1.0', 'good');
    await ok(promote(fresh.verticalSlug, fresh.id));
    const { ref } = (await host.admin.verticalServing(staff, fresh.verticalSlug))!;
    await refused(change(fresh.verticalSlug, ref, 'supervised'), SCOPE_END_FORM_REASON, 'Promote a version with both scope classes first');
    expect(await formOf(ref)).toBeNull();

    const w = await turned('drifted');
    const onHost = await push(w.name, '0.2.0', 'good');
    await ok(promote(w.slug, onHost.id));
    // An upload from before the record was followed.
    live.set(w.ref, [SCOPE]);
    await refused(change(w.slug, w.ref, 'supervised'), SCOPE_END_FORM_REASON, 'promote the version it runs again');
    expect(await formOf(w.ref)).toMatchObject({ state: 'supervised', wayBack: w.both.id });
    await ok(promote(w.slug, onHost.id));
    expect(scopeClass(w.ref)).toEqual(['SCOPE=SupervisedScopeDO']);
    // And a turn that is asked for again keeps the version the way back goes through.
    await ok(promote(w.slug, w.both.id));
    await record(w, { state: 'returning' });
    await ok(change(w.slug, w.ref, 'supervised'));
    expect(await formOf(w.ref)).toMatchObject({ state: 'supervised', wayBack: w.both.id });
  });

  it('is refused over a script that has run a data class of the app\'s own, before the channel moves', async () => {
    const w = await turned('ledger', ['LedgerDO']);
    const next = await push(w.name, '0.2.0', 'good');
    const before = uploads.length;
    await refused(promote(w.slug, next.id), SCOPE_END_FORM_REASON, 'the script has run LedgerDO');
    expect([uploads.length, await prodOf(w.slug)]).toEqual([before, w.both.id]);
  });

  it('is served to a named environment\'s turned script too, with its own way back', async () => {
    const w = await moved('env');
    const ref = `${w.ref}-staging`;
    const s = await scopeOn(w.slug, ref, { kind: 'preview', slug: previewScopeSlug(w.slug, 'staging') });
    await host.admin.bindScopeVersion(staff, t, s, w.both.id);
    await host.admin.setScopeServingRef(staff, t, s, ref);
    expect((await app.request(`${at(w.slug)}/environments`, { method: 'POST', headers: json, body: JSON.stringify({ name: 'staging' }) })).status).toBe(201);
    const env = { tenantId: t, vertical: w.slug, name: 'staging' };
    const claim = ulid();
    expect(await host.admin.claimEnvironmentServe(staff, env, claim, 60_000)).toBe(true);
    const { doClasses } = (await host.admin.verticalServing(staff, w.slug))!;
    await host.admin.setEnvironmentServing(staff, env, { ref, versionId: w.both.id, doClasses, migrationTag: 'v1' }, null, claim);
    await host.admin.releaseEnvironmentServe(staff, env, claim);
    await host.admin.recordWireAuth!(staff, { ...(await host.admin.listWireAuth!(staff, { reach: { fleet: true }, verticalSlug: w.slug, deploymentRef: w.ref, limit: 1 }))[0]!, deploymentRef: ref });
    live.set(ref, live.get(w.ref)!);
    const next = await push(w.name, '0.2.0', 'good');
    const serve = async () => app.request(`${at(w.slug)}/environments/staging/serve`, {
      method: 'POST', headers: json, body: JSON.stringify({ versionId: next.id, acknowledge: await acknowledged(w.slug, next.id, w.both.id) }),
    });
    await refused(serve(), FACET_SCOPES_NEED_CLASS_REASON, '1 install of this app lives in a facet');
    await ok(change(w.slug, ref, 'supervised'));
    // Staff put the broker back into its object just before the serve holds the script: the serve sees that.
    const hold = host.admin.holdStoreDriver.bind(host.admin);
    const before = uploads.length;
    const putBack = vi.spyOn(host.admin, 'holdStoreDriver').mockImplementation(async (who, asked) => {
      if (asked.driver === brokerScriptHoldKey(ref)) broker = { form: 'object', moving: null };
      return hold(who, asked);
    });
    try {
      await refused(serve(), OBJECT_BROKERS_LEFT_REASON, '1 delivery broker of this app is still in the object form');
      expect([uploads.length, (await formOf(ref))?.wayBack]).toEqual([before, undefined]);
    } finally {
      putBack.mockRestore();
    }
    broker = { form: 'facet', moving: null };
    await ok(serve());
    expect([scopeClass(ref), (await formOf(ref))?.wayBack, await formOf(w.ref)]).toEqual([['SCOPE=SupervisedScopeDO'], w.both.id, null]);
    await withBuild('good', { state: 'revoked', revoked: { on: '2026-12-01', reason: 'a test' } }, () => ok(serve()));
  });

  it('is a version an install in a facet may move to between majors, where the newer major\'s script is turned, and not before', async () => {
    const admitted = async (version: string, form: Form) => {
      const v = await push('majors', version, form);
      if ((await host.admin.getVersion(staff, v.id, v.verticalSlug))?.admission !== 'admitted') await host.admin.admitVersion(staff, v.id);
      return v;
    };
    const first = await admitted('0.0.1', 'both');
    const slug = first.verticalSlug;
    await host.admin.setVerticalListed(staff, slug, true);
    await ok(promote(slug, (await admitted('1.0.0', 'both')).id));
    const s = await scopeOn(slug, (await host.admin.verticalServing(staff, slug))!.ref);
    const two = await admitted('2.0.0', 'both');
    await ok(app.request(`${at(slug)}/channels/prod/promote`, { method: 'POST', headers: json, body: JSON.stringify({ versionId: two.id, earlierMajorEndsAt: '2099-01-01T00:00:00.000Z' }) }));
    const { ref } = (await host.admin.verticalServing(staff, slug))!;
    const onHost = await admitted('2.1.0', 'good');
    // No install is on the newer major yet, so nothing but the script's own record tells the two worlds apart.
    await ok(promote(slug, onHost.id));
    const move = () => app.request(`/tenants/${t}/scopes/${s}/adopt-major`, { method: 'POST', headers: json, body: JSON.stringify({ major: 2 }) });
    await refused(move(), FACET_SCOPES_NEED_CLASS_REASON, 'lives in a facet');
    await ok(promote(slug, two.id));
    await ok(change(slug, ref, 'supervised'));
    await ok(promote(slug, onHost.id));
    expect(copied).toEqual([]);
    await move();
    expect(copied).toEqual([s]);
  });

  it('is what the class readers answer: a stranded copy\'s class, and the classes the script holds', async () => {
    const w = await turned('readers');
    const next = await push(w.name, '0.2.0', 'good');
    await ok(promote(w.slug, next.id));
    expect(await strandedClassOf(host.admin, staff, t, w.scopes[0]!, w.ref)).toBe('SupervisedScopeDO');
    const manifestJson = await host.admin.versionManifest(staff, w.slug, next.id);
    expect(scriptClassesHeld(w.ref, live.get(w.ref)!, { manifestJson })).toEqual([]);
  });
});

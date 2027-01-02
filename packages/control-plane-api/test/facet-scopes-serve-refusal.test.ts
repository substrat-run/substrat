import { createControlPlaneApi } from './setup/build-fixtures.js';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { SqliteScopeHost } from '@substrat-run/adapter-sqlite';
import { CARRIED_AWAY_KEY, previewScopeSlug, ulid } from '@substrat-run/kernel';
import { FACET_SCOPES_NEED_CLASS_REASON, PLATFORM_SWEEP_HOST_KEY, platformActorId, scopeId, tenantId, type ScopeId } from '@substrat-run/contracts';
import { heldManifest } from './held-manifest.js';
import { NO_SERVICE_ACCOUNTS } from './no-service-accounts.js';
import {
  ControlPlaneError,
  createWfpUploader,
  DEV_ACTOR_HEADER,
  UNSAFE_devPlatformActorAuth,
  type VerticalClient,
} from '../src/index.js';
import { storeMarks } from './helpers/store-marks.js';

const marked = storeMarks();

/**
 * Track B: a version whose bundle lacks the supervisor class (`SupervisedScopeDO`) cannot serve a scope
 * a facet holds. The serving record keeps the union of classes and the uploader sends no deleted class,
 * so nothing is deleted, and before this guard nothing refused either: the promote (and so a rollback,
 * which is a promote of an older version) uploaded the class-less bundle over scopes living in facets.
 *
 * Driven through the real uploader with Cloudflare stubbed at `fetch`, so "nothing was uploaded" is
 * read off the script PUTs the runtime would have been sent. Each scope's standing is its deployment's
 * answer to `facetMoveState`, stubbed per scope.
 */
describe('a version without the supervisor class is refused while scopes live in facets', () => {
  const ENTRY = 'export default {}';
  /** It writes the invocation line with a kernel from before the platform stamp, so it gets no platform entry. */
  const UNWRAPPED = 'console.log(JSON.stringify({ substrat: "invocation", status: 200 })); export default {}';
  /** Each archive script's entry, where it is not {@link ENTRY}. */
  const entries = new Map<string, string>();
  const staff = platformActorId.parse(ulid());
  const t = tenantId.parse(ulid());
  const auth = { [DEV_ACTOR_HEADER]: staff };
  const json = { ...auth, 'content-type': 'application/json' };
  let dir: string;
  let host: SqliteScopeHost;
  let app: ReturnType<typeof createControlPlaneApi>;
  /** Script PUTs, by script name. */
  const puts: string[] = [];
  /** And what each sent: its main module's text, and its metadata. */
  const uploads: { ref: string; entry: string; meta: { main_module: string; migrations?: object; bindings: { class_name?: string }[] } }[] = [];
  /** What each scope's deployment answers. */
  const supervised = new Set<string>();
  /** Of those, the ones whose facet was emptied since: the object names the class all the same. */
  const emptied = new Set<string>();
  const registered = new Set<string>();
  const unreachable = new Set<string>();
  /** Scopes whose deployment answers that it holds nothing of them. */
  const nowhere = new Set<string>();
  /** Scopes with a copy marked in their facet, and those whose deployment predates saying so. */
  const keptInFacet = new Set<string>();
  const silent = new Set<string>();
  /** Scopes of a plugin inside its host app, whose answer has no such mark. */
  const plugins = new Set<string>();
  const asked: string[] = [];
  /** By which script each was asked. */
  const scriptsAsked: { ref: string; scope: string }[] = [];
  const moveCalls: string[] = [];
  /** Run when a move is registered, before the door reads what serves the scope again. */
  let onRegister: (() => Promise<void>) | null = null;
  const deployment = {
    databaseSize: async () => 1024,
    loadMarker: async () => 'unfenced',
    listScopeTables: async () => [],
    readTombstoneTable: async (s: string) => ({
      columns: ['key', 'value'], rows: emptied.has(s) ? [[CARRIED_AWAY_KEY, JSON.stringify({ to: 'another-script', at: '2026-12-26T00:00:00.000Z' })]] : [],
    }),
    ...NO_SERVICE_ACCOUNTS,
    requestFacetMove: async (s: string) => {
      moveCalls.push(`request ${s}`);
      registered.add(s);
      await onRegister?.();
      return { registered: { scopeId: s, requestedAt: '2026-12-26T00:00:00.000Z', attempts: 0 } };
    },
    withdrawFacetMove: async (s: string) => {
      moveCalls.push(`withdraw ${s}`);
      return { withdrawn: registered.delete(s), class: 'object' };
    },
    facetMoveState: async (s: string) => {
      asked.push(s);
      if (unreachable.has(s)) throw new ControlPlaneError(502, 'the deployment did not answer');
      if (plugins.has(s)) return { class: 'plugin', registration: null };
      return {
        class: nowhere.has(s) ? 'none' : supervised.has(s) ? 'supervised' : 'object',
        registration: registered.has(s) ? { scopeId: s, requestedAt: '2026-12-26T00:00:00.000Z', attempts: 0 } : null,
        ...(silent.has(s) ? {} : { keptCopy: keptInFacet.has(s) ? 'facet' : null }),
      };
    },
  } as unknown as VerticalClient;

  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), 'cp-facet-serve-'));
    host = new SqliteScopeHost({
      dir,
      permissions: { modules: [], scopeTypes: [{ name: 'home', modules: [], children: ['record'] }, { name: 'record', modules: [] }] },
    });
    app = createControlPlaneApi({
      host,
      authenticate: UNSAFE_devPlatformActorAuth(),
      // A person acknowledges the missing safety copy of a release that migrates installs.
      humanStaffActor: async () => staff,
      deployVertical: createWfpUploader({ accountId: 'acct', namespace: 'ns', apiToken: 'tok' }),
      fetchVerticalModules: async (ref) => [
        { name: 'worker.js', content: new TextEncoder().encode(entries.get(ref) ?? ENTRY), contentType: 'application/javascript+module' },
      ],
      resolveVerticalRef: async (ref) => marked(ref, {
        ...deployment,
        facetMoveState: (s: ScopeId) => (scriptsAsked.push({ ref, scope: s }), deployment.facetMoveState(s)),
      } as VerticalClient),
      resolveVerticalVersion: async (slug, id) => marked(`${slug} ${id}`, deployment),
      scopeFacetMoveApps: 'all',
      platformBaseDomains: ['global.substrat.run'],
    });
    await host.admin.createTenant(staff, { id: t, slug: 'facet-serve', name: 'facet-serve' });
  });
  afterAll(async () => {
    await host.close();
    rmSync(dir, { recursive: true, force: true });
  });
  beforeEach(() => {
    supervised.clear();
    registered.clear();
    unreachable.clear();
    nowhere.clear();
    keptInFacet.clear();
    silent.clear();
    asked.length = 0;
    moveCalls.length = 0;
    onRegister = null;
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string, init?: { method?: string; body?: unknown }) => {
        if (init?.method === 'PUT' && init.body instanceof FormData) {
          const ref = decodeURIComponent(String(url).split('/scripts/')[1] ?? '');
          const textOf = async (part: unknown) => (typeof part === 'string' ? part : (part as Blob).text());
          const meta = JSON.parse(await textOf(init.body.get('metadata'))) as (typeof uploads)[number]['meta'];
          uploads.push({ ref, meta, entry: await textOf(init.body.get(meta.main_module)) });
          puts.push(ref);
        }
        return new Response('{}', { status: 200 });
      }),
    );
  });
  afterEach(() => vi.unstubAllGlobals());

  const BASE = [
    { type: 'durable_object_namespace', name: 'SCOPE', class_name: 'ScopeDO' },
  ];
  const SUPERVISED = { type: 'durable_object_namespace', name: 'SCOPE_SUPERVISED', class_name: 'SupervisedScopeDO' };
  const push = async (name: string, version: string, withClass: boolean, entry = ENTRY, over: object = {}): Promise<{ id: string; verticalSlug: string }> => {
    const bindings = withClass ? [...BASE, SUPERVISED] : BASE;
    const manifest = await heldManifest({
      version,
      entry: 'worker.js',
      compatibilityDate: '2025-01-01',
      doClasses: bindings.map((b) => b.class_name),
      bindings,
      digests: { manifest: 'm1', permission: 'p1', migration: 'g1' },
      registry: { permissions: [], roles: [], entityGrants: [] },
      ...over,
    });
    const fd = new FormData();
    fd.set('manifest', JSON.stringify(manifest));
    fd.set('tenant', 'facet-serve');
    fd.set('worker.js', new Blob([entry], { type: 'application/javascript+module' }), 'worker.js');
    const res = await app.request(`/verticals/${name}/deploy`, { method: 'POST', headers: auth, body: fd });
    expect(res.status, await res.clone().text()).toBe(201);
    const v = (await res.json()) as { id: string; verticalSlug: string };
    entries.set((await host.admin.getVersion(staff, v.id, v.verticalSlug))!.deploymentRef!, entry);
    return v;
  };
  /** Promote with the migration acknowledgement a class change asks for, read off the review as a person would. */
  const promote = async (slug: string, versionId: string) => {
    const base = (await host.admin.listChannels(staff, slug)).find((ch) => ch.channel === 'prod')?.versionId;
    let acknowledge: object | undefined;
    if (base && base !== versionId) {
      const shown = await app.request(`/verticals/${encodeURIComponent(slug)}/versions/${versionId}/migrations?base=${base}`, { headers: auth });
      const review = ((await shown.json()) as { review: object }).review;
      acknowledge = { migrationChange: true, review, withoutCopy: true };
    }
    return app.request(`/verticals/${encodeURIComponent(slug)}/channels/prod/promote`, {
      method: 'POST',
      headers: json,
      body: JSON.stringify({ versionId, ...(acknowledge ? { acknowledge } : {}) }),
    });
  };
  const prodOf = async (slug: string) => (await host.admin.listChannels(staff, slug)).find((ch) => ch.channel === 'prod')?.versionId;

  /**
   * An app whose old version has no supervisor class and whose new one does, served at the new one,
   * with `installs` scopes on its serving script.
   */
  const world = async (name: string, installs = 2) => {
    const without = await push(name, '0.1.0', false);
    const withClass = await push(name, '0.2.0', true);
    const slug = withClass.verticalSlug;
    const first = await promote(slug, withClass.id);
    expect(first.status, await first.clone().text()).toBe(200);
    const serving = await host.admin.verticalServing(staff, slug);
    expect(serving?.doClasses).toContain('SupervisedScopeDO');
    const scopes: ScopeId[] = [];
    for (let i = 0; i < installs; i++) {
      const s = scopeId.parse(ulid());
      await host.provisionScope(staff, { tenantId: t, scopeId: s, vertical: slug });
      await host.admin.activateScope(staff, t, s);
      await host.admin.setScopeServingRef(staff, t, s, serving!.ref);
      scopes.push(s);
    }
    return { slug, without, withClass, scopes, ref: serving!.ref };
  };

  it('refuses a rollback to a version without the class while an install lives in a facet: 409, its text, nothing uploaded or moved', async () => {
    const w = await world('rollback-moved');
    supervised.add(w.scopes[0]!);
    const putsBefore = puts.length;
    const res = await promote(w.slug, w.without.id);
    expect(res.status).toBe(409);
    const body = (await res.json()) as { error: string; reason?: string };
    expect(body.reason).toBe(FACET_SCOPES_NEED_CLASS_REASON);
    expect(body.error).toContain('a version without the class cannot serve scopes that live in facets'.replace(/^a/, 'A'));
    expect(body.error).toContain('1 install of this app lives in a facet');
    expect(body.error).toContain('keeps substrat.entry.scopes (or substrat.handWrittenEntry.scopes): "new-supervised"');
    expect(body.error).toContain('moving it back out of its facet is done by platform staff');
    expect(puts.length).toBe(putsBefore);
    expect(await prodOf(w.slug)).toBe(w.withClass.id);
    expect((await host.admin.verticalServing(staff, w.slug))?.versionId).toBe(w.withClass.id);
  });

  /** An install served from another script by now, with a copy on `ref` that the ledger has in `state`. */
  const leftCopy = async (w: { slug: string; ref: string }, state: 'eligible' | 'retained' | 'kept' | 'done'): Promise<ScopeId> => {
    const s = scopeId.parse(ulid());
    await host.provisionScope(staff, { tenantId: t, scopeId: s, vertical: w.slug });
    await host.admin.activateScope(staff, t, s);
    await host.admin.setScopeServingRef(staff, t, s, `${w.slug}-elsewhere`);
    const move = ulid();
    await host.admin.recordScopeScriptCopy(staff, t, s, w.ref, move, { role: 'source' });
    await host.admin.settleScopeScriptCopy(staff, t, s, w.ref, move, state, { loadStamp: null, revision: null });
    return s;
  };

  it.each([
    ['is in a facet there', 'in', supervised, 'eligible', '1 old copy of installs that were moved to another script is still in a facet of this one'],
    ['is kept for staff, marked in its facet', 'marked', keptInFacet, 'kept', '1 old copy of installs'],
    ['does not say where it is', 'silent', unreachable, 'retained', 'could not be read'],
  ] as const)('refuses a version without the class while the old copy of an install served elsewhere %s', async (_name, name, which, state, text) => {
    const w = await world(`left-${name}`, 1);
    const s = await leftCopy(w, state);
    which.add(s);
    scriptsAsked.length = 0;
    const putsBefore = puts.length;
    const res = await promote(w.slug, w.without.id);
    const body = (await res.json()) as { error: string; reason?: string };
    expect([res.status, body.reason]).toEqual([409, FACET_SCOPES_NEED_CLASS_REASON]);
    expect(body.error).toContain(text);
    expect(puts.length).toBe(putsBefore);
    // At the script that is to be replaced, not where the install is served.
    expect(new Set(scriptsAsked.filter((a) => a.scope === s).map((a) => a.ref))).toEqual(new Set([w.ref]));
  });

  it('names the old copies beside an install that lives there, so both are settled at once', async () => {
    const w = await world('left-both', 1);
    supervised.add(w.scopes[0]!);
    supervised.add(await leftCopy(w, 'eligible'));
    const { error } = (await (await promote(w.slug, w.without.id)).json()) as { error: string };
    expect(error).toContain('1 install of this app lives in a facet');
    expect(error).toContain('1 old copy of installs that were moved to another script is still in a facet of this one as well');
  });

  it('serves it where the old copies there are settled, in the object form, or gone', async () => {
    const w = await world('left-none', 1);
    supervised.add(await leftCopy(w, 'done'));
    await leftCopy(w, 'eligible');
    nowhere.add(await leftCopy(w, 'eligible'));
    // Emptied, and its entry kept for the sign-in records the script still has.
    const records = await leftCopy(w, 'retained');
    supervised.add(records);
    emptied.add(records);
    // One that left from its object, with a move into the facet registered and never run: no later step drops that.
    const left = await leftCopy(w, 'retained');
    registered.add(left);
    emptied.add(left);
    const res = await promote(w.slug, w.without.id);
    expect(res.status, await res.clone().text()).toBe(200);
  });

  it('reads the ledger after the installs: one that leaves the script between the two reads is counted', async () => {
    const w = await world('leaves-between', 1);
    const s = w.scopes[0]!;
    // In its facet since the promote's first judgement. It leaves once the first of the last judgement's two reads is done,
    // whichever that is, and nothing judges again after it.
    let last = false;
    const leaves = async () => {
      if (!last) return;
      last = false;
      const move = ulid();
      await host.admin.recordScopeScriptCopy(staff, t, s, w.ref, move, { role: 'source' });
      await host.admin.settleScopeScriptCopy(staff, t, s, w.ref, move, 'eligible', { loadStamp: null, revision: null });
      await host.admin.setScopeServingRef(staff, t, s, `${w.slug}-elsewhere`);
    };
    const { listScopes, scriptHolds, promoteVersion } = host.admin;
    const guards = (filter?: { status?: unknown }) => Array.isArray(filter?.status) && filter.status.includes('archiving');
    const spies = [
      vi.spyOn(host.admin, 'promoteVersion').mockImplementation(async (...a) => { await promoteVersion.apply(host.admin, a); last = !a[5]?.judgeOnly; if (last) supervised.add(s); }),
      vi.spyOn(host.admin, 'listScopes').mockImplementation(async (...a) => { const out = await listScopes.apply(host.admin, a); if (guards(a[1])) await leaves(); return out; }),
      vi.spyOn(host.admin, 'scriptHolds').mockImplementation(async (...a) => { const out = await scriptHolds.apply(host.admin, a); await leaves(); return out; }),
    ];
    try {
      const res = await promote(w.slug, w.without.id);
      expect(res.status, await res.clone().text()).toBe(409);
      expect(await res.text()).toMatch(/1 install of this app lives in a facet|1 old copy of installs/);
    } finally {
      for (const spy of spies) spy.mockRestore();
    }
  });

  it.each([
    ['a move left a copy in an install\'s facet', 'copy', keptInFacet, '1 install of this app lives in a facet'],
    ['an install\'s deployment does not say whether one did', 'silent', silent, 'could not be read'],
    ['an install is a plugin\'s, in its facet', 'plugin', plugins, '1 install of this app lives in a facet'],
  ] as const)('refuses a version without the class while %s', async (_name, slug, which, text) => {
    const w = await world(`kept-${slug}`);
    which.add(w.scopes[0]!);
    const putsBefore = puts.length;
    const res = await promote(w.slug, w.without.id);
    const body = (await res.json()) as { error: string; reason?: string };
    expect([res.status, body.reason]).toEqual([409, FACET_SCOPES_NEED_CLASS_REASON]);
    expect(body.error).toContain(text);
    expect(puts.length).toBe(putsBefore);
  });

  it('refuses while a move is registered (moving), and counts every install that is in or moving', async () => {
    const w = await world('rollback-moving', 3);
    registered.add(w.scopes[0]!);
    supervised.add(w.scopes[1]!);
    const res = await promote(w.slug, w.without.id);
    expect(res.status).toBe(409);
    expect(((await res.json()) as { error: string }).error).toContain('2 installs of this app live in a facet or are moving into or out of one');
    expect(await prodOf(w.slug)).toBe(w.withClass.id);
  });

  it.each([
    ['does not answer', 'rollback-unread', unreachable],
    ['answers that it holds nothing of it', 'rollback-nowhere', nowhere],
  ])('fails closed when an install\'s deployment %s, and says it could not read it', async (_how, name, which) => {
    const w = await world(name);
    which.add(w.scopes[1]!);
    const putsBefore = puts.length;
    const res = await promote(w.slug, w.without.id);
    expect(res.status).toBe(409);
    const body = (await res.json()) as { error: string; reason?: string };
    expect(body.reason).toBe(FACET_SCOPES_NEED_CLASS_REASON);
    expect(body.error).toContain('whether 1 install of this app lives in one could not be read');
    expect(puts.length).toBe(putsBefore);
    // Staff's progress shows that install as one it could not read, never as one still in its object.
    const progress = await app.request(`/facet-moves/progress?vertical=${encodeURIComponent(w.slug)}&tenantId=${t}`, { headers: auth });
    const { scopes } = (await progress.json()) as { scopes: { scopeId: string; standing: string }[] };
    expect(scopes.find((s) => s.scopeId === w.scopes[1])?.standing).toBe('unreachable');
  });

  it('serves no stored version whose SCOPE names the supervisor class, and changes nothing', async () => {
    const pushed = await push('bound-as-scope', '0.1.0', true);
    const slug = pushed.verticalSlug;
    // No push stores such a version (the sandbox contract): this one is read back as if it had been.
    const real = host.admin.versionManifest.bind(host.admin);
    let onlyServed = false;
    const planted = vi.spyOn(host.admin, 'versionManifest').mockImplementation(async (actor, of, versionId) => {
      const stored = await real(actor, of, versionId);
      if (onlyServed && (await prodOf(slug)) !== pushed.id) return stored;
      return stored && JSON.stringify({ ...(JSON.parse(stored) as object), bindings: [{ ...SUPERVISED, name: 'SCOPE' }] });
    });
    puts.length = 0;
    try {
      const res = await promote(slug, pushed.id);
      expect(res.status, await res.clone().text()).toBe(409);
      expect(await res.text()).toContain("was not promoted: 'SCOPE' names SupervisedScopeDO");
    } catch (err) {
      planted.mockRestore();
      throw err;
    }
    expect(puts).toEqual([]);
    expect(await host.admin.verticalServing(staff, slug)).toBeNull();
    expect(await prodOf(slug)).toBeUndefined();
    expect(asked).toEqual([]);
    // Read so only once the channel has moved, it is refused where every upload starts, before the uploader is called.
    onlyServed = true;
    try {
      expect(await (await promote(slug, pushed.id)).text()).toMatch(/was not served: 'SCOPE' names SupervisedScopeDO.*Nothing was uploaded/);
    } finally {
      planted.mockRestore();
    }
    expect(puts).toEqual([]);
    // The same version, its bindings as they were pushed, is served.
    expect((await promote(slug, pushed.id)).status).toBe(200);
    expect(puts).not.toEqual([]);
  });

  it('behaves as today for a target with the class, and for an app with no install in a facet', async () => {
    const w = await world('as-today');
    // Nothing in a facet: the rollback runs as before.
    const back = await promote(w.slug, w.without.id);
    expect(back.status, await back.clone().text()).toBe(200);
    expect(await prodOf(w.slug)).toBe(w.without.id);
    // A target with the class asks no deployment, even with a scope in a facet.
    supervised.add(w.scopes[0]!);
    asked.length = 0;
    const forward = await promote(w.slug, w.withClass.id);
    expect(forward.status, await forward.clone().text()).toBe(200);
    expect(asked).toEqual([]);
  });

  /** The last upload to `ref`: whether the platform exports the class for it, and that it binds none and asks for no class change. */
  const keptOn = (ref: string) => {
    const { entry, meta } = uploads.filter((u) => u.ref === ref).at(-1)!;
    return { kept: /export class SupervisedScopeDO /.test(entry), migrations: meta.migrations, bound: meta.bindings.some((b) => b.class_name === 'SupervisedScopeDO') };
  };
  const KEPT = { kept: true, migrations: undefined, bound: false };
  const OWN = { kept: false, migrations: undefined, bound: true };

  it('keeps the class exported when a version without it serves a script that has run it, and hands it back to the next one that has it', async () => {
    const w = await world('kept-class');
    expect(keptOn(w.ref)).toMatchObject({ kept: false, bound: true });
    expect((await promote(w.slug, w.without.id)).status).toBe(200);
    expect(keptOn(w.ref)).toEqual(KEPT);
    // The record still says the script has the class, so the version that brings it back declares nothing new.
    expect((await promote(w.slug, w.withClass.id)).status).toBe(200);
    expect(keptOn(w.ref)).toEqual(OWN);
    // And it opens no way round the refusal: the guard reads what the version declares.
    expect((await promote(w.slug, w.without.id)).status).toBe(200);
    supervised.add(w.scopes[0]!);
    const before = uploads.length;
    await refusedWith(await promote(w.slug, w.without.id), '1 install of this app lives in a facet');
    expect(uploads).toHaveLength(before);
  });

  /** The same of the sweeper's class: where the entry takes it from, and what the upload binds and declares. */
  const sweeperOn = (ref: string) => {
    const { entry, meta } = uploads.filter((u) => u.ref === ref).at(-1)!;
    return {
      from: /export class SweeperDO /.test(entry) ? 'kept' : /export \{ SweeperDO \} from/.test(entry) ? 'platform' : 'nowhere',
      migrations: meta.migrations,
      bound: meta.bindings.some((b) => b.class_name === 'SweeperDO'),
    };
  };

  it('keeps the supplied sweeper\'s class when a version without schedules serves a script that has run it, and supplies it again after', async () => {
    const without = await push('kept-sweeper', '0.1.0', false);
    const swept = await push('kept-sweeper', '0.2.0', false, `globalThis[Symbol.for("${PLATFORM_SWEEP_HOST_KEY}")] = () => null; export default {}`, {
      schedules: [{ moduleId: 'kept', operation: 'kept/tick', cadence: { everyMinutes: 5 } }],
      sweeperClasses: [],
    });
    const slug = swept.verticalSlug;
    expect((await promote(slug, swept.id)).status).toBe(200);
    const { ref } = (await host.admin.verticalServing(staff, slug))!;
    expect(sweeperOn(ref)).toMatchObject({ from: 'platform', bound: true });
    expect((await promote(slug, without.id)).status).toBe(200);
    expect(sweeperOn(ref)).toEqual({ from: 'kept', migrations: undefined, bound: false });
    expect((await promote(slug, swept.id)).status).toBe(200);
    expect(sweeperOn(ref)).toEqual({ from: 'platform', migrations: undefined, bound: true });
  });

  it('refuses a version the platform cannot add the kept class to, before its channel moves', async () => {
    const w = await world('kept-unwrapped', 0);
    const old = await push('kept-unwrapped', '0.3.0', false, UNWRAPPED);
    const before = uploads.length;
    const res = await promote(w.slug, old.id);
    expect([res.status, await res.text()]).toEqual([422, expect.stringMatching(/keeps SupervisedScopeDO .*predates the platform stamp.*Nothing was uploaded/)]);
    expect([await prodOf(w.slug), uploads.length]).toEqual([w.withClass.id, before]);
    // A script that has run none of them takes it as before.
    const plain = await push('never-kept', '0.1.0', false, UNWRAPPED);
    expect((await promote(plain.verticalSlug, plain.id)).status).toBe(200);
  });

  it('asks no deployment for an app whose serving script never had the class', async () => {
    const a = await push('never-class', '0.1.0', false);
    const b = await push('never-class', '0.2.0', false);
    expect((await promote(a.verticalSlug, a.id)).status).toBe(200);
    const serving = await host.admin.verticalServing(staff, a.verticalSlug);
    const s = scopeId.parse(ulid());
    await host.provisionScope(staff, { tenantId: t, scopeId: s, vertical: a.verticalSlug });
    await host.admin.activateScope(staff, t, s);
    await host.admin.setScopeServingRef(staff, t, s, serving!.ref);
    supervised.add(s);
    const res = await promote(a.verticalSlug, b.id);
    expect(res.status, await res.clone().text()).toBe(200);
    expect(keptOn(serving!.ref)).toEqual({ kept: false, migrations: undefined, bound: false });
    expect(asked).toEqual([]);
  });

  /** A scope of `slug` in tenant `tenant`, bound to `versionId` and kept on that version's own script. */
  const scopeOn = async (slug: string, versionId: string, extra: { kind?: 'preview'; slug?: string; tenant?: typeof t } = {}) => {
    const s = scopeId.parse(ulid());
    const tenant = extra.tenant ?? t;
    await host.provisionScope(staff, { tenantId: tenant, scopeId: s, vertical: slug, ...(extra.kind ? { kind: extra.kind } : {}), ...(extra.slug ? { slug: extra.slug } : {}) });
    await host.admin.activateScope(staff, tenant, s);
    await host.admin.bindScopeVersion(staff, tenant, s, versionId);
    return s;
  };
  const refusedWith = async (res: Response, text: string) => {
    expect(res.status, await res.clone().text()).toBe(409);
    const body = (await res.json()) as { error: string; reason?: string };
    expect(body.reason).toBe(FACET_SCOPES_NEED_CLASS_REASON);
    expect(body.error).toContain(text);
  };

  it('holds against a move registered after the promote\'s own check: judged again right before the upload', async () => {
    const w = await world('late-move');
    // The move lands once the promote has moved its channel, after the early check found nothing.
    const real = host.admin.promoteVersion.bind(host.admin);
    const spy = vi.spyOn(host.admin, 'promoteVersion').mockImplementation(async (...args) => {
      await real(...args);
      if (!args[5]?.judgeOnly) registered.add(w.scopes[0]!);
    });
    const putsBefore = puts.length;
    try {
      const res = await promote(w.slug, w.without.id);
      await refusedWith(res, 'Nothing was uploaded: the version that ran before still serves');
    } finally {
      spy.mockRestore();
    }
    expect(puts.length).toBe(putsBefore);
    expect((await host.admin.verticalServing(staff, w.slug))?.versionId).toBe(w.withClass.id);
  });

  it('the move door registers nothing while a version without the class is about to serve the scope, and withdraws one that lost the race', async () => {
    const w = await world('move-door');
    const move = (s: string) => app.request(`/tenants/${t}/scopes/${s}/facet-move`, { method: 'POST', headers: json });
    // A promote moving the channel to the class-less version while this registration is in flight:
    // the door reads the channel after registering, and withdraws. The channel move needs the migration acknowledgement; read the review the way the promote does.
    const shown = await app.request(`/verticals/${encodeURIComponent(w.slug)}/versions/${w.without.id}/migrations?base=${w.withClass.id}`, { headers: auth });
    const review = ((await shown.json()) as { review: object }).review;
    onRegister = async () => {
      onRegister = null;
      await host.admin.promoteVersion(staff, w.slug, 'prod', w.without.id, { migrationChange: true, review } as never);
    };
    const lost = await move(w.scopes[0]!);
    expect(lost.status, await lost.clone().text()).toBe(409);
    expect(((await lost.json()) as { error: string }).error).toContain('the move was registered and withdrawn again');
    expect(moveCalls).toEqual([`request ${w.scopes[0]}`, `withdraw ${w.scopes[0]}`]);
    expect(registered.has(w.scopes[0]!)).toBe(false);
    // Now the channel names it: the next request asks the deployment nothing.
    moveCalls.length = 0;
    const refused = await move(w.scopes[1]!);
    expect(refused.status).toBe(409);
    expect(((await refused.json()) as { error: string }).error).toContain('nothing was registered');
    expect(moveCalls).toEqual([]);
  });

  it('refuses an environment serve of a version without the class while its preview lives in a facet, before anything is uploaded', async () => {
    const w = await world('env-serve', 0);
    const s = await scopeOn(w.slug, w.withClass.id, { kind: 'preview', slug: previewScopeSlug(w.slug, 'staging') });
    const base = `/verticals/${encodeURIComponent(w.slug)}`;
    expect((await app.request(`${base}/environments`, { method: 'POST', headers: json, body: JSON.stringify({ name: 'staging' }) })).status).toBe(201);
    unreachable.add(s);
    const putsBefore = puts.length;
    // The environment's own migration checkpoint, answered as its review asks, so this guard is what refuses.
    const { review } = (await (await app.request(`${base}/versions/${w.without.id}/migrations?base=${w.withClass.id}`, { headers: auth })).json()) as { review: unknown };
    const res = await app.request(`${base}/environments/staging/serve`, {
      method: 'POST', headers: json, body: JSON.stringify({ versionId: w.without.id, acknowledge: { migrationChange: true, review } }),
    });
    await refusedWith(res, 'could not be read');
    expect(puts.length).toBe(putsBefore);
  });

  it('keeps the class exported on an environment\'s script too', async () => {
    const w = await world('env-kept', 0);
    const ref = `${w.ref}-staging`;
    const s = await scopeOn(w.slug, w.withClass.id, { kind: 'preview', slug: previewScopeSlug(w.slug, 'staging') });
    await host.admin.setScopeServingRef(staff, t, s, ref);
    const base = `/verticals/${encodeURIComponent(w.slug)}`;
    expect((await app.request(`${base}/environments`, { method: 'POST', headers: json, body: JSON.stringify({ name: 'staging' }) })).status).toBe(201);
    // As its first serve at the version with the class left it.
    const at = { tenantId: t, vertical: w.slug, name: 'staging' };
    const claim = ulid();
    expect(await host.admin.claimEnvironmentServe(staff, at, claim, 60_000)).toBe(true);
    await host.admin.setEnvironmentServing(staff, at, { ref, versionId: w.withClass.id, doClasses: ['ScopeDO', 'SupervisedScopeDO', 'SweeperDO'], migrationTag: 'v1' }, null, claim);
    await host.admin.releaseEnvironmentServe(staff, at, claim);
    const { review } = (await (await app.request(`${base}/versions/${w.without.id}/migrations?base=${w.withClass.id}`, { headers: auth })).json()) as { review: unknown };
    const res = await app.request(`${base}/environments/staging/serve`, {
      method: 'POST', headers: json, body: JSON.stringify({ versionId: w.without.id, acknowledge: { migrationChange: true, review } }),
    });
    expect(res.status, await res.clone().text()).toBe(200);
    expect(keptOn(ref)).toEqual(KEPT);
    expect(sweeperOn(ref).from).toBe('kept');
    // Nor is one served there that the platform cannot add it to.
    const old = await push('env-kept', '0.3.0', false, UNWRAPPED);
    const before = uploads.length;
    const shown = (await (await app.request(`${base}/versions/${old.id}/migrations?base=${w.without.id}`, { headers: auth })).json()) as { review: unknown };
    const refused = await app.request(`${base}/environments/staging/serve`, {
      method: 'POST', headers: json, body: JSON.stringify({ versionId: old.id, acknowledge: { migrationChange: true, review: shown.review } }),
    });
    expect([refused.status, await refused.text(), uploads.length]).toEqual([422, expect.stringContaining('keeps SweeperDO, SupervisedScopeDO'), before]);
  });

  it('asks the deployment of a preview whose script classes cannot be read, and refuses the environment serve when it stands in a facet', async () => {
    const w = await world('env-unread-classes', 0);
    const bound = await push('env-unread-classes', '0.2.1', true);
    const s = await scopeOn(w.slug, bound.id, { kind: 'preview', slug: previewScopeSlug(w.slug, 'staging') });
    const base = `/verticals/${encodeURIComponent(w.slug)}`;
    expect((await app.request(`${base}/environments`, { method: 'POST', headers: json, body: JSON.stringify({ name: 'staging' }) })).status).toBe(201);
    // The preview's bound version keeps a manifest whose classes cannot be read: the script it runs on is unknown.
    const db = (host as unknown as { directory: { prepare(q: string): { get(...a: unknown[]): unknown; run(...a: unknown[]): unknown } } }).directory;
    const { manifest_json } = db.prepare('SELECT manifest_json FROM vertical_versions WHERE id = ?').get(bound.id) as { manifest_json: string };
    db.prepare('UPDATE vertical_versions SET manifest_json = ? WHERE id = ?').run(JSON.stringify({ ...JSON.parse(manifest_json), doClasses: 'unreadable' }), bound.id);
    supervised.add(s);
    const putsBefore = puts.length;
    const { review } = (await (await app.request(`${base}/versions/${w.without.id}/migrations?base=${bound.id}`, { headers: auth })).json()) as { review: unknown };
    const res = await app.request(`${base}/environments/staging/serve`, {
      method: 'POST', headers: json, body: JSON.stringify({ versionId: w.without.id, acknowledge: { migrationChange: true, review } }),
    });
    await refusedWith(res, '1 install of this app lives in a facet');
    expect(puts.length).toBe(putsBefore);
  });

  it('counts an archived install in a facet, and never refuses the repair: the version with the class again', async () => {
    const w = await world('archived', 1);
    await host.admin.archiveScope(staff, t, w.scopes[0]!);
    supervised.add(w.scopes[0]!);
    await refusedWith(await promote(w.slug, w.without.id), '1 install of this app lives in a facet');
    // The version with the class serves it again whatever stands in facets.
    expect((await promote(w.slug, w.withClass.id)).status).toBe(200);
  });

  /**
   * A listed app at major 2, with `installs` scopes still on major 1's own script (it has the class),
   * and an admitted 1.1.0 without the class. `release` puts that one into major 1.
   */
  const earlierMajorWorld = async (name: string, installs = 1) => {
    const admitted = async (version: string, withClass: boolean) => {
      const v = await push(name, version, withClass);
      if ((await host.admin.getVersion(staff, v.id, v.verticalSlug))?.admission !== 'admitted') await host.admin.admitVersion(staff, v.id);
      return v;
    };
    const first = await admitted('0.0.1', true);
    const slug = first.verticalSlug;
    await host.admin.setVerticalListed(staff, slug, true);
    const one = await admitted('1.0.0', true);
    expect((await promote(slug, one.id)).status).toBe(200);
    const stem = (await host.admin.verticalServing(staff, slug))!.ref;
    const two = await admitted('2.0.0', true);
    const next = await app.request(`/verticals/${encodeURIComponent(slug)}/channels/prod/promote`, {
      method: 'POST', headers: json, body: JSON.stringify({ versionId: two.id, earlierMajorEndsAt: '2099-01-01T00:00:00.000Z' }),
    });
    expect(next.status, await next.clone().text()).toBe(200);
    const scopes: ScopeId[] = [];
    for (let i = 0; i < installs; i++) {
      const s = scopeId.parse(ulid());
      await host.provisionScope(staff, { tenantId: t, scopeId: s, vertical: slug });
      await host.admin.activateScope(staff, t, s);
      await host.admin.setScopeServingRef(staff, t, s, stem);
      scopes.push(s);
    }
    const back = await admitted('1.1.0', false);
    const { review } = (await (await app.request(`/verticals/${encodeURIComponent(slug)}/versions/${back.id}/migrations?base=${one.id}`, { headers: auth })).json()) as { review: unknown };
    const release = () => app.request(`/verticals/${encodeURIComponent(slug)}/channels/prod/promote`, {
      method: 'POST', headers: json, body: JSON.stringify({ versionId: back.id, earlierMajor: 1, acknowledge: { migrationChange: true, review, noCopy: { installs, teams: 1 } } }),
    });
    const servedByMajor = async () =>
      (await host.admin.listVerticals(staff)).find((v) => v.slug === slug)?.earlierMajors?.find((m) => m.major === 1)?.versionId;
    return { slug, one, back, scopes, stem, release, servedByMajor };
  };
  const askMove = (s: string) => app.request(`/tenants/${t}/scopes/${s}/facet-move`, { method: 'POST', headers: json });

  it('refuses a release into an earlier major without the class, judged against that major\'s record', async () => {
    const w = await earlierMajorWorld('majors');
    supervised.add(w.scopes[0]!);
    const putsBefore = puts.length;
    await refusedWith(await w.release(), '1 install of this app lives in a facet');
    expect(puts.length).toBe(putsBefore);
  });

  it('registers no move while a release into an earlier major uploads: nothing but the upload\'s end records that release', async () => {
    const w = await earlierMajorWorld('major-upload', 2);
    const answers: { status: number; error: string }[] = [];
    const uploading = globalThis.fetch;
    vi.stubGlobal('fetch', vi.fn(async (url: string, init?: { method?: string; body?: unknown }) => {
      if (init?.method === 'PUT' && String(url).endsWith(`/scripts/${w.stem}`) && !answers.length) {
        const res = await askMove(w.scopes[0]!);
        answers.push({ status: res.status, error: ((await res.json()) as { error: string }).error });
      }
      return uploading(url, init as never);
    }));
    const released = await w.release();
    expect(released.status, await released.clone().text()).toBe(200);
    expect(answers).toEqual([{ status: 409, error: expect.stringMatching(/once it finishes; a hold left by a release that stopped lapses within 15 minutes\. Nothing was registered/) }]);
    expect(moveCalls).toEqual([]);
    expect(await w.servedByMajor()).toBe(w.back.id);
    expect(keptOn(w.stem)).toEqual(KEPT);
  });

  it('refuses a second release into an earlier major while the first one uploads, before its own upload', async () => {
    const w = await earlierMajorWorld('major-two-releases');
    let second: Response | undefined;
    let putsMeanwhile = -1;
    const uploading = globalThis.fetch;
    vi.stubGlobal('fetch', vi.fn(async (url: string, init?: { method?: string; body?: unknown }) => {
      if (init?.method === 'PUT' && String(url).endsWith(`/scripts/${w.stem}`) && !second) {
        const before = puts.length;
        second = await w.release();
        putsMeanwhile = puts.length - before;
      }
      return uploading(url, init as never);
    }));
    const first = await w.release();
    expect(first.status, await first.clone().text()).toBe(200);
    expect(putsMeanwhile).toBe(0);
    await refusedWith(second!, 'Try again once it finishes; a hold left by one that stopped lapses within 15 minutes, or release a version that has the class.');
    expect(await w.servedByMajor()).toBe(w.back.id);
  });

  it('uploads nothing into an earlier major while a move on it is being registered, and another scope may register beside it', async () => {
    const w = await earlierMajorWorld('major-registering', 2);
    let during: Response | undefined;
    let beside: Response | undefined;
    // The release finds no registration yet: the deployment has been asked and has not answered.
    onRegister = async () => {
      onRegister = null;
      beside = await askMove(w.scopes[1]!);
      registered.clear();
      during = await w.release();
      registered.add(w.scopes[0]!);
    };
    const putsBefore = puts.length;
    expect((await askMove(w.scopes[0]!)).status).toBe(202);
    expect(beside?.status).toBe(202);
    expect(await during!.clone().text()).not.toContain('channel');
    await refusedWith(during!, 'Nothing was uploaded: the version that ran before still serves.');
    expect(puts.length).toBe(putsBefore);
    expect(await w.servedByMajor()).toBe(w.one.id);
    // The registration ended, and with it what held the release: its own judgement answers now.
    await refusedWith(await w.release(), '1 install of this app lives in a facet or is moving');
  });

  it('uploads nothing into an earlier major once the release\'s own hold on it lapsed', async () => {
    const w = await earlierMajorWorld('major-lapsed');
    const real = host.admin.holdStoreDriver.bind(host.admin);
    const spy = vi.spyOn(host.admin, 'holdStoreDriver').mockImplementation(async (actor, input) => (input.renew ? false : real(actor, input)));
    const putsBefore = puts.length;
    try {
      await refusedWith(await w.release(), 'lapsed before the upload. Nothing was uploaded');
    } finally {
      spy.mockRestore();
    }
    expect(puts.length).toBe(putsBefore);
    // Its end freed the major: the same release goes through.
    expect((await w.release()).status).toBe(200);
  });

  it.each([
    ['the scope itself lives in a facet', 'parent', supervised],
    ['a child that follows it is registered to move into one', 'child', registered],
  ] as const)('refuses a move to a newer major without the class while %s', async (_name, which, standing) => {
    const name = `adopt-${which}`;
    const admitted = async (version: string, withClass: boolean) => {
      const v = await push(name, version, withClass);
      if ((await host.admin.getVersion(staff, v.id, v.verticalSlug))?.admission !== 'admitted') await host.admin.admitVersion(staff, v.id);
      return v;
    };
    const first = await admitted('0.0.1', true);
    const slug = first.verticalSlug;
    await host.admin.setVerticalListed(staff, slug, true);
    const one = await admitted('1.0.0', true);
    expect((await promote(slug, one.id)).status).toBe(200);
    const stem = (await host.admin.verticalServing(staff, slug))!.ref;
    const two = await admitted('2.0.0', false);
    const { review } = (await (await app.request(`/verticals/${encodeURIComponent(slug)}/versions/${two.id}/migrations?base=${one.id}`, { headers: auth })).json()) as { review: unknown };
    const next = await app.request(`/verticals/${encodeURIComponent(slug)}/channels/prod/promote`, {
      method: 'POST', headers: json,
      body: JSON.stringify({ versionId: two.id, earlierMajorEndsAt: '2099-01-01T00:00:00.000Z', acknowledge: { migrationChange: true, review } }),
    });
    expect(next.status, await next.clone().text()).toBe(200);
    const ids = { parent: scopeId.parse(ulid()), child: scopeId.parse(ulid()) };
    for (const s of [ids.parent, ids.child]) {
      await host.provisionScope(staff, { tenantId: t, scopeId: s, vertical: slug, ...(s === ids.child ? { scopeType: 'record', parentScopeId: ids.parent } : {}) });
      await host.admin.activateScope(staff, t, s);
      await host.admin.setScopeServingRef(staff, t, s, stem);
    }
    standing.add(ids[which]);
    const res = await app.request(`/tenants/${t}/scopes/${ids.parent}/adopt-major`, { method: 'POST', headers: json, body: JSON.stringify({ major: 2 }) });
    await refusedWith(res, '1 install of this app lives in a facet or is moving into or out of one');
    for (const s of [ids.parent, ids.child]) expect((await host.admin.getScopeRecord(staff, t, s))!.servingRef).toBe(stem);
    expect((await host.admin.listScopes(staff, { tenantId: t })).filter((x) => x.forkedFrom === ids.parent)).toEqual([]);
  });
});

import { createControlPlaneApi } from './setup/build-fixtures.js';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { formWriter } from '../src/scope-end-form.js';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { SqliteScopeHost } from '@substrat-run/adapter-sqlite';
import { previewScopeSlug, ulid } from '@substrat-run/kernel';
import { PLATFORM_SCOPE_FACET_KEY, PLATFORM_SCOPE_FACET_MODULE, platformActorId, SCOPE_END_FORM_MARK, scopeId, tenantId, type LeftCopyMark, type LeftCopyReading, type ScopeId } from '@substrat-run/contracts';
import { heldManifest } from './held-manifest.js';
import { NO_SERVICE_ACCOUNTS } from './no-service-accounts.js';
import { ControlPlaneError, createWfpUploader, DEV_ACTOR_HEADER, UNSAFE_devPlatformActorAuth, VerticalClient } from '../src/index.js';
import { endFormBindings } from '../src/deploy.js';
import { SCOPE_END_FORM_REASON, scriptFormHoldKey } from '../src/script-form-hold.js';
import { reconcileThenReassert } from '../src/reconcile.js';
import { settleRecordsGoneWithScript, strandedClassOf } from '../src/scope-copy-cleanup.js';
import { collectBlobStoreHandles } from '../src/tenant-stores.js';
import { scriptClassesHeld } from '../src/uncarried-state.js';

/**
 * Track B, the end form (scope-facets.md §7): the platform binds `SCOPE` to the supervisor class on a script
 * whose scopes are all in facets, without a push.
 *
 * Driven through the real uploader with Cloudflare stubbed at `fetch`, over deployments that hold what a script
 * holds: the object form's records and the facets, each by script, read through whichever class the script's LAST
 * UPLOAD bound as `SCOPE`. So a scope the change would lose is lost here too: `none`, and a reconcile begins it
 * again, empty.
 */
type Binding = { type: string; name: string; class_name?: string };
const SCOPE: Binding = { type: 'durable_object_namespace', name: 'SCOPE', class_name: 'ScopeDO' };
const SUPERVISED: Binding = { type: 'durable_object_namespace', name: 'SCOPE_SUPERVISED', class_name: 'SupervisedScopeDO' };

describe('endFormBindings', () => {
  const other: Binding = { type: 'kv_namespace', name: 'KV' };
  it('names the supervisor class as SCOPE and the object form for the left-copy door, and keeps the rest in place', () => {
    expect(endFormBindings([other, SCOPE, SUPERVISED])).toEqual([other, { ...SCOPE, class_name: 'SupervisedScopeDO' }, { ...SCOPE, name: 'SCOPE_OBJECT' }]);
  });
  it.each<[string, Binding[]]>([
    ['the object form alone', [SCOPE]],
    ['the end form already', [{ ...SCOPE, class_name: 'SupervisedScopeDO' }]],
    ['the second name on another class', [SCOPE, { ...SUPERVISED, class_name: 'OtherDO' }]],
    ['a class another script defines', [{ ...SCOPE, script_name: 'elsewhere' } as Binding, SUPERVISED]],
  ])('is none for %s', (_name, bindings) => expect(endFormBindings(bindings)).toBeNull());
});

describe('a script turned to the end form, and back', () => {
  const READY = `globalThis[Symbol.for("${PLATFORM_SCOPE_FACET_KEY}")]; globalThis[Symbol.for("${SCOPE_END_FORM_MARK}")]; export default {}`;
  const staff = platformActorId.parse(ulid());
  const t = tenantId.parse(ulid());
  const auth = { [DEV_ACTOR_HEADER]: staff };
  const json = { ...auth, 'content-type': 'application/json' };
  let dir: string;
  let host: SqliteScopeHost;
  let app: ReturnType<typeof createControlPlaneApi>;
  let unselected: ReturnType<typeof createControlPlaneApi>;
  const puts: string[] = [];
  /** What each script's last upload bound, as the runtime answers it. */
  const live = new Map<string, Binding[]>();
  const uploadedAt = new Map<string, number>();
  /** Each archive script's entry. */
  const entries = new Map<string, string>();
  /** `<script> <scope>`: the object form's record of a scope, and a facet holding its data. */
  const objects = new Set<string>();
  const facets = new Set<string>();
  /** Scopes a reconcile began afresh in a facet. */
  const begun: string[] = [];
  /** By script and scope, the rows of one that is not served there. */
  const unnamed = new Map<string, number | 'throw'>();
  const reconciled: { scopeId: string; existing?: true }[] = [];
  /** The app keeps no owner of record: its reconcile is a seat. */
  let ownerless = false;
  const states = new Map<string, object | 'throw'>();
  let holds: { scopeId: string; moduleId: string }[] | 'throw' = [];
  let asked: string[] = [];
  /** Run once, as the next scope is asked where it stands. */
  let onAsked: (() => Promise<void>) | null = null;
  /** Run once, as the next script PUT arrives. */
  let onPut: (() => Promise<void>) | null = null;
  /** Asks of which class answers that an isolate from before the last upload still takes. */
  let stale = 0;
  /** Scopes whose reconcile with the word that they exist fails. */
  const unproven = new Set<string>();
  /** A release that begins a scope it has no record of in the object form, whatever its facet holds. */
  let beginsEmpty = false;
  const emptied = new Set<string>();
  /** How many reconciles with the word that the scope exists an isolate of the end form still takes, and every scope's other calls until then. */
  let lateIsolate = 0;
  /** The script goes back to answering as the other form with the last reconciles. */
  let staleLate = false;
  const loaded: string[] = [];
  /** `<scope>`: what its old object answers on a turned script, and its facet's tables. */
  const oldObjects = new Map<string, LeftCopyReading>();
  const facetTables = new Map<string, Record<string, Record<string, unknown>[]>>();
  /** What each emptying was asked with. It empties, and `lost` keeps its answer. */
  const emptyings: LeftCopyMark[] = [];
  let emptying: 'ok' | 'lost' = 'ok';
  /** Runs once, after an emptying and before its answer. */
  let onEmptied: (() => Promise<unknown>) | null = null;
  const stamps = new Map<string, string>();
  let putAnswers: 'ok' | 'lost' | 'refused' = 'ok';

  const directory = () => (host as unknown as { directory: { prepare(q: string): { run(...a: unknown[]): unknown } } }).directory;
  const endForm = (ref: string) => live.get(ref)?.find((b) => b.name === 'SCOPE')?.class_name === 'SupervisedScopeDO';
  const deployment = (ref: string) => ({
    databaseSize: async () => 1024,
    // As a release new enough to be turned answers: its store can stay shut until the route names it.
    loadMarker: async (s: string) => ({ loadStamp: stamps.get(`${ref} ${s}`) ?? null, revision: '0', awaits: null }),
    moveSeal: async () => ({ done: true as const }),
    listScopeTables: async (s: string) => {
      const facet = facetTables.get(s);
      if (facet) return Object.entries(facet).map(([name, rows]) => ({ name, rowCount: rows.length, system: name.startsWith('_') }));
      const rows = unnamed.get(`${ref} ${s}`);
      if (rows === 'throw') throw new ControlPlaneError(502, 'the deployment did not answer');
      return rows ? [{ name: 'notes', rowCount: rows }] : [];
    },
    readScopeTable: async (s: string, { table, limit, offset }: { table: string; limit: number; offset: number }) => {
      const rows = facetTables.get(s)![table]!;
      const columns = Object.keys(rows[0] ?? {});
      // Two a page, so a read that stops at its first page is found out.
      return { table, columns, rows: rows.slice(offset, offset + 2).map((r) => columns.map((c) => r[c])), rowCount: rows.length, limit, offset };
    },
    leftCopy: async (at: { scopeId: string }) => oldObjects.get(at.scopeId)!,
    emptyLeftCopy: async (at: { scopeId: string; expect: LeftCopyMark }) => {
      emptyings.push(at.expect);
      oldObjects.set(at.scopeId, { loadStamp: null, revision: '0', empty: true, tables: [], other: [], keyed: [], refused: null });
      const run = onEmptied;
      onEmptied = null;
      await run?.();
      if (emptying === 'lost') throw new ControlPlaneError(504, 'no answer in time');
      return oldObjects.get(at.scopeId)!;
    },
    ...NO_SERVICE_ACCOUNTS,
    facetMoveState: async (s: string) => {
      asked.push(s);
      const run = onAsked;
      onAsked = null;
      await run?.();
      const said = states.get(s);
      if (said === 'throw') throw new ControlPlaneError(502, 'the deployment did not answer');
      const held = facets.has(`${ref} ${s}`);
      const cls = endForm(ref) || lateIsolate > 0 ? (held ? 'supervised' : 'none') : held && objects.has(`${ref} ${s}`) && !emptied.has(`${ref} ${s}`) ? 'supervised' : 'object';
      return { class: cls, registration: null, rollback: null, ...(endForm(ref) ? {} : { keptCopy: null }), ...said };
    },
    switchHolds: async () => {
      if (holds === 'throw') throw new ControlPlaneError(501, 'predates the read');
      const now = endForm(ref) !== (stale > 0 && puts.length > 0 && stale-- > 0);
      return { class: now ? 'supervised' : 'object', holds };
    },
    reconcileInstance: async (input: { scopeId: string; existing?: true }) => {
      const key = `${ref} ${input.scopeId}`;
      reconciled.push({ scopeId: input.scopeId, ...(input.existing ? { existing: true as const } : {}) });
      if (input.existing && unproven.has(input.scopeId)) throw new ControlPlaneError(502, 'the deployment did not answer');
      if (!endForm(ref) && input.existing && staleLate) stale = 1_000;
      if (!endForm(ref) && lateIsolate > 0) {
        if (input.existing) lateIsolate--;
        return {};
      }
      if (endForm(ref) && input.existing && !facets.has(key)) throw new ControlPlaneError(409, 'nothing of this scope is held here');
      if (!endForm(ref)) {
        if (input.existing && !objects.has(key)) throw new ControlPlaneError(409, 'the object form does not hold this scope');
        // Its facet's rows stand, and the object form serves it.
        if (beginsEmpty && !objects.has(key)) emptied.add(key);
        objects.add(key);
      } else if (!facets.has(key)) {
        facets.add(key);
        begun.push(input.scopeId);
      }
      return ownerless ? { owner: null } : {};
    },
    connectorGrants: async () => [],
    signInRecords: async () => ({ rows: {}, digest: '0'.repeat(64), empty: true, marks: { arrived: null, left: null }, ended: [], sites: [] }),
    redactSubject: async () => ({ events: 0, intents: 0, jobRuns: 0, idempotencyResults: 0, intentIds: [], vertical: { verticalRows: [], hookRows: [], unreachedEntities: [] } }),
    exportScopeStamped: async () => ({ tables: [], loadStamp: null, revision: '0' }),
    restoreScope: async (_t: string, s: string, _tables: unknown, opts?: { loadStamp?: string }) => {
      loaded.push(`${ref} ${s}`);
      if (opts?.loadStamp) stamps.set(`${ref} ${s}`, opts.loadStamp);
      return { tables: 0 };
    },
    provisionInstance: async (input: { scopeId: string }) => {
      begun.push(input.scopeId);
      return { owner: ulid() };
    },
    requestFacetMove: async (s: string) => ({ registered: { scopeId: s, requestedAt: '2026-12-26T00:00:00.000Z', attempts: 0 } }),
    withdrawFacetMove: async () => ({ withdrawn: false, class: 'supervised' }),
    rollbackScopeFromFacet: async (_t: string, s: string) => (facets.delete(`${ref} ${s}`), { class: 'object', attempt: 1, pages: 0, batches: 0 }),
    scriptRef: ref,
  }) as unknown as VerticalClient;

  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), 'cp-end-form-'));
    host = new SqliteScopeHost({
      dir, permissions: { modules: [], scopeTypes: [{ name: 'home', modules: [], children: ['record'] }, { name: 'record', modules: [] }] },
    });
    const archiveOf = async (slug: string, id: string) => (await host.admin.getVersion(staff, id, slug))!.deploymentRef!;
    const made = (scopeEndFormApps?: 'all') => createControlPlaneApi({
      host,
      authenticate: UNSAFE_devPlatformActorAuth(),
      humanStaffActor: async () => staff,
      deployVertical: createWfpUploader({ accountId: 'acct', namespace: 'ns', apiToken: 'tok' }),
      fetchVerticalModules: async (ref: string) => [
        { name: 'worker.js', content: new TextEncoder().encode(entries.get(ref) ?? READY), contentType: 'application/javascript+module' },
        { name: PLATFORM_SCOPE_FACET_MODULE, content: new TextEncoder().encode('facet'), contentType: 'text/plain' },
      ],
      readScriptBindings: async (ref: string) => live.get(ref) ?? [],
      resolveVerticalRef: async (ref: string) => deployment(ref),
      resolveVertical: async (slug: string) => deployment((await host.admin.verticalServing(staff, slug))!.ref),
      resolveVerticalVersion: async (slug: string, versionId: string) => deployment(await archiveOf(slug, versionId)),
      scopeFacetApps: 'all',
      scopeFormSettleMs: 0,
      scopeFacetMoveApps: 'all',
      ...(scopeEndFormApps ? { scopeEndFormApps } : {}),
      platformBaseDomains: ['global.substrat.run'],
    });
    app = made('all');
    unselected = made();
    await host.admin.createTenant(staff, { id: t, slug: 'acme', name: 'acme' });
  });
  afterAll(async () => {
    await host.close();
    rmSync(dir, { recursive: true, force: true });
  });
  beforeEach(() => {
    states.clear();
    unnamed.clear();
    holds = [];
    ownerless = false;
    beginsEmpty = false;
    emptied.clear();
    lateIsolate = 0;
    staleLate = false;
    stale = 0;
    unproven.clear();
    loaded.length = 0;
    asked = [];
    puts.length = 0;
    begun.length = 0;
    reconciled.length = 0;
    onPut = null;
    onAsked = null;
    putAnswers = 'ok';
    vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.stubGlobal('fetch', vi.fn(async (url: string, init?: { method?: string; body?: unknown }) => {
      if (init?.method !== 'PUT' || !(init.body instanceof FormData)) return new Response('{}', { status: 200 });
      const ref = decodeURIComponent(String(url).split('/scripts/')[1] ?? '');
      const run = onPut;
      onPut = null;
      await run?.();
      if (putAnswers === 'refused') return new Response(JSON.stringify({ errors: [{ code: 1, message: 'refused' }] }), { status: 400 });
      puts.push(ref);
      uploadedAt.set(ref, Date.now());
      const sent = init.body.get('metadata');
      live.set(ref, (JSON.parse(typeof sent === 'string' ? sent : await (sent as Blob).text()) as { bindings: Binding[] }).bindings);
      return putAnswers === 'lost' ? new Response(JSON.stringify({ errors: [{ code: 1, message: 'lost' }] }), { status: 400 }) : new Response('{}', { status: 200 });
    }));
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    // No case meets another's installs, some of them broken on purpose: an erasure looks at every one of the team's.
    directory().prepare("UPDATE scopes SET status = 'reaped'").run();
  });

  const push = async (name: string, version: string, opts: { entry?: string; bindings?: Binding[]; manifest?: object } = {}) => {
    const entry = opts.entry ?? READY;
    const bindings = opts.bindings ?? [SCOPE, SUPERVISED];
    const fd = new FormData();
    fd.set('manifest', JSON.stringify(await heldManifest({
      version, entry: 'worker.js', compatibilityDate: '2026-08-06', doClasses: bindings.map((b) => b.class_name), bindings,
      digests: { manifest: 'm1', permission: 'p1', migration: 'g1' }, registry: { permissions: [], roles: [], entityGrants: [] }, ...opts.manifest,
    })));
    fd.set('tenant', 'acme');
    fd.set('worker.js', new Blob([entry], { type: 'application/javascript+module' }), 'worker.js');
    fd.set(PLATFORM_SCOPE_FACET_MODULE, new Blob(['facet'], { type: 'text/plain' }), PLATFORM_SCOPE_FACET_MODULE);
    const res = await app.request(`/verticals/${name}/deploy`, { method: 'POST', headers: auth, body: fd });
    expect(res.status, await res.clone().text()).toBe(201);
    const v = (await res.json()) as { id: string; verticalSlug: string };
    entries.set((await host.admin.getVersion(staff, v.id, v.verticalSlug))!.deploymentRef!, entry);
    if ((await host.admin.getVersion(staff, v.id, v.verticalSlug))!.admission !== 'admitted') await host.admin.admitVersion(staff, v.id);
    return v;
  };
  const promote = (slug: string, versionId: string, extra: object = {}) =>
    app.request(`/verticals/${encodeURIComponent(slug)}/channels/prod/promote`, { method: 'POST', headers: json, body: JSON.stringify({ versionId, ...extra }) });
  /** A scope of the app served from `ref`. In a facet, by a move: both the object form's record and the facet. */
  const scopeOn = async (slug: string, ref: string, opts: { kind?: 'preview'; slug?: string; child?: ScopeId; held?: 'moved' | 'object' | 'born' } = {}) => {
    const s = scopeId.parse(ulid());
    await host.provisionScope(staff, {
      tenantId: t, scopeId: s, vertical: slug, ...(opts.kind ? { kind: opts.kind } : {}), ...(opts.slug ? { slug: opts.slug } : {}),
      ...(opts.child ? { scopeType: 'record', parentScopeId: opts.child } : {}),
    });
    await host.admin.activateScope(staff, t, s);
    await host.admin.setScopeServingRef(staff, t, s, ref);
    const held = opts.held ?? 'moved';
    if (held !== 'born') objects.add(`${ref} ${s}`);
    if (held !== 'object') facets.add(`${ref} ${s}`);
    return s;
  };
  /** One of the app's that ran on `ref` and was moved off it, with no copy on record. */
  const movedUnrecorded = async (slug: string, ref: string) => {
    const s = await scopeOn(slug, ref, { held: 'object' });
    await host.admin.setScopeServingRef(staff, t, s, 'elsewhere');
    return s;
  };
  /** And then bound to another app, all of it before moves were recorded. */
  const goneToAnotherApp = async (s: ScopeId) => {
    const other = await push('another-app', `0.${++others}.0`);
    await host.admin.bindScopeVersion(staff, t, s, other.id);
    directory().prepare("UPDATE _substrat_admin_log SET at = '2026-09-01T00:00:00.000Z' WHERE scope_id = ?").run(s);
    puts.length = 0;
  };
  let others = 0;
  const world = async (name: string, installs = 2) => {
    const one = await push(name, '0.1.0');
    const two = await push(name, '0.2.0');
    const slug = one.verticalSlug;
    const first = await promote(slug, one.id);
    expect(first.status, await first.clone().text()).toBe(200);
    const { ref } = (await host.admin.verticalServing(staff, slug))!;
    const scopes: ScopeId[] = [];
    for (let i = 0; i < installs; i++) scopes.push(await scopeOn(slug, ref));
    puts.length = 0;
    return { slug, one, two, ref, scopes };
  };
  const change = (slug: string, script: string, to: 'supervised' | 'object', via = app, born?: number) =>
    via.request(`/verticals/${encodeURIComponent(slug)}/scope-form`, { method: 'POST', headers: json, body: JSON.stringify({ script, to, ...(born === undefined ? {} : { born }) }) });
  const read = async (slug: string, ref: string) => (await (await app.request(`/verticals/${encodeURIComponent(slug)}/scope-form?script=${ref}`, { headers: auth })).json()) as { born: number };
  const recorded = async (ref: string) => (await host.admin.scriptScopeForm!(staff, ref))?.state ?? null;
  const boundTo = (ref: string) => live.get(ref)!.filter((b) => b.name.startsWith('SCOPE') && b.class_name).map((b) => `${b.name}=${b.class_name}`);
  const BOTH = ['SCOPE=ScopeDO', 'SCOPE_SUPERVISED=SupervisedScopeDO'];
  const END = ['SCOPE=SupervisedScopeDO', 'SCOPE_OBJECT=ScopeDO'];
  const turned = async (name: string, installs = 2) => {
    const w = await world(name, installs);
    const res = await change(w.slug, w.ref, 'supervised');
    expect(res.status, await res.clone().text()).toBe(200);
    puts.length = 0;
    return w;
  };
  const refusedWith = async (res: Response, text: string | RegExp) => {
    expect(res.status, await res.clone().text()).toBe(409);
    const body = (await res.json()) as { error: string; reason?: string };
    expect(body.error).toMatch(text);
    return body;
  };
  type World = Awaited<ReturnType<typeof world>>;

  describe('is not turned, and nothing is uploaded, while', () => {
    it.each<[string, string | RegExp, (w: World) => Promise<unknown> | unknown]>([
      ['one scope is in the object form', 'not in a facet', (w) => facets.delete(`${w.ref} ${w.scopes[1]}`)],
      ['one scope is moving in', 'on their way', (w) => states.set(w.scopes[1]!, { class: 'object', registration: { attempts: 0 } })],
      ['one scope has a move under way with no registration left', 'on their way', (w) => states.set(w.scopes[1]!, { progress: { state: 'running' } })],
      ['one scope is rolling back', 'on their way', (w) => states.set(w.scopes[1]!, { rollback: { registration: { attempts: 0 } } })],
      ['one scope\'s route back is held', 'on their way', (w) => states.set(w.scopes[1]!, { routeBack: { attempts: 1 } })],
      ['a rollback left a copy of one scope in its old object', 'a copy a rollback left', (w) => states.set(w.scopes[1]!, { keptCopy: 'object' })],
      ['no kept copy is told of by one scope\'s release', 'the release the script runs predates the question', (w) => states.set(w.scopes[1]!, { keptCopy: undefined })],
      ['one scope cannot be read', 'the script did not say where they stand', (w) => states.set(w.scopes[1]!, 'throw')],
      ['one scope\'s release does not say whether it is rolling back', 'the release the script runs predates the question', (w) => states.set(w.scopes[1]!, { rollback: undefined })],
      ['an archived scope is in the object form', 'not in a facet', async (w) => host.admin.archiveScope(staff, t, await scopeOn(w.slug, w.ref, { held: 'object' }))],
      ['a preview is in the object form', 'not in a facet', (w) => scopeOn(w.slug, w.ref, { held: 'object', kind: 'preview' })],
      ['a child is in the object form', 'not in a facet', (w) => scopeOn(w.slug, w.ref, { held: 'object', child: w.scopes[0]! })],
      ['the script keeps an object-form copy of a scope served elsewhere', 'a copy kept there', async (w) => {
        const s = await scopeOn(w.slug, w.ref, { held: 'object' });
        await host.admin.setScopeServingRef(staff, t, s, 'elsewhere');
        await host.admin.recordScopeScriptCopy(staff, t, s, w.ref, ulid());
      }],
      ['a scope of the app is on no script and no version', 'no version names one', async (w) => {
        const s = await scopeOn(w.slug, w.ref);
        // As a directory from before scopes were placed holds it.
        directory().prepare('UPDATE scopes SET serving_ref = NULL, vertical_version_id = NULL WHERE scope_id = ?').run(s);
      }],
      ['an install that names the app without the team\'s prefix is on no script', 'no version names one', async (w) => {
        const s = await scopeOn(w.slug.split('/')[1]!, w.ref);
        directory().prepare('UPDATE scopes SET serving_ref = NULL, vertical_version_id = NULL WHERE scope_id = ?').run(s);
      }],
      ['a scope of the app is on a version that names no script', 'no version names one', async (w) => {
        const s = await scopeOn(w.slug, w.ref);
        const lost = await push('unnamed-script', '0.1.0');
        puts.length = 0;
        directory().prepare('UPDATE vertical_versions SET deployment_ref = NULL WHERE id = ?').run(lost.id);
        directory().prepare('UPDATE scopes SET serving_ref = NULL, vertical_version_id = ? WHERE scope_id = ?').run(lost.id, s);
      }],
      ['a scope on no script runs there, as its version says', 'not in a facet', async (w) => {
        const s = await scopeOn(w.slug, w.ref, { held: 'object' });
        directory().prepare('UPDATE vertical_versions SET deployment_ref = ? WHERE id = ?').run(w.ref, w.two.id);
        directory().prepare('UPDATE scopes SET serving_ref = NULL, vertical_version_id = ? WHERE scope_id = ?').run(w.two.id, s);
      }],
      ['a copy nobody could wipe stands there', 'a copy kept there', async (w) => {
        const s = await scopeOn(w.slug, w.ref, { held: 'object' });
        await host.admin.setScopeServingRef(staff, t, s, 'elsewhere');
        await host.admin.recordScopeScriptCopy(staff, t, s, w.ref, ulid());
        directory().prepare("UPDATE scope_script_copies SET state = 'stranded' WHERE scope_id = ?").run(s);
      }],
      ['a scope moved off it with no copy on record left rows there', '1 scopes served elsewhere have rows on it', async (w) => {
        unnamed.set(`${w.ref} ${await movedUnrecorded(w.slug, w.ref)}`, 1);
      }],
      ['rows of a scope moved off it with no copy on record cannot be ruled out', '1 scopes served elsewhere may have rows on it', async (w) => {
        unnamed.set(`${w.ref} ${await movedUnrecorded(w.slug, w.ref)}`, 'throw');
      }],
      ['the release predates the question of a scope moved off it', 'may have rows on it that no record names, and the release it runs predates the question', async (w) => {
        const s = await movedUnrecorded(w.slug, w.ref);
        vi.spyOn(states, 'get').mockImplementation((id) => { if (id === s) throw new ControlPlaneError(501, 'predates the read'); return undefined; });
      }],
      ['a scope another app has now left rows there', '1 scopes served elsewhere have rows on it', async (w) => {
        const s = await movedUnrecorded(w.slug, w.ref);
        await goneToAnotherApp(s);
        unnamed.set(`${w.ref} ${s}`, 1);
      }],
      ['a fork the admin log shows there left rows there', '1 scopes served elsewhere have rows on it', async (w) => {
        const s = await movedUnrecorded(w.slug, w.ref);
        directory().prepare('UPDATE scopes SET forked_from = ? WHERE scope_id = ?').run(w.scopes[0], s);
        directory().prepare("UPDATE _substrat_admin_log SET at = '2026-09-01T00:00:00.000Z' WHERE scope_id = ?").run(s);
        unnamed.set(`${w.ref} ${s}`, 1);
      }],
      ['a scope of another app by now, never given a script by name, left rows there', '1 scopes served elsewhere have rows on it', async (w) => {
        const s = scopeId.parse(ulid());
        await host.provisionScope(staff, { tenantId: t, scopeId: s, vertical: w.slug });
        directory().prepare('UPDATE scopes SET serving_ref = NULL WHERE scope_id = ?').run(s);
        await goneToAnotherApp(s);
        unnamed.set(`${w.ref} ${s}`, 1);
      }],
      ['the record of where scopes ran cannot be read', 'could not be told', () => {
        const real = host.admin.auditLog.bind(host.admin);
        vi.spyOn(host.admin, 'auditLog').mockImplementation(async (who, filter) => {
          if (filter?.until) throw new Error('the log did not answer');
          return real(who, filter);
        });
      }],
      ['a rewind hold stands', /1 rewind holds stand.*notes on/, (w) => { holds = [{ scopeId: w.scopes[0]!, moduleId: 'notes' }]; }],
      ['whether a rewind hold stands cannot be read', 'could not be read', () => { holds = 'throw'; }],
    ])('%s', async (name, text, arrange) => {
      const w = await world(`refused-${name.replace(/[^a-z]+/g, '-').slice(0, 40)}x`);
      await arrange(w);
      const body = await refusedWith(await change(w.slug, w.ref, 'supervised'), text);
      expect(body.reason).toBe(SCOPE_END_FORM_REASON);
      expect(puts).toEqual([]);
      expect(boundTo(w.ref)).toEqual(BOTH);
      expect(await recorded(w.ref)).toBeNull();
    });

    it.each<[string, string, (w: World) => unknown]>([
      ['a scope lost to the facet', 'not in a facet', (w) => facets.delete(`${w.ref} ${w.scopes[0]}`)],
      ['a move registered', 'on their way', (w) => states.set(w.scopes[0]!, { registration: { attempts: 0 } })],
      ['a rewind hold placed', 'rewind holds stand', (w) => { holds = [{ scopeId: w.scopes[0]!, moduleId: 'notes' }]; }],
    ])('%s after the first judgement: judged again right before the upload', async (name, text, happens) => {
      const w = await world(`second-${name.replace(/[^a-z]+/g, '-')}`);
      const real = host.admin.setScriptScopeForm!.bind(host.admin);
      vi.spyOn(host.admin, 'setScriptScopeForm').mockImplementation(async (...args) => {
        await real(...args);
        happens(w);
      });
      await refusedWith(await change(w.slug, w.ref, 'supervised'), text);
      expect(puts).toEqual([]);
      expect(boundTo(w.ref)).toEqual(BOTH);
      // On record as unfinished, and taken back with no upload, since none landed.
      expect(await recorded(w.ref)).toBe('turning');
      expect((await change(w.slug, w.ref, 'object')).status).toBe(200);
      expect(await recorded(w.ref)).toBeNull();
      expect(puts).toEqual([]);
    });

    it('more scopes stand on it than one read lists', async () => {
      const w = await world('unlisted');
      vi.spyOn(host.admin, 'scriptHolds').mockRejectedValue(new Error('more than 1000 rows'));
      await refusedWith(await change(w.slug, w.ref, 'supervised'), 'could not all be listed');
      expect(puts).toEqual([]);
    });

    it('the version it runs could not start there, or could not be taken back', async () => {
      // `end-form-bundle.test.ts` holds which really built bundles carry the mark.
      const v = await push('unready', '0.1.0', { entry: `globalThis[Symbol.for("${PLATFORM_SCOPE_FACET_KEY}")]; export default {}` });
      expect((await promote(v.verticalSlug, v.id)).status).toBe(200);
      const { ref } = (await host.admin.verticalServing(staff, v.verticalSlug))!;
      puts.length = 0;
      await refusedWith(await change(v.verticalSlug, ref, 'supervised'), 'predates the end form');
      // Nor is anything on record, which would refuse every later promote.
      expect([puts, await recorded(ref)]).toEqual([[], null]);
    });

    it('the app is not selected: a turn only, never the read or the way back', async () => {
      const w = await turned('unselected');
      const fresh = await world('unselected-fresh');
      await refusedWith(await change(fresh.slug, fresh.ref, 'supervised', unselected), 'SCOPE_END_FORM_APPS');
      expect(puts).toEqual([]);
      const read = await unselected.request(`/verticals/${encodeURIComponent(w.slug)}/scope-form?script=${w.ref}`, { headers: auth });
      expect(await read.json()).toMatchObject({ binds: 'supervised', recorded: { state: 'supervised' }, refusals: [] });
      expect((await change(w.slug, w.ref, 'object', unselected)).status).toBe(200);
      expect(boundTo(w.ref)).toEqual(BOTH);
    });

    it('a move holds the script', async () => {
      const w = await world('held');
      let during: Response | undefined;
      const real = host.admin.recordFacetMove.bind(host.admin);
      vi.spyOn(host.admin, 'recordFacetMove').mockImplementation(async (...args) => {
        during ??= await change(w.slug, w.ref, 'supervised');
        return real(...args);
      });
      await app.request(`/tenants/${t}/scopes/${w.scopes[0]}/facet-move`, { method: 'POST', headers: json });
      await refusedWith(during!, 'is held');
      expect(puts).toEqual([]);
    });
  });

  it('turns a script: the two classes become one, no class is sent or deleted, and no scope begins again', async () => {
    const w = await world('turn');
    await scopeOn(w.slug, w.ref, { child: w.scopes[0]! });
    await host.admin.archiveScope(staff, t, await scopeOn(w.slug, w.ref));
    const before = await host.admin.verticalServing(staff, w.slug);
    const res = await change(w.slug, w.ref, 'supervised');
    expect(await res.json()).toEqual({ script: w.ref, outcome: 'supervised', scopes: 4, left: [] });
    expect(puts).toEqual([w.ref]);
    expect(boundTo(w.ref)).toEqual(END);
    expect(await recorded(w.ref)).toBe('supervised');
    expect(await host.admin.verticalServing(staff, w.slug)).toEqual(before);
    expect(begun).toEqual([]);
    // Asked again, nothing is uploaded.
    expect((await change(w.slug, w.ref, 'supervised')).status).toBe(200);
    expect(puts).toEqual([w.ref]);
  });

  it('is turned past scopes moved off it with no copy on record that left nothing there', async () => {
    const w = await world('left-nothing');
    await movedUnrecorded(w.slug, w.ref);
    await goneToAnotherApp(await movedUnrecorded(w.slug, w.ref));
    const res = await change(w.slug, w.ref, 'supervised');
    expect([res.status, await res.json()]).toEqual([200, expect.objectContaining({ outcome: 'supervised', scopes: 2 })]);
  });

  it('is turned past an install of another team that names an app as this team\'s is named without its prefix', async () => {
    const w = await world('another-teams-bare');
    const other = tenantId.parse(ulid());
    await host.admin.createTenant(staff, { id: other, slug: `o-${other.toLowerCase()}`, name: 'other' });
    await host.provisionScope(staff, { tenantId: other, scopeId: scopeId.parse(ulid()), vertical: w.slug.split('/')[1]! });
    const res = await change(w.slug, w.ref, 'supervised');
    expect(res.status, await res.clone().text()).toBe(200);
  });

  it('keeps the end form on the next promote, and asks no scope', async () => {
    const w = await turned('uploads');
    asked = [];
    const res = await promote(w.slug, w.two.id);
    expect(res.status, await res.clone().text()).toBe(200);
    expect(puts).toEqual([w.ref]);
    expect(boundTo(w.ref)).toEqual(END);
    expect(asked).toEqual([]);
    expect(await recorded(w.ref)).toBe('supervised');
  });

  it('judges again when the script lost the end form to an upload that did not know of it', async () => {
    const w = await turned('lost-form');
    live.set(w.ref, [SCOPE, SUPERVISED]);
    const s = await scopeOn(w.slug, w.ref, { held: 'object' });
    await refusedWith(await promote(w.slug, w.two.id), 'not in a facet');
    expect(puts).toEqual([]);
    facets.add(`${w.ref} ${s}`);
    expect((await promote(w.slug, w.two.id)).status).toBe(200);
    expect(boundTo(w.ref)).toEqual(END);
  });

  it('refuses a version that could not run there before its channel moves', async () => {
    const w = await turned('unready-promote');
    const old = await push('unready-promote', '0.3.0', { entry: `globalThis[Symbol.for("${PLATFORM_SCOPE_FACET_KEY}")]; export default {}` });
    puts.length = 0;
    const body = await refusedWith(await promote(w.slug, old.id), 'predates the end form');
    expect(body.reason).toBe(SCOPE_END_FORM_REASON);
    expect(puts).toEqual([]);
    expect((await host.admin.listChannels(staff, w.slug)).find((c) => c.channel === 'prod')?.versionId).toBe(w.one.id);
  });

  it('refuses every other upload, move, restore and rewind while it is being changed', async () => {
    const w = await world('changing');
    const during: Record<string, Response> = {};
    onPut = async () => {
      during['promote'] = await promote(w.slug, w.two.id);
      for (const [name, path, body] of [
        ['move', 'facet-move', undefined], ['rollback', 'facet-rollback', undefined], ['restore', 'restore', {}], ['rewind', 'rewind', {}],
      ] as const) during[name] = await app.request(`/tenants/${t}/scopes/${w.scopes[0]}/${path}`, { method: 'POST', headers: json, ...(body ? { body: JSON.stringify(body) } : {}) });
    };
    expect((await change(w.slug, w.ref, 'supervised')).status).toBe(200);
    for (const [name, res] of Object.entries(during)) expect([name, res.status, await res.text()]).toEqual([name, 409, expect.stringContaining('being changed')]);
    expect(Object.keys(during)).toHaveLength(5);
    expect(puts).toEqual([w.ref]);
    // Turned, a scope has one form to be in; the rest is open again.
    await refusedWith(await app.request(`/tenants/${t}/scopes/${w.scopes[0]}/facet-rollback`, { method: 'POST', headers: json }), 'binds no other form');
    expect(facets.has(`${w.ref} ${w.scopes[0]}`)).toBe(true);
  });

  it('holds the script from its first judgement on, before anything is on record', async () => {
    const w = await world('judging');
    const during: Response[] = [];
    onAsked = async () => {
      during.push(await promote(w.slug, w.two.id));
      during.push(await app.request(`/tenants/${t}/scopes/${w.scopes[0]}/restore`, { method: 'POST', headers: json, body: '{}' }));
      expect(puts).toEqual([]);
    };
    expect((await change(w.slug, w.ref, 'supervised')).status).toBe(200);
    for (const res of during) await refusedWith(res, 'being changed');
    expect(during).toHaveLength(2);
    expect(puts).toEqual([w.ref]);
  });

  it('uploads no version without the two classes either, when the change began after its promote was judged', async () => {
    const w = await world('late-change', 0);
    const plain = await push('late-change', '0.3.0', { bindings: [SCOPE] });
    puts.length = 0;
    const real = host.admin.promoteVersion.bind(host.admin);
    vi.spyOn(host.admin, 'promoteVersion').mockImplementation(async (...args) => {
      await real(...args);
      if (!args[5]?.judgeOnly) await host.admin.setScriptScopeForm!(staff, { deploymentRef: w.ref, verticalSlug: w.slug, expected: null, next: { state: 'turning', at: new Date().toISOString() as never } });
    });
    const shown = await app.request(`/verticals/${encodeURIComponent(w.slug)}/versions/${plain.id}/migrations?base=${w.one.id}`, { headers: auth });
    const { review } = (await shown.json()) as { review: object };
    await refusedWith(await promote(w.slug, plain.id, { acknowledge: { migrationChange: true, review, withoutCopy: true } }), 'being changed');
    expect(puts).toEqual([]);
  });

  it('is not begun while a version without the two classes is uploaded to a script that has run them', async () => {
    const w = await world('plain-upload', 0);
    const plain = await push('plain-upload', '0.3.0', { bindings: [SCOPE] });
    puts.length = 0;
    const shown = await app.request(`/verticals/${encodeURIComponent(w.slug)}/versions/${plain.id}/migrations?base=${w.one.id}`, { headers: auth });
    const { review } = (await shown.json()) as { review: object };
    let during: Response | undefined;
    onPut = async () => { during = await change(w.slug, w.ref, 'supervised'); };
    expect((await promote(w.slug, plain.id, { acknowledge: { migrationChange: true, review, withoutCopy: true } })).status).toBe(200);
    await refusedWith(during!, 'is held');
    expect(puts).toEqual([w.ref]);
  });

  it('continues a turn whose upload landed and whose answer was lost, and refuses a promote until then', async () => {
    const w = await world('lost-answer');
    putAnswers = 'lost';
    expect((await change(w.slug, w.ref, 'supervised')).status).toBeGreaterThanOrEqual(400);
    putAnswers = 'ok';
    expect(boundTo(w.ref)).toEqual(END);
    expect(await recorded(w.ref)).toBe('turning');
    await refusedWith(await promote(w.slug, w.two.id), 'has not finished');
    // Nothing holds it any more: the record alone says so.
    await refusedWith(await app.request(`/tenants/${t}/scopes/${w.scopes[0]}/restore`, { method: 'POST', headers: json, body: '{}' }), 'being changed');
    puts.length = 0;
    expect((await change(w.slug, w.ref, 'supervised')).status).toBe(200);
    expect(puts).toEqual([]);
    expect(await recorded(w.ref)).toBe('supervised');
  });

  it('stays unfinished when a scope does not answer from its facet after the upload, and can be taken back', async () => {
    const w = await world('unfinished');
    onPut = async () => { states.set(w.scopes[0]!, { class: 'none' }); };
    const res = await change(w.slug, w.ref, 'supervised');
    expect(res.status).toBe(202);
    expect(await res.json()).toMatchObject({ outcome: 'unfinished', left: [expect.stringContaining(w.scopes[0]!)] });
    expect(await recorded(w.ref)).toBe('turning');
    states.clear();
    // A release that names no kept copies keeps nobody from going back.
    for (const s of w.scopes) states.set(s, { keptCopy: undefined });
    expect((await change(w.slug, w.ref, 'object')).status).toBe(200);
    expect(boundTo(w.ref)).toEqual(BOTH);
    expect(await recorded(w.ref)).toBeNull();
  });

  describe('goes back', () => {
    it('with every scope reconciled, one born meanwhile included: first without the word that it exists, then with it', async () => {
      const w = await turned('back');
      const born = await scopeOn(w.slug, w.ref, { held: 'born' });
      // Judged by when the turn began, not when it was done: a scope may begin in between.
      expect(Date.parse((await host.admin.scriptScopeForm!(staff, w.ref))!.at)).toBeLessThanOrEqual(uploadedAt.get(w.ref)!);
      // It is down from the upload to its reconcile, so the door says so first.
      await refusedWith(await change(w.slug, w.ref, 'object'), /1 scopes .*`born: 1`/);
      expect([puts, await recorded(w.ref), (await read(w.slug, w.ref)).born]).toEqual([[], 'supervised', 1]);
      reconciled.length = 0;
      const res = await change(w.slug, w.ref, 'object', app, 1);
      expect(await res.json()).toEqual({ script: w.ref, outcome: 'object', scopes: 3, left: [] });
      expect(boundTo(w.ref)).toEqual(BOTH);
      const calls = (id: string) => reconciled.filter((r) => r.scopeId === id).map((r) => r.existing ?? false);
      expect(w.scopes.map(calls)).toEqual([[false, true], [false, true]]);
      // Before the upload too, where the supervisor class answers for it.
      expect(calls(born)).toEqual([true, false, true]);
      expect(objects.has(`${w.ref} ${born}`)).toBe(true);
      expect(begun).toEqual([]);
      expect(await recorded(w.ref)).toBeNull();
      // And there again.
      expect((await change(w.slug, w.ref, 'supervised')).status).toBe(200);
    });

    it('with one that arrived on the script by a move counted as born there, and its kept copy not handed back', async () => {
      const w = await turned('arrived', 1);
      const old = w.scopes[0]!;
      await host.admin.recordScopeScriptCopy(staff, t, old, w.ref, ulid());
      await host.admin.recordScopeScriptCopy(staff, t, old, w.ref, ulid());
      await refusedWith(await change(w.slug, w.ref, 'object'), 'born: 1');
      await host.admin.setScopeServingRef(staff, t, old, 'elsewhere');
      await refusedWith(await change(w.slug, w.ref, 'object'), 'a copy kept there');
      expect(puts).toEqual([]);
    });

    it('taken up where it stopped: an upload whose answer was lost, then a scope the facet was not proven to hold', async () => {
      const w = await turned('back-cut-short');
      putAnswers = 'lost';
      expect((await change(w.slug, w.ref, 'object')).status).toBeGreaterThanOrEqual(400);
      putAnswers = 'ok';
      expect([boundTo(w.ref), await recorded(w.ref)]).toEqual([BOTH, 'returning']);
      unproven.add(w.scopes[0]!);
      const res = await change(w.slug, w.ref, 'object');
      expect([res.status, await res.json()]).toEqual([202, expect.objectContaining({ left: [`${w.scopes[0]} (its reconcile failed)`] })]);
      expect(await recorded(w.ref)).toBe('returning');
      unproven.clear();
      expect((await change(w.slug, w.ref, 'object')).status).toBe(200);
      expect([puts, await recorded(w.ref)]).toEqual([[w.ref], null]);
    });

    it('counts as back only when every scope answers, and is asked again until then', async () => {
      const w = await turned('back-unfinished');
      const born = await scopeOn(w.slug, w.ref, { held: 'born' });
      onPut = async () => { states.set(born, 'throw'); };
      const res = await change(w.slug, w.ref, 'object', app, 1);
      expect(res.status).toBe(202);
      expect(await res.json()).toMatchObject({ outcome: 'unfinished', left: [`${born} (unread)`] });
      expect(await recorded(w.ref)).toBe('returning');
      await refusedWith(await promote(w.slug, w.two.id), 'has not finished');
      await refusedWith(await change(w.slug, w.ref, 'supervised'), 'ask for that again first');
      states.clear();
      puts.length = 0;
      expect((await change(w.slug, w.ref, 'object')).status).toBe(200);
      expect(puts).toEqual([]);
      expect(await recorded(w.ref)).toBeNull();
    });

    it('with the scopes of an app that keeps no owner of record, which are only seated', async () => {
      const w = await turned('seated', 1);
      ownerless = true;
      await scopeOn(w.slug, w.ref, { held: 'born' });
      const res = await change(w.slug, w.ref, 'object', app, 1);
      expect([res.status, await res.json()]).toEqual([200, expect.objectContaining({ outcome: 'object', scopes: 2 })]);
      expect(objects.has(`${w.ref} ${w.scopes[0]}`)).toBe(true);
    });

    it('with one scope born there first, and no other reconciled when the release begins that one again in the object form', async () => {
      const w = await turned('probe');
      const born: ScopeId[] = [];
      for (let i = 0; i < 2; i++) born.push(await scopeOn(w.slug, w.ref, { held: 'born' }));
      onPut = async () => { beginsEmpty = true; reconciled.length = 0; };
      const res = await change(w.slug, w.ref, 'object', app, 2);
      const { left } = (await res.json()) as { left: string[] };
      expect([res.status, left]).toEqual([202, [expect.stringContaining(`${reconciled[0]!.scopeId} (object: `)]]);
      expect(reconciled).toHaveLength(1);
      expect(await recorded(w.ref)).toBe('returning');
      // Meanwhile no erasure or deletion there: the object form has not been told of the other one's facet.
      const erase = (s: string) => app.request(`/tenants/${t}/scopes/${s}/subjects/${ulid()}/shred`, { method: 'POST', headers: json, body: '{}' });
      const reap = (s: string) => app.request(`/tenants/${t}/scopes/${s}/reap`, { method: 'POST', headers: json, body: '{"backup":false}' });
      // An erasure stays owed, with the reason, and is tried again.
      const owedFor = async (s: string) => { const res = await erase(s); return [res.status, await res.text()]; };
      // Nor of one served elsewhere that may have rows there.
      const away = await movedUnrecorded(w.slug, w.ref);
      for (const s of [...born, away]) expect(await owedFor(s)).toEqual([202, expect.stringMatching(/the erasure was refused: .*on its way back/)]);
      await host.admin.archiveScope(staff, t, away);
      await refusedWith(await reap(away), /the deletion was refused: .*on its way back/);
      // And the way out of that: turned again over the two, by name, and every one answers from its facet.
      puts.length = 0;
      await refusedWith(await change(w.slug, w.ref, 'supervised'), /2 scopes .*`born: 2`/);
      states.set(w.scopes[0]!, 'throw');
      await refusedWith(await change(w.slug, w.ref, 'supervised', app, 2), 'not read');
      states.clear();
      // One that was there before the turn is not among them.
      objects.delete(`${w.ref} ${w.scopes[0]}`);
      await refusedWith(await change(w.slug, w.ref, 'supervised', app, 2), '1 of 4 scopes are not in a facet');
      expect(puts).toEqual([]);
      objects.add(`${w.ref} ${w.scopes[0]}`);
      const again = await change(w.slug, w.ref, 'supervised', unselected, 2);
      expect([again.status, await again.json()]).toEqual([200, { script: w.ref, outcome: 'supervised', scopes: 4, left: [] }]);
      expect([boundTo(w.ref), await recorded(w.ref)]).toEqual([END, 'supervised']);
      // What is left in the old objects is named, on record and to staff, and nothing says it is gone.
      const leftThere = async () => [...((await host.admin.scriptScopeForm!(staff, w.ref))?.left ?? [])].sort();
      expect(await leftThere()).toEqual([...born].sort());
      const failures = await host.admin.listOpsFailures(staff, { operation: 'scope-form.turn' });
      expect(failures.map((f) => f.message)).toEqual([expect.stringMatching(/2 scopes .*in production each `apply` is a deletion and needs the owner's own yes/)]);
      expect(await owedFor(born[0]!)).toEqual([202, expect.stringMatching(/the erasure was refused: .*a second copy of this scope/)]);
      await host.admin.archiveScope(staff, t, born[1]!);
      await refusedWith(await reap(born[1]!), /the deletion was refused: .*a second copy of this scope/);
      expect(await owedFor(w.scopes[0]!)).toEqual([200, expect.not.stringContaining('refused')]);
      // It stays through a way back, and a second turn cut short before its upload forgets neither.
      beginsEmpty = false;
      expect((await change(w.slug, w.ref, 'object', app, 2)).status).toBe(202);
      putAnswers = 'refused';
      expect((await change(w.slug, w.ref, 'supervised', app, 2)).status).toBeGreaterThanOrEqual(400);
      putAnswers = 'ok';
      expect([await recorded(w.ref), boundTo(w.ref), await leftThere()]).toEqual(['turning', BOTH, [...born].sort()]);
      expect((await change(w.slug, w.ref, 'object')).status).toBe(202);
      expect([await recorded(w.ref), await leftThere()]).toEqual(['returning', [...born].sort()]);
    });

    it('only once no isolate of the end form answers any more: one that took every call before it left no record', async () => {
      const w = await turned('late-isolate', 1);
      const born = await scopeOn(w.slug, w.ref, { held: 'born' });
      onPut = async () => { lateIsolate = 2; };
      const res = await change(w.slug, w.ref, 'object', app, 1);
      expect([res.status, await res.json()]).toEqual([202, expect.objectContaining({ left: [`${born} (object)`] })]);
      expect([objects.has(`${w.ref} ${born}`), await recorded(w.ref)]).toEqual([false, 'returning']);
      expect((await change(w.slug, w.ref, 'object')).status).toBe(200);
      expect([objects.has(`${w.ref} ${born}`), begun]).toEqual([true, []]);
    });

    it('only while the script still answers as the object form after the last reconcile', async () => {
      const w = await turned('late-form', 1);
      staleLate = true;
      const res = await change(w.slug, w.ref, 'object');
      expect([res.status, await res.json()]).toEqual([202, expect.objectContaining({ left: [expect.stringContaining('does not answer as the object form')] })]);
      expect(await recorded(w.ref)).toBe('returning');
    });

    it('only as judged again right before the upload', async () => {
      const w = await turned('back-second-judgement');
      const real = host.admin.setScriptScopeForm!.bind(host.admin);
      vi.spyOn(host.admin, 'setScriptScopeForm').mockImplementation(async (...args) => {
        await real(...args);
        states.set(w.scopes[0]!, 'throw');
      });
      await refusedWith(await change(w.slug, w.ref, 'object'), 'not read');
      expect(puts).toEqual([]);
      expect(boundTo(w.ref)).toEqual(END);
      expect(await recorded(w.ref)).toBe('returning');
      states.clear();
      expect((await change(w.slug, w.ref, 'object')).status).toBe(200);
      expect(boundTo(w.ref)).toEqual(BOTH);
    });

    it.each<[string, string, (w: World) => Promise<unknown> | unknown]>([
      ['a scope cannot be read', 'not read', (w) => states.set(w.scopes[0]!, 'throw')],
      ['a rewind hold stands', 'rewind holds stand', (w) => { holds = [{ scopeId: w.scopes[0]!, moduleId: 'notes' }]; }],
      ['a preview began meanwhile', 'after it was turned', (w) => scopeOn(w.slug, w.ref, { held: 'born', kind: 'preview' })],
      ['a copy of a scope that began meanwhile is kept there', 'after it was turned', async (w) => {
        const s = await scopeOn(w.slug, w.ref, { held: 'born' });
        await host.admin.setScopeServingRef(staff, t, s, 'elsewhere');
        await host.admin.recordScopeScriptCopy(staff, t, s, w.ref, ulid());
      }],
    ])('never while %s', async (name, text, arrange) => {
      const w = await turned(`stays-${name.replace(/[^a-z]+/g, '-')}`);
      await arrange(w);
      await refusedWith(await change(w.slug, w.ref, 'object'), text);
      expect(puts).toEqual([]);
      expect(boundTo(w.ref)).toEqual(END);
      expect(await recorded(w.ref)).toBe('supervised');
    });
  });

  describe('clears the copy an unfinished way back left in a scope\'s old object', () => {
    const REASON = 'an erasure waits for it';
    const mark = { loadStamp: null, revision: '4' };
    /** A turned script with one scope in `left`, begun in its facet and begun again in its object. */
    const withLeft = async (name: string) => {
      const w = await turned(name, 1);
      const s = w.scopes[0]!;
      const form = (await host.admin.scriptScopeForm!(staff, w.ref))!;
      await host.admin.setScriptScopeForm!(staff, { deploymentRef: w.ref, verticalSlug: w.slug, expected: 'supervised', next: { ...form, left: [s] } });
      const seat = (who: string) => ({ subject: `principal:${who}`, relation: 'role:owner', object: `scope:${s}`, revoked_at: null });
      facetTables.set(s, {
        _substrat_meta: [{ key: 'write_revision', value: '9' }, { key: 'permission_source', value: 'local' }, { key: 'provisioned_for', value: t }],
        _substrat_tuples: [seat('a'), seat('b'), seat('owner')],
        notes: [{ id: 'kept' }],
      });
      oldObjects.set(s, {
        ...mark, empty: false, refused: null, other: [],
        tables: [{ table: '_substrat_meta', rows: 4 }, { table: '_substrat_tuples', rows: 1 }],
        keyed: [{ table: '_substrat_tuples', key: JSON.stringify(['principal:owner', 'role:owner', `scope:${s}`]), value: 'null', gone: false }],
      });
      emptyings.length = 0;
      emptying = 'ok';
      return { ...w, s };
    };
    const clear = (w: { slug: string; ref: string; s: ScopeId }, extra: object = {}) =>
      app.request(`/verticals/${encodeURIComponent(w.slug)}/scope-form/clear`, { method: 'POST', headers: json, body: JSON.stringify({ script: w.ref, tenantId: t, scopeId: w.s, reason: REASON, ...extra }) });
    let refusedCases = 0;
    const leftOn = async (ref: string) => (await host.admin.scriptScopeForm!(staff, ref))!.left ?? [];
    const logged = async (s: string) => (await host.admin.auditLog(staff, { action: 'clearLeftScopeCopy' })).filter((r) => r.scopeId === s).map((r) => (r.after as { step: string }).step).sort();

    it('read first, then emptied as that reading says, with who asked and why on record, and an erasure no longer refused', async () => {
      const w = await withLeft('clear');
      const erase = async () => {
        const answered = await app.request(`/tenants/${t}/scopes/${w.s}/subjects/${ulid()}/shred`, { method: 'POST', headers: json, body: '{}' });
        return [answered.status, await answered.text()];
      };
      expect(await erase()).toEqual([202, expect.stringMatching(/the erasure was refused: .*scope-form\/clear/)]);
      const res = await clear(w);
      expect(await res.json()).toEqual({
        script: w.ref, scopeId: w.s, outcome: 'read', refusals: [],
        object: { ...mark, empty: false, tables: oldObjects.get(w.s)!.tables, other: [] },
        facet: { tables: [{ table: '_substrat_meta', rows: 3 }, { table: '_substrat_tuples', rows: 3 }, { table: 'notes', rows: 1 }] },
      });
      await refusedWith(await clear(w, { apply: true }), 'read it again');
      await refusedWith(await clear(w, { apply: true, expect: { ...mark, revision: '3' } }), 'read it again');
      expect([emptyings, await leftOn(w.ref), await logged(w.s)]).toEqual([[], [w.s], []]);

      const done = await clear(w, { apply: true, expect: mark });
      expect([done.status, await done.json()]).toEqual([200, expect.objectContaining({ outcome: 'cleared' })]);
      expect([emptyings, await leftOn(w.ref), await recorded(w.ref), await logged(w.s)]).toEqual([[mark], [], 'supervised', ['asked', 'done']]);
      expect((await host.admin.auditLog(staff, { action: 'clearLeftScopeCopy' })).find((r) => r.scopeId === w.s)).toMatchObject({
        actor: staff, tenantId: t, vertical: w.slug, after: { deploymentRef: w.ref, reason: REASON, tables: [{ table: '_substrat_meta', rows: 4 }, { table: '_substrat_tuples', rows: 1 }] },
      });
      expect(await erase()).toEqual([200, expect.not.stringContaining('refused')]);
      await refusedWith(await clear(w), 'no copy of scope');
    });

    it('ended by the same call where the answer of the emptying was lost', async () => {
      const w = await withLeft('clear-lost');
      emptying = 'lost';
      expect((await clear(w, { apply: true, expect: mark })).status).toBe(504);
      expect([await leftOn(w.ref), await logged(w.s)]).toEqual([[w.s], ['asked']]);
      // Whatever the facet answers by now: nothing is left there to lose.
      states.set(w.s, 'throw');
      expect((await clear(w, { apply: true, expect: mark })).status).toBe(200);
      expect([emptyings.length, await leftOn(w.ref), await logged(w.s)]).toEqual([1, [], ['asked', 'done']]);
    });

    it.each<[string, string, (w: { s: ScopeId; ref: string }) => unknown]>([
      ['holds a row that beginning a scope does not write', 'notes: 2', ({ s }) => oldObjects.set(s, { ...oldObjects.get(s)!, other: [{ table: 'notes', rows: 2 }] })],
      ['holds a seat the facet does not', '_substrat_tuples: 1', ({ s }) => facetTables.get(s)!['_substrat_tuples']!.pop()],
      ['holds a seat with another expiry', '_substrat_tuples: 1', ({ s }) => oldObjects.set(s, { ...oldObjects.get(s)!, keyed: oldObjects.get(s)!.keyed.map((k) => ({ ...k, value: '"2027-02-01T00:00:00.000Z"' })) })],
      ['holds a role the facet does not', '_substrat_roles: 1', ({ s }) => oldObjects.set(s, { ...oldObjects.get(s)!, keyed: [...oldObjects.get(s)!.keyed, { table: '_substrat_roles', key: JSON.stringify([t, 'owner']), value: null, gone: false }] })],
      ['holds a connection\'s key the facet does not', '_substrat_tuples: 1', ({ s }) => oldObjects.set(s, { ...oldObjects.get(s)!, keyed: [...oldObjects.get(s)!.keyed, { table: '_substrat_tuples', key: JSON.stringify(['connection:c', 'granted:notes:write', 'note:kept']), value: null, gone: false }] })],
      ['is empty and carries a mark', 'the mark of a deletion', ({ s }) => oldObjects.set(s, { ...mark, empty: true, tables: [], other: [], keyed: [], refused: 'it carries the mark of a deletion' })],
      ['took back a seat that stands in the facet', '_substrat_tuples: 1', ({ s }) => oldObjects.set(s, { ...oldObjects.get(s)!, keyed: oldObjects.get(s)!.keyed.map((k) => ({ ...k, gone: true })) })],
      ['is no left copy', 'the mark of a move', ({ s }) => oldObjects.set(s, { ...oldObjects.get(s)!, refused: 'it carries the mark of a move' })],
      ['belongs to a scope the facet does not answer for', 'does not serve the scope', ({ s }) => states.set(s, 'throw')],
      ['belongs to a scope on its way', 'does not serve the scope', ({ s }) => states.set(s, { registration: { attempts: 0 } })],
      ['belongs to a scope served elsewhere', "served by 'elsewhere'", ({ s }) => host.admin.setScopeServingRef(staff, t, s, 'elsewhere')],
      ['may be the only copy', 'the only copy', ({ s }) => facetTables.set(s, { _substrat_meta: facetTables.get(s)!['_substrat_meta']! })],
      ['belongs to a scope whose facet names another team', 'this team', ({ s }) => { facetTables.get(s)!['_substrat_meta'] = [{ key: 'provisioned_for', value: 'another' }]; }],
    ])('never where it %s', async (_name, text, make) => {
      const w = await withLeft(`clear-no-${++refusedCases}`);
      await make(w);
      expect(((await (await clear(w)).json()) as { refusals: string[] }).refusals).toEqual([expect.stringContaining(text)]);
      await refusedWith(await clear(w, { apply: true, expect: mark }), text);
      expect([emptyings, await leftOn(w.ref), await logged(w.s)]).toEqual([[], [w.s], []]);
    });

    it('says to push the app again where it was built before the door', async () => {
      const client = new VerticalClient({ platformSecret: 'x', fetch: async () => new Response('404 Not Found', { status: 404 }) });
      await expect(client.leftCopy({ tenantId: t, scopeId: scopeId.parse(ulid()) })).rejects.toMatchObject({ status: 501, message: expect.stringContaining('push the app again') });
    });

    /** What another holder writes meanwhile: the script taken back and turned again over `left`. */
    const turnedAgain = async (w: { slug: string; ref: string }, left: ScopeId[]) => {
      const form = (await host.admin.scriptScopeForm!(staff, w.ref))!;
      const write = formWriter({ admin: host.admin, actor: staff } as never, w.slug, w.ref, form);
      for (const state of ['returning', 'turning', 'supervised'] as const) await write({ ...form, state, left });
    };
    it.each<[string, string, boolean]>([
      ['emptied, with another scope beside it by then', 'emptied', true],
      ['emptied, and left there once more', 'emptied', false],
      ['found empty, with another scope beside it by then', 'found', true],
      ['found empty, and left there once more', 'found', false],
    ])('takes no scope off a list written since it was read: %s', async (name, when, beside) => {
      const w = await withLeft(`clear-late-${name.length}-${when}`);
      const now = [w.s, ...(beside ? [scopeId.parse(ulid())] : [])];
      const meanwhile = () => turnedAgain(w, now);
      if (when === 'emptied') onEmptied = meanwhile;
      else {
        oldObjects.set(w.s, { ...mark, empty: true, tables: [], other: [], keyed: [], refused: null });
        onAsked = meanwhile;
      }
      const late = await clear(w, { apply: true, expect: mark });
      expect([late.status, await late.text()]).toEqual([expect.any(Number), expect.stringContaining('read it again')]);
      expect(late.ok).toBe(false);
      expect([await leftOn(w.ref), (await logged(w.s)).includes('done')]).toEqual([now, false]);
      // The same call again rests on the list as it is now.
      expect((await clear(w, { apply: true, expect: mark })).status).toBe(200);
      expect(await leftOn(w.ref)).toEqual(now.slice(1));
    });

    it.each(['emptied', 'found'])('leaves the scope on the list once its hold has lapsed: %s', async (when) => {
      const w = await withLeft(`clear-lapsed-${when}`);
      const real = host.admin.holdStoreDriver.bind(host.admin);
      let lapsed = false;
      const spy = vi.spyOn(host.admin, 'holdStoreDriver').mockImplementation(async (actor, input) => (input.renew && lapsed ? false : real(actor, input)));
      if (when === 'emptied') onEmptied = async () => { lapsed = true; };
      else {
        lapsed = true;
        oldObjects.set(w.s, { ...mark, empty: true, tables: [], other: [], keyed: [], refused: null });
      }
      try {
        await refusedWith(await clear(w, { apply: true, expect: mark }), 'lapsed before the next step');
      } finally {
        spy.mockRestore();
      }
      expect(await leftOn(w.ref)).toEqual([w.s]);
    });

    it('a way back that stalled writes over no list written since, either', async () => {
      const w = await withLeft('back-late');
      const now = [w.s, scopeId.parse(ulid())];
      onAsked = () => turnedAgain(w, now);
      const late = await change(w.slug, w.ref, 'object');
      expect([late.ok, await late.text()]).toEqual([false, expect.stringContaining('read it again')]);
      expect([await recorded(w.ref), await leftOn(w.ref), puts]).toEqual(['supervised', now, []]);
    });

    it('where the facet has taken back since what still stands in the object', async () => {
      const w = await withLeft('clear-taken-back');
      const seats = facetTables.get(w.s)!['_substrat_tuples']!;
      seats[seats.length - 1] = { ...seats.at(-1)!, revoked_at: '2027-01-02T10:00:00.000Z' };
      expect((await clear(w, { apply: true, expect: mark })).status).toBe(200);
      expect(await leftOn(w.ref)).toEqual([]);
    });

    it('where a connection\'s key has another expiry by now, standing in the facet or taken back there', async () => {
      const w = await withLeft('clear-key-moved');
      const key = (object: string) => ({ subject: 'connection:c', relation: 'granted:notes:write', object });
      facetTables.get(w.s)!['_substrat_tuples']!.push({ ...key('note:kept'), expires_at: '2027-02-01T00:00:00.000Z', revoked_at: null }, { ...key(`scope:${w.s}`), expires_at: null, revoked_at: '2027-01-02T10:00:00.000Z' });
      const held = oldObjects.get(w.s)!;
      oldObjects.set(w.s, { ...held, keyed: [...held.keyed, ...['note:kept', `scope:${w.s}`].map((object) => ({ table: '_substrat_tuples', key: JSON.stringify(Object.values(key(object))), value: null, gone: false }))] });
      expect((await clear(w, { apply: true, expect: mark })).status).toBe(200);
      expect(await leftOn(w.ref)).toEqual([]);
    });

    it('never where the script binds something else than its record says', async () => {
      const w = await withLeft('clear-bound-else');
      live.set(w.ref, [SCOPE, SUPERVISED]);
      await refusedWith(await clear(w, { apply: true, expect: mark }), 'not turned');
      expect([emptyings, await leftOn(w.ref)]).toEqual([[], [w.s]]);
    });

    it('never while the script is held or on its way back, nor without a reason', async () => {
      const w = await withLeft('clear-held');
      const form = (await host.admin.scriptScopeForm!(staff, w.ref))!;
      expect((await clear(w, { reason: ' ' })).status).toBe(400);
      const hold = { driver: scriptFormHoldKey(w.ref), holder: 'another', mode: 'shared' as const, ttlMs: 60_000 };
      expect(await host.admin.holdStoreDriver(staff, hold)).toBe(true);
      await refusedWith(await clear(w), 'is held');
      await host.admin.releaseStoreDriverHold(staff, hold);
      await host.admin.setScriptScopeForm!(staff, { deploymentRef: w.ref, verticalSlug: w.slug, expected: 'supervised', next: { ...form, state: 'returning' } });
      await refusedWith(await clear(w, { apply: true, expect: mark }), 'not turned');
      expect(emptyings).toEqual([]);
    });
  });

  it('waits until the script answers as the new form, and stays unfinished when it does not', async () => {
    const w = await world('settling');
    stale = 5;
    expect((await change(w.slug, w.ref, 'supervised')).status).toBe(200);
    puts.length = 0;
    stale = 1_000;
    const res = await change(w.slug, w.ref, 'object');
    expect([res.status, await res.json()]).toEqual([202, expect.objectContaining({ left: [expect.stringContaining('does not answer as the object form')] })]);
    // No scope is reconciled by an isolate that would answer as the other form.
    expect([reconciled, await recorded(w.ref)]).toEqual([[], 'returning']);
  });

  it('a settings write and a change exclude each other, since the write sends back the SCOPE it read', async () => {
    const one = await push('settings-write', '0.1.0', { manifest: { blobStores: [{ binding: 'ATTACHMENTS', kind: 'blob' }] } });
    const slug = one.verticalSlug;
    expect((await promote(slug, one.id)).status).toBe(200);
    const { ref } = (await host.admin.verticalServing(staff, slug))!;
    await scopeOn(slug, ref);
    puts.length = 0;
    /** As the patcher does: read every binding, then write them all back. */
    const attach = (between: () => Promise<unknown>) => collectBlobStoreHandles({
      host, actor: staff, slug, tenantId: t, patchBindings: async (script) => {
        const read = live.get(script)!;
        await between();
        live.set(script, read);
      },
    });
    let during: Response | undefined;
    await attach(async () => { during = await change(slug, ref, 'supervised'); });
    await refusedWith(during!, 'is held');
    let late: unknown;
    onPut = async () => { late = await attach(async () => undefined).catch((e: unknown) => e); };
    expect((await change(slug, ref, 'supervised')).status).toBe(200);
    expect(late).toMatchObject({ message: expect.stringContaining('a store binding was refused') });
    expect(boundTo(ref)).toEqual(END);
    // Turned, a write sends back what it finds.
    await attach(async () => undefined);
    expect(boundTo(ref)).toEqual(END);
  });

  it('begins no scope and loads none while it is being changed', async () => {
    const w = await world('arrivals');
    const s = await scopeOn(w.slug, w.ref);
    const row = (await host.admin.getScopeRecord(staff, t, s))!;
    const provision = (send: () => Promise<object>) => reconcileThenReassert(host.admin, staff, row, deployment(w.ref), 'provision', send);
    const elsewhere = await scopeOn(w.slug, w.ref);
    await host.admin.bindScopeVersion(staff, t, elsewhere, w.two.id);
    await host.admin.setScopeServingRef(staff, t, elsewhere, null);
    const adopt = () => app.request(`/tenants/${t}/scopes/${elsewhere}/adopt-serving`, { method: 'POST', headers: json, body: '{}' });
    let late: unknown;
    let move: Response | undefined;
    onPut = async () => {
      late = await provision(async () => ({})).catch((e: unknown) => e);
      move = await adopt();
    };
    expect((await change(w.slug, w.ref, 'supervised')).status).toBe(200);
    expect(late).toMatchObject({ message: expect.stringContaining('a provision was refused') });
    await refusedWith(move!, 'a load of a scope was refused');
    expect(loaded).toEqual([]);
    expect(await provision(async () => ({ sent: true }))).toEqual({ sent: true });
    await adopt();
    expect(loaded).toEqual([`${w.ref} ${elsewhere}`]);
  });

  it('begins no scope on the script it calls while that is being changed, when the scope names no script yet', async () => {
    const w = await world('no-script-yet');
    const s = scopeId.parse(ulid());
    await host.provisionScope(staff, { tenantId: t, scopeId: s, vertical: w.slug });
    await host.admin.setScopeServingRef(staff, t, s, null);
    const provision = () => app.request(`/verticals/${encodeURIComponent(w.slug)}/instances`, {
      method: 'POST', headers: json, body: JSON.stringify({ tenantId: t, scopeId: s, owner: ulid(), slug: 'main', name: 'main' }),
    });
    let during: Response | undefined;
    onAsked = async () => { during = await provision(); };
    await change(w.slug, w.ref, 'supervised');
    await refusedWith(during!, 'a provision was refused');
    expect(begun).toEqual([]);
  });

  it('sends a reconcile the word that the scope exists on a turned script, and on no other', async () => {
    const w = await world('known');
    const at = w.scopes[0]!;
    const sent = async (status = 'active') => {
      const row = { ...(await host.admin.getScopeRecord(staff, t, at))!, status: status as 'active' };
      let existing: unknown;
      await reconcileThenReassert(host.admin, staff, row, deployment(w.ref), 'reconcile', async (carry) => ({ existing: existing = carry.existing }));
      return existing;
    };
    const as = async (state: 'turning' | 'supervised' | 'returning' | null) =>
      host.admin.setScriptScopeForm!(staff, { deploymentRef: w.ref, verticalSlug: w.slug, expected: (await recorded(w.ref)) as 'turning' | null, next: state && { state, at: new Date().toISOString() as never } });
    expect(await sent()).toBeUndefined();
    for (const [state, existing] of [['turning', true], ['supervised', true], ['returning', undefined]] as const) {
      await as(state);
      expect([state, await sent()]).toEqual([state, existing]);
    }
    await as(null);
    await as('turning');
    await as('supervised');
    // By the script the call goes to, where the scope's row names none.
    await host.admin.setScopeServingRef(staff, t, at, null);
    expect(await sent()).toBe(true);
    // One that never came up is still begun.
    expect(await sent('provisioning')).toBeUndefined();
  });

  it('goes with a deleted script, whose name may be used again', async () => {
    const w = await turned('deleted');
    await settleRecordsGoneWithScript(host.admin, staff, w.slug, w.ref, { deleted: false });
    expect(await recorded(w.ref)).toBe('supervised');
    // Turned anew under that name since the record was read: the same state, and another turn's.
    const stale = (await host.admin.scriptScopeForm!(staff, w.ref))!;
    await host.admin.setScriptScopeForm!(staff, { deploymentRef: w.ref, verticalSlug: w.slug, expected: 'supervised', next: { ...stale, written: 'later' } });
    const read = vi.spyOn(host.admin, 'scriptScopeForm').mockResolvedValueOnce(stale);
    await settleRecordsGoneWithScript(host.admin, staff, w.slug, w.ref, { deleted: true });
    read.mockRestore();
    expect(await recorded(w.ref)).toBe('supervised');
    await settleRecordsGoneWithScript(host.admin, staff, w.slug, w.ref, { deleted: true });
    expect(await recorded(w.ref)).toBeNull();
  });

  it('is each script\'s own: an earlier major turned keeps it on a release into it, and the newest major keeps both', async () => {
    const first = await push('majors', '0.0.1');
    const slug = first.verticalSlug;
    await host.admin.setVerticalListed(staff, slug, true);
    const one = await push('majors', '1.0.0');
    expect((await promote(slug, one.id)).status).toBe(200);
    const stem = (await host.admin.verticalServing(staff, slug))!.ref;
    const two = await push('majors', '2.0.0');
    expect((await promote(slug, two.id, { earlierMajorEndsAt: '2099-01-01T00:00:00.000Z' })).status).toBe(200);
    const newest = (await host.admin.verticalServing(staff, slug))!.ref;
    await scopeOn(slug, stem);
    await scopeOn(slug, newest, { held: 'object' });
    const res = await change(slug, stem, 'supervised');
    expect(res.status, await res.clone().text()).toBe(200);
    expect([boundTo(stem), boundTo(newest)]).toEqual([END, BOTH]);
    const fix = await push('majors', '1.1.0');
    const released = await promote(slug, fix.id, { earlierMajor: 1 });
    expect(released.status, await released.clone().text()).toBe(200);
    expect([boundTo(stem), boundTo(newest)]).toEqual([END, BOTH]);
  });

  it('turns a named environment\'s script and keeps it on its next serve; a version\'s own script is refused', async () => {
    const w = await world('env');
    const base = `/verticals/${encodeURIComponent(w.slug)}`;
    const ref = `${w.ref}-staging`;
    const s = await scopeOn(w.slug, ref, { kind: 'preview', slug: previewScopeSlug(w.slug, 'staging') });
    await host.admin.bindScopeVersion(staff, t, s, w.one.id);
    await host.admin.setScopeServingRef(staff, t, s, ref);
    expect((await app.request(`${base}/environments`, { method: 'POST', headers: json, body: JSON.stringify({ name: 'staging' }) })).status).toBe(201);
    const input = { tenantId: t, vertical: w.slug, name: 'staging' };
    const claim = ulid();
    expect(await host.admin.claimEnvironmentServe(staff, input, claim, 60_000)).toBe(true);
    await host.admin.setEnvironmentServing(staff, input, { ref, versionId: w.one.id, doClasses: ['ScopeDO', 'SupervisedScopeDO'], migrationTag: 'v1' }, null, claim);
    await host.admin.releaseEnvironmentServe(staff, input, claim);
    await host.admin.recordWireAuth!(staff, { ...(await host.admin.listWireAuth!(staff, { reach: { fleet: true }, verticalSlug: w.slug, deploymentRef: w.ref, limit: 1 }))[0]!, deploymentRef: ref });
    live.set(ref, [SCOPE, SUPERVISED]);
    const res = await change(w.slug, ref, 'supervised');
    expect(res.status, await res.clone().text()).toBe(200);
    expect(puts).toEqual([ref]);
    expect([boundTo(ref), boundTo(w.ref)]).toEqual([END, BOTH]);
    const served = await app.request(`${base}/environments/staging/serve`, { method: 'POST', headers: json, body: JSON.stringify({ versionId: w.two.id }) });
    expect(served.status, await served.clone().text()).toBe(200);
    expect(boundTo(ref)).toEqual(END);
    const own = (await host.admin.getVersion(staff, w.one.id, w.slug))!.deploymentRef!;
    expect((await change(w.slug, own, 'supervised')).status).toBe(422);
  });

  it('is what the class readers answer: a stranded copy\'s class, and the classes a turned script holds', async () => {
    const w = await turned('readers');
    expect(await strandedClassOf(host.admin, staff, t, w.scopes[0]!, w.ref)).toBe('SupervisedScopeDO');
    const manifest = JSON.stringify({ bindings: [SCOPE, SUPERVISED] });
    expect(scriptClassesHeld(w.ref, [{ ...SCOPE, class_name: 'SupervisedScopeDO' }, { ...SCOPE, name: 'SCOPE_OBJECT' }], { manifestJson: manifest })).toEqual(['ScopeDO']);
    // A script that lost a class for any other reason is still one that does not match its version.
    expect(scriptClassesHeld(w.ref, [SCOPE], { manifestJson: manifest })).toBeNull();
  });

  it('is staff\'s alone to read', async () => {
    expect((await app.request(`/verticals/x/scope-form?script=y`)).status).toBe(401);
  });
});

import { besideParent, familyNow } from './support/family.js';
import { closeThrowaway } from './helpers/close-throwaway.js';
import { createControlPlaneApi } from './setup/build-fixtures.js';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { SqliteScopeHost } from '@substrat-run/adapter-sqlite';
import { CARRIED_AWAY_KEY, SCOPE_COPY_LEASE_MS, moveMarkOf, previewScopeSlug, scopeNotHeldRefusal, supersedeMajor, ulid } from '@substrat-run/kernel';
import { migrationDigestOf, platformActorId, scopeId, substratError, tenantId, type ScopeDumpTable, type ScopeId } from '@substrat-run/contracts';
import { SCOPE_STORE_BINDING, heldManifest } from './held-manifest.js';
import {
  ControlPlaneError,
  createWfpUploader,
  DEV_ACTOR_HEADER,
  erasePersonAtScope,
  majorServingRefFor,
  MOVE_RETRY_WAITS_MS,
  MOVE_WAITS_CAP_MS,
  retryScopeScriptCopies,
  stableDeploymentRefFor,
  AUDITED_CALL_DEADLINE_MS,
  UNDER_MARK_MS,
  UNSAFE_devPlatformActorAuth,
  type VerticalClient,
} from '../src/index.js';
import { earlierMajorsQuestion } from '../src/earlier-major.js';
import { LEFT_COPY_CALL_DEADLINE_MS } from '../src/left-copy.js';
import { adoptServingForProvisioning, drainScopePlatformRequests, provisionSiblingHandler, provisionTenantHandler } from '../src/platform-drain.js';
import { leftWithoutData, MOVE_SEAL_TIMES } from '../src/scope-move-seal.js';
import { SIGN_IN_BINDING, SignInStores } from './helpers/sign-in-stores.js';
import { NO_SERVICE_ACCOUNTS } from './no-service-accounts.js';

/**
 * A move onto a serving script reads its source again right before the route flips: what reached the source
 * after its copy was read is in the copy that is served, or the move is refused and the scope is served as it
 * was. Held on every path that moves a scope so. The deployments are fakes that each hold a store per scope,
 * with the load stamp and write revision a real one answers.
 */
describe('a move whose source changes after its copy was read', () => {
  const staff = platformActorId.parse(ulid());
  const headers = { [DEV_ACTOR_HEADER]: staff, 'content-type': 'application/json' };
  const t = tenantId.parse(ulid());
  const publisher = tenantId.parse(ulid());
  const TYPED = { modules: [], scopeTypes: [{ name: 'home', modules: [], children: ['record'] }, { name: 'record', modules: [] }] };

  interface Store { ids: string[]; loadStamp: string | null; revision: number; carriedAway?: true }
  const stores = new Map<string, Store>();
  const signIn = new SignInStores();
  /** What the apps published from here on bind beside the scope's store. */
  const kept = new Set<string>();
  /** What a call of a discard was given to answer in. */
  const deadlines: [string, number | undefined][] = [];
  let alsoBound: { class_name: string }[] = [];
  const storeOf = (ref: string, sid: string): Store => {
    const key = `${ref} ${sid}`;
    if (!stores.has(key)) stores.set(key, { ids: hooks.found?.sid === sid && hooks.found.from !== ref ? ['theirs'] : [], loadStamp: null, revision: 0 });
    return stores.get(key)!;
  };
  const tables = (ids: string[]): ScopeDumpTable[] => [
    { name: 'books', ddl: 'CREATE TABLE books (id TEXT PRIMARY KEY)', columns: ['id'], rows: ids.map((id) => [id]) },
  ];
  /** `found`: a scope with data in every script but the one it runs on. `listing`: its tables are asked for.
   *  What happens to one scope while a load of it into another script begins, once it has landed, and once a rollback point of it is taken. */
  const hooks: { found?: { sid: string; from: string }; listing?: (ref: string) => void | Promise<void>; scope?: ScopeId; beforeLoad?: () => void; afterLoad?: () => void; snapshotTaken?: () => void; each?: (sid: string) => void; asked?: (ref: string) => void; delivering?: () => Promise<void>; seatRead?: () => Promise<void>; platformRows?: string; lookAlike?: string; marks?: Record<string, string>; wiping?: (notAfter?: string) => void | Promise<void>; unmarked?: string; mark?: (ref: string) => string | null } = {};
  /** The copies a reconcile reached, as `<script> <scope>`. */
  const reconciled: string[] = [];
  const deployment = (ref: string): VerticalClient =>
    ({
      ...NO_SERVICE_ACCOUNTS,
      // As the control plane's own clients: each names the script it calls.
      scriptRef: ref,
      ...signIn.of(ref),
      ...signIn.sealsOf(ref, (sid) => {
        if (sid === hooks.scope) hooks.asked?.(ref);
        return { loadStamp: storeOf(ref, sid).loadStamp, revision: String(storeOf(ref, sid).revision) };
      }),
      exportScope: async (sid: string) => tables(storeOf(ref, sid).ids),
      exportScopeStamped: async (sid: string) => {
        const { ids, loadStamp, revision } = storeOf(ref, sid);
        return { tables: tables(ids), loadStamp, revision: String(revision) };
      },
      databaseSize: async () => 1024,
      listScopeTables: async (sid: string) => {
        const during = sid === hooks.scope ? hooks.listing?.(ref) : undefined;
        if (during) await during;
        if (sid === hooks.scope && hooks.marks?.[ref]) throw new ControlPlaneError(409, scopeNotHeldRefusal(sid));
        return [
          { name: 'books', rowCount: storeOf(ref, sid).ids.length, system: false },
          // What a store has with nothing of the app's in it: the platform's rows, and those behind an empty text index.
          ...(ref === hooks.platformRows
            ? Object.entries({ _substrat_migrations: 4, _substrat_tuples: 2, find: 0, find_data: 2, find_idx: 0, find_docsize: 0, find_config: 1 })
              .map(([name, rowCount]) => ({ name, rowCount, system: name.startsWith('_') }))
            : []),
          // The app's own, named as an index and the tables behind one.
          ...(ref === hooks.lookAlike
            ? Object.entries({ catalog: 0, catalog_data: 1, catalog_idx: 0, catalog_config: 0 }).map(([name, rowCount]) => ({ name, rowCount, system: false }))
            : []),
        ];
      },
      // Asked for the virtual tables alone: `find` is one, and `catalog` is not.
      queryScope: async () => ({ columns: ['name'], rows: ref === hooks.platformRows ? [['find']] : [], truncated: false }),
      /** `marks`: where the copy a script left of the scope went, by script. Such a store is not held, as a current one answers. */
      readTombstoneTable: async (sid: string) => { const to = hooks.mark?.(ref) ?? hooks.marks?.[ref] ?? null; return {
        table: '_substrat_meta', columns: ['key', 'value'],
        rows: sid === hooks.scope && to !== null ? [[CARRIED_AWAY_KEY, JSON.stringify({ to, at: '2026-10-03T00:00:00.000Z' })]] : storeOf(ref, sid).carriedAway ? [[CARRIED_AWAY_KEY, '{}']] : [],
      }; },
      loadMarker: async (sid: string) => {
        if (sid === hooks.scope) hooks.asked?.(ref);
        if (ref === hooks.unmarked) return 'unfenced';
        return signIn.marked(ref, sid, { loadStamp: storeOf(ref, sid).loadStamp, revision: String(storeOf(ref, sid).revision) });
      },
      restoreScope: async (
        _t: string, sid: string, dump: ScopeDumpTable[],
        opts?: { loadStamp?: string; awaits?: string; expect?: { loadStamp: string | null; revision: string | null } },
      ) => {
        if (sid === hooks.scope) hooks.beforeLoad?.();
        const now = storeOf(ref, sid);
        if (opts?.expect && (opts.expect.loadStamp !== now.loadStamp || opts.expect.revision !== String(now.revision))) {
          throw new ControlPlaneError(412, 'scope store changed since it was read; nothing was loaded');
        }
        stores.set(`${ref} ${sid}`, { ids: dump[0]!.rows.map((r) => String(r[0])), loadStamp: opts?.loadStamp ?? null, revision: now.revision + 1 });
        signIn.loaded(ref, sid, opts);
        if (sid === hooks.scope) hooks.afterLoad?.();
        hooks.each?.(sid);
        return { tables: dump.length };
      },
      snapshotScope: async (input: { sourceScopeId: string; newScopeId: string }) => {
        const from = storeOf(ref, input.sourceScopeId);
        stores.set(`${ref} ${input.newScopeId}`, { ...from, ids: [...from.ids] });
        if (input.sourceScopeId === hooks.scope) hooks.snapshotTaken?.();
        return { tables: 1 };
      },
      configureInstance: async ({ scopeId: sid }: { scopeId: string }) => {
        await hooks.delivering?.();
        write(ref, sid as ScopeId, 'setting');
      },
      erasePerson: async ({ scopeId: sid, principal }: { scopeId: string; principal: string }) => {
        const s = storeOf(ref, sid);
        if (s.ids.includes(principal)) s.revision++;
        s.ids = s.ids.filter((id) => id !== principal);
        return {};
      },
      ownerSeat: async () => (await hooks.seatRead?.(), { state: alsoBound.length ? 'unknown' : 'claimed' }),
      provisionInstance: async ({ scopeId: sid, owner }: { scopeId: string; owner: string }) => {
        write(ref, sid as ScopeId, owner);
        return {};
      },
      reconcileInstance: async ({ scopeId: sid }: { scopeId: string }) => {
        reconciled.push(`${ref} ${sid}`);
        return { owner: null };
      },
      // Without `wiping`, a script from before the fenced wipe.
      wipeCarriedCopy: async ({ scopeId: sid, expectLoadStamp, expectRevision, notAfter }: { scopeId: string; expectLoadStamp: string | null; expectRevision?: string | null; notAfter?: string }, opts?: { deadlineMs?: number }) => {
        if (!hooks.wiping) return 'unfenced';
        deadlines.push(['wipe', opts?.deadlineMs]);
        await hooks.wiping(notAfter);
        const now = storeOf(ref, sid);
        if (now.loadStamp !== expectLoadStamp || (expectRevision !== undefined && String(now.revision) !== expectRevision)) {
          // Written and not loaded: the store marks the copy as kept, in its own transaction.
          if (now.loadStamp === expectLoadStamp && !now.carriedAway) kept.add(`${ref} ${sid}`);
          return { wiped: false };
        }
        stores.set(`${ref} ${sid}`, { ids: [], loadStamp: null, revision: now.revision + 1, carriedAway: true });
        return { wiped: true };
      },
      keptCopy: async (sid: string) => (kept.has(`${ref} ${sid}`) ? { carriedTo: 'elsewhere', keptAt: '2026-10-03T00:00:00.000Z', revision: String(storeOf(ref, sid).revision) } : null),
      discardKeptCopy: async ({ scopeId: sid, revision, loadStamp }: { scopeId: string; revision: string | null; loadStamp?: string | null }, opts?: { deadlineMs?: number }) => {
        deadlines.push(['discard', opts?.deadlineMs]);
        const now = storeOf(ref, sid);
        if (now.loadStamp !== loadStamp || String(now.revision) !== revision) return { refused: 'changed' };
        kept.delete(`${ref} ${sid}`);
        stores.set(`${ref} ${sid}`, { ids: [], loadStamp: null, revision: now.revision + 1 });
        return { discarded: true };
      },
      deleteScope: async ({ scopeId: sid }: { scopeId: string }) => void stores.delete(`${ref} ${sid}`),
    }) as unknown as VerticalClient;

  let dir: string;
  let host: SqliteScopeHost;
  let options: Parameters<typeof createControlPlaneApi>[0];
  let app: ReturnType<typeof createControlPlaneApi>;
  const times = { ...MOVE_SEAL_TIMES };
  const post = (path: string, body: unknown = {}) => app.request(path, { method: 'POST', headers, body: JSON.stringify(body) });
  const record = async (sid: ScopeId) => {
    const s = (await host.admin.getScopeRecord(staff, t, sid))!;
    return { vertical: s.vertical, servingRef: s.servingRef ?? null, versionId: s.verticalVersionId ?? null };
  };
  const refOf = async (slug: string, id: string) => (await host.admin.getVersion(staff, id, slug))!.deploymentRef!;
  /** The script the scope's requests reach. */
  const routed = async (sid: ScopeId) => {
    const s = await record(sid);
    return s.servingRef ?? refOf(s.vertical!, s.versionId!);
  };

  let n = 0;
  /** An app of the tenant's own with two versions, pushed through the real uploader. */
  const pushed = async (further: string[] = []): Promise<{ slug: string; v1: string; v2: string; more: string[] }> => {
    const name = `desk-${++n}`;
    const one = async (version: string) => {
      const fd = new FormData();
      fd.set('manifest', JSON.stringify(await heldManifest({
        version, entry: 'worker.js', compatibilityDate: '2025-01-01', doClasses: ['ScopeDO', ...alsoBound.map((b) => b.class_name)],
        bindings: [SCOPE_STORE_BINDING, ...alsoBound],
        digests: { manifest: `m-${version}`, permission: 'p1', migration: 'g1' },
        registry: { permissions: [], roles: [], entityGrants: [] },
      })));
      fd.set('tenant', 'acme');
      fd.set('worker.js', new Blob(['export default {}'], { type: 'application/javascript+module' }), 'worker.js');
      const res = await app.request(`/verticals/${name}/deploy`, { method: 'POST', headers: { [DEV_ACTOR_HEADER]: staff }, body: fd });
      expect(res.status, await res.clone().text()).toBe(201);
      return (await res.json()) as { id: string; verticalSlug: string };
    };
    const v1 = await one('1.0.0');
    const v2 = await one('1.1.0');
    const more: string[] = [];
    for (const version of further) more.push((await one(version)).id);
    return { slug: v1.verticalSlug, v1: v1.id, v2: v2.id, more };
  };
  const serve = (slug: string, ref: string, versionId: string) =>
    host.admin.setVerticalServing(staff, slug, { ref, versionId, doClasses: ['ScopeDO'], migrationTag: 'v1' });
  /** A scope on `versionId`'s own script, holding one row there. */
  const scopeOn = async (slug: string, versionId: string, more: Record<string, unknown> = {}): Promise<ScopeId> => {
    const sid = scopeId.parse(ulid());
    await host.provisionScope(staff, { tenantId: t, scopeId: sid, vertical: slug, ...more });
    await besideParent(host, staff, t, sid);
    await host.admin.activateScope(staff, t, sid);
    const family = await familyNow(host, staff, t, sid);
    await host.admin.setScopeServingRef(staff, t, sid, null, { family });
    await host.admin.bindScopeVersion(staff, t, sid, versionId, { family });
    storeOf(await refOf(slug, versionId), sid).ids = ['first'];
    return sid;
  };

  /** A scope about to be moved, and the act that moves it. */
  interface Move { sid: ScopeId; go: () => Promise<Response> }
  const legacy = async (): Promise<{ slug: string; sid: ScopeId; v2: string }> => {
    const { slug, v1, v2 } = await pushed();
    const sid = await scopeOn(slug, v1);
    await serve(slug, stableDeploymentRefFor(slug), v2);
    return { slug, sid, v2 };
  };
  const environment = async (moving: 'preview' | 'child'): Promise<Move> => {
    const { slug, v1, v2 } = await pushed();
    const stage = await scopeOn(slug, v1, { kind: 'preview', slug: previewScopeSlug(slug, 'staging') });
    const child = moving === 'child' ? await scopeOn(slug, v1, { scopeType: 'record', parentScopeId: stage }) : null;
    const base = `/verticals/${encodeURIComponent(slug)}/environments`;
    expect((await post(base, { name: 'staging' })).status).toBe(201);
    return { sid: child ?? stage, go: () => post(`${base}/staging/serve`, { versionId: v2 }) };
  };
  const major = async (moving: 'install' | 'child'): Promise<Move> => {
    const slug = `clinic-${++n}`;
    await host.admin.registerVertical(staff, { slug, name: slug, source: 'cli', ownerTenant: publisher, listed: true });
    const publish = async (version: string) => {
      const id = ulid();
      const carried = await heldManifest({
        version, entry: 'worker.js', compatibilityDate: '2025-01-01', doClasses: ['ScopeDO'], bindings: [SCOPE_STORE_BINDING, ...alsoBound], migrations: [],
        digests: { manifest: `m-${version}`, permission: 'p', migration: 'g' }, registry: { permissions: [], roles: [], entityGrants: [] },
      });
      await host.admin.publishVersion(staff, {
        id, verticalSlug: slug, version, manifestDigest: `m-${version}`, permissionDigest: 'p',
        migrationDigest: await migrationDigestOf(carried),
        deploymentRef: `${slug}-${id.toLowerCase()}`, manifestJson: JSON.stringify(carried),
      });
      await host.admin.admitVersion(staff, id).catch(() => undefined);
      return id;
    };
    const [one, two] = [await publish('1.0.0'), await publish('2.0.0')];
    const stem = stableDeploymentRefFor(slug);
    await serve(slug, stem, one);
    const install = async (more: Record<string, unknown> = {}) => {
      const sid = scopeId.parse(ulid());
      await host.provisionScope(staff, { tenantId: t, scopeId: sid, vertical: slug, ...more });
      await host.admin.activateScope(staff, t, sid);
      await host.admin.bindScopeVersion(staff, t, sid, one);
      storeOf(stem, sid).ids = ['first'];
      return sid;
    };
    const parent = await install();
    const child = moving === 'child' ? await install({ scopeType: 'record', parentScopeId: parent }) : null;
    const before = (await host.admin.verticalServing(staff, slug))!;
    await host.admin.setVerticalServing(
      staff, slug, { ref: majorServingRefFor(slug, 2), versionId: two, doClasses: ['ScopeDO'], migrationTag: 'v1' },
      { ref: before.ref, versionId: before.versionId, doClasses: before.doClasses, migrationTag: before.migrationTag },
      { supersede: supersedeMajor(1, new Date().toISOString(), '2099-01-01T00:00:00.000Z') },
    );
    return { sid: child ?? parent, go: () => post(`/tenants/${t}/scopes/${parent}/adopt-major`, { major: 2 }) };
  };
  /** A parent and its children on their version's own script, and the bind that takes them to the next version's. */
  const boundFamily = async (children = 1) => {
    const { slug, v1, v2, more: [v3] } = await pushed(['1.2.0']);
    const parent = await scopeOn(slug, v1);
    const own: ScopeId[] = [];
    for (let i = 0; i < children; i++) own.push(await scopeOn(slug, v1, { scopeType: 'record', parentScopeId: parent }));
    return { slug, parent, children: own, v1, v2, v3: v3!, bind: (versionId = v2) => post(`/tenants/${t}/scopes/${parent}/version`, { versionId }) };
  };
  const boundChild = async (): Promise<Move> => {
    const w = await boundFamily();
    return { sid: w.children[0]!, go: () => w.bind() };
  };
  const PATHS: [name: string, make: () => Promise<Move>][] = [
    ['adopt-serving of one install', async () => {
      const { sid } = await legacy();
      return { sid, go: () => post(`/tenants/${t}/scopes/${sid}/adopt-serving`) };
    }],
    ['adopt-serving of every install', async () => {
      const { sid, slug } = await legacy();
      return { sid, go: () => post(`/verticals/${encodeURIComponent(slug)}/adopt-serving`) };
    }],
    ["a promote's own adoption", async () => {
      const { slug, v1, v2 } = await pushed();
      const sid = await scopeOn(slug, v1);
      return { sid, go: () => post(`/verticals/${encodeURIComponent(slug)}/channels/prod/promote`, { versionId: v2 }) };
    }],
    ['a rebind onto another app', async () => {
      const { sid } = await legacy();
      const target = await legacy();
      return { sid, go: () => post(`/tenants/${t}/scopes/${sid}/rebind-vertical`, { vertical: target.slug }) };
    }],
    ['a move between majors', () => major('install')],
    ["a move between majors, its child", () => major('child')],
    ["an environment's first serve", () => environment('preview')],
    ["an environment's first serve, its child", () => environment('child')],
  ];

  beforeAll(async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response('{}', { status: 200 })));
    dir = mkdtempSync(join(tmpdir(), 'cp-move-source-'));
    host = new SqliteScopeHost({ dir, permissions: TYPED });
    options = {
      host,
      authenticate: UNSAFE_devPlatformActorAuth(),
      provisionRetryDelaysMs: [1],
      deployVertical: createWfpUploader({ accountId: 'acct', namespace: 'ns', apiToken: 'tok' }),
      fetchVerticalModules: async () => [
        { name: 'worker.js', content: new TextEncoder().encode('export default {}'), contentType: 'application/javascript+module' },
      ],
      resolveVerticalRef: async (ref: string) => deployment(ref),
      // As `resolveVerticalFor` in the control plane's worker: the script the app is served from.
      resolveVertical: async (slug: string) => {
        const serving = await host.admin.verticalServing(staff, slug).catch(() => null);
        return serving ? deployment(serving.ref) : undefined;
      },
      resolveVerticalVersion: async (slug: string, versionId: string) => deployment(await refOf(slug, versionId)),
      platformBaseDomains: ['global.substrat.run'],
      moveRetryWaitsMs: [1, 1],
    };
    options.moveSealTimes = times;
    app = createControlPlaneApi(options);
    await host.admin.createTenant(staff, { id: t, slug: 'acme', name: 'acme' });
    await host.admin.createTenant(staff, { id: publisher, slug: 'publisher', name: 'publisher' });
  });
  afterEach(() => {
    Object.assign(times, MOVE_SEAL_TIMES);
    delete hooks.scope;
    delete hooks.beforeLoad;
    delete hooks.afterLoad;
    delete hooks.snapshotTaken;
    delete hooks.asked;
    delete hooks.delivering;
    delete hooks.seatRead;
    delete hooks.found;
    delete hooks.listing;
    delete hooks.wiping;
    delete hooks.platformRows;
    delete hooks.marks;
    delete hooks.lookAlike;
    delete hooks.unmarked;
    delete hooks.mark;
  });
  afterAll(async () => {
    vi.unstubAllGlobals();
    await closeThrowaway(host, dir);
  });

  const write = (ref: string, sid: ScopeId, id: string) => {
    const s = storeOf(ref, sid);
    s.ids.push(id);
    s.revision++;
  };
  const once = (act: () => void) => {
    let done = false;
    return () => {
      if (done) return;
      done = true;
      act();
    };
  };

  // K-64: a parent and its children run on one script, and a bind onto a version with its own script moves them together.
  describe('a bind takes the children along', () => {
    const versionOf = async (sid: ScopeId) => (await record(sid)).versionId;
    const sent = async (res: Response | Promise<Response>) => {
      const r = await res;
      return { status: r.status, body: (await r.json()) as { detail?: string; movedChildren?: { scopeId: string; tables?: number; familyNotJudged?: true }[]; familyNotJudged?: true } };
    };

    it('each with its rows, and the answer names them', async () => {
      const w = await boundFamily(2);
      const from = await routed(w.parent);
      const gone = await scopeOn(w.slug, w.v1, { scopeType: 'record', parentScopeId: w.parent });
      await host.admin.archiveScope(staff, t, gone);
      for (const sid of w.children) write(from, sid, sid);
      const { status, body } = await sent(w.bind());
      expect([status, body.movedChildren, body.familyNotJudged]).toEqual([200, expect.arrayContaining(w.children.map((scopeId) => ({ scopeId, tables: 1 }))), undefined]);
      const to = await refOf(w.slug, w.v2);
      for (const sid of [w.parent, ...w.children]) expect([await routed(sid), await versionOf(sid)]).toEqual([to, w.v2]);
      for (const sid of w.children) expect(storeOf(to, sid).ids).toEqual(['first', sid]);
      expect(await versionOf(gone)).toBe(w.v1);
    });

    it.each(['suspended', 'provisioning'])('and moves nobody beside a child that is %s, until it is archived', async (status) => {
      const w = await boundFamily();
      let held = w.children[0]!;
      if (status === 'suspended') await host.admin.suspendScope(staff, t, held);
      else {
        held = scopeId.parse(ulid());
        await host.provisionScope(staff, { tenantId: t, scopeId: held, vertical: w.slug, scopeType: 'record', parentScopeId: w.parent });
        await besideParent(host, staff, t, held);
      }
      const to = await refOf(w.slug, w.v2);
      const refused = await sent(w.bind());
      expect(refused.status).toBe(409);
      expect(refused.body.detail).toMatch(new RegExp(`child ${held} .*is ${status}.*Make it active, or archive it, then ask again\\. Nothing was moved`));
      for (const sid of [w.parent, ...w.children]) expect([await versionOf(sid), storeOf(to, sid).ids]).toEqual([w.v1, []]);
      await host.admin.archiveScope(staff, t, held);
      expect((await sent(w.bind())).status).toBe(200);
      expect(await versionOf(w.parent)).toBe(w.v2);
    });

    it('and moves nobody while one is too large to move, or its script does not answer', async () => {
      const w = await boundFamily();
      const child = w.children[0]!;
      const over = (size: () => number) => createControlPlaneApi({
        ...options,
        resolveVerticalRef: async (ref: string) => ({ ...deployment(ref), databaseSize: async (sid: string) => (sid === child ? size() : 1024) }) as unknown as VerticalClient,
        resolveVerticalVersion: async (slug: string, versionId: string) => ({ ...deployment(await refOf(slug, versionId)), databaseSize: async (sid: string) => (sid === child ? size() : 1024) }) as unknown as VerticalClient,
      });
      for (const [size, status] of [[() => 2 ** 50, 413], [() => { throw new ControlPlaneError(503, 'no answer'); }, 503]] as const) {
        const res = await over(size).request(`/tenants/${t}/scopes/${w.parent}/version`, { method: 'POST', headers, body: JSON.stringify({ versionId: w.v2 }) });
        expect(res.status, await res.clone().text()).toBe(status);
        expect([await versionOf(w.parent), await versionOf(child), storeOf(await refOf(w.slug, w.v2), w.parent).ids]).toEqual([w.v1, w.v1, []]);
      }
    });

    it.each(['the same version', 'a later one'])('and one that failed is named, and goes with %s when it is asked for', async (next) => {
      const w = await boundFamily(2);
      const [from, two] = [await routed(w.parent), await refOf(w.slug, w.v2)];
      const order = [...w.children].sort();
      hooks.scope = order[1]!;
      hooks.beforeLoad = () => { throw new ControlPlaneError(503, 'no answer'); };
      const cut = await sent(w.bind());
      expect(cut.status).toBe(503);
      expect(cut.body.detail).toMatch(new RegExp(`scope ${w.parent} runs version ${w.v2} now, and its child ${order[1]} was not moved.*Moved with it: ${order[0]}\\. Send this again`));
      expect([await routed(w.parent), await routed(order[0]!), await routed(order[1]!)]).toEqual([two, two, from]);
      delete hooks.beforeLoad;
      // It is in use meanwhile, and is not taken along while it is suspended.
      write(from, order[1]!, 'late');
      await host.admin.suspendScope(staff, t, order[1]!);
      for (const versionId of [w.v2, w.v3]) expect(await sent(w.bind(versionId))).toMatchObject({ status: 409, body: { detail: expect.stringContaining(`child ${order[1]} of scope ${w.parent} is suspended`) } });
      await host.admin.unsuspendScope(staff, t, order[1]!);
      const versionId = next === 'the same version' ? w.v2 : w.v3;
      const moved = next === 'the same version' ? [order[1]!] : order;
      expect(await sent(w.bind(versionId))).toMatchObject({ status: 200, body: { movedChildren: moved.map((scopeId) => ({ scopeId })) } });
      for (const sid of [w.parent, ...order]) expect(await versionOf(sid)).toBe(versionId);
      expect(storeOf(await refOf(w.slug, versionId), order[1]!).ids).toEqual(['first', 'late']);
    });

    it('and not one that was made, or changed, while its parent was copied', async () => {
      const w = await boundFamily();
      const late = scopeId.parse(ulid());
      hooks.scope = w.parent;
      let made: Promise<unknown> | undefined;
      hooks.asked = () => { made ??= host.provisionScope(staff, { tenantId: t, scopeId: late, vertical: w.slug, scopeType: 'record', parentScopeId: w.parent }); };
      const res = await sent(w.bind());
      await made;
      expect([res.status, res.body.detail]).toEqual([409, expect.stringContaining(`child ${late} of scope ${w.parent} is still being set up`)]);
      for (const sid of [w.parent, ...w.children]) expect(await versionOf(sid)).toBe(w.v1);
    });

    it.each([
      ['is judging its parent', 'the same version'], ['is judging its parent', 'a later one'], ['is moving the child', 'the same version'], ['is moving the child', 'a later one'],
    ])('and two binds at once leave it beside its parent: one %s while another to %s runs whole', async (at, next) => {
      const w = await boundFamily();
      const child = w.children[0]!;
      const last = next === 'the same version' ? w.v2 : w.v3;
      hooks.scope = at === 'is judging its parent' ? w.parent : child;
      let other: Awaited<ReturnType<typeof sent>> | undefined;
      hooks.listing = async () => {
        delete hooks.listing;
        other = await sent(w.bind(last));
      };
      const slow = await sent(w.bind());
      // The later one may meet a move still open of the scope, which it is told. What it says it did, it did.
      const same = async () => (await routed(w.parent)) === (await routed(child));
      if (other!.status === 200) expect([await same(), await versionOf(w.parent)]).toEqual([true, last]);
      if (slow.status === 200) expect(await same()).toBe(true);
      expect([slow.status, other!.status].filter((status) => status === 200).length, JSON.stringify([slow, other])).toBeGreaterThan(0);
      for (const { status } of [slow, other!]) expect([200, 409, 412]).toContain(status);
      const again = await sent(w.bind(last));
      expect(again.status, JSON.stringify(again.body)).toBe(200);
      expect([await same(), await versionOf(w.parent), await versionOf(child)]).toEqual([true, last, last]);
      for (const sid of [w.parent, child]) expect(storeOf(await routed(sid), sid).ids).toEqual(['first']);
    });

    it('a child asked for alone goes to where its parent is, and nowhere else', async () => {
      const w = await boundFamily();
      const child = w.children[0]!;
      const bind = (versionId: string) => sent(post(`/tenants/${t}/scopes/${child}/version`, { versionId }));
      expect(await bind(w.v2)).toMatchObject({ status: 409, body: { detail: expect.stringContaining('Bind the parent, and its children go with it') } });
      hooks.scope = child;
      hooks.beforeLoad = () => { throw new ControlPlaneError(503, 'no answer'); };
      expect((await sent(w.bind())).status).toBe(503);
      delete hooks.beforeLoad;
      expect((await bind(w.v2)).status).toBe(200);
      expect(await routed(child)).toBe(await routed(w.parent));
    });

    it('a directory from before the rule judges nothing, and the answer says so', async () => {
      const w = await boundFamily();
      const real = host.admin.bindScopeVersion.bind(host.admin);
      const older = vi.spyOn(host.admin, 'bindScopeVersion').mockImplementation(async (...args) => { await real(...args); return { family: 'not_judged' }; });
      const { status, body } = await sent(w.bind());
      const between = await sent((await major('install')).go());
      // A bind that copies nothing says it as well, and so does the request that makes a child active.
      const again = await sent(w.bind());
      older.mockRestore();
      const late = scopeId.parse(ulid());
      await host.provisionScope(staff, { tenantId: t, scopeId: late, vertical: w.slug, scopeType: 'record', parentScopeId: w.parent });
      await besideParent(host, staff, t, late);
      const activate = host.admin.activateScope.bind(host.admin);
      const olderStill = vi.spyOn(host.admin, 'activateScope').mockImplementationOnce(async (...args) => { await activate(...args); return { family: 'not_judged' }; });
      const up = await sent(post(`/tenants/${t}/scopes/${late}/activate`));
      olderStill.mockRestore();
      expect([again, up].map(({ status, body }) => [status, body.familyNotJudged])).toEqual([[200, true], [200, true]]);
      expect([status, body.familyNotJudged, body.movedChildren]).toEqual([200, true, [{ scopeId: w.children[0], tables: 1, familyNotJudged: true }]]);
      expect([between.status, between.body.familyNotJudged]).toEqual([200, true]);
    });
  });

  // A load replaces what its target holds. Data of the scope that no move on record left there is not this move's to
  // replace: which of the two is right is for staff.
  describe('a target that holds data no move accounts for', () => {
    const bound = async (more: Record<string, unknown> = {}): Promise<Move> => {
      const { slug, v1, v2 } = await pushed();
      const sid = await scopeOn(slug, v1, more);
      return { sid, go: () => post(`/tenants/${t}/scopes/${sid}/version`, { versionId: v2 }) };
    };
    const MOVES: typeof PATHS = [
      ...PATHS,
      ["a bind onto a version's own script", () => bound()],
      ["a bind onto a version's own script, its child", boundChild],
      ["a preview's bind onto a version's own script", () => bound({ kind: 'preview', slug: `branch-${ulid().toLowerCase()}` })],
    ];
    const heldBy = (sid: ScopeId) => [...stores].filter(([key]) => key.endsWith(` ${sid}`)).map(([, s]) => s.ids).filter((ids) => ids.length > 0).sort();
    const ledger = (sid: ScopeId) => host.admin.listScopeScriptCopies(staff, { tenantId: t, scopeId: sid });
    const told = async (sid: ScopeId) => (await host.admin.listOpsFailures(staff, { scopeId: sid, limit: 100 })).map((f) => f.stage);
    /** The install a move of several left, or the refusal of a move alone. */
    const refused = async (res: Response, sid: ScopeId, why: RegExp) => {
      const text = await res.text();
      const left = (JSON.parse(text) as { installsNotMoved?: unknown }).installsNotMoved;
      if (left) expect([res.status < 300 || res.status === 409, left]).toEqual([true, [{ scopeId: sid, reason: expect.stringMatching(why), intact: true }]]);
      else expect([res.status, text]).toEqual([409, expect.stringMatching(why)]);
    };

    it.each(MOVES)('%s is refused with both stores as they were, each time, and staff are told once', async (_, make) => {
      const { sid, go } = await make();
      const before = await record(sid);
      hooks.found = { sid, from: await routed(sid) };
      await refused(await go(), sid, /holds data of .*no move/);
      await refused(await go(), sid, /holds data of .*no move/);
      expect(heldBy(sid)).toEqual([['first'], ['theirs']]);
      expect([await record(sid), await ledger(sid)]).toEqual([before, []]);
      expect((await host.admin.listScopes(staff, { tenantId: t })).filter((s) => s.forkedFrom === sid)).toEqual([]);
      expect(await told(sid)).toEqual(['target-holds-data']);
    });

    it.each(MOVES)('%s is refused while its target cannot say what it holds', async (_, make) => {
      const { sid, go } = await make();
      const from = await routed(sid);
      const before = await record(sid);
      hooks.scope = sid;
      hooks.listing = (ref) => { if (ref !== from) throw new ControlPlaneError(503, 'app unreachable'); };
      await refused(await go(), sid, /could not say/);
      expect([await record(sid), heldBy(sid), await ledger(sid)]).toEqual([before, [['first']], []]);
    });

    it.each(MOVES)('%s goes through again after it ended with its data loaded', async (_, make) => {
      const { sid, go } = await make();
      hooks.scope = sid;
      hooks.afterLoad = () => { delete hooks.afterLoad; throw new ControlPlaneError(500, 'the platform went away'); };
      await go();
      expect([hooks.afterLoad, heldBy(sid)]).toEqual([undefined, [['first'], ['first']]]);
      const res = await go();
      const text = await res.text();
      expect([res.status < 300, (JSON.parse(text) as { installsNotMoved?: unknown }).installsNotMoved], text).toEqual([true, undefined]);
    });

    it('a family stays where it is when one of its children is refused a move between majors', async () => {
      const { sid, go } = await major('child');
      const parent = (await host.admin.getScopeRecord(staff, t, sid))!.parentScopeId!;
      const before = await record(parent);
      hooks.found = { sid, from: await routed(sid) };
      await refused(await go(), sid, /holds data of .*no move/);
      expect(await record(parent)).toEqual(before);
    });

    it('an install left for it does not keep the others of its app where they are', async () => {
      const { slug, v1, v2 } = await pushed();
      const [left, moved] = [await scopeOn(slug, v1), await scopeOn(slug, v1)];
      await serve(slug, stableDeploymentRefFor(slug), v2);
      hooks.found = { sid: left, from: await routed(left) };
      const res = await post(`/verticals/${encodeURIComponent(slug)}/adopt-serving`);
      expect([res.status, await res.json()]).toMatchObject([409, { adopted: [moved], installsNotMoved: [{ scopeId: left, intact: true }] }]);
    });

    it.each(MOVES)('%s does not load over data that reaches its target right after it was judged', async (_, make) => {
      const { sid, go } = await make();
      const from = await routed(sid);
      hooks.scope = sid;
      const writeOnce = new Set<string>();
      hooks.listing = (ref) => { if (ref !== from && !writeOnce.has(ref)) queueMicrotask(() => write(ref, sid, 'theirs')); writeOnce.add(ref); };
      await go();
      expect([await routed(sid), heldBy(sid)]).toEqual([from, [['first'], ['theirs']]]);
    });

    it('data that reaches the target after it was judged is not loaded over, then or on the next try', async () => {
      const { sid, two, there } = await twoScripts();
      hooks.scope = sid;
      hooks.beforeLoad = () => { delete hooks.beforeLoad; write(two, sid, 'theirs'); };
      expect((await there()).status).not.toBe(200);
      await refused(await there(), sid, /holds data of .*no move/);
      expect(storeOf(two, sid).ids).toEqual(['theirs']);
    });

    /** The first copy lands and its source is written to, so there is a second; `between` happens to the target in the meantime. */
    const betweenCopies = (sid: ScopeId, from: string, between: (to: string) => void) => {
      hooks.scope = sid;
      const to = [...stores.keys()];
      hooks.afterLoad = once(() => {
        write(from, sid, 'late');
        between([...stores.keys()].find((k) => !to.includes(k) && k.endsWith(` ${sid}`))!.split(' ')[0]!);
      });
    };
    it.each(PATHS)('%s does not load over what another load left in its target between two copies', async (_, make) => {
      const { sid, go } = await make();
      const from = await routed(sid);
      const before = await record(sid);
      betweenCopies(sid, from, (to) => void stores.set(`${to} ${sid}`, { ids: ['theirs'], loadStamp: ulid(), revision: 9 }));
      await refused(await go(), sid, /holds data of .*no move/);
      expect([await record(sid), heldBy(sid), await told(sid)]).toEqual([before, [['first', 'late'], ['theirs']], ['target-holds-data']]);
      await refused(await go(), sid, /holds data of .*no move/);
      expect([heldBy(sid), await told(sid)]).toEqual([[['first', 'late'], ['theirs']], ['target-holds-data']]);
    });

    // A bind looks at the target before the source, and the refusal comes at its seal.
    it.each(MOVES.slice(PATHS.length))('%s leaves what another load left in its target after its copy, then and on the next try', async (_, make) => {
      const { sid, go } = await make();
      const before = await record(sid);
      betweenCopies(sid, await routed(sid), (to) => void stores.set(`${to} ${sid}`, { ids: ['theirs'], loadStamp: ulid(), revision: 9 }));
      expect((await go()).status).toBe(412);
      await refused(await go(), sid, /holds data of .*no move/);
      expect([await record(sid), heldBy(sid), await told(sid)]).toEqual([before, [['first', 'late'], ['theirs']], ['target-holds-data']]);
    });

    it.each(MOVES)("%s copies again over its own copy, whatever that copy's own work wrote there", async (_, make) => {
      const { sid, go } = await make();
      const from = await routed(sid);
      betweenCopies(sid, from, (to) => write(to, sid, 'its own work'));
      const res = await go();
      const text = await res.text();
      expect([res.status < 300, (JSON.parse(text) as { installsNotMoved?: unknown }).installsNotMoved], text).toEqual([true, undefined]);
      expect(storeOf(await routed(sid), sid).ids).toEqual(['first', 'late']);
      expect(await told(sid)).not.toContain('target-holds-data');
    });

    it('a target that another move loaded between two copies is left to that one, and staff get no row', async () => {
      const { slug, sid } = await legacy();
      const from = await routed(sid);
      betweenCopies(sid, from, (to) => void stores.set(`${to} ${sid}`, { ids: ['theirs'], loadStamp: 'the-other-load', revision: 9 }));
      const other = ulid();
      // Past its lease, or this move would not have begun.
      await host.admin.recordScopeScriptCopy(staff, t, sid, from, other, { role: 'source', leaseMs: 0 });
      await host.admin.recordScopeScriptCopy(staff, t, sid, stableDeploymentRefFor(slug), other, { role: 'destination', loadStamp: 'the-other-load', leaseMs: 0 });
      const res = await post(`/tenants/${t}/scopes/${sid}/adopt-serving`);
      expect(res.status, await res.clone().text()).toBe(412);
      expect([heldBy(sid), await told(sid)]).toEqual([[['first', 'late'], ['theirs']], []]);
    });

    it('an environment served from its script already is asked before its next version is uploaded', async () => {
      const { sid, go } = await environment('child');
      expect((await go()).status).toBe(200);
      const { vertical, versionId } = await record(sid);
      const parent = (await host.admin.getScopeRecord(staff, t, sid))!.parentScopeId!;
      const late = await scopeOn(vertical!, versionId!, { scopeType: 'record', parentScopeId: parent });
      hooks.found = { sid: late, from: await routed(late) };
      const uploads = vi.mocked(fetch).mock.calls.length;
      await refused(await go(), late, /holds data of .*no move/);
      expect(vi.mocked(fetch).mock.calls.length).toBe(uploads);
    });

    it('a move that another one overtook says so, and staff get no row of what that one serves', async () => {
      const { slug, v1, v2 } = await pushed();
      const sid = await scopeOn(slug, v1);
      const two = await refOf(slug, v2);
      hooks.scope = sid;
      hooks.listing = async (ref) => {
        if (ref !== two) return;
        delete hooks.listing;
        storeOf(two, sid).ids = ['first', 'later'];
        await host.admin.bindScopeVersion(staff, t, sid, v2);
      };
      const res = await post(`/tenants/${t}/scopes/${sid}/version`, { versionId: v2 });
      expect([res.status, await res.text()]).toEqual([412, expect.stringMatching(/re-pointed while/)]);
      expect([await told(sid), storeOf(two, sid).ids]).toEqual([[], ['first', 'later']]);
    });

    /** An install on its first version's own script, and the scripts of both. */
    const twoScripts = async (more: Record<string, unknown> = {}) => {
      const { slug, v1, v2 } = await pushed();
      const sid = await scopeOn(slug, v1, more);
      const to = (versionId: string) => post(`/tenants/${t}/scopes/${sid}/version`, { versionId });
      return { sid, one: await refOf(slug, v1), two: await refOf(slug, v2), back: () => to(v1), there: () => to(v2) };
    };

    it('a target that an entry of no move names goes through', async () => {
      const { sid, two, there } = await twoScripts();
      expect(await host.admin.backfillScopeScriptCopy(staff, t, sid, two)).toBe('recorded');
      storeOf(two, sid).ids = ['theirs'];
      const res = await there();
      expect(res.status, await res.clone().text()).toBe(200);
      expect(storeOf(two, sid).ids).toEqual(['first']);
    });

    it('a move back onto the script an earlier move left goes through', async () => {
      const { sid, one, two, back, there } = await twoScripts();
      storeOf(one, sid).loadStamp = ulid(); // what an export leaves in a real store
      expect((await there()).status).toBe(200);
      write(two, sid, 'later');
      const res = await back();
      expect(res.status, await res.clone().text()).toBe(200);
      expect([await routed(sid), storeOf(one, sid).ids]).toEqual([one, ['first', 'later']]);
    });

    // One earlier move's entries: [this script's end, whether its stamp is that of the data here, the other script's end where it has an entry, the answer].
    it.each([
      ['a move that died with its data loaded', 'destination', 'retained', true, 'retained', 200],
      ['a copy its own move was to replace', 'destination', 'done', true, 'done', 200],
      ['a move that left no marker', 'source', 'retained', false, 'done', 200],
      ['something else, where a move died before it loaded', 'destination', 'retained', false, 'retained', 409],
      ['something else, where a copy was removed', 'source', 'done', false, 'done', 409],
      ['something else, where a move loaded nothing', 'destination', 'retained', null, 'retained', 409],
      ['the scope as it was served there', 'destination', 'done', true, 'eligible', 409],
      ['the scope as it ran there, where a move of it died', 'source', 'retained', false, 'retained', 409],
      ['the scope as it ran there, where a move of it never named its target', 'source', 'retained', false, undefined, 409],
      ['something a move loaded that names no script it came from', 'destination', 'retained', true, undefined, 409],
    ] as const)('a target that holds the data of %s', async (_, role, end, loaded, otherEnd, status) => {
      const { sid, one, two, there } = await twoScripts();
      const [moveId, stamp] = [ulid(), ulid()];
      const other = role === 'source' ? 'destination' : 'source';
      const stampOf = (r: typeof role | typeof other, own: string | null) => (r === 'destination' && own ? { loadStamp: own } : {});
      await host.admin.recordScopeScriptCopy(staff, t, sid, two, moveId, { role, ...stampOf(role, loaded === null ? null : loaded ? stamp : ulid()) });
      if (otherEnd) await host.admin.recordScopeScriptCopy(staff, t, sid, one, moveId, { role: other, ...stampOf(other, ulid()) });
      await host.admin.settleScopeScriptCopy(staff, t, sid, two, moveId, end);
      if (otherEnd) await host.admin.settleScopeScriptCopy(staff, t, sid, one, moveId, otherEnd, otherEnd === 'eligible' ? { loadStamp: ulid(), revision: '1' } : undefined);
      Object.assign(storeOf(two, sid), { ids: ['theirs'], loadStamp: stamp });
      const res = await there();
      expect(res.status, await res.clone().text()).toBe(status);
      expect(storeOf(two, sid).ids).toEqual(status === 200 ? ['first'] : ['theirs']);
    });
  });

  describe('an install is moved by one move at a time', () => {
    const ALREADY = /already being moved.*nothing was changed.*again in a few minutes, at the latest after \d\d:\d\d UTC/;
    const COPIES = { 'a preview': { kind: 'preview' }, 'a fork': {} } as const;
    const ledger = (sid: ScopeId) => host.admin.listScopeScriptCopies(staff, { tenantId: t, scopeId: sid });
    const ok = async (res: Response | Promise<Response>) => {
      const text = await (await res).text();
      expect([(await res).status, (JSON.parse(text) as { installsNotMoved?: unknown }).installsNotMoved], text).toEqual([200, undefined]);
    };
    const bind = (sid: ScopeId, versionId: string) => post(`/tenants/${t}/scopes/${sid}/version`, { versionId });
    /** An install, a preview or a fork on its first version's own script, and the scripts of both. */
    const world = async (what: 'an install' | keyof typeof COPIES = 'an install') => {
      const { slug, v1, v2 } = await pushed();
      const more = what === 'an install' ? {} : { ...COPIES[what], slug: `copy-${ulid().toLowerCase()}`, ...(what === 'a fork' ? { forkedFrom: await scopeOn(slug, v1) } : {}) };
      const sid = await scopeOn(slug, v1, more);
      const [one, two] = [await refOf(slug, v1), await refOf(slug, v2)];
      storeOf(one, sid).loadStamp = ulid(); // what an export leaves in a real store
      return { slug, sid, v1, v2, one, two };
    };
    /** Another move of the scope, as its request left the ledger: open for `leaseMs`. */
    const another = async (sid: ScopeId, script: string, leaseMs: number) =>
      void await host.admin.recordScopeScriptCopy(staff, t, sid, script, ulid(), { role: 'source', leaseMs });

    const INSTALLS: typeof PATHS = [
      ...PATHS.filter(([name]) => !name.includes('environment') && !name.startsWith('a promote')),
      ["a bind onto a version's own script", async () => {
        const { sid, v2 } = await world();
        return { sid, go: () => bind(sid, v2) };
      }],
    ];
    it.each(INSTALLS)('%s is refused while the same move is open, says when to try again, and the open one lands', async (_, make) => {
      const { sid, go } = await make();
      const from = await routed(sid);
      let second: Promise<string> | undefined;
      hooks.scope = sid;
      const recorded = host.admin.recordScopeScriptCopy.bind(host.admin);
      const spy = vi.spyOn(host.admin, 'recordScopeScriptCopy').mockImplementation(async (...args) => {
        const answer = await recorded(...args);
        // Its first entry is in: the second move begins here, and is through before the first goes on.
        if (args[2] === sid && !second) await (second = go().then((r) => r.text()));
        return answer;
      });
      const text = await (await go().finally(() => spy.mockRestore())).text();
      expect(await second).toMatch(ALREADY);
      expect((JSON.parse(text) as { installsNotMoved?: unknown }).installsNotMoved, text).toBeUndefined();
      expect(await routed(sid)).not.toBe(from);
      expect(new Set((await ledger(sid)).map((c) => c.moveId)).size).toBe(1);
    });

    it('a move whose request died holds the next one off until its time is up, and no longer', async () => {
      const [held, free] = [await world(), await world()];
      await another(held.sid, held.one, 60 * 60_000);
      const until = Date.parse((await ledger(held.sid))[0]!.leaseUntil!);
      const res = await bind(held.sid, held.v2);
      const text = await res.text();
      expect([res.status, text]).toEqual([409, expect.stringMatching(ALREADY)]);
      expect(text).toContain(`after ${new Date(until + 60_000).toISOString().slice(11, 16)} UTC`);
      expect([await routed(held.sid), storeOf(held.two, held.sid).ids, (await ledger(held.sid)).length]).toEqual([held.one, [], 1]);
      await another(free.sid, free.one, 0);
      await ok(bind(free.sid, free.v2));
    });

    describe('a move without its data onto a script an earlier move was to load', () => {
      const TAKEN = /has been on .*, or a move took its data there.*Nothing was moved.*with its data/;
      const settingUp = async (more: Record<string, unknown> = {}) => {
        const [from, to] = [await legacy(), await legacy()];
        const sid = scopeId.parse(ulid());
        await host.provisionScope(staff, { tenantId: t, scopeId: sid, vertical: from.slug, ...more } as never);
        await host.admin.setScopeServingRef(staff, t, sid, null);
        await host.admin.bindScopeVersion(staff, t, sid, from.v2);
        storeOf(await refOf(from.slug, from.v2), sid).ids = ['first'];
        const rebind = (abandonData: boolean) => post(`/tenants/${t}/scopes/${sid}/rebind-vertical`, { vertical: to.slug, ...(abandonData ? { abandonData } : { ackMigrations: true }) });
        hooks.scope = sid;
        /** A move with its data there, whose load ends with `status`, or whose bind is refused once it has loaded. */
        const fail = async (status?: number) => {
          const bind = status === undefined ? vi.spyOn(host.admin, 'bindScopeVersion').mockRejectedValueOnce(new ControlPlaneError(412, 'the bind was refused')) : undefined;
          if (status !== undefined) hooks.beforeLoad = () => { throw new ControlPlaneError(status, 'from the app'); };
          expect((await rebind(false).finally(() => bind?.mockRestore())).status).toBeGreaterThanOrEqual(400);
          delete hooks.beforeLoad;
        };
        return { sid, to: stableDeploymentRefFor(to.slug), rebind, fail };
      };

      it.each([['failed after its load', undefined], ['got no answer to it', 503]] as const)('is refused where that one %s, and with its data it goes through', async (_, status) => {
        const { sid, to, rebind, fail } = await settingUp();
        await fail(status);
        const target = (await ledger(sid)).find((c) => c.scriptRef === to)!;
        expect([target.state, target.loadStamp]).toEqual([status ? 'pending' : 'retained', expect.any(String)]);
        const before = [await record(sid), await ledger(sid), [...stores].filter(([key]) => key.endsWith(` ${sid}`)).map(([key, s]) => [key, { ...s }])];
        const res = await rebind(true);
        expect([res.status, await res.text()]).toEqual([409, expect.stringMatching(TAKEN)]);
        expect([await record(sid), await ledger(sid), [...stores].filter(([key]) => key.endsWith(` ${sid}`))]).toEqual(before);
        await ok(rebind(false));
        expect(await routed(sid)).toBe(to);
      });

      it('is refused too where that one came and went as this one began', async () => {
        const { sid, to, rebind, fail } = await settingUp();
        const from = await routed(sid);
        const recorded = host.admin.recordScopeScriptCopy.bind(host.admin);
        const spy = vi.spyOn(host.admin, 'recordScopeScriptCopy').mockImplementationOnce(async (...args) => {
          await fail();
          return recorded(...args);
        });
        const res = await rebind(true).finally(() => spy.mockRestore());
        expect([res.status, await res.text()]).toEqual([409, expect.stringMatching(TAKEN)]);
        expect([await routed(sid), (await ledger(sid)).filter((c) => c.scriptRef === to && c.state === 'pending')]).toEqual([from, []]);
      });

      it('is made again after one without data that failed', async () => {
        const { sid, to, rebind } = await settingUp();
        const spy = vi.spyOn(host.admin, 'bindScopeVersion').mockRejectedValueOnce(new ControlPlaneError(412, 'the bind was refused'));
        expect((await rebind(true).finally(() => spy.mockRestore())).status).toBe(412);
        await ok(rebind(true));
        expect(await routed(sid)).toBe(to);
      });

      it('is refused onto a script a move took the app from, also once that entry has ended, and with its data it goes through', async () => {
        const { sid, to, rebind } = await settingUp();
        const from = await routed(sid);
        const moveId = ulid();
        await host.admin.recordScopeScriptCopy(staff, t, sid, to, moveId, { role: 'source' });
        for (const state of ['eligible', 'done'] as const) {
          await host.admin.settleScopeScriptCopy(staff, t, sid, to, moveId, state, { loadStamp: ulid(), revision: '1' });
          const res = await rebind(true);
          expect([res.status, await res.text(), await routed(sid)]).toEqual([409, expect.stringMatching(TAKEN), from]);
        }
        await ok(rebind(false));
        expect(await routed(sid)).toBe(to);
      });

      it('is not refused for a move from there that did not land', async () => {
        const { sid, to, rebind } = await settingUp();
        const moveId = ulid();
        await host.admin.recordScopeScriptCopy(staff, t, sid, to, moveId, { role: 'source' });
        await host.admin.settleScopeScriptCopy(staff, t, sid, to, moveId, 'done');
        await ok(rebind(true));
        expect(await routed(sid)).toBe(to);
      });

      it('is refused to a preview too, and with its data it goes through', async () => {
        const { sid, to, rebind, fail } = await settingUp({ kind: 'preview', slug: `copy-${ulid().toLowerCase()}` });
        const from = await routed(sid);
        await fail(422);
        const res = await rebind(true);
        expect([res.status, await res.text(), await routed(sid)]).toEqual([409, expect.stringMatching(TAKEN), from]);
        await ok(rebind(false));
        expect(await routed(sid)).toBe(to);
      });
    });

    it.each(Object.keys(COPIES) as (keyof typeof COPIES)[])('%s is moved while another move of it is open, and back again', async (what) => {
      const { sid, v1, v2, one } = await world(what);
      await another(sid, one, 60 * 60_000);
      await ok(bind(sid, v2));
      await ok(bind(sid, v1));
      expect(await routed(sid)).toBe(one);
    });

    it('a restore into an install that was moved, with a move of it open, loads as before', async () => {
      const { sid, v2, one, two } = await world();
      await ok(bind(sid, v2));
      await another(sid, one, 60 * 60_000);
      await ok(post(`/tenants/${t}/scopes/${sid}/restore`, { tenantId: t, scopeId: sid, capturedAt: new Date().toISOString(), tables: tables(['from a backup']) }));
      expect([await routed(sid), storeOf(two, sid).ids]).toEqual([two, ['from a backup']]);
    });

    it('a move that failed is undone, and made again at once', async () => {
      const { sid, v2, one, two } = await world();
      const spy = vi.spyOn(host.admin, 'bindScopeVersion').mockRejectedValueOnce(new ControlPlaneError(412, 'the bind was refused'));
      expect((await bind(sid, v2).finally(() => spy.mockRestore())).status).toBe(412);
      expect(await routed(sid)).toBe(one);
      expect((await ledger(sid)).map((c) => c.state)).not.toContain('pending');
      write(one, sid, 'after');
      await ok(bind(sid, v2));
      expect([await routed(sid), storeOf(two, sid).ids]).toEqual([two, ['first', 'after']]);
    });

    it('a promote and a rollback within one script go through, whatever moves the install has had', async () => {
      const { slug, sid, v1, v2 } = await world();
      const promote = (versionId: string) => post(`/verticals/${encodeURIComponent(slug)}/channels/prod/promote`, { versionId });
      await ok(promote(v2));
      const at = await routed(sid);
      const moves = await ledger(sid);
      expect([at, moves.length]).toEqual([stableDeploymentRefFor(slug), 2]);
      await another(sid, at, 60 * 60_000);
      for (const versionId of [v1, v2]) {
        await ok(promote(versionId));
        expect(await record(sid)).toMatchObject({ servingRef: at, versionId });
      }
      expect(await ledger(sid)).toHaveLength(moves.length + 1);
    });
  });

  it.each([['install'], ['child']] as const)('a write while the rollback point of an %s is taken is in both copies, and one rollback point is kept', async (moving) => {
    const { sid, go } = await major(moving);
    const from = await routed(sid);
    hooks.scope = sid;
    hooks.snapshotTaken = once(() => write(from, sid, 'late'));
    const res = await go();
    expect(res.status, await res.clone().text()).toBe(200);
    expect(storeOf(await routed(sid), sid).ids).toEqual(['first', 'late']);
    const forks = (await host.admin.listScopes(staff, { tenantId: t })).filter((s) => s.forkedFrom === sid);
    expect(forks.map((f) => storeOf(from, f.id).ids)).toEqual([['first', 'late']]);
  });

  // The directory made the change and its answer never came: the move is what it is, and its way back is kept.
  it.each([['install'], ['child']] as const)('a bind of an %s that landed and lost its answer is a move that was made', async (moving) => {
    const { sid, go } = await major(moving);
    const from = await routed(sid);
    storeOf(from, sid).loadStamp = ulid(); // a source that predates the stamp is kept, whatever is answered
    const real = host.admin.bindScopeVersion.bind(host.admin);
    const bind = vi.spyOn(host.admin, 'bindScopeVersion').mockImplementation(async (...args) => {
      await real(...args);
      if (args[2] === sid) throw new Error('the answer was lost');
    });
    const reassert = vi.spyOn(host.admin, 'reassertSystemSwitches');
    const res = await go().finally(() => bind.mockRestore());
    expect(res.status, await res.clone().text()).toBe(200);
    // What follows a move ran for it as well, in the copy it is served from.
    expect(reassert).toHaveBeenCalledWith(expect.anything(), { tenantId: t, scopeId: sid }, expect.anything());
    reassert.mockRestore();
    expect(reconciled).toContain(`${await routed(sid)} ${sid}`);
    expect(storeOf(await routed(sid), sid).ids).toEqual(['first']);
    const ledger = await host.admin.listScopeScriptCopies(staff, { tenantId: t, scopeId: sid });
    expect(ledger.map((c) => [c.role, c.state]).sort()).toEqual([['destination', 'done'], ['source', 'eligible']]);
    const forks = (await host.admin.listScopes(staff, { tenantId: t })).filter((s) => s.forkedFrom === sid);
    expect(forks.map((f) => storeOf(from, f.id).ids)).toEqual([['first']]);
  });

  it('a copy that was replaced and could not be settled then is settled once the move has landed', async () => {
    const { sid, go } = await major('install');
    const from = await routed(sid);
    hooks.scope = sid;
    hooks.afterLoad = once(() => write(from, sid, 'late'));
    const settle = vi.spyOn(host.admin, 'settleScopeScriptCopy').mockRejectedValueOnce(new Error('the directory did not answer'));
    const res = await go().finally(() => settle.mockRestore());
    expect(res.status, await res.clone().text()).toBe(200);
    const states = (await host.admin.listScopeScriptCopies(staff, { tenantId: t, scopeId: sid })).map((c) => c.state);
    expect(states).toHaveLength(4);
    expect(states).not.toContain('pending');
  });

  it('a move that landed keeps its rollback point when the scope is routed back before its lost answer is looked up', async () => {
    const { sid, go } = await major('install');
    const from = await routed(sid);
    const real = host.admin.bindScopeVersion.bind(host.admin);
    const bind = vi.spyOn(host.admin, 'bindScopeVersion').mockImplementation(async (...args) => {
      await real(...args);
      if (args[2] !== sid) return;
      await host.admin.setScopeServingRef(staff, t, sid, from);
      throw new Error('the answer was lost');
    });
    const res = await go().finally(() => bind.mockRestore());
    expect(res.status).toBe(500);
    expect(await routed(sid)).toBe(from);
    const forks = (await host.admin.listScopes(staff, { tenantId: t })).filter((s) => s.forkedFrom === sid);
    expect(forks.map((f) => storeOf(from, f.id).ids)).toEqual([['first']]);
  });

  // "Promote this version again" would take the app back to it.
  it('a promote whose install stayed busy while a later version came to be served does not ask to be run again', async () => {
    const { slug, v1, v2 } = await pushed();
    const sid = await scopeOn(slug, v1);
    const from = await refOf(slug, v1);
    hooks.scope = sid;
    hooks.afterLoad = () => write(from, sid, ulid());
    const served = host.admin.verticalServing.bind(host.admin);
    let loads = 0;
    hooks.each = () => void loads++;
    // The later promote is served by the time the third copy is refused, and has not reached this install.
    const later = vi.spyOn(host.admin, 'verticalServing').mockImplementation(async (...args) => {
      const now = await served(...args);
      return now && loads === 3 ? { ...now, versionId: v1 } : now;
    });
    const res = await post(`/verticals/${encodeURIComponent(slug)}/channels/prod/promote`, { versionId: v2 }).finally(() => later.mockRestore());
    delete hooks.each;
    const text = await res.text();
    expect(res.status, text).toBe(200);
    expect((JSON.parse(text) as { installsNotMoved?: unknown }).installsNotMoved).toEqual([
      { scopeId: sid, reason: expect.stringContaining('do not promote this version to retry'), overtaken: true },
    ]);
  });

  describe('how long a move waits before it copies again', () => {
    /** An app with `n` installs written to after every copy, promoted; answers the waits, in order. */
    const waitsOf = async (n: number, more: Partial<typeof options>): Promise<number[]> => {
      const { slug, v1, v2 } = await pushed();
      const busy = new Set<ScopeId>();
      for (let i = 0; i < n; i++) busy.add(await scopeOn(slug, v1));
      const from = await refOf(slug, v1);
      const mine = [4_001, 4_002]; // no other timer of the platform asks for these
      const asked: number[] = [];
      const timer = vi.spyOn(globalThis, 'setTimeout').mockImplementation(((fn: () => void, ms?: number) => {
        asked.push(ms ?? 0);
        queueMicrotask(fn);
        return 0;
      }) as unknown as typeof setTimeout);
      hooks.each = (sid) => { if (busy.has(sid as ScopeId)) write(from, sid as ScopeId, ulid()); };
      const promoting = createControlPlaneApi({ ...options, moveRetryWaitsMs: mine, ...more });
      const res = await promoting.request(`/verticals/${encodeURIComponent(slug)}/channels/prod/promote`,
        { method: 'POST', headers, body: JSON.stringify({ versionId: v2 }) }).finally(() => timer.mockRestore());
      delete hooks.each;
      const left = ((await res.json()) as { installsNotMoved?: unknown[] }).installsNotMoved;
      expect([res.status, left?.length]).toEqual([200, n]);
      return asked;
    };

    it('1 s and then 3 s, and at most 30 s in one request', () => {
      expect([MOVE_RETRY_WAITS_MS, MOVE_WAITS_CAP_MS]).toEqual([[1_000, 3_000], 30_000]);
    });
    it('each install waits before its second and its third copy', async () => {
      expect(await waitsOf(2, {})).toEqual([4_001, 4_002, 4_001, 4_002]);
    });
    it('past the cap the copies follow at once', async () => {
      expect(await waitsOf(3, { moveWaitsCapMs: 10_000 })).toEqual([4_001, 4_002, 1_997]);
    });
  });

  /** A directory that keeps the delivery lock: a mark is one of many deliveries' or one move's, and the bind that names one ends it. */
  describe('in a directory that marks deliveries and moves', () => {
    const marks = new Map<string, string>();
    const of = (sid: string, kind: string) => [...marks].filter(([mark, at]) => at === sid && mark.startsWith(kind)).map(([mark]) => mark);
    const given = (kind: string, sid: string, id: string = ulid()) => {
      const mark = `${kind}${id}`;
      marks.set(mark, sid);
      return mark;
    };
    /** What reaches the directory in place of a bind that names a mark. */
    let atBind: ((land: () => Promise<unknown>) => Promise<unknown>) | undefined;
    let locked: ReturnType<typeof createControlPlaneApi>;
    beforeAll(() => {
      const admin = host.admin;
      admin.markScopeSettings = async (_a, _t, sid) => (of(sid, 'move:').length ? null : { mark: given('settings:', sid), versionId: (await record(sid)).versionId, servingRef: (await record(sid)).servingRef });
      admin.markScopeMove = async (_a, _t, sid, moveId) => (of(sid, 'move:').length ? { refused: 'moving' } : of(sid, 'settings:').length ? { refused: 'delivering' } : { mark: given('move:', sid, moveId) });
      admin.releaseScopeSettings = async (_a, _t, _s, mark) => void marks.delete(mark);
      const judged = <A extends unknown[]>(real: (...args: A) => Promise<unknown>) => async (...args: A) => {
        const confirm = (args[4] as { confirmMove?: { moveId: string; marked?: true } } | undefined)?.confirmMove;
        if (!confirm?.marked) return real(...args);
        const mark = `move:${confirm.moveId}`;
        const land = async () => {
          if (!marks.has(mark)) throw substratError('precondition_failed', 'scope binding changed; reload the scope and retry');
          await real(...args);
          marks.delete(mark);
        };
        return atBind ? atBind(land) : land();
      };
      const real = { bindScopeVersion: admin.bindScopeVersion.bind(admin), setScopeServingRef: admin.setScopeServingRef.bind(admin) };
      vi.spyOn(admin, 'bindScopeVersion').mockImplementation(judged(real.bindScopeVersion) as typeof admin.bindScopeVersion);
      vi.spyOn(admin, 'setScopeServingRef').mockImplementation(judged(real.setScopeServingRef) as typeof admin.setScopeServingRef);
      locked = createControlPlaneApi({ ...options, moveMarkWaitMs: 40 });
    });
    beforeEach(() => {
      open = app;
      app = locked;
    });
    let open: typeof app;
    afterEach(() => {
      app = open;
      atBind = undefined;
      marks.clear();
    });
    afterAll(() => {
      vi.restoreAllMocks();
      for (const verb of ['markScopeSettings', 'markScopeMove', 'releaseScopeSettings'] as const) delete host.admin[verb];
    });

    const bindTo = async (pinned: boolean): Promise<Move & { to: string }> => {
      const { slug, v1, v2 } = await pushed();
      const sid = await scopeOn(slug, v1, { kind: 'preview', slug: previewScopeSlug(slug, 'branch') });
      if (pinned) await host.admin.setScopeServingRef(staff, t, sid, await refOf(slug, v1));
      return { sid, to: v2, go: () => post(`/tenants/${t}/scopes/${sid}/version`, { versionId: v2 }) };
    };
    const MOVES: typeof PATHS = [
      ...PATHS, ['a bind onto a version with its own script', () => bindTo(false)], ['a bind onto a version with its own script, its child', boundChild],
      ['a bind that clears a pin too', () => bindTo(true)],
    ];
    const deliver = (sid: ScopeId) => post(`/tenants/${t}/scopes/${sid}/configure`, { entries: [{ key: 'GREETING', value: 'hi' }] });
    const TWO = [['a move', () => major('install')], ['a carry', () => bindTo(false)]] as const;
    /** The install a move of several left, or the refusal of a move alone. */
    const refusedWith = async (res: Response, sid: ScopeId, why: RegExp) => {
      const text = await res.text();
      const left = (JSON.parse(text) as { installsNotMoved?: unknown }).installsNotMoved;
      if (left) expect([res.status < 300 || res.status === 409, left]).toEqual([true, [{ scopeId: sid, reason: expect.stringMatching(why), intact: true }]]);
      else expect([res.status, text]).toEqual([409, expect.stringMatching(why)]);
    };

    // What a move is refused for (`TargetHoldsData`), let go by a person, who sees it first.
    describe('a copy no move on record left, that staff let go', () => {
      /** An install on `from`, and in `to` the data of a move that died, whose entry names no load. */
      const leftBehind = async () => {
        const { slug, v1, v2 } = await pushed();
        const sid = await scopeOn(slug, v1);
        const [from, to] = [await refOf(slug, v1), await refOf(slug, v2)];
        const died = ulid();
        for (const [ref, role] of [[from, 'source'], [to, 'destination']] as const) {
          await host.admin.recordScopeScriptCopy(staff, t, sid, ref, died, { role });
          await host.admin.settleScopeScriptCopy(staff, t, sid, ref, died, 'retained');
        }
        Object.assign(storeOf(to, sid), { ids: ['theirs', 'more'], loadStamp: ulid(), revision: 3 });
        hooks.scope = sid;
        hooks.wiping = () => {};
        const at = `/tenants/${t}/scopes/${sid}/kept-copy`;
        const marker = (signInRecords: string | null = null) => ({ loadStamp: storeOf(to, sid).loadStamp, revision: String(storeOf(to, sid).revision), signInRecords });
        return {
          slug, sid, from, to, died, marker,
          move: () => post(`/tenants/${t}/scopes/${sid}/version`, { versionId: v2 }),
          shown: async (script = to) => (await app.request(`${at}?script=${script}`, { headers })).json() as Promise<Record<string, unknown>>,
          exported: (script: string) => app.request(`${at}/export?script=${script}`, { headers }),
          letGo: (expect: unknown = marker(), script = to) =>
            post(`${at}/resolve`, { script, action: 'discard', acknowledge: { discard: true }, ...(expect ? { expect } : {}) }),
          both: () => [storeOf(from, sid).ids, storeOf(to, sid).ids],
        };
      };
      const resolutions = async (sid: ScopeId) => (await host.admin.auditLog(staff, { tenantId: t })).filter((e) => e.action === 'resolveKeptCopy' && e.scopeId === sid);
      const outcomes = async (sid: ScopeId) => (await resolutions(sid)).map((e) => (e.after as { outcome?: string }).outcome);

      it('is shown and let go, the next move lands with the data that is served, and a second try finds nothing to do', async () => {
        const { sid, from, to, died, marker, move, shown, letGo, both } = await leftBehind();
        expect((await move()).status).toBe(409);
        expect(await shown()).toEqual({
          scopeId: sid, script: to, kept: null, routesTo: from, refusal: null, signInRecords: 'none',
          left: { marker: marker(), discards: ['data'], tables: [{ name: 'books', rows: 2 }], servedTables: [{ name: 'books', rows: 1 }], compare: expect.stringMatching(/Compare the two counts.*before you confirm.*a migration puts in/), entries: [{ moveId: died, state: 'retained', role: 'destination' }] },
        });
        const seen = marker();
        const res = await letGo();
        expect([res.status, await res.json()]).toEqual([200, { scopeId: sid, script: to, action: 'discard', revisionBefore: '3', tables: [{ name: 'books', rows: 2 }], signInRecords: 'none' }]);
        expect([both(), of(sid, '')]).toEqual([[['first'], []], []]);
        expect(await resolutions(sid)).toMatchObject(['started', 'discarded'].map((outcome) =>
          ({ actor: staff, before: { script: to, revision: '3', tables: [{ name: 'books', rows: 2 }] }, after: { action: 'discard', liveScript: from, outcome } })));

        const again = await letGo(seen);
        expect([again.status, await again.text()]).toEqual([409, expect.stringMatching(/holds nothing of .*has to be resolved/)]);
        expect(await shown()).toMatchObject({ left: null });
        expect((await resolutions(sid)).length).toBe(2);
        const moved = await move();
        expect(moved.status, await moved.clone().text()).toBe(200);
        expect([await routed(sid), storeOf(to, sid).ids]).toEqual([to, ['first']]);
      });

      type Left = Awaited<ReturnType<typeof leftBehind>>;
      let altered: { mockRestore(): void } | undefined;
      const recordSays = (sid: ScopeId, says: () => Partial<NonNullable<Awaited<ReturnType<typeof host.admin.getScopeRecord>>>>) => {
        const real = host.admin.getScopeRecord.bind(host.admin);
        return (altered = vi.spyOn(host.admin, 'getScopeRecord').mockImplementation(async (...a) => ({ ...(await real(...a))!, ...(a[2] === sid ? says() : {}) })));
      };
      const listing = (ref: string, says: () => void) => { hooks.listing = (asked) => { if (asked === ref) says(); }; };
      const down = () => { throw new ControlPlaneError(503, 'app unreachable'); };
      it.each<[string, (l: Left) => unknown, number, RegExp]>([
        ['in the script the scope is served from', (l) => host.admin.setScopeServingRef(staff, t, l.sid, l.to), 409, /is served from/],
        ['that a move under way names', (l) => host.admin.recordScopeScriptCopy(staff, t, l.sid, l.to, ulid(), { role: 'destination' }), 409, /has not ended/],
        ['that a move whose lease ran out names', (l) => host.admin.recordScopeScriptCopy(staff, t, l.sid, l.to, ulid(), { role: 'source', leaseMs: -1 }), 409, /has not ended/],
        ['of a scope with no script on record', (l) => void recordSays(l.sid, () => ({ verticalVersionId: null, servingRef: null })), 409, /no record of the script/],
        ['of a scope that has not come up', (l) => void recordSays(l.sid, () => ({ status: 'provisioning' })), 409, /not come up yet/],
        ['whose store cannot say what it holds', (l) => listing(l.to, down), 503, /app unreachable/],
        ['whose store keeps no marker', (l) => void (hooks.unmarked = l.to), 409, /keeps no marker.*push the app again/],
        ['while the served store cannot say what it holds', (l) => listing(l.from, down), 409, /could not say what it holds/],
        ['while the served store is empty', (l) => void (storeOf(l.from, l.sid).ids = []), 409, /holds no rows of the app's own/],
        ['that a move can replace by itself', async (l) => {
          const mine = ulid();
          await host.admin.recordScopeScriptCopy(staff, t, l.sid, l.from, mine, { role: 'source' });
          await host.admin.recordScopeScriptCopy(staff, t, l.sid, l.to, mine, { role: 'destination', loadStamp: l.marker().loadStamp });
          for (const ref of [l.from, l.to]) await host.admin.settleScopeScriptCopy(staff, t, l.sid, ref, mine, 'retained');
        }, 409, /holds nothing of .*has to be resolved/],
      ])('one %s is not let go, and both stores are as they were', async (_, make, status, why) => {
        const l = await leftBehind();
        const expected = l.marker();
        await make(l);
        const before = l.both();
        let wipes = 0;
        hooks.wiping = () => void wipes++;
        const res = await l.letGo(expected);
        altered?.mockRestore();
        altered = undefined;
        expect([res.status, await res.text()]).toEqual([status, expect.stringMatching(why)]);
        expect([l.both(), wipes, of(l.sid, '')]).toEqual([before, 0, []]);
        expect(await resolutions(l.sid)).toEqual([]);
      });

      it.each([
        ['keeps the scope in a facet its version does not serve', () => 'scope-class:supervised', /keeps the scope in a facet.*supervisor class there, then look again/],
        ['cannot say whether a facet holds the scope', down, /could not say whether a facet holds scope/],
      ] as const)('a script that %s is shown as that, and nothing there is let go', async (_, says, why) => {
        const l = await leftBehind();
        // As its object shows it: no data, and sign-in records beside it, which alone could be let go.
        storeOf(l.to, l.sid).ids = [];
        for (const ref of [l.from, l.to]) signIn.fill(ref, t, l.sid);
        const records = await signIn.held(l.to, t, l.sid);
        const seen = ((await l.shown()) as { left: { marker: unknown } }).left.marker;
        hooks.mark = (ref) => (ref === l.to ? says() : null);
        expect(await l.shown()).toMatchObject({ left: null, refusal: expect.stringMatching(why), signInRecords: 'not-known' });
        const res = await l.letGo(seen);
        expect([res.status, await res.text()]).toEqual([409, expect.stringMatching(why)]);
        expect(await signIn.held(l.to, t, l.sid)).toEqual(records);
        expect(await resolutions(l.sid)).toEqual([]);
        expect((await l.move()).status).toBe(409);
      });

      it.each<[string, (l: Left) => void]>([
        ['written to', (l) => write(l.to, l.sid, 'late')],
        ['loaded', (l) => void Object.assign(storeOf(l.to, l.sid), { loadStamp: ulid() })],
      ])('one that was %s since it was shown is not let go, before the call or as it is wiped', async (_, change) => {
        const l = await leftBehind();
        const seen = l.marker();
        expect((await l.letGo(null)).status).toBe(409); // shown to nobody
        hooks.wiping = once(() => change(l));
        expect((await l.letGo(seen)).status).toBe(412);
        expect((await l.letGo(seen)).status).toBe(412);
        expect([storeOf(l.from, l.sid).ids, storeOf(l.to, l.sid).ids.slice(0, 2)]).toEqual([['first'], ['theirs', 'more']]);
        // The one that reached the store, and how it ended there.
        expect(await outcomes(l.sid)).toEqual(['started', 'not-discarded']);
      });

      it('no move or rebind without the data gets the scope while its copy is let go, and none is let go while one has it', async () => {
        const l = await leftBehind();
        const other = await legacy();
        const during: unknown[] = [];
        hooks.wiping = async () => {
          during.push(await host.admin.markScopeMove!(staff, t, l.sid, ulid()));
          during.push((await post(`/tenants/${t}/scopes/${l.sid}/rebind-vertical`, { vertical: other.slug, abandonData: true })).status);
        };
        expect((await l.letGo()).status).toBe(200);
        expect([during, await routed(l.sid)]).toEqual([[{ refused: 'moving' }, 409], l.from]);

        // A rebind that leaves the data behind, onto this script, at its bind.
        const m = await leftBehind();
        await serve(m.slug, m.to, (await record(m.sid)).versionId!);
        let notUp = true;
        const status = recordSays(m.sid, () => (notUp ? { status: 'provisioning' } : {}));
        let meanwhile: Response | undefined;
        atBind = async (land) => {
          notUp = false;
          meanwhile = await m.letGo();
          return land();
        };
        const rebound = await post(`/tenants/${t}/scopes/${m.sid}/rebind-vertical`, { vertical: m.slug, abandonData: true }).finally(() => status.mockRestore());
        expect(rebound.status, await rebound.clone().text()).toBe(200);
        expect([meanwhile!.status, await meanwhile!.text()]).toEqual([409, expect.stringMatching(/being moved or changed/)]);
        expect([await routed(m.sid), storeOf(m.to, m.sid).ids]).toEqual([m.to, ['theirs', 'more']]);
      });

      it("a served store with the platform's rows alone refuses it and says so, and one row of the app's lets it through", async () => {
        const l = await leftBehind();
        storeOf(l.from, l.sid).ids = [];
        hooks.platformRows = l.from;
        expect(await l.shown()).toMatchObject({ refusal: expect.stringMatching(/holds no rows of the app's own/) });
        expect([(await l.letGo()).status, l.both(), await outcomes(l.sid)]).toEqual([409, [[], ['theirs', 'more']], []]);
        storeOf(l.from, l.sid).ids = ['one'];
        expect([(await l.letGo()).status, l.both()]).toEqual([200, [['one'], []]]);
      });

      it('nothing is wiped where the directory cannot record that it is about to be', async () => {
        const l = await leftBehind();
        const recording = vi.spyOn(host.admin, 'recordKeptCopyResolution').mockRejectedValue(new ControlPlaneError(503, 'no answer'));
        const res = await l.letGo().finally(() => recording.mockRestore());
        expect([res.status, l.both(), of(l.sid, '')]).toEqual([503, [['first'], ['theirs', 'more']], []]);
      });

      it('a wipe that gave no answer may still run, so the scope stays marked until the mark ends by itself', async () => {
        const l = await leftBehind();
        hooks.wiping = () => { throw new ControlPlaneError(503, 'no answer'); };
        expect((await l.letGo()).status).toBe(503);
        expect([of(l.sid, 'move:').length, await outcomes(l.sid)]).toEqual([1, ['started']]);
      });

      it('takes the sign-in records there with it and says so, unless the script the scope runs on has none', async () => {
        const l = await leftBehind();
        signIn.fill(l.to, t, l.sid);
        expect(await l.shown()).toMatchObject({ signInRecords: 'go-with-the-copy' });
        const digest = async () => ((await l.shown()) as { left: { marker: { signInRecords: string } } }).left.marker.signInRecords;
        const only = await l.letGo(l.marker(await digest()));
        expect([only.status, await only.text()]).toEqual([409, expect.stringMatching(/holds no sign-in records/)]);
        expect([l.both(), (await signIn.held(l.to, t, l.sid)).people]).toEqual([[['first'], ['theirs', 'more']], ['member', 'owner']]);
        signIn.fill(l.from, t, l.sid);
        expect((await l.letGo()).status).toBe(412); // sent back without them
        const res = await l.letGo(l.marker(await digest()));
        expect([res.status, await res.json()]).toMatchObject([200, { signInRecords: 'removed' }]);
        expect((await resolutions(l.sid)).map((e) => (e.before as { signInRecords?: number }).signInRecords)).toEqual([6, 6]);
        expect([(await signIn.held(l.to, t, l.sid)).people, (await signIn.held(l.from, t, l.sid)).people]).toEqual([[], ['member', 'owner']]);
      });

      it('starts no call that could go on past its mark, and gives each its own deadline', async () => {
        const real = Date.now.bind(Date);
        let ahead = 0;
        const clock = vi.spyOn(Date, 'now').mockImplementation(() => real() + ahead);
        try {
          expect([LEFT_COPY_CALL_DEADLINE_MS, UNDER_MARK_MS]).toEqual([30_000, 70_000]);
          const l = await leftBehind();
          for (const ref of [l.from, l.to]) signIn.fill(ref, t, l.sid);
          const { left } = (await l.shown()) as { left: { marker: unknown } };
          deadlines.length = 0;
          signIn.calls.length = 0;
          hooks.listing = (ref) => { if (ref === l.to) ahead += UNDER_MARK_MS - LEFT_COPY_CALL_DEADLINE_MS + 1; };
          const late = await l.letGo(left.marker);
          expect([late.status, await late.text(), l.both(), deadlines]).toEqual([409, expect.stringMatching(/took too long/), [['first'], ['theirs', 'more']], []]);
          delete hooks.listing;
          // Time for the wipe, and none after it for the records.
          hooks.wiping = () => void (ahead += UNDER_MARK_MS - LEFT_COPY_CALL_DEADLINE_MS + 1);
          expect(await (await l.letGo(left.marker)).json()).toMatchObject({ signInRecords: 'still-there' });
          expect([deadlines, signIn.calls.filter((call) => call.endsWith(' clear')), of(l.sid, '')]).toEqual([[['wipe', LEFT_COPY_CALL_DEADLINE_MS]], [], []]);
          signIn.deadlines.length = 0;
          const alone = (await l.shown()) as { left: { marker: unknown } };
          expect(await (await l.letGo(alone.left.marker)).json()).toMatchObject({ signInRecords: 'removed' });
          expect(signIn.deadlines).toEqual([['clear', LEFT_COPY_CALL_DEADLINE_MS]]);
        } finally {
          clock.mockRestore();
        }
      });

      it('one its store marked as kept, for a write as it was wiped, is held to the same rules and mark', async () => {
        const l = await leftBehind();
        hooks.wiping = once(() => write(l.to, l.sid, 'late'));
        expect((await l.letGo()).status).toBe(412);
        const seen = (await l.shown()) as { kept: unknown; left: { marker: unknown } };
        expect([seen.kept, seen.left.marker]).toEqual([expect.anything(), l.marker()]);
        const as = async (served: string[], why: RegExp) => {
          storeOf(l.from, l.sid).ids = served;
          const res = await l.letGo();
          expect([res.status, await res.text(), storeOf(l.to, l.sid).ids]).toEqual([409, expect.stringMatching(why), ['theirs', 'more', 'late']]);
        };
        await as([], /holds no rows of the app's own/);
        const other = ulid();
        await host.admin.markScopeMove!(staff, t, l.sid, other);
        await as(['first'], /being moved or changed/);
        await host.admin.releaseScopeSettings!(staff, t, l.sid, moveMarkOf(other));
        expect((await l.letGo(null)).status).toBe(409);
        deadlines.length = 0;
        expect((await l.letGo()).status).toBe(200);
        expect(deadlines).toEqual([['discard', LEFT_COPY_CALL_DEADLINE_MS]]);
        expect([l.both(), (await l.move()).status]).toEqual([[['first'], []], 200]);
      });

      it('says so where the sign-in records there could not be removed, and tells staff', async () => {
        const l = await leftBehind();
        for (const ref of [l.from, l.to]) signIn.fill(ref, t, l.sid);
        signIn.before = (_ref, op) => { if (op === 'clear') throw new ControlPlaneError(503, 'no answer'); };
        const { left } = (await l.shown()) as { left: { marker: unknown } };
        const res = await l.letGo(left.marker).finally(() => { signIn.before = undefined; });
        expect([res.status, await res.json()]).toMatchObject([200, { signInRecords: 'still-there' }]);
        // The removal may still run, so the mark stays until it ends by itself.
        expect([l.both(), of(l.sid, 'move:').length]).toEqual([[['first'], []], 1]);
        expect((await host.admin.listOpsFailures(staff, { scopeId: l.sid, limit: 100 })).map((r) => r.stage)).toContain('sign-in-copy-left');
      });

      it.each(['authenticateTenantService', 'authenticateBuilder'] as const)('is for staff alone: %s reaches none of it', async (door) => {
        const l = await leftBehind();
        const as = createControlPlaneApi({ ...options, authenticate: () => null, [door]: () => ({ actor: staff, tenantId: t, tenantSlug: 'acme' }) });
        const at = `/tenants/${t}/scopes/${l.sid}/kept-copy`;
        const discard = { script: l.to, action: 'discard', acknowledge: { discard: true }, expect: l.marker() };
        const asked = [
          await as.request(`${at}?script=${l.to}`), await as.request(`${at}/export?script=${l.to}`),
          await as.request(`${at}/resolve`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(discard) }),
        ];
        expect([asked.map((res) => res.status), l.both()]).toEqual([[403, 403, 403], [['first'], ['theirs', 'more']]]);
      });

      it('is exported under the rules of one marked as kept, and the served store is not by this door', async () => {
        const l = await leftBehind();
        const res = await l.exported(l.to);
        expect([res.status, await res.json()]).toMatchObject([200, { script: l.to, masked: true, kept: null }]);
        expect((await l.exported(l.from)).status).toBe(409);
        const pinned = recordSays(l.sid, () => ({ jurisdiction: 'eu' }));
        expect((await l.exported(l.to)).status).toBe(403);
        pinned.mockRestore();
      });
    });

    describe.each(MOVES)('%s', (_name, make) => {
      it('a setting sent once the move has looked at its source for the last time waits, and is written where the scope runs then', async () => {
        const { sid, go } = await make();
        const from = await routed(sid);
        let sent: Promise<Response> | undefined;
        hooks.scope = sid;
        hooks.asked = (ref) => { if (ref === from && of(sid, 'move:').length) sent ??= deliver(sid) as Promise<Response>; };
        const res = await go();
        expect(res.status, await res.clone().text()).toBe(200);
        expect((await sent!).status).toBe(200);
        const to = await routed(sid);
        expect([to === from, storeOf(from, sid).ids, storeOf(to, sid).ids]).toEqual([false, ['first'], ['first', 'setting']]);
        expect(of(sid, '')).toEqual([]);
      });

      it('one under way is waited for, and is in the copy; while it stays under way the scope is served as it was', async () => {
        const { sid, go } = await make();
        const from = await routed(sid);
        const before = await record(sid);
        let finish = () => {};
        hooks.delivering = () => new Promise<void>((resolve) => { finish = resolve; });
        const sent = deliver(sid) as Promise<Response>;
        await vi.waitFor(() => expect(of(sid, 'settings:')).toHaveLength(1));
        await refusedWith(await go(), sid, /for as long as a move waits/);
        expect(await record(sid)).toEqual(before);
        expect((await host.admin.listScopeScriptCopies(staff, { tenantId: t, scopeId: sid })).map((c) => c.state)).not.toContain('pending');

        hooks.scope = sid;
        hooks.afterLoad = once(() => void setTimeout(finish, 10));
        const res = await go();
        expect(res.status, await res.clone().text()).toBe(200);
        expect((await sent).status).toBe(200);
        expect(storeOf(await routed(sid), sid).ids).toEqual(['first', 'setting']);
      });
    });

    it.each([['a move', () => major('install'), 409], ['a carry', () => bindTo(false), 412]] as const)('%s whose mark ended before its bind changes nothing', async (_what, make, status) => {
      const { sid, go } = await make();
      const before = await record(sid);
      atBind = async (land) => { marks.clear(); return land(); };
      expect((await go()).status).toBe(status);
      expect(await record(sid)).toEqual(before);
    });

    describe('a target that is shut for a move which has not opened it', () => {
      const awaited = (ref: string, sid: string) => signIn.marked(ref, sid, { loadStamp: storeOf(ref, sid).loadStamp, revision: null }).awaits;
      /** An id drawn at `ms`; `ulid` never goes back in time. */
      const idOf = (ms: number) => {
        let time = '';
        for (let left = ms; time.length < 10; left = Math.floor(left / 32)) time = '0123456789ABCDEFGHJKMNPQRSTVWXYZ'[left % 32] + time;
        return time + ulid().slice(10);
      };
      /** An install, or a preview of its app, on its first version's own script; in the second's, the load of a move that died `ago` with its mark standing. */
      const dead = async (what: 'install' | 'preview', ago: number, ends: 'open' | 'landed' = 'open') => {
        const { slug, v1, v2 } = await pushed();
        const sid = await scopeOn(slug, v1, what === 'preview' ? { kind: 'preview', slug: previewScopeSlug(slug, 'branch') } : {});
        const [from, to, moveId, loadStamp] = [await refOf(slug, v1), await refOf(slug, v2), idOf(Date.now() - ago), ulid()];
        const leaseMs = 30 * 60_000 - ago;
        await host.admin.recordScopeScriptCopy(staff, t, sid, from, moveId, { role: 'source', leaseMs });
        await host.admin.recordScopeScriptCopy(staff, t, sid, to, moveId, { role: 'destination', loadStamp, leaseMs });
        if (ends === 'landed') {
          await host.admin.settleScopeScriptCopy(staff, t, sid, to, moveId, 'done');
          await host.admin.settleScopeScriptCopy(staff, t, sid, from, moveId, 'eligible', { loadStamp: ulid(), revision: '1' });
        }
        Object.assign(storeOf(to, sid), { ids: ['first'], loadStamp, revision: 1 });
        signIn.loaded(to, sid, { awaits: moveId, loadStamp });
        given('move:', sid, moveId);
        return { slug, sid, v1, v2, from, to, moveId, go: () => post(`/tenants/${t}/scopes/${sid}/version`, { versionId: v2 }) };
      };
      const MINUTE = 60_000;

      it.each([['install', 31], ['preview', 31], ['preview', 6]] as const)("is loaded over, for %s, %i minutes after that one began, whose bind then changes nothing", async (what, ago) => {
        const { sid, v2, to, moveId, go } = await dead(what, ago * MINUTE);
        const res = await go();
        expect(res.status, await res.clone().text()).toBe(200);
        expect([await routed(sid), awaited(to, sid), of(sid, '')]).toEqual([to, null, []]);
        expect((await host.admin.listScopeScriptCopies(staff, { tenantId: t, scopeId: sid })).filter((c) => c.moveId === moveId).map((c) => c.state)).toEqual(['retained', 'retained']);
        await expect(host.admin.bindScopeVersion(staff, t, sid, v2, { confirmMove: { moveId, source: 'retained', marked: true } } as never)).rejects.toThrow(/reload the scope/);
      });

      it.each([['preview', 1, 'open'], ['install', 40, 'landed']] as const)('is left alone, for %s %i minutes after that one began, where it is %s', async (what, ago, ends) => {
        const { sid, from, to, moveId, go } = await dead(what, ago * MINUTE, ends);
        const res = await go();
        expect([res.status, await res.text()]).toEqual([409, expect.stringMatching(/has not ended yet.*again in a few minutes/)]);
        expect([await routed(sid), awaited(to, sid), of(sid, 'move:')]).toEqual([from, moveId, [`move:${moveId}`]]);
      });

      it('is where no install that never came up is bound to without its data', async () => {
        const target = await legacy();
        const { slug, v1 } = await pushed();
        const sid = scopeId.parse(ulid());
        await host.provisionScope(staff, { tenantId: t, scopeId: sid, vertical: slug });
        await host.admin.bindScopeVersion(staff, t, sid, v1);
        const to = (await host.admin.verticalServing(staff, target.slug))!.ref;
        const loadStamp = ulid();
        Object.assign(storeOf(to, sid), { ids: ['theirs'], loadStamp });
        signIn.loaded(to, sid, { awaits: ulid(), loadStamp });
        const go = () => post(`/tenants/${t}/scopes/${sid}/rebind-vertical`, { vertical: target.slug, abandonData: true });
        const res = await go();
        expect([res.status, await res.text(), (await record(sid)).vertical]).toEqual([409, expect.stringMatching(/another move took there and did not finish/), slug]);
        signIn.loaded(to, sid);
        expect((await go()).status).toBe(200);
      });
    });

    it('an install goes to no script that could not keep its copy shut; a preview does, and is opened by nobody', async () => {
      const [install, preview] = [await major('install'), await bindTo(false)];
      const before = await record(install.sid);
      const to = (await host.admin.verticalServing(staff, before.vertical!))!.ref;
      hooks.unmarked = to;
      const res = await install.go();
      expect([res.status, await res.text()]).toEqual([409, expect.stringMatching(/older kernel.*Nothing was changed.*Release it again with a current kernel/)]);
      expect([await record(install.sid), await host.admin.listScopeScriptCopies(staff, { tenantId: t, scopeId: install.sid })]).toEqual([before, []]);
      hooks.unmarked = await refOf((await record(preview.sid)).vertical!, preview.to);
      expect((await preview.go()).status).toBe(200);
      expect(await routed(preview.sid)).toBe(hooks.unmarked);
    });

    it.each([['names the time it is good for, inside the mark', true], ['names none to a script from before it could say since when it is shut', false]])(
      'the wipe of the copy a preview left %s, and one that gives no answer keeps its mark', async (_what, says) => {
        const { sid, go } = await bindTo(false);
        const from = await routed(sid);
        if (!says) signIn.unsealed.add(from);
        const named: (string | undefined)[] = [];
        hooks.wiping = (notAfter) => { named.push(notAfter); throw new ControlPlaneError(503, 'no answer'); };
        expect((await go()).status).toBe(200);
        expect([named.length, of(sid, 'move:').length]).toEqual([1, 1]);
        if (!says) return expect(named).toEqual([undefined]);
        const ms = Date.parse(named[0]!) - Date.now();
        expect(ms > AUDITED_CALL_DEADLINE_MS - 5_000 && ms <= UNDER_MARK_MS).toBe(true);
      });

    it('who the copy a preview left lets in stays where its wipe is made and the scope then gives no second mark, and goes with the clean-up', async () => {
      const { sid, go } = await bindTo(false);
      const from = await routed(sid);
      signIn.fill(from, t, sid);
      let delivery = '';
      hooks.wiping = () => void (delivery = given('settings:', sid));
      const seen = async () => [
        storeOf(from, sid).ids, (await signIn.held(from, t, sid)).people,
        (await host.admin.listScopeScriptCopies(staff, { tenantId: t, scopeId: sid })).filter((c) => c.scriptRef === from).map((c) => c.state),
      ];
      expect((await go()).status).toBe(200);
      expect(await seen()).toEqual([[], ['member', 'owner'], ['eligible']]);
      marks.delete(delivery);
      hooks.wiping = () => {};
      await retryScopeScriptCopies({ admin: host.admin, actor: staff, resolveRef: async (ref) => deployment(ref) }, 100, t, undefined, sid);
      expect(await seen()).toEqual([[], [], ['done']]);
    });

    it.each(TWO)('%s given up on is not made later by the bind that was still under way', async (_what, make) => {
      const { sid, go } = await make();
      const before = await record(sid);
      let late: (() => Promise<unknown>) | undefined;
      atBind = async (land) => { late = land; throw new Error('the directory did not answer'); };
      times.flipMs = 300; // it is waited for until its time is up
      expect((await go()).status).toBe(500);
      expect(of(sid, '')).toEqual([]);
      await expect(late!()).rejects.toThrow(/reload the scope/);
      expect(await record(sid)).toEqual(before);
    });

    it.each(TWO)('a removal whose second send comes once %s has its mark reaches the copy the scope runs in', async (_what, make) => {
      const { sid, go } = await make();
      const from = await routed(sid);
      storeOf(from, sid).ids = ['first', 'person'];
      const erase = erasePersonAtScope({ admin: host.admin, actor: staff, deploymentOf: async (s) => deployment(s.servingRef ?? await refOf(s.vertical!, s.verticalVersionId!)) });
      let second: Promise<unknown> | undefined;
      hooks.scope = sid;
      hooks.asked = (ref) => { if (ref === from && of(sid, 'move:').length) second ??= erase({ tenantId: t, scopeId: sid }, 'person'); };
      const res = await go();
      expect(res.status, await res.clone().text()).toBe(200);
      await second!;
      expect([storeOf(from, sid).ids, storeOf(await routed(sid), sid).ids]).toEqual([['first', 'person'], ['first']]);
    });

    it.each(TWO)('an install provisioned again once %s has its mark writes its owner nowhere, and run again writes it where the scope runs', async (_what, make) => {
      const { sid, go } = await make();
      const from = await routed(sid);
      const { vertical } = await record(sid);
      const again = () => post(`/verticals/${encodeURIComponent(vertical!)}/instances`, { tenantId: t, scopeId: sid, owner: 'owner', slug: 'desk', name: 'Desk' }) as Promise<Response>;
      // It has read where the scope runs, and gets no further until the move has its mark.
      let read = false;
      let goOn = () => {};
      hooks.seatRead = () => new Promise((resolve) => { read = true; goOn = resolve; });
      const provisioned = again();
      await vi.waitFor(() => expect(read).toBe(true));
      delete hooks.seatRead;
      hooks.scope = sid;
      hooks.asked = (ref) => { if (ref === from && of(sid, 'move:').length) goOn(); };
      const res = await go();
      expect(res.status, await res.clone().text()).toBe(200);
      const to = await routed(sid);
      expect((await provisioned).status).toBe(409);
      expect([storeOf(from, sid).ids, storeOf(to, sid).ids]).toEqual([['first'], ['first']]);
      expect((await again()).status).toBe(201);
      expect([storeOf(from, sid).ids, storeOf(to, sid).ids]).toEqual([['first'], ['first', 'owner']]);
    });

    it.each(TWO)('an erasure counted after %s read its copy refuses the bind, and frees the scope', async (_what, make) => {
      const { sid, go } = await make();
      const before = await record(sid);
      hooks.scope = sid;
      let counted: Promise<unknown> | undefined;
      hooks.asked = () => { if (of(sid, 'move:').length) counted ??= host.admin.bumpScopeErasureEpoch(staff, t, sid); };
      expect((await go()).status).toBeGreaterThanOrEqual(409);
      expect(await record(sid)).toEqual(before);
      expect(of(sid, '')).toEqual([]);
    });

    // The access goes in the scope's own store, so no directory row says so: only the number the removal raises does.
    it.each([...TWO, ['a rebind without its data', async () => { const { sid, leave } = await comingUp(); return { sid, go: leave }; }]] as const)(
      'access taken back between the last look of %s and its bind refuses the bind, and is gone where the scope runs', async (what, make) => {
        const { sid, go } = await make();
        const from = await routed(sid);
        const before = await record(sid);
        storeOf(from, sid).ids = ['first', 'grant'];
        const taken = vi.spyOn(host.admin, 'revokeEntityGrant').mockImplementation(async () => {
          const s = storeOf(await routed(sid), sid);
          const changed = s.ids.includes('grant');
          if (changed) { s.ids = s.ids.filter((id) => id !== 'grant'); s.revision++; }
          return { changed };
        });
        const answers: unknown[] = [];
        atBind = async (land) => {
          atBind = undefined;
          const res = await app.request(`/tenants/${t}/scopes/${sid}/entity-grants`, {
            method: 'DELETE', headers, body: JSON.stringify({ principalId: ulid(), permission: 'desk:read', entity: { entityType: 'note', entityId: 'n1' } }),
          });
          answers.push(res.status, await res.json());
          return land();
        };
        try {
          expect((await go()).status).toBeGreaterThanOrEqual(409);
          expect(answers).toEqual([200, { changed: true }]);
          expect([await record(sid), storeOf(from, sid).ids, of(sid, '')]).toEqual([before, ['first'], []]);
          const again = await go();
          expect(again.status, await again.clone().text()).toBe(200);
          const to = await routed(sid);
          expect([to === from, storeOf(to, sid).ids]).toEqual([false, what === 'a rebind without its data' ? [] : ['first']]);
        } finally {
          taken.mockRestore();
        }
      });

    it.each(TWO)('an auth server taken back while %s copied it stays where it is', async (_what, make) => {
      const { sid, go } = await make();
      const from = await routed(sid);
      const before = await record(sid);
      const at = { id: 'p1', takenAt: new Date().toISOString() };
      hooks.scope = sid;
      hooks.afterLoad = once(() => void host.admin.recordIssuerRewind(staff, { change: 'rewind', phase: 'intent', tenantId: t, scopeId: sid, operationId: ulid(), point: at, undo: at, note: '' }));
      const res = await go();
      expect([res.status, await res.text()]).toEqual([409, expect.stringContaining('nothing was moved: this auth server was asked to go back')]);
      expect([await record(sid), await routed(sid), of(sid, '')]).toEqual([before, from, []]);
    });

    /** An install that has not come up yet, and its rebind without its data. `sameScript`: the script it runs on is the one served. */
    const comingUp = async (opts: { sameScript?: boolean } = {}) => {
      const { slug, v1, v2 } = await pushed();
      if (opts.sameScript) await serve(slug, await refOf(slug, v1), v2);
      const target = opts.sameScript ? { slug } : await legacy();
      const sid = scopeId.parse(ulid());
      await host.provisionScope(staff, { tenantId: t, scopeId: sid, vertical: slug });
      await host.admin.setScopeServingRef(staff, t, sid, null);
      await host.admin.bindScopeVersion(staff, t, sid, v1);
      const to = (await host.admin.verticalServing(staff, target.slug))!;
      return {
        slug, sid, to, target: target.slug,
        leave: () => post(`/tenants/${t}/scopes/${sid}/rebind-vertical`, { vertical: target.slug, abandonData: true }) as Promise<Response>,
        copies: async () => (await host.admin.listScopeScriptCopies(staff, { tenantId: t, scopeId: sid })).map((c) => `${c.role} ${c.state}`).sort(),
      };
    };

    describe('the copy an install left without its data', () => {
      /** An install that never came up, moved without its data to another app and then sent back with what is there. */
      const leftBehind = async () => {
        const { slug, sid, to, leave } = await comingUp();
        const from = await routed(sid);
        const { versionId } = await record(sid);
        storeOf(from, sid).ids = ['left here'];
        expect((await leave()).status).toBe(200);
        await serve(slug, from, versionId!);
        hooks.wiping = async () => {};
        const shown = async () => (await (await app.request(`/tenants/${t}/scopes/${sid}/kept-copy?script=${encodeURIComponent(from)}`, { headers })).json()) as
          { left: { marker: unknown; discards: string[] } | null; refusal: string | null };
        return {
          sid, from, to: to.ref, shown,
          back: () => post(`/tenants/${t}/scopes/${sid}/rebind-vertical`, { vertical: slug, ackMigrations: true }) as Promise<Response>,
          discard: (expect: unknown) => post(`/tenants/${t}/scopes/${sid}/kept-copy/resolve`, { action: 'discard', script: from, acknowledge: { discard: true }, expect }) as Promise<Response>,
        };
      };

      it('is not loaded over by a move back with the data, and staff are told once', async () => {
        const { sid, from, to, back } = await leftBehind();
        for (let i = 0; i < 2; i++) {
          const res = await back();
          expect([res.status, await res.text()]).toEqual([409, expect.stringMatching(/that the scope left there when it was moved without its data, so nothing was loaded over it/)]);
        }
        expect([storeOf(from, sid).ids, await routed(sid)]).toEqual([['left here'], to]);
        expect((await host.admin.listOpsFailures(staff, { scopeId: sid })).map((f) => f.stage)).toEqual(['target-holds-data']);
      });

      it('is let go by staff while the install has still not come up, and the move back goes through', async () => {
        const { sid, from, shown, back, discard } = await leftBehind();
        const seen = await shown();
        expect(seen).toMatchObject({ refusal: null, left: { discards: ['data'] } });
        expect((await discard(seen.left!.marker)).status).toBe(200);
        expect(storeOf(from, sid).ids).toEqual([]);
        const res = await back();
        expect(res.status, await res.clone().text()).toBe(200);
        expect(await routed(sid)).toBe(from);
      });

      it('is refused again where the script was written to after staff let the copy go, and that row stays', async () => {
        const { sid, from, to, shown, back, discard } = await leftBehind();
        expect((await discard((await shown()).left!.marker)).status).toBe(200);
        write(from, sid, 'after');
        const res = await back();
        expect([res.status, await res.text()]).toEqual([409, expect.stringContaining('Write to us')]);
        expect([storeOf(from, sid).ids, await routed(sid)]).toEqual([['after'], to]);
      });

      it.each([
        ['as it was left', [], true],
        ['as it was left by a move that named no target', [], false, []],
        ['after a move back that loaded nothing', [{ role: 'destination', state: 'retained', loadStamp: 'L' }], true],
        ['after a move back that loaded it', [{ role: 'destination', state: 'done', loadStamp: 'here' }], false],
        ['after the scope left it again with its data', [{ role: 'source', state: 'eligible', loadStamp: 'here' }], false],
      ] as [string, object[], boolean, object[]?][])('is told by the ledger: %s', (_when, since, is, to = [{ scriptRef: 'b', moveId: '1', role: 'destination', state: 'done', loadStamp: null, revision: null }]) => {
        const at = { loadStamp: 'here', revision: '1' };
        const copies = [
          { scriptRef: 'a', moveId: '1', role: 'source', state: 'retained', loadStamp: null, revision: null },
          ...to,
          ...since.map((c) => ({ scriptRef: 'a', moveId: '2', revision: null, ...c })),
        ] as never;
        expect(leftWithoutData(copies, 'a', at)).toBe(is);
      });

      it('goes by the ordinary rules where the move named no target: the app may have been in use', async () => {
        const { slug, v1, v2 } = await pushed();
        const sid = await scopeOn(slug, v1);
        const from = await refOf(slug, v2);
        storeOf(await routed(sid), sid).ids = [];
        storeOf(from, sid).ids = ['one', 'two'];
        const moveId = ulid();
        await host.admin.recordScopeScriptCopy(staff, t, sid, from, moveId, { role: 'source' });
        await host.admin.settleScopeScriptCopy(staff, t, sid, from, moveId, 'retained');
        hooks.wiping = async () => {};
        const seen = (await (await app.request(`/tenants/${t}/scopes/${sid}/kept-copy?script=${encodeURIComponent(from)}`, { headers })).json()) as { left: { marker: unknown }; refusal: string | null };
        expect(seen.refusal).toContain('may be the only one');
        const res = (await post(`/tenants/${t}/scopes/${sid}/kept-copy/resolve`, { action: 'discard', script: from, acknowledge: { discard: true }, expect: seen.left.marker })) as Response;
        expect([res.status, storeOf(from, sid).ids]).toEqual([409, ['one', 'two']]);
      });

      it('stays where it changed after staff were shown it', async () => {
        const { sid, from, shown, discard } = await leftBehind();
        const seen = await shown();
        write(from, sid, 'later');
        expect((await discard(seen.left!.marker)).status).toBe(412);
        expect(storeOf(from, sid).ids).toEqual(['left here', 'later']);
      });
    });

    it('an install under way is not left behind by a rebind without its data, and is whole', async () => {
      const { slug, sid, leave, copies } = await comingUp();
      const from = await routed(sid);
      const before = await record(sid);
      let finish = () => {};
      const script = deployment(from);
      const keep = app;
      const slow = {
        ...script,
        provisionInstance: async (body: Parameters<VerticalClient['provisionInstance']>[0]) => {
          await new Promise<void>((resolve) => { finish = resolve; });
          return script.provisionInstance(body);
        },
      } as unknown as VerticalClient;
      app = createControlPlaneApi({ ...options, moveMarkWaitMs: 40, resolveVerticalRef: async (ref: string) => (ref === from ? slow : deployment(ref)) });
      try {
        const installed = post(`/verticals/${encodeURIComponent(slug)}/instances`, { tenantId: t, scopeId: sid, owner: 'owner', slug: 'desk', name: 'Desk' }) as Promise<Response>;
        await vi.waitFor(() => expect(of(sid, 'settings:')).toHaveLength(1));
        const res = await leave();
        expect([res.status, await res.text()]).toEqual([409, expect.stringMatching(/for as long as a move waits/)]);
        expect([await record(sid), await copies()]).toEqual([before, ['destination done', 'source retained']]);
        finish();
        expect((await installed).status).toBe(201);
        expect([await routed(sid), storeOf(from, sid).ids, of(sid, '')]).toEqual([from, ['owner'], []]);
      } finally {
        finish();
        app = keep;
      }
    });

    it.each([...TWO, ['a rebind without its data', async () => { const { sid, leave } = await comingUp(); return { sid, go: leave }; }]] as const)(
      '%s that the directory gives no mark binds nothing', async (_what, make) => {
        const { sid, go } = await make();
        const before = await record(sid);
        const give = host.admin.markScopeMove!;
        host.admin.markScopeMove = async () => { throw new Error('the directory did not answer'); };
        let binds = 0;
        atBind = async (land) => { binds++; return land(); };
        await go().finally(() => { host.admin.markScopeMove = give; });
        expect([binds, await record(sid), of(sid, '')]).toEqual([0, before, []]);
      });

    it.each(TWO)('%s leaves a script whose store was not opened when the scope came there', async (_what, make) => {
      const { sid, go } = await make();
      const from = await routed(sid);
      const loadStamp = ulid();
      Object.assign(storeOf(from, sid), { loadStamp });
      signIn.loaded(from, sid, { awaits: ulid(), loadStamp });
      const res = await go();
      expect([res.status, await routed(sid) !== from], await res.clone().text()).toEqual([200, true]);
    });

    it('a rebind without its data leaves a script whose store was not opened when the install came there', async () => {
      const { sid, to, leave } = await comingUp();
      const from = await routed(sid);
      const loadStamp = ulid();
      Object.assign(storeOf(from, sid), { loadStamp });
      signIn.loaded(from, sid, { awaits: ulid(), loadStamp });
      const res = await leave();
      expect(res.status, await res.clone().text()).toBe(200);
      expect(await routed(sid)).toBe(to.ref);
    });

    it('an install that came up while a rebind without its data waited is in use, and stays', async () => {
      const { sid, leave } = await comingUp();
      const before = await record(sid);
      const give = host.admin.markScopeMove!;
      host.admin.markScopeMove = async (...args) => { await host.admin.activateScope(staff, t, sid); return give(...args); };
      const res = await leave().finally(() => { host.admin.markScopeMove = give; });
      expect([res.status, await res.text()]).toEqual([409, expect.stringMatching(/is in use.*Nothing was moved/)]);
      expect([await record(sid), of(sid, '')]).toEqual([before, []]);
    });

    it.each([
      ['a person was erased', 412, async (sid: ScopeId) => void await host.admin.bumpScopeErasureEpoch(staff, t, sid)],
      ['the app was promoted', 412, async (_sid: ScopeId, slug: string, other: string) => serve(slug, (await host.admin.verticalServing(staff, slug))!.ref, other)],
    ] as const)('a rebind without its data binds nothing when %s since it looked', async (_what, status, meanwhile) => {
      const { sid, slug, leave } = await comingUp({ sameScript: true });
      const before = await record(sid);
      atBind = async (land) => { await meanwhile(sid, slug, before.versionId!); return land(); };
      expect((await leave()).status).toBe(status);
      expect([await record(sid), of(sid, '')]).toEqual([before, []]);
    });

    it('a rebind without its data binds nothing when the auth server was taken back while it waited', async () => {
      const { sid, leave } = await comingUp();
      const before = await record(sid);
      const at = { id: 'p1', takenAt: new Date().toISOString() };
      const give = host.admin.markScopeMove!;
      host.admin.markScopeMove = async (...args) => {
        await host.admin.recordIssuerRewind(staff, { change: 'rewind', phase: 'intent', tenantId: t, scopeId: sid, operationId: ulid(), point: at, undo: at, note: '' });
        return give(...args);
      };
      const res = await leave().finally(() => { host.admin.markScopeMove = give; });
      expect([res.status, await res.text()]).toEqual([409, expect.stringContaining('this auth server was asked to go back')]);
      expect([await record(sid), of(sid, '')]).toEqual([before, []]);
    });

    it.each([[false, ['destination done', 'source retained']], [true, ['destination done']]] as const)(
      'a rebind without its data is one write, under its mark (served from its own script already: %s)', async (sameScript, ends) => {
        const { sid, to, target, leave, copies } = await comingUp({ sameScript });
        const before = await record(sid);
        let asked = 0;
        // Given up on after its answer was lost: nothing of it is there, neither the route nor the version.
        atBind = async () => { asked++; throw new Error('the directory did not answer'); };
        expect((await leave()).status).toBe(500);
        expect([await record(sid), await copies(), of(sid, '')]).toEqual([before, ends, []]);
        // The mark ran out before the bind.
        atBind = async (land) => { asked++; marks.clear(); return land(); };
        expect((await leave()).status).toBe(412);
        expect(await record(sid)).toEqual(before);
        atBind = async (land) => { asked++; return land(); };
        const res = await leave();
        expect(res.status, await res.clone().text()).toBe(200);
        expect([asked, await record(sid)]).toEqual([3, { vertical: target, servingRef: to.ref, versionId: to.versionId }]);
        expect([new Set(await copies()), of(sid, '')]).toEqual([new Set(ends), []]);
      });

    it('a promote names the install whose mark ran out before its bind as one that took too long, and goes on', async () => {
      const { slug, v1, v2 } = await pushed();
      const sid = await scopeOn(slug, v1);
      const real = Date.now;
      let later: { mockRestore(): void } | undefined;
      atBind = async (land) => {
        marks.clear();
        later = vi.spyOn(Date, 'now').mockImplementation(() => real() + UNDER_MARK_MS);
        return land();
      };
      // Ahead until the promote has answered: the refusal reads the clock when its own work gets there, not on a timer.
      const res = await post(`/verticals/${encodeURIComponent(slug)}/channels/prod/promote`, { versionId: v2 }).finally(() => later?.mockRestore());
      await refusedWith(res, sid, /longer than a move may/);
    });
  });

  // The rules are held in `sign-in-move.test.ts`; here, that no path goes past them.
  describe('of an app that keeps sign-in records', () => {
    beforeEach(() => void (alsoBound = [SIGN_IN_BINDING]));
    afterEach(() => {
      alsoBound = [];
      signIn.before = undefined;
      signIn.without.clear();
      signIn.unsealed.clear();
    });

    it.each(PATHS)('%s takes them along', async (_name, make) => {
      const { sid, go } = await make();
      const from = await routed(sid);
      signIn.fill(from, t, sid);
      signIn.run(from, t, 'DELETE FROM site'); // a parent and its child are no two sites here
      const res = await go();
      expect(res.status, await res.clone().text()).toBe(200);
      const to = await routed(sid);
      expect(to).not.toBe(from);
      expect((await signIn.held(to, t, sid)).people).toEqual(['member', 'owner']);
      expect((await signIn.held(from, t, sid)).marks.left).not.toBeNull();
    });

    const cannotAnswer = (from: string) => void signIn.without.set(from, () => new Response('not found', { status: 404 }));
    const cannotHoldStill = (from: string) => void signIn.unsealed.add(from);
    const bindsNone = () => {
      const real = host.admin.versionManifest.bind(host.admin);
      return vi.spyOn(host.admin, 'versionManifest').mockImplementation(async (...args) => {
        const manifest = JSON.parse((await real(...args))!) as { version: string };
        return JSON.stringify(manifest.version === '1.1.0' ? { ...manifest, doClasses: ['ScopeDO'], bindings: [SCOPE_STORE_BINDING] } : manifest);
      });
    };
    const noScript = () => {
      const real = host.admin.getVersion.bind(host.admin);
      return vi.spyOn(host.admin, 'getVersion').mockImplementation(async (...args) => {
        const version = await real(...args);
        return version?.version === '1.0.0' ? { ...version, deploymentRef: null } : version;
      });
    };
    it.each([
      ['whose preview is on a script that cannot hand them over', 'preview', cannotAnswer, 'Push the app again'],
      ["whose preview's child is on such a script", 'child', cannotAnswer, 'Push the app again'],
      ['whose preview is on a script that cannot be held still', 'preview', cannotHoldStill, 'the script it leaves'],
      ["whose preview's child is on such a script", 'child', cannotHoldStill, 'the script it leaves'],
      ['of a version that keeps none', 'preview', bindsNone, 'keeps no sign-in records'],
      ['whose preview has no script on record', 'preview', noScript, 'no record of the script it runs on'],
    ] as const)("an environment's first serve %s uploads and records nothing", async (_what, moving, arrange, why) => {
      const { sid, go } = await environment(moving);
      const from = await routed(sid);
      const spied = arrange(from);
      vi.mocked(fetch).mockClear();
      const res = await go();
      spied?.mockRestore();
      expect([res.status, await res.text()]).toEqual([409, expect.stringContaining(why)]);
      expect(vi.mocked(fetch).mock.calls.filter(([, init]) => init?.method === 'PUT')).toEqual([]);
      expect(await routed(sid)).toBe(from);
      const { vertical } = await record(sid);
      expect((await host.admin.listEnvironments(staff, t, vertical!)).find((e) => e.name === 'staging')!.serving ?? null).toBeNull();
    });

    it('a promote names the install whose move took too long to write them, and moves the next one', async () => {
      const { slug, v1, v2 } = await pushed();
      const installs = [await scopeOn(slug, v1), await scopeOn(slug, v1)];
      const from = await routed(installs[0]!);
      for (const sid of installs) signIn.fill(from, t, sid);
      signIn.run(from, t, 'DELETE FROM site');
      const real = Date.now;
      let slow: string | undefined;
      let reads = 0;
      let later: { mockRestore(): void } | undefined;
      // The first install the promote comes to: its target's second read is the one before the write.
      signIn.before = (ref, op, sid) => {
        if (ref === from || op !== 'read') return;
        slow ??= sid;
        if (sid !== slow || ++reads !== 2) return;
        later = vi.spyOn(Date, 'now').mockImplementation(() => real() + SCOPE_COPY_LEASE_MS);
      };
      // Ahead until the promote has answered, the next install's move included: time still runs, so its lease holds.
      const res = await post(`/verticals/${encodeURIComponent(slug)}/channels/prod/promote`, { versionId: v2 }).finally(() => later?.mockRestore());
      const body = (await res.json()) as { installsNotMoved?: unknown };
      expect([res.status, body.installsNotMoved], JSON.stringify(body)).toEqual([200, [{ scopeId: slow, reason: expect.stringMatching(/longer than a move may/), intact: true }]]);
      const next = installs.find((sid) => sid !== slow)!;
      expect([await routed(slow as ScopeId), await routed(next)]).toEqual([from, stableDeploymentRefFor(slug)]);
      expect((await signIn.held(stableDeploymentRefFor(slug), t, next)).people).toEqual(['member', 'owner']);
    });
  });

  describe.each([...PATHS, ["a bind onto a version's own script, its child", boundChild] as const])('%s', (_name, make) => {
    it.each([
      ['a write before the load', 'beforeLoad', (from: string, sid: ScopeId) => write(from, sid, 'late'), ['first', 'late']],
      ['a write after the load', 'afterLoad', (from: string, sid: ScopeId) => write(from, sid, 'late'), ['first', 'late']],
      ["an operator's restore", 'beforeLoad', (from: string, sid: ScopeId) => {
        stores.set(`${from} ${sid}`, { ids: ['restored'], loadStamp: ulid(), revision: storeOf(from, sid).revision });
      }, ['restored']],
    ] as const)('%s is in the copy that is served', async (_what, when, act, served) => {
      const { sid, go } = await make();
      const from = await routed(sid);
      hooks.scope = sid;
      hooks[when] = once(() => act(from, sid));
      const res = await go();
      expect(res.status, await res.clone().text()).toBe(200);
      const to = await routed(sid);
      expect(to).not.toBe(from);
      expect(storeOf(to, sid).ids).toEqual(served);
    });
  });

  describe.each(PATHS)('%s', (_name, make) => {
    it('a source written to after every copy is refused, serves as it was, and moves once it is quiet', async () => {
      const { sid, go } = await make();
      const from = await routed(sid);
      const before = await record(sid);
      let writes = 0;
      hooks.scope = sid;
      hooks.afterLoad = () => write(from, sid, `w${++writes}`);
      const res = await go();
      const text = await res.text();
      const left = (JSON.parse(text) as { installsNotMoved?: { scopeId: string; reason: string }[] }).installsNotMoved;
      // A promote is served, and names the install it left; every other path is this move alone.
      if (left) expect([res.status < 300 || res.status === 409, left]).toEqual([true, [{ scopeId: sid, reason: expect.stringMatching(/written to while it was being moved.*fewer people work in it/), intact: true }]]);
      else {
        expect(res.status, text).toBe(409);
        expect(text).toMatch(/nothing was moved or bound.*fewer people work in it/);
      }
      expect(writes).toBe(3);
      expect(await record(sid)).toEqual(before);
      expect(storeOf(from, sid).ids).toEqual(['first', 'w1', 'w2', 'w3']);
      // Nothing new is left behind: no rollback point, and both ends named in the ledger as after any move that failed.
      expect((await host.admin.listScopes(staff, { tenantId: t })).filter((s) => s.forkedFrom === sid)).toEqual([]);
      const ledger = await host.admin.listScopeScriptCopies(staff, { tenantId: t, scopeId: sid });
      expect(ledger.filter((c) => c.state !== 'done').map((c) => [c.role, c.state]).sort()).toEqual([['destination', 'retained'], ['source', 'retained']]);
      // Every copy was a move of its own, and one that was replaced is an entry no sweep acts on.
      expect(new Set(ledger.map((c) => c.moveId)).size).toBe(3);
      expect(ledger.filter((c) => c.state === 'done')).toHaveLength(4);

      delete hooks.afterLoad;
      const again = await go();
      expect(again.status, await again.clone().text()).toBe(200);
      const to = await routed(sid);
      expect(to).not.toBe(from);
      expect(storeOf(to, sid).ids).toEqual(['first', 'w1', 'w2', 'w3']);
    });
  });

  it('an install on a version\'s script whose own data is in the serving one gets it back there, through the routes alone', async () => {
    const { slug, v1, v2 } = await pushed();
    const sid = scopeId.parse(ulid());
    const at = `/tenants/${t}/scopes/${sid}`;
    const ok = async (res: Response | Promise<Response>) => { const r = await res; expect(r.status, await r.clone().text()).toBeLessThan(300); return r; };
    await ok(post('/scopes', { tenantId: t, scopeId: sid, vertical: slug }));
    await ok(post(`/verticals/${encodeURIComponent(slug)}/channels/prod/promote`, { versionId: v2 }));
    await ok(post(`${at}/version`, { versionId: v1 }));
    const serving = (await host.admin.verticalServing(staff, slug))!.ref;
    Object.assign(storeOf(serving, sid), { ids: ['mine'], revision: 7 });
    hooks.wiping = () => {};
    await ok(post(`${at}/activate`));
    expect((await post(`${at}/adopt-serving`)).status).toBe(409);

    const read = async (path: string) => (await ok(app.request(`${at}/kept-copy${path}script=${serving}`, { headers }))).json();
    const discard = async () => post(`${at}/kept-copy/resolve`, {
      script: serving, action: 'discard', acknowledge: { discard: true }, expect: ((await read('?')) as { left: { marker: unknown } }).left.marker,
    });
    // The copy may be the only one until its data is where the scope is served from.
    expect((await discard()).status).toBe(409);
    await ok(post(`${at}/restore`, await read('/export?full=true&')));
    await ok(discard());
    await ok(post(`${at}/adopt-serving`));
    expect([await routed(sid), storeOf(serving, sid).ids]).toEqual([serving, ['mine']]);
  });

  describe('adopting an install with no script on record, of an app that serves an earlier major too', () => {
    const OWN = ['mine-1', 'mine-2'];
    /** Active installs with no script on their record; `earlier` is the first major's script, `current` what the app is served from. */
    const world = async (opts: { majors?: 1 | 2; installs?: number; status?: string } = {}) => {
      const { slug, v1, v2, more } = await pushed(['2.0.0', '2.1.0']);
      const app_ = `/verticals/${encodeURIComponent(slug)}`;
      const ok = async (path: string, body?: unknown) => {
        const res = await post(path, body);
        expect(res.status, await res.clone().text()).toBeLessThan(300);
      };
      await ok(`${app_}/channels/prod/promote`, { versionId: v2 });
      const served = async () => (await host.admin.verticalServing(staff, slug))!.ref;
      const earlier = await served();
      const sids = Array.from({ length: opts.installs ?? 1 }, () => scopeId.parse(ulid()));
      for (const sid of sids) {
        await host.provisionScope(staff, { tenantId: t, scopeId: sid, vertical: slug });
        if (opts.status !== 'provisioning') await host.admin.activateScope(staff, t, sid);
        await host.admin.setScopeServingRef(staff, t, sid, null);
      }
      if (opts.majors !== 1) {
        await ok(`${app_}/listing`, { listed: true });
        await ok(`${app_}/channels/prod/promote`, { versionId: more[0]! });
      }
      const [sid] = sids as [ScopeId];
      hooks.scope = sid;
      const fill = (ref: string, of = sid) => void Object.assign(storeOf(ref, of), { ids: [...OWN], revision: 7 });
      return { slug, v1, v2, app_, ok, sids, sid, earlier, current: await served(), next: more[1]!, fill, adopt: () => post(`/tenants/${t}/scopes/${sid}/adopt-serving`) };
    };
    type World = Awaited<ReturnType<typeof world>>;
    const asItWas = async (w: World) => {
      expect(await record(w.sid)).toEqual({ vertical: w.slug, servingRef: null, versionId: null });
      expect(await host.admin.listScopeScriptCopies(staff, { tenantId: t, scopeId: w.sid })).toEqual([]);
    };
    const silent = (script: string) => (ref: string) => { if (ref === script) throw new ControlPlaneError(503, 'app unreachable'); };

    it.each([['the earlier script alone', false], ['each of the two scripts', true]])('is refused while %s has its rows, by name, with nothing written', async (_, both) => {
      const w = await world();
      w.fill(w.earlier);
      if (both) w.fill(w.current);
      const res = await w.adopt();
      const text = await res.text();
      expect(res.status, text).toBe(409);
      expect(text).toContain(both ? `its rows are in '${w.earlier}' and '${w.current}'` : `its rows are in '${w.earlier}'. `);
      expect(text).toContain('Nothing was changed');
      expect(text).not.toContain('kept-copy');
      // The bind it names is open only where one script has all of them.
      expect([text.includes('scope bind'), text.includes('Platform staff have to look')]).toEqual([!both, both]);
      expect([storeOf(w.earlier, w.sid).ids, storeOf(w.current, w.sid).ids]).toEqual([OWN, both ? OWN : []]);
      await asItWas(w);
    });

    it('is refused for rows in a table of the app that is only named as one behind a text index', async () => {
      const w = await world();
      hooks.lookAlike = w.earlier;
      const res = await w.adopt();
      expect([res.status, await res.text()]).toEqual([409, expect.stringContaining(`its rows are in '${w.earlier}'. `)]);
      await asItWas(w);
    });

    it('is refused for rows an earlier script has, also while the serving one cannot say', async () => {
      const w = await world();
      w.fill(w.earlier);
      hooks.listing = silent(w.current);
      const res = await w.adopt();
      expect([res.status, await res.text()]).toEqual([409, expect.stringContaining(`its rows are in '${w.earlier}'. `)]);
      await asItWas(w);
    });

    it('is refused in words while one script cannot say now and another never can', async () => {
      const w = await world();
      hooks.listing = (ref) => { throw ref === w.earlier ? new ControlPlaneError(503, 'not now') : new ControlPlaneError(501, 'not implemented'); };
      const res = await w.adopt();
      expect([res.status, await res.text()]).toEqual([409, expect.stringContaining(`'${w.current}', which app`)]);
      await asItWas(w);
    });

    it.each(['its rows are in the serving script', 'neither has a row of its own', 'the earlier script does not hold it'])('goes through where %s', async (where) => {
      const w = await world();
      if (where.startsWith('its rows')) w.fill(w.current);
      if (where.startsWith('neither')) hooks.platformRows = w.earlier;
      if (where.startsWith('the earlier')) hooks.listing = (ref) => { if (ref === w.earlier) throw new ControlPlaneError(409, scopeNotHeldRefusal(w.sid)); };
      const ids = [...storeOf(w.current, w.sid).ids];
      const res = await w.adopt();
      expect(res.status, await res.clone().text()).toBe(200);
      expect([await routed(w.sid), storeOf(w.current, w.sid).ids]).toEqual([w.current, ids]);
    });

    it.each([['earlier', 503], ['current', 503], ['earlier', 429]] as const)('answers 503 while the %s script cannot say (%i), writes nothing, and may be sent again', async (which, status) => {
      const w = await world();
      hooks.listing = (ref) => { if (ref === w[which]) throw new ControlPlaneError(status, 'not now'); };
      const res = await w.adopt();
      expect([res.status, await res.text()]).toEqual([503, expect.stringMatching(new RegExp(`'${w[which]}'.*could not say.*not now.*Send this again`))]);
      await asItWas(w);
      delete hooks.listing;
      expect((await w.adopt()).status).toBe(200);
    });

    /** As the runtime answers a call of a script it does not find, on a control plane that reads the namespace's list so. */
    const notFound = async (w: World, listNamespaceScripts?: () => Promise<readonly string[]>) => {
      hooks.listing = (ref) => { if (ref === w.earlier) throw new ControlPlaneError(502, 'app is not reachable: Worker not found.'); };
      const plane = createControlPlaneApi({ ...options, ...(listNamespaceScripts ? { listNamespaceScripts } : {}) });
      const res = await plane.request(`/tenants/${t}/scopes/${w.sid}/adopt-serving`, { method: 'POST', headers, body: '{}' });
      await asItWas(w);
      return [res.status, await res.text()];
    };

    it('is refused in words once the list of scripts says that the earlier script is gone', async () => {
      const w = await world();
      expect(await notFound(w, async () => [w.current])).toEqual([409, expect.stringMatching(new RegExp(`'${w.earlier}'.* is gone: .*Nothing was changed`))]);
    });

    it.each<[string, ((w: World) => Promise<readonly string[]>) | undefined]>([
      ['is not there to read', undefined],
      ['cannot be read', async () => { throw new Error('the list did not answer'); }],
      ['is empty', async () => []],
      ['still has it', async (w) => [w.earlier, w.current]],
    ])('answers 503 for an earlier script that is not found while the list of scripts %s', async (_, list) => {
      const w = await world();
      expect(await notFound(w, list && (() => list(w)))).toEqual([503, expect.stringMatching(/could not say.*Send this again/)]);
    });

    it.each([
      ['was built before the question', () => new ControlPlaneError(404, 'app tables failed: 404', undefined, { body: '404 Not Found' }), /was built before it could say/],
      ['has no such read', () => new ControlPlaneError(501, 'not implemented'), /was built before it could say/],
      ['refuses to say', () => new ControlPlaneError(403, 'forbidden'), /does not say/],
      ['resolves to no deployment', () => new ControlPlaneError(404, 'never thrown'), /does not say .*no deployment resolves for it/],
    ])('is refused in words, and not told to send it again, while the earlier script %s', async (_, answer, says) => {
      const w = await world();
      const at = answer();
      hooks.listing = (ref) => { if (ref === w.earlier) throw at; };
      const plane = at.message === 'never thrown'
        ? createControlPlaneApi({ ...options, resolveVerticalRef: async (ref: string) => (ref === w.earlier ? undefined : deployment(ref)) }) : app;
      const res = await plane.request(`/tenants/${t}/scopes/${w.sid}/adopt-serving`, { method: 'POST', headers, body: '{}' });
      const text = await res.text();
      expect([res.status, text]).toEqual([409, expect.stringMatching(says)]);
      expect(text).toMatch(/sending this again does not change that.*Nothing was changed\. Platform staff have to look at it first"/);
      await asItWas(w);
    });

    it.each([
      ['to another script', 'desk-elsewhere', "carried to 'desk-elsewhere'"],
      ["into the scope's facet", 'scope-class:ScopeFacet', "moved into the scope's facet"],
    ])('is refused while the copy in the earlier script was moved %s, naming where', async (_, to, says) => {
      const w = await world();
      hooks.marks = { [w.earlier]: to };
      const res = await w.adopt();
      expect([res.status, await res.text()]).toEqual([409, expect.stringContaining(`the copy in '${w.earlier}' was ${says} and wiped`)]);
      await asItWas(w);
    });

    it('is refused while that copy was moved to a third script, whatever the serving script has', async () => {
      const w = await world();
      hooks.marks = { [w.earlier]: 'desk-elsewhere' };
      w.fill(w.current);
      expect((await w.adopt()).status).toBe(409);
      await asItWas(w);
    });

    it('goes through for an install whose script is on record, whatever an earlier script still has of it', async () => {
      const w = await world();
      const sid = await scopeOn(w.slug, w.v1);
      w.fill(w.earlier, sid);
      const res = await post(`/tenants/${t}/scopes/${sid}/adopt-serving`);
      expect(res.status, await res.clone().text()).toBe(200);
      expect([await routed(sid), storeOf(w.current, sid).ids, storeOf(w.earlier, sid).ids]).toEqual([w.current, ['first'], OWN]);
    });

    it('for the whole app, one refused and one to be tried again are both named, in a 409', async () => {
      const w = await world({ installs: 2 });
      hooks.listing = silent(w.earlier);
      w.fill(w.earlier, w.sids[1]);
      const res = await post(`${w.app_}/adopt-serving`);
      const body = (await res.json()) as { installsNotMoved: { scopeId: string }[] };
      expect([res.status, body.installsNotMoved.map((x) => x.scopeId).sort()]).toEqual([409, [...w.sids].sort()]);
    });

    it('for the whole app, the list of scripts is read once', async () => {
      const w = await world({ installs: 2 });
      const listNamespaceScripts = vi.fn(async () => [w.current]);
      const gone = { ...deployment(w.earlier), listScopeTables: async () => { throw new ControlPlaneError(502, 'app is not reachable: Worker not found.'); } } as unknown as VerticalClient;
      const plane = createControlPlaneApi({ ...options, listNamespaceScripts, resolveVerticalRef: async (ref: string) => (ref === w.earlier ? gone : deployment(ref)) });
      const res = await plane.request(`${w.app_}/adopt-serving`, { method: 'POST', headers, body: '{}' });
      expect([res.status, ((await res.json()) as { installsNotMoved: unknown[] }).installsNotMoved.length, listNamespaceScripts.mock.calls.length]).toEqual([409, 2, 1]);
    });

    it.each([['goes through', 200, true], ['is refused', 409, false]] as const)('%s where that copy was moved to the serving script (%i), its rows there: %s', async (_, status, there) => {
      const w = await world();
      hooks.marks = { [w.earlier]: w.current };
      if (there) w.fill(w.current);
      const res = await w.adopt();
      expect(res.status, await res.clone().text()).toBe(status);
      if (there) expect([await routed(w.sid), storeOf(w.current, w.sid).ids]).toEqual([w.current, OWN]);
      else await asItWas(w);
    });

    it('goes through for an install nobody used: an open owner seat in the earlier script, and no rows anywhere', async () => {
      alsoBound = [SIGN_IN_BINDING];
      try {
        const w = await world();
        signIn.run(w.earlier, t, 'CREATE TABLE IF NOT EXISTS pending_owner (scope_id TEXT PRIMARY KEY, principal TEXT NOT NULL, claim_until INTEGER)');
        signIn.run(w.earlier, t, 'INSERT INTO pending_owner VALUES (?, ?, NULL)', w.sid, 'owner');
        signIn.run(w.earlier, t, 'INSERT INTO owner_of_record VALUES (?, ?)', w.sid, 'owner');
        const res = await w.adopt();
        expect(res.status, await res.clone().text()).toBe(200);
        expect(await routed(w.sid)).toBe(w.current);
      } finally {
        alsoBound = [];
      }
    });

    it.each<[string, string, (w: World, v: string) => Promise<Response>]>([
      ['an install that is up, bound to a version', 'active', (w, v) => post(`/tenants/${t}/scopes/${w.sid}/version`, { versionId: v })],
      ['one still provisioning, bound to a version', 'provisioning', (w, v) => post(`/tenants/${t}/scopes/${w.sid}/version`, { versionId: v })],
      ['an install that is up, rebound within its app', 'active', (w) => post(`/tenants/${t}/scopes/${w.sid}/rebind-vertical`, { vertical: w.slug })],
      ['one still provisioning, rebound within its app', 'provisioning', (w) => post(`/tenants/${t}/scopes/${w.sid}/rebind-vertical`, { vertical: w.slug })],
    ])('no other door leaves those rows behind: %s', async (_, status, go) => {
      const w = await world({ status });
      w.fill(w.earlier);
      for (const v of [w.v1, w.next]) {
        const res = await go(w, v);
        expect([res.status, await res.text()]).toEqual([409, expect.stringContaining(`its rows are in '${w.earlier}'. `)]);
        await asItWas(w);
      }
      expect((await w.adopt()).status).toBe(409);
    });

    it('a bind of one still provisioning, its rows in the serving script alone, is refused as it was before an earlier major counted', async () => {
      const w = await world({ status: 'provisioning' });
      w.fill(w.current);
      const res = await post(`/tenants/${t}/scopes/${w.sid}/version`, { versionId: w.v2 });
      expect([res.status, await res.text()]).toEqual([409, expect.stringContaining('ask them')]);
      await asItWas(w);
    });

    describe('an install still provisioning is asked about before its app is seated', () => {
      /** A provisioning install with no script on record, whose seats are noted as `<script> <scope>`. */
      const coming = async () => {
        const w = await world({ status: 'provisioning' });
        const seats: string[] = [];
        const at = (ref: string) => ({
          ...deployment(ref),
          provisionInstance: async (i: { scopeId: string }) => (seats.push(`${ref} ${i.scopeId}`), { tenantId: t, scopeId: i.scopeId, owner: 'owner' }),
        }) as unknown as VerticalClient;
        return { ...w, seats, at };
      };
      const CASES = [['its rows in the earlier script', 409], ['an earlier script that cannot say', 503]] as const;
      const arrange = (w: World, status: number) => { if (status === 409) w.fill(w.earlier); else hooks.listing = silent(w.earlier); };

      it.each(CASES)('by the install route, with %s: %i, no seat and nothing on record', async (_, status) => {
        const w = await coming();
        arrange(w, status);
        const plane = createControlPlaneApi({ ...options, resolveVerticalRef: async (ref: string) => w.at(ref), resolveVertical: async () => w.at(w.current) });
        const install = (sid: ScopeId) => plane.request(`${w.app_}/instances`, {
          method: 'POST', headers, body: JSON.stringify({ tenantId: t, scopeId: sid, owner: 'owner', slug: 'desk', name: 'Desk' }),
        });
        const res = await install(w.sid);
        expect([res.status, await res.text()]).toEqual([status, expect.stringContaining(`'${w.earlier}'`)]);
        expect(w.seats).toEqual([]);
        await asItWas(w);

        // A new install has its script on record from its insert, so no script is asked about it.
        const fresh = scopeId.parse(ulid());
        await host.provisionScope(staff, { tenantId: t, scopeId: fresh, vertical: w.slug });
        const asked: string[] = [];
        hooks.listing = (ref) => void asked.push(ref);
        const ok = await install(fresh);
        expect(ok.status, await ok.clone().text()).toBe(201);
        expect([asked, w.seats, await routed(fresh)]).toEqual([[], [`${w.current} ${fresh}`], w.current]);
      });

      it('by the install route, also where its app would be seated through a client that is not the serving script', async () => {
        const w = await coming();
        w.fill(w.earlier);
        const elsewhere = { ...w.at(w.current), scriptRef: undefined } as unknown as VerticalClient;
        const plane = createControlPlaneApi({ ...options, verticals: { [w.slug]: elsewhere } });
        const res = await plane.request(`${w.app_}/instances`, {
          method: 'POST', headers, body: JSON.stringify({ tenantId: t, scopeId: w.sid, owner: 'owner', slug: 'desk', name: 'Desk' }),
        });
        expect([res.status, await res.text()]).toEqual([409, expect.stringContaining(`its rows are in '${w.earlier}'`)]);
        expect(w.seats).toEqual([]);
        await asItWas(w);
      });

      it('also where it names its app without the team\'s prefix, and no script is recorded for it', async () => {
        const w = await coming();
        const bare = w.slug.split('/')[1]!;
        const sid = scopeId.parse(ulid());
        await host.provisionScope(staff, { tenantId: t, scopeId: sid, vertical: bare });
        hooks.scope = sid;
        const ask = earlierMajorsQuestion({ admin: host.admin, actor: staff, resolveRef: async (ref) => w.at(ref) });
        const go = async () => adoptServingForProvisioning(host, staff, await host.admin.getScopeRecord(staff, t, sid), { ask });
        expect(await go()).toMatchObject({ id: sid });
        w.fill(w.earlier, sid);
        await expect(go()).rejects.toThrow(`its rows are in '${w.earlier}'`);
        expect(await record(sid)).toEqual({ vertical: bare, servingRef: null, versionId: null });
      });

      it.each(CASES.flatMap(([what, status]) => (['sibling', 'tenant'] as const).map((kind) => [kind, what, status] as const)))(
        'by the drain of a %s, with %s (%i): that intent alone stops, staff can read it, and the next one is done', async (kind, _, status) => {
          const w = await coming();
          arrange(w, status);
          const parent = scopeId.parse(ulid());
          await host.provisionScope(staff, { tenantId: t, scopeId: parent, vertical: w.slug });
          await host.admin.activateScope(staff, t, parent);
          const owner = ulid();
          const named = (sid: ScopeId) => (kind === 'sibling'
            ? { kind: 'provision-sibling', payload: { slug: `s-${sid.toLowerCase()}`, name: 'Second', owner }, result: { scopeId: sid } }
            : { kind: 'provision-tenant', result: null, payload: {
              tenant: { id: ulid(), slug: `t-${sid.toLowerCase()}`, name: 'Customer' }, entitlements: [],
              instance: { vertical: w.slug, scopeId: sid, owner, slug: 'main', name: 'Main' },
            } });
          const intent = (sid: ScopeId) => ({ id: ulid(), status: 'pending', attempts: 0, requestedAt: new Date().toISOString(), settledAt: null, lastError: null, ...named(sid) });
          const stuck = scopeId.parse(ulid());
          const first = intent(stuck);
          const next = scopeId.parse(ulid());
          const second = intent(next);
          hooks.scope = stuck;
          // The first one's row is from before its script was recorded.
          const tenant = kind === 'sibling' ? t : tenantId.parse((first.payload as unknown as { tenant: { id: string } }).tenant.id);
          if (kind === 'tenant') {
            const { id, slug, name } = (first.payload as unknown as { tenant: { id: string; slug: string; name: string } }).tenant;
            await host.admin.createTenant(staff, { id: tenantId.parse(id), slug, name, provisionedByTenant: t });
            await host.admin.registerVertical(staff, { slug: 'manager', name: 'Manager', source: 'builtin', entitlements: [] });
            await host.admin.setVerticalTenantProvisioner(staff, 'manager', true);
          }
          const row = (sid: ScopeId) => host.provisionScope(staff, {
            tenantId: tenant, scopeId: sid, vertical: w.slug, slug: kind === 'sibling' ? `s-${sid.toLowerCase()}` : 'main', name: kind === 'sibling' ? 'Second' : 'Main',
          });
          await row(stuck);
          if (kind === 'sibling') await row(next);
          await host.admin.setScopeServingRef(staff, tenant, stuck, null);
          if (status === 409) w.fill(w.earlier, stuck);

          const settled = new Map<string, { status: string; lastError: string | null }>();
          const failures: unknown[] = [];
          const deps = {
            host, actor: staff, resolveVerticalForScope: async (s: { servingRef?: string | null }) => w.at(s.servingRef ?? w.current),
            askEarlierMajors: earlierMajorsQuestion({ admin: host.admin, actor: staff, resolveRef: async (ref) => w.at(ref) }),
          };
          const drain = () => drainScopePlatformRequests(
            {
              listPlatformRequests: async () => [first, second].filter((r) => (settled.get(r.id)?.status ?? 'pending') === 'pending'),
              settlePlatformRequest: async (_t: string, _s: string, id: string, to: never) => void settled.set(id, to),
            } as never,
            { tenantId: t, scopeId: parent, vertical: kind === 'sibling' ? w.slug : 'manager', scope: { kind: 'app', forkedFrom: null }, lifecycle: { scope: 'active', tenant: 'active' } } as never,
            { 'provision-sibling': provisionSiblingHandler(deps as never), 'provision-tenant': provisionTenantHandler(deps as never) },
            { recordFailure: (f: never) => void failures.push(f) } as never,
          );
          await drain();
          expect([settled.get(first.id)?.status, settled.get(second.id)?.status]).toEqual([status === 409 ? 'failed' : 'pending', 'done']);
          expect(w.seats.filter((s) => s.endsWith(stuck))).toEqual([]);
          const kept = await host.admin.getScopeRecord(staff, tenant, stuck);
          expect([kept?.status, kept?.servingRef ?? null]).toEqual(['provisioning', null]);
          if (status === 409) expect(failures).toEqual([expect.objectContaining({ stage: 'terminal', detail: expect.stringContaining(`its rows are in '${w.earlier}'`) })]);
          else {
            expect(settled.get(first.id)?.lastError).toEqual(expect.stringMatching(kind === 'sibling' ? /could not say/ : /did not complete while provisioning its scope/));
            delete hooks.listing;
            await drain();
            expect(settled.get(first.id)?.status).toBe('done');
          }
        });
    });

    describe('the door its refusal names: a bind to the version the earlier script serves', () => {
      const bind = (sid: ScopeId, versionId: string) => post(`/tenants/${t}/scopes/${sid}/version`, { versionId });

      it.each(['provisioning', 'active'])('puts an install that is %s on record there, and it is up with its rows', async (status) => {
        const w = await world({ status });
        w.fill(w.earlier);
        // Every door to the newest script is closed, and says which one is open.
        for (const res of [await w.adopt(), await bind(w.sid, w.next)]) {
          const text = await res.text();
          expect(res.status, text).toBe(409);
          expect(text).toContain(`substrat scope bind ${w.sid} --version ${w.v2}`);
          expect(text.includes('delete the install')).toBe(status === 'provisioning');
        }
        await asItWas(w);

        const res = await bind(w.sid, w.v2);
        expect(res.status, await res.clone().text()).toBe(200);
        if (status === 'provisioning') {
          const up = await post(`/tenants/${t}/scopes/${w.sid}/activate`);
          expect(up.status, await up.clone().text()).toBeLessThan(300);
        }
        expect(await host.admin.getScopeRecord(staff, t, w.sid)).toMatchObject({ status: 'active', servingRef: w.earlier, verticalVersionId: w.v2 });
        expect([await routed(w.sid), storeOf(w.earlier, w.sid).ids, storeOf(w.current, w.sid).ids]).toEqual([w.earlier, OWN, []]);
      });

      it.each([
        ['each of the two scripts has rows', (w: World) => { w.fill(w.earlier); w.fill(w.current); }, 409],
        ['the serving script alone has them', (w: World) => w.fill(w.current), 409],
        ['the serving script cannot say', (w: World) => { w.fill(w.earlier); hooks.listing = silent(w.current); }, 503],
      ] as const)('is closed while %s', async (_, arrange, status) => {
        const w = await world({ status: 'provisioning' });
        arrange(w);
        expect((await bind(w.sid, w.v2)).status).toBe(status);
        await asItWas(w);
      });

      it.each(['parent', 'child'])('is closed where it would part a %s from its family', async (role) => {
        const w = await world({ status: 'active' });
        const other = scopeId.parse(ulid());
        if (role === 'parent') {
          await host.provisionScope(staff, { tenantId: t, scopeId: other, vertical: w.slug, scopeType: 'record', parentScopeId: w.sid });
          await besideParent(host, staff, t, other);
          await host.admin.activateScope(staff, t, other);
          await host.admin.setScopeServingRef(staff, t, other, w.current, { family: await familyNow(host, staff, t, other) });
        }
        const one = role === 'parent' ? w.sid : other;
        if (role === 'child') {
          await host.provisionScope(staff, { tenantId: t, scopeId: one, vertical: w.slug, scopeType: 'record', parentScopeId: w.sid });
          await besideParent(host, staff, t, one);
          await host.admin.activateScope(staff, t, one);
          await host.admin.setScopeServingRef(staff, t, one, null, { family: await familyNow(host, staff, t, one) });
          hooks.scope = one;
        }
        w.fill(w.earlier, one);
        const res = await bind(one, w.v2);
        expect([res.status, await res.text()]).toEqual([409, expect.stringContaining(role === 'parent' ? `its child scopes along (1, the first ${other})` : `its parent ${w.sid} is not on that script`)]);
        expect(await record(one)).toEqual({ vertical: w.slug, servingRef: null, versionId: null });
      });

      it('is closed for an install in use while people sign in by records the serving script alone has', async () => {
        const w = await world({ status: 'active' });
        w.fill(w.earlier);
        signIn.fill(w.current, t, w.sid);
        const res = await bind(w.sid, w.v2);
        expect([res.status, await res.text()]).toEqual([409, expect.stringContaining(`2 logins of it are in '${w.current}' alone`)]);
        await asItWas(w);
        signIn.before = (ref, op) => { if (ref === w.current && op === 'read') throw new ControlPlaneError(503, 'not now'); };
        const soon = await bind(w.sid, w.v2);
        expect([soon.status, await soon.text()]).toEqual([503, expect.stringContaining('Send this again')]);
        signIn.before = undefined;
        // A script that checks no signature answers the same each time.
        signIn.without.set(w.current, () => Response.json({ status: 403, detail: 'not signed', reason: 'not-signed' }, { status: 403, headers: { 'content-type': 'application/problem+json' } }));
        const never = await bind(w.sid, w.v2);
        const said = await never.text();
        expect([never.status, said]).toEqual([409, expect.stringContaining('Platform staff have to look at it first')]);
        expect(said).not.toContain('Send this again');
        signIn.without.delete(w.current);
        await asItWas(w);
        // The same people in both: nobody is left behind.
        signIn.fill(w.earlier, t, w.sid);
        expect((await bind(w.sid, w.v2)).status).toBe(200);
        expect(await routed(w.sid)).toBe(w.earlier);
      });

      it('is open while the serving script holds only the mark of a copy whose data went there', async () => {
        const w = await world({ status: 'provisioning' });
        w.fill(w.earlier);
        hooks.marks = { [w.current]: w.earlier };
        expect((await bind(w.sid, w.v2)).status).toBe(200);
        expect(await routed(w.sid)).toBe(w.earlier);
      });

      it('records the version alone where no script has rows, as before', async () => {
        const w = await world({ status: 'provisioning' });
        expect((await bind(w.sid, w.v2)).status).toBe(200);
        expect(await record(w.sid)).toEqual({ vertical: w.slug, servingRef: null, versionId: w.v2 });
      });

      it('records nothing when rows came into the serving script before its write', async () => {
        const w = await world({ status: 'active' });
        w.fill(w.earlier);
        let looks = 0;
        hooks.listing = (ref) => { if (ref === w.current && ++looks === 2) w.fill(w.current); };
        expect((await bind(w.sid, w.v2)).status).toBe(409);
        expect(looks).toBe(2);
        await asItWas(w);
      });
    });

    it.each([['has its rows in the earlier script', 409], ['has a script that cannot say', 503]] as const)('for the whole app, one that %s is named and the others are adopted', async (_, status) => {
      const w = await world({ installs: 3 });
      if (status === 409) w.fill(w.earlier);
      else hooks.listing = silent(w.earlier);
      const res = await post(`${w.app_}/adopt-serving`);
      const body = (await res.json()) as { adopted: string[] };
      expect([res.status, body]).toMatchObject([status, { installsNotMoved: [{ scopeId: w.sid, reason: expect.stringContaining('no record of the script it runs on'), intact: true }] }]);
      expect([...body.adopted].sort()).toEqual(w.sids.slice(1).sort());
      await asItWas(w);
    });

    it.each([['has its rows in the earlier script', 409], ['has a script that cannot say', 503]] as const)("a promote lands, names the one that %s, and staff have a row of it", async (_, status) => {
      const w = await world({ installs: 2 });
      await w.ok(`${w.app_}/listing`, { listed: false });
      if (status === 409) w.fill(w.earlier);
      else hooks.listing = silent(w.earlier);
      const res = await post(`${w.app_}/channels/prod/promote`, { versionId: w.next });
      expect([res.status, await res.json()]).toMatchObject([200, { installsNotMoved: [{ scopeId: w.sid, reason: expect.stringContaining('no record of the script it runs on'), intact: true }] }]);
      expect(await routed(w.sids[1]!)).toBe(w.current);
      expect((await host.admin.listOpsFailures(staff, { scopeId: w.sid, limit: 10 })).map((f) => [f.stage, f.status])).toEqual([['adopt-skipped', status]]);
      await asItWas(w);
    });

    it('waits for a script that cannot say out of what the installs of one call may wait together', async () => {
      const w = await world();
      const hurried = createControlPlaneApi({ ...options, provisionRetryDelaysMs: [600_000], moveWaitsCapMs: 5 });
      let asked = 0;
      hooks.listing = (ref) => { if (ref === w.earlier) asked++; silent(w.earlier)(ref); };
      const res = await hurried.request(`${w.app_}/adopt-serving`, { method: 'POST', headers, body: '{}' });
      expect([res.status, asked]).toEqual([503, 2]);
    });

    it('asks no store of an app with one major', async () => {
      const w = await world({ majors: 1 });
      w.fill(w.current);
      const asked: string[] = [];
      hooks.listing = (ref) => void asked.push(ref);
      expect((await w.adopt()).status).toBe(200);
      expect(asked).toEqual([]);
      expect([await routed(w.sid), storeOf(w.current, w.sid).ids]).toEqual([w.current, OWN]);
    });
  });
});

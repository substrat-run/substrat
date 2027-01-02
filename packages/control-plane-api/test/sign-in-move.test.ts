import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { SqliteScopeHost } from '@substrat-run/adapter-sqlite';
import { CARRIED_AWAY_KEY, SCOPE_COPY_LEASE_MS, previewScopeSlug, ulid, type LoadMarker } from '@substrat-run/kernel';
import { platformActorId, scopeId, tenantId, type ScopeDumpTable, type ScopeId } from '@substrat-run/contracts';
import {
  ControlPlaneError, DEV_ACTOR_HEADER, UNSAFE_devPlatformActorAuth, createControlPlaneApi, STALE_ROUTE_MS, retryScopeScriptCopies, sweepScopeScriptCopies, type VerticalClient,
} from '../src/index.js';
import { UNDER_MARK_MS } from '../src/sign-in-record.js';
import { AUDITED_CALL_DEADLINE_MS } from '../src/vertical-client.js';
import { MOVE_SEAL_TIMES } from '../src/scope-move-seal.js';
import { closeThrowaway } from './helpers/close-throwaway.js';
import { SIGN_IN_BINDING, SignInStores } from './helpers/sign-in-stores.js';
import { SCOPE_STORE_BINDING, heldVersion } from './held-manifest.js';
import { NO_SERVICE_ACCOUNTS } from './no-service-accounts.js';

/**
 * A move takes the scope's sign-in records along (`sign-in-move.ts`): what is written to them before the last
 * look is in the copy that is served, what cannot be moved is refused with nothing copied, rows that may be the
 * only copy are never written over, and the old copy goes only when both its stores are as the move read them.
 *
 * Every mover of a serving script shares one function, held here by adopt-serving; that each of them takes the
 * records along is in `move-source-changed.test.ts`. A bind onto a version's own script is the other mover.
 */
describe('a scope whose app keeps sign-in records, moved to another script', () => {
  const staff = platformActorId.parse(ulid());
  const headers = { [DEV_ACTOR_HEADER]: staff, 'content-type': 'application/json' };
  const t = tenantId.parse(ulid());
  const signIn = new SignInStores();

  interface Store { ids: string[]; loadStamp: string | null; revision: number; gone?: boolean }
  const stores = new Map<string, Store>();
  const storeOf = (ref: string, sid: string): Store => {
    const key = `${ref} ${sid}`;
    if (!stores.has(key)) stores.set(key, { ids: [], loadStamp: null, revision: 0 });
    return stores.get(key)!;
  };
  const markerOf = (ref: string, sid: string) => {
    const { loadStamp, revision, gone } = storeOf(ref, sid);
    return { loadStamp, revision: String(revision), ...(gone ? { gone } : {}) };
  };
  const kept = new Set<string>();
  /** Scripts that cannot remove a copy under a fence, so that it stays where a scope left it. */
  const unfenced = new Set<string>();
  /** Scripts the dispatch does not find: the runtime's own words for one, whatever is asked, by what puts them on the wire. */
  const removed = new Map<string, string>();
  const tables = (ids: string[]): ScopeDumpTable[] => [{ name: 'books', ddl: 'CREATE TABLE books (id TEXT PRIMARY KEY)', columns: ['id'], rows: ids.map((id) => [id]) }];
  const hooks: { loaded?: (ref: string) => void; seat?: string; wipe?: (ref: string, notAfter?: string) => void; seal?: (ref: string, act: string) => void; sealed?: (ref: string, act: string) => unknown } = {};
  const deployment = (ref: string): VerticalClient => {
    const client = deployed(ref);
    const words = removed.get(ref);
    if (words === undefined) return client;
    const none = async () => { throw new ControlPlaneError(502, words); };
    return Object.fromEntries(Object.entries(client).map(([key, of]) => [key, typeof of === 'function' ? none : of])) as unknown as VerticalClient;
  };
  const deployed = (ref: string): VerticalClient =>
    ({
      ...NO_SERVICE_ACCOUNTS,
      ...signIn.of(ref),
      moveSeal: async (sid: string, call: Parameters<VerticalClient['moveSeal']>[1]) => {
        hooks.seal?.(ref, call.act);
        const said = await signIn.sealsOf(ref, () => (markerOf(ref, sid))).moveSeal(sid, call);
        await hooks.sealed?.(ref, call.act);
        return said;
      },
      scriptRef: ref,
      exportScope: async (sid: string) => tables(storeOf(ref, sid).ids),
      exportScopeStamped: async (sid: string) => {
        const { ids, loadStamp, revision } = storeOf(ref, sid);
        return { tables: tables(ids), loadStamp, revision: String(revision) };
      },
      databaseSize: async () => 1024,
      listScopeTables: async (sid: string) => [{ name: 'books', rowCount: storeOf(ref, sid).ids.length, system: false }],
      loadMarker: async (sid: string) => signIn.marked(ref, sid, markerOf(ref, sid)),
      restoreScope: async (_t: string, sid: string, dump: ScopeDumpTable[], opts?: { loadStamp?: string; awaits?: string; expect?: { loadStamp: string | null; revision: string | null } }) => {
        const at = storeOf(ref, sid);
        if (opts?.expect && (opts.expect.loadStamp !== at.loadStamp || opts.expect.revision !== String(at.revision))) throw new ControlPlaneError(412, 'the store changed since it was read');
        stores.set(`${ref} ${sid}`, { ids: dump[0]!.rows.map((r) => String(r[0])), loadStamp: opts?.loadStamp ?? null, revision: storeOf(ref, sid).revision + 1 });
        signIn.loaded(ref, sid, opts);
        hooks.loaded?.(ref);
        return { tables: dump.length };
      },
      wipeCarriedCopy: async (input: { scopeId: string; expectLoadStamp: string | null; expectRevision?: string | null; protectIfChanged?: boolean; notAfter?: string }) => {
        hooks.wipe?.(ref, input.notAfter);
        if (unfenced.has(ref)) return 'unfenced';
        const now = storeOf(ref, input.scopeId);
        if (now.loadStamp !== input.expectLoadStamp || (input.expectRevision !== undefined && String(now.revision) !== input.expectRevision)) {
          if (input.protectIfChanged) kept.add(`${ref} ${input.scopeId}`);
          return { wiped: false };
        }
        stores.set(`${ref} ${input.scopeId}`, { ids: [], loadStamp: ulid(), revision: now.revision + 1, gone: true });
        return { wiped: true };
      },
      readTombstoneTable: async (sid: string) => ({ table: '_substrat_meta', columns: ['key', 'value'], rows: storeOf(ref, sid).gone ? [[CARRIED_AWAY_KEY, 'x']] : [] }),
      keptCopy: async (sid: string) => (kept.has(`${ref} ${sid}`) ? { carriedTo: 'elsewhere', keptAt: '2026-10-03T00:00:00.000Z', revision: String(storeOf(ref, sid).revision) } : null),
      discardKeptCopy: async ({ scopeId: sid }: { scopeId: string }) => {
        kept.delete(`${ref} ${sid}`);
        stores.set(`${ref} ${sid}`, { ids: [], loadStamp: ulid(), revision: 0, gone: true });
        return { discarded: true };
      },
      ownerSeat: async () => ({ state: hooks.seat ?? 'claimed' }),
      reconcileInstance: async () => ({ owner: null }),
      redactSubject: async () => ({ redactedEvents: 0 }),
      deleteScope: async ({ scopeId: sid }: { scopeId: string }) => void stores.delete(`${ref} ${sid}`),
    }) as unknown as VerticalClient;

  let dir: string;
  let host: SqliteScopeHost;
  let options: Parameters<typeof createControlPlaneApi>[0];
  /** A bind that gives no answer is waited for until its time is up, so a test of one shortens that (`flipMs`). */
  const times = { ...MOVE_SEAL_TIMES };
  let app: ReturnType<typeof createControlPlaneApi>;
  const refs = new Map<string, string>();
  const post = async (path: string, body: unknown = {}) => {
    const res = await app.request(path, { method: 'POST', headers, body: JSON.stringify(body) });
    return { status: res.status, body: (await res.json()) as Record<string, any> };
  };

  let n = 0;
  interface App { slug: string; version: (label: string, binds?: object[]) => Promise<string>; ref: (id: string) => string }
  /** An app of the team's own. A version keeps sign-in records unless it is published with other bindings. */
  const newApp = async (): Promise<App> => {
    const slug = `desk-${++n}`;
    await host.admin.registerVertical(staff, { slug, name: slug, source: 'cli', ownerTenant: t });
    return {
      slug,
      ref: (id) => refs.get(id)!,
      version: async (label, binds = [SIGN_IN_BINDING]) => {
        const id = ulid();
        refs.set(id, `${slug}-${id.toLowerCase()}`);
        await host.admin.publishVersion(staff, await heldVersion({
          id, verticalSlug: slug, version: label, manifestDigest: `m-${label}`, permissionDigest: 'p', migrationDigest: 'g', deploymentRef: refs.get(id)!,
          manifestJson: JSON.stringify({ doClasses: ['ScopeDO'], bindings: [SCOPE_STORE_BINDING, ...binds] }),
        }));
        return id;
      },
    };
  };
  const serve = (slug: string, versionId: string) =>
    host.admin.setVerticalServing(staff, slug, { ref: `${slug}-serving`, versionId, doClasses: ['ScopeDO', 'IdentityDO'], migrationTag: 't1' });
  /** An install on a version's own script, with its data and, unless told otherwise, its sign-in records there. */
  const installOn = async (of: App, versionId: string, opts: { fill?: boolean; also?: string } = {}): Promise<ScopeId> => {
    const sid = scopeId.parse(ulid());
    await host.provisionScope(staff, { tenantId: t, scopeId: sid, vertical: of.slug });
    await host.admin.activateScope(staff, t, sid);
    await host.admin.bindScopeVersion(staff, t, sid, versionId);
    await host.admin.setScopeServingRef(staff, t, sid, null);
    Object.assign(storeOf(of.ref(versionId), sid), { ids: ['first'], loadStamp: ulid() });
    if (opts.fill !== false) signIn.fill(of.ref(versionId), t, sid);
    if (opts.also) signIn.run(of.ref(versionId), t, 'INSERT INTO identity VALUES (?, ?, ?)', sid, 'sub|also', opts.also);
    return sid;
  };
  const routed = async (sid: ScopeId) => {
    const s = (await host.admin.getScopeRecord(staff, t, sid))!;
    return s.servingRef ?? refs.get(s.verticalVersionId!)!;
  };
  const ledger = async (sid: ScopeId) =>
    (await host.admin.listScopeScriptCopies(staff, { tenantId: t, scopeId: sid })).map((c) => [c.scriptRef, c.role, c.state]);
  const rowsFor = async (sid: ScopeId) => (await host.admin.listOpsFailures(staff, { limit: 200 })).filter((f) => f.scopeId === sid && f.stage?.startsWith('sign-in'));
  const bind = (sid: ScopeId, versionId: string) => post(`/tenants/${t}/scopes/${sid}/version`, { versionId });
  /** At a time when no request comes by an earlier route any more, unless told another. */
  const sweep = (sid: ScopeId, now = new Date(Date.now() + SCOPE_COPY_LEASE_MS + STALE_ROUTE_MS)) =>
    sweepScopeScriptCopies({ admin: host.admin, actor: staff, resolveRef: async (ref) => deployment(ref) }, { tenantId: t, scopeId: sid, now });

  interface Move { of: App; sid: ScopeId; from: string; to: string; go: () => Promise<{ status: number; body: Record<string, any> }> }
  type Making = { fill?: boolean; also?: string; first?: object[]; next?: object[] };
  const adopt = async (making: Making = {}): Promise<Move> => {
    const of = await newApp();
    const [v1, v2] = [await of.version('1.0.0', making.first), await of.version('1.1.0', making.next)];
    const sid = await installOn(of, v1, making);
    await serve(of.slug, v2);
    return { of, sid, from: of.ref(v1), to: `${of.slug}-serving`, go: () => post(`/tenants/${t}/scopes/${sid}/adopt-serving`) };
  };
  const carry = async (making: Making = {}): Promise<Move> => {
    const of = await newApp();
    const [v1, v2] = [await of.version('1.0.0', making.first), await of.version('1.1.0', making.next)];
    const sid = await installOn(of, v1, making);
    return { of, sid, from: of.ref(v1), to: of.ref(v2), go: () => bind(sid, v2) };
  };
  const TWO = [['a move onto a serving script', adopt], ["a bind onto a version's own script", carry]] as const;
  /** Runs `act` once, after the last look and before the bind lands. */
  const beforeBind = (sid: ScopeId, act: () => unknown) => {
    const real = host.admin.bindScopeVersion.bind(host.admin);
    let done = false;
    return vi.spyOn(host.admin, 'bindScopeVersion').mockImplementation(async (...args) => {
      if (args[2] === sid && !done) {
        done = true;
        await act();
      }
      return real(...args);
    });
  };

  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), 'cp-sign-in-move-'));
    host = new SqliteScopeHost({ dir });
    options = {
      host,
      authenticate: UNSAFE_devPlatformActorAuth(),
      provisionRetryDelaysMs: [1],
      moveRetryWaitsMs: [1, 1],
      moveSealTimes: times,
      resolveVerticalRef: async (ref: string) => deployment(ref),
      resolveVerticalVersion: async (_slug: string, versionId: string) => deployment(refs.get(versionId)!),
    };
    app = createControlPlaneApi(options);
    await host.admin.createTenant(staff, { id: t, slug: 'acme', name: 'Acme' });
  });
  afterEach(() => {
    vi.restoreAllMocks();
    Object.assign(times, MOVE_SEAL_TIMES);
    delete hooks.loaded;
    delete hooks.wipe;
    delete hooks.seat;
    delete hooks.seal;
    delete hooks.sealed;
    vi.useRealTimers();
    signIn.before = undefined;
    signIn.after = undefined;
    signIn.unsealed.clear();
    signIn.without.clear();
    removed.clear();
  });
  afterAll(async () => {
    await closeThrowaway(host, dir);
  });

  describe.each(TWO)('%s', (_name, make) => {
    it('takes them along with what was written to them before the last look, and tells nobody', async () => {
      const { sid, from, to, go } = await make();
      let loads = 0;
      hooks.loaded = () => {
        if (++loads > 1) return;
        signIn.set(from, t, sid, 'GREETING', 'changed');
        signIn.run(from, t, "DELETE FROM identity WHERE principal = 'member'");
        signIn.run(from, t, "INSERT INTO ended_session VALUES ('sid', 's1', 'i', '2026-01-02', '2026-01-02')");
      };
      const res = await go();
      expect([res.status, res.body.settingsLeftOut], JSON.stringify(res.body)).toEqual([200, undefined]);
      expect(await routed(sid)).toBe(to);
      expect(await signIn.held(to, t, sid)).toMatchObject({ people: ['owner'], settings: { GREETING: 'changed', 'substrat:auth': expect.any(String) }, marks: { left: null } });
      // The old copy says that it left with this move, until a sweep takes it.
      const { marks: { arrived } } = await signIn.held(to, t, sid);
      expect((await signIn.held(from, t, sid)).marks.left).toEqual(arrived);
      expect(signIn.run(to, t, 'SELECT value FROM ended_session')).toEqual([{ value: 's1' }]);
      // The key that signs its cookies is a script's own.
      expect(signIn.run(to, t, 'SELECT value FROM config')).toEqual([{ value: `secret of ${to}` }]);
      expect(await rowsFor(sid)).toEqual([]);
    });

    it('is looked at again when they changed after it was copied and its data did not', async () => {
      const { sid, from, to, go } = await make();
      let done = false;
      signIn.before = (ref, op) => {
        if (ref !== from || op !== 'look' || done) return;
        done = true;
        signIn.set(from, t, sid, 'GREETING', 'late');
      };
      expect((await go()).status).toBe(200);
      expect((await signIn.held(to, t, sid)).settings['GREETING']).toBe('late');
      expect(await rowsFor(sid)).toEqual([]);
      const entries = await ledger(sid);
      expect(entries.map(([, , state]) => state)).not.toContain('pending');
      expect(entries.filter(([ref]) => ref === to).map(([, , state]) => state)).toEqual(['done', 'done']);
    });

    it('is refused when they change after every copy, and leaves none of them there', async () => {
      const { sid, from, to, go } = await make();
      let writes = 0;
      signIn.before = (ref, op) => { if (ref === from && op === 'look') signIn.set(from, t, sid, 'GREETING', `w${++writes}`); };
      const res = await go();
      expect([res.status, writes]).toEqual([409, 3]);
      expect(await routed(sid)).toBe(from);
      expect(await signIn.held(to, t, sid)).toEqual({ people: [], settings: {}, marks: { arrived: null, left: null } });
      signIn.before = undefined;
      expect((await go()).status).toBe(200);
      expect((await signIn.held(to, t, sid)).settings['GREETING']).toBe('w3');
    });

    it('whose bind is refused leaves none of them there, and is made when it is asked for again', async () => {
      const { sid, from, to, go } = await make();
      times.flipMs = 300;
      const refused = vi.spyOn(host.admin, 'bindScopeVersion').mockRejectedValueOnce(new Error('the directory did not answer'));
      expect((await go()).status).toBe(500);
      refused.mockRestore();
      expect(await routed(sid)).toBe(from);
      expect((await signIn.held(to, t, sid)).people).toEqual([]);
      expect((await go()).status).toBe(200);
      expect((await signIn.held(to, t, sid)).people).toEqual(['member', 'owner']);
    });

    it('whose bind gave no answer and lands while it is waited for keeps them where the scope runs', async () => {
      const { sid, from, to, go } = await make();
      times.flipMs = 300;
      const real = host.admin.bindScopeVersion.bind(host.admin);
      let landed: Promise<unknown> | undefined;
      // The route and the ledger may be two objects' to write: this one lands although the ledger has settled its move.
      vi.spyOn(host.admin, 'bindScopeVersion').mockImplementationOnce(async (actor, tenant, scope, version, { confirmMove: _, ...opts } = {}) => {
        landed = new Promise((resolve) => setTimeout(resolve, 100)).then(() => real(actor, tenant, scope, version, opts));
        throw new Error('the directory did not answer');
      });
      expect((await go()).status).toBe(500);
      await landed!;
      expect([await routed(sid), (await signIn.held(to, t, sid)).people]).toEqual([to, ['member', 'owner']]);
      expect(await deployment(from).moveSeal(sid, { act: 'open', moveId: null })).toMatchObject({ left: expect.any(String) });
    });

    it('whose write of them lost its answer leaves none of them there', async () => {
      const { sid, from, to, go } = await make();
      signIn.after = (ref, op) => { if (ref === to && op === 'replace') throw new ControlPlaneError(503, 'app unreachable'); };
      expect((await go()).status).toBe(503);
      expect([await routed(sid), (await signIn.held(to, t, sid)).people]).toEqual([from, []]);
      expect((await ledger(sid)).map(([, , state]) => state)).not.toContain('pending');
      signIn.after = undefined;
      expect((await go()).status).toBe(200);
      expect((await signIn.held(to, t, sid)).people).toEqual(['member', 'owner']);
    });

    it('that could not take them back is made over them the next time', async () => {
      const { sid, to, go } = await make();
      signIn.before = (ref, op) => { if (ref === to && op === 'clear') throw new ControlPlaneError(503, 'app unreachable'); };
      times.flipMs = 300;
      const refused = vi.spyOn(host.admin, 'bindScopeVersion').mockRejectedValueOnce(new Error('the directory did not answer'));
      expect((await go()).status).toBe(500);
      refused.mockRestore();
      // Something was written there since: a provision, by an install tried again.
      signIn.set(to, t, sid, 'GREETING', 'theirs');
      signIn.before = undefined;
      expect(await rowsFor(sid)).toEqual([expect.objectContaining({ stage: 'sign-in-copy-left', tenantId: null })]);
      expect((await go()).status).toBe(200);
      expect((await signIn.held(to, t, sid)).settings['GREETING']).toBe('hello');
    });

    it('brings along what changed between the last look and the bind, and the old copy still goes whole', async () => {
      const { sid, from, to, go } = await make();
      beforeBind(sid, () => {
        signIn.run(from, t, 'INSERT INTO identity VALUES (?, ?, ?)', sid, 'sub|late', 'late');
        signIn.run(from, t, "DELETE FROM identity WHERE principal = 'member'");
        signIn.run(from, t, "INSERT INTO ended_session VALUES ('sid', 's2', 'i', '2026-01-02', '2026-01-02')");
      });
      expect((await go()).status).toBe(200);
      expect((await signIn.held(to, t, sid)).people).toEqual(['late', 'owner']);
      expect(signIn.run(to, t, 'SELECT value FROM ended_session')).toEqual([{ value: 's2' }]);
      await sweep(sid);
      expect((await signIn.held(from, t, sid)).people).toEqual([]);
      expect((await ledger(sid)).map(([, , state]) => state)).toEqual(['done', 'done']);
      expect(await rowsFor(sid)).toEqual([]);
    });

    it('sends once more what only takes access away, and tells staff once, when the script it goes to changed as well', async () => {
      const { sid, from, to, go } = await make();
      beforeBind(sid, () => {
        signIn.set(to, t, sid, 'THEIRS', 'x');
        signIn.run(from, t, 'INSERT INTO person_erased VALUES (?, ?)', sid, 'member');
        signIn.run(from, t, "INSERT INTO ended_session VALUES ('sid', 's2', 'i', '2026-01-02', '2026-01-02')");
        signIn.set(from, t, sid, 'GREETING', 'too late');
      });
      expect((await go()).status).toBe(200);
      expect(await signIn.held(to, t, sid)).toMatchObject({ people: ['owner'], settings: { GREETING: 'hello' } });
      expect(signIn.run(to, t, 'SELECT value FROM ended_session')).toEqual([{ value: 's2' }]);
      const rows = await rowsFor(sid);
      expect(rows).toEqual([expect.objectContaining({ operation: 'scope.carry', stage: 'sign-in-changed', tenantId: null })]);
      expect(rows[0]!.message).not.toMatch(/member|too late|GREETING/);
    });

    it('that cannot read them again after the bind is made, and staff are told', async () => {
      const { sid, from, to, go } = await make();
      beforeBind(sid, () => { signIn.before = (ref) => { if (ref === from) throw new ControlPlaneError(503, 'app unreachable'); }; });
      expect((await go()).status).toBe(200);
      expect(await routed(sid)).toBe(to);
      expect(await rowsFor(sid)).toEqual([expect.objectContaining({ stage: 'sign-in-unread' })]);
    });

    it.each(['leaves', 'goes to'] as const)('is refused, with nothing left behind, when an earlier version is uploaded over the script it %s while its data is copied', async (end) => {
      const { sid, from, to, go } = await make();
      hooks.loaded = () => void signIn.unsealed.add(end === 'leaves' ? from : to);
      const res = await go();
      expect([res.status, res.body.detail]).toEqual([409, expect.stringMatching(new RegExp(`the script it ${end} .*Push the app again`))]);
      expect(await routed(sid)).toBe(from);
      expect([(await signIn.held(from, t, sid)).people, (await signIn.held(to, t, sid)).people]).toEqual([['member', 'owner'], []]);
    });

    it('is refused to a second mover while a first has written its own there, and the first keeps them', async () => {
      const { sid, from, to, go } = await make();
      let second: Awaited<ReturnType<typeof go>> | undefined;
      beforeBind(sid, async () => { second = await go(); });
      const first = await go();
      expect([first.status, second?.status, second?.body.detail]).toEqual([200, 409, expect.stringMatching(/another move of it to that script is under way/)]);
      await sweep(sid);
      expect(await routed(sid)).toBe(to);
      expect((await signIn.held(to, t, sid)).people).toEqual(['member', 'owner']);
      expect((await signIn.held(from, t, sid)).people).toEqual([]);
      expect(await rowsFor(sid)).toEqual([]);
    });

    it('asked for twice at once is made once, with them', async () => {
      const { sid, to, go } = await make();
      const both = await Promise.all([go(), go()]);
      expect(both.map((r) => r.status).sort()).toEqual([200, expect.any(Number)]);
      expect(both.filter((r) => r.status === 200), JSON.stringify(both.map((r) => r.body))).toHaveLength(1);
      await sweep(sid);
      expect([await routed(sid), storeOf(to, sid).ids, (await signIn.held(to, t, sid)).people]).toEqual([to, ['first'], ['member', 'owner']]);
    });

    it('whose records are not where the scope runs afterwards keeps the old copy, and tells staff', async () => {
      const { sid, from, to, go } = await make();
      beforeBind(sid, () => {
        for (const table of ['identity', 'owner_of_record', 'scope_config', 'site', 'substrat_scope_carry']) signIn.run(to, t, `DELETE FROM ${table}`);
      });
      expect((await go()).status).toBe(200);
      await sweep(sid);
      expect(storeOf(from, sid).ids).toEqual(['first']);
      expect((await signIn.held(from, t, sid)).people).toEqual(['member', 'owner']);
      expect((await ledger(sid)).find(([ref]) => ref === from)).toEqual([from, 'source', 'kept']);
      expect(await rowsFor(sid)).toEqual([expect.objectContaining({ operation: 'scope.carry', stage: 'sign-in-missing', tenantId: null })]);
    });

    it('writes none that could land after its lease', async () => {
      const { sid, from, to, go } = await make();
      const whole = app;
      app = createControlPlaneApi({ ...options, copyLeaseMs: AUDITED_CALL_DEADLINE_MS });
      const res = await go().finally(() => { app = whole; });
      expect([res.status, res.body.detail]).toEqual([412, expect.stringMatching(/took longer than a move may/)]);
      expect([await routed(sid), (await signIn.held(to, t, sid)).marks.arrived]).toEqual([from, null]);
    });

    describe('is refused, with nothing copied,', () => {
      const other = scopeId.parse(ulid());
      it.each<[string, Making, (m: Move) => unknown, RegExp]>([
        ['while another site of the app runs on the script', {}, async (m) => {
          const second = await installOn(m.of, (await host.admin.getScopeRecord(staff, t, m.sid))!.verticalVersionId!);
          await host.admin.archiveScope(staff, t, second); // it can come back
        }, /another site of this app/],
        ['when the app names an owner and no records are found', { fill: false }, () => {}, /names an owner/],
        ['when the app names an owner and all there is says who was erased', { fill: false }, (m) => signIn.run(m.from, t, 'INSERT INTO person_erased VALUES (?, ?)', m.sid, 'P-ann'), /names an owner/],
        ['when the script it leaves answers with a page of the app', {}, (m) => signIn.without.set(m.from, () => new Response('<html>', { status: 200 })), /Push the app again/],
        ['when the script it leaves does not know the question', {}, (m) => signIn.without.set(m.from, () => new Response('not found', { status: 404 })), /Push the app again/],
        ['when the script it goes to does not know the question', {}, (m) => signIn.without.set(m.to, () => new Response('not found', { status: 404 })), /Push the app again/],
        ['when the version it would run keeps none', { next: [] }, () => {}, /keeps no sign-in records/],
        ['when the script it goes to holds records no move accounts for', {}, (m) => signIn.fill(m.to, t, m.sid), /no move accounts for/],
        ['when the store holds rows that name no scope, in a table nobody knows', {}, (m) => {
          signIn.run(m.from, t, 'CREATE TABLE notes (id TEXT)');
          signIn.run(m.from, t, "INSERT INTO notes VALUES ('x')");
        }, /not known here: notes/],
      ])('%s', async (_what, making, arrange, why) => {
        const m = await make(making);
        await arrange(m);
        const there = await signIn.held(m.to, t, m.sid);
        const res = await m.go();
        expect([res.status, res.body.detail]).toEqual([409, expect.stringMatching(why)]);
        expect([await routed(m.sid), await ledger(m.sid), storeOf(m.to, m.sid).ids]).toEqual([m.from, [], []]);
        expect(await signIn.held(m.to, t, m.sid)).toEqual(there);
      });

      it('and a site that was deleted, or that has moved away, is none', async () => {
        const { of, sid, from, go } = await make();
        signIn.run(from, t, 'INSERT INTO site VALUES (?, ?, ?)', other, 'long-gone', 'Gone');
        const away = await installOn(of, (await host.admin.getScopeRecord(staff, t, sid))!.verticalVersionId!);
        await host.admin.setScopeServingRef(staff, t, away, 'elsewhere');
        expect((await go()).status).toBe(200);
      });
    });

    it('of an app that keeps none, or before anybody signed in, is a move of its data', async () => {
      hooks.seat = 'unknown';
      const { sid, to, go } = await make({ fill: false });
      expect((await go()).status).toBe(200);
      expect((await signIn.held(to, t, sid)).marks.arrived).not.toBeNull();
    });
  });

  describe('back and on', () => {
    const chain = async () => {
      const of = await newApp();
      const [a, b, c] = [await of.version('1.0.0'), await of.version('1.1.0'), await of.version('1.2.0')];
      for (const id of [a, b, c]) unfenced.add(of.ref(id));
      return { of, a, b, c, sid: await installOn(of, a) };
    };

    it('a scope goes from A to B to C and back to A, with its records of the last place', async () => {
      const { of, a, b, c, sid } = await chain();
      for (const to of [b, c]) expect((await bind(sid, to)).status).toBe(200);
      signIn.set(of.ref(c), t, sid, 'GREETING', 'from c');
      const back = await bind(sid, a);
      expect(back.status, JSON.stringify(back.body)).toBe(200);
      expect(await signIn.held(of.ref(a), t, sid)).toMatchObject({ people: ['member', 'owner'], settings: { GREETING: 'from c' }, marks: { left: null } });
    });

    it('a move that reads its source again once the scope is back there takes nothing of it along', async () => {
      const { sid, from, to, go } = await carry();
      const v1 = (await host.admin.getScopeRecord(staff, t, sid))!.verticalVersionId!;
      const real = host.admin.bindScopeVersion.bind(host.admin);
      vi.spyOn(host.admin, 'bindScopeVersion').mockImplementationOnce(async (...args) => {
        const landed = await real(...args);
        signIn.sealsRunOut();
        expect((await bind(sid, v1)).status).toBe(200);
        signIn.set(from, t, sid, 'GREETING', 'back here');
        return landed;
      });
      await go();
      expect(await routed(sid)).toBe(from);
      expect(await signIn.held(to, t, sid)).toMatchObject({ settings: { GREETING: 'hello' }, marks: { left: expect.anything() } });
    });

    it('it does not go back over records that changed after it left', async () => {
      const { of, a, b, sid } = await chain();
      expect((await bind(sid, b)).status).toBe(200);
      signIn.set(of.ref(a), t, sid, 'GREETING', 'since');
      const back = await bind(sid, a);
      expect([back.status, back.body.detail]).toEqual([409, expect.stringMatching(/no move accounts for/)]);
      expect((await signIn.held(of.ref(a), t, sid)).settings['GREETING']).toBe('since');
    });

    // B to C is tried and refused. Where its records arrived with a move, those of A are an older copy. Where nothing
    // says so, the scope came to B without them, and those of A are the only ones.
    it.each([[true, 200], [false, 409]])('after a move on that failed it goes back only when its records came along (%s)', async (arrived, status) => {
      const { of, a, b, c, sid } = await chain();
      expect((await bind(sid, b)).status).toBe(200);
      if (!arrived) signIn.run(of.ref(b), t, "DELETE FROM substrat_scope_carry WHERE kind = 'arrived'");
      times.flipMs = 300;
      const refused = vi.spyOn(host.admin, 'bindScopeVersion').mockRejectedValueOnce(new Error('the directory did not answer'));
      expect((await bind(sid, c)).status).toBe(500);
      refused.mockRestore();
      expect((await signIn.held(of.ref(b), t, sid)).marks.left).not.toBeNull();
      expect((await bind(sid, a)).status).toBe(status);
    });

    it('a move that was made, lost its answer and was routed back since keeps its records where it brought them', async () => {
      const { of, a, b, sid } = await chain();
      const real = host.admin.bindScopeVersion.bind(host.admin);
      const lost = vi.spyOn(host.admin, 'bindScopeVersion').mockImplementationOnce(async (...args) => {
        await real(...args);
        signIn.set(of.ref(b), t, sid, 'GREETING', 'written there');
        await real(staff, t, sid, a);
        throw new Error('the answer was lost');
      });
      expect((await bind(sid, b)).status).toBe(500);
      lost.mockRestore();
      expect(await routed(sid)).toBe(of.ref(a));
      expect(await signIn.held(of.ref(b), t, sid)).toMatchObject({ people: ['member', 'owner'], settings: { GREETING: 'written there' } });
      expect(storeOf(of.ref(b), sid).ids).toEqual(['first']);
    });

    it('records that arrived with a move that was made are not written over', async () => {
      const { of, a, b, sid } = await chain();
      expect((await bind(sid, b)).status).toBe(200);
      // Routed back by hand: what people did at B since is only there.
      await host.admin.bindScopeVersion(staff, t, sid, a);
      expect((await bind(sid, b)).body.detail).toMatch(/no move accounts for/);
      expect((await signIn.held(of.ref(b), t, sid)).people).toEqual(['member', 'owner']);
    });
  });

  it('a rebind onto another app takes the sign-in along and names the settings it leaves', async () => {
    const { sid, from } = await adopt();
    const target = await adopt();
    signIn.set(from, t, sid, 'API_KEY', 'a-secret');
    const res = await post(`/tenants/${t}/scopes/${sid}/rebind-vertical`, { vertical: target.of.slug });
    expect([res.status, res.body.settingsLeftOut]).toEqual([200, ['API_KEY', 'GREETING']]);
    expect(JSON.stringify(res.body)).not.toContain('a-secret');
    expect(await signIn.held(target.to, t, sid)).toMatchObject({ people: ['member', 'owner'], settings: { 'substrat:auth': expect.any(String) } });
    expect(Object.keys((await signIn.held(target.to, t, sid)).settings)).toEqual(['substrat:auth']);
  });

  it('a rebind that leaves the data behind is refused: it would leave them too', async () => {
    const [{ sid, from }, target] = [await adopt(), await adopt()];
    const res = await post(`/tenants/${t}/scopes/${sid}/rebind-vertical`, { vertical: target.of.slug, abandonData: true });
    expect([res.status, res.body.detail]).toEqual([409, expect.stringMatching(/this move does not take them along/)]);
    expect(await routed(sid)).toBe(from);
  });

  it("a preview's bind takes its data alone, and says so", async () => {
    const of = await newApp();
    const [v1, v2] = [await of.version('1.0.0'), await of.version('1.1.0')];
    const sid = scopeId.parse(ulid());
    await host.provisionScope(staff, { tenantId: t, scopeId: sid, vertical: of.slug, kind: 'preview', slug: previewScopeSlug(of.slug, 'pr-1') });
    await host.admin.activateScope(staff, t, sid);
    await host.admin.bindScopeVersion(staff, t, sid, v1);
    await host.admin.setScopeServingRef(staff, t, sid, null);
    Object.assign(storeOf(of.ref(v1), sid), { ids: ['first'], loadStamp: ulid() });
    signIn.fill(of.ref(v1), t, sid);
    const res = await bind(sid, v2);
    expect([res.status, res.body.leftBehind]).toEqual([200, expect.stringMatching(/sign in or be invited again/)]);
    expect((await signIn.held(of.ref(v2), t, sid)).people).toEqual([]);
  });

  describe.each(['preview', 'fork'] as const)('a %s moved to another version and put back', (what) => {
    const copy = async () => {
      const of = await newApp();
      const [v1, v2] = [await of.version('1.0.0'), await of.version('1.1.0')];
      const sid = scopeId.parse(ulid());
      const forkedFrom = what === 'fork' ? await installOn(of, v1, { fill: false }) : undefined;
      await host.provisionScope(staff, { tenantId: t, scopeId: sid, vertical: of.slug,
        ...(forkedFrom ? { forkedFrom } : { kind: 'preview' as const, slug: previewScopeSlug(of.slug, 'pr-2') }) });
      await host.admin.activateScope(staff, t, sid);
      await host.admin.bindScopeVersion(staff, t, sid, v1);
      await host.admin.setScopeServingRef(staff, t, sid, null);
      Object.assign(storeOf(of.ref(v1), sid), { ids: ['first'], loadStamp: ulid() });
      signIn.fill(of.ref(v1), t, sid);
      signIn.run(of.ref(v1), t, "INSERT INTO person_erased VALUES (?, 'gone')", sid);
      const settings = (await signIn.held(of.ref(v1), t, sid)).settings;
      return { sid, v1, v2, from: of.ref(v1), settings };
    };
    const erased = (ref: string, sid: string) => signIn.run(ref, t, 'SELECT principal FROM person_erased WHERE scope_id = ?', sid);

    it('finds its settings and nobody who signed in there before', async () => {
      const { sid, v1, v2, from, settings } = await copy();
      expect((await bind(sid, v2)).status).toBe(200);
      expect((await ledger(sid)).map(([, , state]) => state)).toEqual(['done', 'done']);
      expect((await bind(sid, v1)).status).toBe(200);
      expect([await routed(sid), storeOf(from, sid).ids]).toEqual([from, ['first']]);
      expect(await signIn.held(from, t, sid)).toMatchObject({ people: [], settings });
      expect([signIn.run(from, t, 'SELECT * FROM owner_of_record WHERE scope_id = ?', sid), erased(from, sid)]).toEqual([[], [{ principal: 'gone' }]]);
      expect(signIn.run(from, t, 'SELECT name FROM site WHERE scope_id = ?', sid)).toEqual([{ name: 'Desk' }]);
    });

    it('finds them all where any changed after the move read them', async () => {
      const { sid, v2, from, settings } = await copy();
      hooks.wipe = () => signIn.run(from, t, "INSERT OR IGNORE INTO identity VALUES (?, 'sub|late', 'late')", sid);
      expect((await bind(sid, v2)).status).toBe(200);
      expect((await ledger(sid)).map(([, , state]) => state)).toEqual(['done', 'done']);
      expect(await signIn.held(from, t, sid)).toMatchObject({ people: ['late', 'member', 'owner'], settings });
    });

    it('finds the same where the scheduled clean-up had to finish the move', async () => {
      const { sid, v2, from, settings } = await copy();
      hooks.wipe = () => { throw new ControlPlaneError(400, 'the script is away'); };
      expect((await bind(sid, v2)).status).toBe(200);
      expect((await signIn.held(from, t, sid)).people).toEqual(['member', 'owner']);
      delete hooks.wipe;
      await sweep(sid);
      expect((await ledger(sid)).map(([, , state]) => state)).toEqual(['done', 'done']);
      expect(await signIn.held(from, t, sid)).toMatchObject({ people: [], settings });
    });

    it.each(['read', 'replace'] as const)('finds the same where the script was away for the %s after its copy was wiped', async (asked) => {
      const { sid, v2, from, settings } = await copy();
      hooks.wipe = () => { signIn.before = (ref, op) => { if (ref === from && op === asked) throw new ControlPlaneError(503, 'app unreachable'); }; };
      expect((await bind(sid, v2)).status).toBe(200);
      expect((await ledger(sid)).find(([ref]) => ref === from)).toContain('eligible');
      expect((await signIn.held(from, t, sid)).people).toEqual(['member', 'owner']);
      delete hooks.wipe;
      signIn.before = undefined;
      await sweep(sid);
      expect((await ledger(sid)).map(([, , state]) => state)).toEqual(['done', 'done']);
      expect(await signIn.held(from, t, sid)).toMatchObject({ people: [], settings });
    });
  });

  it('a preview leaves a script that cannot hand its records over as it did before', async () => {
    const of = await newApp();
    const [v1, v2] = [await of.version('1.0.0'), await of.version('1.1.0')];
    const sid = scopeId.parse(ulid());
    await host.provisionScope(staff, { tenantId: t, scopeId: sid, vertical: of.slug, kind: 'preview', slug: previewScopeSlug(of.slug, 'pr-3') });
    await host.admin.activateScope(staff, t, sid);
    await host.admin.bindScopeVersion(staff, t, sid, v1);
    await host.admin.setScopeServingRef(staff, t, sid, null);
    Object.assign(storeOf(of.ref(v1), sid), { ids: ['first'], loadStamp: ulid() });
    signIn.fill(of.ref(v1), t, sid);
    signIn.without.set(of.ref(v1), () => new Response(null, { status: 404 }));
    expect((await bind(sid, v2)).status).toBe(200);
    expect((await ledger(sid)).map(([, , state]) => state)).toEqual(['done', 'done']);
    expect((await signIn.held(of.ref(v1), t, sid)).people).toEqual(['member', 'owner']);
  });

  describe('the old copy', () => {
    it.each(TWO)('of %s goes whole, and with the last scope of the team there everything of its sessions', async (_what, make) => {
      const { sid, from, to, go } = await make();
      signIn.run(from, t, "INSERT INTO ended_session VALUES ('sid', 's1', 'i', '2026-01-02', '2026-01-02')");
      expect((await go()).status).toBe(200);
      await sweep(sid);
      expect(storeOf(from, sid)).toMatchObject({ ids: [], gone: true });
      expect(await signIn.held(from, t, sid)).toEqual({ people: [], settings: {}, marks: { arrived: null, left: null } });
      expect([signIn.run(from, t, 'SELECT * FROM config'), signIn.run(from, t, 'SELECT * FROM ended_session')]).toEqual([[], []]);
      expect((await ledger(sid)).map(([, , state]) => state)).toEqual(['done', 'done']);
      expect((await signIn.held(to, t, sid)).people).toEqual(['member', 'owner']);
    });

    it('leaves the sessions of a script another scope of the team is still in', async () => {
      const { of, sid, from, go } = await adopt();
      const v1 = (await host.admin.getScopeRecord(staff, t, sid))!.verticalVersionId!;
      expect((await go()).status).toBe(200);
      await installOn(of, v1);
      await sweep(sid);
      expect((await signIn.held(from, t, sid)).people).toEqual([]);
      expect(signIn.run(from, t, 'SELECT value FROM config')).toHaveLength(1);
    });

    it.each(TWO)('of %s is kept whole when its sign-in records and those that replace them changed since, and goes whole once staff discard it', async (_what, make) => {
      const { sid, from, to, go } = await make();
      beforeBind(sid, () => { for (const ref of [from, to]) signIn.set(ref, t, sid, 'GREETING', `too late, ${ref}`); });
      expect((await go()).status).toBe(200);
      await sweep(sid);
      expect(storeOf(from, sid).ids).toEqual(['first']);
      expect((await signIn.held(from, t, sid)).settings['GREETING']).toBe(`too late, ${from}`);
      expect((await ledger(sid)).find(([ref]) => ref === from)).toEqual([from, 'source', 'kept']);
      const res = await post(`/tenants/${t}/scopes/${sid}/kept-copy/resolve`, { script: from, action: 'discard', acknowledge: { discard: true } });
      expect(res.status, JSON.stringify(res.body)).toBe(200);
      expect((await signIn.held(from, t, sid)).people).toEqual([]);
      expect((await ledger(sid)).find(([ref]) => ref === from)![2]).toBe('done');
    });

    it('that changed is named to staff as kept, though the move had told them that this is not known', async () => {
      const { sid, from, go } = await adopt();
      beforeBind(sid, () => {
        signIn.set(from, t, sid, 'GREETING', 'too late');
        signIn.before = (ref) => { if (ref === from) throw new ControlPlaneError(503, 'app unreachable'); };
      });
      expect((await go()).status).toBe(200);
      signIn.before = undefined;
      await sweep(sid);
      expect((await ledger(sid)).find(([ref]) => ref === from)![2]).toBe('kept');
      const stages = (await host.admin.listOpsFailures(staff, { limit: 200 })).filter((f) => f.scopeId === sid).map((f) => f.stage);
      expect(stages.sort()).toEqual(['sign-in-unread', 'source-copy-kept']);
    });

    it('whose sign-in records change as they are about to go keeps these alone, and staff are told so', async () => {
      const { sid, from, go } = await adopt();
      expect((await go()).status).toBe(200);
      signIn.before = (ref, op) => { if (ref === from && op === 'clear') signIn.set(from, t, sid, 'GREETING', 'just now'); };
      await sweep(sid);
      expect([storeOf(from, sid).gone, (await signIn.held(from, t, sid)).settings['GREETING']]).toEqual([true, 'just now']);
      expect((await ledger(sid)).find(([ref]) => ref === from)![2]).toBe('retained');
      const rows = await rowsFor(sid);
      expect(rows).toEqual([expect.objectContaining({ stage: 'sign-in-records-kept', tenantId: null })]);
      expect(rows[0]!.message).not.toMatch(/kept-copy\/resolve|just now|GREETING/);
    });

    it('may be swept before the move that left it has read it again: nobody is told, and a session ended meanwhile is ended', async () => {
      const { sid, from, to, go } = await adopt();
      beforeBind(sid, () => signIn.run(from, t, "INSERT INTO ended_session VALUES ('sid', 's3', 'i', '2026-01-02', '2026-01-02')"));
      const real = host.admin.reassertSystemSwitches.bind(host.admin);
      vi.spyOn(host.admin, 'reassertSystemSwitches').mockImplementation(async (...args) => {
        await sweep(sid);
        return real(...args);
      });
      expect((await go()).status).toBe(200);
      expect((await signIn.held(from, t, sid)).people).toEqual([]);
      expect(await rowsFor(sid)).toEqual([]);
      expect(signIn.run(to, t, 'SELECT value FROM ended_session')).toEqual([{ value: 's3' }]);
    });

    it('is kept, and staff are told, when the scope went on and came back before the sweep: a later move does not say that these came along', async () => {
      const { of, sid, from, to, go } = await carry();
      let down = false;
      beforeBind(sid, () => { down = true; });
      signIn.before = (ref, op) => { if (down && ref === from && op === 'read') throw new ControlPlaneError(502, 'app unreachable'); };
      expect((await go()).status).toBe(200);
      expect((await bind(sid, await of.version('1.2.0'))).status).toBe(200);
      expect((await go()).status).toBe(200);
      down = false;
      expect((await ledger(sid)).find(([ref]) => ref === from)![2]).toBe('eligible');
      await sweep(sid);
      expect((await rowsFor(sid)).map((r) => r.stage)).toContain('sign-in-missing');
      expect((await signIn.held(from, t, sid)).people).toEqual(['member', 'owner']);
      expect((await ledger(sid)).find(([ref]) => ref === from)![2]).toBe('kept');
    });

    describe('that no move on record left, let go by staff', () => {
      const leftIn = async (what: { data: boolean }) => {
        const move = await adopt();
        const { sid, to } = move;
        signIn.fill(to, t, sid);
        if (what.data) Object.assign(storeOf(to, sid), { ids: ['theirs'], loadStamp: ulid(), revision: 3 });
        const at = `/tenants/${t}/scopes/${sid}/kept-copy`;
        const shown = async () => (await (await app.request(`${at}?script=${to}`, { headers })).json()) as Record<string, any>;
        return {
          ...move, shown,
          letGo: async (expect?: unknown) => post(`${at}/resolve`, { script: to, action: 'discard', acknowledge: { discard: true }, expect: expect ?? (await shown())['left']?.marker ?? undefined }),
          there: async () => [storeOf(to, sid).ids, (await signIn.held(to, t, sid)).people],
        };
      };
      const outcomes = async (sid: ScopeId) => (await host.admin.auditLog(staff, { scopeId: sid, action: 'resolveKeptCopy' })).map((e) => (e.after as { outcome?: string }).outcome);

      it('data and records, of which the records stay once, can be let go again, and then the move lands', async () => {
        const { sid, to, go, shown, letGo, there } = await leftIn({ data: true });
        let fails = true;
        signIn.before = (_ref, op) => { if (op === 'clear' && fails) { fails = false; throw new ControlPlaneError(503, 'app unreachable'); } };
        expect((await letGo()).body).toMatchObject({ signInRecords: 'still-there' });
        expect([await there(), (await go()).status]).toEqual([[[], ['member', 'owner']], 409]);
        expect(await shown()).toMatchObject({ refusal: null, signInRecords: 'go-with-the-copy', left: { discards: ['sign-in-records'] } });
        expect((await letGo()).body).toMatchObject({ signInRecords: 'removed', tables: [] });
        expect(await there()).toEqual([[], []]);
        const moved = await go();
        expect([moved.status, await routed(sid), await there()], JSON.stringify(moved.body)).toEqual([200, to, [['first'], ['member', 'owner']]]);
      });

      it.each([true, false])('is not let go while its script does not say whether records are there, with data %s', async (data) => {
        const { sid, to, go, shown, letGo, there } = await leftIn({ data });
        const before = await there();
        signIn.without.set(to, () => new Response('not found', { status: 404 }));
        expect(await shown()).toMatchObject({ signInRecords: 'not-known', refusal: expect.stringMatching(/does not say.*push the app again/) });
        const res = await letGo({ loadStamp: storeOf(to, sid).loadStamp, revision: String(storeOf(to, sid).revision), signInRecords: null });
        expect([res.status, res.body.detail]).toEqual([409, expect.stringMatching(/does not say.*push the app again/)]);
        signIn.without.clear();
        expect([await there(), await outcomes(sid)]).toEqual([before, []]);
        expect((await letGo()).status).toBe(200);
        expect([await there(), (await go()).status]).toEqual([[[], []], 200]);
      });

      it('records alone are shown and let go at what was seen, with nothing wiped, and then the move lands', async () => {
        const { sid, to, go, shown, letGo, there } = await leftIn({ data: false });
        expect((await go()).body.detail).toMatch(/platform staff have to look at them first/);
        const seen = (await shown())['left'].marker;
        const { signInRecords: _left, ...without } = seen;
        expect((await letGo(without)).status).toBe(409);
        signIn.set(to, t, sid, 'GREETING', 'since');
        expect((await letGo(seen)).status).toBe(412);
        // Changed between the look and the removal: the store's own answer.
        signIn.before = (_ref, op) => { if (op === 'clear') signIn.set(to, t, sid, 'GREETING', 'just now'); };
        expect([(await letGo()).status, await outcomes(sid)]).toEqual([412, ['started', 'not-discarded']]);
        signIn.before = undefined;
        expect((await there())[1]).toEqual(['member', 'owner']);
        const { ids, loadStamp, revision } = storeOf(to, sid);
        expect((await letGo()).body).toMatchObject({ signInRecords: 'removed', tables: [] });
        expect([storeOf(to, sid), await there()]).toEqual([{ ids, loadStamp, revision }, [[], []]]);
        expect((await go()).status).toBe(200);
      });

      it.each<[string, RegExp, (move: Move) => void]>([
        ["has no rows of the app's own", /holds no rows of the app's own/, ({ from, sid }) => void (storeOf(from, sid).ids = [])],
        ['names nobody who signs in', /holds no sign-in records of the people/, ({ from, to, sid }) => {
          for (const ref of [from, to]) signIn.run(ref, t, 'DELETE FROM identity WHERE scope_id = ?', sid);
        }],
        ['does not say which records it has', /could not say which sign-in records/, ({ from }) => void signIn.without.set(from, () => new Response('not found', { status: 404 }))],
      ])('records alone stay where the script the scope runs on %s', async (_what, why, make) => {
        const move = await leftIn({ data: false });
        make(move);
        const before = await move.there();
        const res = await move.letGo();
        expect([res.status, res.body.detail, await move.there(), await outcomes(move.sid)]).toEqual([409, expect.stringMatching(why), before, []]);
      });
    });

    it('discarded while its sign-in records cannot be read stays named, and staff are told', async () => {
      const { sid, from, to, go } = await adopt();
      beforeBind(sid, () => { for (const ref of [from, to]) signIn.set(ref, t, sid, 'GREETING', `too late, ${ref}`); });
      expect((await go()).status).toBe(200);
      await sweep(sid);
      signIn.run(from, t, 'CREATE TABLE notes (id TEXT)');
      signIn.run(from, t, "INSERT INTO notes VALUES ('x')");
      const res = await post(`/tenants/${t}/scopes/${sid}/kept-copy/resolve`, { script: from, action: 'discard', acknowledge: { discard: true } });
      expect(res.status, JSON.stringify(res.body)).toBe(200);
      expect((await ledger(sid)).find(([ref]) => ref === from)![2]).toBe('kept');
      expect((await rowsFor(sid)).map((r) => r.stage)).toContain('sign-in-copy-left');
    });

    describe('kept, and restored forward', () => {
      /** Moved, then written to where it was, so that the sweep keeps the copy there. */
      const keptOne = async (late: (move: Move) => void = () => {}) => {
        const move = await adopt();
        expect((await move.go()).status).toBe(200);
        storeOf(move.from, move.sid).ids.push('late');
        storeOf(move.from, move.sid).revision++;
        late(move);
        await sweep(move.sid);
        const state = async () => (await ledger(move.sid)).find(([ref]) => ref === move.from)![2];
        expect(await state()).toBe('kept');
        const forward = () => post(`/tenants/${t}/scopes/${move.sid}/kept-copy/resolve`,
          { script: move.from, action: 'restore-forward', acknowledge: { replacesLiveWritesSince: '2026-10-03T00:00:00.000Z' } });
        return { ...move, state, forward };
      };

      it('takes its sign-in records away with it, and those the scope runs on stand', async () => {
        const { sid, from, to, state, forward } = await keptOne();
        signIn.set(to, t, sid, 'GREETING', 'newer');
        const res = await forward();
        expect(res.status, JSON.stringify(res.body)).toBe(200);
        expect(storeOf(to, sid).ids).toEqual(['first', 'late']);
        expect(await signIn.held(from, t, sid)).toEqual({ people: [], settings: {}, marks: { arrived: null, left: null } });
        expect(await signIn.held(to, t, sid)).toMatchObject({ people: ['member', 'owner'], settings: { GREETING: 'newer' } });
        expect([await state(), await rowsFor(sid)]).toEqual(['done', []]);
      });

      it.each([
        ['nothing', () => {}],
        ['a setting and nobody who signs in', ({ to, sid }: Move) => signIn.set(to, t, sid, 'GREETING', 'delivered since')],
      ] as const)('is refused with nothing loaded where the script the scope runs on holds %s of them', async (_what, since) => {
        const { sid, from, to, state, forward } = await keptOne((move) => {
          for (const table of ['identity', 'owner_of_record', 'scope_config', 'site', 'substrat_scope_carry']) signIn.run(move.to, t, `DELETE FROM ${table} WHERE scope_id = ?`, move.sid);
          since(move);
        });
        const res = await forward();
        expect([res.status, res.body.detail]).toEqual([409, expect.stringMatching(/may be the only ones.*one person signs in to the app where it runs now, or the app is pushed again/)]);
        expect([storeOf(to, sid).ids, storeOf(from, sid).ids, await state()]).toEqual([['first'], ['first', 'late'], 'kept']);
        expect((await signIn.held(from, t, sid)).people).toEqual(['member', 'owner']);
      });

      it.each(['their removal fails', 'they change meanwhile', 'its script no longer says what it holds'])('stays named, and staff are told, when %s', async (what) => {
        const { sid, from, to, state, forward } = await keptOne();
        if (what === 'its script no longer says what it holds') signIn.without.set(from, () => new Response('not found', { status: 404 }));
        signIn.before = (ref, op) => {
          if (ref !== from || op !== 'clear') return;
          if (what === 'they change meanwhile') signIn.set(from, t, sid, 'GREETING', 'just now');
          else throw new ControlPlaneError(503, 'app unreachable');
        };
        const res = await forward();
        expect(res.status, JSON.stringify(res.body)).toBe(200);
        signIn.without.clear();
        expect([storeOf(to, sid).ids, (await signIn.held(from, t, sid)).people]).toEqual([['first', 'late'], ['member', 'owner']]);
        expect([await state(), (await rowsFor(sid)).map((r) => r.stage)]).toEqual(['kept', ['sign-in-copy-left']]);
      });
    });

    it.each(TWO)('that %s wrote stays named when an earlier version, which cannot say what it holds, is uploaded over it', async (_what, make) => {
      const { sid, from, to, go } = await make();
      const target = async () => (await ledger(sid)).filter(([ref]) => ref === to).map(([, , state]) => state);
      hooks.loaded = () => {
        signIn.unsealed.add(to);
        signIn.without.set(to, () => new Response('not found', { status: 404 }));
      };
      expect((await go()).status).toBe(409);
      expect([await routed(sid), await target()]).toEqual([from, ['retained']]);
      expect((await rowsFor(sid)).map((r) => r.stage)).toEqual(['sign-in-copy-left']);
      // Uploaded again, that script takes the next move.
      delete hooks.loaded;
      signIn.unsealed.clear();
      signIn.without.clear();
      expect((await go()).status).toBe(200);
      expect((await signIn.held(to, t, sid)).people).toEqual(['member', 'owner']);
    });

    it.each(TWO)('that %s wrote stays named when its mover is gone and an earlier version is uploaded over it', async (_what, make) => {
      const { sid, from, to, go } = await make();
      vi.spyOn(host.admin, 'bindScopeVersion').mockImplementation(() => new Promise(() => {}));
      void go();
      await vi.waitFor(() => expect(host.admin.bindScopeVersion).toHaveBeenCalled());
      vi.restoreAllMocks();
      // Nor can the script it left say what it holds, and the version the target runs may keep them.
      for (const ref of [from, to]) signIn.without.set(ref, () => new Response('not found', { status: 404 }));
      await sweep(sid);
      expect((await ledger(sid)).filter(([ref]) => ref === to).map(([, , state]) => state)).toEqual(['retained']);
      signIn.without.clear();
      signIn.sealsRunOut();
      expect((await go()).status).toBe(200);
      expect((await signIn.held(to, t, sid)).people).toEqual(['member', 'owner']);
    });

    it('whose mover is gone is over where the version on its script keeps no sign-in store, and stays named where the script it left has some', async () => {
      for (const [first, state] of [[[], 'done'], [undefined, 'retained']] as const) {
        const { of, sid, from, to, go } = await adopt({ first: first && [...first], next: first && [...first], fill: !first });
        vi.spyOn(host.admin, 'bindScopeVersion').mockImplementation(() => new Promise(() => {}));
        void go();
        await vi.waitFor(() => expect(host.admin.bindScopeVersion).toHaveBeenCalled());
        vi.restoreAllMocks();
        for (const ref of first ? [from, to] : [to]) signIn.without.set(ref, () => new Response('not found', { status: 404 }));
        if (!first) {
          const { ref, versionId, doClasses, migrationTag } = (await host.admin.verticalServing(staff, of.slug))!;
          await host.admin.setVerticalServing(staff, of.slug, { ref, versionId: await of.version('1.2.0', []), doClasses, migrationTag }, { ref, versionId, doClasses, migrationTag });
        }
        await sweep(sid);
        expect((await ledger(sid)).filter(([ref]) => ref === to).map(([, , s]) => s)).toEqual([state]);
      }
    });

    describe('of a scope that moved on since', () => {
      const silent = () => new Response('not found', { status: 404 });
      /** Moved from A to B to C, neither old copy cleaned yet. `clean` sweeps the copies in these scripts alone. */
      const movedOn = async (making: Making = {}) => {
        const of = await newApp();
        const [a, b, c] = [await of.version('1.0.0', making.first), await of.version('1.1.0', making.first), await of.version('1.2.0', making.first)];
        const sid = await installOn(of, a, making);
        for (const to of [b, c]) expect((await bind(sid, to)).status).toBe(200);
        const [A, B] = [of.ref(a), of.ref(b)];
        const gone = new Set<string>();
        /** The dispatch namespace's own list of its scripts. */
        const listScripts = vi.fn(async (): Promise<readonly string[]> => ['another', B]);
        const clean = (...scripts: string[]) => sweepScopeScriptCopies(
          { admin: host.admin, actor: staff, resolveRef: async (ref) => (gone.has(ref) ? undefined : deployment(ref)), listScripts },
          { tenantId: t, scopeId: sid, now: new Date(Date.now() + SCOPE_COPY_LEASE_MS + STALE_ROUTE_MS), skip: (copy) => !scripts.includes(copy.scriptRef) });
        const stateOf = async (script: string) => (await ledger(sid)).find(([ref, role]) => ref === script && role === 'source')![2];
        const told = async () => (await rowsFor(sid)).map((r) => [r.stage, r.reference]);
        const firstMove = (await host.admin.listScopeScriptCopies(staff, { tenantId: t, scopeId: sid })).find((copy) => copy.scriptRef === A)!.moveId;
        return { sid, a, A, B, gone, listScripts, clean, stateOf, told, row: ['sign-in-not-compared', firstMove] };
      };

      it.each(['first', 'last'])('is told to staff once when its script does not say what it holds, cleaned %s', async (order) => {
        const { sid, A, B, clean, stateOf, told, row } = await movedOn();
        signIn.without.set(A, silent);
        if (order === 'first') {
          await clean(A);
          expect([await stateOf(A), await told()]).toEqual(['eligible', []]);
        }
        // The first try gets no further than the word to staff.
        signIn.before = (ref, op) => { if (ref === B && op === 'clear') throw new ControlPlaneError(503, 'app unreachable'); };
        await clean(B);
        expect([await stateOf(B), await told()]).toEqual(['eligible', [row]]);
        signIn.before = undefined;
        await clean(B);
        expect([await stateOf(B), (await signIn.held(B, t, sid)).people]).toEqual(['done', []]);
        await clean(A, B);
        await clean(A, B);
        expect([await stateOf(A), await told()]).toEqual(['done', [row]]);
      });

      it('waits while its script is only down, and nobody is told', async () => {
        const { sid, A, B, clean, stateOf, told } = await movedOn();
        signIn.without.set(A, () => new Response('bad gateway', { status: 502 }));
        await clean(B);
        expect([await stateOf(B), (await signIn.held(B, t, sid)).people, await told()]).toEqual(['eligible', ['member', 'owner'], []]);
        signIn.without.clear();
        await clean(A, B);
        expect([await stateOf(A), await stateOf(B), await told()]).toEqual(['done', 'done', []]);
      });

      it('stays named while the script it went to cannot be asked, and waits for it no longer once that was cleaned', async () => {
        const { A, B, gone, clean, stateOf, told, row } = await movedOn();
        signIn.without.set(A, silent);
        gone.add(B);
        await clean(A, B);
        expect([await stateOf(A), await stateOf(B)]).toEqual(['eligible', 'eligible']);
        gone.clear();
        await clean(B);
        gone.add(B);
        await clean(A);
        expect([await stateOf(A), await told()]).toEqual(['done', [row]]);
      });

      it('is told to staff too when it is they who settle the copy it went to', async () => {
        const { sid, A, B, clean, stateOf, told, row } = await movedOn();
        signIn.set(B, t, sid, 'GREETING', 'too late');
        await clean(B);
        expect(await stateOf(B)).toBe('kept');
        signIn.without.set(A, silent);
        const res = await post(`/tenants/${t}/scopes/${sid}/kept-copy/resolve`, { script: B, action: 'discard', acknowledge: { discard: true } });
        expect(res.status, JSON.stringify(res.body)).toBe(200);
        expect([await stateOf(B), await told()]).toEqual(['done', [row]]);
      });

      it.each([
        ['discard', { discard: true }],
        ['restore-forward', { replacesLiveWritesSince: '2026-10-03T00:00:00.000Z' }],
      ])('holds back a %s of the copy it went to while its script is only down: nothing is done, and the next try is whole', async (action, acknowledge) => {
        const { sid, A, B, clean, stateOf, told } = await movedOn();
        storeOf(B, sid).ids.push('late');
        storeOf(B, sid).revision++;
        await clean(B);
        const live = await routed(sid);
        const resolve = () => post(`/tenants/${t}/scopes/${sid}/kept-copy/resolve`, { script: B, action, acknowledge });
        const now = async () => [storeOf(B, sid).ids, (await signIn.held(B, t, sid)).people, storeOf(live, sid).ids, await stateOf(B)];
        signIn.without.set(A, () => new Response('bad gateway', { status: 502 }));
        expect((await resolve()).status).toBe(502);
        expect(await now()).toEqual([['first', 'late'], ['member', 'owner'], ['first'], 'kept']);
        signIn.without.clear();
        const again = await resolve();
        expect(again.status, JSON.stringify(again.body)).toBe(200);
        expect(await now()).toEqual([[], [], action === 'discard' ? ['first'] : ['first', 'late'], 'done']);
        expect(await told()).toEqual([]);
      });

      it('and was kept before its script stopped saying so is told to staff too', async () => {
        const { sid, A, B, clean, stateOf, told, row } = await movedOn();
        storeOf(A, sid).revision++;
        await clean(A);
        expect(await stateOf(A)).toBe('kept');
        signIn.without.set(A, silent);
        await clean(B);
        expect([await stateOf(B), await told()]).toEqual(['done', [row]]);
      });

      describe('while an erasure is owed in the script that does not say so', () => {
        /** `gone` signed in on every script, and was erased once A had stopped saying what it holds. B is cleaned. */
        const erasedWhileSilent = async (before?: (w: Awaited<ReturnType<typeof movedOn>>) => Promise<void>) => {
          const gone = ulid();
          const w = await movedOn({ also: gone });
          await before?.(w);
          signIn.without.set(w.A, silent);
          const erased = await post(`/tenants/${t}/scopes/${w.sid}/subjects/${gone}/shred`);
          expect(erased.status, JSON.stringify(erased.body)).toBe(202);
          await w.clean(w.B);
          expect(await w.stateOf(w.B)).toBe('done');
          const later = new Date(Date.now() + 2 * 24 * 3_600_000).toISOString();
          return {
            ...w, gone,
            // This scope's alone: a pass takes only so many, and other tests leave theirs owed.
            retry: async () => app.retryOwedErasures({
              actor: staff, now: later, due: (await host.admin.dueOwedErasures(staff, later, 100)).filter((row) => row.scopeId === w.sid),
            }),
            holds: async (ref: string) => (await signIn.held(ref, t, w.sid)).people.includes(gone),
            owed: async () => (await host.admin.owedErasures(staff, t)).erasures.filter((e) => e.scopeId === w.sid).length,
          };
        };

        it('stays named, so that the erasure is not done before it', async () => {
          const { sid, A, clean, stateOf, retry, holds, owed, row, told } = await erasedWhileSilent();
          for (let pass = 0; pass < 2; pass++) {
            await clean(A);
            await retry();
          }
          expect([await stateOf(A), storeOf(A, sid).ids, await holds(A), await owed()]).toEqual(['eligible', [], true, 1]);
          expect((await told()).filter(([stage]) => stage === row[0])).toEqual([row]);
        });

        it.each(['clean-up', 'erasure'])('ends once it is pushed again, the %s first', async (first) => {
          const { A, clean, stateOf, retry, holds, owed } = await erasedWhileSilent();
          await clean(A);
          signIn.without.clear();
          for (const step of first === 'erasure' ? [retry, () => clean(A)] : [() => clean(A), retry]) await step();
          expect([await stateOf(A), await holds(A), await owed()]).toEqual(['done', false, 0]);
        });

        const NOT_FOUND = 'app unreachable during sign-in-records read: Worker not found.';

        it('ends once the script is no longer there, by the list of the scripts there are', async () => {
          const { A, clean, stateOf, retry, owed, listScripts } = await erasedWhileSilent();
          await clean(A);
          expect(listScripts).not.toHaveBeenCalled();
          removed.set(A, NOT_FOUND);
          await clean(A);
          await retry();
          expect([await stateOf(A), await owed(), listScripts.mock.calls.length]).toEqual(['done', 0, 1]);
        });

        it.each<[string, string, (A: string) => Promise<readonly string[]>]>([
          ['is on the list, as one just uploaded is that is not found everywhere yet', NOT_FOUND, async (A) => ['another', A]],
          ['is on the list, and answers those words itself', 'kept-copy: the app said Worker not found', async (A) => [A]],
          ['is on a list that cannot be read', NOT_FOUND, async () => { throw new Error('the list is not whole'); }],
          ['is not on a list that is empty', NOT_FOUND, async () => []],
        ])('stays named while the script is not found but %s, and ends once it answers', async (_what, words, list) => {
          const { A, clean, stateOf, retry, holds, owed, listScripts } = await erasedWhileSilent();
          listScripts.mockImplementation(() => list(A));
          removed.set(A, words);
          await clean(A);
          await retry();
          expect([await stateOf(A), await holds(A), await owed(), listScripts.mock.calls.length]).toEqual(['eligible', true, 1, 1]);
          removed.clear();
          signIn.without.clear();
          await clean(A);
          await retry();
          expect([await stateOf(A), await holds(A), await owed()]).toEqual(['done', false, 0]);
        });

        it('asks for that list once in a run, whatever it says and however many wait for it', async () => {
          const one = await erasedWhileSilent();
          const two = await erasedWhileSilent();
          for (const { A } of [one, two]) removed.set(A, NOT_FOUND);
          const listScripts = vi.fn(async () => { throw new Error('the list is not whole'); });
          await sweepScopeScriptCopies(
            { admin: host.admin, actor: staff, resolveRef: async (ref) => deployment(ref), listScripts },
            { tenantId: t, skip: (copy) => ![one.A, two.A].includes(copy.scriptRef), now: new Date(Date.now() + SCOPE_COPY_LEASE_MS + STALE_ROUTE_MS) });
          expect(listScripts).toHaveBeenCalledTimes(1);
          expect([await one.stateOf(one.A), await two.stateOf(two.A)]).toEqual(['eligible', 'eligible']);
        });

        it('stays named where no list can be asked for', async () => {
          const { sid, A, stateOf } = await erasedWhileSilent();
          removed.set(A, NOT_FOUND);
          await sweep(sid);
          expect(await stateOf(A)).toBe('eligible');
        });

        it('does not stop a move back there once it says so again', async () => {
          const { sid, a, A, clean, retry, holds, owed } = await erasedWhileSilent();
          await clean(A);
          // While it does not, the move is refused with a reason, as it is where nothing is owed.
          expect((await bind(sid, a)).body.detail).toMatch(/Push the app again/);
          signIn.without.clear();
          await retry();
          expect(await owed()).toBe(0);
          // The clean-up has not been back for the entry: still named, and nothing is there.
          const back = await bind(sid, a);
          expect([back.status, await routed(sid)], JSON.stringify(back.body)).toEqual([200, A]);
          expect([storeOf(A, sid).ids, await holds(A)]).toEqual([['first'], false]);
        });

        it('ends with the app, whose removal goes on naming the script until that is gone', async () => {
          const { sid, A, clean, stateOf, retry, owed, listScripts } = await erasedWhileSilent();
          await clean(A);
          await host.admin.archiveScope(staff, t, sid);
          const res = await post(`/tenants/${t}/scopes/${sid}/reap`, { backup: false });
          expect([res.status, res.body.signInRecordsLeft], JSON.stringify(res.body)).toEqual([200, [A]]);
          await retry();
          expect([await stateOf(A), await owed()]).toEqual(['done', 0]);
          const open = async () => (await ledger(sid)).filter(([, , state]) => state !== 'done').map(([ref]) => ref);
          // Neither down nor not found is gone: only the list says that.
          for (const [words, list] of [
            ['bad gateway', async () => ['another']],
            ['the app says: Worker not found.', async () => ['another', A]],
            [NOT_FOUND, async () => ['another', A]],
            [NOT_FOUND, async () => { throw new Error('the list is not whole'); }],
            [NOT_FOUND, async () => []],
          ] as const) {
            removed.set(A, words);
            listScripts.mockImplementationOnce(list as () => Promise<readonly string[]>);
            await clean(A);
            expect(await open(), words).toEqual([A]);
            listScripts.mockReset().mockResolvedValue(['another']);
          }
          removed.set(A, NOT_FOUND);
          await clean(A);
          expect(await open()).toEqual([]);
        });

        it('stays named too when staff discard the copy that was kept there', async () => {
          const { sid, A, stateOf, retry, holds, owed } = await erasedWhileSilent(async ({ sid: s, A: a, clean }) => {
            storeOf(a, s).revision++;
            await clean(a);
          });
          const res = await post(`/tenants/${t}/scopes/${sid}/kept-copy/resolve`, { script: A, action: 'discard', acknowledge: { discard: true } });
          expect(res.status, JSON.stringify(res.body)).toBe(200);
          await retry();
          expect([await stateOf(A), await holds(A), await owed()]).toEqual(['kept', true, 1]);
          signIn.without.clear();
          await retry();
          expect([await holds(A), await owed()]).toEqual([false, 0]);
        });
      });

      it('that changed is told as kept as well', async () => {
        const { sid, A, B, clean, stateOf } = await movedOn();
        signIn.without.set(A, silent);
        storeOf(A, sid).revision++;
        await clean(B);
        await clean(A);
        expect(await stateOf(A)).toBe('kept');
        const stages = (await host.admin.listOpsFailures(staff, { limit: 200 })).filter((f) => f.scopeId === sid).map((f) => f.stage);
        expect(stages.sort()).toEqual(['sign-in-not-compared', 'source-copy-kept']);
      });

      it.each([
        ['whose script says what it holds', {}],
        ['of an app that keeps no sign-in store', { first: [], fill: false }],
      ] as const)('%s goes, and nobody is told', async (_what, making) => {
        const owed = vi.spyOn(host.admin, 'owedErasures');
        for (const order of [0, 1]) {
          const { A, B, clean, stateOf, told } = await movedOn(making as Making);
          if ('first' in making) for (const ref of [A, B]) signIn.without.set(ref, silent);
          for (const script of order ? [A, B] : [B, A]) await clean(script);
          expect([await stateOf(A), await stateOf(B), await told()]).toEqual(['done', 'done', []]);
        }
        // The owed erasures are read for a script that does not say what it holds, and for no other.
        expect(owed).not.toHaveBeenCalled();
      });
    });

    it('stays while the script the scope runs on, which may say that records went there, cannot be asked', async () => {
      const { sid, from, to, go } = await carry();
      expect((await go()).status).toBe(200);
      signIn.without.set(from, () => new Response('not found', { status: 404 }));
      await sweepScopeScriptCopies(
        { admin: host.admin, actor: staff, resolveRef: async (ref) => (ref === to ? undefined : deployment(ref)) },
        { tenantId: t, scopeId: sid, now: new Date(Date.now() + SCOPE_COPY_LEASE_MS + STALE_ROUTE_MS) });
      expect((await ledger(sid)).find(([ref]) => ref === from)![2]).toBe('eligible');
    });

    it('of a scope that went back says nothing of the script it runs on again', async () => {
      const { sid, from, to, go } = await carry();
      const v1 = (await host.admin.getScopeRecord(staff, t, sid))!.verticalVersionId!;
      expect((await go()).status).toBe(200);
      expect((await bind(sid, v1)).status).toBe(200);
      signIn.without.set(from, () => new Response('not found', { status: 404 }));
      await sweep(sid);
      expect((await ledger(sid)).find(([ref, role]) => ref === to && role === 'source')![2]).toBe('kept');
      const res = await post(`/tenants/${t}/scopes/${sid}/kept-copy/resolve`, { script: to, action: 'discard', acknowledge: { discard: true } });
      expect(res.status, JSON.stringify(res.body)).toBe(200);
      expect((await rowsFor(sid)).map((r) => r.stage)).toEqual(['sign-in-missing']);
    });

    it('stays for a later sweep while its script cannot answer', async () => {
      const { sid, from, go } = await adopt();
      expect((await go()).status).toBe(200);
      signIn.without.set(from, () => new Response('bad gateway', { status: 502 }));
      await sweep(sid);
      expect(storeOf(from, sid).ids).toEqual(['first']);
      // A script that no longer hands them over, when records are known to have left it: they cannot be compared.
      signIn.without.set(from, () => new Response('not found', { status: 404 }));
      await sweep(sid);
      expect([storeOf(from, sid).ids, (await ledger(sid)).find(([ref]) => ref === from)![2]]).toEqual([['first'], 'eligible']);
      signIn.without.clear();
      await sweep(sid);
      expect((await signIn.held(from, t, sid)).people).toEqual([]);
    });

    it.each(TWO)('that %s wrote and never served, its mover gone, is taken away by the sweep', async (_what, make) => {
      const { sid, from, to, go } = await make();
      // It stops where it asks for its bind, and says nothing more.
      vi.spyOn(host.admin, 'bindScopeVersion').mockImplementation(() => new Promise(() => {}));
      void go();
      await vi.waitFor(() => expect(host.admin.bindScopeVersion).toHaveBeenCalled());
      vi.restoreAllMocks();
      expect((await signIn.held(to, t, sid)).people).toEqual(['member', 'owner']);
      expect((await go()).body.detail).toMatch(/another move of it to that script is under way/);
      await sweep(sid, new Date(Date.now() + SCOPE_COPY_LEASE_MS + 60_000));
      expect(await signIn.held(to, t, sid)).toEqual({ people: [], settings: {}, marks: { arrived: null, left: null } });
      expect((await signIn.held(from, t, sid)).people).toEqual(['member', 'owner']);
      expect(await routed(sid)).toBe(from);
      signIn.sealsRunOut();
      expect((await go()).status).toBe(200);
    });

    it('whose mover is gone stays named while nobody can tell whether its sign-in records are still there', async () => {
      const { sid, to, go } = await adopt();
      vi.spyOn(host.admin, 'bindScopeVersion').mockImplementation(() => new Promise(() => {}));
      void go();
      await vi.waitFor(() => expect(host.admin.bindScopeVersion).toHaveBeenCalled());
      vi.restoreAllMocks();
      signIn.run(to, t, 'CREATE TABLE notes (id TEXT)');
      signIn.run(to, t, "INSERT INTO notes VALUES ('x')");
      await sweep(sid, new Date(Date.now() + SCOPE_COPY_LEASE_MS + 60_000));
      expect([storeOf(to, sid).ids, (await ledger(sid)).find(([ref]) => ref === to)![2]]).toEqual([[], 'retained']);
    });

    describe('and the clean-up that comes for it', () => {
      const MINUTE = 60_000;
      const down = () => { throw new ControlPlaneError(503, 'app unreachable'); };
      /** What the move says to either end once its route changed gets lost. */
      const unheard = async (move: Move) => {
        hooks.seal = (_ref, act) => { if (act === 'leave' || act === 'open') down(); };
        expect((await move.go()).status).toBe(200);
        delete hooks.seal;
      };
      /** The move this store is shut by, or null. */
      const shutBy = async (ref: string, sid: ScopeId) => {
        const said = await deployment(ref).moveSeal(sid, { act: 'open', moveId: null });
        return said !== 'unfenced' && 'left' in said ? said.left : null;
      };
      const moveOf = async (sid: ScopeId) => (await host.admin.listScopeScriptCopies(staff, { tenantId: t, scopeId: sid })).reduce((id, c) => (c.moveId > id ? c.moveId : id), '');
      const stateOf = async (sid: ScopeId, ref: string) => (await host.admin.listScopeScriptCopies(staff, { tenantId: t, scopeId: sid })).filter((c) => c.scriptRef === ref && c.role === 'source').map((c) => c.state);
      const ended = (ref: string) => signIn.run(ref, t, 'SELECT value FROM ended_session').map((r) => r['value']);
      const end = (ref: string, value: string) => signIn.run(ref, t, "INSERT INTO ended_session VALUES ('sid', ?, 'i', '2026-01-02', '2026-01-02')", value);
      const routeTo = async (sid: ScopeId, versionId: string) => {
        await host.admin.bindScopeVersion(staff, t, sid, versionId);
        await host.admin.setScopeServingRef(staff, t, sid, null);
      };
      const versionOf = async (sid: ScopeId) => (await host.admin.getScopeRecord(staff, t, sid))!.verticalVersionId!;

      it('tells it again that it was left, and opens the copy that is served, at its first pass', async () => {
        const move = await carry();
        await unheard(move);
        expect([await shutBy(move.from, move.sid), await shutBy(move.to, move.sid)]).toEqual([null, await moveOf(move.sid)]);
        await sweep(move.sid, new Date());
        expect([await shutBy(move.from, move.sid), await shutBy(move.to, move.sid)]).toEqual([await moveOf(move.sid), null]);
        expect([storeOf(move.from, move.sid).ids, await stateOf(move.sid, move.from)]).toEqual([['first'], ['eligible']]);
      });

      it.each<[string, (m: Move) => string, string]>([['the copy it is for', (m) => m.from, 'leave'], ['the copy that is served', (m) => m.to, 'open']])(
        'fails, and removes nothing, while %s does not answer', async (_what, which, verb) => {
          const move = await carry();
          await unheard(move);
          hooks.seal = (ref, act) => { if (ref === which(move) && act === verb) down(); };
          expect(await sweep(move.sid)).toMatchObject({ failed: 1 });
          expect([storeOf(move.from, move.sid).ids, await stateOf(move.sid, move.from)]).toEqual([['first'], ['eligible']]);
        });

      it('waits for what may still reach it from when it was left, however late that was', async () => {
        vi.useFakeTimers({ toFake: ['Date'] });
        const move = await carry();
        await unheard(move);
        const at = Date.now() + SCOPE_COPY_LEASE_MS + STALE_ROUTE_MS;
        vi.setSystemTime(at);
        await sweep(move.sid, new Date());
        end(move.from, 'late');
        vi.setSystemTime(at + STALE_ROUTE_MS - MINUTE);
        await sweep(move.sid, new Date());
        expect([storeOf(move.from, move.sid).ids, ended(move.to)]).toEqual([['first'], ['late']]);
        vi.setSystemTime(at + STALE_ROUTE_MS);
        await sweep(move.sid, new Date());
        expect([storeOf(move.from, move.sid).ids, await stateOf(move.sid, move.from)]).toEqual([[], ['done']]);
      });

      it('waits from then also where a later move back was made there and did not land', async () => {
        vi.useFakeTimers({ toFake: ['Date'] });
        const move = await carry();
        const before = await versionOf(move.sid);
        await unheard(move);
        const at = Date.now() + SCOPE_COPY_LEASE_MS + STALE_ROUTE_MS;
        vi.setSystemTime(at);
        await deployment(move.from).moveSeal(move.sid, { act: 'leave', moveId: await moveOf(move.sid) });
        vi.spyOn(host.admin, 'bindScopeVersion').mockRejectedValueOnce(new ControlPlaneError(412, 'scope binding changed'));
        expect((await bind(move.sid, before)).status).toBe(412);
        expect([await routed(move.sid), storeOf(move.from, move.sid).ids]).toEqual([move.to, []]);
        vi.setSystemTime(at + STALE_ROUTE_MS - MINUTE);
        await sweep(move.sid, new Date());
        expect(await stateOf(move.sid, move.from)).toContain('eligible');
        end(move.from, 'late');
        vi.setSystemTime(at + STALE_ROUTE_MS);
        await sweep(move.sid, new Date());
        expect([ended(move.to), await stateOf(move.sid, move.from)]).toEqual([['late'], ['done']]);
      });

      it.each<[string, (m: Move) => Promise<void>]>([
        ['where the script the scope runs on lacks what the move brought', async (move) => {
          beforeBind(move.sid, () => {
            for (const table of ['identity', 'owner_of_record', 'scope_config', 'site', 'substrat_scope_carry']) signIn.run(move.to, t, `DELETE FROM ${table}`);
          });
          expect((await move.go()).status).toBe(200);
          await sweep(move.sid, new Date());
        }],
        ['where a move back found it changed and was refused', async (move) => {
          const before = await versionOf(move.sid);
          await unheard(move);
          Object.assign(storeOf(move.from, move.sid), { ids: ['first', 'second'], revision: storeOf(move.from, move.sid).revision + 1 });
          expect(await bind(move.sid, before)).toMatchObject({ status: 409, body: { detail: expect.stringMatching(/changed after the scope was moved off it.*settles it, once it is marked as kept, which takes some minutes; then move/) } });
          const discard = { script: move.from, action: 'discard', acknowledge: { discard: true }, expect: { loadStamp: null, revision: null, signInRecords: null } };
          expect(await post(`/tenants/${t}/scopes/${move.sid}/kept-copy/resolve`, discard))
            .toMatchObject({ status: 409, body: { detail: expect.stringMatching(/changed after the scope was moved off it.*can be resolved in some minutes. Nothing was discarded/) } });
        }],
      ])('is kept for staff only when nothing more can reach it, and sends on what does until then: %s', async (_what, make) => {
        const move = await carry();
        await make(move);
        end(move.from, 'late');
        await sweep(move.sid);
        expect([ended(move.to), await stateOf(move.sid, move.from)]).toEqual([['late'], ['kept']]);
      });

      it.each<[string, (ref: string, sid: ScopeId) => unknown, string]>([
        ['stays as long as its store says it is not shut', async (ref, sid) => {
          signIn.sealsRunOut();
          const at = (await deployment(ref).loadMarker(sid)) as LoadMarker;
          expect(await deployment(ref).moveSeal(sid, { act: 'seal', moveId: ulid(), ms: MINUTE, expect: at })).toEqual({ done: true });
        }, 'eligible'],
        ['is shut by it where nothing of the move is held there any more', () => signIn.sealsRunOut(), 'done'],
        ['goes by the lease alone where its store is from before it said so', (ref) => signIn.unsealed.add(ref), 'done'],
        ['goes by the lease alone where its store says so and the routes in front of it are older', (ref) => { signIn.unsealed.add(ref); signIn.unsealedNewer.add(ref); }, 'done'],
      ])('%s', async (_what, make, state) => {
        const move = await carry();
        await unheard(move);
        await make(move.from, move.sid);
        await sweep(move.sid);
        expect(await stateOf(move.sid, move.from)).toEqual([state]);
      });

      /** An old copy nothing of its move is held in any more, so that the clean-up shuts it itself. And where the scope ran before. */
      const unshut = async () => {
        const move = await carry();
        const before = await versionOf(move.sid);
        await unheard(move);
        signIn.sealsRunOut();
        return { move, before, shut: () => shutBy(move.from, move.sid) };
      };

      it.each<[string, (at: Store) => void]>([
        ['a write', (at) => { at.revision++; }],
        ['a load', (at) => { at.loadStamp = ulid(); }],
      ])('is not shut by it over %s that lands once it was read, and is by the next pass, which reads again', async (_what, land) => {
        const { move, shut } = await unshut();
        hooks.seal = (ref, act) => { if (ref === move.from && act === 'seal') { delete hooks.seal; land(storeOf(move.from, move.sid)); } };
        await sweep(move.sid, new Date());
        expect([await shut(), await stateOf(move.sid, move.from)]).toEqual([null, ['eligible']]);
        await sweep(move.sid, new Date());
        expect(await shut()).toBe(await moveOf(move.sid));
      });

      it.each<[string, (move: Move, back: () => Promise<void>) => void, number]>([
        ['in the same pass', (_m, back) => { hooks.sealed = async (_ref, act) => { if (act === 'seal') { delete hooks.sealed; await back(); } }; }, 0],
        ['by the next pass, where this one died with it held', (move, back) => {
          hooks.sealed = async (_ref, act) => { if (act === 'seal') { delete hooks.sealed; await back(); hooks.seal = (ref, next) => { if (ref === move.from && next === 'leave') down(); }; } };
        }, 1],
        ['by the next pass, where this one died with it left', (move, back) => {
          hooks.sealed = async (_ref, act) => { if (act === 'seal') { delete hooks.sealed; await back(); hooks.sealed = (ref, next) => { if (ref === move.from && next === 'leave') down(); }; } };
        }, 1],
      ])('is let go of %s when the scope is served from it again', async (_what, make, failed) => {
        const { move, before, shut } = await unshut();
        make(move, () => routeTo(move.sid, before));
        expect(await sweep(move.sid, new Date())).toMatchObject({ failed });
        delete hooks.seal;
        delete hooks.sealed;
        if (failed) await sweep(move.sid, new Date());
        const at = (await deployment(move.from).loadMarker(move.sid)) as LoadMarker;
        expect([await shut(), await routed(move.sid), at.shutSince]).toEqual([null, move.from, null]);
        // Nor is it held: another move may take it.
        expect(await deployment(move.from).moveSeal(move.sid, { act: 'seal', moveId: ulid(), ms: MINUTE, expect: at })).toEqual({ done: true });
      });

      describe('is shut by it under the mark of its move', () => {
        /** The directory's marks of moves: one at a time, given again to the move that holds it, and ended by nothing but its release here. */
        let standing: string | null;
        let given: string[];
        beforeEach(() => {
          [standing, given] = [null, []];
          Object.assign(host.admin, {
            markScopeMove: async (_a: unknown, _t: unknown, _s: unknown, moveId: string) => {
              if (standing !== null && standing !== `move:${moveId}`) return { refused: 'moving' };
              given.push(moveId);
              return { mark: (standing = `move:${moveId}`) };
            },
            releaseScopeSettings: async (_a: unknown, _t: unknown, _s: unknown, mark: string) => { if (standing === mark) standing = null; },
          });
        });
        afterEach(() => { for (const verb of ['markScopeMove', 'releaseScopeSettings'] as const) delete host.admin[verb]; });

        it('which stands until it is left, is let go of then, and is asked for by no pass that has nothing to shut', async () => {
          const { move, shut } = await unshut();
          [standing, given] = [null, []]; // the bind ended the move's own
          const during: unknown[] = [];
          const note = (ref: string, act: string) => { if (ref === move.from && given.length && act !== 'open') during.push([act, standing]); };
          hooks.sealed = async (ref, act) => note(ref, act);
          await sweep(move.sid, new Date());
          const id = await moveOf(move.sid);
          const own = `move:${given[0]}`;
          expect([during, await shut(), standing, given.length]).toEqual([[['seal', own], ['leave', own]], id, null, 1]);
          await sweep(move.sid, new Date());
          expect([given.length, await stateOf(move.sid, move.from)]).toEqual([1, ['eligible']]);
        });

        it('and not at all while another move has the scope, nor where the scope came back before the mark was given', async () => {
          const { move, before, shut } = await unshut();
          standing = 'move:another';
          expect(await sweep(move.sid, new Date())).toMatchObject({ failed: 0 });
          expect([await shut(), standing, await stateOf(move.sid, move.from)]).toEqual([null, 'move:another', ['eligible']]);
          standing = null;
          const give = host.admin.markScopeMove!;
          host.admin.markScopeMove = async (...args) => { await routeTo(move.sid, before); return give(...args); };
          const acts: string[] = [];
          hooks.sealed = async (ref, act) => { if (ref === move.from) acts.push(act); };
          await sweep(move.sid, new Date());
          expect([acts.includes('seal'), await shut(), standing]).toEqual([false, null, null]);
        });

        it('also after a pass that died with the mark standing, once that has ended by itself', async () => {
          const { move, shut } = await unshut();
          [standing, given] = [null, []]; // the bind ended the move's own
          const release = host.admin.releaseScopeSettings!;
          host.admin.releaseScopeSettings = async () => down();
          hooks.seal = (ref, act) => { if (ref === move.from && act === 'seal') down(); };
          expect(await sweep(move.sid, new Date())).toMatchObject({ failed: 1 });
          const id = await moveOf(move.sid);
          expect([standing, await shut()]).toEqual([`move:${given[0]}`, null]);
          host.admin.releaseScopeSettings = release;
          delete hooks.seal;
          expect(await sweep(move.sid, new Date())).toMatchObject({ failed: 0 });
          expect([given.length, await shut()]).toEqual([1, null]);
          standing = null;
          await sweep(move.sid, new Date());
          expect([given.length, standing, await shut()]).toEqual([2, null, id]);
        });

        const wiped = (move: Move) => storeOf(move.from, move.sid).ids.length === 0;
        const landed = async () => {
          const move = await carry();
          const before = await versionOf(move.sid);
          expect((await move.go()).status).toBe(200);
          [standing, given] = [null, []]; // the bind ended the move's own
          return { move, before };
        };

        it('and emptied under it, asked for only then', async () => {
          const { move } = await landed();
          await sweep(move.sid, new Date());
          expect([given, standing, wiped(move)]).toEqual([[], null, false]);
          const during: unknown[] = [];
          hooks.wipe = () => void during.push(standing);
          signIn.before = (ref, op) => { if (ref === move.from && op === 'clear') during.push(standing); };
          await sweep(move.sid);
          signIn.before = undefined;
          expect([during, given.length, standing, wiped(move), await stateOf(move.sid, move.from)]).toEqual([given.map((id) => `move:${id}`), 2, null, true, ['done']]);
        });

        it('and not emptied while another move has the scope, nor where the scope came back before the mark was given', async () => {
          const { move, before } = await landed();
          standing = 'move:another';
          await sweep(move.sid);
          expect([wiped(move), standing, await stateOf(move.sid, move.from)]).toEqual([false, 'move:another', ['eligible']]);
          standing = null;
          const give = host.admin.markScopeMove!;
          host.admin.markScopeMove = async (...args) => { await routeTo(move.sid, before); return give(...args); };
          expect(await sweep(move.sid)).toMatchObject({ failed: 0 });
          expect([wiped(move), standing, await routed(move.sid)]).toEqual([false, null, move.from]);
        });

        it('and its sign-in records go under a mark too, in a later pass where the scope is moved right after the wipe', async () => {
          const { move } = await landed();
          const give = host.admin.markScopeMove!;
          host.admin.markScopeMove = async (...args) => (given.length === 1 ? { refused: 'moving' } : give(...args));
          expect(await sweep(move.sid)).toMatchObject({ failed: 0 });
          expect([wiped(move), (await signIn.held(move.from, t, move.sid)).people, await stateOf(move.sid, move.from)]).toEqual([true, ['member', 'owner'], ['eligible']]);
          host.admin.markScopeMove = give;
          await sweep(move.sid);
          expect([(await signIn.held(move.from, t, move.sid)).people, await stateOf(move.sid, move.from)]).toEqual([[], ['done']]);
        });

        it('which stands on where the wipe gave no answer, as it may still run, and keeps later passes off until it ends', async () => {
          const { move } = await landed();
          hooks.wipe = () => down();
          expect(await sweep(move.sid)).toMatchObject({ failed: 1 });
          expect([standing, wiped(move)]).toEqual([`move:${given[0]}`, false]);
          delete hooks.wipe;
          await sweep(move.sid);
          expect([given.length, wiped(move), await stateOf(move.sid, move.from)]).toEqual([1, false, ['eligible']]);
          standing = null;
          await sweep(move.sid);
          expect([standing, wiped(move), await stateOf(move.sid, move.from)]).toEqual([null, true, ['done']]);
        });

        it('and the wipe names the time it is good for, inside the mark, so that one refused as too late is made again', async () => {
          const { move } = await landed();
          const named: number[] = [];
          hooks.wipe = (_ref, notAfter) => {
            named.push(Date.parse(notAfter!) - Date.now());
            if (named.length === 1) throw new ControlPlaneError(400, 'too late');
          };
          expect(await sweep(move.sid)).toMatchObject({ failed: 1 });
          expect([standing, wiped(move), await stateOf(move.sid, move.from)]).toEqual([null, false, ['eligible']]);
          await sweep(move.sid);
          expect([wiped(move), await stateOf(move.sid, move.from)]).toEqual([true, ['done']]);
          for (const ms of named) expect(ms > AUDITED_CALL_DEADLINE_MS - 5_000 && ms <= UNDER_MARK_MS).toBe(true);
        });

        it.each([['a store', false], ['one behind routes', true]])('and %s from before it could say since when it is shut is given no such time', async (_what, newer) => {
          const { move } = await landed();
          signIn.unsealed.add(move.from);
          if (newer) signIn.unsealedNewer.add(move.from);
          const named: unknown[] = [];
          hooks.wipe = (_ref, notAfter) => void named.push(notAfter);
          await sweep(move.sid);
          expect([named, wiped(move)]).toEqual([[undefined], true]);
        });
      });

      it('goes by with nobody told where all that changed there as the route did is that somebody was erased', async () => {
        const move = await carry();
        beforeBind(move.sid, () => {
          signIn.set(move.to, t, move.sid, 'THEIRS', 'x');
          signIn.run(move.from, t, "INSERT INTO person_erased VALUES (?, 'member')", move.sid);
          signIn.run(move.from, t, "DELETE FROM identity WHERE scope_id = ? AND principal = 'member'", move.sid);
        });
        expect((await move.go()).status).toBe(200);
        await sweep(move.sid);
        expect([await stateOf(move.sid, move.from), await rowsFor(move.sid), (await signIn.held(move.to, t, move.sid)).people]).toEqual([['done'], [], ['owner']]);
      });

      it('sends nothing on, and removes nothing, where the scope is moved while it reads', async () => {
        const move = await carry();
        const before = await versionOf(move.sid);
        expect((await move.go()).status).toBe(200);
        end(move.from, 'late');
        signIn.after = async (ref, op) => {
          if (ref !== move.from || op !== 'read') return;
          signIn.after = undefined;
          await routeTo(move.sid, before);
        };
        expect(await sweep(move.sid)).toMatchObject({ failed: 0 });
        expect([ended(move.to), storeOf(move.from, move.sid).ids, await stateOf(move.sid, move.from)]).toEqual([[], ['first'], ['eligible']]);
      });

      it('judges by when its pass began: what comes after it read the sign-ins is sent on by the next', async () => {
        vi.useFakeTimers({ toFake: ['Date'] });
        const move = await carry();
        expect((await move.go()).status).toBe(200);
        const lease = Date.parse((await host.admin.listScopeScriptCopies(staff, { tenantId: t, scopeId: move.sid })).find((c) => c.role === 'source')!.leaseUntil!);
        vi.setSystemTime(lease + STALE_ROUTE_MS - 1);
        signIn.after = (ref, op) => {
          if (ref !== move.from || op !== 'read') return;
          signIn.after = undefined;
          vi.setSystemTime(Date.now() + MINUTE);
          end(move.from, 'between');
        };
        const pass = () => sweepScopeScriptCopies({ admin: host.admin, actor: staff, resolveRef: async (ref) => deployment(ref) }, { tenantId: t, scopeId: move.sid });
        await pass();
        expect(storeOf(move.from, move.sid).ids).toEqual(['first']);
        await pass();
        expect([storeOf(move.from, move.sid).ids, ended(move.to)]).toEqual([[], ['between']]);
      });

      it('leaves a copy that is served again open, whenever what the move said of it arrives', async () => {
        const move = await carry();
        const before = await versionOf(move.sid);
        await unheard(move);
        await routeTo(move.sid, before);
        await sweep(move.sid, new Date());
        await deployment(move.from).moveSeal(move.sid, { act: 'leave', moveId: await moveOf(move.sid) });
        expect([await shutBy(move.from, move.sid), storeOf(move.from, move.sid).ids]).toEqual([null, ['first']]);
      });

      it('opens it again when the scope is routed back to it while it is being told', async () => {
        const move = await carry();
        const before = await versionOf(move.sid);
        await unheard(move);
        hooks.sealed = async (_ref, act) => {
          if (act !== 'leave') return;
          delete hooks.sealed;
          await routeTo(move.sid, before);
        };
        await sweep(move.sid);
        expect([await shutBy(move.from, move.sid), storeOf(move.from, move.sid).ids]).toEqual([null, ['first']]);
      });

      it.each([true, false])('sends the sessions ended there to where the scope runs by now, with anyone signing in %s', async (fill) => {
        if (!fill) hooks.seat = 'unknown';
        const move = await carry({ fill });
        expect((await move.go()).status).toBe(200);
        const on = await move.of.version('1.2.0');
        expect((await bind(move.sid, on)).status).toBe(200);
        end(move.from, 'late');
        await sweep(move.sid, new Date());
        expect(ended(move.of.ref(on))).toEqual(['late']);
      });

      it('goes on, and tells staff once, where the script the scope runs on is too old to take them', async () => {
        const move = await carry();
        expect((await move.go()).status).toBe(200);
        signIn.run(move.to, t, 'DROP TABLE ended_session');
        end(move.from, 'late');
        await sweep(move.sid, new Date());
        await sweep(move.sid);
        expect([storeOf(move.from, move.sid).ids, (await rowsFor(move.sid)).map((r) => r.stage)]).toEqual([[], ['sign-in-ends-not-taken']]);
      });

      it('goes by with nobody told when the scope came back to it since and went on again', async () => {
        const move = await carry();
        const before = await versionOf(move.sid);
        expect((await move.go()).status).toBe(200);
        const after = await versionOf(move.sid);
        for (const to of [before, after]) expect((await bind(move.sid, to)).status).toBe(200);
        expect(await stateOf(move.sid, move.from)).toEqual(['eligible', 'eligible']);
        const first = (await host.admin.listScopeScriptCopies(staff, { tenantId: t, scopeId: move.sid })).filter((c) => c.scriptRef === move.from && c.role === 'source').sort((a, b) => (a.moveId < b.moveId ? -1 : 1))[0]!;
        const only = (pick: boolean) => sweepScopeScriptCopies({ admin: host.admin, actor: staff, resolveRef: async (ref) => deployment(ref) },
          { tenantId: t, scopeId: move.sid, now: new Date(Date.now() + SCOPE_COPY_LEASE_MS + STALE_ROUTE_MS), skip: (c) => (c.moveId === first.moveId) !== pick });
        await only(true);
        expect([storeOf(move.from, move.sid).ids, (await stateOf(move.sid, move.from)).sort()]).toEqual([['first'], ['done', 'eligible']]);
        await only(false);
        expect([storeOf(move.from, move.sid).ids, await stateOf(move.sid, move.from)]).toEqual([[], ['done', 'done']]);
        expect((await host.admin.listOpsFailures(staff, { limit: 200 })).filter((f) => f.scopeId === move.sid)).toEqual([]);
      });

      it('leaves it alone while it holds what a move back loaded and did not finish', async () => {
        const move = await carry();
        const before = await versionOf(move.sid);
        expect((await move.go()).status).toBe(200);
        vi.spyOn(host.admin, 'bindScopeVersion').mockImplementation(() => new Promise(() => {}));
        void bind(move.sid, before);
        await vi.waitFor(() => expect(host.admin.bindScopeVersion).toHaveBeenCalled());
        vi.restoreAllMocks();
        const rows = { admin: host.admin, actor: staff, resolveRef: async (ref: string) => deployment(ref) };
        const pass = (ms: number) => retryScopeScriptCopies(rows, 100, t, undefined, move.sid, undefined, new Date(Date.now() + ms));
        expect(await pass(SCOPE_COPY_LEASE_MS + STALE_ROUTE_MS)).toMatchObject({ done: 0, failed: 0 });
        expect([storeOf(move.from, move.sid).ids, await stateOf(move.sid, move.from)]).toEqual([['first'], ['eligible']]);
        // Once that move is over, what it loaded goes first, and then the entry of the copy it was loaded over.
        await sweep(move.sid);
        expect([storeOf(move.from, move.sid).ids, await stateOf(move.sid, move.from)]).toEqual([[], ['done']]);
        expect((await host.admin.listOpsFailures(staff, { limit: 200 })).filter((f) => f.scopeId === move.sid)).toEqual([]);
      });

      it('reads where the scope runs once a move that died can no longer change it', async () => {
        const move = await carry();
        const real = host.admin.bindScopeVersion.bind(host.admin);
        let args: Parameters<typeof real> | undefined;
        vi.spyOn(host.admin, 'bindScopeVersion').mockImplementation((...given) => ((args = given), new Promise(() => {})));
        void move.go();
        await vi.waitFor(() => expect(args).toBeDefined());
        vi.restoreAllMocks();
        // The directory had let the bind through, and it lands as its mark ends.
        host.admin.releaseScopeSettings = async () => {
          if (!args) return;
          const [actor, tenant, scope, version, { confirmMove: _, ...opts } = {}] = args;
          args = undefined;
          await real(actor, tenant, scope, version, opts);
        };
        try {
          await sweep(move.sid, new Date(Date.now() + SCOPE_COPY_LEASE_MS + MINUTE));
        } finally {
          delete host.admin.releaseScopeSettings;
        }
        expect([await routed(move.sid), storeOf(move.to, move.sid).ids, await shutBy(move.to, move.sid)]).toEqual([move.to, ['first'], null]);
      });
    });
  });
});

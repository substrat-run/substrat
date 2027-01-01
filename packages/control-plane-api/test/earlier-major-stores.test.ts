import { createControlPlaneApi } from './setup/build-fixtures.js';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { SqliteScopeHost } from '@substrat-run/adapter-sqlite';
import { retryOwedDependentErasures, scopeNotHeldRefusal, ulid, webCryptoSecretBox } from '@substrat-run/kernel';
import { dataSubjectId, platformActorId, scopeId, storePersonActors, tenantId, type ScopeDumpTable, type ScopeId, type SubjectShredReceipt } from '@substrat-run/contracts';
import { ControlPlaneError, createR2BackupStore, createWfpUploader, DEV_ACTOR_HEADER, erasePersonAtScope, UNSAFE_devPlatformActorAuth, type VerticalClient } from '../src/index.js';
import { SCOPE_STORE_BINDING, heldManifest } from './held-manifest.js';
import { SIGN_IN_BINDING, SignInStores } from './helpers/sign-in-stores.js';
import { OTHER_SCRIPT_DEADLINE_MS, OTHER_SCRIPTS_RUN_MS, OTHER_SCRIPTS_TRY_MS } from '../src/other-scripts.js';
import { REAP_SCRIPTS_PER_RUN } from '../src/scope-scripts.js';
import { expectOwed } from './helpers/owed.js';
import { fakeBucket } from './fake-r2-bucket.js';
import { fakeStoreDriver, platformOver } from './helpers/store-fakes.js';
import { NO_SERVICE_ACCOUNTS } from './no-service-accounts.js';

/**
 * An install with no script on record: its erasure and its reap ask every script of the app that may hold it, the
 * earlier majors' and the prod version's own as well as the newest. Apps are pushed, promoted and listed through the routes; only what an
 * app itself writes is put in its stores directly.
 */
describe('an install with no script on record, of an app with more scripts than it resolves to', () => {
  const staff = platformActorId.parse(ulid());
  const headers = { [DEV_ACTOR_HEADER]: staff, 'content-type': 'application/json' };
  const t = tenantId.parse(ulid());
  const NOT_FOUND = 'app is not reachable: Worker not found.';

  /** The rows of each script's store, by whom they are about, as `<script> <scope>`. */
  const stores = new Map<string, string[]>();
  const rowsOf = (ref: string, sid: string) => stores.get(`${ref} ${sid}`) ?? [];
  const signIn = new SignInStores();
  /** The stamp of the last load into a script's store, and how many there were. */
  const loads = new Map<string, { loadStamp: string | null; revision: number }>();
  const markerOf = (ref: string, sid: string) => {
    const { loadStamp, revision } = loads.get(`${ref} ${sid}`) ?? { loadStamp: null, revision: 0 };
    return { loadStamp, revision: String(revision) };
  };
  /** What a script answers instead of doing what it is asked. */
  const failing = new Map<string, ControlPlaneError>();
  const unresolved = new Set<string>();
  /** The time it is stands still from here on, but for what a script takes: no test waits for a limit, or depends on how fast it runs. */
  const stopClock = () => void vi.useFakeTimers({ toFake: ['Date'], now: Date.now() + 1000 });
  const passes = (ms: number) => void (vi.isFakeTimers() && vi.setSystemTime(Date.now() + ms));
  /** How long a script takes to redact, in ms of that clock. */
  const slow = new Map<string, number>();
  /** A script that takes a call and never answers it. */
  const hanging = new Set<string>();
  /**
   * The deadline the tests with one give, which no script that answers can meet on any machine. It is armed just before
   * a call is made, so a hanging script ends the one of its own call at once.
   */
  const HANG_MS = 20_000;
  let deadline: (() => void) | undefined;
  beforeEach(() => {
    const real = globalThis.setTimeout;
    vi.spyOn(globalThis, 'setTimeout').mockImplementation(((run: () => void, ms?: number, ...args: unknown[]) => {
      if (ms === HANG_MS) deadline = run;
      return real(run, ms, ...(args as []));
    }) as typeof setTimeout);
  });
  /** The only table with a row in a script, of the platform's own. */
  const onlyIn = new Map<string, string>();
  /** A script whose only rows are in a table named as one behind the text index 'catalog', and whether that is an index. */
  const catalogIn = new Map<string, 'an index' | 'ordinary'>();
  /** Whether Cloudflare refuses an upload. */
  let uploadsFail = false;
  /** What a script cannot say, as `<script> <what>`. */
  const silent = new Set<string>();
  /** The store of a script that was wiped once its data had gone to another, and which. */
  const carriedTo = new Map<string, string>();
  /** A script from before it could say what it holds, and the status it answers with. */
  const tooOld = new Map<string, number>();
  /** What the stored requests of a script ask for. */
  let requestKind = 'send-mail';
  /** Scripts from before a person's logins could be read. */
  const noLogins = new Set<string>();
  const calls: string[] = [];
  /** What a script's people door does. */
  const people: { door?: (ref: string, sid: string, who: string) => { logins: number; seats: number } } = {};
  /** The dispatch namespace's own list of scripts, where the control plane has one. */
  let listed: (() => Promise<string[]>) | undefined;

  const deployment = (ref: string): VerticalClient => {
    const asked = (what: string): void | Promise<never> => {
      calls.push(`${ref} ${what}`);
      if (hanging.has(ref) || hanging.has(`${ref} ${what}`)) {
        passes(200);
        const ends = deadline;
        queueMicrotask(() => ends?.());
        return new Promise(() => undefined);
      }
      const error = failing.get(ref);
      if (error) throw error;
      if (silent.has(`${ref} ${what}`)) throw new ControlPlaneError(503, 'app unreachable');
    };
    return {
      ...NO_SERVICE_ACCOUNTS,
      ...signIn.sealsOf(ref, (sid) => markerOf(ref, sid)),
      scriptRef: ref,
      signInRecords: (async (...args: Parameters<VerticalClient['signInRecords']>) => {
        await asked(`sign-in ${args[0]}`);
        return signIn.of(ref).signInRecords(...args);
      }) as VerticalClient['signInRecords'],
      personLogins: async ({ scopeId: sid, principal }: { scopeId: string; principal: string }) => {
        await asked('logins');
        // As the client says it of a deployment pushed before the route.
        if (noLogins.has(ref)) throw new ControlPlaneError(501, `scope ${sid}'s deployment predates reading a person's logins — push the app again and retry`);
        return signIn.run(ref, t, 'SELECT sub FROM identity WHERE scope_id = ? AND principal = ? ORDER BY sub', sid, principal).map((r) => String(r['sub']));
      },
      erasePerson: async ({ scopeId: sid, principal }: { scopeId: string; principal: string }) => {
        await asked('door');
        return people.door!(ref, sid, principal);
      },
      keptCopy: async () => null,
      listScopeTables: async (sid: string) => {
        await asked('tables');
        if (tooOld.has(ref)) throw new ControlPlaneError(tooOld.get(ref)!, 'no such route');
        if (carriedTo.has(ref) || !stores.has(`${ref} ${sid}`)) throw new ControlPlaneError(409, scopeNotHeldRefusal(scopeId.parse(sid)));
        if (catalogIn.has(ref)) return ['', '_data', '_idx', '_content', '_docsize', '_config'].map((of) => ({ name: `catalog${of}`, rowCount: of === '_content' ? 1 : 0, system: false }))
          .concat(onlyIn.has(ref) ? [{ name: onlyIn.get(ref)!, rowCount: 1, system: true }] : []);
        if (onlyIn.has(ref)) return [{ name: onlyIn.get(ref)!, rowCount: 1, system: true }];
        return [{ name: '_substrat_migrations', rowCount: 1, system: true }, { name: 'books', rowCount: rowsOf(ref, sid).length, system: false }];
      },
      queryScope: async () => {
        await asked('schema');
        return { columns: ['name'], rows: catalogIn.get(ref) === 'an index' ? [['catalog']] : [] };
      },
      readTombstoneTable: async () => {
        await asked('mark');
        const to = carriedTo.get(ref);
        return { table: '_substrat_meta', columns: ['key', 'value'], rows: to ? [['carried_away', JSON.stringify({ to, at: '2026-10-03T00:00:00.000Z' })]] : [] };
      },
      readScopeTable: async (sid: string, { table }: { table: string }) => {
        await asked('rows');
        const rows = onlyIn.get(ref) === table ? rowsOf(ref, sid).map((_, i) => [`r${i}`, requestKind]) : [];
        return { table, columns: ['id', 'kind'], rows, rowCount: rows.length };
      },
      loadMarker: async (sid: string) => markerOf(ref, sid),
      databaseSize: async () => 1024,
      exportScopeStamped: async (sid: string) => ({
        tables: [{ name: 'books', ddl: 'CREATE TABLE books (who TEXT)', columns: ['who'], rows: rowsOf(ref, sid).map((who) => [who]) }], ...markerOf(ref, sid),
      }),
      restoreScope: async (_t: string, sid: string, dump: ScopeDumpTable[], opts?: { loadStamp?: string }) => {
        stores.set(`${ref} ${sid}`, dump[0]!.rows.map(([who]) => String(who)));
        loads.set(`${ref} ${sid}`, { loadStamp: opts?.loadStamp ?? null, revision: Number(markerOf(ref, sid).revision) + 1 });
        return { tables: dump.length };
      },
      exportScope: async (sid: string): Promise<ScopeDumpTable[]> => [
        { name: 'books', ddl: 'CREATE TABLE books (who TEXT)', columns: ['who'], rows: rowsOf(ref, sid).map((who) => [who]) },
      ],
      redactSubject: async (sid: string, subject: string) => {
        await asked('redact');
        passes(slow.get(ref) ?? 0);
        const before = rowsOf(ref, sid);
        stores.set(`${ref} ${sid}`, before.filter((who) => who !== subject));
        return { events: before.filter((who) => who === subject).length, intents: 0, jobRuns: 0, idempotencyResults: 0, intentIds: [], vertical: { verticalRows: [], hookRows: [], unreachedEntities: [] } };
      },
      deleteScope: async ({ scopeId: sid }: { scopeId: string }) => {
        await asked('delete');
        stores.delete(`${ref} ${sid}`);
      },
    } as unknown as VerticalClient;
  };

  let dir: string;
  let host: SqliteScopeHost;
  let app: ReturnType<typeof createControlPlaneApi>;
  const post = (path: string, body: unknown = {}) => app.request(path, { method: 'POST', headers, body: JSON.stringify(body) });
  const ok = async (res: Response, status = 200) => expect(res.status, await res.clone().text()).toBe(status);
  const servingRef = async (slug: string) => (await host.admin.verticalServing(staff, slug))!.ref;

  let n = 0;
  /**
   * An app served from a script of its own for each of `versions`' majors, and an install recorded before the
   * first. `scripts` are those, oldest first, and `own` is the prod version's own. With `unserved` the first promote
   * serves nothing when the install is recorded, and is made again after. With `adopted` the install is put on record
   * as running in the newest script, where nothing of it is. `owns` is each version's own script. `unserved: 'always'`:
   * no promote ever serves anything.
   */
  const world = async (versions = ['1.0.0', '2.0.0'], { bare = false, unserved = false, adopted = false }: { bare?: boolean; unserved?: boolean | 'always'; adopted?: boolean } = {}) => {
    const name = `desk-${++n}`;
    const pushed: string[] = [];
    let slug = '';
    for (const version of versions) {
      const form = new FormData();
      form.set('manifest', JSON.stringify(await heldManifest({
        version, entry: 'worker.js', compatibilityDate: '2025-01-01', doClasses: ['ScopeDO', SIGN_IN_BINDING.class_name],
        bindings: [SCOPE_STORE_BINDING, SIGN_IN_BINDING],
        digests: { manifest: `m-${version}`, permission: 'p1', migration: 'g1' },
        registry: { permissions: [], roles: [], entityGrants: [] },
      })));
      form.set('tenant', 'acme');
      form.set('worker.js', new Blob(['export default {}'], { type: 'application/javascript+module' }), 'worker.js');
      const res = await app.request(`/verticals/${name}/deploy`, { method: 'POST', headers: { [DEV_ACTOR_HEADER]: staff }, body: form });
      await ok(res, 201);
      const version_ = (await res.json()) as { id: string; verticalSlug: string };
      pushed.push(version_.id);
      slug = version_.verticalSlug;
    }
    const promote = (versionId: string) => post(`/verticals/${encodeURIComponent(slug)}/channels/prod/promote`, { versionId });
    if (unserved) {
      uploadsFail = true;
      await ok(await promote(pushed[0]!), 502);
      uploadsFail = false;
      expect(await host.admin.verticalServing(staff, slug)).toBeNull();
    }
    const sid = scopeId.parse(ulid());
    if (bare) await host.provisionScope(staff, { tenantId: t, scopeId: sid, vertical: name });
    else await ok(await post('/scopes', { tenantId: t, scopeId: sid, vertical: slug }), 201);
    const scripts: string[] = [];
    uploadsFail = unserved === 'always';
    for (const versionId of pushed) {
      await ok(await promote(versionId), uploadsFail ? 502 : 200);
      if (uploadsFail) continue;
      if (scripts.length === 0) await ok(await post(`/verticals/${encodeURIComponent(slug)}/listing`, { listed: true }));
      scripts.push(await servingRef(slug));
    }
    uploadsFail = false;
    await ok(await post(`/tenants/${t}/scopes/${sid}/activate`));
    expect(new Set(scripts).size).toBe(unserved === 'always' ? 0 : new Set(versions.map((v) => v.split('.')[0])).size);
    if (adopted) await ok(await post(`/tenants/${t}/scopes/${sid}/adopt-serving`));
    const record = (await host.admin.getScopeRecord(staff, t, sid))!;
    expect([record.servingRef ?? null, record.verticalVersionId ?? null]).toEqual(adopted ? [scripts.at(-1), pushed.at(-1)] : [null, null]);
    const owns: string[] = [];
    for (const id of pushed) owns.push((await host.admin.getVersion(staff, id, slug))!.deploymentRef!);
    const own = owns.at(-1)!;
    expect(scripts).not.toContain(own);
    calls.length = 0;
    return { slug, sid, scripts, own, owns, pushed };
  };
  /** A person with a row and a login in `ref`, beside another who stays. */
  const personIn = (ref: string, sid: ScopeId) => {
    const who = dataSubjectId.parse(ulid());
    stores.set(`${ref} ${sid}`, [who, 'another']);
    signIn.fill(ref, t, sid);
    signIn.run(ref, t, 'INSERT INTO identity VALUES (?, ?, ?)', sid, `sub|${who}`, who);
    return who;
  };
  const askedOf = () => new Set(calls.map((c) => c.split(' ')[0]));
  const sql = (statement: string, ...p: unknown[]) =>
    void (host as unknown as { directory: { prepare(sql: string): { run(...p: unknown[]): unknown } } }).directory.prepare(statement).run(...p);
  /** `count` more versions of the app, each prod once since the install was made, copied from `from`; answers their own scripts, oldest first. */
  const plant = (slug: string, from: string, count: number) => {
    const { directory } = host as unknown as { directory: { prepare(sql: string): { get(...p: unknown[]): unknown; run(...p: unknown[]): unknown }; transaction(f: () => void): () => void } };
    const version = directory.prepare('SELECT * FROM vertical_versions WHERE id = ?').get(from) as Record<string, unknown>;
    const move = directory.prepare("SELECT * FROM vertical_channel_history WHERE version_id = ? AND channel = 'prod' ORDER BY id DESC LIMIT 1").get(from) as Record<string, unknown>;
    const add = (table: string, row: Record<string, unknown>) =>
      directory.prepare(`INSERT INTO ${table} (${Object.keys(row).join(', ')}) VALUES (${Object.keys(row).map(() => '?').join(', ')})`).run(...Object.values(row));
    const refs = Array.from({ length: count }, (_, i) => `planted-${n}-${String(i).padStart(4, '0')}`);
    directory.transaction(() => {
      refs.forEach((ref, i) => {
        const id = ulid();
        add('vertical_versions', { ...version, id, version: `1.1.${i}`, deployment_ref: ref });
        add('vertical_channel_history', { ...move, id: ulid(), version_id: id, at: new Date().toISOString() });
      });
      // The version that is prod now was made so again after them.
      add('vertical_channel_history', { ...move, id: ulid(), at: new Date().toISOString() });
    })();
    return refs;
  };
  const leftIn = async (ref: string, sid: ScopeId) => [rowsOf(ref, sid), (await signIn.held(ref, t, sid)).people];
  const shred = (sid: ScopeId, who: string) => post(`/tenants/${t}/scopes/${sid}/subjects/${who}/shred`);
  /** The scheduled pass, over this person's owed rows alone. */
  const pass = async (who: string) => app.retryOwedErasures({
    actor: staff, due: (await host.admin.dueOwedErasures!(staff, '2999-01-01T00:00:00.000Z', 100)).filter((o) => o.subjectId === who),
  });
  const archive = async (sid: ScopeId) => ok(await post(`/tenants/${t}/scopes/${sid}/archive`));
  const reap = (sid: ScopeId) => post(`/tenants/${t}/scopes/${sid}/reap`, { backup: false });
  const statusOf = async (sid: ScopeId) => (await host.admin.getScopeRecord(staff, t, sid))!.status;
  /** The app's record of its earlier majors is no longer one that can be read; answers how to put it back. */
  const unreadable = (slug: string) => {
    const { directory } = host as unknown as { directory: { prepare(sql: string): { run(...p: unknown[]): unknown; get(...p: unknown[]): unknown } } };
    const { was } = directory.prepare('SELECT earlier_majors AS was FROM verticals WHERE slug = ?').get(slug) as { was: string };
    const set = (value: string) => directory.prepare('UPDATE verticals SET earlier_majors = ? WHERE slug = ?').run(value, slug);
    set('[{"major":');
    return () => set(was);
  };

  beforeAll(async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response('{}', { status: uploadsFail ? 503 : 200 })));
    dir = mkdtempSync(join(tmpdir(), 'cp-earlier-major-'));
    host = new SqliteScopeHost({ dir, secretBox: webCryptoSecretBox('test-key', new Uint8Array(32).fill(7)) });
    app = api();
    await host.admin.createTenant(staff, { id: t, slug: 'acme', name: 'acme' });
  });
  const api = (opts: Partial<Parameters<typeof createControlPlaneApi>[0]> = {}) => createControlPlaneApi({
      host,
      authenticate: UNSAFE_devPlatformActorAuth(),
      provisionRetryDelaysMs: [1],
      moveRetryWaitsMs: [1, 1],
      deployVertical: createWfpUploader({ accountId: 'acct', namespace: 'ns', apiToken: 'tok' }),
      fetchVerticalModules: async () => [
        { name: 'worker.js', content: new TextEncoder().encode('export default {}'), contentType: 'application/javascript+module' },
      ],
      resolveVerticalRef: async (ref: string) => (unresolved.has(ref) ? undefined : deployment(ref)),
      // As the control plane's own: the script the app is served from now, or else its prod version's.
      resolveVertical: async (slug: string) => {
        const serving = await host.admin.verticalServing(staff, slug).catch(() => null);
        if (serving) return deployment(serving.ref);
        const prod = (await host.admin.listChannels(staff, slug)).find((ch) => ch.channel === 'prod');
        const ref = prod && (await host.admin.getVersion(staff, prod.versionId, slug))?.deploymentRef;
        return ref ? deployment(ref) : undefined;
      },
      listNamespaceScripts: async () => (listed ? listed() : Promise.reject(new Error('no list'))),
      platformBaseDomains: ['global.substrat.run'],
      scopeBackups: createR2BackupStore(fakeBucket().bucket),
      ...opts,
    });
  afterEach(() => {
    failing.clear();
    unresolved.clear();
    hanging.clear();
    slow.clear();
    vi.useRealTimers();
    onlyIn.clear();
    catalogIn.clear();
    silent.clear();
    noLogins.clear();
    carriedTo.clear();
    tooOld.clear();
    listed = undefined;
    requestKind = 'send-mail';
    vi.restoreAllMocks();
  });
  afterAll(async () => {
    vi.unstubAllGlobals();
    await host.close();
    rmSync(dir, { recursive: true, force: true });
  });

  describe('an erasure', () => {
    it("takes the person's rows and sign-in records from every major served, the sign-in first", async () => {
      const { sid, scripts } = await world(['1.0.0', '2.0.0', '3.0.0']);
      const who = personIn(scripts[0]!, sid);
      stores.set(`${scripts[1]} ${sid}`, [who]);
      await ok(await shred(sid, who));
      expect(await leftIn(scripts[0]!, sid)).toEqual([['another'], ['member', 'owner']]);
      expect(rowsOf(scripts[1]!, sid)).toEqual([]);
      expect(calls.filter((c) => c.startsWith(`${scripts[0]} `))).toEqual(['read', 'append'].map((op) => `${scripts[0]} sign-in ${op}`).concat(`${scripts[0]} tables`, `${scripts[0]} redact`));
      expect(calls).toContain(`${scripts[2]} redact`);
    });

    it('takes all it can at the first try, past the scripts that do not answer, and names one of them', async () => {
      const { sid, scripts } = await world(['1.0.0', '2.0.0', '3.0.0', '4.0.0']);
      const who = personIn(scripts[3]!, sid);
      for (const ref of scripts.slice(0, 3)) stores.set(`${ref} ${sid}`, [who, 'another']);
      for (const ref of [scripts[0]!, scripts[1]!]) failing.set(ref, new ControlPlaneError(503, 'app unreachable'));
      const { owed } = await expectOwed(await shred(sid, who), 503);
      expect(owed.reason).toBe(`503: script '${scripts[0]}' could not say what it holds, or did not take the erasure (and 1 more)`);
      expect(scripts.map((ref) => rowsOf(ref, sid).includes(who))).toEqual([true, true, false, false]);
      failing.clear();
      expect(await pass(who)).toEqual({ erased: 1, settled: 0, owed: 0 });
      expect(scripts.map((ref) => rowsOf(ref, sid).includes(who))).toEqual([false, false, false, false]);
    });

    it("reaches them for an install that names its app without the team's prefix", async () => {
      const { sid, scripts } = await world(undefined, { bare: true });
      const who = personIn(scripts[0]!, sid);
      await ok(await shred(sid, who));
      expect(await leftIn(scripts[0]!, sid)).toEqual([['another'], ['member', 'owner']]);
    });

    it("reaches the prod version's own script, where an install from before the app was served in place keeps its data", async () => {
      const { sid, own } = await world(['1.0.0'], { unserved: true });
      const who = personIn(own, sid);
      failing.set(own, new ControlPlaneError(503, 'app unreachable'));
      await expectOwed(await shred(sid, who), 503);
      failing.clear();
      expect(await pass(who)).toEqual({ erased: 1, settled: 0, owed: 0 });
      expect(await leftIn(own, sid)).toEqual([['another'], ['member', 'owner']]);
    });

    it.each<[string, { unserved: true | 'always' }, number]>([
      ['was first served in place', { unserved: true }, 1],
      ['is served in place at all', { unserved: 'always' }, 0],
    ])("reaches the own script of a version that was prod before the app %s, once a later one is", async (_, opts, at) => {
      const { slug, sid, owns } = await world(at ? ['1.0.0', '1.1.0', '1.2.0'] : ['1.0.0', '1.1.0'], opts);
      const who = personIn(owns[0]!, sid);
      await ok(await shred(sid, who));
      expect(await leftIn(owns[0]!, sid)).toEqual([['another'], ['member', 'owner']]);
      // None that became prod once the app was served in place.
      expect(askedOf()).toEqual(new Set(at ? [owns[0], await servingRef(slug)] : owns));
      await archive(sid);
      await ok(await post(`/tenants/${t}/scopes/${sid}/reap`), 409);
      expect(rowsOf(owns[0]!, sid)).toEqual(['another']);
      await ok(await reap(sid));
      expect(await leftIn(owns[0]!, sid)).toEqual([[], []]);
    });

    it('asks no own script of a version that was prod only before the install was made, nor one the retention removed', async () => {
      const { slug, sid, owns, pushed } = await world(['1.0.0', '1.1.0', '1.2.0'], { unserved: 'always' });
      sql('UPDATE vertical_channel_history SET at = ? WHERE version_id = ?', '2020-01-01T00:00:00.000Z', pushed[0]);
      sql('UPDATE vertical_channel_history SET at = ? WHERE version_id = ?', '2020-01-02T00:00:00.000Z', pushed[1]);
      const who = personIn(owns[2]!, sid);
      await ok(await shred(sid, who));
      expect(askedOf()).toEqual(new Set([owns[1], owns[2]]));
      calls.length = 0;
      await host.admin.markVersionBundlePruned(staff, slug, pushed[1]!);
      await ok(await shred(sid, who));
      expect(askedOf()).toEqual(new Set([owns[2]]));
    });

    it('asks no own script of any version for an install made once the app was served in place, and does not read which there are', async () => {
      const { slug, scripts } = await world(['1.0.0', '1.1.0', '2.0.0']);
      const sid = scopeId.parse(ulid());
      await ok(await post('/scopes', { tenantId: t, scopeId: sid, vertical: slug }), 201);
      await ok(await post(`/tenants/${t}/scopes/${sid}/activate`));
      const who = personIn(scripts[1]!, sid);
      const log = vi.spyOn(host.admin, 'auditLog');
      const history = vi.spyOn(host.admin, 'listStoredChannelHistory');
      calls.length = 0;
      await ok(await shred(sid, who));
      expect(askedOf()).toEqual(new Set(scripts));
      expect([log.mock.calls.length, history.mock.calls.length]).toEqual([1, 0]);
    });

    it('asks the own script of every version since where the log no longer shows when the app was first served in place', async () => {
      const { slug, sid, scripts, owns } = await world(['1.0.0', '1.1.0', '1.2.0'], { unserved: true });
      sql("DELETE FROM _substrat_admin_log WHERE id = (SELECT min(id) FROM _substrat_admin_log WHERE action = 'setVerticalServing' AND after LIKE ?)", `%${slug}"%`);
      const who = personIn(owns[0]!, sid);
      await ok(await shred(sid, who));
      expect(askedOf()).toEqual(new Set([...owns, scripts[0]]));
    });

    // 2,000 scripts, asked as production asks them: what is held here is the number of calls, so neither is made smaller.
    it('of an app with 2,000 versions asks 500 a try, past one that is silent, each try getting further, and ends once all answer; a reap is refused whole, and asks 1,000 at once', async () => {
      const { slug, sid, pushed, own } = await world(['1.0.0'], { unserved: 'always' });
      const refs = plant(slug, pushed[0]!, 2000);
      const who = personIn(own, sid);
      for (const ref of [refs[1]!, refs[1700]!]) stores.set(`${ref} ${sid}`, [who, 'another']);
      const perTry: number[] = [];
      const reasons: string[] = [];
      const tried = async (run: () => Promise<unknown>) => {
        const from = calls.length;
        await run();
        perTry.push(calls.length - from);
        reasons.push((await host.admin.owedErasures!(staff, t)).erasures.find((o) => o.subjectId === who)?.reason ?? 'done');
      };
      const middle = refs[1000]!;
      failing.set(middle, new ControlPlaneError(503, 'app unreachable'));
      await tried(async () => expectOwed(await shred(sid, who), 503));
      expect(rowsOf(own, sid)).toEqual(['another']);
      for (let i = 0; i < 4; i++) await tried(() => pass(who));
      // Nothing waits behind the silent one: every other script has answered.
      expect(refs.filter((ref) => ref !== middle && !calls.includes(`${ref} tables`))).toEqual([]);
      expect([rowsOf(refs[1]!, sid), rowsOf(refs[1700]!, sid)]).toEqual([['another'], ['another']]);
      failing.clear();
      for (let i = 0; i < 3; i++) await tried(() => pass(who));
      const at = '[0-9A-Z]+';
      // The first part with the silent one names it, and once the last script was passed the next try starts over from it.
      expect(reasons).toEqual([
        ...[`; 1501 more`, `; 1001 more`, `, again from ${at}; script '${middle}' could not say`, `, again from ${at}; 1 more`, `, again from ${at}; 1001 more`, '; 501 more', '; 1 more']
          .map((rest) => expect.stringMatching(new RegExp(`^503: asked to ${at}${rest}`))),
        'done',
      ]);
      expect(Math.max(...perTry)).toBeLessThan(1600);
      await archive(sid);
      calls.length = 0;
      const directory = [vi.spyOn(host.admin, 'listScopeScriptCopies'), vi.spyOn(host.admin, 'getVersion'), vi.spyOn(host.admin, 'listScopes')];
      await ok(await reap(sid), 409);
      expect(calls).toEqual([]);
      sql('UPDATE vertical_versions SET bundle_pruned_at = ? WHERE deployment_ref IN (SELECT value FROM json_each(?))', '2026-12-31T00:00:00.000Z', JSON.stringify(refs.slice(100, 1101)));
      await ok(await reap(sid));
      // One more than the script it runs on.
      expect(new Set(calls.map((call) => call.split(' ')[0])).size).toBe(1_000);
      expect(calls.length).toBeLessThan(3100);
      expect(calls.filter((call) => call.endsWith(' delete')).sort()).toEqual([own, refs[1], refs[1700]].map((ref) => `${ref} delete`).sort());
      expect(directory.reduce((sum, spy) => sum + spy.mock.calls.length, 0)).toBeLessThan(50);
      expect([rowsOf(refs[1]!, sid), rowsOf(refs[1700]!, sid)]).toEqual([[], []]);
    }, 60_000);

    it('tells staff once of a script that can never answer, however often the scripts are asked again from it', async () => {
      const { slug, sid, pushed, own } = await world(['1.0.0'], { unserved: 'always' });
      const refs = plant(slug, pushed[0]!, 9);
      const who = personIn(own, sid);
      tooOld.set(refs[4]!, 501);
      const few = api({ otherScriptsPerRun: 4 });
      await expectOwed(await few.request(`/tenants/${t}/scopes/${sid}/subjects/${who}/shred`, { method: 'POST', headers }), 503);
      const again = async () => few.retryOwedErasures({
        actor: staff, due: (await host.admin.dueOwedErasures!(staff, '2999-01-01T00:00:00.000Z', 100)).filter((o) => o.subjectId === who),
      });
      for (let i = 0; i < 6; i++) await again();
      expect(calls.filter((c) => c === `${refs[4]} tables`).length).toBeGreaterThan(1);
      const told = (await host.admin.listOpsFailures(staff, { limit: 100 })).filter((f) => f.scopeId === sid);
      expect(told.map((f) => [f.stage, f.message.includes(`'${refs[4]}'`)])).toEqual([['refused', true]]);
      tooOld.clear();
      for (let i = 0; i < 3; i++) await again();
      expect((await host.admin.owedErasures!(staff, t)).erasures.filter((o) => o.subjectId === who)).toEqual([]);
    });

    it("erases another team's person in the pass an app with many versions takes all it may ask, and the next it read", async () => {
      const heavy = await world(['1.0.0'], { unserved: 'always' });
      const refs = plant(heavy.slug, heavy.pushed[0]!, 20);
      const light = await world(['1.0.0']);
      const people = [personIn(heavy.own, heavy.sid), dataSubjectId.parse(ulid()), dataSubjectId.parse(ulid())];
      const other = personIn(light.scripts[0]!, light.sid);
      const few = api({ otherScriptsPerRun: 4 });
      const asks = (sid: ScopeId, who: string) => few.request(`/tenants/${t}/scopes/${sid}/subjects/${who}/shred`, { method: 'POST', headers });
      tooOld.set(refs[2]!, 503);
      for (const who of people) await asks(heavy.sid, who);
      failing.set(light.scripts[0]!, new ControlPlaneError(503, 'app unreachable'));
      await expectOwed(await asks(light.sid, other), 503);
      failing.clear();
      const all = [...people, other] as string[];
      const due = async () => (await host.admin.dueOwedErasures!(staff, '2999-01-01T00:00:00.000Z', 500)).filter((o) => all.includes(o.subjectId));
      // Due a second apart, whatever millisecond each was recorded in, and the pass comes a minute after the last.
      const from = Date.now();
      all.forEach((who, i) => sql('UPDATE _substrat_owed_erasures SET next_at = ? WHERE subject_id = ?', new Date(from + i * 1000).toISOString(), who));
      expect((await due()).map((o) => o.subjectId)).toEqual(all);
      const isOwed = async () => (await due()).some((o) => o.subjectId === other);
      const tries = new Map((await due()).map((o) => [o.subjectId, o.attempts]));
      // A page of two, as where such rows fill it: those it has no room for go behind the ones not read.
      const page = async () => few.retryOwedErasures({ actor: staff, now: new Date(from + 60_000).toISOString(), due: (await due()).slice(0, 2), limit: 2 });
      await page();
      expect((await due()).find((o) => o.subjectId === people[1])!.attempts).toBe(tries.get(people[1]!));
      await page();
      expect(await isOwed()).toBe(false);
      const again = dataSubjectId.parse(ulid());
      all.push(again);
      failing.set(light.scripts[0]!, new ControlPlaneError(503, 'app unreachable'));
      await expectOwed(await asks(light.sid, again), 503);
      failing.clear();
      // Read whole: in the same pass, whatever the many take of it.
      await few.retryOwedErasures({ actor: staff, due: await due() });
      expect((await due()).map((o) => o.subjectId).sort()).toEqual([...people].sort());
      // And the many end too, once their silent script answers.
      tooOld.clear();
      for (let i = 0; i < 60 && (await due()).length > 0; i++) await few.retryOwedErasures({ actor: staff, due: await due() });
      expect(await due()).toEqual([]);
    });

    it('goes on past a script that never answers, and says which', async () => {
      const { sid, scripts } = await world(['1.0.0', '2.0.0', '3.0.0']);
      const who = personIn(scripts[2]!, sid);
      for (const ref of scripts.slice(0, 2)) stores.set(`${ref} ${sid}`, [who, 'another']);
      hanging.add(scripts[0]!);
      const { owed } = await expectOwed(await api({ otherScriptDeadlineMs: HANG_MS, provisionRetryDelaysMs: [60_000] }).request(`/tenants/${t}/scopes/${sid}/subjects/${who}/shred`, { method: 'POST', headers }), 504);
      expect(owed.reason).toBe(`504: script '${scripts[0]}' gave no answer in time`);
      // Not asked anything more once it has hung.
      expect(calls.filter((call) => call.startsWith(`${scripts[0]} `))).toEqual([`${scripts[0]} sign-in read`]);
      expect(scripts.map((ref) => rowsOf(ref, sid).includes(who))).toEqual([true, false, false]);
      hanging.clear();
      expect(await pass(who)).toEqual({ erased: 1, settled: 0, owed: 0 });
    });

    it('stops a try, and a pass, whose time is up, and the next goes on from there', async () => {
      const { slug, sid, pushed, own } = await world(['1.0.0'], { unserved: 'always' });
      const refs = plant(slug, pushed[0]!, 9);
      const who = personIn(own, sid);
      stores.set(`${refs[8]} ${sid}`, [who, 'another']);
      for (const ref of refs.slice(0, 4)) hanging.add(ref);
      const behind = await world(['1.0.0']);
      const other = personIn(behind.scripts[0]!, behind.sid);
      calls.length = 0;
      stopClock();
      const timed = api({ otherScriptDeadlineMs: HANG_MS, otherScriptsTryMs: 350, otherScriptsRunMs: 350 });
      const { owed } = await expectOwed(await timed.request(`/tenants/${t}/scopes/${sid}/subjects/${who}/shred`, { method: 'POST', headers }), 504);
      expect(owed.reason).toMatch(new RegExp(`^504: asked to [0-9A-Z]+, again from [0-9A-Z]+; script '${refs[0]}' gave no answer in time \\(and 1 more\\)$`));
      expect(refs.filter((ref) => askedOf().has(ref))).toEqual(refs.slice(0, 2));
      // The time of the pass is spent on the first: the one behind it is not tried, and stays due as it was.
      failing.set(behind.scripts[0]!, new ControlPlaneError(503, 'app unreachable'));
      await expectOwed(await shred(behind.sid, other), 503);
      failing.clear();
      const due = async () => (await host.admin.dueOwedErasures!(staff, '2999-01-01T00:00:00.000Z', 500)).filter((o) => [who, other].includes(o.subjectId as typeof who));
      const was = (await due()).find((o) => o.subjectId === other);
      expect(await timed.retryOwedErasures({ actor: staff, due: await due() })).toEqual({ erased: 0, settled: 0, owed: 1 });
      expect((await due())[0]).toEqual(was);
      await timed.retryOwedErasures({ actor: staff, due: await due() });
      expect((await due()).map((o) => o.subjectId)).toEqual([who]);
      expect(rowsOf(refs[8]!, sid)).toEqual(['another']);
      hanging.clear();
      for (let i = 0; i < 3; i++) await timed.retryOwedErasures({ actor: staff, due: await due() });
      expect(await due()).toEqual([]);
    });

    it('asks one script however little time there is', async () => {
      const { slug, sid, pushed, own } = await world(['1.0.0'], { unserved: 'always' });
      const refs = plant(slug, pushed[0]!, 3);
      const who = personIn(own, sid);
      const hurried = api({ otherScriptsTryMs: 0 });
      await expectOwed(await hurried.request(`/tenants/${t}/scopes/${sid}/subjects/${who}/shred`, { method: 'POST', headers }), 503);
      const asked = [refs.filter((ref) => askedOf().has(ref)).length];
      for (let i = 0; i < 2; i++) {
        await hurried.retryOwedErasures({ actor: staff, due: (await host.admin.dueOwedErasures!(staff, '2999-01-01T00:00:00.000Z', 500)).filter((o) => o.subjectId === who) });
        asked.push(refs.filter((ref) => askedOf().has(ref)).length);
      }
      expect(asked).toEqual([1, 2, 3]);
      expect((await host.admin.owedErasures!(staff, t)).erasures.filter((o) => o.subjectId === who)).toEqual([]);
    });

    it('asks again for the mark a script did not take in a try that left others for the next', async () => {
      const { slug, sid, pushed, own } = await world(['1.0.0'], { unserved: 'always' });
      const refs = plant(slug, pushed[0]!, 3);
      const who = personIn(own, sid);
      signIn.fill(refs[0]!, t, sid);
      signIn.before = (ref) => { if (ref === refs[0]) throw new ControlPlaneError(503, 'app unreachable'); };
      const hurried = api({ otherScriptsTryMs: 0 });
      const owed = async () => (await host.admin.dueOwedErasures!(staff, '2999-01-01T00:00:00.000Z', 500)).filter((o) => o.subjectId === who);
      await expectOwed(await hurried.request(`/tenants/${t}/scopes/${sid}/subjects/${who}/shred`, { method: 'POST', headers }), 502);
      for (let i = 0; i < 3; i++) await hurried.retryOwedErasures({ actor: staff, due: await owed() });
      expect((await owed())[0]?.reason).toContain(`'${refs[0]}' has not taken the person's mark`);
      signIn.before = undefined;
      for (let i = 0; i < 6; i++) await hurried.retryOwedErasures({ actor: staff, due: await owed() });
      expect(await owed()).toEqual([]);
    });

    it('asks for a mark still owed of the scripts not named as silent first, once its time was up before', async () => {
      const { slug, sid, pushed, own } = await world(['1.0.0'], { unserved: 'always' });
      const who = personIn(own, sid);
      const refs = plant(slug, pushed[0]!, 6);
      signIn.fill(refs[5]!, t, sid);
      const down = new Set(refs.slice(0, 3));
      signIn.before = (ref) => { if (down.has(ref)) throw new ControlPlaneError(503, 'app unreachable'); };
      for (const ref of refs.slice(0, 3)) signIn.fill(ref, t, sid);
      await expectOwed(await shred(sid, who), 502);
      for (const ref of down) hanging.add(ref);
      stopClock();
      const timed = api({ otherScriptDeadlineMs: HANG_MS, otherScriptsTryMs: 350 });
      const asks = async () => {
        calls.length = 0;
        await timed.retryOwedErasures({ actor: staff, due: (await host.admin.dueOwedErasures!(staff, '2999-01-01T00:00:00.000Z', 500)).filter((o) => o.subjectId === who) });
        return [...askedOf()];
      };
      // The silent ones were named, so they come last, and the time ends before the third of them.
      expect(await asks()).toEqual([own, ...refs.slice(3), refs[0], refs[1]]);
      const { reason } = (await host.admin.owedErasures!(staff, t)).erasures.find((o) => o.subjectId === who)!;
      expect(reason).toContain(`'${refs[0]}' (not reached), '${refs[1]}' (not reached), 1 more (not asked yet)`);
      hanging.clear();
      down.clear();
      await asks();
      signIn.before = undefined;
      expect((await host.admin.owedErasures!(staff, t)).erasures.filter((o) => o.subjectId === who)).toEqual([]);
    });

    it('gives a script 30 s, a try two minutes and a pass six', () => {
      expect([OTHER_SCRIPT_DEADLINE_MS, OTHER_SCRIPTS_TRY_MS, OTHER_SCRIPTS_RUN_MS, REAP_SCRIPTS_PER_RUN]).toEqual([30_000, 120_000, 360_000, 1_000]);
    });

    it('a mark still owed of an app with more scripts than one try asks is taken in parts', async () => {
      const { slug, sid, pushed, own } = await world(['1.0.0'], { unserved: 'always' });
      const who = personIn(own, sid);
      signIn.before = (ref) => { if (ref === own) throw new ControlPlaneError(503, 'app unreachable'); };
      await expectOwed(await shred(sid, who), 502);
      signIn.before = undefined;
      plant(slug, pushed[0]!, 9);
      const few = api({ otherScriptsPerRun: 4 });
      for (let i = 0; i < 3; i++) {
        calls.length = 0;
        await few.retryOwedErasures({ actor: staff, due: (await host.admin.dueOwedErasures!(staff, '2999-01-01T00:00:00.000Z', 500)).filter((o) => o.subjectId === who) });
        expect(calls.filter((c) => c.startsWith('planted') && c.endsWith(' sign-in read')).length).toBeLessThanOrEqual(4);
      }
      expect((await host.admin.owedErasures!(staff, t)).erasures.filter((o) => o.subjectId === who)).toEqual([]);
      expect(await leftIn(own, sid)).toEqual([['another'], ['member', 'owner']]);
    });

    it("asks the own script of the version that was prod before the history's first move", async () => {
      const { sid, owns, pushed, slug } = await world(['1.0.0', '1.1.0'], { unserved: 'always' });
      sql('DELETE FROM vertical_channel_history WHERE vertical_slug = ? AND version_id = ?', slug, pushed[0]);
      const who = personIn(owns[0]!, sid);
      await ok(await shred(sid, who));
      expect(await leftIn(owns[0]!, sid)).toEqual([['another'], ['member', 'owner']]);
    });

    it.each(['_substrat_platform_requests', '_substrat_job_runs', '_substrat_job_steps', '_substrat_idempotency', '_substrat_attachments', '_substrat_source_uploads'])(
      'is sent to an earlier script where the only rows of the install are in %s', async (table) => {
        const { sid, scripts } = await world();
        const who = personIn(scripts[0]!, sid);
        onlyIn.set(scripts[0]!, table);
        await ok(await shred(sid, who));
        expect(calls).toContain(`${scripts[0]} redact`);
      });

    it.each<[string, number, (script: string) => void]>([
      ['does not answer', 503, (script) => void failing.set(script, new ControlPlaneError(503, 'app unreachable'))],
      ['cannot be reached', 502, (script) => void unresolved.add(script)],
      ['is not found, and is still on the list of scripts', 502, (script) => {
        failing.set(script, new ControlPlaneError(502, NOT_FOUND));
        listed = async () => [script];
      }],
      ['is not found, and the list of scripts cannot be read', 502, (script) => void failing.set(script, new ControlPlaneError(502, NOT_FOUND))],
    ])('stays owed while an earlier script %s, and the scheduled pass finishes it', async (_, status, breaks) => {
      const { sid, scripts } = await world();
      const who = personIn(scripts[0]!, sid);
      breaks(scripts[0]!);
      await expectOwed(await shred(sid, who), status);
      expect(await pass(who)).toEqual({ erased: 0, settled: 0, owed: 1 });
      failing.clear();
      unresolved.clear();
      expect(await pass(who)).toEqual({ erased: 1, settled: 0, owed: 0 });
      expect(await leftIn(scripts[0]!, sid)).toEqual([['another'], ['member', 'owner']]);
    });

    it('is sent to no earlier script that says it holds nothing of the install', async () => {
      const { sid, scripts } = await world();
      const who = personIn(scripts[1]!, sid);
      await ok(await shred(sid, who));
      expect(calls.filter((c) => c.startsWith(`${scripts[0]} `))).toEqual(['sign-in read', 'tables', 'mark'].map((op) => `${scripts[0]} ${op}`));
      expect(await leftIn(scripts[1]!, sid)).toEqual([['another'], ['member', 'owner']]);
    });

    it('takes the sign-in records of an earlier script that holds no rows, and sends it nothing that would make a store there', async () => {
      const { sid, scripts } = await world();
      const who = personIn(scripts[0]!, sid);
      stores.delete(`${scripts[0]} ${sid}`);
      await ok(await shred(sid, who));
      expect(await leftIn(scripts[0]!, sid)).toEqual([[], ['member', 'owner']]);
      expect(calls).not.toContain(`${scripts[0]} redact`);
    });

    it.each(['tables', 'mark', 'sign-in read'])('stays owed while an earlier script with nothing of it gives no answer to: %s', async (question) => {
      const { sid, scripts } = await world();
      const who = personIn(scripts[1]!, sid);
      silent.add(`${scripts[0]} ${question}`);
      await ok(await shred(sid, who), 202);
      expect(calls).not.toContain(`${scripts[0]} redact`);
      silent.clear();
      expect(await pass(who)).toEqual({ erased: 1, settled: 0, owed: 0 });
    });

    it('goes by where the data of an earlier script went, and stays owed while it asks no such script', async () => {
      const { sid, scripts } = await world();
      const who = personIn(scripts[1]!, sid);
      carriedTo.set(scripts[0]!, 'another-script');
      const { owed } = await expectOwed(await shred(sid, who), 409);
      expect(owed.reason).toBe(`409: script '${scripts[0]}' says its data was carried to another script ('another-script'), which this erasure does not reach`);
      // That does not pass by itself, so staff are told at the first try.
      expect((await host.admin.listOpsFailures(staff, { limit: 100 })).filter((f) => f.scopeId === sid).map((f) => f.stage)).toEqual(['refused']);
      carriedTo.set(scripts[0]!, scripts[1]!);
      expect(await pass(who)).toEqual({ erased: 1, settled: 0, owed: 0 });
      expect(await leftIn(scripts[1]!, sid)).toEqual([['another'], ['member', 'owner']]);
      expect(calls).not.toContain(`${scripts[0]} redact`);
    });

    it('stays owed while an earlier script has not taken the mark alone, and is finished once it has', async () => {
      const { sid, scripts } = await world();
      const who = personIn(scripts[0]!, sid);
      signIn.before = (ref) => { if (ref === scripts[0]) throw new ControlPlaneError(503, 'app unreachable'); };
      try {
        await expectOwed(await shred(sid, who), 502);
        calls.length = 0;
        expect(await pass(who)).toEqual({ erased: 0, settled: 0, owed: 1 });
        // The mark is asked for again, and nothing else of the erasure is run until it is taken.
        expect(calls).toContain(`${scripts[0]} sign-in read`);
        expect(calls.filter((c) => c.endsWith(' redact'))).toEqual([]);
      } finally {
        signIn.before = undefined;
      }
      expect(await pass(who)).toEqual({ erased: 1, settled: 0, owed: 0 });
      expect(await leftIn(scripts[0]!, sid)).toEqual([['another'], ['member', 'owner']]);
    });

    it('is finished without an earlier script that the list of scripts no longer has', async () => {
      const { sid, scripts } = await world();
      const who = personIn(scripts[1]!, sid);
      failing.set(scripts[0]!, new ControlPlaneError(503, 'app unreachable'));
      await expectOwed(await shred(sid, who), 503);
      failing.set(scripts[0]!, new ControlPlaneError(502, NOT_FOUND));
      listed = async () => [scripts[1]!];
      // The pass answers nobody, so its log names the script.
      const logged = vi.spyOn(console, 'warn');
      expect(await pass(who)).toEqual({ erased: 1, settled: 0, owed: 0 });
      expect(logged.mock.calls).toContainEqual([expect.stringContaining('owed erasure'), expect.objectContaining({ scopeId: sid, scriptsGone: [scripts[0]] })]);
      const res = await shred(sid, who);
      await ok(res);
      expect(await res.json()).toMatchObject({ scriptsGone: [scripts[0]] });
      expect(await leftIn(scripts[1]!, sid)).toEqual([['another'], ['member', 'owner']]);
    });

    it.each([404, 501])('stays owed while an earlier script is too old to be asked (%s), and staff are told once', async (status) => {
      const { sid, scripts } = await world();
      const who = personIn(scripts[0]!, sid);
      tooOld.set(scripts[0]!, status);
      const { owed } = await expectOwed(await shred(sid, who), status);
      expect(owed.reason).toBe(`${status}: script '${scripts[0]}' could not say what it holds, or did not take the erasure`);
      expect(await pass(who)).toEqual({ erased: 0, settled: 0, owed: 1 });
      const told = (await host.admin.listOpsFailures(staff, { limit: 100 })).filter((f) => f.scopeId === sid && f.operation === 'subject-erasure');
      expect(told.map((f) => [f.stage, f.message.includes(`'${scripts[0]}'`)])).toEqual([['refused', true]]);
      tooOld.clear();
      expect(await pass(who)).toEqual({ erased: 1, settled: 0, owed: 0 });
    });

    it('stays owed while the record of the earlier majors cannot be read', async () => {
      const { slug, sid, scripts } = await world();
      const who = personIn(scripts[0]!, sid);
      const putBack = unreadable(slug);
      await expectOwed(await shred(sid, who), 503);
      putBack();
      expect(await pass(who)).toEqual({ erased: 1, settled: 0, owed: 0 });
      expect(await leftIn(scripts[0]!, sid)).toEqual([['another'], ['member', 'owner']]);
    });
  });

  describe('a reap', () => {
    it("removes the install's data and sign-in records from every major served", async () => {
      const { sid, scripts } = await world();
      for (const ref of scripts) personIn(ref, sid);
      await archive(sid);
      await ok(await reap(sid));
      for (const ref of scripts) expect(await leftIn(ref, sid)).toEqual([[], []]);
      expect(await statusOf(sid)).toBe('reaped');
    });

    it("removes what the prod version's own script holds, and is refused with a copy that would not hold it", async () => {
      const { sid, own } = await world(['1.0.0'], { unserved: true });
      personIn(own, sid);
      await archive(sid);
      await ok(await post(`/tenants/${t}/scopes/${sid}/reap`), 409);
      expect(rowsOf(own, sid)).toHaveLength(2);
      await ok(await reap(sid));
      expect(await leftIn(own, sid)).toEqual([[], []]);
    });

    it('sends no delete to a script that holds no store of the install, and one that holds only its mark is deleted', async () => {
      const { sid, scripts } = await world(['1.0.0', '2.0.0', '3.0.0']);
      personIn(scripts[2]!, sid);
      carriedTo.set(scripts[1]!, scripts[2]!);
      await archive(sid);
      await ok(await post(`/tenants/${t}/scopes/${sid}/reap`));
      expect(calls.filter((c) => c.endsWith(' delete'))).toEqual([`${scripts[2]} delete`, `${scripts[1]} delete`]);
      // Once, before the copy: its answer stands for the wipe.
      expect(calls.filter((c) => c === `${scripts[0]} tables`)).toHaveLength(1);
    });

    it.each<[string, { table: string; kind?: string }, number]>([
      ['events', { table: '_substrat_outbox' }, 409],
      ['files', { table: '_substrat_attachments' }, 409],
      ['runs', { table: '_substrat_job_runs' }, 409],
      ["the app's stored requests", { table: '_substrat_platform_requests', kind: 'send-mail' }, 409],
      ["the platform's own requests, as in a store that only woke,", { table: '_substrat_platform_requests', kind: 'provision-reconcile' }, 200],
      ['migrations, as in a store that only woke,', { table: '_substrat_migrations' }, 200],
    ])('with a copy, where another script holds only %s of the install', async (_, { table, kind }, status) => {
      const { sid, scripts } = await world();
      personIn(scripts[1]!, sid);
      stores.set(`${scripts[0]} ${sid}`, ['a-row']);
      onlyIn.set(scripts[0]!, table);
      if (kind) requestKind = kind;
      await archive(sid);
      await ok(await post(`/tenants/${t}/scopes/${sid}/reap`), status);
      expect(rowsOf(scripts[0]!, sid)).toHaveLength(status === 409 ? 1 : 0);
    });

    it.each([['ordinary', 409], ['an index', 200]] as const)("with a copy, where another script's only rows are in a table named as one behind a text index, which is %s", async (is, status) => {
      const { sid, scripts } = await world();
      personIn(scripts[1]!, sid);
      stores.set(`${scripts[0]} ${sid}`, ['a-row']);
      catalogIn.set(scripts[0]!, is);
      await archive(sid);
      await ok(await post(`/tenants/${t}/scopes/${sid}/reap`), status);
      expect(rowsOf(scripts[0]!, sid)).toHaveLength(status === 409 ? 1 : 0);
      // No store is asked for its schema but the one whose names leave it open.
      expect(calls.filter((c) => c.endsWith(' schema'))).toEqual([`${scripts[0]} schema`]);
    });

    it.each([
      ['has no such route', 404, 409, /'%s'.*does not say what it holds/],
      ['refuses the question', 400, 409, /'%s'.*does not say what it holds/],
      ['fails for now', 503, 503, /^app unreachable$/],
      ['never answers', null, 504, /'%s'.*gave no answer in time/],
    ] as const)('deletes nothing, with a copy, where another script asked whether such a table is one of an index %s', async (_, answers, status, detail) => {
      const { sid, scripts } = await world();
      personIn(scripts[1]!, sid);
      stores.set(`${scripts[0]} ${sid}`, ['a-row']);
      catalogIn.set(scripts[0]!, 'an index');
      await archive(sid);
      const schema = `${scripts[0]} schema`;
      if (answers === null) hanging.add(schema);
      const real = failing.get.bind(failing);
      vi.spyOn(failing, 'get').mockImplementation((ref) => (answers !== null && calls.at(-1) === schema ? new ControlPlaneError(answers, 'app unreachable') : real(ref)));
      calls.length = 0;
      const res = await api({ otherScriptDeadlineMs: HANG_MS }).request(`/tenants/${t}/scopes/${sid}/reap`, { method: 'POST', headers, body: '{}' });
      expect([res.status, await res.json()]).toEqual([status, expect.objectContaining({ detail: expect.stringMatching(new RegExp(detail.source.replace('%s', scripts[0]!))) })]);
      expect(calls).toContain(schema);
      expect(calls.filter((c) => c.endsWith(' delete'))).toEqual([]);
      expect([await statusOf(sid), rowsOf(scripts[0]!, sid).length, rowsOf(scripts[1]!, sid).length]).toEqual(['archived', 1, 2]);
    });

    it('with a copy, makes seven calls of a script whose store it removes, with one page of requests (REAP_SCRIPTS_PER_RUN)', async () => {
      const { sid, scripts } = await world();
      personIn(scripts[1]!, sid);
      personIn(scripts[0]!, sid);
      catalogIn.set(scripts[0]!, 'an index');
      onlyIn.set(scripts[0]!, '_substrat_platform_requests');
      requestKind = 'provision-reconcile';
      await archive(sid);
      calls.length = 0;
      await ok(await post(`/tenants/${t}/scopes/${sid}/reap`));
      const ofIt = calls.filter((c) => c.startsWith(`${scripts[0]} `)).map((c) => c.slice(scripts[0]!.length + 1));
      expect(ofIt).toEqual(['tables', 'schema', 'rows', 'tables', 'delete', 'sign-in read', 'sign-in clear']);
    });

    it('does not end while an earlier script does not answer, and ends when it does', async () => {
      const { sid, scripts } = await world();
      personIn(scripts[0]!, sid);
      await archive(sid);
      failing.set(scripts[0]!, new ControlPlaneError(503, 'app unreachable'));
      await ok(await reap(sid), 503);
      expect(await statusOf(sid)).toBe('archived');
      failing.clear();
      await ok(await reap(sid));
      expect(await leftIn(scripts[0]!, sid)).toEqual([[], []]);
    });

    it.each<[string, number, (w: { slug: string; scripts: string[] }) => void]>([
      ['the record of the earlier majors cannot be read', 503, ({ slug }) => void unreadable(slug)],
      ['an earlier script cannot be reached', 502, ({ scripts }) => void unresolved.add(scripts[0]!)],
    ])('wipes no script while %s', async (_, status, breaks) => {
      const w = await world();
      for (const ref of w.scripts) personIn(ref, w.sid);
      await archive(w.sid);
      breaks(w);
      await ok(await reap(w.sid), status);
      expect([await statusOf(w.sid), ...w.scripts.map((ref) => rowsOf(ref, w.sid).length)]).toEqual(['archived', 2, 2]);
    });

    it('is refused with a copy that would not hold the rows of an earlier script, and wipes them only without one', async () => {
      const { sid, scripts } = await world();
      personIn(scripts[0]!, sid);
      await archive(sid);
      const withCopy = () => post(`/tenants/${t}/scopes/${sid}/reap`);
      const refused = await withCopy();
      expect([refused.status, await refused.json()]).toEqual([409, expect.objectContaining({ reason: 'kept_copy', detail: expect.stringContaining(`backup=false: that deletes the data in '${scripts[0]}' too, and no copy of it is left`) })]);
      failing.set(scripts[0]!, new ControlPlaneError(503, 'app unreachable'));
      await ok(await withCopy(), 503);
      failing.clear();
      expect([await statusOf(sid), rowsOf(scripts[0]!, sid).length]).toEqual(['archived', 2]);
      await ok(await reap(sid));
      expect(rowsOf(scripts[0]!, sid)).toEqual([]);
    });

    it('is refused before its copy and before anything goes where it has more scripts to ask than one request may', async () => {
      const { slug, sid, pushed, own } = await world(['1.0.0'], { unserved: 'always' });
      const refs = plant(slug, pushed[0]!, 5);
      personIn(own, sid);
      await archive(sid);
      const few = api({ reapScriptsPerRun: 4 });
      for (const body of [{ backup: false }, {}, { copyAs: 'job' }]) {
        calls.length = 0;
        const res = await few.request(`/tenants/${t}/scopes/${sid}/reap`, { method: 'POST', headers, body: JSON.stringify(body) });
        expect([res.status, await res.json()]).toEqual([409, expect.objectContaining({ reason: 'too_many_scripts', scripts: 5, most: 4, detail: expect.stringContaining('nothing of it was removed') })]);
        expect(calls).toEqual([]);
      }
      // Not claimed for a reap either: it may still be taken back.
      await ok(await post(`/tenants/${t}/scopes/${sid}/unarchive`, { acknowledge: { unverified: true } }));
      await archive(sid);
      const exact = await api({ reapScriptsPerRun: 5 }).request(`/tenants/${t}/scopes/${sid}/reap`, { method: 'POST', headers, body: JSON.stringify({ backup: false }) });
      await ok(exact);
      expect(refs.every((ref) => calls.includes(`${ref} tables`))).toBe(true);
    });

    it('a fork with more scripts to ask than one request may is not deleted', async () => {
      const { slug, sid, pushed, own } = await world(['1.0.0'], { unserved: 'always' });
      plant(slug, pushed[0]!, 5);
      personIn(own, sid);
      sql('UPDATE scopes SET forked_from = ? WHERE scope_id = ?', scopeId.parse(ulid()), sid);
      const res = await api({ reapScriptsPerRun: 4 }).request(`/tenants/${t}/scopes/${sid}`, { method: 'DELETE', headers });
      expect([res.status, await res.json(), calls]).toEqual([409, expect.objectContaining({ reason: 'too_many_scripts' }), []]);
    });

    it("counts a team's installs together, and refuses before the first goes", async () => {
      const { scripts, slug } = await world();
      const team = tenantId.parse(ulid());
      await host.admin.createTenant(staff, { id: team, slug: `team-${n}`, name: 'team' });
      const ids = [ulid(), ulid()].map((id) => scopeId.parse(id));
      for (const id of ids) {
        await ok(await post('/scopes', { tenantId: team, scopeId: id, vertical: slug }), 201);
        await ok(await post(`/tenants/${team}/scopes/${id}/activate`));
        stores.set(`${scripts[1]} ${id}`, ['another']);
      }
      await host.admin.setTenantStatus(staff, team, 'deleting');
      const all = () => api({ reapScriptsPerRun: 1 }).request(`/tenants/${team}/reap`, { method: 'POST', headers, body: '{}' });
      const res = await all();
      expect([res.status, await res.json()]).toEqual([409, expect.objectContaining({ reason: 'too_many_scripts', scripts: 2, detail: expect.stringContaining('one at a time') })]);
      expect(ids.map((id) => rowsOf(scripts[1]!, id).length)).toEqual([1, 1]);
      // One of them on its own, and then the rest fit.
      await ok(await post(`/tenants/${team}/scopes/${ids[0]}/archive`));
      await ok(await post(`/tenants/${team}/scopes/${ids[0]}/reap`, { backup: false }));
      await ok(await all());
    });

    it('with a copy is refused, by name and with the way on, where an earlier script is too old to say what it holds', async () => {
      const { sid, scripts } = await world();
      personIn(scripts[0]!, sid);
      await archive(sid);
      for (const status of [501, 404]) {
        tooOld.set(scripts[0]!, status);
        const res = await post(`/tenants/${t}/scopes/${sid}/reap`);
        expect([res.status, await res.json()]).toEqual([409, expect.objectContaining({ reason: 'kept_copy', detail: expect.stringMatching(new RegExp(`'${scripts[0]}'.*does not say what it holds.*backup=false`)) })]);
        expect([await statusOf(sid), rowsOf(scripts[0]!, sid).length]).toEqual(['archived', 2]);
      }
      expect(calls.filter((call) => call.endsWith(' delete'))).toEqual([]);
    });

    it('does not wait for a script that never answers', async () => {
      const { sid, scripts } = await world();
      await archive(sid);
      hanging.add(scripts[0]!);
      for (const backup of [true, false]) {
        const res = await api({ otherScriptDeadlineMs: HANG_MS }).request(`/tenants/${t}/scopes/${sid}/reap`, { method: 'POST', headers, body: JSON.stringify({ backup }) });
        expect([res.status, await res.json()]).toEqual([504, expect.objectContaining({ detail: expect.stringContaining(`'${scripts[0]}'`) })]);
      }
      expect(await statusOf(sid)).toBe('archived');
      hanging.clear();
      await ok(await reap(sid));
    });

    it('takes its copy and ends where no earlier script holds a row of it', async () => {
      const { sid, scripts } = await world();
      personIn(scripts[1]!, sid);
      await archive(sid);
      const res = await post(`/tenants/${t}/scopes/${sid}/reap`);
      await ok(res);
      expect(await statusOf(sid)).toBe('reaped');
    });

    it('records an earlier script that predates the delete as holding storage, and ends', async () => {
      const { sid, scripts } = await world();
      await archive(sid);
      failing.set(scripts[0]!, new ControlPlaneError(501, 'no such verb'));
      const res = await reap(sid);
      await ok(res);
      expect(await res.json()).toMatchObject({ storageStranded: true });
      expect(await host.admin.listScopeScriptCopies(staff, { tenantId: t, scopeId: sid })).toMatchObject([{ scriptRef: scripts[0], state: 'stranded' }]);
    });

    it('ends without an earlier script that the list of scripts no longer has', async () => {
      const { sid, scripts } = await world();
      await archive(sid);
      failing.set(scripts[0]!, new ControlPlaneError(502, NOT_FOUND));
      listed = async () => [scripts[1]!];
      await ok(await reap(sid));
      expect(await statusOf(sid)).toBe('reaped');
    });
  });

  describe('once it is on record as running in the newest script, where nothing of it is', () => {
    it.each<[string, { unserved?: boolean }, (w: { scripts: string[]; own: string }) => string]>([
      ["an earlier major's script", {}, ({ scripts }) => scripts[0]!],
      ["the prod version's own script, of an app with one major", { unserved: true }, ({ own }) => own],
    ])('an erasure and a reap still reach %s', async (_, opts, where) => {
      const w = await world(opts.unserved ? ['1.0.0'] : undefined, { ...opts, adopted: true });
      const ref = where(w);
      const who = personIn(ref, w.sid);
      signIn.before = (at) => { if (at === ref) throw new ControlPlaneError(503, 'app unreachable'); };
      try {
        await expectOwed(await shred(w.sid, who), 502);
        calls.length = 0;
        expect(await pass(who)).toEqual({ erased: 0, settled: 0, owed: 1 });
        expect(calls.filter((c) => c.endsWith(' redact'))).toEqual([]);
      } finally {
        signIn.before = undefined;
      }
      expect(await pass(who)).toEqual({ erased: 1, settled: 0, owed: 0 });
      expect(await leftIn(ref, w.sid)).toEqual([['another'], ['member', 'owner']]);
      await archive(w.sid);
      await ok(await post(`/tenants/${t}/scopes/${w.sid}/reap`), 409);
      expect(rowsOf(ref, w.sid)).toEqual(['another']);
      await ok(await reap(w.sid));
      expect(await leftIn(ref, w.sid)).toEqual([[], []]);
    });

    /** The ledger's word on a copy of the install that a move left in `ref`. */
    const leftByAMove = async (sid: ScopeId, ref: string, state: 'done' | 'retained') => {
      const moveId = ulid();
      await host.admin.recordScopeScriptCopy(staff, t, sid, ref, moveId, { role: 'source', leaseMs: 60_000 });
      await host.admin.settleScopeScriptCopy(staff, t, sid, ref, moveId, state);
    };

    it('an erasure and a reap ask nothing of a script whose copy the ledger says was wiped', async () => {
      const { sid, scripts } = await world(undefined, { adopted: true });
      const who = personIn(scripts[1]!, sid);
      await leftByAMove(sid, scripts[0]!, 'done');
      await ok(await shred(sid, who));
      await archive(sid);
      await ok(await reap(sid));
      expect(calls.filter((c) => c.startsWith(`${scripts[0]} `))).toEqual([]);
    });

    it("an erasure and a reap still reach the own script of the version before the one it was bound to by hand", async () => {
      const { sid, owns, pushed, slug } = await world(['1.0.0', '1.1.0'], { unserved: true });
      const who = personIn(owns[0]!, sid);
      await ok(await post(`/tenants/${t}/scopes/${sid}/version`, { versionId: pushed[1] }));
      expect(await host.admin.getScopeRecord(staff, t, sid)).toMatchObject({ vertical: slug, verticalVersionId: pushed[1] });
      await ok(await shred(sid, who));
      expect(await leftIn(owns[0]!, sid)).toEqual([['another'], ['member', 'owner']]);
      await archive(sid);
      await ok(await post(`/tenants/${t}/scopes/${sid}/reap`), 409);
      await ok(await reap(sid));
      expect(await leftIn(owns[0]!, sid)).toEqual([[], []]);
    });

    describe('made before moves were recorded', () => {
      const MADE = '2026-09-01T00:00:00.000Z';
      /** An install of that age that was bound by hand to the script of `which` version, and then runs in the serving script again. */
      const bound = async (which: 0 | 1, { fork = false } = {}) => {
        const w = await world(['1.0.0', '1.1.0']);
        sql('UPDATE scopes SET created_at = ?, forked_from = ? WHERE scope_id = ?', MADE, fork ? scopeId.parse(ulid()) : null, w.sid);
        await host.admin.bindScopeVersion(staff, t, w.sid, w.pushed[which]!);
        await host.admin.setScopeServingRef(staff, t, w.sid, w.scripts[0]!);
        const who = personIn(w.owns[which]!, w.sid);
        stores.set(`${w.scripts[0]} ${w.sid}`, ['another']);
        return { ...w, who, ref: w.owns[which]! };
      };

      it.each([['an install bound to a version promoted after the app was first served in place', 1, false], ['a fork', 0, true]] as const)('an erasure and a reap ask the own script of each version it was bound to: %s', async (_, which, fork) => {
        const { sid, who, ref } = await bound(which, { fork });
        await ok(await shred(sid, who));
        expect(await leftIn(ref, sid)).toEqual([['another'], ['member', 'owner']]);
        await archive(sid);
        await ok(await post(`/tenants/${t}/scopes/${sid}/reap`), 409);
        await ok(await reap(sid));
        expect(await leftIn(ref, sid)).toEqual([[], []]);
      });

      it('asks no own script of a version it was only advanced to where it was served from, unless it was then taken off that script or the log does not add up', async () => {
        const { slug, scripts, owns, pushed } = await world(['1.0.0', '1.1.0', '1.2.0']);
        const sid = scopeId.parse(ulid());
        await ok(await post('/scopes', { tenantId: t, scopeId: sid, vertical: slug }), 201);
        await ok(await post(`/tenants/${t}/scopes/${sid}/activate`));
        sql('UPDATE scopes SET created_at = ? WHERE scope_id = ?', MADE, sid);
        for (const versionId of pushed) await host.admin.bindScopeVersion(staff, t, sid, versionId);
        const asked = async () => {
          calls.length = 0;
          await ok(await shred(sid, dataSubjectId.parse(ulid())));
          return [...askedOf()].sort();
        };
        // The first is what the app's name led to before it was served in place.
        expect(await asked()).toEqual([scripts[0], owns[0]].sort());
        await host.admin.setScopeServingRef(staff, t, sid, null);
        await host.admin.setScopeServingRef(staff, t, sid, scripts[0]!);
        expect(await asked()).toEqual([scripts[0], owns[0], owns[2]].sort());
        sql("DELETE FROM _substrat_admin_log WHERE id = (SELECT max(id) FROM _substrat_admin_log WHERE scope_id = ? AND action = 'setScopeServingRef')", sid);
        expect(await asked()).toEqual([scripts[0], ...owns].sort());
        // A gap in the middle, with the script on record at the end of it.
        await host.admin.setScopeServingRef(staff, t, sid, scripts[0]!);
        expect(await asked()).toEqual([scripts[0], ...owns].sort());
      });

      it('asks the own script of every version since where the log no longer shows that it was made', async () => {
        const { sid, who, ref } = await bound(1, { fork: true });
        sql('DELETE FROM _substrat_admin_log WHERE scope_id = ?', sid);
        await ok(await shred(sid, who));
        expect(rowsOf(ref, sid)).toEqual(['another']);
      });

      it('leaves out a version whose script the retention removed, and reads nothing for an install made since', async () => {
        const { sid, who, pushed } = await bound(1);
        sql('UPDATE vertical_versions SET bundle_pruned_at = ? WHERE id = ?', MADE, pushed[1]);
        calls.length = 0;
        await ok(await shred(sid, who));
        expect([...askedOf()].some((ref) => ref.endsWith(pushed[1]!.toLowerCase()))).toBe(false);
        sql('UPDATE scopes SET created_at = ? WHERE scope_id = ?', new Date().toISOString(), sid);
        const log = vi.spyOn(host.admin, 'auditLog');
        await ok(await shred(sid, dataSubjectId.parse(ulid())));
        expect(log.mock.calls.filter(([, filter]) => filter?.scopeId === sid && [filter.action].flat().includes('bindScopeVersion'))).toEqual([]);
      });
    });

    it("a team's reap with copies stops before anything of any scope goes", async () => {
      const { sid, scripts, slug } = await world(undefined, { adopted: true });
      const team = tenantId.parse(ulid());
      await host.admin.createTenant(staff, { id: team, slug: `team-${n}`, name: 'team' });
      const [first, second] = [ulid(), ulid()].map((id) => scopeId.parse(id));
      for (const id of [first!, second!]) {
        await ok(await post('/scopes', { tenantId: team, scopeId: id, vertical: slug }), 201);
        await ok(await post(`/tenants/${team}/scopes/${id}/activate`));
        stores.set(`${scripts[1]} ${id}`, ['another']);
      }
      stores.set(`${scripts[0]} ${second}`, ['another']);
      await host.admin.setTenantStatus(staff, team, 'deleting');
      await ok(await post(`/tenants/${team}/reap`, { backup: true }), 409);
      expect([first, second].map((id) => rowsOf(scripts[1]!, id!).length).concat(rowsOf(scripts[0]!, second!).length)).toEqual([1, 1, 1]);
      await ok(await post(`/tenants/${team}/reap`, {}));
      expect([first, second].map((id) => rowsOf(scripts[1]!, id!).length).concat(rowsOf(scripts[0]!, second!).length)).toEqual([0, 0, 0]);
      expect(sid).toBeTruthy();
    });

    it.each([[1], [2]])('an erasure asks every script though %i of them, named by the ledger, used up the time of a try', async (entries) => {
      const { slug, sid, pushed, own } = await world(['1.0.0'], { unserved: 'always' });
      const refs = plant(slug, pushed[0]!, 9);
      const who = personIn(own, sid);
      const copies = refs.slice(6, 6 + entries);
      for (const ref of [refs[1]!, refs[3]!, ...copies]) stores.set(`${ref} ${sid}`, [who, 'another']);
      for (const ref of copies) await leftByAMove(sid, ref, 'retained');
      slow.set(refs[6]!, 400);
      stopClock();
      const timed = api({ otherScriptsTryMs: 200 });
      await timed.request(`/tenants/${t}/scopes/${sid}/subjects/${who}/shred`, { method: 'POST', headers });
      const owed = async () => (await host.admin.dueOwedErasures!(staff, '2999-01-01T00:00:00.000Z', 500)).filter((o) => o.subjectId === who);
      for (let i = 0; i < 9 && (await owed()).length > 0; i++) await timed.retryOwedErasures({ actor: staff, due: await owed() });
      expect(await owed()).toEqual([]);
      expect([own, ...refs].filter((ref) => !askedOf().has(ref) || rowsOf(ref, sid).includes(who))).toEqual([]);
    });

    it('an erasure judges a script the ledger names as the copy it is, and not as one it has to ask first', async () => {
      const { sid, scripts } = await world(undefined, { adopted: true });
      const who = personIn(scripts[0]!, sid);
      await leftByAMove(sid, scripts[0]!, 'retained');
      await ok(await shred(sid, who));
      expect(await leftIn(scripts[0]!, sid)).toEqual([['another'], ['member', 'owner']]);
      expect(calls).not.toContain(`${scripts[0]} tables`);
    });

    it.each<[string, (w: { sid: ScopeId; scripts: string[]; own: string; pushed: string[] }) => Promise<string>]>([
      ['the serving script, where the record names the own script of a version', async ({ sid, scripts, pushed }) => {
        await host.admin.bindScopeVersion(staff, t, sid, pushed[0]!);
        return scripts[0]!;
      }],
      ["a version's own script, where the record names the serving script and the install is older than the copy ledger", async ({ sid, scripts, own }) => {
        sql('UPDATE scopes SET created_at = ? WHERE scope_id = ?', '2026-10-01T00:00:00.000Z', sid);
        await host.admin.setScopeServingRef(staff, t, sid, scripts[0]!);
        return own;
      }],
      ["a version's own script, where the ledger says the install came from yet another", async ({ sid, scripts, own }) => {
        await host.admin.setScopeServingRef(staff, t, sid, scripts[0]!);
        await leftByAMove(sid, 'elsewhere', 'done');
        return own;
      }],
      ['a script the ledger says a move landed in', async ({ sid }) => {
        await host.admin.recordScopeScriptCopy(staff, t, sid, 'landed-in', ulid(), { role: 'destination', leaseMs: 60_000 });
        const [entry] = await host.admin.listScopeScriptCopies(staff, { tenantId: t, scopeId: sid, limit: 10 });
        await host.admin.settleScopeScriptCopy(staff, t, sid, 'landed-in', entry!.moveId, 'done');
        return 'landed-in';
      }],
    ])('an erasure and a reap reach %s', async (_, put) => {
      const w = await world(['1.0.0'], { unserved: true });
      const ref = await put(w);
      const who = personIn(ref, w.sid);
      await ok(await shred(w.sid, who));
      expect(await leftIn(ref, w.sid)).toEqual([['another'], ['member', 'owner']]);
      await archive(w.sid);
      await ok(await post(`/tenants/${t}/scopes/${w.sid}/reap`), 409);
      await ok(await reap(w.sid));
      expect(await leftIn(ref, w.sid)).toEqual([[], []]);
    });

    it('an erasure of a fork asks no script its ledger does not name', async () => {
      const { sid, scripts } = await world(['1.0.0'], { unserved: true, adopted: true });
      const other = scopeId.parse(ulid());
      await ok(await post('/scopes', { tenantId: t, scopeId: other, vertical: (await host.admin.getScopeRecord(staff, t, sid))!.vertical }), 201);
      sql('UPDATE scopes SET forked_from = ? WHERE scope_id = ?', other, sid);
      const who = personIn(scripts[0]!, sid);
      await ok(await shred(sid, who));
      expect(askedOf()).toEqual(new Set([scripts[0]]));
    });

    it('an erasure takes the word of a script whose data went to one the ledger says was wiped since', async () => {
      const { sid, scripts } = await world(undefined, { adopted: true });
      const who = personIn(scripts[1]!, sid);
      await leftByAMove(sid, 'between', 'done');
      carriedTo.set(scripts[0]!, 'between');
      await ok(await shred(sid, who));
      expect(await leftIn(scripts[1]!, sid)).toEqual([['another'], ['member', 'owner']]);
    });

    it('a reap takes its copy past one a move left on purpose, and wipes that too', async () => {
      const { sid, scripts } = await world(undefined, { adopted: true });
      for (const ref of scripts) personIn(ref, sid);
      await leftByAMove(sid, scripts[0]!, 'retained');
      await archive(sid);
      await ok(await post(`/tenants/${t}/scopes/${sid}/reap`));
      expect(await leftIn(scripts[0]!, sid)).toEqual([[], []]);
    });
  });

  describe("an erasure of an app with a scope store takes the person's store actors", () => {
    const KEY = 'store-actor-key-0123456789abcdef0123456789abcdef';
    const ISSUER = 'https://issuer.example';
    let driver: ReturnType<typeof fakeStoreDriver>;
    let before: typeof app;
    beforeEach(() => {
      before = app;
      driver = fakeStoreDriver();
      app = api({
        storeDrivers: [{ driver: 'graph', isolationBasis: { kind: 'writtenInRepo' }, dumpPageMaxBytes: 900_000 }],
        platformScopeStores: platformOver(driver), storeActorKeys: async () => [KEY],
      });
      // The pure host records no sign-in (the hosted directory does).
      Object.assign(host.admin, { scopeSignIn: async () => ({ issuer: ISSUER, clientId: 'app' }) });
    });
    afterEach(() => {
      app = before;
      signIn.before = undefined;
      delete (host.admin as { scopeSignIn?: unknown }).scopeSignIn;
    });
    /** On record as running in the newest script, since a store is asked for nobody where the version is not known. */
    const withStore = async (versions?: string[], opts: Parameters<typeof world>[1] = {}) => {
      const made = await world(versions, { ...opts, adopted: true });
      sql(`UPDATE vertical_versions SET manifest_json = json_set(manifest_json, '$.scopeStores', json('[{"binding":"GRAPH","driver":"graph"}]')) WHERE vertical_slug = ?`, made.slug);
      sql("INSERT INTO vertical_scope_stores (vertical_slug, binding, driver, first_version_id) VALUES (?, 'GRAPH', 'graph', ?)", made.slug, made.pushed[0]);
      return made;
    };
    /** The actors each erasure of the store was asked for. */
    const erased = () => driver.calls.filter((c) => c.operation === 'substrat.erase').map((c) => ((c.input as { actors?: string[] }).actors ?? []));
    const actorsOf = (...subs: string[]) => Promise.all(subs.map((sub) => storePersonActors([KEY], ISSUER, sub))).then((a) => a.flat());

    /** What the owed row has found so far. */
    const foundOn = (sid: ScopeId) => {
      const { directory } = host as unknown as { directory: { prepare(sql: string): { get(...p: unknown[]): unknown } } };
      const row = directory.prepare('SELECT actors FROM _substrat_owed_erasures WHERE scope_id = ?').get(sid) as { actors: string | null } | undefined;
      return row?.actors ? (JSON.parse(row.actors) as { found?: string[] }).found ?? [] : [];
    };
    /** The person signs in to `ref` with `sub`. */
    const login = (ref: string, sid: ScopeId, who: string, sub: string) => {
      stores.set(`${ref} ${sid}`, [who, 'another']);
      if (signIn.run(ref, t, 'SELECT 1 FROM identity WHERE scope_id = ?', sid).length === 0) signIn.fill(ref, t, sid);
      signIn.run(ref, t, 'INSERT INTO identity VALUES (?, ?, ?)', sid, sub, who);
    };
    const down = (...refs: string[]) => refs.forEach((ref) => failing.set(ref, new ControlPlaneError(503, 'app unreachable')));

    it('at one try where every script answers', async () => {
      const { sid, scripts } = await withStore();
      const who = dataSubjectId.parse(ulid());
      login(scripts[1]!, sid, who, 'live');
      await ok(await shred(sid, who));
      expect(erased()).toEqual([await actorsOf('live')]);
    });

    it('found before another script was silent, by the time the erasure is done', async () => {
      const { sid, scripts } = await withStore();
      const who = dataSubjectId.parse(ulid());
      login(scripts[1]!, sid, who, 'live');
      down(scripts[0]!);
      await expectOwed(await shred(sid, who), 503);
      expect((await signIn.held(scripts[1]!, t, sid)).people).not.toContain(who);
      failing.clear();
      await expect(pass(who)).resolves.toEqual({ erased: 1, settled: 0, owed: 0 });
      expect(erased().at(-1)).toEqual(await actorsOf('live'));
    });

    it('at the first try, past a script that is silent, and those of its own logins once it answers', async () => {
      const { sid, scripts } = await withStore();
      const who = dataSubjectId.parse(ulid());
      login(scripts[1]!, sid, who, 'live');
      login(scripts[0]!, sid, who, 'old');
      const [live, old] = [await actorsOf('live'), await actorsOf('old')];
      const atMark: unknown[] = [];
      signIn.before = (ref, op) => void (op === 'append' && atMark.push([ref, foundOn(sid)]));
      down(scripts[0]!);
      await expectOwed(await shred(sid, who), 503);
      expect(erased()).toEqual([live]);
      await expect(pass(who)).resolves.toEqual({ erased: 0, settled: 0, owed: 1 });
      failing.clear();
      await expect(pass(who)).resolves.toEqual({ erased: 1, settled: 0, owed: 0 });
      expect(erased()).toEqual([live, live, [...live, ...old]]);
      // Each was on the owed row before the mark that removed its login.
      expect(atMark).toEqual([[scripts[1], live], [scripts[1], live], [scripts[1], live], [scripts[0], [...live, ...old]]]);
      expect(foundOn(sid)).toEqual([]);
    });

    it('of a script that could not be asked for its logins, which the erasure waits for, and no script after it holds up what is found', async () => {
      const { sid, scripts } = await withStore(['1.0.0', '2.0.0', '3.0.0']);
      const who = dataSubjectId.parse(ulid());
      for (const [i, ref] of scripts.entries()) login(ref, sid, who, `s${i}`);
      for (const ref of scripts.slice(0, 2)) silent.add(`${ref} sign-in read`);
      await expectOwed(await shred(sid, who), 502);
      expect(erased()).toEqual([await actorsOf('s2')]);
      silent.delete(`${scripts[0]} sign-in read`);
      for (let i = 0; i < 2; i++) await expect(pass(who)).resolves.toEqual({ erased: 0, settled: 0, owed: 1 });
      expect(new Set(erased().at(-1))).toEqual(new Set(await actorsOf('s0', 's2')));
      silent.clear();
      await expect(pass(who)).resolves.toEqual({ erased: 1, settled: 0, owed: 0 });
      expect(new Set(erased().at(-1))).toEqual(new Set(await actorsOf('s0', 's1', 's2')));
    });

    it('once, of a script that can never take the mark, and runs nothing else of the erasure again for it', async () => {
      const { sid, scripts } = await withStore();
      const who = dataSubjectId.parse(ulid());
      login(scripts[1]!, sid, who, 'live');
      login(scripts[0]!, sid, who, 'old');
      signIn.run(scripts[0]!, t, 'DROP TABLE person_erased');
      const { owed } = await expectOwed(await shred(sid, who), 502);
      expect(new Set(erased().at(-1))).toEqual(new Set(await actorsOf('live', 'old')));
      calls.length = 0;
      await expect(pass(who)).resolves.toEqual({ erased: 0, settled: 0, owed: 1 });
      expect(calls.filter((c) => c.endsWith('redact'))).toEqual([]);
      const [row] = (await host.admin.owedErasures!(staff, t)).erasures.filter((o) => o.subjectId === who);
      expect(row!.reason).toBe(owed.reason);
      // One made since is kept, and the next try erases it though the script still does not take the mark.
      login(scripts[0]!, sid, who, 'later');
      for (let i = 0; i < 2; i++) await pass(who);
      expect(new Set(erased().at(-1))).toEqual(new Set(await actorsOf('live', 'old', 'later')));
    });

    it('of an app with 600 versions, one silent, for no call more to any of them', async () => {
      const { slug, sid, pushed, scripts } = await withStore(['1.0.0'], { unserved: true });
      // The log no longer shows when the app was first served in place, so every version's own script is asked.
      sql("DELETE FROM _substrat_admin_log WHERE id = (SELECT min(id) FROM _substrat_admin_log WHERE action = 'setVerticalServing' AND after LIKE ?)", `%${slug}"%`);
      const refs = plant(slug, pushed[0]!, 600);
      const who = dataSubjectId.parse(ulid());
      login(scripts[0]!, sid, who, 'live');
      for (const i of [3, 300, 550]) login(refs[i]!, sid, who, `v${i}`);
      down(refs[300]!);
      const holds = vi.spyOn(host.admin, 'holdOwedErasure');
      await expectOwed(await shred(sid, who), 503);
      expect(new Set(erased().flat())).toEqual(new Set(await actorsOf('live', 'v3')));
      expect(calls.filter((c) => c.endsWith('logins'))).toEqual([`${scripts[0]} logins`]);
      expect(Math.max(...refs.map((ref) => calls.filter((c) => c === `${ref} sign-in read`).length))).toBe(1);
      // The request's own, one for each of the two found, and the last read before the stores.
      expect(holds).toHaveBeenCalledTimes(4);
      await pass(who);
      expect(new Set(erased().at(-1))).toEqual(new Set(await actorsOf('live', 'v3', 'v550')));
      failing.clear();
      for (let i = 0; i < 4 && foundOn(sid).length > 0; i++) await pass(who);
      expect(new Set(erased().at(-1))).toEqual(new Set(await actorsOf('live', 'v3', 'v300', 'v550')));
      expect(foundOn(sid)).toEqual([]);
    }, 30_000);

    it('that the request names, and asks no script for others', async () => {
      const { sid, scripts } = await withStore();
      const who = dataSubjectId.parse(ulid());
      for (const [i, ref] of scripts.entries()) login(ref, sid, who, `s${i}`);
      down(scripts[0]!);
      await expectOwed(await post(`/tenants/${t}/scopes/${sid}/subjects/${who}/shred`, { signIns: [{ issuer: ISSUER, sub: 'named' }] }), 503);
      failing.clear();
      await expect(pass(who)).resolves.toEqual({ erased: 1, settled: 0, owed: 0 });
      expect(new Set(erased().flat())).toEqual(new Set(await actorsOf('named')));
      expect(calls.filter((c) => c.endsWith('logins'))).toEqual([]);
    });

    it('that an earlier try found, beside those a later request names', async () => {
      const { sid, scripts } = await withStore();
      const who = dataSubjectId.parse(ulid());
      login(scripts[1]!, sid, who, 'live');
      down(scripts[0]!);
      await expectOwed(await shred(sid, who), 503);
      await expectOwed(await post(`/tenants/${t}/scopes/${sid}/subjects/${who}/shred`, { signIns: [{ issuer: ISSUER, sub: 'named' }] }), 503);
      failing.clear();
      await expect(pass(who)).resolves.toEqual({ erased: 1, settled: 0, owed: 0 });
      expect(new Set(erased().at(-1))).toEqual(new Set(await actorsOf('live', 'named')));
    });

    it('that another try of it found meanwhile', async () => {
      const { sid, scripts } = await withStore();
      const who = dataSubjectId.parse(ulid());
      const [other] = await actorsOf('other');
      signIn.before = (ref, op) => {
        if (ref === scripts[1] && op === 'read') void host.admin.holdOwedErasure!(staff, t, sid, who, null, [other!]);
      };
      login(scripts[1]!, sid, who, 'live');
      await ok(await shred(sid, who));
      expect(new Set(erased().flat())).toEqual(new Set([...(await actorsOf('live')), other]));
    });

    it('and leaves the logins where they are while what was found cannot be kept', async () => {
      const { sid, scripts } = await withStore();
      const who = dataSubjectId.parse(ulid());
      login(scripts[1]!, sid, who, 'live');
      const hold = host.admin.holdOwedErasure!.bind(host.admin);
      vi.spyOn(host.admin, 'holdOwedErasure').mockImplementation(async (...args) => {
        if (args[5]?.length) throw new Error('directory away');
        return hold(...args);
      });
      expect((await shred(sid, who)).status).toBe(202);
      expect((await signIn.held(scripts[1]!, t, sid)).people).toContain(who);
      expect(calls.filter((c) => c.endsWith('redact'))).toEqual([]);
    });

    it('however many, no more at a time than a store takes', async () => {
      const { sid, scripts } = await withStore();
      const who = dataSubjectId.parse(ulid());
      const subs = Array.from({ length: 70 }, (_, i) => `many-${i}`);
      for (const sub of subs) login(scripts[0]!, sid, who, sub);
      await ok(await shred(sid, who));
      expect(erased().map((some) => some.length)).toEqual([64, 6]);
      expect(new Set(erased().flat())).toEqual(new Set(await actorsOf(...subs)));
    });

    describe('of an app that takes its people from another (K-63)', () => {
      const DEAD = 'https://other-issuer.example';
      /** An app with a scope store whose people come from `master`'s, the person signed in there as `own`. */
      const family = async () => {
        const master = await world(['1.0.0'], { adopted: true });
        const dep = await withStore(['1.0.0']);
        sql(`UPDATE vertical_versions SET manifest_json = json_set(manifest_json, '$.people', json(?)) WHERE vertical_slug = ?`, JSON.stringify({ master: master.slug }), dep.slug);
        const who = dataSubjectId.parse(ulid());
        login(dep.scripts[0]!, dep.sid, who, 'own');
        return { master, dep, who, script: dep.scripts[0]! };
      };
      /** The worker's own run: the doors owed now, then the erasures. */
      const run = async (who: string) => {
        await retryOwedDependentErasures({
          admin: host.admin, actor: staff, now: '2999-01-01T00:00:00.000Z',
          due: (await host.admin.dueDependentErasures!(staff, '2999-01-01T00:00:00.000Z', 100)).filter((o) => o.subjectId === who),
          erase: erasePersonAtScope({
            admin: host.admin, actor: staff, moveWaitMs: 0, beforeDoor: (at) => app.keepStoreActors({ actor: staff, ...at }),
            deploymentOf: async (scope) => deployment(scope.servingRef!),
          }),
        });
        return pass(who);
      };
      const loginsIn = (ref: string, sid: ScopeId, who: string) =>
        signIn.run(ref, t, 'SELECT sub FROM identity WHERE scope_id = ? AND principal = ?', sid, who).map((r) => r['sub']);
      beforeEach(() => {
        people.door = (ref, sid, who) => {
          const logins = loginsIn(ref, scopeId.parse(sid), who).length;
          signIn.run(ref, t, 'DELETE FROM identity WHERE scope_id = ? AND principal = ?', sid, who);
          return { logins, seats: 0 };
        };
      });
      const dependentsOf = async (res: Response) => ((await res.json()) as SubjectShredReceipt).dependents;

      it('erased at that app itself: the control', async () => {
        const { dep, who } = await family();
        await ok(await shred(dep.sid, who));
        expect(erased()).toEqual([await actorsOf('own')]);
      });

      it('found before its door removes the login they come from', async () => {
        const { master, dep, who, script } = await family();
        const res = await shred(master.sid, who);
        await ok(res);
        expect(await dependentsOf(res)).toMatchObject([{ scopeId: dep.sid, outcome: 'erased', logins: 1, ownData: { outcome: expect.stringMatching(/^(erased|nothing-declared)$/) } }]);
        expect(erased()).toEqual([await actorsOf('own')]);
        expect(loginsIn(script, dep.sid, who)).toEqual([]);
        expect(calls.indexOf(`${script} logins`)).toBeLessThan(calls.indexOf(`${script} door`));
      });

      it('kept where the sign-in on record is cleared right after the door', async () => {
        const { master, who } = await family();
        const door = people.door!;
        people.door = (...at) => { Object.assign(host.admin, { scopeSignIn: async () => null }); return door(...at); };
        await ok(await shred(master.sid, who));
        expect(erased()).toEqual([await actorsOf('own')]);
      });

      it('found by the scheduled pass too, where the door did not answer the request', async () => {
        const { master, dep, who, script } = await family();
        down(script);
        await ok(await shred(master.sid, who));
        expect(erased()).toEqual([]);
        failing.clear();
        await expect(run(who)).resolves.toEqual({ erased: 1, settled: 0, owed: 0 });
        expect(erased()).toEqual([await actorsOf('own')]);
        expect(loginsIn(script, dep.sid, who)).toEqual([]);
      });

      it('kept when the door removed the login and its answer was lost', async () => {
        const { master, dep, who, script } = await family();
        const door = people.door!;
        people.door = (...at) => { door(...at); throw new ControlPlaneError(504, 'no answer in time'); };
        await ok(await shred(master.sid, who));
        expect(loginsIn(script, dep.sid, who)).toEqual([]);
        expect(foundOn(dep.sid)).toEqual(await actorsOf('own'));
        people.door = door;
        await expect(run(who)).resolves.toEqual({ erased: 1, settled: 0, owed: 0 });
        expect(erased()).toEqual([await actorsOf('own')]);
      });

      it.each(['the lookup', 'keeping them'])('and its door is not asked while %s fails', async (what) => {
        const { master, dep, who, script } = await family();
        const why = what === 'the lookup' ? /its people door was not asked: .*predates .* push the app again: naming them does not skip this$/ : /its people door was not asked: directory away/;
        if (what === 'the lookup') noLogins.add(script);
        else {
          const hold = host.admin.holdOwedErasure!.bind(host.admin);
          vi.spyOn(host.admin, 'holdOwedErasure').mockImplementation(async (...args) => {
            if (args[5]?.length) throw new Error('directory away');
            return hold(...args);
          });
        }
        const res = await shred(master.sid, who);
        await ok(res);
        expect(await dependentsOf(res)).toMatchObject([{ outcome: 'outstanding', error: expect.stringMatching(why), ownData: { outcome: 'owed', kind: 'door-down' } }]);
        expect(calls).not.toContain(`${script} door`);
        expect(loginsIn(script, dep.sid, who)).toEqual(['own']);
        noLogins.clear();
        vi.mocked(host.admin.holdOwedErasure!).mockRestore?.();
        await expect(run(who)).resolves.toEqual({ erased: 1, settled: 0, owed: 0 });
        expect(erased()).toEqual([await actorsOf('own')]);
      });

      it('kept though its store cannot erase a person yet, for when it can', async () => {
        const { master, dep, who, script } = await family();
        const can = app;
        app = api({
          storeDrivers: [{ driver: 'graph', isolationBasis: { kind: 'writtenInRepo' }, dumpPageMaxBytes: 900_000, erasure: 'pending' }],
          platformScopeStores: platformOver(driver), storeActorKeys: async () => [KEY],
        });
        await ok(await shred(master.sid, who));
        expect(loginsIn(script, dep.sid, who)).toEqual([]);
        expect(erased()).toEqual([]);
        app = can;
        await expect(run(who)).resolves.toEqual({ erased: 1, settled: 0, owed: 0 });
        expect(erased()).toEqual([await actorsOf('own')]);
      });

      it('beside those the request names, which also repairs one whose logins are gone', async () => {
        const { master, dep, who } = await family();
        const naming = () => post(`/tenants/${t}/scopes/${master.sid}/subjects/${who}/shred`, { signIns: [{ issuer: DEAD, sub: 'named' }] });
        const named = await storePersonActors([KEY], DEAD, 'named');
        await ok(await naming());
        expect(erased().map((a) => new Set(a))).toEqual([new Set([...named, ...(await actorsOf('own'))])]);
        await ok(await naming());
        expect(erased().at(-1)).toEqual(named);
        expect(foundOn(dep.sid)).toEqual([]);
      });

      /** `child` is a child of `parent` (K-64): its store's calls are signed by the parent's sign-in, and it has none of its own. */
      const childOf = (parent: ScopeId, child: ScopeId) => {
        sql('UPDATE scopes SET parent_scope_id = ? WHERE scope_id = ?', parent, child);
        Object.assign(host.admin, { scopeSignIn: async (_a: unknown, _t: unknown, s: string) => (s === child ? null : { issuer: ISSUER, clientId: 'app' }) });
      };

      it.each(['itself: the control', 'through the app it is a child of'])('of a child of the app its people come from, erased %s', async (how) => {
        const { master, dep, who } = await family();
        childOf(master.sid, dep.sid);
        login(master.scripts[0]!, master.sid, who, 'at-parent');
        await ok(await shred(how.startsWith('itself') ? dep.sid : master.sid, who));
        expect(erased()).toEqual([await actorsOf('at-parent')]);
      });

      it('of a child of another app that takes its people from there, whose own door is asked first', async () => {
        const { master, dep: parent, who } = await family();
        const child = await withStore(['1.0.0']);
        sql(`UPDATE vertical_versions SET manifest_json = json_set(manifest_json, '$.people', json(?)) WHERE vertical_slug = ?`, JSON.stringify({ master: parent.slug }), child.slug);
        // The parent keeps no store of its own.
        sql('DELETE FROM vertical_scope_stores WHERE vertical_slug = ?', parent.slug);
        childOf(parent.sid, child.sid);
        await ok(await shred(master.sid, who));
        expect(calls.filter((c) => c.endsWith(' door'))).toEqual([`${parent.scripts[0]} door`, `${child.scripts[0]} door`]);
        expect(erased()).toEqual([await actorsOf('own')]);
      });

      it('and owes a child that takes no people from there nothing, nor asks it', async () => {
        const { master, dep, who } = await family();
        const child = await withStore(['1.0.0']);
        childOf(dep.sid, child.sid);
        login(child.scripts[0]!, child.sid, who, 'at-child');
        const holds = vi.spyOn(host.admin, 'holdOwedErasure');
        await ok(await shred(master.sid, who));
        expect(holds.mock.calls.map((args) => args[2])).not.toContain(child.sid);
        expect((await host.admin.owedErasures!(staff, t)).erasures.filter((o) => o.subjectId === who)).toEqual([]);
        expect(calls.filter((c) => c.startsWith(child.scripts[0]!))).toEqual([]);
        expect(loginsIn(child.scripts[0]!, child.sid, who)).toEqual(['at-child']);
        expect(erased()).toEqual([await actorsOf('own')]);
      });

      it('and refuses with nothing erased, asked or owed elsewhere while the logins a child needs cannot be read', async () => {
        const { master, dep, who } = await family();
        childOf(master.sid, dep.sid);
        login(master.scripts[0]!, master.sid, who, 'at-parent');
        silent.add(`${master.scripts[0]} logins`);
        const { owed } = await expectOwed(await shred(master.sid, who), 503);
        expect(owed.reason).toMatch(/push it again: naming them does not skip this$/);
        expect(calls.filter((c) => /append|redact|door/.test(c))).toEqual([]);
        expect((await host.admin.owedErasures!(staff, t)).dependents.filter((d) => d.subjectId === who)).toEqual([]);
        silent.clear();
        await run(who);
        expect(erased()).toEqual([await actorsOf('at-parent')]);
      });

      it('and asks an app with no scope store for no logins', async () => {
        const { master, dep, who, script } = await family();
        sql('DELETE FROM vertical_scope_stores WHERE vertical_slug = ?', dep.slug);
        silent.add(`${script} logins`);
        await ok(await shred(master.sid, who));
        expect(calls.filter((c) => c.endsWith('logins'))).toEqual([]);
        expect(calls).toContain(`${script} door`);
      });
    });
  });

  it('asks its own script alone for an install born on record of an app with one major, for one read of the registry', async () => {
    const { slug, scripts } = await world(['1.0.0']);
    const sid = scopeId.parse(ulid());
    await ok(await post('/scopes', { tenantId: t, scopeId: sid, vertical: slug }), 201);
    await ok(await post(`/tenants/${t}/scopes/${sid}/activate`));
    const who = personIn(scripts[0]!, sid);
    const registry = vi.spyOn(host.admin, 'listVerticals');
    const channels = vi.spyOn(host.admin, 'listChannels');
    calls.length = 0;
    await ok(await shred(sid, who));
    expect(calls).toEqual(['sign-in read', 'sign-in append', 'redact'].map((op) => `${scripts[0]} ${op}`));
    expect([registry.mock.calls.length, channels.mock.calls.length]).toEqual([1, 0]);
    await archive(sid);
    calls.length = 0;
    await ok(await reap(sid));
    expect(calls).toEqual(['delete', 'sign-in read', 'sign-in clear'].map((op) => `${scripts[0]} ${op}`));
  });

  it("asks the serving script and the prod version's own where its app serves one major, and the second only what it holds", async () => {
    const { sid, own, scripts } = await world(['1.0.0']);
    const [script] = scripts;
    const who = personIn(script!, sid);
    await ok(await shred(sid, who));
    expect(calls).toEqual([...['sign-in read', 'sign-in append', 'redact'].map((op) => `${script} ${op}`), ...['sign-in read', 'tables', 'mark'].map((op) => `${own} ${op}`)]);
    await archive(sid);
    calls.length = 0;
    await ok(await reap(sid));
    expect(calls.filter((c) => c.startsWith(`${script} `))).toEqual(['tables', 'delete', 'sign-in read', 'sign-in clear'].map((op) => `${script} ${op}`));
    expect(calls).not.toContain(`${own} delete`);
  });
});

import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { SqliteScopeHost } from '@substrat-run/adapter-sqlite';
import { ulid, webCryptoSecretBox } from '@substrat-run/kernel';
import { dataSubjectId, platformActorId, scopeId, tenantId, type ScopeDumpTable, type ScopeId } from '@substrat-run/contracts';
import { ControlPlaneError, createControlPlaneApi, DEV_ACTOR_HEADER, UNSAFE_devPlatformActorAuth, type VerticalClient } from '../src/index.js';
import { memoryCopyJobs } from '../src/copy-job.js';
import { markErasedSignIns } from '../src/erased-in-old-copies.js';
import { onlyInKeptCopy } from '../src/sign-in-move.js';
import { SCOPE_STORE_BINDING } from './held-manifest.js';
import { SIGN_IN_BINDING, SignInStores } from './helpers/sign-in-stores.js';
import { NO_SERVICE_ACCOUNTS } from './no-service-accounts.js';

/** A copy of a scope keeps its sign-ins in a store of its own, so the people erased from the scope are marked there too. */
describe("the people erased from a scope are marked in a copy's sign-in store", () => {
  const staff = platformActorId.parse(ulid());
  const t = tenantId.parse(ulid());
  const headers = { [DEV_ACTOR_HEADER]: staff, 'content-type': 'application/json' };
  const signIn = new SignInStores();
  const dump: ScopeDumpTable[] = [{ name: 't', ddl: 'CREATE TABLE t(id TEXT)', columns: ['id'], rows: [['a']] }];
  /** Each script's scope stores, by the stamp of the load that made them. */
  const stamps = new Map<string, string | null>();
  /** What happened at each script, in order. */
  const order: string[] = [];
  /** Whom each load found marked there, and whether a copy is read in pages, which takes a job. */
  const markedAtLoad: unknown[][] = [];
  let paged = false;
  /** Who the app says owns a scope. */
  let ownerSeat: (sid: string) => Promise<{ owner: string | null }> = async () => ({ owner: null });
  let dir: string;
  let host: SqliteScopeHost;
  let app: ReturnType<typeof createControlPlaneApi>;
  let prod: ScopeId;
  let jobs: ReturnType<typeof memoryCopyJobs>;
  const versions: string[] = [];

  const deployment = (ref: string) => {
    const marker = (sid: string) => ({ loadStamp: stamps.get(`${ref} ${sid}`) ?? null, revision: '1' });
    return {
      ...NO_SERVICE_ACCOUNTS, scriptRef: ref, ...signIn.of(ref), ...signIn.sealsOf(ref, marker),
      listScopeTables: async () => [],
      exportScope: async () => dump,
      exportScopeStamped: async (sid: string) => ({ tables: dump, ...marker(sid) }),
      ...(paged ? {
        exportScopePage: async (_s: string, cursor: string | null) => ({ tables: dump, next: cursor === null ? 'last' : null, loadStamp: null, revision: '1' }),
        stageScopePage: async () => ({ staged: true }),
        discardStagedScope: async () => undefined,
      } : {}),
      databaseSize: async () => 1024,
      loadMarker: async (sid: string) => signIn.marked(ref, sid, marker(sid)),
      restoreScope: async (_t: string, sid: string, tables: ScopeDumpTable[], opts?: { loadStamp?: string; awaits?: string; owedErasures?: string[] }) => {
        stamps.set(`${ref} ${sid}`, opts?.loadStamp ?? null);
        markedAtLoad.push(marked(ref, sid));
        signIn.loaded(ref, sid, opts);
        return { tables: tables.length, ...(opts?.owedErasures ? { erasuresOwed: opts.owedErasures.length } : {}) };
      },
      configureInstance: async ({ scopeId: sid, entries }: { scopeId: string; entries: { key: string; value: string }[] }) => {
        order.push(`configure ${sid}`);
        for (const { key, value } of entries) signIn.set(ref, t, sid, key, value);
      },
      redactSubject: async () => ({ events: 0, intents: 0, jobRuns: 0, idempotencyResults: 0, intentIds: [], vertical: { verticalRows: [], hookRows: [], unreachedEntities: [] } }),
      deleteScope: async () => undefined,
      ownerSeat: async (_t: string, sid: string) => ({ state: 'claimed', firstSignIn: null, claimLink: null, ...(await ownerSeat(sid)) }),
    } as unknown as VerticalClient;
  };
  /** Whether a script's store has the table of marks. */
  const takesMarks = (ref: string) => signIn.run(ref, t, "SELECT 1 FROM sqlite_master WHERE name = 'person_erased'").length > 0;
  const marked = (ref: string, sid: string) => (takesMarks(ref) ? signIn.run(ref, t, 'SELECT principal FROM person_erased WHERE scope_id = ?', sid) : []).map((r) => r['principal']);
  const erase = async (sid: ScopeId, who = dataSubjectId.parse(ulid())) => {
    const res = await app.request(`/tenants/${t}/scopes/${sid}/subjects/${who}/shred`, { method: 'POST', headers });
    expect(res.status, await res.clone().text()).toBe(200);
    return who;
  };
  const askPreview = (versionId: string, tag: string) =>
    app.request('/verticals/notes/previews', { method: 'POST', headers, body: JSON.stringify({ tag, versionId, tenantId: t, sourceScopeId: prod }) });
  const preview = async (versionId: string, tag: string) => {
    const res = await askPreview(versionId, tag);
    expect(res.status, await res.clone().text()).toBeLessThan(300);
    return ((await res.json()) as { scopeId: ScopeId }).scopeId;
  };

  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), 'cp-copy-erased-'));
    host = new SqliteScopeHost({ dir, secretBox: webCryptoSecretBox('test-key', new Uint8Array(32).fill(5)) });
    await host.admin.createTenant(staff, { id: t, slug: 'acme', name: 'Acme' });
    await host.admin.registerVertical(staff, { slug: 'notes', name: 'notes', source: 'cli', ownerTenant: t });
    for (const n of [1, 2, 3, 4]) {
      const id = ulid();
      versions.push(id);
      await host.admin.publishVersion(staff, {
        id, verticalSlug: 'notes', version: `1.${n}.0`, manifestDigest: 'm', permissionDigest: 'p', migrationDigest: 'g', deploymentRef: `notes-${id.toLowerCase()}`,
        // The fourth has no manifest on record.
        ...(n === 4 ? {} : { manifestJson: JSON.stringify({ version: '1.0.0', entry: 'worker.js', digests: { manifest: 'm', permission: 'p', migration: 'g' }, bindings: [SCOPE_STORE_BINDING, SIGN_IN_BINDING], ...(n === 3 ? { dependencies: [{ app: 'todo', people: {} }] } : {}) }) }),
      });
      await host.admin.admitVersion(staff, id);
    }
    await host.admin.setVerticalServing(staff, 'notes', { ref: 'notes-serving', versionId: versions[0]!, doClasses: ['ScopeDO', 'IdentityDO'], migrationTag: 'v1' }, null);
    jobs = memoryCopyJobs({ clientForRef: async (ref) => deployment(ref), admin: host.admin });
    prod = scopeId.parse(ulid());
    await host.provisionScope(staff, { tenantId: t, scopeId: prod, vertical: 'notes' });
    await host.admin.bindScopeVersion(staff, t, prod, versions[0]!);
    await host.admin.activateScope(staff, t, prod);
    await host.admin.bindHostname(staff, { hostname: 'notes-acme.global.substrat.run', tenantId: t, scopeId: prod, surface: 'app', region: null, canonical: true });
    app = createControlPlaneApi({
      host, copyJobs: jobs, authenticate: UNSAFE_devPlatformActorAuth(), platformBaseDomains: ['global.substrat.run'], provisionRetryDelaysMs: [0, 0],
      resolveVerticalRef: async (ref) => deployment(ref),
      resolveVerticalVersion: async (_slug, id) => deployment(`notes-${id.toLowerCase()}`),
    });
  });
  afterAll(async () => {
    await host.close();
    rmSync(dir, { recursive: true, force: true });
  });

  it('on the script the scope runs on, before anybody has signed in there', async () => {
    const who = await erase(prod);
    expect(marked('notes-serving', prod)).toEqual([who]);
  });

  it('in a new preview of the scope, and on the next version it is pushed to', async () => {
    signIn.fill('notes-serving', t, prod);
    const who = await erase(prod);
    const [first, second] = versions.map((id) => `notes-${id.toLowerCase()}`);
    const fork = await preview(versions[0]!, 'pr-1');
    expect(marked(first!, fork)).toContain(who);
    expect(await preview(versions[1]!, 'pr-1')).toBe(fork);
    expect(marked(second!, fork)).toContain(who);
  });

  it('and in one whose data a job copies, before it is loaded', async () => {
    const who = await erase(prod);
    paged = true;
    const ask = () => app.request('/verticals/notes/previews', { method: 'POST', headers, body: JSON.stringify({ tag: 'pr-job', versionId: versions[0], tenantId: t, sourceScopeId: prod, async: true }) });
    try {
      expect((await ask()).status).toBe(202);
      await jobs.pump();
      const res = await ask();
      expect(res.status, await res.clone().text()).toBeLessThan(202);
      expect(markedAtLoad.at(-1)).toContain(who);
    } finally {
      paged = false;
    }
  });

  it('an erasure asked again marks the install and its preview again', async () => {
    const who = await erase(prod);
    const fork = await preview(versions[0]!, 'pr-3');
    const at = [['notes-serving', prod], [`notes-${versions[0]!.toLowerCase()}`, fork]] as const;
    for (const [ref] of at) signIn.run(ref, t, 'DELETE FROM person_erased');
    await erase(prod, who);
    for (const [ref, sid] of at) expect(marked(ref, sid)).toEqual([who]);
  });

  it('or nothing is copied there: a version that does not take them is refused before the load', async () => {
    const ref = `notes-${versions[0]!.toLowerCase()}`;
    await erase(prod);
    const loads = stamps.size;
    signIn.without.set(ref, () => new Response('not found', { status: 404 }));
    const ask = () => app.request('/verticals/notes/previews', { method: 'POST', headers, body: JSON.stringify({ tag: 'pr-2', versionId: versions[0], tenantId: t, sourceScopeId: prod }) });
    const res = await ask();
    signIn.without.delete(ref);
    expect([res.status, await res.text()]).toEqual([409, expect.stringContaining('who was erased. Use a version pushed since')]);
    expect(stamps.size).toBe(loads);
    expect((await ask()).status).toBeLessThan(300);
  });

  describe('where the version has no table for them', () => {
    const [OWNER, other] = [ulid(), ulid()].map((id) => dataSubjectId.parse(id));
    afterEach(() => { ownerSeat = async () => ({ owner: null }); });
    let tags = 0;
    const fails = (status: number, times = Infinity) => {
      let asked = 0;
      return async () => {
        if (asked++ < times) throw new ControlPlaneError(status, 'no answer');
        return { owner: null };
      };
    };
    it.each<[string, number, string, () => Promise<{ owner: string | null }>, number]>([
      ['goes ahead where nobody erased is the owner', 1, other!, async () => ({ owner: OWNER! }), 201],
      ['goes ahead where nobody is', 1, other!, async () => ({ owner: null }), 201],
      ['is refused for the owner', 1, OWNER!, async () => ({ owner: OWNER! }), 409],
      ['is refused where the app cannot say who owns it', 1, other!, async () => { throw new Error('away'); }, 409],
      ['goes ahead where the app keeps no owner seat', 1, other!, fails(501), 201],
      ['goes ahead where the app answers the second time', 1, other!, fails(502, 1), 201],
      ['fails as the app did where it never answers', 1, other!, fails(502), 502],
      ['is refused where the version has no manifest on record', 4, other!, async () => ({ owner: null }), 409],
      ['is refused for anybody where the version takes its people from another app', 3, other!, async () => ({ owner: null }), 409],
    ])('%s', async (_what, n, who, seat, status) => {
      ownerSeat = seat;
      const ref = `notes-${versions[n - 1]!.toLowerCase()}`;
      await erase(prod, who as never);
      signIn.run(ref, t, 'ALTER TABLE person_erased RENAME TO put_away');
      const loads = markedAtLoad.length;
      try {
        const res = await askPreview(versions[n - 1]!, `no-${++tags}`);
        expect([res.status, markedAtLoad.length - loads]).toEqual([status, status === 201 ? 1 : 0]);
      } finally {
        signIn.run(ref, t, 'ALTER TABLE put_away RENAME TO person_erased');
      }
    });
  });

  it('and a script the scope left, which holds nothing of anybody, is not marked', async () => {
    const scope = (await host.admin.getScopeRecord(staff, t, prod))!;
    const stores = new Map(['left', 'runs-on'].map((ref) => [ref, deployment(ref)]));
    await markErasedSignIns({ admin: host.admin, actor: staff, serving: 'runs-on' }, scope, 'P-ann', stores);
    expect([...stores.keys()].map((ref) => marked(ref, prod))).toEqual([[], ['P-ann']]);
  });

  it('a mark alone is nobody who signs in: a kept copy that holds somebody may still be the only one', async () => {
    signIn.fill('kept', t, prod);
    await deployment('live').signInRecords('append', t, prod, { erased: ['P-ann'] });
    const [kept, live] = await Promise.all(['kept', 'live'].map((ref) => deployment(ref).signInRecords('read', t, prod, {})));
    signIn.run('kept', t, 'DELETE FROM identity');
    const settingsOnly = await deployment('kept').signInRecords('read', t, prod, {});
    expect([onlyInKeptCopy(kept!, live!), onlyInKeptCopy(settingsOnly, live!)]).toEqual([true, true]);
  });

  const copyOf = async (from: ScopeId) => {
    const copy = scopeId.parse(ulid());
    await host.provisionScope(staff, { tenantId: t, scopeId: copy, vertical: 'notes', slug: `c-${copy.toLowerCase()}`, forkedFrom: from, forkedAt: new Date().toISOString() });
    await host.admin.bindScopeVersion(staff, t, copy, versions[0]!);
    await host.admin.activateScope(staff, t, copy);
    return copy;
  };
  const restore = (sid: ScopeId) =>
    app.request(`/tenants/${t}/scopes/${sid}/restore`, { method: 'POST', headers, body: JSON.stringify({ tenantId: t, scopeId: sid, capturedAt: new Date().toISOString(), tables: dump }) });

  it('with who was erased two copies up alone, where that erasure is still owed', async () => {
    const ref = `notes-${versions[0]!.toLowerCase()}`;
    const between = await copyOf(prod);
    const fork = await copyOf(between);
    const who = dataSubjectId.parse(ulid());
    await host.admin.holdOwedErasure!(staff, t, prod, who, null);
    const res = await restore(fork);
    expect(res.status, await res.clone().text()).toBeLessThan(300);
    expect(['notes-serving', ref].map((at) => [marked(at, between), marked(at, fork)]).flat().filter((m) => m.length > 0)).toEqual([expect.arrayContaining([who])]);
  });

  it('and is refused for the owner of the install two copies up, where the copy between has none', async () => {
    const ref = `notes-${versions[0]!.toLowerCase()}`;
    const between = await copyOf(prod);
    const fork = await copyOf(between);
    await host.admin.bindHostname(staff, { hostname: 'notes-two-up.global.substrat.run', tenantId: t, scopeId: fork, surface: 'app', region: null, canonical: true });
    const who = await erase(prod);
    ownerSeat = async (sid) => ({ owner: sid === prod ? who : null });
    const at = ['notes-serving', ref];
    for (const r of at) if (takesMarks(r)) signIn.run(r, t, 'ALTER TABLE person_erased RENAME TO put_away');
    try {
      expect((await restore(fork)).status).toBe(409);
    } finally {
      ownerSeat = async () => ({ owner: null });
      for (const r of at) if (signIn.run(r, t, "SELECT 1 FROM sqlite_master WHERE name = 'put_away'").length > 0) signIn.run(r, t, 'ALTER TABLE put_away RENAME TO person_erased');
    }
  });
});

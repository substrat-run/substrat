/**
 * Track B (#3466): Todo's generated entry with `substrat.entry.scopes: "supervised"`, in local
 * workerd (`vitest.supervised.config.ts` renders it from Todo's own declaration). The supervisor
 * itself is held by adapter-cloudflare's `scope-facets/` suite; this one holds the wiring: that the
 * entry the generator writes serves a fresh scope through the platform's supervisor, with Todo's
 * modules in the facet.
 *
 * What it holds:
 *   - the generated app's own platform surface provisions a scope, and the host's calls reach Todo's
 *     modules unchanged, their rows in the facet and none in the supervisor;
 *   - the facet has no network and an empty env;
 *   - the wake the facet asks for (a live session that ends) is armed in the supervisor, which a
 *     facet cannot do itself, and running it reaches the facet, which closes the socket;
 *   - the scope resumes after its facet restarts (a rollout) and after the whole object resets: its
 *     rows are all there, writes go on, and an open live socket outlives the rollout. Todo declares
 *     no live targets, so a reader told what it missed is the scope-facets suite's to show, on a
 *     module that does;
 *   - fresh scopes only: the generated class refuses an object that already holds a scope, and the
 *     object form Todo deploys today refuses a scope the supervisor served;
 *   - the entry of an app that runs both classes (`scopes: "new-supervised"`) keeps the scopes it has
 *     as objects and starts a new one in a facet.
 *
 * Every scope is fresh: storage carries across `it`s in this pool.
 */
import { env, runDurableObjectAlarm, runInDurableObject, SELF } from 'cloudflare:test';
import { describe, expect, it } from 'vitest';
import {
  SIGN_IN_UNAVAILABLE_DETAIL,
  principalId,
  scopeId,
  tenantId,
  type Page,
  type PrincipalId,
  type ScopeDumpPage,
  type ScopeDumpTable,
  type ScopeId,
  type ScopeQueryResult,
  type TenantId,
} from '@substrat-run/contracts';
import { LOAD_STAMP_HEADER, WRITE_REVISION_HEADER } from '@substrat-run/contracts/wire-headers';
import { appDeclarationsOf, checkedWithin, declaredApp, personaPrincipal, ulid } from '@substrat-run/kernel';
import {
  CloudflareScopeHost,
  defineScopeDO,
  ScopeFacetFenced,
  ScopeSupervisedFenced,
  servedBySupervisor,
  SUPERVISOR_MARKER_TABLE,
} from '@substrat-run/adapter-cloudflare';
import { MODULES, permissions, ROLES } from '../../src/provision.js';
import { PERSONAS } from '../../src/personas.js';

interface SupervisedEnv {
  SCOPE: DurableObjectNamespace;
  /** A plain object (the suite's only addition to the worker), whose storage the fence test fills. */
  SCRATCH: DurableObjectNamespace;
  /** The two scope classes of the entry that runs both, at `https://both.test`. */
  BOTH_SCOPE: DurableObjectNamespace;
  BOTH_SUPERVISED: DurableObjectNamespace;
  PLATFORM_SECRET: string;
}
const e = env as unknown as SupervisedEnv;

interface Probe {
  fetched: string;
  ambientEnvKeys: string[];
  envKeys: string[];
  tables: string[];
}

function hostOver(options: Pick<ConstructorParameters<typeof CloudflareScopeHost>[0], 'scope' | 'supervisedScope'>): CloudflareScopeHost {
  const h = new CloudflareScopeHost({ ...options, permissions });
  for (const m of MODULES) h.registerModule(m);
  return h;
}
const host = hostOver({ scope: e.SCOPE });

const object = (s: ScopeId) => e.SCOPE.get(e.SCOPE.idFromName(s));

/** A fresh scope, provisioned the way the platform does: through the generated app's `/internal/provision`. */
async function freshScope(): Promise<{ t: TenantId; s: ScopeId; owner: PrincipalId }> {
  const at = { t: tenantId.parse(ulid()), s: scopeId.parse(ulid()), owner: principalId.parse(ulid()) };
  await provisionAt('todo.test', at);
  return at;
}

/** Provision a scope, or reconcile one, through an entry's own platform surface. */
async function provisionAt(app: string, { t, s, owner }: { t: TenantId; s: ScopeId; owner: PrincipalId }): Promise<void> {
  const res = await SELF.fetch(`https://${app}/internal/provision`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-substrat-platform': e.PLATFORM_SECRET },
    body: JSON.stringify({ tenantId: t, scopeId: s, owner }),
  });
  expect(res.status).toBe(201);
}

/** The supervisor's own side of the object: its alarm and its tables. */
const supervisorSide = (s: ScopeId) =>
  runInDurableObject(object(s), async (_instance, state) => ({
    alarm: await state.storage.getAlarm(),
    tables: (state.storage.sql.exec(`SELECT name FROM sqlite_master WHERE type = 'table'`).toArray() as { name: string }[])
      .map((r) => r.name)
      .filter((n) => !n.startsWith('_cf_')),
  }));

/** The running facet, through the supervisor's own handle: what its isolate can reach and hold. */
const probe = (s: ScopeId) =>
  runInDurableObject(object(s), (_instance, state) => {
    const facet = state.facets.get('scope', () => {
      throw new Error('the facet is not running: call the scope first');
    }) as unknown as { probe(): Promise<Probe> };
    return facet.probe();
  });

async function until<T>(read: () => Promise<T>, done: (v: T) => boolean, ms = 1_500): Promise<T> {
  const deadline = Date.now() + ms;
  for (;;) {
    const v = await read();
    if (done(v) || Date.now() > deadline) return v;
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}

/** A live reader of one list, as Todo's screen narrows its feed: checked on the list it is opened on. */
async function watch(
  t: TenantId,
  s: ScopeId,
  who: PrincipalId,
  listId: string,
  opts: { expiresAt?: string } = {},
) {
  const headers: Record<string, string> = { upgrade: 'websocket', connection: 'Upgrade' };
  const response = await host.liveReads.subscribe({
    tenantId: t,
    scopeId: s,
    principal: who,
    request: new Request('https://todo.test/live', { headers }),
    within: checkedWithin({ entityType: 'list', entityId: listId }, 'list:contribute'),
    ...(opts.expiresAt ? { expiresAt: opts.expiresAt } : {}),
  });
  expect(response.status).toBe(101);
  const ws = response.webSocket!;
  const closes: number[] = [];
  ws.accept();
  ws.addEventListener('close', (event) => {
    closes.push((event as CloseEvent).code);
  });
  return {
    closes,
    close: () => {
      try {
        ws.close(1000, 'test over');
      } catch {
        // Already closed.
      }
    },
  };
}

/** A joined owner with one list: what every later call writes under. */
async function withList(t: TenantId, s: ScopeId, owner: PrincipalId, on: CloudflareScopeHost = host) {
  // Joining records the person's address, so it is the issuer's word for it (K-61).
  const scope = await on.getScope(owner, t, s, { verifiedEmail: 'ada@example.com' });
  await scope.invoke('todo/join', { displayName: 'Ada' });
  // What the door gives a person on arrival: the shapes on their own record, `list:contribute` among them.
  await on.grantSelfShapesLocal(s, owner);
  const list = await scope.invoke<{ id: string }>('todo/create-list', { name: 'Groceries' });
  return { scope, list };
}

describe("Todo's generated entry, its scopes served by the supervisor (#3466)", () => {
  it("provisions through the app's own surface, and keeps Todo's rows in the facet, none in the supervisor", async () => {
    const { t, s, owner } = await freshScope();
    const { scope, list } = await withList(t, s, owner);
    await scope.invoke('todo/add-item', { listId: list.id, text: 'Milk' });
    const items = await scope.invoke<Page<{ text: string }>>('todo/list-items', { listId: list.id });
    expect(items.entries.map((i) => i.text)).toEqual(['Milk']);

    expect((await supervisorSide(s)).tables).toEqual([SUPERVISOR_MARKER_TABLE]);
    expect((await probe(s)).tables).toEqual(expect.arrayContaining(['_substrat_outbox', '_substrat_migrations']));
  });

  it('gives the facet no network and an empty env', async () => {
    const { t, s, owner } = await freshScope();
    await withList(t, s, owner);
    const p = await probe(s);
    expect(p.fetched).toMatch(/not permitted to access the internet/);
    expect(p.ambientEnvKeys).toEqual([]);
    // The release and the app reach the scope class as constants in code, never as bindings.
    expect(p.envKeys.sort()).toEqual(['SUBSTRAT_VERSION_ID', 'SUBSTRAT_VERTICAL']);
  });

  it('arms the wake the facet asks for, and running it reaches the facet', async () => {
    const { t, s, owner } = await freshScope();
    const { list } = await withList(t, s, owner);
    // A session that ends shortly: the facet wants a wake at its end, and only the supervisor can set one.
    const ends = Date.now() + 600;
    const w = await watch(t, s, owner, list.id, { expiresAt: new Date(ends).toISOString() });
    const armed = (await supervisorSide(s)).alarm;
    expect(armed).not.toBeNull();
    expect(armed!).toBeLessThanOrEqual(ends);

    // The runtime fires the alarm when it is due; the facet runs the pass and closes the session it
    // ended, on the supervisor's socket.
    expect(await until(async () => w.closes, (c) => c.length > 0, 2_000)).toHaveLength(1);
    expect(await runDurableObjectAlarm(object(s))).toBe(false);
  });

  it('resumes after a rollout restarts the facet and after the object resets', async () => {
    const { t, s, owner } = await freshScope();
    const { scope, list } = await withList(t, s, owner);
    const w = await watch(t, s, owner, list.id);
    await scope.invoke('todo/add-item', { listId: list.id, text: 'Milk' });
    const texts = async () =>
      (await (await host.getScope(owner, t, s)).invoke<Page<{ text: string }>>('todo/list-items', { listId: list.id })).entries.map((i) => i.text);

    // A rollout restarts the facet under new code; the supervisor and its sockets stay.
    await runInDurableObject(object(s), (_instance, state) => {
      state.facets.abort('scope', new Error('supervised suite: rollout'));
    });
    await scope.invoke('todo/add-item', { listId: list.id, text: 'Eggs' });
    expect(await texts()).toEqual(['Milk', 'Eggs']);
    expect(w.closes).toEqual([]);
    w.close();

    // A reset takes the supervisor and the facet down together; the next call wakes both.
    await runInDurableObject(object(s), (_instance, state) => {
      state.abort('supervised suite: reset');
    }).catch(() => undefined);
    expect(await texts()).toEqual(['Milk', 'Eggs']);
  });

  it('serves fresh scopes only, and the object form refuses a scope it served', async () => {
    // The class the generated entry exports as `ScopeDO`, read off a live instance of it.
    const Generated = await runInDurableObject(object(scopeId.parse(ulid())), (instance) => instance.constructor);
    // An object that already holds a scope (the object form's outbox) is refused, and nothing is written.
    await runInDurableObject(e.SCRATCH.get(e.SCRATCH.idFromName(ulid())), async (_instance, state) => {
      state.storage.sql.exec('CREATE TABLE _substrat_outbox (id TEXT PRIMARY KEY)');
      state.storage.sql.exec(`INSERT INTO _substrat_outbox (id) VALUES ('01JTESTOLDEVENT00000000000')`);
      const scope = new (Generated as new (state: DurableObjectState, env: unknown) => { invoke(...args: unknown[]): Promise<unknown> })(
        state,
        env,
      );
      await expect(scope.invoke('todo/my-lists', {})).rejects.toThrow(ScopeFacetFenced);
      expect(servedBySupervisor(state.storage)).toBe(false);
    });

    // A rollback to the entry Todo deploys today would open a supervised scope with the object form.
    const { t, s, owner } = await freshScope();
    await withList(t, s, owner);
    const ObjectForm = defineScopeDO(MODULES, {}, { permissions });
    await runInDurableObject(object(s), (_instance, state) => {
      expect(() => new ObjectForm(state, {})).toThrow(ScopeSupervisedFenced);
    });
  });

  it('where the entry runs both classes, keeps the scopes the app has as objects and starts a new one in a facet', async () => {
    const at = () => ({ t: tenantId.parse(ulid()), s: scopeId.parse(ulid()), owner: principalId.parse(ulid()) });
    const both = hostOver({ scope: e.BOTH_SCOPE, supervisedScope: e.BOTH_SUPERVISED });
    const tablesIn = (ns: DurableObjectNamespace, s: ScopeId) =>
      runInDurableObject(ns.get(ns.idFromName(s)), (_i, state) =>
        (state.storage.sql.exec(`SELECT name FROM sqlite_master WHERE name LIKE 'todo_%'`).toArray() as unknown[]).length,
      );

    // A scope from before the app declared it, as Todo's deployed entry holds one.
    const old = at();
    const before = hostOver({ scope: e.BOTH_SCOPE });
    await before.provisionScopeLocal({ tenantId: old.t, scopeId: old.s, owner: old.owner, roles: ROLES, ownerRoleKey: 'admin' });
    const { list } = await withList(old.t, old.s, old.owner, before);
    // The release that brings the second class restarts the object: what follows is its first start under it.
    await runInDurableObject(e.BOTH_SCOPE.get(e.BOTH_SCOPE.idFromName(old.s)), (_i, state) => state.abort('supervised suite: release')).catch(() => undefined);

    const fresh = at();
    for (const scope of [old, fresh]) await provisionAt('both.test', scope);
    await withList(fresh.t, fresh.s, fresh.owner, both);
    expect([await both.scopeClassLocal(old.s), await both.scopeClassLocal(fresh.s)]).toEqual(['object', 'supervised']);
    expect(await tablesIn(e.BOTH_SCOPE, old.s)).toBeGreaterThan(0);
    // It takes a write there, and its supervisor holds nothing.
    await (await both.getScope(old.owner, old.t, old.s)).invoke('todo/add-item', { listId: list.id, text: 'Milk' });
    expect(await tablesIn(e.BOTH_SUPERVISED, old.s)).toBe(0);
    // The new scope's rows are the facet's: neither object of it holds one of Todo's tables.
    expect([await tablesIn(e.BOTH_SCOPE, fresh.s), await tablesIn(e.BOTH_SUPERVISED, fresh.s)]).toEqual([0, 0]);

    // The entry itself reaches each scope where it is.
    for (const { s } of [old, fresh]) {
      const res = await SELF.fetch('https://both.test/internal/query', {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-substrat-platform': e.PLATFORM_SECRET },
        body: JSON.stringify({ scopeId: s, sql: 'SELECT name FROM todo_lists' }),
      });
      expect([res.status, ((await res.json()) as ScopeQueryResult).rows]).toEqual([200, [['Groceries']]]);
      // Both of its objects are named, so the platform bills the scope for both.
      const ids = await SELF.fetch(`https://both.test/internal/scope-object-id?scopeId=${s}`, { headers: { 'x-substrat-platform': e.PLATFORM_SECRET } });
      expect(await ids.json()).toEqual({
        objectId: e.BOTH_SCOPE.idFromName(s).toString(),
        supervisedObjectId: e.BOTH_SUPERVISED.idFromName(s).toString(),
      });
    }
  });

  it('where the entry runs both classes, starts and serves with the supervisor class as SCOPE and no second binding', async () => {
    const at = () => ({ t: tenantId.parse(ulid()), s: scopeId.parse(ulid()), owner: principalId.parse(ulid()) });
    const platform = { 'content-type': 'application/json', 'x-substrat-platform': e.PLATFORM_SECRET };
    const both = hostOver({ scope: e.BOTH_SCOPE, supervisedScope: e.BOTH_SUPERVISED });
    // One that started in a facet under both bindings, and one that starts after the change.
    const [before, after] = [at(), at()];
    await provisionAt('both.test', before);
    await withList(before.t, before.s, before.owner, both);
    for (const scope of [before, after]) await provisionAt('end.test', scope);
    for (const [scope, rows] of [[before, [['Groceries']]], [after, []]] as const) {
      const res = await SELF.fetch('https://end.test/internal/query', {
        method: 'POST', headers: platform, body: JSON.stringify({ scopeId: scope.s, sql: 'SELECT name FROM todo_lists' }),
      });
      expect([res.status, ((await res.json()) as ScopeQueryResult).rows]).toEqual([200, rows]);
    }
    const holds = await SELF.fetch('https://end.test/internal/switch-holds', { headers: platform });
    expect([holds.status, await holds.json()]).toEqual([200, { class: 'supervised', holds: [] }]);
    // One its object form still serves: refused where the call says it exists, and its rows stay.
    const old = at();
    const object = hostOver({ scope: e.BOTH_SCOPE });
    await object.provisionScopeLocal({ tenantId: old.t, scopeId: old.s, owner: old.owner, roles: ROLES, ownerRoleKey: 'admin' });
    const refused = await SELF.fetch('https://end.test/internal/provision', {
      method: 'POST', headers: platform, body: JSON.stringify({ tenantId: old.t, scopeId: old.s, owner: old.owner, existing: true }),
    });
    expect(refused.status).toBe(409);
  });
});

/**
 * The control plane's own calls into a supervised scope (#3466, `scope-facets.md` §7): the
 * `/internal/*` verbs the platform surface serves, made as the control plane makes them, through
 * the generated app's own door with the platform secret. Each answer is the one the object form
 * gives: read from the facet, where the scope's rows are, and never from the supervisor's storage,
 * which holds only its marker table.
 */
describe('the control plane\'s calls into a supervised scope (#3466)', () => {
  /** One call on the app's platform surface: a GET's arguments in the query, a POST's in the body. */
  async function platform<T>(
    method: 'GET' | 'POST',
    path: string,
    args: Record<string, unknown>,
  ): Promise<{ status: number; body: T; headers: Headers }> {
    const url = new URL(`https://todo.test${path}`);
    const headers: Record<string, string> = { 'x-substrat-platform': e.PLATFORM_SECRET };
    let body: string | undefined;
    if (method === 'GET') for (const [k, v] of Object.entries(args)) url.searchParams.set(k, String(v));
    else {
      headers['content-type'] = 'application/json';
      body = JSON.stringify(args);
    }
    const res = await SELF.fetch(url, { method, headers, ...(body !== undefined ? { body } : {}) });
    const text = await res.text();
    let parsed: unknown = text;
    try {
      parsed = text ? JSON.parse(text) : null;
    } catch {
      // A refusal's plain text stays as it is.
    }
    return { status: res.status, body: parsed as T, headers: res.headers };
  }

  const itemTexts = (dump: ScopeDumpTable[]) => {
    const table = dump.find((t) => t.name === 'todo_items');
    if (!table) return [];
    const at = table.columns.indexOf('text');
    return table.rows.map((r) => r[at]);
  };

  /** A fresh scope with one list holding 'Milk', written by its owner. */
  async function withMilk() {
    const { t, s, owner } = await freshScope();
    const { scope, list } = await withList(t, s, owner);
    await scope.invoke('todo/add-item', { listId: list.id, text: 'Milk' });
    return { t, s, owner, list };
  }

  /** The item texts of the owner's list in `scope`, as the owner reads them. */
  const textsIn = async (w: { t: TenantId; owner: PrincipalId; list: { id: string } }, scope: ScopeId) =>
    (await (await host.getScope(w.owner, w.t, scope)).invoke<Page<{ text: string }>>('todo/list-items', { listId: w.list.id })).entries.map(
      (i) => i.text,
    );

  it("answers the control plane's reads from the facet", async () => {
    const { t, s, list } = await withMilk();
    const get = <T>(path: string, args: Record<string, unknown> = {}) => platform<T>('GET', path, { scopeId: s, ...args });

    const dump = await get<ScopeDumpTable[]>('/internal/export');
    expect(dump.status).toBe(200);
    expect(itemTexts(dump.body)).toEqual(['Milk']);
    expect(dump.body.map((d) => d.name)).not.toContain(SUPERVISOR_MARKER_TABLE);

    const query = await platform<ScopeQueryResult>('POST', '/internal/query', { scopeId: s, sql: 'SELECT text FROM todo_items' });
    expect([query.status, query.body.rows]).toEqual([200, [['Milk']]]);

    const history = await get<Page<unknown>>('/internal/history', { entityType: 'list', entityId: list.id });
    expect(history.status).toBe(200);
    expect(history.body.entries.length).toBeGreaterThan(0);

    const migrations = await get<unknown[]>('/internal/migrations');
    expect(migrations.status).toBe(200);
    expect(migrations.body.length).toBeGreaterThan(0);

    // The facet's database, not the supervisor's one small table.
    const size = await get<{ bytes: number }>('/internal/database-size');
    const supervisorBytes = await runInDurableObject(object(s), (_i, state) => state.storage.sql.databaseSize);
    expect(size.status).toBe(200);
    expect(size.body.bytes).toBeGreaterThan(supervisorBytes);

    // The id analytics bill the object under: one object holds both halves.
    expect((await get<{ objectId: string }>('/internal/scope-object-id')).body).toEqual({ objectId: object(s).id.toString() });

    // What a promote judges the incoming role set against: the scope's stored roles and seats.
    // (Todo declares no member roles, so `/internal/members` is a 501 in either form.)
    const roles = await get<{ roles: { key: string }[]; seated: string[] }>('/internal/role-state', { tenantId: t });
    expect(roles.status).toBe(200);
    expect(roles.body.seated).toContain('admin');

    // The scope's own journals, empty on a scope that has sent and refused nothing.
    for (const [path, args] of [
      ['/internal/dead-letters', {}],
      ['/internal/platform-requests', { tenantId: t }],
      ['/internal/denials', {}],
    ] as const) {
      expect([path, (await get(path, args)).status]).toEqual([path, 200]);
    }
  });

  it("carries a scope's bytes as a snapshot and a restore do, each into a facet of its own", async () => {
    const w = await withMilk();
    const { t, s } = w;
    const texts = (scope: ScopeId) => textsIn(w, scope);

    // A snapshot copies the scope into a sibling object inside this deployment.
    const copy = scopeId.parse(ulid());
    const snap = await platform<{ tables: number }>('POST', '/internal/snapshot', { sourceScopeId: s, newScopeId: copy, tenantId: t });
    expect(snap.status).toBe(201);
    expect(await texts(copy)).toEqual(['Milk']);
    expect((await supervisorSide(copy)).tables).toEqual([SUPERVISOR_MARKER_TABLE]);

    // A restore loads the export into another fresh scope, as a carry or a backout does.
    const dump = (await platform<ScopeDumpTable[]>('GET', '/internal/export', { scopeId: s })).body;
    const restored = scopeId.parse(ulid());
    const load = await platform<{ tables: number }>('POST', '/internal/restore', {
      tenantId: t,
      scopeId: restored,
      tables: dump,
      sourceScopeId: s,
      exact: true,
    });
    expect(load.status).toBe(200);
    expect(await texts(restored)).toEqual(['Milk']);
    expect((await supervisorSide(restored)).tables).toEqual([SUPERVISOR_MARKER_TABLE]);

    // The source is untouched by either.
    expect(await texts(s)).toEqual(['Milk']);
  });

  it('reaps the facet on delete, and answers for it as for a scope never provisioned here', async () => {
    const { t, s } = await withMilk();
    // A rewind's claim on the scope, held on the switch-holds object, which in this script is a
    // supervisor as well: the delete releases it there, and swallows a failure to, so it is read back.
    type SwitchHolds = {
      switchHoldToken(): Promise<number>;
      switchHoldClaim(scopeId: string, moduleIds: string[], claimId: string, token: number): Promise<void>;
      switchHoldClaims(scopeId: string): Promise<{ claimId: string }[]>;
    };
    // `SWITCH_HOLDS_NAME` in adapter-cloudflare's host.ts, which the package does not export.
    const holds = e.SCOPE.get(e.SCOPE.idFromName('substrat:switch-holds')) as unknown as SwitchHolds;
    const claimId = ulid();
    await holds.switchHoldClaim(s, [MODULES[0]!.manifest.id], claimId, await holds.switchHoldToken());
    expect(await holds.switchHoldClaims(s)).toEqual([expect.objectContaining({ claimId })]);

    expect((await platform('POST', '/internal/delete-scope', { scopeId: s, tenantId: t })).status).toBe(200);
    expect(await holds.switchHoldClaims(s)).toEqual([]);

    const never = scopeId.parse(ulid());
    const sizeOf = async (scope: ScopeId) => (await platform<unknown>('GET', '/internal/database-size', { scopeId: scope })).status;
    expect(await sizeOf(s)).toBe(await sizeOf(never));
    expect(await sizeOf(s)).not.toBe(200);
    // Nothing of the scope is left to export: an empty dump, not a refusal.
    const dump = await platform<ScopeDumpTable[]>('GET', '/internal/export', { scopeId: s });
    expect([dump.status, dump.body]).toEqual([200, []]);

    // What the supervisor keeps of a reaped scope: its marker table, so the object form still
    // refuses to open the reaped scope as an empty one, and no alarm that would wake it again.
    expect(await supervisorSide(s)).toEqual({ alarm: null, tables: [SUPERVISOR_MARKER_TABLE] });
  });

  it('copies a scope in pages while it takes a write, and lands the copy from the stage', async () => {
    const w = await withMilk();
    const copyId = ulid();
    const dest = scopeId.parse(ulid());
    const stageId = ulid();
    let seq = 0;
    let cursor: string | null = null;
    do {
      const page: { status: number; body: ScopeDumpPage } = await platform<ScopeDumpPage>('GET', '/internal/export-page', { scopeId: w.s, capture: copyId, ...(cursor ? { cursor } : {}) });
      // The echo a copy reads to know the capture is held in the facet.
      expect([page.status, page.body.captured]).toEqual([200, true]);
      expect((await platform('POST', '/internal/stage', { scopeId: dest, stageId, seq: seq++, tables: page.body.tables })).body).toEqual({ staged: true });
      cursor = page.body.next;
    } while (cursor !== null && seq < 20);
    expect(cursor).toBeNull();

    // A write the pages never read: only the capture carries it to the copy.
    await (await host.getScope(w.owner, w.t, w.s)).invoke('todo/add-item', { listId: w.list.id, text: 'Eggs' });
    let final = false;
    for (let batch = 0; !final && batch < 10; batch++) {
      const changes = await platform<{ tables: unknown[]; final: boolean }>('POST', '/internal/export-changes', { scopeId: w.s, copyId, seq: batch });
      expect(changes.status).toBe(200);
      expect((await platform('POST', '/internal/stage-changes', { scopeId: dest, stageId, seq: seq++, tables: changes.body.tables })).body).toEqual({
        staged: true,
      });
      final = changes.body.final;
    }
    expect(final).toBe(true);

    const load = await platform('POST', '/internal/restore-staged', { tenantId: w.t, scopeId: dest, stageId, sourceScopeId: w.s, exact: true });
    expect(load.status).toBe(200);
    expect(await textsIn(w, dest)).toEqual(['Milk', 'Eggs']);
    expect((await supervisorSide(dest)).tables).toEqual([SUPERVISOR_MARKER_TABLE]);
  });

  it('wipes a carried copy, and keeps one written since the carry read it until it is discarded', async () => {
    const carriedTo = 'todo-next';
    const at = new Date().toISOString();
    /** A carry's export: the dump, and the stamp and revision it is fenced on. */
    const carryExport = async (scope: ScopeId) => {
      const res = await platform<ScopeDumpTable[]>('GET', '/internal/export', { scopeId: scope, stamp: 1 });
      return { tables: res.body, stamp: res.headers.get(LOAD_STAMP_HEADER), revision: res.headers.get(WRITE_REVISION_HEADER) };
    };
    const kept = async (scope: ScopeId) => (await platform<{ kept: { carriedTo: string } | null }>('GET', '/internal/kept-copy', { scopeId: scope })).body.kept;
    const exported = async (scope: ScopeId) => itemTexts((await platform<ScopeDumpTable[]>('GET', '/internal/export', { scopeId: scope })).body);

    // Unchanged since the carry read it: wiped, and the store takes a later restore like any scope.
    const a = await withMilk();
    const fromA = await carryExport(a.s);
    expect(fromA.stamp).not.toBeNull();
    const wipe = await platform('POST', '/internal/wipe-carried', {
      scopeId: a.s,
      expectLoadStamp: fromA.stamp,
      expectRevision: fromA.revision,
      protectIfChanged: true,
      carriedTo,
      at,
    });
    expect(wipe.body).toEqual({ wiped: true });
    expect(await exported(a.s)).toEqual([]);
    expect(await kept(a.s)).toBeNull();
    const back = await platform('POST', '/internal/restore', { tenantId: a.t, scopeId: a.s, tables: fromA.tables, sourceScopeId: a.s, exact: true });
    expect(back.status).toBe(200);
    expect(await textsIn(a, a.s)).toEqual(['Milk']);

    // Written since: kept, and gone only once a discard names the revision it was kept at.
    const b = await withMilk();
    const fromB = await carryExport(b.s);
    await (await host.getScope(b.owner, b.t, b.s)).invoke('todo/add-item', { listId: b.list.id, text: 'Eggs' });
    const refused = await platform('POST', '/internal/wipe-carried', {
      scopeId: b.s,
      expectLoadStamp: fromB.stamp,
      expectRevision: fromB.revision,
      protectIfChanged: true,
      carriedTo,
      at,
    });
    expect(refused.body).toEqual({ wiped: false });
    expect(await kept(b.s)).toEqual(expect.objectContaining({ carriedTo }));
    expect(await exported(b.s)).toEqual(['Milk', 'Eggs']);
    // As the control plane resolves one: fenced on the store's load marker, read just before.
    const marker = (await platform<{ loadStamp: string | null; revision: string | null }>('GET', '/internal/load-marker', { scopeId: b.s })).body;
    const discard = await platform('POST', '/internal/kept-copy/discard', {
      scopeId: b.s,
      revision: marker.revision,
      carriedTo,
      at,
      loadStamp: marker.loadStamp,
    });
    expect(discard.body).toEqual({ discarded: true });
    expect(await kept(b.s)).toBeNull();
    expect(await exported(b.s)).toEqual([]);
  });

  it("reads a person's events in the facet, and redacts them there", async () => {
    const { s, owner } = await withMilk();
    type SubjectPage = { events: { type: string; erased: boolean }[] };
    const read = async () => (await platform<SubjectPage>('POST', '/internal/read-subject', { scopeId: s, subjectId: owner })).body.events;
    const joined = (events: { type: string; erased: boolean }[]) => events.filter((ev) => ev.type === 'todo.owner-joined');

    expect(joined(await read())).toEqual([expect.objectContaining({ erased: false })]);
    const redacted = await platform<{ events: number }>('POST', '/internal/redact-subject', { scopeId: s, subjectId: owner });
    expect(redacted.status).toBe(200);
    expect(redacted.body.events).toBeGreaterThan(0);
    expect(joined(await read())).toEqual([expect.objectContaining({ erased: true })]);
  });
});

/**
 * 25d A (scope-facets.md §9): the entry rendered with `routesFacet`, at `https://routes.test`. It imports
 * no routes module, so a route of Todo's answering at all is the facet answering, loaded through the
 * same loader from the bundle `bundleRoutesFacet` packages, as a local run loads it.
 */
describe('Todo\'s routes in their facet (25d A)', () => {
  const ROUTER_SECRET = 'test-router-secret';
  const routed = (t: TenantId, s: ScopeId, secret = ROUTER_SECRET) => ({ 'x-substrat-tenant': t, 'x-substrat-scope': s, 'x-substrat-router': secret });

  it('runs Todo\'s own route in the facet, which reaches the door through the handle on the pinned node, and answers as the script does', async () => {
    const at = { t: tenantId.parse(ulid()), s: scopeId.parse(ulid()), owner: principalId.parse(ulid()) };
    // A platform path is never the facet's: the entry's own surface provisions the scope.
    await provisionAt('routes.test', at);
    // The route opens the caller's stub, which is the platform door's to answer: here, with no issuer
    // configured, its refusal to sign anybody in. The door reads that on the node the handle pinned; an
    // unpinned request carries no assertion there, and would be refused as unrouted instead.
    const path = `/api/lists/${ulid()}/export.md`;
    const res = await SELF.fetch(`https://routes.test${path}`, { headers: routed(at.t, at.s) });
    const body = (await res.json()) as { detail: string };
    expect(body.detail).toBe(SIGN_IN_UNAVAILABLE_DETAIL);
    expect(body.detail).not.toMatch(/no scope was asserted/);
    // The same answer, status and document, as the entry that mounts the route in the script, each
    // naming the id of the request it answers.
    const inScript = await SELF.fetch(`https://todo.test${path}`, { headers: routed(at.t, at.s) });
    const scriptBody = (await inScript.json()) as { requestId?: string };
    const anyId = (b: object) => ({ ...b, requestId: expect.any(String) });
    expect([res.status, res.headers.get('content-type'), body]).toEqual([inScript.status, inScript.headers.get('content-type'), anyId(scriptBody)]);
    expect(scriptBody.requestId).toEqual(expect.any(String));
  });

  it('seats Todo\'s world from its declaration, and builds its records in the routes facet', async () => {
    // The entry imports no world module (the config refuses one that does): the cast is data, and the
    // world's `build`, which joins each persona and grants them their owner record, runs in the facet.
    const at = { t: tenantId.parse(ulid()), s: scopeId.parse(ulid()), owner: principalId.parse(ulid()) };
    await provisionAt('routes.test', at);
    const platform = (path: string, body: object) =>
      SELF.fetch(`https://routes.test${path}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-substrat-platform': e.PLATFORM_SECRET },
        body: JSON.stringify(body),
      });
    // A world is seated only in a clean-room preview, as `substrat serve` marks its dev node.
    expect((await platform('/internal/mark-copy', { scopeId: at.s, lineage: { kind: 'preview', forkedFrom: null } })).status).toBe(200);
    const seeded = await platform('/internal/seed-world', { tenantId: at.t, scopeId: at.s, build: true });
    expect(seeded.status).toBe(200);
    const home = PERSONAS.filter((p) => !p.elsewhere);
    expect(((await seeded.json()) as { personas: { sub: string }[] }).personas.map((p) => p.sub)).toEqual(home.map((p) => p.sub));
    // What `build` made: each persona joined, as itself, under the name the world gives it.
    const ada = home.find((p) => p.role === 'admin')!;
    const scope = await host.getScope(await personaPrincipal(at.s, ada.sub), at.t, at.s, { verifiedEmail: ada.email });
    const members = await scope.invoke<Page<{ id: string; display_name: string }>>('todo/list-members', {});
    expect(members.entries.map((m) => m.display_name).sort()).toEqual(home.map((p) => p.name).sort());
    expect(members.entries.map((m) => m.id).sort()).toEqual((await Promise.all(home.map((p) => personaPrincipal(at.s, p.sub)))).sort());
  });

  it('serves a scope from a host that holds Todo\'s modules as their declarations, running their code only in the facet', async () => {
    // The host that entry builds: every module registered from its declaration, so a handler, consumer or
    // erasure step the script reached would refuse, naming the facet.
    const app = declaredApp(JSON.parse(JSON.stringify(appDeclarationsOf(permissions))));
    const declared = new CloudflareScopeHost({ scope: e.SCOPE, permissions: app.permissions });
    for (const m of app.modules) declared.registerModule(m);
    const at = { t: tenantId.parse(ulid()), s: scopeId.parse(ulid()), owner: principalId.parse(ulid()) };
    await provisionAt('routes.test', at);
    const { scope, list } = await withList(at.t, at.s, at.owner, declared);
    await scope.invoke('todo/add-item', { listId: list.id, text: 'Milk' });
    const items = await scope.invoke<Page<{ text: string }>>('todo/list-items', { listId: list.id });
    expect(items.entries.map((i) => i.text)).toEqual(['Milk']);
    // A person's erasure, through the entry's own platform surface: each module's step runs in the facet.
    const redacted = await SELF.fetch('https://routes.test/internal/redact-subject', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-substrat-platform': e.PLATFORM_SECRET },
      body: JSON.stringify({ scopeId: at.s, subjectId: at.owner }),
    });
    expect(redacted.status).toBe(200);
    expect(((await redacted.json()) as { events: number }).events).toBeGreaterThan(0);
  });

  it('mounts Todo\'s operations, its reference and its tools from their data, answering each as the entry that imports their code', async () => {
    // The routes-facet entry imports neither Todo's model nor its document module (the config refuses one that
    // does): every route below is mounted from the operations as data. No issuer is configured, so each mounted
    // route answers the door's refusal to sign anybody in, where a path no operation declares answers 404.
    const at = await freshScope();
    const json = { ...routed(at.t, at.s), 'content-type': 'application/json' };
    const asked: [string, RequestInit?][] = [
      ['/api/lists'],
      ['/api/lists', { method: 'POST', headers: json, body: JSON.stringify({ name: 'Groceries' }) }],
      [`/api/lists/${ulid()}`, { method: 'PATCH', headers: json, body: JSON.stringify({ name: 'Errands' }) }],
      ['/api/lists/trash'],
      [`/api/items/${ulid()}`],
      ['/api/openapi.json'],
      ['/api/asyncapi.json'],
      ['/api/reads', { method: 'POST', headers: json, body: JSON.stringify({ v: 1, reads: [{ id: 'a', operation: 'todo/my-lists' }] }) }],
      ['/api/mcp', { method: 'POST', headers: json, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }) }],
    ];
    const answer = async (app: string, path: string, init?: RequestInit) => {
      const res = await SELF.fetch(`https://${app}${path}`, { headers: routed(at.t, at.s), ...init });
      const text = await res.text();
      let body: unknown = text;
      try {
        const parsed = JSON.parse(text) as Record<string, unknown>;
        body = parsed !== null && typeof parsed === 'object' && 'requestId' in parsed ? { ...parsed, requestId: '(each request its own)' } : parsed;
      } catch {
        // Not JSON: compared as text.
      }
      return { status: res.status, type: res.headers.get('content-type'), body };
    };
    for (const [path, init] of asked) {
      const declared = await answer('routes.test', path, init);
      expect(declared, `${init?.method ?? 'GET'} ${path}`).toEqual(await answer('todo.test', path, init));
      expect(declared.status, `${init?.method ?? 'GET'} ${path} is mounted`).not.toBe(404);
    }
    const lists = await answer('routes.test', '/api/lists');
    expect((lists.body as { detail?: string }).detail).toBe(SIGN_IN_UNAVAILABLE_DETAIL);
    expect((await answer('routes.test', '/api/no-operation-here')).status).toBe(404);
  });

  it('hands a request no route of Todo\'s matched on to the entry, and refuses an unrouted or forged one as the entry does', async () => {
    const at = await freshScope();
    const unmatched = await SELF.fetch('https://routes.test/api/no-such-route', { headers: routed(at.t, at.s) });
    expect(unmatched.status).toBe(404);
    expect(await unmatched.json()).toMatchObject({ detail: expect.stringContaining('unknown route: /api/no-such-route') });
    expect((await SELF.fetch('https://routes.test/api/no-such-route')).status).toBe(503);
    expect((await SELF.fetch('https://routes.test/api/no-such-route', { headers: routed(at.t, at.s, 'forged') })).status).toBe(400);
  });
});

/**
 * RFC §6.4 (scope-facets.md §9): the platform's own host, `@substrat-run/platform-host`, over the data
 * model-emit's `platformHostDataOf` makes from the same declaration the routes entry above is rendered from,
 * at `https://host.test`. No code of Todo's is in it but the facets' bundles: it must answer as the rendered
 * entry does, so that the platform can build the script itself.
 */
describe("the platform's own host, over Todo's declaration as data (RFC §6.4)", () => {
  const ROUTER_SECRET = 'test-router-secret';
  const routed = (t: TenantId, s: ScopeId, secret = ROUTER_SECRET) => ({ 'x-substrat-tenant': t, 'x-substrat-scope': s, 'x-substrat-router': secret });
  const answer = async (app: string, path: string, init?: RequestInit) => {
    const res = await SELF.fetch(`https://${app}${path}`, init);
    const text = await res.text();
    let body: unknown = text;
    try {
      const parsed = JSON.parse(text) as Record<string, unknown>;
      body = parsed !== null && typeof parsed === 'object' && 'requestId' in parsed ? { ...parsed, requestId: '(each request its own)' } : parsed;
    } catch {
      // Not JSON: compared as text.
    }
    return { status: res.status, type: res.headers.get('content-type'), body };
  };

  it('answers every route, the reference, the tools, a route of Todo\'s own and each refusal as the rendered entry does', async () => {
    const at = { t: tenantId.parse(ulid()), s: scopeId.parse(ulid()), owner: principalId.parse(ulid()) };
    // Provisioned through the host's own platform surface.
    await provisionAt('host.test', at);
    const json = { ...routed(at.t, at.s), 'content-type': 'application/json' };
    const asked: [string, RequestInit][] = [
      ['/api/lists', { headers: routed(at.t, at.s) }],
      ['/api/lists', { method: 'POST', headers: json, body: JSON.stringify({ name: 'Groceries' }) }],
      [`/api/lists/${ulid()}`, { method: 'PATCH', headers: json, body: JSON.stringify({ name: 'Errands' }) }],
      [`/api/items/${ulid()}`, { headers: routed(at.t, at.s) }],
      ['/api/openapi.json', { headers: routed(at.t, at.s) }],
      ['/api/asyncapi.json', { headers: routed(at.t, at.s) }],
      ['/api/reads', { method: 'POST', headers: json, body: JSON.stringify({ v: 1, reads: [{ id: 'a', operation: 'todo/my-lists' }] }) }],
      ['/api/mcp', { method: 'POST', headers: json, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }) }],
      ['/api/me', { headers: routed(at.t, at.s) }],
      // Todo's own route, which only the routes facet serves: through the host's own door handle.
      [`/api/lists/${ulid()}/export.md`, { headers: routed(at.t, at.s) }],
      // No route matched, unrouted, a forged assertion, and a platform verb nobody implements.
      ['/api/no-such-route', { headers: routed(at.t, at.s) }],
      ['/api/no-such-route', {}],
      ['/api/no-such-route', { headers: routed(at.t, at.s, 'forged') }],
      ['/internal/no-such-verb', { method: 'POST', headers: { 'x-substrat-platform': e.PLATFORM_SECRET } }],
    ];
    for (const [path, init] of asked) {
      expect(await answer('host.test', path, init), `${init.method ?? 'GET'} ${path}`).toEqual(await answer('routes.test', path, init));
    }
    const lists = await answer('host.test', '/api/lists', { headers: routed(at.t, at.s) });
    expect((lists.body as { detail?: string }).detail).toBe(SIGN_IN_UNAVAILABLE_DETAIL);
  });

  it("seats Todo's world from the data, building its records in the routes facet through the host's own handles", async () => {
    const at = { t: tenantId.parse(ulid()), s: scopeId.parse(ulid()), owner: principalId.parse(ulid()) };
    await provisionAt('host.test', at);
    const platform = (path: string, body: object) =>
      SELF.fetch(`https://host.test${path}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-substrat-platform': e.PLATFORM_SECRET },
        body: JSON.stringify(body),
      });
    expect((await platform('/internal/mark-copy', { scopeId: at.s, lineage: { kind: 'preview', forkedFrom: null } })).status).toBe(200);
    const seeded = await platform('/internal/seed-world', { tenantId: at.t, scopeId: at.s, build: true });
    expect(seeded.status).toBe(200);
    const home = PERSONAS.filter((p) => !p.elsewhere);
    const ada = home.find((p) => p.role === 'admin')!;
    const scope = await host.getScope(await personaPrincipal(at.s, ada.sub), at.t, at.s, { verifiedEmail: ada.email });
    const members = await scope.invoke<Page<{ id: string; display_name: string }>>('todo/list-members', {});
    expect(members.entries.map((m) => m.display_name).sort()).toEqual(home.map((p) => p.name).sort());
  });
});

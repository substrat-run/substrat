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
 *     object form Todo deploys today refuses a scope the supervisor served.
 *
 * Every scope is fresh: storage carries across `it`s in this pool.
 */
import { env, runDurableObjectAlarm, runInDurableObject, SELF } from 'cloudflare:test';
import { describe, expect, it } from 'vitest';
import { principalId, scopeId, tenantId, type Page, type PrincipalId, type ScopeId, type TenantId } from '@substrat-run/contracts';
import { checkedWithin, ulid } from '@substrat-run/kernel';
import {
  CloudflareScopeHost,
  defineScopeDO,
  ScopeFacetFenced,
  ScopeSupervisedFenced,
  servedBySupervisor,
  SUPERVISOR_MARKER_TABLE,
} from '@substrat-run/adapter-cloudflare';
import { MODULES, permissions } from '../../src/provision.js';

interface SupervisedEnv {
  SCOPE: DurableObjectNamespace;
  /** A plain object (the suite's only addition to the worker), whose storage the fence test fills. */
  SCRATCH: DurableObjectNamespace;
  PLATFORM_SECRET: string;
}
const e = env as unknown as SupervisedEnv;

interface Probe {
  fetched: string;
  ambientEnvKeys: string[];
  envKeys: string[];
  tables: string[];
}

const host = new CloudflareScopeHost({ scope: e.SCOPE, permissions });
for (const m of MODULES) host.registerModule(m);

const object = (s: ScopeId) => e.SCOPE.get(e.SCOPE.idFromName(s));

/** A fresh scope, provisioned the way the platform does: through the generated app's `/internal/provision`. */
async function freshScope(): Promise<{ t: TenantId; s: ScopeId; owner: PrincipalId }> {
  const t = tenantId.parse(ulid());
  const s = scopeId.parse(ulid());
  const owner = principalId.parse(ulid());
  const res = await SELF.fetch('https://todo.test/internal/provision', {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-substrat-platform': e.PLATFORM_SECRET },
    body: JSON.stringify({ tenantId: t, scopeId: s, owner }),
  });
  expect(res.status).toBe(201);
  return { t, s, owner };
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
async function withList(t: TenantId, s: ScopeId, owner: PrincipalId) {
  // Joining records the person's address, so it is the issuer's word for it (K-61).
  const scope = await host.getScope(owner, t, s, { verifiedEmail: 'ada@example.com' });
  await scope.invoke('todo/join', { displayName: 'Ada' });
  // What the door gives a person on arrival: the shapes on their own record, `list:contribute` among them.
  await host.grantSelfShapesLocal(s, owner);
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
});

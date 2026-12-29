/**
 * Step A (scope-facets.md §8): the platform's supplied broker class in a script that runs both scope
 * classes (`substrat.entry.scopes: "new-supervised"` beside `substrat.entry.broker`). Each broker object
 * takes one form when it is constructed (`chooseBrokerForm`): one that already holds a broker's rows, and
 * that no supervisor ever served, stays the object broker; every other runs through the supervisor.
 *
 * Step A changes WHICH form a broker takes, never WHAT it holds: no row moves between the two, and an
 * object holding rows keeps them where they are.
 *
 * What it holds:
 *   - an object broker holding rows stays an object across a reconstruct, and serves its next handoff;
 *   - a broker with no storage becomes the supervisor, over a tenant's object scopes, and delivers each
 *     intent once;
 *   - the one case that flips: an object broker whose tables are all empty (a relay-only broker after its
 *     prune window: it never wrote a mark, the one table that is never pruned) wakes as the supervisor,
 *     and nothing is delivered again;
 *   - but not one whose delivery events were ever numbered: the counter outlives the rows, and the lake
 *     keys on it, so that broker stays an object;
 *   - the rows the choice reads per construction do not grow with what the broker holds.
 *
 * `beforeStepA` (the fixture's) names the objects constructed as the release before step A constructed
 * every broker of such a script: the object form alone. Every broker is fresh: storage carries across `it`s.
 */
import { env, runDurableObjectAlarm, runInDurableObject } from 'cloudflare:test';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { brokerName, ulid, type BrokerCountDay, type BrokerMessage, type HandoffMarks } from '@substrat-run/kernel';
import { assertBrokerNotSupervised } from '../src/broker-facet-seam.js';
import { defineDeliveryBrokerDO } from '../src/delivery-broker-do.js';
import { chooseBrokerForm } from '../src/delivery-broker-supervisor-do.js';
import { servedBySupervisor } from '../src/scope-facets.js';
import { FIXTURE_APP, FIXTURE_CONTROL_PLANE_URL } from './fixture/constants.js';
import { beforeStepA, type FixtureEnv } from './fixture/worker.js';

const e = env as unknown as FixtureEnv;

interface BrokerStub {
  handOff(messages: BrokerMessage[], options?: { mode?: 'live' }): Promise<unknown>;
  marks(tenantId: string, scopeId: string): Promise<HandoffMarks>;
  counts(): Promise<BrokerCountDay[]>;
  deadLetters(): Promise<unknown[]>;
}
interface FakeScope {
  drained(): Promise<void>;
  commit(id: string): Promise<void>;
}

const nameOf = (t: string) => brokerName(t, FIXTURE_APP);
const brokerOf = (t: string) => e.TWO_FORM_BROKER.get(e.TWO_FORM_BROKER.idFromName(nameOf(t))) as unknown as BrokerStub;
const scopeOf = (s: string) => e.FAKE_SCOPE.get(e.FAKE_SCOPE.idFromName(s)) as unknown as FakeScope;

/** Construct the object again, as a rollout or an eviction would. Every stub to it breaks. */
const reconstruct = (t: string) =>
  runInDurableObject(e.TWO_FORM_BROKER.get(e.TWO_FORM_BROKER.idFromName(nameOf(t))), (_instance, state) => {
    state.abort('two-forms test: reconstruct');
  }).catch(() => undefined);

const supervised = (t: string) =>
  runInDurableObject(e.TWO_FORM_BROKER.get(e.TWO_FORM_BROKER.idFromName(nameOf(t))), (_instance, state) => servedBySupervisor(state.storage));

/** Every `broker_*` table the object holds, and how many rows each has. */
const brokerTables = (t: string) =>
  runInDurableObject(e.TWO_FORM_BROKER.get(e.TWO_FORM_BROKER.idFromName(nameOf(t))), (_instance, state) => {
    const names = state.storage.sql
      .exec(`SELECT name FROM sqlite_master WHERE type = 'table' AND name LIKE 'broker\\_%' ESCAPE '\\' AND name <> 'broker_schema'`)
      .toArray() as { name: string }[];
    return Object.fromEntries(names.map(({ name }) => [name, (state.storage.sql.exec(`SELECT COUNT(*) AS n FROM "${name}"`).one() as { n: number }).n]));
  });

async function until<T>(read: () => Promise<T>, done: (v: T) => boolean, ms = 3_000): Promise<T> {
  const deadline = Date.now() + ms;
  for (;;) {
    const v = await read();
    if (done(v) || Date.now() > deadline) return v;
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}

async function intent(t: string, s: string): Promise<BrokerMessage> {
  const id = ulid();
  await scopeOf(s).commit(id);
  return { id, kind: 'intent', tenantId: t, scopeId: s, type: 'notify', body: '{}', committedAt: new Date().toISOString() };
}

async function live(t: string): Promise<Record<string, number>> {
  const out: Record<string, number> = {};
  for (const c of await brokerOf(t).counts()) if (c.receiver === 'live') out[c.outcome] = (out[c.outcome] ?? 0) + c.n;
  return out;
}

/** Every drain asked for, by scope. */
const drains: { tenantId: string; scopeId: string }[] = [];
const drainsOf = (t: string) => drains.filter((d) => d.tenantId === t);

/** The alarm, run now if one is armed, then a wait for anything it started. */
async function settle(t: string): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, 100));
  await runDurableObjectAlarm(e.TWO_FORM_BROKER.get(e.TWO_FORM_BROKER.idFromName(nameOf(t))));
  await new Promise((resolve) => setTimeout(resolve, 100));
}

describe('a broker in an app that runs both scope classes takes one form per object (step A)', () => {
  beforeAll(() => {
    const realFetch = globalThis.fetch;
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = new URL(input instanceof Request ? input.url : String(input));
      if (url.origin !== FIXTURE_CONTROL_PLANE_URL) return realFetch(input, init);
      const body = JSON.parse(String(init?.body)) as { tenantId: string; scopeId: string };
      drains.push({ tenantId: body.tenantId, scopeId: body.scopeId });
      await scopeOf(body.scopeId).drained();
      return Response.json({ broker: 'driven' });
    });
  });
  afterAll(() => {
    vi.restoreAllMocks();
  });
  beforeEach(() => {
    drains.length = 0;
  });

  it('keeps an object broker that holds rows an object, and it serves its next handoff', async () => {
    const t = ulid();
    const s = ulid();
    // The release before step A: the object broker takes a handoff and delivers it.
    beforeStepA().add(nameOf(t));
    const first = await intent(t, s);
    await brokerOf(t).handOff([first], { mode: 'live' });
    expect(await until(() => live(t), (c) => c.delivered === 1)).toEqual({ delivered: 1 });
    expect(await supervised(t)).toBe(false);

    // Step A's release: the same object, constructed through the two-form registration.
    beforeStepA().delete(nameOf(t));
    await reconstruct(t);
    expect((await brokerOf(t).marks(t, s)).intent).toBe(first.id);
    expect(await supervised(t)).toBe(false);

    // Another scope: the fake scope reads every intent settled once its drain ran.
    const second = await intent(t, ulid());
    await brokerOf(t).handOff([second], { mode: 'live' });
    expect(await until(() => live(t), (c) => c.delivered === 2)).toEqual({ delivered: 2 });
    // The first handed off again, as a scope does after a lost answer: the object's marks already hold it.
    await brokerOf(t).handOff([first], { mode: 'live' });
    await settle(t);
    expect(drainsOf(t)).toHaveLength(2);
    expect(await supervised(t)).toBe(false);
  });

  it('runs a broker with no storage through the supervisor, over object scopes, and delivers each intent once', async () => {
    const t = ulid();
    const [s1, s2] = [ulid(), ulid()];
    const messages = [await intent(t, s1), await intent(t, s1), await intent(t, s2)];
    await brokerOf(t).handOff(messages.slice(0, 2), { mode: 'live' });
    await brokerOf(t).handOff(messages.slice(2), { mode: 'live' });
    expect(await supervised(t)).toBe(true);
    // The supervisor's own object holds no broker table: the rows are in its facet.
    expect(await brokerTables(t)).toEqual({});
    expect(await until(() => live(t), (c) => c.delivered === 3)).toEqual({ delivered: 3 });

    // Handed off again and constructed again: the facet's marks hold each, so none is delivered twice.
    await brokerOf(t).handOff(messages, { mode: 'live' });
    await reconstruct(t);
    await settle(t);
    expect(await supervised(t)).toBe(true);
    expect(await live(t)).toEqual({ delivered: 3 });
    expect(new Set(drainsOf(t).map((d) => d.scopeId))).toEqual(new Set([s1, s2]));
    expect(await brokerOf(t).deadLetters()).toEqual([]);
  });

  it('wakes an object broker whose tables are all empty as the supervisor, and delivers nothing again', async () => {
    const t = ulid();
    const s = ulid();
    beforeStepA().add(nameOf(t));
    const m = await intent(t, s);
    await brokerOf(t).handOff([m], { mode: 'live' });
    expect(await until(() => live(t), (c) => c.delivered === 1)).toEqual({ delivered: 1 });
    // A relay-only broker after its prune window: every table empty. A broker that took a scope's handoff
    // keeps its marks for good, so it never reaches this; here the marks are cleared by hand to get there.
    await runInDurableObject(e.TWO_FORM_BROKER.get(e.TWO_FORM_BROKER.idFromName(nameOf(t))), async (_instance, state) => {
      await state.storage.deleteAlarm();
      const names = state.storage.sql
        .exec(`SELECT name FROM sqlite_master WHERE type = 'table' AND name LIKE 'broker\\_%' ESCAPE '\\' AND name <> 'broker_schema'`)
        .toArray() as { name: string }[];
      for (const { name } of names) state.storage.sql.exec(`DELETE FROM "${name}"`);
    });
    const tables = await brokerTables(t);
    expect(Object.keys(tables).length).toBeGreaterThan(0);
    expect(Object.values(tables).every((n) => n === 0)).toBe(true);

    beforeStepA().delete(nameOf(t));
    await reconstruct(t);
    expect(await brokerOf(t).deadLetters()).toEqual([]);
    expect(await supervised(t)).toBe(true);
    await settle(t);
    expect(drainsOf(t)).toHaveLength(1);
    expect(await live(t)).toEqual({});
    // It serves the next handoff as the supervisor, from its facet; the object's empty tables stay as they were.
    await brokerOf(t).handOff([await intent(t, ulid())], { mode: 'live' });
    expect(await until(() => live(t), (c) => c.delivered === 1)).toEqual({ delivered: 1 });
    expect(drainsOf(t)).toHaveLength(2);
    expect(await brokerTables(t)).toEqual(tables);
  });

  it('keeps an object broker an object when its rows are gone and its delivery-event counter is not', async () => {
    const t = ulid();
    beforeStepA().add(nameOf(t));
    await brokerOf(t).deadLetters(); // constructed as the object form, with its tables
    // As the prunes leave it: every row gone, and the counter of the events it once numbered.
    await runInDurableObject(e.TWO_FORM_BROKER.get(e.TWO_FORM_BROKER.idFromName(nameOf(t))), (_instance, state) => {
      state.storage.sql.exec(`INSERT INTO sqlite_sequence (name, seq) VALUES ('broker_delivery_events', 7)`);
    });
    expect(Object.values(await brokerTables(t)).every((n) => n === 0)).toBe(true);

    beforeStepA().delete(nameOf(t));
    await reconstruct(t);
    expect(await brokerOf(t).deadLetters()).toEqual([]);
    expect(await supervised(t)).toBe(false);
  });

  it('reads as many rows to choose a form whatever the broker holds', async () => {
    const t = ulid();
    await runInDurableObject(e.SCRATCH.get(e.SCRATCH.idFromName(nameOf(t))), async (_instance, state) => {
      // Rows read by each statement a check runs, once its cursor is spent.
      const counted = (check: (storage: DurableObjectStorage) => unknown): number => {
        let rows = 0;
        const sql = {
          exec: (query: string, ...bindings: unknown[]) => {
            const cursor = state.storage.sql.exec(query, ...bindings);
            const out = cursor.toArray();
            rows += cursor.rowsRead;
            return { toArray: () => out, one: () => out[0] };
          },
        };
        check({ sql } as unknown as DurableObjectStorage);
        return rows;
      };
      const Legacy = defineDeliveryBrokerDO();
      const legacy = new Legacy(state, {}) as unknown as BrokerStub;
      const event = (): BrokerMessage => ({ id: ulid(), kind: 'event', tenantId: t, scopeId: ulid(), type: 'x', body: '{}', committedAt: new Date().toISOString() });
      await legacy.handOff([event()]);
      // Before step A, the object form's own fence per wake; after, the choice in front of it.
      const before = counted((s) => assertBrokerNotSupervised(s));
      const small = counted((s) => expect(chooseBrokerForm(s)).toBe('object'));
      await legacy.handOff(Array.from({ length: 50 }, event));
      const large = counted((s) => expect(chooseBrokerForm(s)).toBe('object'));
      expect(large).toBe(small);
      // The fence's lookup is by index. The choice reads the schema once, then at most one row of one table.
      const schemaRows = (state.storage.sql.exec(`SELECT COUNT(*) AS n FROM sqlite_master`).one() as { n: number }).n;
      expect(before).toBeLessThanOrEqual(1);
      expect(small).toBeLessThanOrEqual(schemaRows + 1);
      // A supervised object costs only the marker's lookup.
      state.storage.sql.exec(`CREATE TABLE _substrat_supervisor (key TEXT PRIMARY KEY, value TEXT NOT NULL)`);
      expect(counted((s) => expect(chooseBrokerForm(s)).toBe('supervisor'))).toBe(counted((s) => servedBySupervisor(s)));
    });
  });
});

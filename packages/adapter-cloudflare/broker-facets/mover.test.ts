/**
 * Step B, slice 2 (`broker-mover.ts`): a broker that serves is moved into its facet and back, by itself, from
 * one ask. What is copied and how it is compared is `move.test.ts`'s; this holds who answers when, what a
 * stop at each point leaves, and that nothing is lost or delivered twice across the restart.
 *
 * A stop in the middle is planted rather than raced: the storage is put as the stopped move would have left
 * it, and the object restarted. Each broker is fresh: storage carries across `it`s.
 */
import { env, runInDurableObject } from 'cloudflare:test';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { brokerName, ulid, type BrokerCountDay, type BrokerMessage, type HandoffMarks } from '@substrat-run/kernel';
import { BROKER_FACET } from '../src/broker-facet-seam.js';
import { BROKER_LAST_MOVE_KEY, BROKER_MOVING_KEY, type BrokerMoveAsked, type BrokerSource, type BrokerTarget } from '../src/broker-move.js';
import { BROKER_MOVE_LIMIT, BROKER_MOVE_TIMING, type BrokerForm, type BrokerLastMove, type BrokerMoveState } from '../src/broker-mover.js';
import { openBrokerFacet } from '../src/delivery-broker-supervisor-do.js';
import { servedBySupervisor } from '../src/scope-facets.js';
import { FIXTURE_APP, FIXTURE_CONTROL_PLANE_URL } from './fixture/constants.js';
import { beforeStepA, fixtureSupervisorOptions, holdsAt, moveTimings, type FixtureEnv } from './fixture/worker.js';

const e = env as unknown as FixtureEnv;
const ASKED: BrokerMoveAsked = { peerCalls: false, limit: { rows: 1_000, bytes: 1_000_000 } };

interface BrokerStub {
  handOff(messages: BrokerMessage[], options?: { mode?: 'live' }): Promise<{ acked: string[] }>;
  marks(tenantId: string, scopeId: string): Promise<HandoffMarks>;
  counts(): Promise<BrokerCountDay[]>;
  eraseSubject(target: { tenantId: string; scopeId: string; subjectId: string; at: string }): Promise<unknown>;
  askMove(to: BrokerForm, asked: BrokerMoveAsked, lastMoment?: number): Promise<BrokerMoveState>;
  moveState(): Promise<BrokerMoveState>;
}
interface FakeScope {
  drained(): Promise<void>;
  commit(id: string): Promise<void>;
}

const nameOf = (t: string) => brokerName(t, FIXTURE_APP);
/** A new stub each time, as a scope, its supervisor and the platform's entry each make. */
const stubOf = (t: string) => e.MOVING_BROKER.get(e.MOVING_BROKER.idFromName(nameOf(t)));
const brokerOf = (t: string) => stubOf(t) as unknown as BrokerStub;
const scopeOf = (s: string) => e.FAKE_SCOPE.get(e.FAKE_SCOPE.idFromName(s)) as unknown as FakeScope;
const inside = <T>(t: string, run: (state: DurableObjectState) => T | Promise<T>) => runInDurableObject(stubOf(t), (_i, state) => run(state));
const restart = (t: string) => inside(t, (state) => state.abort('mover test: restart')).catch(() => undefined);
const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** Asked until it answers, on a new stub each time, as every caller of a broker does. */
async function asking<T>(run: () => Promise<T>, ms = 8_000): Promise<T> {
  const deadline = Date.now() + ms;
  for (;;) {
    try {
      return await run();
    } catch (err) {
      if (Date.now() > deadline) throw err;
      await pause(20);
    }
  }
}
async function until<T>(read: () => Promise<T>, done: (v: T) => boolean): Promise<T> {
  const deadline = Date.now() + 8_000;
  for (;;) {
    const v = await asking(read);
    if (done(v) || Date.now() > deadline) return v;
    await pause(20);
  }
}
const ended = async (t: string) => (await until(() => brokerOf(t).moveState(), (s) => s.moving === null && s.last !== null))!;
async function moved(t: string, to: BrokerForm): Promise<BrokerLastMove> {
  await brokerOf(t).askMove(to, ASKED);
  const state = await until(() => brokerOf(t).moveState(), (s) => s.form === to && s.moving === null);
  expect(state).toMatchObject({ form: to, moving: null, last: { to, result: 'moved', why: null } });
  return state.last!;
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

/** How many rows the object's own broker tables hold. */
const objectRows = (state: DurableObjectState) =>
  (state.storage.sql.exec(`SELECT name FROM sqlite_master WHERE type = 'table' AND name LIKE 'broker\\_%' ESCAPE '\\' AND name <> 'broker_schema'`).toArray() as { name: string }[])
    .reduce((n, { name }) => n + (state.storage.sql.exec(`SELECT COUNT(*) AS n FROM "${name}"`).one() as { n: number }).n, 0);
/** The facet as an end of a move, for an attempt made by hand. */
const endOf = (state: DurableObjectState, t: string, attempt: string) => {
  state.facets.abort(BROKER_FACET, new Error('mover test: opened as an end'));
  return openBrokerFacet(state, { env: e, options: fixtureSupervisorOptions(), name: nameOf(t), carried: [], imports: null, attempt }) as BrokerSource & BrokerTarget;
};
const facetRows = async (state: DurableObjectState, t: string) => {
  const { tables } = await endOf(state, t, ulid()).facts();
  state.facets.abort(BROKER_FACET, new Error('mover test: read'));
  return tables.reduce((n, x) => n + x.rows, 0);
};

const drains: string[] = [];
/** The scopes whose drain the control plane does not run for now. */
const busy = new Set<string>();

/** A broker that serves as an object, holding one delivered intent and one that keeps failing. */
async function objectBroker(): Promise<{ t: string; done: BrokerMessage; waiting: BrokerMessage }> {
  const t = ulid();
  beforeStepA().add(nameOf(t));
  const [done, waiting] = [await intent(t, ulid()), await intent(t, ulid())];
  busy.add(waiting.scopeId);
  await brokerOf(t).handOff([done], { mode: 'live' });
  await brokerOf(t).handOff([waiting], { mode: 'live' });
  await until(() => live(t), (c) => c.delivered === 1 && (c.retried ?? 0) >= 1);
  beforeStepA().delete(nameOf(t));
  await restart(t);
  return { t, done, waiting };
}

describe('a broker that serves, moved between its two forms (step B, slice 2)', () => {
  beforeAll(() => {
    const realFetch = globalThis.fetch;
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = new URL(input instanceof Request ? input.url : String(input));
      if (url.origin !== FIXTURE_CONTROL_PLANE_URL) return realFetch(input, init);
      const body = JSON.parse(String(init?.body)) as { scopeId: string };
      if (busy.has(body.scopeId)) return new Response('busy', { status: 503 });
      drains.push(body.scopeId);
      await scopeOf(body.scopeId).drained();
      return Response.json({ broker: 'driven' });
    });
  });
  afterAll(() => {
    vi.restoreAllMocks();
  });
  beforeEach(() => {
    drains.length = 0;
    busy.clear();
  });
  const drainsOf = (m: BrokerMessage) => drains.filter((s) => s === m.scopeId).length;

  it('goes there and back with what it holds, on the first call after each switch, and leaves no row behind', async () => {
    const { t, done, waiting } = await objectBroker();
    const held = await inside(t, objectRows);
    expect(held).toBeGreaterThan(4);

    const there = await moved(t, 'facet');
    expect(there).toMatchObject({ rows: expect.any(Number), attempts: 1 });
    expect(there.rows).toBeGreaterThanOrEqual(held);
    await inside(t, (state) => {
      expect(objectRows(state)).toBe(0);
      const scopes = state.storage.sql.exec(`SELECT key, value FROM _substrat_supervisor WHERE key LIKE 'scope:%'`).toArray();
      expect(scopes).toEqual([done, waiting].map((m) => ({ key: `scope:${m.scopeId}`, value: t })).sort((a, b) => a.key.localeCompare(b.key)));
    });
    // What waited is delivered from the facet, which reaches its scope; what was done is known there.
    busy.clear();
    await until(() => live(t), (c) => c.delivered === 2);
    await brokerOf(t).handOff([done, waiting], { mode: 'live' });

    const late = await intent(t, ulid());
    busy.add(late.scopeId);
    await brokerOf(t).handOff([late], { mode: 'live' });
    await moved(t, 'object');
    await inside(t, async (state) => {
      expect(servedBySupervisor(state.storage)).toBe(false);
      expect(objectRows(state)).toBeGreaterThan(held);
      expect(await facetRows(state, t)).toBe(0);
      expect(state.storage.kv.get(BROKER_MOVING_KEY)).toBeUndefined();
    });
    expect((await brokerOf(t).marks(t, late.scopeId)).intent).toBe(late.id);
    busy.clear();
    expect(await until(() => live(t), (c) => c.delivered === 3)).toMatchObject({ delivered: 3 });
    expect([done, waiting, late].map(drainsOf)).toEqual([1, 1, 1]);
  });

  it('takes every hand-off made while it moves, one already stored included, once', async () => {
    const { t, done } = await objectBroker();
    busy.clear();
    const messages = await Promise.all(Array.from({ length: 12 }, () => intent(t, ulid())));
    let refused = 0;
    const handOver = (m: BrokerMessage) =>
      asking(async () => {
        try {
          expect((await brokerOf(t).handOff([m], { mode: 'live' })).acked).toEqual([m.id]);
        } catch (err) {
          refused += 1;
          throw err;
        }
      });
    // Stored before the move, its answer lost: the scope asks again, on the other side of the switch.
    await handOver(messages[0]!);
    for (const to of ['facet', 'object'] as const) {
      // The stop lasts until one hand-off at least has met it, however fast the copy is.
      const hold = { reached: false, open: false };
      holdsAt(nameOf(t), to === 'facet' ? 'finish' : 'page').push(hold);
      const before = refused;
      const all = moved(t, to);
      const handed = Promise.all(messages.map(async (m, i) => (await pause(i * 8), handOver(m))));
      await until(async () => hold.reached, Boolean);
      const last = handOver(messages[0]!);
      await until(async () => refused > before, Boolean);
      expect(refused).toBeGreaterThan(before);
      hold.open = true;
      await Promise.all([all, handed, last]);
    }
    const counts = await until(() => live(t), (c) => (c.delivered ?? 0) >= 14);
    expect(counts.delivered).toBe(14);
    await pause(100);
    expect(messages.map(drainsOf)).toEqual(messages.map(() => 1));
    expect(drainsOf(done)).toBe(1);
  });

  it('waits for a call that is inside before it reads a row, and answers nobody else meanwhile', async () => {
    const { t, done } = await objectBroker();
    const hold = { reached: false, open: false };
    holdsAt(nameOf(t), 'handOff').push(hold);
    const m = await intent(t, ulid());
    const inFlight = brokerOf(t).handOff([m], { mode: 'live' });
    await until(async () => hold.reached, Boolean);
    await brokerOf(t).askMove('facet', ASKED);
    await until(() => brokerOf(t).moveState(), (s) => (s.moving?.attempts ?? 0) === 1);
    await pause(100);
    await expect(() => brokerOf(t).marks(t, done.scopeId)).rejects.toThrow(/BrokerMoving/);
    hold.open = true;
    expect((await inFlight).acked).toEqual([m.id]);
    expect(await ended(t)).toMatchObject({ form: 'facet', last: { result: 'moved', attempts: 1 } });
    expect((await brokerOf(t).marks(t, m.scopeId)).intent).toBe(m.id);
  });

  it('a page answered to a move that was given up is not written into the next one', async () => {
    const { t, done } = await objectBroker();
    await moved(t, 'facet');
    moveTimings().set(nameOf(t), { deadlineMs: 1_500, retryMs: 50 });
    await restart(t);
    const [late, next] = [{ reached: false, open: false }, { reached: false, open: false }];
    holdsAt(nameOf(t), 'page').push(late, next);
    await brokerOf(t).askMove('object', ASKED);
    await until(() => brokerOf(t).moveState(), (s) => s.last?.result === 'given up');
    expect(late.reached).toBe(true);
    await brokerOf(t).askMove('object', ASKED);
    await until(async () => next.reached, Boolean);
    late.open = true;
    await pause(50);
    await inside(t, (state) => expect(objectRows(state)).toBe(0));
    next.open = true;
    expect(await until(() => brokerOf(t).moveState(), (s) => s.moving === null)).toMatchObject({ form: 'object', last: { result: 'moved' } });
    expect((await brokerOf(t).marks(t, done.scopeId)).intent).toBe(done.id);
  });

  it('refuses before anything stops, and goes on answering', async () => {
    const { t, done } = await objectBroker();
    const refusals: [BrokerForm, BrokerMoveAsked, RegExp][] = [
      ['object', ASKED, /already runs as an object/],
      ['facet', { ...ASKED, limit: { rows: 2, bytes: 1_000_000 } }, /more than the 2 one stop may copy/],
      ['facet', { ...ASKED, limit: { rows: 1_000, bytes: 10 } }, /more than the 10 one stop may copy/],
    ];
    for (const [to, asked, why] of refusals) await expect(() => brokerOf(t).askMove(to, asked)).rejects.toThrow(why);
    // With no limit named, the low one.
    const marks = `WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 1000) INSERT INTO broker_marks SELECT ?, 's' || i, 'intent', 'x' FROM n`;
    await inside(t, (state) => void state.storage.sql.exec(marks, t));
    await expect(() => brokerOf(t).askMove('facet', { peerCalls: false })).rejects.toThrow(/more than the 1000 one stop may copy/);
    expect(BROKER_MOVE_LIMIT).toEqual({ rows: 1_000, bytes: 1_000_000 });
    await expect(() => brokerOf(t).askMove('facet', { limit: ASKED.limit } as BrokerMoveAsked)).rejects.toThrow(/did not say/);
    await inside(t, (state) => void state.storage.sql.exec(`INSERT INTO broker_marks VALUES (?, 's', 'intent', 'x')`, ulid()));
    await expect(() => brokerOf(t).askMove('facet', ASKED)).rejects.toThrow(/messages of another tenant/);
    expect(await brokerOf(t).moveState()).toEqual({ form: 'object', moving: null, last: null });
    expect((await brokerOf(t).marks(t, done.scopeId)).intent).toBe(done.id);
  });

  it('gives up at its deadline, and the form that had the rows delivers again', async () => {
    const { t } = await objectBroker();
    moveTimings().set(nameOf(t), { deadlineMs: 0, retryMs: 50 });
    await restart(t);
    await brokerOf(t).askMove('facet', ASKED);
    expect(await ended(t)).toMatchObject({ form: 'object', last: { to: 'facet', result: 'given up', why: 'its deadline passed' } });
    busy.clear();
    expect(await until(() => live(t), (c) => c.delivered === 2)).toMatchObject({ delivered: 2 });
    expect(BROKER_MOVE_TIMING).toEqual({ deadlineMs: 60_000, retryMs: 1_000, checkMs: 10_000, leastMs: 10_000, againMs: 60_000 });
  });

  it('copies nothing past the last moment its asker named, judged again once the new form has answered', async () => {
    const { t, done } = await objectBroker();
    const tooLate = /too little time is left/;
    for (const at of [Date.now() - 1, Date.now() + 9_000, NaN, undefined as unknown as number, null as unknown as number]) {
      if (at !== undefined) await expect(() => brokerOf(t).askMove('facet', ASKED, at)).rejects.toThrow(tooLate);
    }
    moveTimings().set(nameOf(t), { deadlineMs: 60_000, retryMs: 50, leastMs: 300 });
    await restart(t);
    const slow = { reached: false, open: false };
    holdsAt(nameOf(t), 'begin').push(slow);
    const asked = brokerOf(t).askMove('facet', ASKED, Date.now() + 700).then(() => null, (err: Error) => err.message);
    await until(async () => slow.reached, Boolean);
    await pause(500);
    slow.open = true;
    expect(await asked).toMatch(tooLate);
    expect(await brokerOf(t).moveState()).toEqual({ form: 'object', moving: null, last: null });
    // One that has enough left ends by the asker's moment, not a whole minute from when it arrived.
    const lastMoment = Date.now() + 20_000;
    expect((await brokerOf(t).askMove('facet', ASKED, lastMoment)).moving?.deadline).toBe(lastMoment);
    expect(await ended(t)).toMatchObject({ form: 'facet', last: { result: 'moved' } });
    expect((await brokerOf(t).marks(t, done.scopeId)).intent).toBe(done.id);
  });

  it('refuses where the new form does not answer, serves all the while, and can be asked again', async () => {
    const { t, done } = await objectBroker();
    moveTimings().set(nameOf(t), { deadlineMs: 10_000, retryMs: 50, checkMs: 300 });
    await restart(t);
    // Its call ends with the facet, as one inside it would.
    const silent = { reached: false, open: false, fails: 'the facet was deleted' };
    holdsAt(nameOf(t), 'begin').push(silent);
    const asked = brokerOf(t).askMove('facet', ASKED).then(() => null, (err: Error) => err.message);
    await until(async () => silent.reached, Boolean);
    expect((await brokerOf(t).marks(t, done.scopeId)).intent).toBe(done.id);
    expect(await asked).toMatch(/broker move refused: the new form did not answer/);
    silent.open = true;
    await moved(t, 'facet');
  });

  it('deletes a facet a move left behind at its next opening, and once more a while after, with no call made', async () => {
    const { t } = await objectBroker();
    busy.clear();
    await until(() => live(t), (c) => c.delivered === 2);
    /** As a crash would leave it that kept the object's record and lost the facet's deletion. */
    const undeleted = (state: DurableObjectState) =>
      endOf(state, t, 'lost').begin('lost').then(() =>
        endOf(state, t, 'lost').take('lost', { table: 'broker_marks', columns: ['tenant_id', 'scope_id', 'kind', 'mark'], rows: [[t, 'lost', 'intent', 'x']], next: null }));
    await moved(t, 'facet');
    await moved(t, 'object');
    await inside(t, undeleted);
    await restart(t);
    await inside(t, async (state) => expect(await facetRows(state, t)).toBe(0));

    moveTimings().set(nameOf(t), { deadlineMs: 10_000, retryMs: 50, againMs: 1_000 });
    await restart(t);
    await moved(t, 'facet');
    await moved(t, 'object');
    await inside(t, undeleted);
    await inside(t, async (state) => expect(await facetRows(state, t)).toBe(1));
    await pause(1_500);
    await inside(t, async (state) => {
      expect(await facetRows(state, t)).toBe(0);
      // Done once: what stands is the broker's own, a day away.
      expect(await state.storage.getAlarm()).toBeGreaterThan(Date.now() + 3_600_000);
    });
  });

  it('refused on the way back, after the facet was ended for it: the facet answers and delivers again', async () => {
    const { t, done } = await objectBroker();
    await moved(t, 'facet');
    await brokerOf(t).askMove('object', { ...ASKED, limit: { rows: 2, bytes: 1_000_000 } });
    const state = await until(() => brokerOf(t).moveState(), (s) => s.last?.to === 'object');
    expect(state).toMatchObject({ form: 'facet', moving: null, last: { result: 'given up', why: expect.stringMatching(/more than the 2 one stop/) } });
    expect((await brokerOf(t).marks(t, done.scopeId)).intent).toBe(done.id);
    await inside(t, (s) => expect(objectRows(s)).toBe(0));
    busy.clear();
    expect(await until(() => live(t), (c) => c.delivered === 2)).toMatchObject({ delivered: 2 });
  });

  it('a facet that holds what a copy cannot carry refuses the way back at the first attempt', async () => {
    const { t, done } = await objectBroker();
    await moved(t, 'facet');
    await inside(t, async (state) => {
      const row = { columns: ['receiver', 'failures'], rows: [['later', 2 ** 53]] };
      await endOf(state, t, 'plant').take('plant', { table: 'broker_receivers', ...row, next: null });
      state.facets.abort(BROKER_FACET, new Error('mover test: planted'));
    });
    await brokerOf(t).askMove('object', ASKED);
    const state = await until(() => brokerOf(t).moveState(), (s) => s.last?.to === 'object');
    expect(state).toMatchObject({ form: 'facet', last: { result: 'given up', attempts: 1, why: expect.stringMatching(/broker_receivers holds a whole number beyond/) } });
    expect((await brokerOf(t).marks(t, done.scopeId)).intent).toBe(done.id);
  });

  it('writes the facet has not confirmed switch nothing: every row stays, and the next attempt goes', async () => {
    const { t, done, waiting } = await objectBroker();
    // As a message another app's scope relayed here: that scope never handed off to this broker.
    await inside(t, (state) => void state.storage.sql.exec(`UPDATE broker_messages SET scope_id = 'relayed-from' WHERE id = ?`, done.id));
    const before = await inside(t, objectRows);
    const hold = { reached: false, open: false, fails: 'the facet could not confirm its writes' };
    holdsAt(nameOf(t), 'finish').push(hold);
    await brokerOf(t).askMove('facet', ASKED);
    await until(async () => hold.reached, Boolean);
    await inside(t, (state) => {
      expect(objectRows(state)).toBe(before);
      expect(servedBySupervisor(state.storage)).toBe(false);
    });
    hold.open = true;
    expect(await ended(t)).toMatchObject({ form: 'facet', last: { result: 'moved', attempts: 2 } });
    // The facet reaches the scopes that did, and no other.
    const scopes = await inside(t, (state) => state.storage.sql.exec(`SELECT key FROM _substrat_supervisor WHERE key LIKE 'scope:%' ORDER BY key`).toArray());
    expect(scopes).toEqual([done, waiting].map((m) => ({ key: `scope:${m.scopeId}` })).sort((a, b) => a.key.localeCompare(b.key)));
  });

  it('a facet that holds nothing yet goes back too, and stays an object', async () => {
    const t = ulid();
    expect(await brokerOf(t).counts()).toEqual([]);
    expect((await brokerOf(t).moveState()).form).toBe('facet');
    await moved(t, 'object');
    await restart(t);
    expect((await brokerOf(t).moveState()).form).toBe('object');
  });

  /** A move stopped with half a copy made, and the alarm that would have woken it gone. */
  async function stoppedHalfway(t: string, to: BrokerForm, deadline: number, alarm: number | null = null): Promise<void> {
    await inside(t, async (state) => {
      const mark = { to, asked: ASKED, askedAt: Date.now(), deadline, stoppedAt: Date.now(), attempts: 1, attempt: 'stopped' };
      state.storage.kv.put(BROKER_MOVING_KEY, mark);
      if (to === 'facet') {
        const end = endOf(state, t, 'stopped');
        await end.begin('stopped');
        const { rows, columns } = { columns: ['tenant_id', 'scope_id', 'kind', 'mark'], rows: [[t, 'half', 'intent', 'half']] };
        await end.take('stopped', { table: 'broker_marks', columns, rows, next: null });
      } else {
        state.storage.sql.exec(`INSERT INTO broker_marks VALUES (?, 'half', 'intent', 'half')`, t);
      }
      if (alarm === null) await state.storage.deleteAlarm();
      else await state.storage.setAlarm(alarm);
      await state.storage.sync();
    });
    await restart(t);
  }

  for (const to of ['facet', 'object'] as const) {
    const from = to === 'facet' ? 'object' : 'facet';

    it(`stopped halfway to the ${to}: nobody answers, and it starts again and arrives`, async () => {
      const { t, done } = await objectBroker();
      if (from === 'facet') await moved(t, 'facet');
      await stoppedHalfway(t, to, Date.now() + 8_000);
      // Not even an erasure: half a copy stands on the other side. The refusal is also what wakes the move.
      const erasure = { tenantId: t, scopeId: done.scopeId, subjectId: ulid(), at: new Date().toISOString() };
      await expect(() => brokerOf(t).eraseSubject(erasure)).rejects.toThrow(/BrokerMoving/);
      expect(await ended(t)).toMatchObject({ form: to, last: { result: 'moved', attempts: 2 } });
      expect((await brokerOf(t).marks(t, 'half')).intent).toBeUndefined();
      expect((await brokerOf(t).marks(t, done.scopeId)).intent).toBe(done.id);
      await brokerOf(t).eraseSubject(erasure);
    });

    it(`stopped halfway to the ${to} and opened past its deadline: the ${from} answers at once, and the half copy is gone`, async () => {
      const { t, done } = await objectBroker();
      if (from === 'facet') await moved(t, 'facet');
      await stoppedHalfway(t, to, Date.now() - 1);
      expect((await brokerOf(t).marks(t, done.scopeId)).intent).toBe(done.id);
      expect(await brokerOf(t).moveState()).toMatchObject({ form: from, moving: null, last: { to, result: 'given up' } });
      await inside(t, async (state) => expect(to === 'facet' ? await facetRows(state, t) : objectRows(state)).toBe(0));
      busy.clear();
      expect(await until(() => live(t), (c) => c.delivered === 2)).toMatchObject({ delivered: 2 });
    });
  }

  it('an alarm an older version set for an hour from now does not keep a stopped move shut past its deadline', async () => {
    const { t, done } = await objectBroker();
    // The attempts it makes on being woken fail, so that only the deadline can end it.
    const fails = 'the facet does not answer';
    holdsAt(nameOf(t), 'finish').push(...Array.from({ length: 200 }, () => ({ reached: false, open: true, fails })));
    await stoppedHalfway(t, 'facet', Date.now() + 1_500, Date.now() + 3_600_000);
    await expect(() => brokerOf(t).marks(t, done.scopeId)).rejects.toThrow(/BrokerMoving/);
    expect(await ended(t)).toMatchObject({ form: 'object', last: { to: 'facet', result: 'given up' } });
    expect((await brokerOf(t).marks(t, done.scopeId)).intent).toBe(done.id);
  });

  it('switched back and stopped before the facet was deleted: it is deleted before the object answers', async () => {
    const { t, done } = await objectBroker();
    await inside(t, async (state) => {
      await endOf(state, t, 'left').begin('left');
      await endOf(state, t, 'left').take('left', { table: 'broker_marks', columns: ['tenant_id', 'scope_id', 'kind', 'mark'], rows: [[t, 'left', 'intent', 'x']], next: null });
      const mark = { to: 'object', asked: ASKED, askedAt: 1, deadline: 2, stoppedAt: 1, attempts: 1, attempt: 'left', switched: { rows: 7, bytes: 70 } };
      state.storage.kv.put(BROKER_MOVING_KEY, mark);
      await state.storage.sync();
    });
    await restart(t);
    expect((await brokerOf(t).marks(t, done.scopeId)).intent).toBe(done.id);
    await inside(t, async (state) => {
      expect(await facetRows(state, t)).toBe(0);
      expect(state.storage.kv.get(BROKER_MOVING_KEY)).toBeUndefined();
      expect(state.storage.kv.get(BROKER_LAST_MOVE_KEY)).toMatchObject({ to: 'object', result: 'moved', rows: 7 });
    });
  });
});

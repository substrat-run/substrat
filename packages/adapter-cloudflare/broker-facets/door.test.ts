/**
 * Step B, slice 3 (`broker-mover.ts`, `broker-door.ts`): a broker whose object was recovered to before its move
 * into the facet answers nobody until staff open it, and what was erased since is gone before its first answer.
 *
 * Local workerd has no point-in-time recovery: the fixture's puts the object's own tables and keys back
 * (`fixture/recovery.ts`). A move's deadline is put into the past by hand, in the object and in the recovery point.
 */
import { describe, expect, it } from 'vitest';
import { brokerMoveState, brokerShutAnswer, type BrokerMoveCall } from '@substrat-run/contracts';
import { BROKER_SHUT, ulid, type BrokerErasureTarget, type BrokerMessage } from '@substrat-run/kernel';
import { BROKER_LAST_MOVE_KEY, BROKER_MOVING_KEY, BROKER_SHUT_KEY } from '../src/broker-move.js';
import type { BrokerLastMove } from '../src/broker-mover.js';
import { recoveries } from './fixture/recovery.js';
import { holdsAt, moveTimings } from './fixture/worker.js';
import { ASKED, brokerOf, busy, drains, ended, facetRows, facetText, inside, intent, live, moved, nameOf, objectBroker, pause, restart, scopeOf, servesDrains, until } from './fixture/moving.js';

const HOUR = 3_600_000;
/** What an erasure takes out. The subject's id stays, in the note put in its place. */
const SECRET = 'the-erased-content';
const shutText = new RegExp(`BrokerShut: ${BROKER_SHUT}`);
const bodies = (t: string) => inside(t, (state) => JSON.stringify(state.storage.sql.exec('SELECT body FROM broker_messages').toArray()));
const stateOf = (t: string) => until(() => brokerOf(t).moveState(), () => true);
const numbering = (t: string) =>
  inside(t, (state) => state.storage.sql.exec(`SELECT seq FROM sqlite_sequence WHERE name = 'broker_delivery_events'`).toArray()[0]?.seq ?? null);

/** The move that made it a facet, an hour older than it is. */
async function age(t: string): Promise<BrokerLastMove> {
  const last = await inside(t, (state) => {
    const was = state.storage.kv.get<BrokerLastMove>(BROKER_LAST_MOVE_KEY)!;
    const aged = { ...was, point: { ...was.point!, deadline: was.point!.deadline - HOUR } };
    state.storage.kv.put(BROKER_LAST_MOVE_KEY, aged);
    return aged;
  });
  const { kv } = recoveries().points.get(last.point!.bookmark)!;
  const mark = kv.get(BROKER_MOVING_KEY) as { deadline: number };
  kv.set(BROKER_MOVING_KEY, { ...mark, deadline: mark.deadline - HOUR });
  return last;
}

/** A facet moved an hour ago, whose object held a message about a person when it went. */
async function facetBroker(): Promise<{ t: string; done: BrokerMessage; waiting: BrokerMessage; about: BrokerMessage; erasure: BrokerErasureTarget }> {
  const { t, done, waiting } = await objectBroker();
  const erasure = { tenantId: t, scopeId: done.scopeId, subjectId: ulid(), at: new Date().toISOString() };
  const about = { ...(await intent(t, done.scopeId)), body: `${SECRET} of ${erasure.subjectId}` };
  await brokerOf(t).handOff([about], { mode: 'live' });
  await moved(t, 'facet');
  await age(t);
  return { t, done, waiting, about, erasure };
}

describe('a broker that opens shut (step B, slice 3)', () => {
  servesDrains();

  it('put back after an erasure: nobody is answered from the old rows, and the person is gone before the first answer', async () => {
    const { t, done, waiting, erasure } = await facetBroker();
    await brokerOf(t).eraseSubject(erasure);
    const late = await intent(t, ulid());
    await brokerOf(t).handOff([late], { mode: 'live' });

    const report = await brokerOf(t).shut();
    expect(report).toMatchObject({ erased: [erasure], taken: [late.id] });
    const lateCounts = report.counts.filter((c) => c.scopeId === late.scopeId);
    expect(lateCounts).toContainEqual(expect.objectContaining({ outcome: 'received', n: 1 }));
    const next = { ...erasure, subjectId: ulid() };
    const refused = async () => {
      for (const ask of [() => brokerOf(t).eraseSubject(next), () => brokerOf(t).marks(t, done.scopeId), () => brokerOf(t).handOff([late], { mode: 'live' })]) {
        await expect(ask).rejects.toThrow(shutText);
      }
    };
    await refused();
    // Shut again it is the same stop, and only the one that was accepted is put back.
    expect((await brokerOf(t).shut()).since).toBe(report.since);
    await expect(() => brokerOf(t).putBack(report.since - 1)).rejects.toThrow(/was shut again since/);
    expect(await brokerOf(t).moveState()).toMatchObject({ form: 'facet', shut: { next: 'put back, or cancel' } });

    await brokerOf(t).putBack(report.since);
    expect(await until(() => brokerOf(t).moveState(), (s) => s.form === 'object')).toMatchObject({
      form: 'object',
      shut: { why: 'a move into the facet stopped at its switch', next: 'open again' },
    });
    expect(await bodies(t)).toContain(SECRET);
    // Its alarm finds it shut: it sends nothing, sets none, and deletes no facet.
    busy.clear();
    const alarmed = await inside(t, async (state) => {
      await state.storage.setAlarm(Date.now());
      return JSON.stringify([...state.storage.kv.list()]);
    });
    await pause(300);
    await refused();
    await inside(t, async (state) => {
      expect(await state.storage.getAlarm()).toBeNull();
      expect(JSON.stringify([...state.storage.kv.list()])).toBe(alarmed);
      expect(await facetRows(state, t)).toBeGreaterThan(0);
    });
    expect(drains.filter((s) => s === waiting.scopeId)).toEqual([]);
    expect(await brokerOf(t).scopesHeld()).toEqual(expect.arrayContaining([done, waiting].map((m) => ({ tenantId: t, scopeId: m.scopeId }))));

    const counters = [{ name: 'broker_delivery_events', seq: 70 }];
    await brokerOf(t).openAgain({ erasures: [...report.erased, next], counters, counts: report.counts });
    expect(await until(() => brokerOf(t).moveState(), (s) => s.shut === null)).toMatchObject({ form: 'object', moving: null, last: { to: 'object', result: 'put back' } });
    expect(await bodies(t)).not.toContain(SECRET);
    expect(await numbering(t)).toBe(70);
    await inside(t, async (state) => expect(await facetRows(state, t)).toBe(0));
    expect((await brokerOf(t).marks(t, waiting.scopeId)).intent).toBe(waiting.id);
    // What was waiting at the switch goes out by itself, and what the facet took since is not here.
    expect(await until(async () => drains.includes(waiting.scopeId), Boolean)).toBe(true);
    expect((await brokerOf(t).marks(t, late.scopeId)).intent).toBeUndefined();
    // Not its message, but that it was counted.
    expect((await brokerOf(t).counts()).filter((c) => c.scopeId === late.scopeId).map(({ outcome, n }) => ({ outcome, n }))).toEqual(lateCounts.map(({ outcome, n }) => ({ outcome, n })));
  });

  it.each(['put back', 'moved back'] as const)('%s, what waited at the switch and was delivered since is acted on once', async (way) => {
    const { t, waiting } = await facetBroker();
    const late = await intent(t, ulid());
    await brokerOf(t).handOff([late], { mode: 'live' });
    busy.clear();
    // Settled in the facet: done, about the person, waiting and late.
    expect((await until(() => live(t), (c) => (c.delivered ?? 0) >= 4)).delivered).toBe(4);
    const asked = await scopeOf(waiting.scopeId).reads();
    if (way === 'put back') {
      const { erased, counters, since } = await brokerOf(t).shut();
      await brokerOf(t).putBack(since);
      await until(() => brokerOf(t).moveState(), (s) => s.form === 'object');
      await brokerOf(t).openAgain({ erasures: erased, counters });
      await until(() => brokerOf(t).moveState(), (s) => s.shut === null);
      // The old row is due again: its receiver asks the scope, which has settled it, and asks for no drain.
      expect(await until(() => scopeOf(waiting.scopeId).reads(), (n) => n > asked)).toBe(asked + 1);
    } else {
      await moved(t, 'object');
      // Longer than the wake a broker that opens sets itself.
      await pause(1_500);
      expect(await scopeOf(waiting.scopeId).reads()).toBe(asked);
    }
    for (const m of [waiting, late]) expect(drains.filter((s) => s === m.scopeId)).toHaveLength(1);
    // What the facet took since is known to the one that was moved back alone.
    expect((await brokerOf(t).marks(t, late.scopeId)).intent).toBe(way === 'put back' ? undefined : late.id);
  });

  it('is shut only over a facet that can be put back, and not too soon', async () => {
    const { t } = await objectBroker();
    const why = (text: string) => expect(() => brokerOf(t).shut()).rejects.toThrow(`broker move refused: ${text}`);
    await why('this broker is not a facet');
    recoveries().broken.set(nameOf(t), 'none');
    await moved(t, 'facet');
    await why('there is no recovery point of the move');
    await moved(t, 'object');
    recoveries().broken.delete(nameOf(t));
    await moved(t, 'facet');
    await why('the move that made this broker a facet is too recent');
    const { point } = await age(t);
    recoveries().broken.set(nameOf(t), 'fails');
    await why('no recovery point can be read here');
    recoveries().broken.delete(nameOf(t));
    // A way back that was given up leaves the facet, and where it can be put back to.
    await brokerOf(t).askMove('object', { ...ASKED, limit: { rows: 1, bytes: 1 } });
    expect((await until(() => brokerOf(t).moveState(), (s) => s.last?.to === 'object')).last).toMatchObject({ result: 'given up', point });
    for (const ask of [() => brokerOf(t).putBack(1), brokerOf(t).cancelShut, () => brokerOf(t).undoPutBack('x'), () => brokerOf(t).openAgain({ erasures: [], counters: [] })]) {
      await expect(async () => ask()).rejects.toThrow(/broker move refused/);
    }
    expect((await brokerOf(t).shut()).bookmark).toBe(point!.bookmark);
    // One that did go back has none.
    await brokerOf(t).cancelShut();
    await until(() => brokerOf(t).moveState(), (s) => s.shut === null);
    expect((await moved(t, 'object')).point).toBeUndefined();
    await why('this broker is not a facet');
  });

  it('waits for the call inside, stays shut across a restart, and answers again as the facet when cancelled', async () => {
    const { t, done } = await facetBroker();
    const hold = { reached: false, open: false };
    holdsAt(nameOf(t), 'handedOff').push(hold);
    const m = await intent(t, ulid());
    const inFlight = brokerOf(t).handOff([m], { mode: 'live' });
    await until(async () => hold.reached, Boolean);
    let read = false;
    const report = brokerOf(t).shut().finally(() => (read = true));
    await until(() => inside(t, (state) => state.storage.kv.get(BROKER_SHUT_KEY) !== undefined), Boolean);
    await pause(100);
    expect(read).toBe(false);
    hold.open = true;
    expect((await inFlight).acked).toEqual([m.id]);
    expect((await report).taken).toEqual([m.id]);

    await restart(t);
    await expect(() => brokerOf(t).marks(t, done.scopeId)).rejects.toThrow(shutText);
    expect(await stateOf(t)).toMatchObject({ form: 'facet', shut: { why: 'it is being put back', next: 'put back, or cancel' } });
    await expect(() => brokerOf(t).openAgain({ erasures: [], counters: [] })).rejects.toThrow(/still a facet/);
    // Asked again, it reads again.
    expect((await brokerOf(t).shut()).taken).toEqual([m.id]);
    await brokerOf(t).cancelShut();
    await until(() => brokerOf(t).moveState(), (s) => s.shut === null);
    expect((await brokerOf(t).marks(t, m.scopeId)).intent).toBe(m.id);
    busy.clear();
    expect((await until(() => live(t), (c) => (c.delivered ?? 0) >= 3)).delivered).toBeGreaterThanOrEqual(3);
  });

  it('a call that never ends does not keep it from being shut', async () => {
    const { t } = await facetBroker();
    moveTimings().set(nameOf(t), { checkMs: 1_000 });
    await restart(t);
    const hold = { reached: false, open: false };
    holdsAt(nameOf(t), 'handedOff').push(hold);
    const m = await intent(t, ulid());
    const inFlight = brokerOf(t).handOff([m], { mode: 'live' });
    await until(async () => hold.reached, Boolean);
    expect((await brokerOf(t).shut()).taken).toEqual([m.id]);
    hold.open = true;
    await inFlight;
  });

  /** By the one call the platform's class forwards, each step under the name the platform asks it by. */
  it('undone, it is the facet again, shut until cancelled, with every erasure it was given run first', async () => {
    const { t, about, erasure } = await facetBroker();
    const call = (asked: BrokerMoveCall) => brokerOf(t).moveCall(asked);
    const state = async () => brokerMoveState.parse(await call({ do: 'state' }));
    expect(await call({ do: 'scopes' })).toEqual(await brokerOf(t).scopesHeld());
    const { undo, bookmark, since } = brokerShutAnswer.parse(await call({ do: 'shut' }));
    expect(bookmark).toBe((await state()).last!.point!.bookmark);
    await call({ do: 'put-back', since });
    await until(state, (s) => s.form === 'object');
    await expect(() => call({ do: 'cancel', erasures: [] })).rejects.toThrow(/not shut to be put back/);
    await call({ do: 'undo', bookmark: undo });
    expect(await until(state, (s) => s.form === 'facet')).toMatchObject({ shut: { why: 'it is being put back', next: 'put back, or cancel' } });
    expect(await inside(t, (s) => facetText(s, t))).toContain(SECRET);
    await call({ do: 'cancel', erasures: [erasure] });
    await until(state, (s) => s.shut === null);
    expect((await brokerOf(t).marks(t, about.scopeId)).intent).toBe(about.id);
    expect(await inside(t, (s) => facetText(s, t))).not.toContain(SECRET);
    await call({ do: 'ask', to: 'object', peerCalls: false, limit: { rows: 1_000, bytes: 1_000_000 }, lastMoment: Date.now() + 90_000 });
    expect(await until(state, (s) => s.form === 'object')).toMatchObject({ last: { to: 'object', result: 'moved' } });
  });

  it('stopped while its facet was being deleted: no undo from there, and opening again finishes', async () => {
    const { t, erasure } = await facetBroker();
    const { undo, erased, since } = await brokerOf(t).shut();
    await brokerOf(t).putBack(since);
    await until(() => brokerOf(t).moveState(), (s) => s.form === 'object');
    // The object ends in the instant the facet has gone.
    await inside(t, (state) => {
      const { facets } = state;
      const gone = facets.delete.bind(facets);
      Object.defineProperty(facets, 'delete', { configurable: true, value: (name: string) => (gone(name), state.abort('door test: stopped')) });
    });
    await expect(() => brokerOf(t).openAgain({ erasures: erased, counters: [] })).rejects.toThrow(/door test: stopped/);
    expect((await stateOf(t)).shut).toMatchObject({ why: 'it is being put back', next: 'open again' });
    await expect(() => brokerOf(t).undoPutBack(undo)).rejects.toThrow(/its facet is being deleted/);
    await expect(() => brokerOf(t).putBack(since)).rejects.toThrow(/not shut to be put back/);
    await brokerOf(t).openAgain({ erasures: [...erased, erasure], counters: [] });
    expect(await until(() => brokerOf(t).moveState(), (s) => s.shut === null)).toMatchObject({ form: 'object', last: { result: 'put back' } });
    expect(await bodies(t)).not.toContain(SECRET);
  });

  /** A move into the facet, stopped. */
  async function stopped(t: string, mark: { deadline: number; pointRead?: true }): Promise<void> {
    await inside(t, async (state) => {
      state.storage.kv.put(BROKER_MOVING_KEY, { to: 'facet', asked: ASKED, askedAt: 1, stoppedAt: Date.now(), attempts: 1, attempt: 'stopped', ...mark });
      await state.storage.deleteAlarm();
      await state.storage.sync();
    });
    await restart(t);
  }

  for (const [mark, why] of [
    [{ late: -1, pointRead: true }, 'a move into the facet stopped at its switch'],
    [{ late: -601_000 }, 'a move into the facet was never ended'],
  ] as const) {
    it(`opens shut on a mark ${mark.late} ms past its deadline${'pointRead' in mark ? ', the point read' : ''}, and is opened by the one call`, async () => {
      const { t, done } = await objectBroker();
      await inside(t, (state) => void state.storage.sql.exec(`INSERT INTO sqlite_sequence (name, seq) VALUES ('broker_delivery_events', 5)`));
      await stopped(t, { deadline: Date.now() + mark.late, ...('pointRead' in mark ? { pointRead: true } : {}) });
      await expect(() => brokerOf(t).marks(t, done.scopeId)).rejects.toThrow(shutText);
      expect(await stateOf(t)).toMatchObject({ form: 'object', shut: { why, next: 'open again' } });
      await expect(() => brokerOf(t).askMove('facet', ASKED)).rejects.toThrow(BROKER_SHUT);
      await expect(() => brokerOf(t).shut()).rejects.toThrow(/broker move refused/);
      await brokerOf(t).openAgain({ erasures: [], counters: [{ name: 'broker_delivery_events', seq: 3 }] });
      expect(await until(() => brokerOf(t).moveState(), (s) => s.shut === null)).toMatchObject({ form: 'object', moving: null, last: { result: 'put back', why } });
      expect(await numbering(t)).toBe(5);
      expect((await brokerOf(t).marks(t, done.scopeId)).intent).toBe(done.id);
    });
  }

  it('woken before its deadline, a move stopped at its switch goes on, and an attempt after it leaves no note of the first', async () => {
    const { t, done } = await objectBroker();
    const hold = { reached: false, open: false, fails: 'the facet could not confirm its writes' };
    holdsAt(nameOf(t), 'finish').push(hold);
    await stopped(t, { deadline: Date.now() + 8_000, pointRead: true });
    await expect(() => brokerOf(t).marks(t, done.scopeId)).rejects.toThrow(/BrokerMoving/);
    await until(async () => hold.reached, Boolean);
    expect(await inside(t, (state) => state.storage.kv.get(BROKER_MOVING_KEY))).not.toHaveProperty('pointRead');
    hold.open = true;
    expect(await ended(t)).toMatchObject({ form: 'facet', shut: null, last: { result: 'moved', attempts: 3, point: { bookmark: expect.any(String) } } });
  });

  it('a recovery point that never comes ends the move by its deadline, with no note left', async () => {
    const { t, done } = await objectBroker();
    moveTimings().set(nameOf(t), { deadlineMs: 1_500, retryMs: 50 });
    recoveries().broken.set(nameOf(t), 'hangs');
    await restart(t);
    await brokerOf(t).askMove('facet', ASKED);
    expect(await ended(t)).toMatchObject({ form: 'object', shut: null, last: { result: 'given up', why: 'its deadline passed' } });
    expect((await brokerOf(t).marks(t, done.scopeId)).intent).toBe(done.id);
  });
});

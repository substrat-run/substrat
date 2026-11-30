/**
 * The desk's schedules are due by an event (#3540).
 *
 * Every schedule in `src/manifest.ts` declares `due: 'event'`: an operation that writes makes each
 * schedule due for the work the desk then holds, and each run makes itself due for what it left.
 * These run on the pure host with work due by event (`purgeDue: 'event'`), which runs a schedule
 * when its date has come by the host's clock — the instant a Durable Object arms its alarm for,
 * which `dueAlarmAt` reads. Every other suite here runs the host as every desk runs today, on the
 * cadence, and is what holds the behaviours themselves.
 */
import { afterAll, describe, expect, it } from 'vitest';
import { buildHost } from '../src/seed.js';
import { createKit, TICKET0, type Desk } from './desk-kit.js';

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
const at = (iso: string, ms: number) => new Date(Date.parse(iso) + ms).toISOString();

describe("the desk's schedules are due by an event (#3540)", () => {
  const kit = createKit('ticket0-due-', { purgeDue: 'event' });
  afterAll(() => kit.dispose());

  const pass = async (desk: Desk) => (await kit.host.runDueSchedules(TICKET0, desk.tenant, desk.scope)).fired;
  const alarm = (desk: Desk) => kit.host.dueAlarmAt(desk.tenant, desk.scope);
  const now = () => kit.clock.read();
  /** A fresh desk whose schedules have all run once, on their cadence, which puts them on the form. */
  const settled = async (agents: number) => {
    const desk = await kit.freshDesk({ agents });
    expect(await pass(desk)).toBeGreaterThanOrEqual(7);
    return desk;
  };

  it('a quiet desk sets no alarm; a mail and a snooze each make their schedule due, and nothing runs before', async () => {
    const desk = await settled(1);
    expect(await alarm(desk)).toBeNull();

    // A new conversation is the reaper's to close after the desk's window of silence.
    const id = await kit.mail(desk);
    const reap = at((await kit.read(desk, id)).updated_at, 30 * DAY);
    expect(await alarm(desk)).toBe(reap);

    // Answered and parked for an hour: no longer the reaper's, and the snooze timer's at its end.
    await kit.park(desk, id, HOUR);
    const until = at(now(), HOUR);
    expect(await alarm(desk)).toBe(until);
    kit.clock.set(at(until, -1));
    expect(await pass(desk)).toBe(0);
    kit.clock.set(until);
    expect(await pass(desk)).toBe(1);
    expect((await kit.read(desk, id)).state).toBe('open');

    // A date only moves earlier, so the reaper's stays: its run finds nothing to close, and leaves
    // nothing due. One quiet run, not a missed one.
    expect(await alarm(desk)).toBe(reap);
    kit.clock.set(reap);
    expect(await pass(desk)).toBe(1);
    expect((await kit.read(desk, id)).state).toBe('open');
    expect(await alarm(desk)).toBeNull();
  });

  it('switching a behaviour on makes it due: at once for work waiting, at its window for work that waits', async () => {
    const desk = await settled(1);
    const waiting = await kit.mail(desk);
    const resolved = await kit.mail(desk);
    await kit.resolve(desk, resolved);
    const resolvedAt = (await kit.read(desk, resolved)).updated_at;

    await kit.configure(desk, { autoClose: { afterDays: 2 } });
    expect(await alarm(desk)).toBe(at(resolvedAt, 2 * DAY));

    await kit.configure(desk, { roundRobin: true });
    expect(await alarm(desk)).toBe(now());
    expect(await pass(desk)).toBe(1);
    expect((await kit.read(desk, waiting)).assignee).toBe(desk.agents[0]);
    // Handed out, it is open and no longer the reaper's: auto-close's date is what is left.
    expect(await alarm(desk)).toBe(at(resolvedAt, 2 * DAY));

    kit.clock.set(at(resolvedAt, 2 * DAY));
    expect(await pass(desk)).toBe(1);
    expect((await kit.read(desk, resolved)).state).toBe('closed');
  });

  it('a service level is due a millisecond after its target, a waiting customer at the no-reply window, auto-tag at once', async () => {
    const desk = await settled(1);
    await kit.configure(desk, { sla: { firstResponseMinutes: { normal: 30 } }, noReplyNotify: { afterHours: 4 } });
    const id = await kit.mail(desk);
    const row = kit.sql(desk, (db) =>
      db.prepare('SELECT first_response_due_at AS due, no_reply_candidate_at AS waiting FROM ticket0_conversations WHERE id = ?').get(id),
    ) as { due: string; waiting: string };
    expect(await alarm(desk)).toBe(at(row.due, 1));

    // A reply at the due instant is on time, so the breach is due a millisecond after it.
    kit.clock.set(row.due);
    expect(await pass(desk)).toBe(0);
    kit.clock.set(at(row.due, 1));
    expect(await pass(desk)).toBe(1);
    expect(await alarm(desk)).toBe(at(row.waiting, 4 * HOUR));

    await kit.configure(desk, { autoTag: { rules: [{ in: 'subject', contains: 'question', tag: 'question' }] } });
    expect(await alarm(desk)).toBe(now());
    expect(await pass(desk)).toBe(1);
    expect(await kit.tags(desk, id)).toEqual(['question']);
  });

  it('a run that cannot act on its work waits one cadence, and wakes no other schedule', async () => {
    const desk = await settled(0);
    await kit.configure(desk, { roundRobin: true });
    const id = await kit.mail(desk);
    expect(await alarm(desk)).toBe(now());

    // Nobody in the ring: the run hands out nothing and leaves the conversation waiting.
    expect(await pass(desk)).toBe(1);
    expect(await alarm(desk)).toBe(at(now(), 5 * MINUTE));
    kit.clock.advance(5 * MINUTE - 1);
    expect(await pass(desk)).toBe(0);

    // Somebody joins: their profile is a write, so round-robin is due at once and hands it to them.
    const agent = await kit.hire(desk);
    expect(await alarm(desk)).toBe(now());
    expect(await pass(desk)).toBe(1);
    expect((await kit.read(desk, id)).assignee).toBe(agent);
    expect(await alarm(desk)).not.toBe(now());
  });

  it('the date written while the switch is off is the date the desk wakes for once it is on: nothing missed, nothing twice', async () => {
    const off = createKit('ticket0-due-off-');
    try {
      const desk = await off.freshDesk({ agents: 1 });
      // On the cadence, as every desk runs today: the first pass runs everything and puts it on the form.
      expect((await off.host.runDueSchedules(TICKET0, desk.tenant, desk.scope)).fired).toBeGreaterThanOrEqual(7);
      const id = await off.mail(desk);
      await off.park(desk, id, 3 * HOUR);
      const until = at(off.clock.read(), 3 * HOUR);

      // The same desk, on a host that runs due work by its date.
      const on = buildHost(off.dir, off.clock.read, undefined, { purgeDue: 'event' });
      expect(await on.dueAlarmAt(desk.tenant, desk.scope)).toBe(until);
      // Every cadence has come round, and nothing runs: nothing is due before the snooze ends.
      off.clock.set(at(until, -1));
      expect((await on.runDueSchedules(TICKET0, desk.tenant, desk.scope)).fired).toBe(0);
      off.clock.set(until);
      expect((await on.runDueSchedules(TICKET0, desk.tenant, desk.scope)).fired).toBe(1);
      expect((await on.runDueSchedules(TICKET0, desk.tenant, desk.scope)).fired).toBe(0);
      expect((await off.read(desk, id)).state).toBe('open');
      await on.close();
    } finally {
      off.dispose();
    }
  });
});

/**
 * Contract suite for schedules due by an event (#3540, K-69's second step): a schedule declared
 * `due: 'event'` is due when the work it acts on says so. The operation that creates the work writes
 * when it is due (`ctx.scheduleDue`), every run of the schedule clears that date in its own
 * transaction and writes the next one, and the scope's one alarm is armed for the earliest.
 *
 * Both adapters run it with the switch on (`purgeDue: 'event'` / `SUBSTRAT_PURGE_DUE=event`), over
 * `dueMod`. What differs is who the alarm is, as for purges (`purgeDueByEventContractSuite`): the
 * Durable Object arms a real one, which asks its sweeper's `runScopeDue`, and its pass only arms it;
 * the pure host has no alarm, and its pass runs the schedule when it is due by the host's clock. The
 * properties are the same on both:
 *
 * - until the schedule has run once under the form its cadence decides, and a write arms nothing:
 *   that run looks at all of the work, and arms the alarm for what it left;
 * - from then on an earlier date moves the alarm, a later one does not, and nothing runs early;
 * - due work is run once — the pass and the alarm never both run it — and then nothing stays armed.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import type { PrincipalId, ScopeId, TenantId } from '@substrat-run/contracts';
import { ulid, type ScheduleRunReport, type ScopeHost } from '@substrat-run/kernel';
import type { RawScopeSql } from './entity-state-suite.js';
import { DUE_SCHEDULE } from './schedule-due-module.js';

const HOUR = 3_600_000;

/** What the suite needs of an adapter. `dueMod` is registered on `host`, and the switch is on. */
export interface ScheduleDueFixture {
  host: ScopeHost;
  /** A fresh primary scope whose `owner` holds `due:write` and `due:read`, with the schedule's system grant seated. */
  freshScope(): Promise<{ tenant: TenantId; scope: ScopeId; owner: PrincipalId }>;
  raw: RawScopeSql;
  /** The instant the scope's alarm stands at for work due by event, or null when none is armed. */
  alarmAt(tenant: TenantId, scope: ScopeId): Promise<number | null>;
  /** Run the scope's alarm now, whatever instant it was armed for (and whatever hold `forgetAlarm` set). */
  fireAlarm(tenant: TenantId, scope: ScopeId): Promise<void>;
  /** The module's schedules on the scope, as this adapter's sweeper pass runs them. */
  pass(tenant: TenantId, scope: ScopeId): Promise<ScheduleRunReport>;
  /** Drop whatever the scope has armed; an adapter whose runtime fires a past alarm on its own may hold it off. */
  forgetAlarm(tenant: TenantId, scope: ScopeId): Promise<void>;
  /** The pure host's pass is its alarm; the Durable Object's pass leaves due work to the alarm. */
  passRunsDue: boolean;
  cleanup(): Promise<void>;
}

export function scheduleDueByEventContractSuite(adapterName: string, makeFixture: () => Promise<ScheduleDueFixture>): void {
  describe(`schedules due by an event (#3540): ${adapterName}`, () => {
    let f: ScheduleDueFixture;

    beforeAll(async () => {
      f = await makeFixture();
    });
    afterAll(async () => {
      await f.cleanup();
    });

    const world = async () => {
      const { tenant, scope, owner } = await f.freshScope();
      const stub = await f.host.getScope(owner, tenant, scope);
      const add = async (inMs: number) => {
        const id = ulid();
        const at = new Date(Date.now() + inMs).toISOString();
        await stub.invoke('due/add', { id, at });
        return { id, at: Date.parse(at) };
      };
      const fires = async (id: string) => ((await stub.invoke('due/fires', { id })) as { fires: number | null }).fires;
      return { tenant, scope, stub, add, fires };
    };
    /** A world whose schedule has run once under the form, with nothing yet due. */
    const established = async () => {
      const w = await world();
      expect((await f.pass(w.tenant, w.scope)).fired).toBe(1);
      expect(await f.alarmAt(w.tenant, w.scope)).toBeNull();
      return w;
    };

    it('until its first run its cadence decides and a write arms nothing; that run looks at all the work and arms for what it left', async () => {
      const w = await world();
      const a = await w.add(HOUR);
      expect(await f.alarmAt(w.tenant, w.scope)).toBeNull();
      const pass = await f.pass(w.tenant, w.scope);
      expect([pass.fired, pass.failed]).toEqual([1, 0]);
      expect(await w.fires(a.id)).toBe(0);
      expect(await f.alarmAt(w.tenant, w.scope)).toBe(a.at);
    });

    it('once on the form, an earlier date moves the alarm, a later one does not, and nothing runs before its date', async () => {
      const w = await established();
      const a = await w.add(HOUR);
      expect(await f.alarmAt(w.tenant, w.scope)).toBe(a.at);
      await w.add(2 * HOUR);
      expect(await f.alarmAt(w.tenant, w.scope)).toBe(a.at);
      const c = await w.add(HOUR / 2);
      expect(await f.alarmAt(w.tenant, w.scope)).toBe(c.at);

      expect((await f.pass(w.tenant, w.scope)).fired).toBe(0);
      await f.fireAlarm(w.tenant, w.scope);
      expect(await w.fires(c.id)).toBe(0);
      expect(await f.alarmAt(w.tenant, w.scope)).toBe(c.at);
    });

    it('due work is run once, never by both the pass and the alarm, and then nothing stays armed', async () => {
      const w = await established();
      const x = await w.add(HOUR);
      // Its date has come, the reminder's and the schedule's, and so has its cadence since the last
      // run: an hour later leaves them so, and both runners would run it if either did not defer.
      const past = new Date(Date.now() - 1_000).toISOString();
      const lastRun = new Date(Date.now() - 2 * HOUR).toISOString();
      await f.raw(w.tenant, w.scope, 'UPDATE due_reminders SET at = ? WHERE id = ?', [past, x.id]);
      await f.raw(w.tenant, w.scope, `UPDATE _substrat_schedule_state SET due_at = ?, last_run_at = ? WHERE kind = 'schedule' AND schedule_op = ?`, [
        past,
        lastRun,
        DUE_SCHEDULE,
      ]);
      await f.forgetAlarm(w.tenant, w.scope);

      const pass = await f.pass(w.tenant, w.scope);
      expect(pass.failed).toBe(0);
      if (!f.passRunsDue) {
        // The pass ran nothing, and armed the alarm (`forgetAlarm` may hold when it would fire).
        expect(pass.fired).toBe(0);
        expect(await w.fires(x.id)).toBe(0);
        expect(await f.alarmAt(w.tenant, w.scope)).not.toBeNull();
      }
      await f.fireAlarm(w.tenant, w.scope);
      expect(await w.fires(x.id)).toBe(1);
      // Both again: nothing is left to run, nothing fails, and nothing stays armed.
      expect((await f.pass(w.tenant, w.scope)).failed).toBe(0);
      await f.fireAlarm(w.tenant, w.scope);
      expect(await w.fires(x.id)).toBe(1);
      expect(await f.alarmAt(w.tenant, w.scope)).toBeNull();
    });
  });
}

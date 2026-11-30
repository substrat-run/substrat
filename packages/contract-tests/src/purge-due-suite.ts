/**
 * Contract suite for purges due by event (#3540, K-69's first step): a derived purge schedule of
 * `trash: { purgeAfterDays }` is made due by the trashed row itself, and the scope arms its one alarm
 * for its earliest due row, rather than a pass finding it on a cadence.
 *
 * Both adapters run it with the switch on. What differs between them is who the alarm is, so the
 * fixture says it: the Durable Object arms a real alarm, which asks the deployment's scope sweeper to
 * run the scope's purges, while the pass only re-arms it; the pure host has no alarm, and its pass is
 * the one runner, due by the host's clock (`purgeAlarmAt`). The properties are the same on both:
 *
 * - a bin arms the alarm for its oldest row's own due date, and an empty bin arms nothing;
 * - nothing is purged before it is due;
 * - a restore cancels the due row, and the alarm then runs nothing;
 * - a row binned before the switch (or an alarm lost) is armed by the pass, the safety net, and
 *   purged once — the pass and the alarm never both run it.
 *
 * With the switch off, everything is as `entityTrashContractSuite` holds it.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import type { PrincipalId, ScopeId, TenantId } from '@substrat-run/contracts';
import { ulid, type ScheduleRunReport, type ScopeHost } from '@substrat-run/kernel';
import type { RawScopeSql } from './entity-state-suite.js';
import { TBOX_PURGE_DAYS } from './entity-trash-module.js';

const DAY = 86_400_000;

/** What the suite needs of an adapter. `trashMod` is registered on `host`, and the switch is on. */
export interface PurgeDueFixture {
  host: ScopeHost;
  /** A fresh primary scope whose `owner` holds every `box:*` key, with the module's system grant seated. */
  freshScope(): Promise<{ tenant: TenantId; scope: ScopeId; owner: PrincipalId }>;
  raw: RawScopeSql;
  /** The instant the scope's purge alarm stands at, or null when none is armed. */
  alarmAt(tenant: TenantId, scope: ScopeId): Promise<number | null>;
  /** Run the scope's alarm now, whatever instant it was armed for (and whatever hold `forgetAlarm` set). */
  fireAlarm(tenant: TenantId, scope: ScopeId): Promise<void>;
  /** The module's schedules on the scope, as this adapter's sweeper pass runs them. */
  pass(tenant: TenantId, scope: ScopeId): Promise<ScheduleRunReport>;
  /**
   * Drop whatever the scope has armed, as a bin filled before the switch was turned on had nothing.
   * An adapter whose runtime fires an alarm armed in the past on its own may also hold it off, so
   * the next arm is the test's to fire (`fireAlarm`), never the runtime's.
   */
  forgetAlarm(tenant: TenantId, scope: ScopeId): Promise<void>;
  /** The pure host's pass is its alarm; the Durable Object's pass leaves a purge to the alarm. */
  passRunsPurges: boolean;
  cleanup(): Promise<void>;
}

export function purgeDueByEventContractSuite(adapterName: string, makeFixture: () => Promise<PurgeDueFixture>): void {
  describe(`purges due by event (#3540): ${adapterName}`, () => {
    let f: PurgeDueFixture;

    beforeAll(async () => {
      f = await makeFixture();
    });
    afterAll(async () => {
      await f.cleanup();
    });

    const world = async () => {
      const { tenant, scope, owner } = await f.freshScope();
      const stub = await f.host.getScope(owner, tenant, scope);
      const exists = async (boxId: string) => ((await stub.invoke('trash/box-exists', { boxId })) as { exists: boolean }).exists;
      const binned = async () => {
        const id = ulid();
        await stub.invoke('trash/add-box', { id, name: `box ${id}` });
        const before = Date.now();
        await stub.invoke('trash/trash-box', { boxId: id });
        return { id, before, after: Date.now() };
      };
      /** Move a binned row's trash instant past its horizon, the way a row that sat in the bin looks. */
      const overdue = async (id: string) => {
        const at = new Date(Date.now() - (TBOX_PURGE_DAYS + 1) * DAY).toISOString();
        await f.raw(tenant, scope, `INSERT INTO _substrat_state_moves (entity_type, entity_id) VALUES ('tbox', ?)`, [id]);
        await f.raw(tenant, scope, `UPDATE trash_boxes SET _substrat_trashed_at = ? WHERE id = ?`, [at, id]);
        await f.raw(tenant, scope, `DELETE FROM _substrat_state_moves WHERE entity_type = 'tbox' AND entity_id = ?`, [id]);
      };
      return { tenant, scope, stub, exists, binned, overdue };
    };

    it('a bin arms the alarm for its oldest row’s own due date, an empty bin arms nothing, and nothing is purged early', async () => {
      const w = await world();
      expect(await f.alarmAt(w.tenant, w.scope)).toBeNull();
      const id = ulid();
      await w.stub.invoke('trash/add-box', { id, name: 'kept' });
      expect(await f.alarmAt(w.tenant, w.scope)).toBeNull();

      const first = await w.binned();
      const at = await f.alarmAt(w.tenant, w.scope);
      expect(at).toBeGreaterThanOrEqual(first.before + TBOX_PURGE_DAYS * DAY - 1_000);
      expect(at).toBeLessThanOrEqual(first.after + TBOX_PURGE_DAYS * DAY + 1_000);
      // A later row does not move it: the oldest is what is due first.
      await w.binned();
      expect(await f.alarmAt(w.tenant, w.scope)).toBe(at);

      // Neither runner purges what is not yet due, and the alarm stays where the row puts it.
      await f.pass(w.tenant, w.scope);
      await f.fireAlarm(w.tenant, w.scope);
      expect(await w.exists(first.id)).toBe(true);
      expect(await f.alarmAt(w.tenant, w.scope)).toBe(at);
    });

    it('a restore cancels the due row: the alarm finds nothing due, purges nothing, and leaves nothing armed', async () => {
      const w = await world();
      const { id } = await w.binned();
      await w.overdue(id);
      await w.stub.invoke('trash/restore-box', { boxId: id });
      await f.fireAlarm(w.tenant, w.scope);
      expect(await w.exists(id)).toBe(true);
      expect(await f.alarmAt(w.tenant, w.scope)).toBeNull();
    });

    it('a row binned before the switch is armed by the pass and purged once, never by both', async () => {
      const w = await world();
      const { id } = await w.binned();
      await w.overdue(id);
      await f.forgetAlarm(w.tenant, w.scope);

      const pass = await f.pass(w.tenant, w.scope);
      expect(pass.failed).toBe(0);
      if (!f.passRunsPurges) {
        // The pass ran nothing, and armed the alarm (`forgetAlarm` may hold when it would fire).
        expect(pass.fired).toBe(0);
        expect(await w.exists(id)).toBe(true);
        expect(await f.alarmAt(w.tenant, w.scope)).not.toBeNull();
      }
      await f.fireAlarm(w.tenant, w.scope);
      expect(await w.exists(id)).toBe(false);
      // Both again: nothing is left to run, nothing fails, and nothing stays armed.
      expect((await f.pass(w.tenant, w.scope)).failed).toBe(0);
      await f.fireAlarm(w.tenant, w.scope);
      expect(await f.alarmAt(w.tenant, w.scope)).toBeNull();
    });
  });
}

import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { moduleId, platformActorId, principalId, scopeId, tenantId, type ScopeId } from '@substrat-run/contracts';
import { ulid, type ScopeHost } from '@substrat-run/kernel';
import type { ScopeHostFixture } from './scope-host-suite.js';
import { scheduleMod } from './modules.js';

const SCHED_MODULE = moduleId.parse('@test/sched');

/** What the suite asks of the adapter's host: how long a run's claim lasts before it lapses. */
export interface ScheduleOverlapOptions {
  scheduleClaimMs?: number;
}

/**
 * Callers that overlap on one scope run a due schedule once, not once each. A schedule's last run
 * is recorded only after the run (at least once: a run lost midway is run again), so without
 * anything holding the callers apart every one of them read "no last run" and ran it. Each adapter
 * holds a claim per schedule for the run's length, in memory where all its callers meet, and reads
 * the last run again under it. The claim lapses, so a run that hangs or a caller that goes away
 * does not hold the schedule for good.
 */
export function scheduleOverlapContractSuite(
  adapterName: string,
  makeFixture: (options: ScheduleOverlapOptions) => Promise<ScopeHostFixture>,
  /** Hold the next call at its system door, before it runs anything, until `hold` settles. */
  holdAtSystemDoor: (host: ScopeHost, hold: () => Promise<void>) => () => void,
): void {
  describe(`overlapping schedule runs: ${adapterName}`, () => {
    const CLAIM_MS = 200;
    let fixture: ScopeHostFixture;
    let host: ScopeHost;
    const t = tenantId.parse(ulid());
    const reader = principalId.parse(ulid());
    const staff = platformActorId.parse(ulid());

    const freshScope = async (): Promise<ScopeId> => {
      const s = scopeId.parse(ulid());
      await host.provisionScope(staff, { tenantId: t, scopeId: s, vertical: 'sched-vertical' });
      await host.admin.activateScope(staff, t, s);
      return s;
    };
    const ticks = async (s: ScopeId) => (await host.getScope(reader, t, s)).invoke('sched/count');

    beforeAll(async () => {
      fixture = await makeFixture({ scheduleClaimMs: CLAIM_MS });
      host = fixture.host;
      host.registerModule(scheduleMod);
      await host.admin.createTenant(staff, { id: t, slug: `overlap-${t.toLowerCase()}`, name: 'Overlap' });
      await host.admin.grantEntitlement(staff, t, 'sched');
    });

    afterAll(async () => {
      await fixture.cleanup();
    });

    it('three callers at once run each due schedule once, and the others are told it is under way', async () => {
      const s = await freshScope();
      const reports = await Promise.all([1, 2, 3].map(() => host.runDueSchedules(SCHED_MODULE, t, s)));
      // Two schedules (`sched/tick` and `freshness:sched.ticked`), each run by exactly one caller.
      expect(reports.reduce((n, r) => n + r.fired, 0)).toBe(2);
      expect(reports.reduce((n, r) => n + r.failed, 0)).toBe(0);
      expect(reports.reduce((n, r) => n + r.skipped, 0)).toBe(4);
      expect(await ticks(s)).toBe(1);
      // The run was recorded, so a later caller finds it inside its cadence.
      expect((await host.runDueSchedules(SCHED_MODULE, t, s)).fired).toBe(0);
    });

    it('a claim whose run hangs lapses, and the next caller runs the schedule', async () => {
      const s = await freshScope();
      let release!: () => void;
      const restore = holdAtSystemDoor(host, () => new Promise<void>((resolve) => (release = resolve)));
      try {
        const hung = host.runDueSchedules(SCHED_MODULE, t, s);
        // While the hung run holds its claim, the schedule is under way and nothing else runs it.
        await new Promise((r) => setTimeout(r, CLAIM_MS / 4));
        expect((await host.runDueSchedules(SCHED_MODULE, t, s)).fired).toBe(1);
        expect(await ticks(s)).toBe(0);
        // Past the claim's length, a caller takes the schedule over: the hung run no longer holds it.
        await new Promise((r) => setTimeout(r, CLAIM_MS * 1.5));
        expect((await host.runDueSchedules(SCHED_MODULE, t, s)).fired).toBe(1);
        expect(await ticks(s)).toBe(1);
        release();
        await hung;
      } finally {
        restore();
      }
    });
  });
}

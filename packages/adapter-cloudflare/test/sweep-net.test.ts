import { env, runInDurableObject } from 'cloudflare:test';
import { beforeEach, describe, expect, it } from 'vitest';
import { scopeId, tenantId, type ScopeId } from '@substrat-run/contracts';
import { ulid } from '@substrat-run/kernel';
import { SWEEP_NET_PREFIX, netVisitAt, type ScopeSweepOutcome, type ScopeSweepReport, type SweepNetMark } from '../src/scope-sweeper-do.js';
import { SWEEP_NET_TEST_INTERVAL_MS, sweepNetTest, type SweepNetAnswer } from './worker.js';

/**
 * K-69: the sweeper's net (`SUBSTRAT_SWEEP_NET`). Where a visit proves that the scope's own alarm holds
 * every kind of its work, the sweeper's pass leaves the scope alone until its net is due, instead of
 * visiting it every interval only to re-arm that alarm. Over a fake host (`NetSweeperDO`, test/worker.ts)
 * whose answers each test sets per scope; cadence-due.test.ts runs it over real scopes whose alarm is
 * lost, late and repeated.
 */
interface NetSweeper {
  noteScope(tenantId: string, scopeId: string): Promise<{ scopes: number }>;
  forgetScope(scopeId: string): Promise<{ scopes: number }>;
  sweepNow(): Promise<ScopeSweepOutcome>;
}
const tenant = tenantId.parse(ulid());
/** A sweeper of its own for each test, so no roster is shared. */
const sweeperOf = () => env.NET_SWEEPER.get(env.NET_SWEEPER.idFromName(ulid())) as unknown as DurableObjectStub & NetSweeper;
const reportOf = async (sweeper: NetSweeper): Promise<ScopeSweepReport> => {
  const outcome = await sweeper.sweepNow();
  if ('error' in outcome) throw new Error(`pass sank whole: ${outcome.error}`);
  return outcome;
};
const markOf = (sweeper: DurableObjectStub, s: ScopeId) =>
  runInDurableObject(sweeper, (_i, state) => state.storage.get<SweepNetMark>(`${SWEEP_NET_PREFIX}${s}`));
/** The net come due: the mark moved into the past, as `netIntervalMs` passing would. */
const netDue = (sweeper: DurableObjectStub, s: ScopeId) =>
  runInDurableObject(sweeper, async (_i, state) => {
    const mark = (await state.storage.get<SweepNetMark>(`${SWEEP_NET_PREFIX}${s}`))!;
    await state.storage.put(`${SWEEP_NET_PREFIX}${s}`, { ...mark, at: Date.now() - 1 } satisfies SweepNetMark);
  });
const noted = async (sweeper: NetSweeper, answer?: SweepNetAnswer): Promise<ScopeId> => {
  const s = scopeId.parse(ulid());
  if (answer) sweepNetTest().answers[s] = answer;
  await sweeper.noteScope(tenant, s);
  return s;
};
const visits = (s: ScopeId) => sweepNetTest().visits[s] ?? 0;
const drained = { attempted: 0, delivered: 0, retrying: 0, deadLettered: 0 };

beforeEach(() => {
  Object.assign(sweepNetTest(), { mode: 'on', switches: { firstDue: 'alarm', cadence: 'alarm', purge: 'event' }, version: null, answers: {}, visits: {} });
});

describe('the sweeper’s net (K-69, SUBSTRAT_SWEEP_NET)', () => {
  it('off by default: every pass visits every scope, and nothing is marked', async () => {
    sweepNetTest().mode = undefined;
    const sweeper = sweeperOf();
    const s = await noted(sweeper);
    const report = await reportOf(sweeper);
    await reportOf(sweeper);
    expect(visits(s)).toBe(2);
    expect(report.net).toBeUndefined();
    expect(await markOf(sweeper, s)).toBeUndefined();
  });

  it('on: a scope whose alarm holds all its work is left until its net is due, then visited (a lost alarm is re-armed)', async () => {
    const sweeper = sweeperOf();
    const s = await noted(sweeper);
    const before = Date.now();
    expect((await reportOf(sweeper)).net).toMatchObject({ mode: 'on', skipped: 0, proven: 1 });
    const mark = (await markOf(sweeper, s))!;
    expect(mark.at).toBeGreaterThanOrEqual(before + SWEEP_NET_TEST_INTERVAL_MS);
    expect(mark.at).toBeLessThanOrEqual(Date.now() + SWEEP_NET_TEST_INTERVAL_MS);

    expect((await reportOf(sweeper)).net).toMatchObject({ skipped: 1, proven: 0 });
    expect(visits(s)).toBe(1);

    // The net comes due with nothing overdue: visited, marked again.
    await netDue(sweeper, s);
    expect((await reportOf(sweeper)).net).toMatchObject({ skipped: 0, proven: 1, overdue: 0 });
    expect(visits(s)).toBe(2);

    // The alarm was lost: the net's visit finds work overdue and re-arms it. That is said, the mark goes,
    // and the next pass visits the scope again.
    await netDue(sweeper, s);
    sweepNetTest().answers[s] = { drain: { ...drained, alarmOwned: true, overdue: 1 } };
    expect((await reportOf(sweeper)).net).toMatchObject({ skipped: 0, proven: 0, overdue: 1, overdueScopes: [s] });
    expect(await markOf(sweeper, s)).toBeUndefined();
    await reportOf(sweeper);
    expect(visits(s)).toBe(4);
  });

  it('a visit that does not prove it keeps the scope on every pass', async () => {
    const sweeper = sweeperOf();
    const cases: Record<string, SweepNetAnswer> = {
      'first attempts are the pass’s': { drain: drained },
      'the pass made an attempt': { drain: { ...drained, attempted: 1, delivered: 1, alarmOwned: true } },
      'a schedule fired': { schedules: { fired: 1, skipped: 0, failed: 0, errors: [] } },
      'a skip the alarm does not hold (not due by its cadence)': { schedules: { fired: 0, skipped: 1, failed: 0, errors: [] } },
      'a module switched off': { schedules: { fired: 0, skipped: 1, failed: 0, errors: [], byAlarm: 1, switchedOff: true } },
      'freshness judged by the pass': { freshness: { checks: [] } },
      'the lifecycle holds it': { held: true },
      'a schedule call throws': { throws: 'schedules' },
      'a freshness check throws': { throws: 'freshness' },
      'a schedule found overdue (its alarm lost)': { schedules: { fired: 0, skipped: 1, failed: 0, errors: [], byAlarm: 1, overdue: 1 } },
      'freshness found overdue': { freshness: { checks: [], byAlarm: true, overdue: true } },
    };
    const scopes = await Promise.all(Object.values(cases).map((answer) => noted(sweeper, answer)));
    // In the same passes, a scope that proves it: another scope's error is not its own.
    const clean = await noted(sweeper);
    expect((await reportOf(sweeper)).net).toMatchObject({ skipped: 0, proven: 1 });
    expect((await reportOf(sweeper)).net).toMatchObject({ skipped: 1, proven: 0 });
    expect(await markOf(sweeper, clean)).toBeDefined();
    for (const [i, name] of Object.keys(cases).entries()) {
      expect({ name, visits: visits(scopes[i]!), mark: await markOf(sweeper, scopes[i]!) }).toEqual({ name, visits: 2, mark: undefined });
    }
  });

  it('a provision or reconcile, a new version, and a scope that stops proving it each bring the scope back; a forget drops the mark', async () => {
    const sweeper = sweeperOf();
    const s = await noted(sweeper);
    await reportOf(sweeper);
    // A reconcile notes the scope again: the next pass visits it.
    await sweeper.noteScope(tenant, s);
    expect(await markOf(sweeper, s)).toBeUndefined();
    await reportOf(sweeper);
    expect(visits(s)).toBe(2);
    // A deploy of other code: the mark was proven by the old one.
    sweepNetTest().version = 'v2';
    await reportOf(sweeper);
    expect(visits(s)).toBe(3);
    expect(await markOf(sweeper, s)).toMatchObject({ version: 'v2' });
    // A switch the proof rests on turned back with no new version: the mark no longer holds.
    sweepNetTest().switches.firstDue = undefined;
    sweepNetTest().answers[s] = { drain: drained };
    await reportOf(sweeper);
    expect(visits(s)).toBe(4);
    expect(await markOf(sweeper, s)).toBeUndefined();
    sweepNetTest().switches.firstDue = 'alarm';
    sweepNetTest().answers[s] = {};
    await reportOf(sweeper);
    expect(visits(s)).toBe(5);
    // A held scope proves nothing: its mark goes.
    await netDue(sweeper, s);
    sweepNetTest().answers[s] = { held: true };
    await reportOf(sweeper);
    expect(visits(s)).toBe(6);
    expect(await markOf(sweeper, s)).toBeUndefined();
    sweepNetTest().answers[s] = {};
    await reportOf(sweeper);
    expect(visits(s)).toBe(7);
    // Its net comes due and the scope no longer proves it: the mark goes, and every pass visits it.
    sweepNetTest().answers[s] = { drain: drained };
    await netDue(sweeper, s);
    await reportOf(sweeper);
    await reportOf(sweeper);
    expect(visits(s)).toBe(9);
    expect(await markOf(sweeper, s)).toBeUndefined();

    sweepNetTest().answers[s] = {};
    await reportOf(sweeper);
    expect(await markOf(sweeper, s)).toBeDefined();
    await sweeper.forgetScope(s);
    expect(await markOf(sweeper, s)).toBeUndefined();
  });

  it('compare: every pass still visits every scope, and counts the visits the net would leave that did work or found an alarm lost', async () => {
    sweepNetTest().mode = 'compare';
    const sweeper = sweeperOf();
    const quiet = await noted(sweeper);
    const busy = await noted(sweeper);
    const lapsed = await noted(sweeper);
    expect((await reportOf(sweeper)).net).toEqual({ mode: 'compare', skipped: 0, proven: 3, overdue: 0, wouldSkip: 0, missed: 0 });
    // The net would leave all three now. One has work the pass makes, and one has work its alarm lost and
    // the visit re-armed: both are what `on` would have left waiting.
    sweepNetTest().answers[busy] = { drain: { ...drained, attempted: 1, delivered: 1 } };
    sweepNetTest().answers[lapsed] = { drain: { ...drained, alarmOwned: true, overdue: 1 } };
    const report = await reportOf(sweeper);
    // Visits run concurrently, so the names come in the order they finished.
    const { missedScopes, ...counts } = report.net!;
    expect(counts).toEqual({ mode: 'compare', skipped: 0, proven: 0, overdue: 1, overdueScopes: [lapsed], wouldSkip: 3, missed: 2 });
    expect([...missedScopes!].sort()).toEqual([busy, lapsed].sort());
    expect([visits(quiet), visits(busy), visits(lapsed)]).toEqual([2, 2, 2]);
    // The marks are kept as `on` keeps them, so the comparison is with the net's own schedule.
    expect(await markOf(sweeper, busy)).toBeDefined();
  });

  it('a net that spans a pulse window is due at the start of one, so the dashboard still hears from the scope', () => {
    const tenMinutes = 10 * 60_000;
    const now = Date.UTC(2026, 11, 26, 12, 4, 30);
    expect(netVisitAt(now, 20 * 60_000)).toBe(Date.UTC(2026, 11, 26, 12, 20));
    expect(netVisitAt(now, 20 * 60_000) % tenMinutes).toBe(0);
    // Shorter than the pulse period, it is not aligned.
    expect(netVisitAt(now, 60_000)).toBe(now + 60_000);
  });
});

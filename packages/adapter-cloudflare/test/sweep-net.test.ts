import { env, runDurableObjectAlarm, runInDurableObject } from 'cloudflare:test';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { SCOPE_DUE_HOST_KEY, scopeId, sweepRunsPayload, tenantId, type ScopeId } from '@substrat-run/contracts';
import { EXECUTOR_FIRST_DUE_BINDING as KERNEL_FIRST_DUE_BINDING, EXECUTOR_FIRST_DUE_BY_ALARM as KERNEL_FIRST_DUE_BY_ALARM, SWEEP_NET_BINDING as KERNEL_SWEEP_NET_BINDING, SWEEP_NET_MODES, ulid, type ScheduleRunReport } from '@substrat-run/kernel';
import { STANDING_ALARM_STALE_MS } from '@substrat-run/kernel/alarm';
import { EXECUTOR_FIRST_DUE_BINDING, EXECUTOR_FIRST_DUE_BY_ALARM } from '../src/scope-do.js';
import { SWEEPER_RETIRED, sweeperRetired } from '../src/scope-self-visit.js';
import { SWEEP_NET_BINDING, SWEEP_NET_INTERVAL_MS, SWEEP_SLEEP_KEY, SWEEP_NET_OPERATION, SWEEP_NET_PREFIX, SWEEP_NET_ROWS_PER_PASS, SWEEPER_RETIRED_KEY, netMarkAt, netVisitAt, netSwitchesOf, schedulePulseDue, sweepNetOf, sweepSleepUnderOf, type ScopeSweepOutcome, type ScopeSweepReport, type SweepNetMark } from '../src/scope-sweeper-do.js';
import { sweepReportCarriesPulses } from '../src/host.js';
import { SLEEP_NET_TEST_GAP_MS, SWEEP_NET_TEST_INTERVAL_MS, sweepNetTest, type SweepNetAnswer } from './worker.js';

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
/** The net's own rows among what a scope's visits reported to its sweep record. */
const netRows = (s: ScopeId) => (sweepNetTest().reported?.[s] ?? []).filter((e) => e.kind === 'schedule' && e.operation === SWEEP_NET_OPERATION);
const drained = { attempted: 0, delivered: 0, retrying: 0, deadLettered: 0 };

beforeEach(() => {
  Object.assign(sweepNetTest(), { mode: 'on', switches: { firstDue: 'alarm', cadence: 'alarm', purge: 'event' }, version: null, answers: {}, visits: {}, pulse: true, reported: {}, pulseReports: [], scriptPulse: true, carries: true, refuse: 0, perReport: 1000, attempts: [], onPassThrows: false });
});

describe('the sweeper’s net (K-69, SUBSTRAT_SWEEP_NET)', () => {
  it('reads the names and values the uploader binds, as the kernel names them', () => {
    expect([SWEEP_NET_BINDING, EXECUTOR_FIRST_DUE_BINDING, EXECUTOR_FIRST_DUE_BY_ALARM]).toEqual([KERNEL_SWEEP_NET_BINDING, KERNEL_FIRST_DUE_BINDING, KERNEL_FIRST_DUE_BY_ALARM]);
    expect(SWEEP_NET_MODES).toEqual(['compare', 'on', SWEEPER_RETIRED]);
    for (const mode of ['compare', 'on']) expect(sweepNetOf({ [KERNEL_SWEEP_NET_BINDING]: mode })).toBe(mode);
  });

  it('the scopes of a script with nothing due are reported idle in ONE report a window, naming each, not one report per scope', async () => {
    sweepNetTest().mode = undefined;
    const sweeper = sweeperOf();
    const idle = [await noted(sweeper), await noted(sweeper), await noted(sweeper)];
    await reportOf(sweeper);
    await reportOf(sweeper);
    await reportOf(sweeper);
    const sent = sweepNetTest().pulseReports!;
    // One report for the window (two when the passes straddle a ten-minute edge), carried by one scope's queue.
    expect(sent.length).toBeGreaterThanOrEqual(1);
    expect(sent.length).toBeLessThanOrEqual(2);
    expect(sent[0]!.pulses.map((p) => p.scopeId).sort()).toEqual([...idle].sort());
    const entriesSent = Object.values(sweepNetTest().reported ?? {}).flat().filter((e) => e.kind === 'schedule');
    expect(entriesSent.length, 'the carrier’s own entry and nothing for the other scopes').toBe(sent.length);
    // Held in storage, so an object evicted between two passes does not send the window's report again.
    const held = await runInDurableObject(sweeper, (_i, state) => state.storage.list<string[]>({ prefix: 'script-pulse:' }));
    expect([...held.values()].flat().sort()).toEqual([...idle].sort());
  });

  it('a carrier whose room is full is passed over for the next idle scope, so the window is not lost', async () => {
    sweepNetTest().mode = undefined;
    sweepNetTest().refuse = 2;
    const sweeper = sweeperOf();
    const idle = [await noted(sweeper), await noted(sweeper), await noted(sweeper)];
    await reportOf(sweeper);
    const { attempts, pulseReports } = sweepNetTest();
    expect(new Set(attempts).size, 'each refusal went to another scope').toBe(3);
    expect(pulseReports!.length).toBeGreaterThanOrEqual(1);
    expect(pulseReports![0]!.pulses.map((p) => p.scopeId).sort()).toEqual([...idle].sort());
    expect(pulseReports![0]!.carrier).toBe(attempts![2]);
  });

  it('a scope the pass reaches later in the window is named then, and one already named is not named again', async () => {
    sweepNetTest().mode = undefined;
    const sweeper = sweeperOf();
    const first = await noted(sweeper);
    await reportOf(sweeper);
    const later = await noted(sweeper);
    await reportOf(sweeper);
    await reportOf(sweeper);
    const sent = sweepNetTest().pulseReports!.flatMap((r) => r.pulses.map((p) => p.scopeId));
    // Within one window (two when the passes straddle a ten-minute edge, which names each scope once per window).
    expect(sent).toContain(first);
    expect(sent).toContain(later);
    expect(sent.filter((id) => id === first).length).toBeLessThanOrEqual(2);
  });

  it('when no idle scope takes the report, the pass says so and sends nothing, and the next pass tries again', async () => {
    sweepNetTest().mode = undefined;
    sweepNetTest().refuse = 3;
    const sweeper = sweeperOf();
    await noted(sweeper); await noted(sweeper); await noted(sweeper);
    const first = await reportOf(sweeper);
    expect(sweepNetTest().pulseReports).toEqual([]);
    expect(first.errors).toContainEqual(expect.objectContaining({ id: 'script-pulse', error: expect.stringContaining('no idle scope took report 1 of 1') }));
    await reportOf(sweeper);
    expect(sweepNetTest().pulseReports!.length).toBe(1);
  });

  it('a script with more idle scopes than one report names sends several, each in a different carrier’s queue', async () => {
    sweepNetTest().mode = undefined;
    sweepNetTest().perReport = 2;
    const sweeper = sweeperOf();
    const idle = [await noted(sweeper), await noted(sweeper), await noted(sweeper), await noted(sweeper), await noted(sweeper)];
    await reportOf(sweeper);
    const sent = sweepNetTest().pulseReports!;
    expect(sent.map((r) => r.pulses.length).sort()).toEqual([1, 2, 2]);
    expect(sent.flatMap((r) => r.pulses.map((p) => p.scopeId)).sort()).toEqual([...idle].sort());
    expect(new Set(sent.map((r) => r.carrier)).size).toBe(3);
  });

  it.each([
    ['the sweeper does not ask for the list (scriptPulse off)', { scriptPulse: false }],
    ['the host’s report would strip the list, as an adapter from before it does (no marker)', { carries: false }],
  ])('where %s, each idle scope reports its own pulse, as before', async (_why, off) => {
    sweepNetTest().mode = undefined;
    Object.assign(sweepNetTest(), off);
    const sweeper = sweeperOf();
    const idle = [await noted(sweeper), await noted(sweeper)];
    await reportOf(sweeper);
    expect(sweepNetTest().pulseReports).toEqual([]);
    for (const s of idle) expect(sweepNetTest().reported?.[s]).toMatchObject([{ kind: 'schedule', outcome: 'skipped' }]);
  });

  describe('a scope whose pass ran schedules that all went ok and did nothing', () => {
    const run = (outcome: 'ok' | 'failed', operation = 'net/x') => ({ operation, outcome }) as NonNullable<ScheduleRunReport['runs']>[number];
    const report = (runs: NonNullable<ScheduleRunReport['runs']>, idleRuns: number[]): ScheduleRunReport => ({
      fired: runs.filter((r) => r.outcome === 'ok').length,
      skipped: 0,
      failed: runs.filter((r) => r.outcome === 'failed').length,
      errors: runs.filter((r) => r.outcome === 'failed').map((r) => ({ operation: r.operation, error: 'down' })),
      runs,
      idleRuns,
    });
    const named = () => sweepNetTest().pulseReports!.flatMap((r) => r.pulses.map((p) => p.scopeId));

    it('is named in the script’s pulse, since the scope holds those runs back and they say nothing of its liveness', async () => {
      sweepNetTest().mode = undefined;
      const sweeper = sweeperOf();
      const s = await noted(sweeper, { schedules: report([run('ok')], [0]) });
      await reportOf(sweeper);
      expect(named()).toEqual([s]);
      expect(sweepNetTest().pulseReports![0]!.pulses).toEqual([{ scopeId: s, operation: 'net/x' }]);
    });

    it.each([
      ['a run that did something', report([run('ok')], [])],
      ['a failed run', report([run('failed')], [])],
      ['an idle run beside one that did something', report([run('ok', 'net/x'), run('ok', 'net/y')], [0])],
      ['an idle run beside a failed one', report([run('ok', 'net/x'), run('failed', 'net/y')], [0])],
    ])('is not pulsed for %s: that row is filed at once and carries the liveness', async (_why, answer) => {
      sweepNetTest().mode = undefined;
      const sweeper = sweeperOf();
      const s = await noted(sweeper, { schedules: answer });
      await reportOf(sweeper);
      expect(named()).toEqual([]);
      expect(sweepNetTest().reported?.[s]?.length).toBeGreaterThan(0);
    });

    it('says in the report it files for the scope that its sweeper pulses idle-only passes, so the scope may hold for the long window', async () => {
      sweepNetTest().mode = undefined;
      sweepNetTest().idlePulseWords = [];
      const sweeper = sweeperOf();
      await noted(sweeper, { schedules: report([run('ok')], [0]) });
      await reportOf(sweeper);
      expect(sweepNetTest().idlePulseWords).toEqual([true]);
    });

    it('is not named where the pass is outside the pulse window', async () => {
      sweepNetTest().mode = undefined;
      sweepNetTest().pulse = false;
      const sweeper = sweeperOf();
      await noted(sweeper, { schedules: report([run('ok')], [0]) });
      await reportOf(sweeper);
      expect(named()).toEqual([]);
    });
  });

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

  it('a mark further ahead than one interval does not hold, as after the clock stepped back: the scope is visited and marked again within the interval', async () => {
    const sweeper = sweeperOf();
    const s = await noted(sweeper);
    expect((await reportOf(sweeper)).net).toMatchObject({ proven: 1 });
    // The clock that wrote the mark was a day ahead of the one reading it now.
    await runInDurableObject(sweeper, async (_i, state) => {
      const mark = (await state.storage.get<SweepNetMark>(`${SWEEP_NET_PREFIX}${s}`))!;
      await state.storage.put(`${SWEEP_NET_PREFIX}${s}`, { ...mark, at: Date.now() + 24 * 60 * 60_000 } satisfies SweepNetMark);
    });
    expect((await reportOf(sweeper)).net).toMatchObject({ skipped: 0, proven: 1 });
    expect(visits(s)).toBe(2);
    expect((await markOf(sweeper, s))!.at).toBeLessThanOrEqual(Date.now() + SWEEP_NET_TEST_INTERVAL_MS);
    // Marked again by this clock, it holds.
    expect((await reportOf(sweeper)).net).toMatchObject({ skipped: 1 });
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
    // A reconcile notes the scope again: its mark is made due, not removed, so the next pass visits it and a
    // loss that visit finds is still the net's.
    await sweeper.noteScope(tenant, s);
    expect(await markOf(sweeper, s)).toMatchObject({ at: 0 });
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
    // Staff see each in the fleet's sweep record: one row a scope, `skipped` with its reason, which the
    // control plane keeps whatever the time (platform-drain.test.ts, "a reasoned skip"). None for the quiet one.
    expect(netRows(quiet)).toEqual([]);
    expect(netRows(busy)).toEqual([expect.objectContaining({ outcome: 'skipped', error: expect.stringContaining('compare') })]);
    expect(netRows(lapsed)).toEqual([expect.objectContaining({ outcome: 'skipped', error: expect.stringMatching(/lost work.*compare/) })]);
    expect(sweepRunsPayload.safeParse({ version: null, entries: [...netRows(busy), ...netRows(lapsed)] }).success).toBe(true);
  });

  it('on: a scope whose alarm lost work is seen by staff, not only in the log', async () => {
    const sweeper = sweeperOf();
    const s = await noted(sweeper);
    await reportOf(sweeper);
    expect(netRows(s)).toEqual([]);
    await netDue(sweeper, s);
    sweepNetTest().answers[s] = { freshness: { checks: [], byAlarm: true, overdue: true } };
    expect((await reportOf(sweeper)).net).toMatchObject({ overdue: 1, overdueScopes: [s] });
    expect(netRows(s)).toEqual([expect.objectContaining({ outcome: 'skipped', error: expect.stringContaining('lost work') })]);
    expect(netRows(s)[0]!.error).not.toContain('compare');
  });

  it('a row is written when a scope’s reason changes, not on every pass, and a pass writes at most its cap and one summary', async () => {
    sweepNetTest().mode = 'compare';
    const sweeper = sweeperOf();
    const scopes: ScopeId[] = [];
    for (let i = 0; i < SWEEP_NET_ROWS_PER_PASS + 2; i++) scopes.push(await noted(sweeper));
    expect((await reportOf(sweeper)).net).toMatchObject({ proven: scopes.length });
    // A fault on every scope that lasts: each visit the net would leave does work, pass after pass.
    for (const s of scopes) sweepNetTest().answers[s] = { drain: { ...drained, attempted: 1, delivered: 1 } };
    const summary = (s: ScopeId) => netRows(s).filter((e) => e.error?.includes('over the cap'));
    const own = (s: ScopeId) => netRows(s).filter((e) => !e.error?.includes('over the cap'));
    expect((await reportOf(sweeper)).net).toMatchObject({ missed: scopes.length, rowsHeld: 2 });
    expect(scopes.filter((s) => own(s).length === 1)).toHaveLength(SWEEP_NET_ROWS_PER_PASS);
    expect(scopes.flatMap(summary)).toEqual([expect.objectContaining({ error: expect.stringContaining('2 scopes this pass') })]);
    // The next pass writes the two it held; after that, the fault writes nothing more.
    expect((await reportOf(sweeper)).net!.rowsHeld).toBeUndefined();
    await reportOf(sweeper);
    expect(scopes.map((s) => own(s).length)).toEqual(scopes.map(() => 1));
    // A clean visit ends a scope's reason, so the fault coming back is written again.
    const [s] = scopes;
    delete sweepNetTest().answers[s!];
    await reportOf(sweeper);
    sweepNetTest().answers[s!] = { drain: { ...drained, attempted: 1, delivered: 1 } };
    await reportOf(sweeper);
    expect(own(s!)).toHaveLength(2);
  });

  it('the net’s line carries how long the pass took (passMs), read before on', async () => {
    const sweeper = sweeperOf();
    // A repair is logged whatever the clock's pulse, so the line is written on this pass.
    await noted(sweeper, { drain: { ...drained, alarmOwned: true, overdue: 1 } });
    const log = vi.spyOn(console, 'log');
    const before = Date.now();
    let lines: string[];
    try {
      expect((await reportOf(sweeper)).net).toMatchObject({ repaired: 1 });
      lines = log.mock.calls.map((c) => String(c[0]));
    } finally {
      log.mockRestore();
    }
    const line = lines.find((l) => l.includes('"scope-sweep-net"'));
    const passMs = (JSON.parse(line!) as { passMs: number }).passMs;
    expect(passMs).toBeGreaterThanOrEqual(0);
    expect(passMs).toBeLessThanOrEqual(Date.now() - before);
  });

  it('a visit outside the pulse window starts no net: the scope is visited as before until one inside it does', async () => {
    const sweeper = sweeperOf();
    const s = await noted(sweeper);
    sweepNetTest().pulse = false;
    expect((await reportOf(sweeper)).net).toMatchObject({ proven: 0, skipped: 0 });
    expect(await markOf(sweeper, s)).toBeUndefined();
    sweepNetTest().pulse = true;
    expect((await reportOf(sweeper)).net).toMatchObject({ proven: 1 });
    expect(await markOf(sweeper, s)).toBeDefined();
    expect(visits(s)).toBe(2);
  });

  it('on, a scope the net leaves still pulses within the thirty minutes after which the dashboard calls its sweeper silent, while a pass takes under about 50 s', () => {
    // The dashboard's verdict (apps/dashboard/src/schedules.ts, SWEEPER_SILENT_AFTER_MS): no sweep row for 30 minutes.
    const silentAfter = 30 * 60_000;
    // The sweeper arms its next pass two minutes after a pass ENDS, so a longer pass spaces them further apart.
    // Each pass takes `passMs` give or take a fifth; the scope's visit is at its place in the pass; a day, from
    // every phase of the pulse period. A visit in the pulse window reports the pulse; the net leaves the scope
    // until its mark.
    const worstGap = (passMs: number, place: number, phaseMs: number): number => {
      let seed = Math.round(passMs + place * 1e6 + phaseMs) + 1;
      const jitter = () => (seed = (seed * 1_103_515_245 + 12_345) % 2_147_483_648) / 2_147_483_648;
      const start = Date.UTC(2026, 11, 26) + phaseMs;
      let mark: number | null = null;
      let lastPulse = start;
      let worst = 0;
      for (let pass = start; pass < start + 24 * 3_600_000; ) {
        const length = passMs * (0.8 + 0.4 * jitter());
        const visit = pass + place * length;
        pass += length + 120_000;
        if (mark !== null && mark > visit) continue;
        if (schedulePulseDue(visit)) {
          worst = Math.max(worst, visit - lastPulse);
          lastPulse = visit;
        }
        mark = netMarkAt(visit, SWEEP_NET_INTERVAL_MS);
      }
      return worst;
    };
    const worstFor = (passMs: number) => {
      let worst = 0;
      for (const place of [0, 0.25, 0.5, 0.75, 1]) {
        for (let phase = 0; phase < 10 * 60_000; phase += 13_000) worst = Math.max(worst, worstGap(passMs, place, phase));
      }
      return worst;
    };
    for (const passMs of [5_000, 30_000, 50_000]) expect(worstFor(passMs)).toBeLessThan(silentAfter);
    // The limit scheduler.md §3.3 states, from the other side: a pass of a minute can leave the scope silent past it.
    expect(worstFor(60_000)).toBeGreaterThan(silentAfter);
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

describe('the platform sweeper sleeps to its earliest net mark (K-69, sleepToNet)', () => {
  const sleeperOf = () => env.SLEEP_NET_SWEEPER.get(env.SLEEP_NET_SWEEPER.idFromName(ulid())) as unknown as DurableObjectStub & NetSweeper & { ensureArmed(): Promise<{ armed: boolean; alarmAt: number }> };
  const alarmOf = (stub: DurableObjectStub) => runInDurableObject(stub, (_i, state) => state.storage.getAlarm());
  const earliest = async (stub: DurableObjectStub, ...scopes: ScopeId[]) => Math.min(...(await Promise.all(scopes.map(async (s) => (await markOf(stub, s))!.at))));
  /** Every key a storage put or delete touches, and each alarm set, from here on, per table: `kv` and `alarm`. */
  const tallied = (stub: DurableObjectStub) =>
    runInDurableObject(stub, (_i, state) => {
      const tally: Record<string, number> = {};
      const storage = state.storage as unknown as Record<string, (...a: unknown[]) => unknown>;
      for (const [method, table] of [['put', 'kv'], ['delete', 'kv'], ['setAlarm', 'alarm']] as const) {
        const original = storage[method]!.bind(state.storage);
        storage[method] = (key: unknown, ...rest: unknown[]) => {
          tally[table] = (tally[table] ?? 0) + (table === 'alarm' || typeof key === 'string' ? 1 : Array.isArray(key) ? key.length : Object.keys(key as object).length);
          return original(key, ...rest);
        };
      }
      (globalThis as Record<symbol, unknown>)[Symbol.for(`substrat.test.sleep-tally:${state.id.toString()}`)] = tally;
    });
  const tallyOf = (stub: DurableObjectStub) =>
    runInDurableObject(stub, (_i, state) => ({ ...((globalThis as Record<symbol, Record<string, number>>)[Symbol.for(`substrat.test.sleep-tally:${state.id.toString()}`)] ?? {}) }));

  it('a pass after which every scope holds a mark sleeps to the earliest one; a pass that skips them all sleeps again, writing one alarm and nothing else', async () => {
    const sweeper = sleeperOf();
    const a = await noted(sweeper);
    const b = await noted(sweeper);
    const before = Date.now();
    expect((await reportOf(sweeper)).net).toMatchObject({ proven: 2 });
    const mark = await earliest(sweeper, a, b);
    // A visit's mark is at the start of the pulse window ten to twenty minutes on, past the gap: the loop sleeps to it.
    expect(mark).toBeGreaterThan(before + SLEEP_NET_TEST_GAP_MS);
    expect(await alarmOf(sweeper)).toBe(mark);
    // What it slept under: the version, the net switches and the net's mode.
    const under = 'null|' + netSwitchesOf({ SUBSTRAT_EXECUTOR_FIRST_DUE: 'alarm', SUBSTRAT_CADENCE_DUE: 'alarm', SUBSTRAT_PURGE_DUE: 'event' }) + '|on';
    expect(sweepSleepUnderOf(null, { SUBSTRAT_SWEEP_NET: 'on', SUBSTRAT_EXECUTOR_FIRST_DUE: 'alarm', SUBSTRAT_CADENCE_DUE: 'alarm', SUBSTRAT_PURGE_DUE: 'event' })).toBe(under);
    expect(await runInDurableObject(sweeper, (_i, state) => state.storage.get(SWEEP_SLEEP_KEY))).toBe(under);
    // The budget: a pass that skips every scope writes the alarm, per table, and nothing more (the version is
    // written once, not on every sleep).
    await tallied(sweeper);
    expect((await reportOf(sweeper)).net).toMatchObject({ skipped: 2, proven: 0 });
    expect(await tallyOf(sweeper)).toEqual({ alarm: 1 });
    expect(await alarmOf(sweeper)).toBe(mark);
    expect(visits(a) + visits(b)).toBe(2);
  });

  it('a scope noted while the loop sleeps brings it back within the gap, and a pass that cannot mark every scope keeps the gap', async () => {
    const sweeper = sleeperOf();
    await noted(sweeper);
    await reportOf(sweeper);
    expect(await alarmOf(sweeper)).toBeGreaterThan(Date.now() + SLEEP_NET_TEST_GAP_MS);
    // A scope whose first attempts are the pass's proves nothing, so it holds no mark.
    await noted(sweeper, { drain: drained });
    expect(await alarmOf(sweeper)).toBeLessThanOrEqual(Date.now() + SLEEP_NET_TEST_GAP_MS);
    await reportOf(sweeper);
    expect(await alarmOf(sweeper)).toBeLessThanOrEqual(Date.now() + SLEEP_NET_TEST_GAP_MS);
  });

  it.each([
    ['the version', (): void => { sweepNetTest().version = 'v2'; }],
    ['a net switch', (): void => { sweepNetTest().switches.cadence = undefined; }],
    ['the net mode', (): void => { sweepNetTest().mode = 'compare'; }],
  ] as const)('after %s changed, the first call into a new instance brings the loop back within the gap', async (_what, change) => {
    const sweeper = sleeperOf();
    await noted(sweeper);
    await reportOf(sweeper);
    expect(await alarmOf(sweeper)).toBeGreaterThan(Date.now() + SLEEP_NET_TEST_GAP_MS);
    // A deploy or a changed binding: a new instance, under other values. The wake waits for that first call.
    change();
    await expect(() => runInDurableObject(sweeper, (_i, state) => state.abort('new bindings'))).rejects.toThrow();
    const again = env.SLEEP_NET_SWEEPER.get(sweeper.id) as unknown as DurableObjectStub & { ensureArmed(): Promise<unknown> };
    expect(await alarmOf(again)).toBeGreaterThan(Date.now() + SLEEP_NET_TEST_GAP_MS);
    await again.ensureArmed();
    expect(await alarmOf(again)).toBeLessThanOrEqual(Date.now() + SLEEP_NET_TEST_GAP_MS);
  });

  it('a pass that ends in an error keeps the gap, though every scope holds a mark', async () => {
    const sweeper = sleeperOf();
    await noted(sweeper);
    sweepNetTest().onPassThrows = true;
    expect(await sweeper.sweepNow()).toEqual({ error: 'the report hook threw' });
    expect(await alarmOf(sweeper)).toBeLessThanOrEqual(Date.now() + SLEEP_NET_TEST_GAP_MS);
  });

  /** A pass whose visit to `s` waits until `release` is called: the fake host awaits the drain answer. */
  const holdVisit = (s: ScopeId) => {
    let release!: () => void;
    sweepNetTest().answers[s] = { drain: new Promise((r) => (release = () => r({ ...drained, alarmOwned: true }))) } as unknown as SweepNetAnswer;
    return () => release();
  };
  const visited = async (s: ScopeId, n: number) => {
    for (let i = 0; i < 400 && visits(s) < n; i++) await new Promise((r) => setTimeout(r, 5));
    expect(visits(s)).toBe(n);
  };

  it('a new scope noted while a pass runs keeps the loop within the gap after that pass', async () => {
    const sweeper = sleeperOf();
    const a = await noted(sweeper);
    const release = holdVisit(a);
    const pass = sweeper.sweepNow();
    await visited(a, 1);
    // Noted after the pass read the roster: the pass marks every scope it saw and would sleep past it.
    const b = await noted(sweeper);
    release();
    await pass;
    expect(visits(b)).toBe(0);
    expect(await alarmOf(sweeper)).toBeLessThanOrEqual(Date.now() + SLEEP_NET_TEST_GAP_MS);
  });

  it('a reconcile of a marked scope during a pass keeps the loop within the gap after that pass', async () => {
    const sweeper = sleeperOf();
    const a = await noted(sweeper);
    const b = await noted(sweeper);
    await reportOf(sweeper);
    await netDue(sweeper, a);
    const release = holdVisit(a);
    const pass = sweeper.sweepNow();
    await visited(a, 2);
    await sweeper.noteScope(tenant, b);
    release();
    await pass;
    expect(await alarmOf(sweeper)).toBeLessThanOrEqual(Date.now() + SLEEP_NET_TEST_GAP_MS);
  });

  it('retired, its alarm visits no scope and sets no other, and a scope noted once it is back starts it again', async () => {
    const isolate = globalThis as unknown as Record<symbol, unknown>;
    const [RULE, HOST] = [Symbol.for(SWEEPER_RETIRED_KEY), Symbol.for(SCOPE_DUE_HOST_KEY)];
    const before = [isolate[RULE], isolate[HOST]];
    expect(before[0]).toBe(sweeperRetired);
    isolate[HOST] = () => ({});
    sweepNetTest().mode = 'retired';
    try {
      const sweeper = sweeperOf();
      const s = await noted(sweeper);
      expect(await runDurableObjectAlarm(sweeper)).toBe(true);
      expect([visits(s), await alarmOf(sweeper)]).toEqual([0, null]);
      // The platform's sweeper beside a build whose scopes cannot visit themselves does not stand down.
      isolate[RULE] = undefined;
      await sweeper.noteScope(tenant, s);
      expect(await runDurableObjectAlarm(sweeper)).toBe(true);
      expect(visits(s)).toBe(1);
      isolate[RULE] = sweeperRetired;
      expect(await runDurableObjectAlarm(sweeper)).toBe(true);
      expect([visits(s), await alarmOf(sweeper)]).toEqual([1, null]);
      sweepNetTest().mode = undefined;
      await sweeper.noteScope(tenant, s);
      expect(await runDurableObjectAlarm(sweeper)).toBe(true);
      expect(visits(s)).toBe(2);
      expect(await alarmOf(sweeper)).not.toBeNull();
    } finally {
      [isolate[RULE], isolate[HOST]] = before;
    }
  });

  it('a sweeper not told to sleep keeps its interval, every scope marked or not', async () => {
    const sweeper = sweeperOf();
    await noted(sweeper);
    await reportOf(sweeper);
    expect(await alarmOf(sweeper)).toBeGreaterThan(Date.now() + SWEEP_NET_TEST_INTERVAL_MS);
  });

  // The sweeper writes the kernel's `STANDING_ALARM_STALE_MS` out (its bundle carries no kernel): either side of it, by a second.
  it.each([
    ['beyond', STANDING_ALARM_STALE_MS + 1_000, true],
    ['within', STANDING_ALARM_STALE_MS - 1_000, false],
  ] as const)('ensureArmed and an alarm standing past by a second %s the kernel\'s stale mark (only beyond it does it arm again)', async (_side, pastBy, arms) => {
    const stub = sleeperOf();
    const undo = await runInDurableObject(stub, (_i, state) => {
      const storage = state.storage as unknown as Record<string, (...a: unknown[]) => unknown>;
      const realGet = storage['getAlarm']!.bind(state.storage);
      const realSet = storage['setAlarm']!.bind(state.storage);
      let set = false;
      storage['getAlarm'] = (...a: unknown[]) => (set ? realGet(...a) : Promise.resolve(Date.now() - pastBy));
      storage['setAlarm'] = (...a: unknown[]) => {
        set = true;
        return realSet(...a);
      };
      return () => {
        delete storage['getAlarm'];
        delete storage['setAlarm'];
      };
    });
    try {
      const before = Date.now();
      const first = await stub.ensureArmed();
      expect(first.armed).toBe(arms);
      if (!arms) return;
      expect(first.alarmAt).toBeGreaterThan(before);
      // The one it set stands: asked again, it is left as it is.
      expect(await stub.ensureArmed()).toEqual({ armed: false, alarmAt: first.alarmAt });
    } finally {
      await runInDurableObject(stub, () => undo());
    }
  });
});

describe('the host’s report and the list of idle scopes', () => {
  it('a report schema that names `pulses` carries it, and one from before it does not (it strips the key without a word)', () => {
    expect(sweepReportCarriesPulses(sweepRunsPayload)).toBe(true);
    const before = sweepRunsPayload.omit({ pulses: true }); // the same schema as every adapter published before the list
    const payload = { version: null, entries: [{ operation: 'x/y', outcome: 'skipped', at: '2026-12-26T10:00:00.000Z' }], pulses: [{ scopeId: scopeId.parse(ulid()), operation: 'x/y' }] };
    expect((before.parse(payload) as Record<string, unknown>).pulses).toBeUndefined();
    expect(sweepReportCarriesPulses(before)).toBe(false);
  });
});

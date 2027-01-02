import { describe, expect, it } from 'vitest';
import { SWEEP_IDLE_HOLD_MS, SWEEP_IDLE_HOLD_SLACK_MS, type SweepRunEntry } from '@substrat-run/contracts';
import { SWEEP_REPEAT } from '@substrat-run/kernel';
import { SWEEP_PASS_MINUTES, SWEEP_WINDOW_MINUTES, deriveFreshnessHealth, overdueGraceMinutes, deriveScheduleHealth, lastScopeSweepAt } from '../src/schedules.js';

/**
 * The verdict table (#1232). Pure over its inputs, so every boundary the panel
 * will ever render is one row here — including the two that must never be
 * confused: a schedule that genuinely did not fire, and a sweeper that stopped
 * reaching the scope (whose silence must never blame the schedule).
 */
describe('deriveFreshnessHealth — the verdicts (#1272)', () => {
  const NOW = Date.parse('2026-09-07T12:00:00.000Z');
  const min = (n: number) => n * 60_000;
  const iso = (msAgo: number) => new Date(NOW - msAgo).toISOString();
  const spec = (eventType: string, hours: number, moduleId = '@test/a') => ({
    eventType,
    within: { hours },
    moduleId,
  });
  const row = (msAgo: number, outcome: 'ok' | 'failed' | 'skipped', observedMsAgo: number | null): SweepRunEntry =>
    ({
      id: String(1e15 - msAgo),
      kind: 'freshness',
      unit: 'scope:receipt.landed',
      outcome,
      tenantId: null,
      scopeId: null,
      vertical: null,
      version: null,
      operation: null,
      connectionId: null,
      error: null,
      elapsedMs: null,
      eventType: 'receipt.landed',
      observedAt: observedMsAgo === null ? null : iso(observedMsAgo),
      at: iso(msAgo),
    }) as SweepRunEntry;
  const one = (rows: SweepRunEntry[], lastSweepAt: string | null, declared = [spec('receipt.landed', 24)]) =>
    deriveFreshnessHealth(declared as never, new Map([['receipt.landed', rows]]), lastSweepAt, NOW);

  it('the newest recorded verdict IS the verdict — fresh, stale, never-seen', () => {
    expect(one([row(min(40), 'ok', min(180))], iso(min(5)))[0]).toMatchObject({
      health: 'fresh',
      observedAt: iso(min(180)),
    });
    expect(one([row(min(40), 'failed', min(26 * 60))], iso(min(5)))[0]!.health).toBe('stale');
    expect(one([row(min(40), 'skipped', null)], iso(min(5)))[0]!.health).toBe('never-seen');
    expect(one([], iso(min(5)))[0]!.health).toBe('never-seen');
  });

  it("sweeper-silent replaces the verdict — a stopped evaluator is never the expectation's fault", () => {
    expect(one([row(min(40), 'failed', min(26 * 60))], null)[0]!.health).toBe('sweeper-silent');
    // The threshold is two windows and one pass: a minute inside it is not silent, a minute past it is.
    expect(one([row(min(40), 'ok', min(60))], iso(min(2 * SWEEP_WINDOW_MINUTES + SWEEP_PASS_MINUTES - 1)))[0]!.health).not.toBe('sweeper-silent');
    expect(one([row(min(40), 'ok', min(60))], iso(min(2 * SWEEP_WINDOW_MINUTES + SWEEP_PASS_MINUTES + 1)))[0]!.health).toBe(
      'sweeper-silent',
    );
  });

  it('duplicate declarations collapse to the tightest window — the panel shows what is judged', () => {
    const rows = one(
      [row(min(40), 'ok', min(60))],
      iso(min(5)),
      [spec('receipt.landed', 48, '@test/b'), spec('receipt.landed', 24, '@test/a')],
    );
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ withinHours: 24, moduleId: '@test/a' });
  });
});

describe('deriveScheduleHealth — the verdicts', () => {
  const NOW = Date.parse('2026-09-07T12:00:00.000Z');
  const min = (n: number) => n * 60_000;
  const iso = (msAgo: number) => new Date(NOW - msAgo).toISOString();
  const spec = (operation: string, everyMinutes: number) => ({
    operation,
    cadence: { everyMinutes },
    permissions: [],
    moduleId: '@test/mod',
  });
  const run = (msAgo: number, outcome: 'ok' | 'failed' = 'ok', error: string | null = null): SweepRunEntry =>
    ({
      id: String(1e15 - msAgo), // newest first when sorted desc, like the route hands them
      kind: 'schedule',
      unit: 'scope:op',
      outcome,
      tenantId: null,
      scopeId: null,
      vertical: null,
      version: null,
      operation: 'op',
      connectionId: null,
      error,
      elapsedMs: null,
      at: iso(msAgo),
    }) as SweepRunEntry;

  const one = (
    everyMinutes: number,
    runs: SweepRunEntry[],
    lastSweepAt: string | null,
  ) =>
    // `as never`: the fixture writes plain strings where the contract carries brands —
    // the derivation is structural, and minting real brands here would test the parser.
    deriveScheduleHealth([spec('op', everyMinutes)] as never, new Map([['op', runs]]), lastSweepAt, NOW)[0]!;

  it("a run whose row is held back (SWEEP_REPEAT) never reads as overdue, even on a one-minute cadence", () => {
    // A held failure's newest written row is at most its window, plus the gap to the next pass, plus that
    // pass's own length (taken here as long as the gap), so the window keeps a margin, not just the edge.
    const failure = SWEEP_REPEAT.rules.find((r) => r.name === 'schedule-failure')!;
    const oldest = failure.windowMs + 2 * min(SWEEP_PASS_MINUTES);
    expect(one(1, [run(oldest, 'failed', 'boom')], iso(0)).health).toBe('healthy');
  });

  it('healthy: inside cadence + one sweep window, with next-due derived like the scheduler does', () => {
    const row = one(60, [run(min(30))], iso(min(5)));
    expect(row.health).toBe('healthy');
    expect(row.nextDueAt).toBe(iso(min(30 - 60))); // lastRun + 60m = 30m from now
    expect(row.lastRun!.outcome).toBe('ok');
  });

  it('one window late is still healthy — the grace is ADDITIVE, cadence + one sweep window', () => {
    // Due 10 minutes ago on a 60m cadence: inside the 15m window, so a cron gap,
    // not a missed run. A 2x-cadence grace would have called a five-minute
    // schedule late here and a daily one a full day later — both wrong ways.
    expect(one(60, [run(min(70))], iso(min(5))).health).toBe('healthy');
  });

  it('overdue: past next-due by more than one sweep window', () => {
    // A schedule that runs less often than a scope files its idle runs files every run: one window.
    const hold = SWEEP_IDLE_HOLD_MS / 60_000;
    expect(one(hold + 1, [run(min(hold + 1 + SWEEP_WINDOW_MINUTES + 1))], iso(min(5))).health).toBe('overdue');
    expect(one(hold + 1, [run(min(hold + 1 + SWEEP_WINDOW_MINUTES - 1))], iso(min(5))).health).toBe('healthy');
    // One that may be held (every cadence up to the window) has the longer grace.
    expect(one(hold, [run(min(hold + SWEEP_WINDOW_MINUTES + 1))], iso(min(5))).health).toBe('healthy');
    expect(one(hold, [run(min(hold + overdueGraceMinutes(hold) + 1))], iso(min(5))).health).toBe('overdue');
  });

  it('never-run is its own verdict, not overdue — the scheduler treats it as immediately due', () => {
    const row = one(60, [], iso(min(5)));
    expect(row.health).toBe('never-run');
    expect(row.lastRun).toBeNull();
    expect(row.nextDueAt).toBeNull();
  });

  it("sweeper-silent replaces every verdict — an unreached scope is never the schedule's fault", () => {
    // The same rows that read 'overdue' above, but no sweep row of ANY outcome for
    // two windows: the loop stopped, and blaming the schedule would send the
    // operator to exactly the wrong place.
    expect(one(60, [run(min(200))], iso(min(2 * SWEEP_WINDOW_MINUTES + SWEEP_PASS_MINUTES - 1))).health).toBe('overdue');
    expect(one(60, [run(min(200))], iso(min(2 * SWEEP_WINDOW_MINUTES + SWEEP_PASS_MINUTES + 1))).health).toBe('sweeper-silent');
    expect(one(60, [run(min(30))], null).health).toBe('sweeper-silent');
  });

  it('a version with no sweeper owes no pulse: its schedules are judged by their own runs alone (K-69)', () => {
    const judged = (runs: SweepRunEntry[]) => deriveScheduleHealth([spec('op', 60)] as never, new Map([['op', runs]]), null, NOW, false)[0]!.health;
    expect(judged([run(min(30))])).toBe('healthy');
    expect(judged([run(min(200))])).toBe('overdue');
    expect(judged([])).toBe('never-run');
  });

  it('a failed last run stays a verdict about timing — the failure rides the row, verbatim', () => {
    const row = one(60, [run(min(30), 'failed', 'operation threw')], iso(min(5)));
    expect(row.health).toBe('healthy'); // it RAN — failing is the lastRun's fact, not lateness
    expect(row.lastRun).toMatchObject({ outcome: 'failed', error: 'operation threw' });
  });

  it('a 1-minute schedule whose idle runs are held reads healthy, and one that stops is found after the hold’s grace', () => {
    // A scope files at most one row per SWEEP_IDLE_HOLD_MS for a schedule's idle ok runs: the newest
    // row is then up to that window plus a pass old while the schedule runs. Neither verdict may fire: the
    // scope's liveness is its pulse (a row a few minutes old), not the held run's row.
    const stale = SWEEP_IDLE_HOLD_MS + min(SWEEP_PASS_MINUTES);
    expect(one(1, [run(stale)], iso(min(8))).health).toBe('healthy');
    // And the sweeper that really stopped is silent after the thirty-two minutes, whatever the hold.
    expect(one(1, [run(stale)], iso(min(2 * SWEEP_WINDOW_MINUTES + SWEEP_PASS_MINUTES + 1))).health).toBe('sweeper-silent');
    // A schedule that stops is overdue at its last row plus the cadence plus the grace the hold asks for.
    const grace = overdueGraceMinutes(1);
    expect(one(1, [run(min(1 + grace) + 1)], iso(min(1))).health).toBe('overdue');
    expect(one(1, [run(min(1 + grace) - 1)], iso(min(1))).health).toBe('healthy');
  });

  it('holds the grace to the hold for every cadence, with the pass and run times drifting: a running schedule is never overdue', () => {
    // The scope's rule (holdIdleRuns): a run is filed when the last filing is at least the window less a pass
    // old, ages taken from the enqueue instants, while the row carries the PASS start (older by the time the
    // pass took to reach the scope). Passes start two minutes apart plus their length, a run is due a cadence
    // after the last run's start. The row is read after the drain (a pass). Cadences 1..180 minutes, jitter drawn.
    const hold = SWEEP_IDLE_HOLD_MS / 60_000;
    const slack = SWEEP_IDLE_HOLD_SLACK_MS / 60_000;
    for (let seed = 1; seed <= 6; seed++) {
      let r = seed;
      const rand = () => (r = (Math.imul(r, 1664525) + 1013904223) >>> 0) / 2 ** 32;
      for (let c = 1; c <= 180; c++) {
        let pass = 0; // the pass start, minutes
        let lastRunStart = -Infinity;
        let markAt = -Infinity; // the enqueue instant of the last filing
        let lastRowAt = 0; // `entry.at` of the last row filed
        let worst = 0;
        for (let i = 0; i < 400 && pass < 40 * 60; i++) {
          pass += SWEEP_PASS_MINUTES + rand(); // the next alarm is armed when a pass ENDS
          // a long pass or a late alarm shows in the instants, not in the cadence
          if (pass - lastRunStart < c) continue;
          lastRunStart = pass;
          const enqueue = pass + rand(); // up to a minute into the pass
          const held = enqueue - markAt < hold - slack && c <= hold;
          if (held) continue;
          if (markAt > -Infinity) worst = Math.max(worst, pass - lastRowAt + SWEEP_PASS_MINUTES);
          markAt = enqueue;
          lastRowAt = pass;
        }
        expect(worst, `cadence ${c}, seed ${seed}`).toBeLessThan(c + overdueGraceMinutes(c));
      }
    }
  });
});

describe('lastScopeSweepAt — the liveness the verdicts take', () => {
  const at = (kind: string, when: string) => ({ kind, scopeId: 'sc1', at: when }) as SweepRunEntry;
  const lastOf = (rows: SweepRunEntry[]) => lastScopeSweepAt(async (f) => rows.filter((r) => r.kind === f.kind && r.scopeId === f.scopeId), 'sc1');
  // A requested poll (#2672) is newer than every pass row below, and never counts.
  const requested = at('connector', '2026-09-07T12:00:00.000Z');

  it.each(['schedule', 'freshness', 'vertical-events'])("counts a %s row, alone or newest, and never a poll the vertical asked for", async (kind) => {
    const others = ['schedule', 'freshness', 'vertical-events'].filter((k) => k !== kind).map((k) => at(k, '2026-09-07T10:00:00.000Z'));

    expect(await lastOf([requested, at(kind, '2026-09-07T11:00:00.000Z')])).toBe('2026-09-07T11:00:00.000Z');
    expect(await lastOf([requested, ...others, at(kind, '2026-09-07T11:00:00.000Z')])).toBe('2026-09-07T11:00:00.000Z');
  });

  it('reads a scope only polled on request as unswept', async () => {
    expect(await lastOf([requested])).toBeNull();
  });
});

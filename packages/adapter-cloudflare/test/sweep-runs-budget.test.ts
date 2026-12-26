import { env } from 'cloudflare:test';
import { beforeEach, describe, expect, it } from 'vitest';
import { scopeId, tenantId, type ScopeId } from '@substrat-run/contracts';
import { ulid } from '@substrat-run/kernel';
import type { ScopeSweepOutcome } from '../src/scope-sweeper-do.js';
import { sweepNetTest } from './worker.js';

/**
 * BUDGET: what the script's successful runs cost the platform in one hour of passes (two minutes apart,
 * 30 of them), counted as the reports put into scope queues: each is a platform request written in a scope,
 * a drain, and the sweep rows behind it. A schedule that fires every 14 minutes (7 passes), with every scope
 * firing in the same pass (aligned) or each at its own (spread). The sweep rows themselves are one per run
 * either way, and not counted here.
 */
interface NetSweeper { noteScope(t: string, s: string): Promise<{ scopes: number }>; sweepNow(): Promise<ScopeSweepOutcome> }
const tenant = tenantId.parse(ulid());
const PASSES = 30;
const EVERY = 7;
const ok = (op: string) => ({ fired: 1, skipped: 0, failed: 0, errors: [], runs: [{ operation: op, outcome: 'ok' }] }) as never;
const idle = { fired: 0, skipped: 1, failed: 0, errors: [], byAlarm: 1 };

const hour = async (count: number, phase: (i: number) => number): Promise<{ own: number; batched: number; runs: number }> => {
  const sweeper = env.NET_SWEEPER.get(env.NET_SWEEPER.idFromName(ulid())) as unknown as DurableObjectStub & NetSweeper;
  const scopes: ScopeId[] = [];
  for (let i = 0; i < count; i++) {
    const s = scopeId.parse(ulid());
    scopes.push(s);
    await sweeper.noteScope(tenant, s);
  }
  let runs = 0;
  for (let pass = 0; pass < PASSES; pass++) {
    scopes.forEach((s, i) => {
      const fires = pass % EVERY === phase(i);
      if (fires) runs += 1;
      sweepNetTest().answers[s] = { schedules: fires ? ok(`app/job-${i % 3}`) : idle };
    });
    const out = await sweeper.sweepNow();
    if ('error' in out) throw new Error(out.error);
  }
  const own = scopes.reduce((n, s) => n + (sweepNetTest().reported?.[s]?.length ?? 0), 0);
  return { own, batched: sweepNetTest().runReports?.length ?? 0, runs };
};

describe('the cost of successful runs: reports a script puts in queues in one hour', () => {
  beforeEach(() => {
    Object.assign(sweepNetTest(), { mode: undefined, switches: {}, version: null, answers: {}, visits: {}, pulse: false, reported: {}, pulseReports: [], runReports: [], scriptPulse: true, refuse: 0, perReport: 1000, attempts: [] });
  });

  it.each([
    ['9 scopes, aligned', 9, () => 0],
    ['9 scopes, spread', 9, (i: number) => i % EVERY],
    ['256 scopes, aligned', 256, () => 0],
    ['256 scopes, spread', 256, (i: number) => i % EVERY],
  ] as const)('%s: one report a pass, not one a run', async (_name, count, phase) => {
    const aligned = _name.includes('aligned');
    const batched = await hour(count, phase);
    // Every run is in a batch, none in a report of its scope's own (the carrier's own entry aside).
    expect(batched.runs).toBeGreaterThan(0);
    expect(batched.batched).toBeLessThanOrEqual(PASSES);
    expect(batched.batched * 200).toBeGreaterThanOrEqual(batched.runs);
    expect(batched.own, 'a successful run makes no report of its scope’s own').toBeLessThanOrEqual(batched.batched);

    // The same hour where the platform does not read the batch: a report for every run.
    Object.assign(sweepNetTest(), { scriptPulse: false, reported: {}, runReports: [], attempts: [] });
    const before = await hour(count, phase);
    expect(before.own).toBe(before.runs);
    expect(before.batched).toBe(0);
    // Aligned schedules fire in 5 of the 30 passes: one report (two above 200 runs) each. Spread ones fall in
    // every pass, so the saving is the runs a pass holds together: the scopes of one phase.
    if (aligned) expect(batched.batched).toBe(5 * Math.ceil(count / 200));
    else expect(batched.batched).toBeLessThanOrEqual(PASSES);
    expect(batched.batched).toBeLessThan(before.own);
    if (process.env.__PROBE_RUNS_BUDGET__) console.log(JSON.stringify({ _name, runs: before.runs, before: before.own, after: batched.batched }));
  }, 60_000);
});

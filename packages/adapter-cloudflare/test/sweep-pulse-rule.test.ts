import { expect, it } from 'vitest';
import { PULSE_ROW_REFRESH_MS } from '../src/directory-tenant-ledgers.js';
import { schedulePulseDue } from '../src/scope-sweeper-do.js';

// The dashboard calls a sweeper silent after two sweep windows of fifteen minutes plus one pass
// (`SWEEPER_SILENT_AFTER_MS` in apps/dashboard/src/schedules.ts), counted from the newest row of the scope.
const SILENT_AFTER_MS = (2 * 15 + 2) * 60_000;
const PASS_MS = 120_000; // the supplied sweeper's `intervalMs`: the gap between a pass's END and the next alarm
const WINDOW_MS = 10 * 60_000;

/**
 * The longest a scope's newest row stays the newest while its sweeper runs. A pass starts `PASS_MS` plus its own
 * length after the last one started (the next alarm is armed when a pass ENDS), so the passes drift against the
 * ten-minute windows; the length is fixed or drawn anew for every pass (`jitter`, a seeded generator). One pass
 * may miss the scope (`missedPass`). `rule` is the least age a pulse must have over the newest row to be written.
 */
function longestGap(o: { phaseMs: number; lengthMs: number; jitter: boolean; seed: number; perWindow: boolean; missedPass: number | null; rule: number }): number {
  let seed = o.seed;
  const random = () => (seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 2 ** 32;
  let at = o.phaseMs;
  let newest: number | null = null;
  let pulsedWindow = -1;
  let widest = 0;
  for (let i = 0; i < 300; i++) {
    if (i !== o.missedPass && schedulePulseDue(at)) {
      const window = Math.floor(at / WINDOW_MS);
      if (!(o.perWindow && window === pulsedWindow)) {
        pulsedWindow = window;
        if (newest === null || at - newest >= o.rule) {
          if (newest !== null) widest = Math.max(widest, at - newest);
          newest = at;
        }
      }
    }
    at += PASS_MS + (o.jitter ? random() * o.lengthMs : o.lengthMs);
  }
  return widest;
}

function worst(rule: number, missed: boolean): number {
  let out = 0;
  for (const perWindow of [false, true]) {
    for (const lengthMs of [0, 5_000, 10_000, 30_000, 60_000]) {
      for (const jitter of [false, true]) {
        for (let phaseMs = 0; phaseMs < WINDOW_MS; phaseMs += 20_000) {
          for (const seed of jitter ? [1, 2, 3, 4, 5] : [1]) {
            const base = { phaseMs: phaseMs + 5 * 3_600_000, lengthMs, jitter, seed, perWindow, rule };
            if (!missed) out = Math.max(out, longestGap({ ...base, missedPass: null }));
            else for (let missedPass = 5; missedPass < 55; missedPass++) out = Math.max(out, longestGap({ ...base, missedPass }));
          }
        }
      }
    }
  }
  return out;
}

it('with the real constants and drifting passes (120 s plus a pass of up to a minute), a live scope’s newest row stays under the dashboard’s silence, with at most one missed pass', () => {
  expect(PULSE_ROW_REFRESH_MS).toBe(8 * 60_000);
  const clean = worst(PULSE_ROW_REFRESH_MS, false);
  const oneMiss = worst(PULSE_ROW_REFRESH_MS, true);
  expect(clean, `${clean / 60_000} minutes with no pass missed`).toBeLessThanOrEqual(22 * 60_000);
  // The margin, named: with one missed pass the newest row reaches about 30.4 minutes, over the thirty the
  // dashboard allowed before this change and the thirty-two it allows now (one more pass).
  expect(SILENT_AFTER_MS - oneMiss, `the margin to silence, with ${oneMiss / 60_000} minutes at the worst`).toBeGreaterThanOrEqual(1.5 * 60_000);
  // Without the rule (every pulse a row) the same model stays at 22.7 minutes at the worst: the rule costs the difference.
  expect(worst(0, true)).toBeLessThan(oneMiss);
});

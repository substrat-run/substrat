import { expect, it } from 'vitest';
import { PULSE_ROW_REFRESH_MS } from '../src/directory-tenant-ledgers.js';
import { schedulePulseDue } from '../src/scope-sweeper-do.js';

// The dashboard calls a sweeper silent after two sweep windows of fifteen minutes (`SWEEPER_SILENT_AFTER_MS`
// in apps/dashboard/src/schedules.ts), counted from the newest row of the scope.
const SILENT_AFTER_MS = 2 * 15 * 60_000;
const PASS_MS = 120_000; // the supplied sweeper's `intervalMs`
const WINDOW_MS = 10 * 60_000;

/** The oldest the scope's newest row gets while its sweeper runs, one pass at a time, with one pass missed. */
function oldestNewestRow(phaseMs: number, perWindow: boolean, missedPass: number | null): number {
  let newest: number | null = null;
  let oldest = 0;
  let pulsedWindow = -1;
  for (let i = 0; i < 400; i++) {
    const at = i * PASS_MS + phaseMs;
    if (newest !== null) oldest = Math.max(oldest, at - newest);
    if (i === missedPass || !schedulePulseDue(at)) continue;
    const window = Math.floor(at / WINDOW_MS);
    if (perWindow && window === pulsedWindow) continue;
    pulsedWindow = window;
    if (newest === null || at - newest >= PULSE_ROW_REFRESH_MS) newest = at; // the row the rule lets through
  }
  return oldest;
}

it('with the real constants, a live scope’s newest row never reaches the dashboard’s silence, for either adapter, any phase, and one missed pass', () => {
  let worst = 0;
  for (const perWindow of [false, true]) {
    for (let phase = 0; phase < PASS_MS; phase += 10_000) {
      worst = Math.max(worst, oldestNewestRow(phase, perWindow, null));
      for (let missed = 5; missed < 30; missed++) worst = Math.max(worst, oldestNewestRow(phase, perWindow, missed));
    }
  }
  expect(PULSE_ROW_REFRESH_MS).toBe(8 * 60_000);
  expect(worst).toBeLessThan(SILENT_AFTER_MS);
  expect(worst, `${worst / 60_000} minutes`).toBeLessThanOrEqual(22 * 60_000);
});

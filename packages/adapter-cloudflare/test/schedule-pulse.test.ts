import { describe, expect, it } from 'vitest';
import { SCHEDULE_PULSE_MINUTES, SCHEDULE_PULSE_WINDOW_MS, schedulePulseDue as contracts } from '@substrat-run/contracts';
import { schedulePulseDue as sweeper } from '../src/scope-sweeper-do.js';

describe('the sweeper bundles its own copy of the schedule pulse', () => {
  it('agrees with the one the control plane and the kernel read, at every edge of the window', () => {
    const period = SCHEDULE_PULSE_MINUTES * 60_000;
    const base = Math.floor(Date.now() / period) * period;
    for (const offset of [0, 1, SCHEDULE_PULSE_WINDOW_MS - 1, SCHEDULE_PULSE_WINDOW_MS, period - 1]) {
      expect(sweeper(base + offset)).toBe(contracts(base + offset));
    }
    expect(sweeper(base)).toBe(true);
    expect(sweeper(base + period - 1)).toBe(false);
  });
});

import { describe, expect, it } from 'vitest';
import { executorFirstDueApps, sweepNetApps } from '../src/alarm-net-settings.js';

describe('VERTICAL_EXECUTOR_FIRST_DUE and VERTICAL_SWEEP_NET (K-69)', () => {
  it('select apps as the other per-app settings do; anything else is refused and selects none', () => {
    expect(executorFirstDueApps(undefined)).toEqual({ state: 'none' });
    expect(executorFirstDueApps('acme/todo, acme/notes')).toEqual({ state: 'selected', apps: new Set(['acme/todo', 'acme/notes']) });
    expect(executorFirstDueApps('alarm').state).toBe('refused');

    expect(sweepNetApps(undefined)).toEqual({ state: 'none' });
    expect(sweepNetApps(' ')).toEqual({ state: 'none' });
    expect(sweepNetApps('compare:all')).toEqual({ state: 'selected', mode: 'compare', apps: 'all' });
    expect(sweepNetApps('on:acme/todo')).toEqual({ state: 'selected', mode: 'on', apps: new Set(['acme/todo']) });
    expect(sweepNetApps('retired:acme/todo')).toEqual({ state: 'selected', mode: 'retired', apps: new Set(['acme/todo']) });
    for (const refused of ['on', 'all', 'compare:', 'off:all', 'on:on', 'on:compare', 'on:retired', 'compare:all,acme/todo', 7]) {
      expect(sweepNetApps(refused).state, String(refused)).toBe('refused');
    }
  });
});

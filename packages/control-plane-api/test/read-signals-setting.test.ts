import { describe, expect, it } from 'vitest';
import { readSignalsApps } from '../src/read-signals-setting.js';

describe('VERTICAL_READ_SIGNALS (K-78)', () => {
  it('is on by default and `off` stops it; `all`, exact IDs and a refusal keep their meaning', () => {
    expect(readSignalsApps(undefined)).toEqual({ state: 'selected', apps: 'all' });
    expect(readSignalsApps('  ')).toEqual({ state: 'selected', apps: 'all' });
    expect(readSignalsApps(' off ')).toEqual({ state: 'none' });
    expect(readSignalsApps('all')).toEqual({ state: 'selected', apps: 'all' });
    expect(readSignalsApps('acme/todo')).toEqual({ state: 'selected', apps: new Set(['acme/todo']) });
    expect(readSignalsApps('on').state).toBe('refused');
  });
});

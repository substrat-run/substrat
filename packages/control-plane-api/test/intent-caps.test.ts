import { describe, expect, it } from 'vitest';
import { intentCapsBrokerApps } from '../src/intent-caps.js';
import { readSignalsApps } from '../src/read-signals-setting.js';

describe('VERTICAL_INTENT_CAPS_BROKER (B18)', () => {
  it.each([
    ['unset', undefined, { state: 'none' }],
    ['blank', '  ', { state: 'none' }],
    ['every app', ' all ', { state: 'selected', apps: 'all' }],
    ['exact app IDs', 'acme/todo, meridian', { state: 'selected', apps: new Set(['acme/todo', 'meridian']) }],
  ])('%s', (_name, setting, expected) => {
    expect(intentCapsBrokerApps(setting)).toEqual(expected);
  });

  it.each(['on', 'all,acme/todo', 'acme/todo,on', 'acme/*'])('refuses %j, selecting no app', (setting) => {
    expect(intentCapsBrokerApps(setting).state).toBe('refused');
  });
});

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

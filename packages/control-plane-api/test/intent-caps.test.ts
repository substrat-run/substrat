import { describe, expect, it } from 'vitest';
import { intentCapsBrokerApps } from '../src/intent-caps.js';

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

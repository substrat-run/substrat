import { describe, expect, it } from 'vitest';
import { storeCallPersonApps } from '../src/store-call-person.js';

describe('VERTICAL_STORE_CALL_PERSON (K-67)', () => {
  it.each([
    ['unset', undefined, { state: 'none' }],
    ['blank', '  ', { state: 'none' }],
    ['exact app IDs', 'acme/todo, meridian', { state: 'selected', apps: new Set(['acme/todo', 'meridian']) }],
  ])('%s', (_name, setting, expected) => {
    expect(storeCallPersonApps(setting)).toEqual(expected);
  });

  // A store takes a person only once the router selects its script, so no value turns on every app.
  it.each(['on', 'all', 'acme/todo,on', 'Acme/Todo', 'acme/*'])('refuses %j, selecting no app', (setting) => {
    expect(storeCallPersonApps(setting).state).toBe('refused');
  });
});

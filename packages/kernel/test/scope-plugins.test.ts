import { describe, expect, it } from 'vitest';
import { scopePlugins } from '@substrat-run/contracts';
import { pluginMoveRefusal, pluginReapRefusal, ulid } from '../src/index.js';

describe('a scope that holds a plugin (D-84)', () => {
  const column = JSON.stringify(scopePlugins.parse([
    { plugin: 'notes@0', scopeId: ulid(), app: 'todo', contracts: ['@notes/notepad@1'], resolve: 'todo/people/resolve', state: 'installed' },
  ]));
  const served = { versionId: 'v1', servingRef: 'serving-a' };
  const own = { versionId: 'v1', servingRef: null };

  it.each([
    ['a new version in the serving script it has', served, { versionId: 'v2' }, false, false],
    ['the version and script it has', own, { versionId: 'v1', servingRef: null }, false, false],
    ['another serving script', served, { servingRef: 'serving-b' }, false, true],
    ['off its serving script', served, { servingRef: null }, false, true],
    ['another version, which has a script of its own', own, { versionId: 'v2' }, false, true],
    ['a copy of it', served, { versionId: 'v2' }, true, true],
  ] as const)('moves to %s', (_to, from, to, copied, refused) => {
    expect(pluginMoveRefusal('s', column, from, to, copied) !== undefined).toBe(refused);
    expect(pluginMoveRefusal('s', null, from, to, copied)).toBeUndefined();
  });

  it.each(['', '{}', 'not json', '[{"plugin":"notes@0"}]'])('is never taken for one that holds none when its record does not read: %j', (text) => {
    expect(() => pluginReapRefusal('s', text)).toThrow(/does not read/);
    expect(() => pluginMoveRefusal('s', text, own, { versionId: 'v2' }, false)).toThrow(/does not read/);
  });
});

import { describe, expect, it } from 'vitest';
import { classify, pluginWidening } from '../src/bump.js';

/**
 * D-84, plugin-listing.md §6 (#3615): a release of a plugin that widens what the install review
 * showed is ranked major, so the tenant's admin sees it at the move between majors. Each rule is
 * held with its twin: the change that raises the rank, and the nearest change that must not.
 */

type Json = Record<string, any>;
const C = '@acme/lists@1';
const use = { operations: { list: { input: { type: 'object' }, output: { type: 'object' } } } };

const manifest = (over: Json = {}): string =>
  JSON.stringify({
    model: { plugin: true, uses: { [C]: use } },
    registry: {
      permissions: [],
      roles: [{ key: 'member', permissions: ['note:read'] }],
    },
    ownerGrants: ['note:read'],
    outbound: ['api.example.com'],
    connectors: [{ provider: 'ics' }],
    ...over,
  });

const widening = (base: Json, head: Json) => pluginWidening(manifest(base), manifest(head));
const registry = (roles: Json[], more: Json = {}) => ({ registry: { permissions: [], roles, ...more } });

describe('a plugin release that widens what the install review showed', () => {
  const member = { key: 'member', permissions: ['note:read'] };
  const delegating = (keys: string[]) => registry([member], { delegations: [{ actor: 'todo', permissions: keys, declaredBy: ['m'] }] });
  it.each([
    ['a key added to a role template', {}, registry([{ key: 'member', permissions: ['note:read', 'note:write'] }]), 'role member'],
    ['a role added that holds keys', {}, registry([member, { key: 'editor', permissions: ['note:write'] }]), 'role editor'],
    ['a key added to ownerGrants', {}, { ownerGrants: ['note:read', 'note:write'] }, 'owner grants'],
    ['a delegation added', {}, delegating(['note:read']), 'delegation todo'],
    ['a key added to a delegation', delegating(['note:read']), delegating(['note:read', 'note:write']), 'delegation todo'],
    ['an imported event added', {}, registry([member], { imports: [{ from: 'todo', type: 'todo.done', schemaVersion: 1, declaredBy: ['m'] }] }), 'import todo todo.done'],
    ['a call target added', {}, { dependencies: [{ app: 'todo' }] }, 'call target todo'],
    ['an outbound host added', {}, { outbound: ['api.example.com', 'files.example.com'] }, 'outbound files.example.com'],
    ['a connector added', {}, { connectors: [{ provider: 'ics' }, { provider: 'fortnox' }] }, 'connector fortnox'],
  ])('%s is major', (_name, base, head, path) => {
    expect(widening(base, head)).toEqual([expect.objectContaining({ level: 'major', artifact: 'manifest', path, flagged: true })]);
  });

  it.each([
    ['a key removed from a role', registry([{ key: 'member', permissions: [] }])],
    ['an outbound host removed', { outbound: [] }],
    ['a connector removed', { connectors: [] }],
    ['the same facts in another order', { outbound: ['api.example.com'], ownerGrants: ['note:read'] }, {}],
  ])('%s is not widening', (_name, head) => {
    expect(widening({}, head)).toEqual([]);
  });

  it('is not judged for an app that is not a plugin', () => {
    const base = JSON.stringify({ model: { uses: { [C]: use } }, outbound: [] });
    const head = JSON.stringify({ model: { uses: { [C]: use } }, outbound: ['api.example.com'] });
    expect(pluginWidening(base, head)).toEqual([]);
  });

  it('reads a list the base does not carry as none, so the first host a plugin declares is a widening', () => {
    const base = JSON.stringify({ model: { plugin: true, uses: { [C]: use } } });
    expect(pluginWidening(base, manifest({ outbound: ['api.example.com'], connectors: undefined, ownerGrants: undefined, registry: undefined }))).toEqual([
      expect.objectContaining({ path: 'outbound api.example.com' }),
    ]);
  });

  it('judges nothing when a manifest is missing or not JSON', () => {
    expect(pluginWidening(null, manifest())).toEqual([]);
    expect(pluginWidening(manifest(), 'not json')).toEqual([]);
  });

  it('moves classify() to major only when both manifests are given and the app is a plugin', () => {
    const art = { model: null, openapi: null, permissions: null };
    const base = { ...art, manifest: manifest() };
    const head = { ...art, manifest: manifest({ outbound: ['api.example.com', 'files.example.com'] }) };
    expect(classify(base, head)).toMatchObject({ bump: 'major', changes: [{ artifact: 'manifest', level: 'major' }] });
    // a caller that holds no manifest ranks as it did
    expect(classify(art, art).bump).toBe('none');
    expect(classify(base, art).bump).toBe('none');
  });
});

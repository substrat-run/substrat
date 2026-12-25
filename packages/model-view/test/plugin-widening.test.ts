import { describe, expect, it } from 'vitest';
import { INSTALL_REVIEW_MANIFEST_FIELDS } from '@substrat-run/contracts';
import { classify, pluginWidening } from '../src/bump.js';

/**
 * D-84, plugin-listing.md §6 (#3615): a release of a plugin that adds to what the install review
 * showed is ranked major, so the tenant's admin sees it at the move between majors. The ranking
 * compares the review's own source fields (`INSTALL_REVIEW_SOURCES`), so these tests hold two
 * things: every source field is ranked when it grows (the table below must name each one, so a field
 * added to the map without a sample fails here), and the nearest change that is not growth is not.
 */

type Json = Record<string, any>;
const C = '@acme/lists@1';
const use = { operations: { list: { input: { type: 'object' }, output: { type: 'object' } } } };
const connector = { provider: 'ics', label: 'ICS', description: 'a calendar', fields: [{ key: 'url', label: 'URL', secret: true, injectAs: 'bearer' }], grants: [], events: [], sweeps: false, binds: false, dispatches: false, credential: 'injected' };

/** The manifest of a plugin, with `fields` (by `a` or `model.a` path) set over it. */
function manifest(fields: Record<string, unknown> = {}, plugin = true): string {
  const m: Json = { model: { ...(plugin ? { plugin: true } : {}), uses: { [C]: use } } };
  for (const [path, value] of Object.entries(fields)) {
    const [first, ...rest] = path.split('.');
    let at: Json = m;
    for (const k of [first!, ...rest].slice(0, -1)) at = at[k] ??= {};
    at[[first!, ...rest].at(-1)!] = value;
  }
  return JSON.stringify(m);
}

/** For each field the review reads: a value, and the same field grown. */
const GROWTH: Record<string, [unknown, unknown]> = {
  registry: [{ permissions: [], roles: [{ key: 'member', permissions: ['note:read'] }] }, { permissions: [], roles: [{ key: 'member', permissions: ['note:read', 'note:write'] }] }],
  ownerGrants: [['note:read'], ['note:read', 'note:write']],
  calls: [['todo'], ['todo', 'crm']],
  people: [{ master: 'todo' }, { master: 'crm' }],
  dependencies: [[{ app: 'todo' }], [{ app: 'todo' }, { app: 'crm' }]],
  outbound: [['api.example.com'], ['api.example.com', 'files.example.com']],
  publicRead: [{ maxBytes: 1024 }, { maxBytes: 2048 }],
  connectors: [[connector], [{ ...connector, grants: ['note:write'] }]],
  'model.contracts': [{ '@acme/x@1': { operations: {} } }, { '@acme/x@1': { operations: {} }, '@acme/y@1': { operations: {} } }],
  'model.offers': [{ '@acme/o@1': { operations: {} } }, { '@acme/o@1': { operations: { read: { operation: 'a/b' } } } }],
  'model.uses': [{ [C]: use }, { [C]: use, '@acme/more@1': use }],
  'model.plugin': [undefined, true],
};

describe('a plugin release that widens what the install review showed', () => {
  it('has a sample for every field the review reads, and no other', () => {
    expect(Object.keys(GROWTH).sort()).toEqual([...INSTALL_REVIEW_MANIFEST_FIELDS].sort());
  });

  it.each(Object.entries(GROWTH))('%s growing is major', (field, [was, grown]) => {
    const changes = pluginWidening(manifest({ [field]: was }), manifest({ [field]: grown }));
    expect(changes).toEqual([expect.objectContaining({ level: 'major', artifact: 'manifest', flagged: true, path: expect.stringContaining(field) })]);
  });

  // `outbound` is the one field whose removal widens, and is held below.
  it.each(Object.entries(GROWTH))('%s dropped by the head, or not moving, is not growth', (field, [, grown]) => {
    if (field !== 'outbound') expect(pluginWidening(manifest({ [field]: grown }), manifest({ [field]: undefined }))).toEqual([]);
    expect(pluginWidening(manifest({ [field]: grown }), manifest({ [field]: grown }))).toEqual([]);
  });

  it('reads a host or a key taken out of a list as narrowing', () => {
    expect(pluginWidening(manifest({ outbound: ['a', 'b'], ownerGrants: ['x', 'y'] }), manifest({ outbound: ['a'], ownerGrants: ['x'] }))).toEqual([]);
  });

  it.each([
    ['standing grants added to the same provider', { ...connector, grants: ['note:write'] }],
    ['routed events added to the same provider', { ...connector, events: ['note.created'], dispatches: true }],
    ["credential 'injected' dropped", Object.fromEntries(Object.entries(connector).filter(([k]) => k !== 'credential'))],
    ['a secret field with no injectAs', { ...connector, credential: undefined, fields: [{ key: 'url', label: 'URL', secret: true }] }],
  ])('%s is major', (_name, grown) => {
    const changes = pluginWidening(manifest({ connectors: [connector] }), manifest({ connectors: [grown] }));
    expect(changes).toEqual([expect.objectContaining({ level: 'major', path: 'connectors' })]);
  });

  const role = { key: 'member', permissions: ['note:read'] };
  const delegation = (permissions: unknown) => ({ actor: 'todo', permissions, declaredBy: ['m'] });
  it.each([
    ['a registry export added', {}, { exports: [{ type: 'note.created', schemaVersion: 1, declaredBy: ['m'] }] }],
    ['an entity-grant shape added', {}, { entityGrants: [{ entityType: 'note', permissions: ['note:read'] }] }],
    ['a connection landing added', {}, { connections: [{ provider: 'ics', operation: 'm/land', permission: 'note:read' }] }],
    ['an issuer scope added', {}, { issuerScopes: ['notes.read'] }],
    ['an imported event added', {}, { imports: [{ from: 'todo', type: 'todo.done', schemaVersion: 1, declaredBy: ['m'] }] }],
    ['a role added', {}, { roles: [role, { key: 'editor', permissions: ['note:write'] }] }],
    ['a delegation added', {}, { delegations: [delegation(['note:read'])] }],
    ['a key added to a delegation', { delegations: [delegation(['note:read'])] }, { delegations: [delegation(['note:read', 'note:write'])] }],
    ['a delegation moved onto the own keys', { delegations: [delegation(['note:read'])] }, { delegations: [delegation('own')] }],
  ])('%s, inside the registry, is major', (_name, was, grown) => {
    const base = { permissions: [], roles: [role], ...was };
    const changes = pluginWidening(manifest({ registry: base }), manifest({ registry: { ...base, ...grown } }));
    expect(changes).toEqual([expect.objectContaining({ level: 'major', path: expect.stringMatching(/^registry\./) })]);
  });

  it('reads the same facts in another order as the same', () => {
    expect(pluginWidening(manifest({ outbound: ['a', 'b'], ownerGrants: ['x', 'y'] }), manifest({ outbound: ['b', 'a'], ownerGrants: ['y', 'x'] }))).toEqual([]);
  });

  it('is judged when either side says plugin, and not when neither does', () => {
    const grown = { outbound: ['api.example.com'] };
    expect(pluginWidening(manifest({}, false), manifest(grown, true)).map((c) => c.path)).toContain('outbound');
    expect(pluginWidening(manifest({}, true), manifest(grown, false)).map((c) => c.path)).toContain('outbound');
    expect(pluginWidening(manifest({}, false), manifest(grown, false))).toEqual([]);
  });

  it('reads a field the base lacks as absent, so the first host a plugin declares is growth', () => {
    expect(pluginWidening(manifest(), manifest({ outbound: ['api.example.com'] }))).toEqual([expect.objectContaining({ path: 'outbound' })]);
  });

  it('judges nothing when a manifest is missing or not JSON', () => {
    expect(pluginWidening(null, manifest())).toEqual([]);
    expect(pluginWidening(manifest(), 'not json')).toEqual([]);
  });

  it('moves classify() to major only when both manifests are given', () => {
    const art = { model: null, openapi: null, permissions: null };
    const base = { ...art, manifest: manifest() };
    const head = { ...art, manifest: manifest({ outbound: ['files.example.com'] }) };
    expect(classify(base, head)).toMatchObject({ bump: 'major', changes: [{ artifact: 'manifest', level: 'major' }] });
    expect(classify(art, art).bump).toBe('none');
    expect(classify(base, art).bump).toBe('none');
  });

  // `outbound: []` restricts direct egress to nothing; a manifest that omits `outbound` leaves egress
  // unenforced. Dropping a declared list lifts the restriction the admin reviewed, so it is growth.
  it('ranks dropping a declared outbound list major, an empty one included, and not an omitted one staying omitted', () => {
    for (const declared of [[], ['a']]) {
      const [change] = pluginWidening(manifest({ outbound: declared }), manifest());
      expect(change).toMatchObject({ level: 'major', artifact: 'manifest', path: 'outbound', flagged: true });
      expect(change?.detail).toContain('no longer restricted');
    }
    expect(pluginWidening(manifest(), manifest())).toEqual([]);
  });
});

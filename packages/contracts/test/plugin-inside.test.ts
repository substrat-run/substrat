import { describe, expect, it } from 'vitest';
import { PLUGIN_FACET_MAX_BYTES, PLUGIN_FACET_PROTOCOL, pluginFacts, pluginFactsOf, pluginInsideDeclaration, pluginInsideProblems, type PluginFacts } from '../src/index.js';

/** D-84: the one judge of a release that carries a plugin for inside its host, for the push and the control plane. */
const role = (key: string, holder?: 'system') => ({ key, permissions: ['note:read'], source: 'vertical', ...(holder ? { holder } : {}) });
const row = { type: 'object', properties: { id: { type: 'string' } }, required: ['id'], additionalProperties: false };
const release = {
  slug: 'acme/notes', version: '1.2.0', model: { plugin: true as const, offers: { '@notes/pad@1': { operations: { list: { operation: 'notes/list', output: row }, add: { operation: 'notes/add', output: row } } }, '@notes/all@1': {} } },
  registry: { roles: [role('writer'), role('robot', 'system')], offers: [{ contract: '@notes/pad@1', permissions: ['note:write', 'note:read'] }, { contract: '@notes/all@1', permissions: [] }] },
};
const declared = pluginInsideDeclaration.parse({ inside: true, roles: { member: ['writer'] } });
const facts = pluginFactsOf(release, declared.roles, PLUGIN_FACET_PROTOCOL);

describe('a plugin\'s release for inside its host', () => {
  it('has facts that say what the release says, under the app\'s bare name', () => {
    expect(pluginFacts.parse(JSON.parse(JSON.stringify(facts)))).toEqual(facts);
    expect(facts).toMatchObject({ plugin: 'notes', version: '1.2.0', offers: [
      { contract: '@notes/all@1', operations: {}, permissions: [] },
      { contract: '@notes/pad@1', operations: { add: { operation: 'notes/add', output: row }, list: { operation: 'notes/list', output: row } }, permissions: ['note:read', 'note:write'] },
    ] });
    expect(pluginInsideProblems(release, facts, 1)).toEqual([]);
  });

  const mapped = (roles: string[]): PluginFacts => pluginFacts.parse({ ...facts, hostRoles: { member: roles } });
  it.each<[string, typeof release | Omit<typeof release, 'model'>, PluginFacts, number, RegExp]>([
    ['an app that is no plugin', { ...release, model: { ...release.model, plugin: undefined } } as never, facts, 1, /does not say it is a plugin/],
    ['another app\'s facts', { ...release, slug: 'acme/board' }, facts, 1, /another plugin than/],
    ['another version\'s', { ...release, version: '1.2.1' }, facts, 1, /another version than/],
    ['wider roles', { ...release, registry: { ...release.registry, roles: [role('writer')] } }, facts, 1, /another roles than/],
    ['an offer it does not make', { ...release, registry: { ...release.registry, offers: [] } }, facts, 1, /another offers than/],
    ['a member served by another operation', { ...release, model: { ...release.model, offers: { '@notes/pad@1': { operations: { list: { operation: 'notes/all', output: row } } } } } } as never, facts, 1, /another offers than/],
    ['a member said to answer something else', release, { ...facts, offers: facts.offers.map((o) => ({ ...o, operations: Object.fromEntries(Object.entries(o.operations).map(([m, s]) => [m, { ...s, output: {} }])) })) }, 1, /another offers than/],
    ['a protocol not known here', release, { ...facts, protocol: PLUGIN_FACET_PROTOCOL + 1 }, 1, /package it again/],
    ['a role it does not have', release, mapped(['admin']), 1, /no role of its own/],
    ['a role no person may hold', release, mapped(['robot']), 1, /no person may hold/],
    ['a module over the limit', release, facts, PLUGIN_FACET_MAX_BYTES + 1, /over the \d+ a host's script may hold/],
    ['an empty module', release, facts, 0, /is empty/],
  ])('is refused for %s', (_what, of, said, bytes, why) => {
    expect(pluginInsideProblems(of, said, bytes)).toEqual([expect.stringMatching(why)]);
  });

  it.each([{ inside: false, roles: { member: ['writer'] } }, { inside: true }, { inside: true, roles: {} }, { inside: true, roles: { member: [] } }, { inside: true, roles: { member: ['writer'] }, role: {} }])(
    'a declaration that says less, or something unknown, is refused: %j',
    (declaration) => expect(pluginInsideDeclaration.safeParse(declaration).success).toBe(false),
  );
});

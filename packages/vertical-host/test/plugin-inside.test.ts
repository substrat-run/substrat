/**
 * D-84: what the door holds a call to a plugin inside the app to, over a stand-in for the app's host. The same calls
 * through Todo and Notes, with a session, are `demos/todo/test/workerd-plugin-inside/`'s.
 */
import { afterAll, beforeAll, expect, it } from 'vitest';
import { PLATFORM_PLUGINS_KEY, pluginInstalled, principalId, scopeId, tenantId, type CarriedPlugin } from '@substrat-run/contracts';
import { ulid } from '@substrat-run/kernel';
import { callPluginAsPerson, type PluginDoorHost } from '../src/plugin-inside.js';

const [ada, bob] = [principalId.parse(ulid()), principalId.parse(ulid())];
const at = { tenantId: tenantId.parse(ulid()), scopeId: scopeId.parse(ulid()) };
const PAD = '@acme/pad@1';
const installed = pluginInstalled.parse({ plugin: 'pad@1', scopeId: ulid(), app: 'desk', contracts: [PAD], resolve: 'desk/resolve-person' });
const slot = globalThis as unknown as Record<symbol, unknown>;

beforeAll(() => {
  slot[Symbol.for(PLATFORM_PLUGINS_KEY)] = {
    'pad@1': {
      plugin: 'pad', version: '1.0.0', protocol: 1, digest: 'd', text: '', roles: [], hostRoles: { member: ['writer'] },
      offers: [
        { contract: PAD, operations: { list: 'pad/list' }, permissions: ['pad:read', 'pad:write'] },
        { contract: '@acme/admin@1', operations: { wipe: 'pad/wipe' }, permissions: ['pad:wipe'] },
      ],
    } as unknown as CarriedPlugin,
  };
});
afterAll(() => void delete slot[Symbol.for(PLATFORM_PLUGINS_KEY)]);

/** The app's host, which answers `person` to who the login is, and keeps what reached the plugin's scope. */
function call(person: object | null, over: { member?: string; keys?: string[] } = {}) {
  const reached: unknown[][] = [];
  const host: PluginDoorHost = {
    verticalInvokeLocal: async () => ({ person }),
    forPlugin: () => ({
      getScope: async (principal: unknown, _t: unknown, _s: unknown, options: { delegation: { bound: unknown; roles: unknown } }) => {
        reached.push([principal, options.delegation.bound, options.delegation.roles]);
        return { invoke: async () => 'answer' };
      },
    }) as never,
  };
  const answer = callPluginAsPerson(host, at, { principal: ada, issuer: null, sub: 'ada-sub', verifiedEmail: null }, installed, { contract: PAD, member: over.member ?? 'list', input: {}, keys: over.keys });
  return { answer, reached };
}

it.each<[string, object | null]>([
  ['another person than the one signed in', { id: bob, status: 'active', roles: ['member'] }],
  ['a person who is not active', { id: ada, status: 'blocked', roles: ['member'] }],
  ['nobody', null],
  ['a role the plugin gives nothing for', { id: ada, status: 'active', roles: ['guest', 'constructor'] }],
])('reaches no plugin when the app answers %s', async (_what, person) => {
  const { answer, reached } = call(person);
  await expect(answer).rejects.toMatchObject({ code: 'forbidden' });
  expect(reached).toEqual([]);
});

it('carries the keys of the one contract it calls through, or fewer, and the roles the app\'s are worth', async () => {
  const known = { id: ada, status: 'active', roles: ['member'] };
  const whole = call(known);
  expect(await whole.answer).toBe('answer');
  expect(whole.reached).toEqual([[ada, [{ contract: PAD, keys: ['pad:read', 'pad:write'] }], ['writer']]]);
  const less = call(known, { keys: ['pad:read', 'pad:wipe'] });
  await less.answer;
  expect(less.reached[0]![1]).toEqual([{ contract: PAD, keys: ['pad:read'] }]);
  const other = call(known, { member: 'wipe' });
  await expect(other.answer).rejects.toMatchObject({ code: 'not_found' });
  expect(other.reached).toEqual([]);
});

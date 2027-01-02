import { describe, expect, it } from 'vitest';
import type { PlatformActorId } from '@substrat-run/contracts';
import { verticalConnectorDepsFor } from '../src/vertical-connectors.js';

/** D-91: the mark that puts a connector's call through the gate is the control plane's, and comes with its policy. */
describe("a connector's call into a release on the platform's host", () => {
  const digest = 'a'.repeat(64);
  const target = { deploymentRef: 'v-acme-1', slug: 'acme', tenantId: '01JZ0000000000000000TEN001', scopeId: null, hosts: ['api.crm.example'] };
  const sentFor = async (record: () => unknown, policy: () => unknown = () => null) => {
    const sent: unknown[] = [];
    const env = {
      CONNECTOR_CALLS: { call: async (t: unknown) => (sent.push(t), { status: 200, body: {} }) },
      CONTROL_PLANE: { idFromName: (n: string) => n, get: () => ({ deploymentPlatformHost: async () => record() }) },
    };
    const deps = verticalConnectorDepsFor(env as never, { admin: { egressPolicyOf: async () => policy() } } as never, 'actor' as PlatformActorId);
    const failed = await deps.call(target, {} as never).then(() => null, (e: Error) => e.message);
    return { sent, failed };
  };

  it.each<[string, unknown, unknown, unknown]>([
    ["the team's own list", { verticalSlug: 'acme', digest }, { deny: ['a.example'] }, { digest, egressPolicy: { deny: ['a.example'] } }],
    ['no list', { verticalSlug: 'acme', digest }, null, { digest, egressPolicy: null }],
    ['a list that is not one, never read as none', { verticalSlug: 'acme', digest }, undefined, { digest, egressPolicy: 'unreadable' }],
  ])('carries the build with %s', async (_, record, policy, hostRelease) => {
    expect((await sentFor(() => record, () => policy)).sent).toEqual([{ ...target, hostRelease }]);
  });

  it.each([["a script of the app's own", { verticalSlug: 'acme', digest: null }], ['a script with no record', undefined]])('is unchanged for %s', async (_, record) => {
    expect((await sentFor(() => record)).sent).toEqual([target]);
  });

  it.each<[string, () => unknown]>([
    ['the record is of another app', () => ({ verticalSlug: 'other', digest })],
    ['the directory cannot be read', () => { throw new Error('away'); }],
  ])('is not made when %s', async (_, record) => {
    expect(await sentFor(record)).toEqual({ sent: [], failed: expect.any(String) });
  });
});

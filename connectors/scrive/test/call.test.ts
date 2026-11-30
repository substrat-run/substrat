import { describe, expect, it } from 'vitest';
import { ulid } from '@substrat-run/kernel';
import { ScriveMock, runScriveCall } from '../src/index.js';

/**
 * Scrive over the one call contract (#3377): what `runScriveCall` admits, and what it answers. The
 * dispatch it runs is the connector's own, driven in `dispatch.test.ts` and, through the control
 * plane's registration, in `apps/control-plane/test/connectors.test.ts`.
 */
describe('scrive over the call contract', () => {
  const BASE = 'https://api-testbed.scrive.test';
  const SECRET = { clientId: 'ci', clientSecret: 'cs', tokenId: 'ti', tokenSecret: 'ts' };
  const tenant = ulid();
  const dispatch = {
    role: 'dispatch',
    provider: 'scrive',
    connection: { id: ulid(), tenantId: tenant, vertical: 'meridian', provider: 'scrive', externalAccountRef: null, expiresAt: null, secret: SECRET },
    scopeId: ulid(),
    binding: null,
    event: {
      id: ulid(),
      type: 'protocol.voided',
      schemaVersion: 1,
      occurredAt: '2026-11-18T09:00:00.000Z',
      tenantId: tenant,
      scopeId: ulid(),
      actor: ulid(),
      entity: { entityType: 'protocol', entityId: 'inst-1' },
      piiClass: 'none',
      payload: { instanceId: 'inst-1' },
    },
    state: [],
  };

  it.each([
    ['a body that is no call', { role: 'probe-candidate' }, /not a connector call/],
    ['another provider', { role: 'probe-candidate', provider: 'fortnox', secret: SECRET, config: { baseUrl: BASE } }, /serves scrive, not fortnox/],
    ['a dispatch handed no live ledger or delivery doors', dispatch, /dispatch is not served by the scrive connector here/],
    ['a probe that names no provider base', { role: 'probe-candidate', provider: 'scrive', secret: SECRET }, /names its provider base/],
  ])('refuses %s as the platform\'s failure, calling nothing', async (_, body, error) => {
    const answer = await runScriveCall(body, {
      fetch: async () => {
        throw new Error('no provider call is expected');
      },
    });
    expect(answer).toEqual({ status: 400, body: { error: expect.stringMatching(error) } });
  });

  it('answers a candidate probe with its verdict, and each provider call as a use', async () => {
    const mock = new ScriveMock();
    const answer = await runScriveCall({ role: 'probe-candidate', provider: 'scrive', secret: SECRET, config: { baseUrl: BASE } }, { fetch: mock.fetch });
    expect(answer).toMatchObject({ status: 200, body: { ok: true, result: { ok: true, refused: false }, state: [], uses: [{ ok: true, status: 200 }] } });
  });
});

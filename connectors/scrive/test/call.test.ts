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

  const activity = {
    role: 'activity',
    provider: 'scrive',
    connection: dispatch.connection,
    state: [],
    source: 'ledger',
    live: false,
    config: { baseUrl: BASE },
  };

  it.each([
    ['a body that is no call', { role: 'probe-candidate' }, /not a connector call/],
    ['another provider', { role: 'probe-candidate', provider: 'fortnox', secret: SECRET, config: { baseUrl: BASE } }, /serves scrive, not fortnox/],
    ['a dispatch handed no live ledger or delivery doors', dispatch, /dispatch is not served by the scrive connector here/],
    ['an activity read handed no live ledger', { ...activity, source: 'provider' }, /activity is not served by the scrive connector here/],
    ['a reconcile handed no live ledger or scope doors', { role: 'reconcile', provider: 'scrive', connection: dispatch.connection, scopeId: dispatch.scopeId, record: 'inst-1', state: [], config: { baseUrl: BASE } }, /reconcile is not served by the scrive connector here/],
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

  it('answers an activity read with the provider’s archive, read through the call’s connection, its ledger handed beside it', async () => {
    const mock = new ScriveMock();
    await mock.fetch(`${BASE}/api/v2/documents/new`, { method: 'POST', headers: { authorization: 'oauth_signature_method="PLAINTEXT"' } });
    const ledger = { get: async () => undefined, put: async () => {}, list: async () => [] };
    const answer = await runScriveCall({ ...activity, source: 'provider' }, { fetch: mock.fetch, state: ledger });
    expect(answer).toMatchObject({
      status: 200,
      body: { ok: true, result: { source: 'provider', live: true, entries: [{ facts: expect.arrayContaining([{ label: 'Sent from', value: 'elsewhere in this Scrive account' }]) }] }, state: [], uses: [{ ok: true, status: 200 }] },
    });
  });

  it('refuses a reconcile of a row the ledger lacks, or of one sent from another scope than the call’s, before Scrive is asked', async () => {
    const sentFrom = ulid();
    const row = { instanceId: 'inst-1', scopeId: sentFrom, documentId: 'doc-1', parties: [] };
    const ledger = { get: async (key: string) => (key === 'scrive:dispatch:inst-1' ? row : undefined), put: async () => {}, list: async () => [] };
    const landing = {
      scope: async () => {
        throw new Error('no landing is expected');
      },
      attachments: async () => {
        throw new Error('no landing is expected');
      },
    };
    const call = (record: string, scopeId: string) =>
      runScriveCall(
        { role: 'reconcile', provider: 'scrive', connection: dispatch.connection, scopeId, record, state: [], config: { baseUrl: BASE } },
        {
          fetch: async () => {
            throw new Error('no provider call is expected');
          },
          state: ledger,
          landing,
        },
      );
    expect(await call('inst-1', ulid())).toEqual({ status: 200, body: { ok: false, refused: true, error: expect.stringMatching(`was sent from scope ${sentFrom}`), uses: [] } });
    expect(await call('inst-2', sentFrom)).toEqual({ status: 200, body: { ok: false, refused: true, error: expect.stringMatching(/no scrive dispatch recorded for instance inst-2/), uses: [] } });
  });
});

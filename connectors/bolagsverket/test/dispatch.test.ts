import { describe, expect, it } from 'vitest';
import { fetchLikeOf } from '@substrat-run/kernel';
import { BOLAGSVERKET_LOOKUP_REQUESTED, declareBolagsverketConnector } from '../src/dispatch.js';
import { runBolagsverketCall } from '../src/remote.js';
import { ACTIVE, API_BASE, CREDENTIAL, TOKEN_URL, fakeFetch, type Reply } from './fixture.js';

const TENANT = '01J00000000000000000000000';
const SCOPE = '01J00000000000000000000001';
const CONN = '01J00000000000000000000009';
const NOW = Date.UTC(2026, 10, 18, 9, 0, 0);
const SUBJECT = { entityType: 'customer', entityId: 'cust-1' };
const OPERATION = 'crm/record-organisation-lookup';

/** The binding as the call contract carries it: the platform holds it and hands it in. */
const BINDING = { scopeId: SCOPE, operation: OPERATION, permission: 'organisation:record', options: {}, declared: {}, boundAt: new Date(NOW).toISOString() };

/**
 * One lookup as the control plane makes it: a `dispatch` call over the contract, handed the opened
 * connection, the binding and a door into the event's scope, and nothing of the platform.
 */
function world(api: Reply[], opts: { token?: Reply; binding?: typeof BINDING | null } = {}) {
  const fake = fakeFetch(api, opts.token);
  const landed: { connectionId: string; scopeId: string; operation: string; input: unknown }[] = [];
  const run = (organisationNumber: string, type = BOLAGSVERKET_LOOKUP_REQUESTED) =>
    runBolagsverketCall(
      {
        role: 'dispatch',
        provider: 'bolagsverket',
        connection: { id: CONN, tenantId: TENANT, vertical: 'todo', provider: 'bolagsverket', externalAccountRef: null, expiresAt: null, secret: CREDENTIAL },
        scopeId: SCOPE,
        binding: opts.binding === undefined ? BINDING : opts.binding,
        event: {
          id: '01J0000000000000000000000E',
          type,
          schemaVersion: 1,
          tenantId: TENANT,
          scopeId: SCOPE,
          entity: { entityType: 'customer', entityId: 'cust-1' },
          piiClass: 'none',
          actor: '01J0000000000000000000000A',
          occurredAt: new Date(NOW).toISOString(),
          payload: { requestId: 'req-1', organisationNumber, subject: SUBJECT },
        },
        state: [],
      },
      {
        fetch: fetchLikeOf(fake.fetch),
        config: { tokenUrl: TOKEN_URL, apiBase: API_BASE, environment: 'test' },
        now: () => NOW,
        rethrow: true,
        scope: async (connectionId, scopeId) => ({
          invoke: async (operation, input) => {
            landed.push({ connectionId, scopeId, operation, input });
            return {};
          },
        }),
      },
    );
  return { fake, landed, run };
}

const base = { requestId: 'req-1', subject: SUBJECT, connectionId: CONN, checkedAt: new Date(NOW).toISOString() };

describe('the Bolagsverket lookup, dispatched over the call contract', () => {
  it.each([
    ['a registered organisation as found', { status: 200, body: ACTIVE }, 'found', { exists: true, orgnr: '5560000001', name: 'Exempelbolaget Ö AB', status: 'active' }],
    ['a number the register does not know as not found', { status: 404, body: { message: 'Not found' } }, 'not_found', { exists: false, orgnr: '5560000001' }],
  ])('lands %s, through the bound operation, as the connection, and reports each call as a use', async (_, reply, outcome, result) => {
    const { landed, run } = world([reply]);
    const answer = await run('556000-0001');
    expect(answer).toEqual({ status: 200, body: { ok: true, result: null, state: [], uses: [expect.objectContaining({ ok: true }), expect.objectContaining({ status: reply.status })] } });
    expect(landed).toEqual([
      { connectionId: CONN, scopeId: SCOPE, operation: OPERATION, input: { ...base, outcome, reason: null, result: expect.objectContaining(result) } },
    ]);
  });

  it('lands a personnummer as invalid without sending anything, and does not echo it', async () => {
    const { fake, landed, run } = world([]);
    await run('811218-9876');
    expect(fake.calls).toEqual([]);
    expect(landed.map((l) => l.input)).toEqual([{ ...base, outcome: 'invalid', result: null, reason: 'personnummer' }]);
    expect(JSON.stringify(landed)).not.toContain('811218');
  });

  it('lands a refused client as refused, then fails with the provider status so the drain stops retrying', async () => {
    const { landed, run } = world([], { token: { status: 401, body: { error: 'invalid_client' } } });
    await expect(run('5560000001')).rejects.toMatchObject({ code: 'refused', status: 401 });
    expect(landed.map((l) => l.input)).toEqual([{ ...base, outcome: 'refused', result: null, reason: expect.any(String) }]);
  });

  it('lands nothing on a rate limit and throws at once, leaving the back-off to the drain', async () => {
    const { landed, run } = world([{ status: 429, body: '', headers: { 'Retry-After': '30' } }]);
    await expect(run('5560000001')).rejects.toMatchObject({ code: 'rate_limited' });
    expect(landed).toEqual([]);
  });

  it('throws before calling the provider when the scope has no landing bound', async () => {
    const { fake, landed, run } = world([], { binding: null });
    await expect(run('5560000001')).rejects.toThrow(/no Bolagsverket landing is bound/);
    expect(fake.calls).toEqual([]);
    expect(landed).toEqual([]);
  });

  it('ignores an event it does not route, calling and landing nothing', async () => {
    const { fake, landed, run } = world([]);
    expect(await run('5560000001', 'crm.something-else')).toMatchObject({ status: 200, body: { ok: true } });
    expect(fake.calls).toEqual([]);
    expect(landed).toEqual([]);
  });
});

describe('declareBolagsverketConnector', () => {
  it('routes the request event to the bolagsverket provider, and refuses to run it locally', async () => {
    const registered: { id: string; eventType: string; handler: () => Promise<void>; provider?: string }[] = [];
    declareBolagsverketConnector({
      registerConnector: (id, eventType, handler, options) =>
        void registered.push({ id, eventType, handler: handler as () => Promise<void>, provider: options?.provider }),
    });
    expect(registered).toMatchObject([{ eventType: BOLAGSVERKET_LOOKUP_REQUESTED, provider: 'bolagsverket' }]);
    await expect(registered[0]!.handler()).rejects.toThrow(/routing only/);
  });
});

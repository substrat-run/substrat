import { afterEach, describe, expect, it } from 'vitest';
import { connectionId } from '@substrat-run/contracts';
import { ConnectorRefusal, ulid } from '@substrat-run/kernel';
import { attributeFailure, isTerminalDispatchFailure } from '@substrat-run/control-plane-api';
import { runStripeCall, stripeFailureOf } from '../src/index.js';
import { StripeApiError } from '../src/api.js';
import { StripeMock } from '../src/mock.js';
import { world, type World } from './world.js';

/**
 * A failed Stripe call answered over the contract with what the drain decides from (#3377): the
 * status, who refused (#841) and the taxonomy code, rather than its throw handed back in process.
 * Only a `reconcile` still throws, for the sweep's pass door (`checkout.test.ts`).
 */
let w: World | undefined;
afterEach(() => {
  w?.close();
  w = undefined;
});

/** What a rejected promise rejected with. */
const caught = async (run: () => Promise<unknown>): Promise<unknown> => run().then(() => expect.unreachable('it did not fail'), (e: unknown) => e);

describe('stripeFailureOf (#3377)', () => {
  it.each([
    ['a status Stripe answered', new StripeApiError('Stripe account failed (409)', 409), { status: 409, origin: 'provider' }],
    ['a taxonomy code', Object.assign(new Error('permission denied'), { code: 'permission_denied', status: 403 }), { status: 403, origin: 'platform', code: 'permission_denied' }],
    ['a ControlPlaneError', Object.assign(new Error('permission denied: payment:record'), { name: 'ControlPlaneError', status: 403 }), { status: 403, origin: 'platform' }],
    ['nothing to read', new ConnectorRefusal('a Stripe binding takes no options'), { origin: 'unknown' }],
  ])('reads %s', (_, error, facts) => {
    expect(stripeFailureOf(error)).toEqual(facts);
  });
});

describe('stripe connector — a failed call answers its facts (#3377)', () => {
  it('answers a refused bind rather than throwing it, whatever rethrow says', async () => {
    const mock = new StripeMock();
    const call = {
      role: 'bind',
      provider: 'stripe',
      connection: { id: connectionId.parse(ulid()), tenantId: ulid(), vertical: 'shop', provider: 'stripe', externalAccountRef: null, expiresAt: null, secret: mock.secret },
      scopeId: ulid(),
      options: { window: 30 },
    };
    expect(await runStripeCall(call, { fetch: mock.fetch, rethrow: true })).toEqual({
      ok: false,
      refused: true,
      error: 'a Stripe binding takes no options; it was given window',
      uses: [],
      origin: 'unknown',
    });
  });

  it('settles a bind the connector refused as the thrown refusal settled', async () => {
    const mock = new StripeMock();
    w = await world(mock);
    const failed = await caught(() => w!.bind({ window: 30 }));
    expect(failed).toMatchObject({ name: 'ConnectorCallFailed', refused: true, message: 'a Stripe binding takes no options; it was given window' });
    const thrown = new ConnectorRefusal('a Stripe binding takes no options; it was given window');
    expect(attributeFailure(failed)).toEqual(attributeFailure(thrown));
    expect(isTerminalDispatchFailure(failed)).toBe(isTerminalDispatchFailure(thrown));
  });

  it("settles a stored connection's failed probe with the status and attribution the thrown StripeApiError had", async () => {
    const mock = new StripeMock();
    w = await world(mock, { keyed: true });
    // A stored key Stripe's own schema refuses fails before anything is asked of Stripe. Keyed on an
    // account of its own, as every Stripe connection since #3211 is, so it sits beside the world's.
    const id = connectionId.parse(ulid());
    const account = 'acct_1Broken:test';
    await w.host.admin.createConnection(w.staff, { id, tenantId: w.tenantId, vertical: 'shop', provider: 'stripe', label: 'Broken', externalAccountRef: account, secret: { secretKey: 'pk_test_51Fixture' } });
    const before = mock.requests.length;
    const failed = await caught(() => w!.probeRow({ id, tenantId: w!.tenantId, vertical: 'shop', externalAccountRef: account }));
    expect(failed).toMatchObject({ name: 'ConnectorCallFailed', status: 400, origin: 'provider', message: expect.stringMatching(/^incomplete Stripe credential: /) });
    const thrown = new StripeApiError((failed as Error).message, 400);
    expect(attributeFailure(failed)).toEqual(attributeFailure(thrown));
    expect(isTerminalDispatchFailure(failed)).toBe(isTerminalDispatchFailure(thrown));
    expect(mock.requests.length).toBe(before);
  });
});

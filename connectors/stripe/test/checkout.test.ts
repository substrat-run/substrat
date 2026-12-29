import { afterEach, describe, expect, it } from 'vitest';
import { scopeId } from '@substrat-run/contracts';
import { ulid, type FetchLike } from '@substrat-run/kernel';
import { connectionStateOf, firstPartyConnectionDoor, firstPartyPassReturnDoor } from '@substrat-run/control-plane-api';
import { STRIPE_API_VERSION, STRIPE_WEBHOOK_EVENTS, StripeApi, StripeCheckoutRefusal, prepareStripeCandidate, runStripeCall, stripeReturnCalls, stripeSweepPass, sweepStripe } from '../src/index.js';
import { StripeMock } from '../src/mock.js';
import { CALLBACK_BASE, world, type World } from './world.js';

/**
 * The payment round trip against `StripeMock`: a bound scope opens a checkout, Stripe's webhook (or
 * the sweep) finds the outcome, and each new status lands once, in the neutral payment shape,
 * through the vertical's own operation as the connection itself.
 */
let w: World | undefined;
/** Every hold a test opened, released in teardown so a failing assertion never leaves a call hanging. */
const holds: (() => void)[] = [];
afterEach(() => {
  for (const release of holds.splice(0)) release();
  w?.close();
  w = undefined;
});

/**
 * Holds the first `count` calls opening a checkout session at Stripe (every one, by default) until
 * `release()`. `entered` resolves when the first held call is reached, so a test waits for that exact
 * call rather than a number of ticks.
 */
function holdSessionOpens(world: World, mock: StripeMock, count = Infinity) {
  let release!: () => void;
  const held = new Promise<void>((r) => (release = r));
  holds.push(release);
  let entered!: () => void;
  const reached = new Promise<void>((r) => (entered = r));
  const direct = mock.fetch;
  let left = count;
  world.options.fetch = (async (url: string, init?: { method?: string }) => {
    if (init?.method === 'POST' && url.endsWith('/v1/checkout/sessions') && left-- > 0) {
      entered();
      await held;
    }
    return direct(url, init as never);
  }) as typeof direct;
  return { entered: reached, release };
}

const posts = (mock: StripeMock) => mock.requests.filter((r) => r.startsWith('POST'));

describe('stripe connector — binding a scope over the contract (#3377)', () => {
  it('refuses a binding that carries options, keeping nothing and calling Stripe for nothing', async () => {
    const mock = new StripeMock();
    w = await world(mock);
    await expect(w.bind({ window: 30 })).rejects.toThrow(/a Stripe binding takes no options; it was given window/);
    expect(await w.host.admin.getConnectorState(w.connId, `stripe:binding:${w.scopeId}`)).toBeUndefined();
    expect(mock.requests).toEqual([]);
  });
});

describe('stripe connector — the sweep over the contract (#3377)', () => {
  it('re-reads each outstanding checkout as one reconcile call for the scope its row names, asking an unpinned key’s account once a pass', async () => {
    const mock = new StripeMock();
    w = await world(mock);
    await w.bind();
    const first = await w.checkout({ reference: 'order-1' });
    w.clock.ms += 1000;
    const second = await w.checkout({ reference: 'order-2' });
    // Stored with no account, as a key stored before pinning is: the account is Stripe's to name.
    await w.overwriteKey({ secretKey: mock.secretKey });
    mock.pay(first.checkoutId);
    const before = mock.requests.length;

    expect(await w.sweep()).toMatchObject({ checked: 2, webhook: 'registered', failed: [] });
    expect(w.served).toEqual([
      { role: 'reconcile', scopeId: w.scopeId, record: first.checkoutId },
      { role: 'reconcile', scopeId: w.scopeId, record: second.checkoutId },
    ]);
    expect(w.landed.filter((c) => c.status === 'paid').map((c) => c.checkoutId)).toEqual([first.checkoutId]);
    // The webhook check and both calls share the pass's answer, as one pass reading every row did.
    expect(mock.requests.slice(before).filter((r) => r === 'GET /v1/account')).toHaveLength(1);
  });

  it('leaves the checkouts of a scope nothing can land in unread (#4141)', async () => {
    w = await world(new StripeMock());
    await w.bind();
    await w.checkout({ reference: 'order-1' });
    // Left unread, not gone: `missing` is what Stripe no longer has.
    expect(await w.sweep(new Set([w.scopeId]))).toMatchObject({ checked: 0, missing: 0, failed: [] });
    expect(w.served).toEqual([]);
  });

  // D-73's state half: each call carries its checkout row and its scope's binding, and its write of the row
  // comes back as a compare-and-swap over what it was carried, which the platform applies. Answered, the
  // call is handed no door into its scope and the platform lands what it answers too.
  it.each([
    ['carries each reconcile its rows', { carried: true }],
    ['lands what each carried reconcile answers', { answered: true }],
  ] as const)('%s and applies the row it answers as a swap, so a later sweep lands nothing again', async (_, mode) => {
    const mock = new StripeMock();
    w = await world(mock, mode);
    await w.bind();
    const { checkoutId } = await w.checkout({ reference: 'order-1' });
    mock.pay(checkoutId);

    expect(await w.sweep()).toMatchObject({ checked: 1, landed: 1, failed: [] });
    expect(w.landed.map((c) => [c.checkoutId, c.status])).toEqual([[checkoutId, 'paid']]);
    expect(await connectionStateOf(w.host.admin, w.connId).get(`stripe:checkout:${checkoutId}`)).toMatchObject({ landed: 'paid' });
    await w.sweep();
    expect(w.landed).toHaveLength(1);
  });

  it.each([
    ['carried', { carried: true }, /binding changed while checkout/],
    // Answered, the platform holds the rows the call was carried, and the binding is one of them.
    ['answered', { answered: true }, /stripe:binding:.* moved while the call ran/],
  ] as const)('refuses a %s landing whose scope was unbound while Stripe was read: nothing lands and its row is not swapped', async (_, mode, refusal) => {
    const mock = new StripeMock();
    w = await world(mock, mode);
    await w.bind();
    const { checkoutId } = await w.checkout({ reference: 'order-1' });
    mock.pay(checkoutId);
    const ledger = connectionStateOf(w.host.admin, w.connId);
    const before = await ledger.get(`stripe:checkout:${checkoutId}`);
    // The operator unbinds the scope while the call waits on Stripe's answer for the session.
    const direct = w.options.fetch;
    w.options.fetch = (async (url: string, init?: { method?: string }) => {
      const answer = await direct(url, init as never);
      if ((init?.method ?? 'GET') === 'GET' && url.includes(`/v1/checkout/sessions/${checkoutId}`)) {
        await w!.host.admin.putConnectorState(w!.connId, `stripe:binding:${w!.scopeId}`, null);
      }
      return answer;
    }) as typeof direct;

    const swept = await w.sweep();
    expect(swept.landed).toBe(0);
    expect(swept.failed).toEqual([expect.objectContaining({ scopeId: w.scopeId, error: expect.stringMatching(refusal) })]);
    expect(w.landed).toEqual([]);
    expect(await ledger.get(`stripe:checkout:${checkoutId}`)).toEqual(before);
  });

  it('holds a reconcile call to its one scope, and serves none without the ledger and the scope’s door', async () => {
    const mock = new StripeMock();
    w = await world(mock);
    await w.bind();
    const { checkoutId } = await w.checkout();
    mock.pay(checkoutId);
    const before = mock.requests.length;
    const call = {
      role: 'reconcile',
      provider: 'stripe',
      connection: { id: w.connId, tenantId: w.tenantId, vertical: 'shop', provider: 'stripe', externalAccountRef: null, expiresAt: null, secret: mock.secret },
      scopeId: scopeId.parse(ulid()),
      record: checkoutId,
      state: [],
    };
    const landing = { state: connectionStateOf(w.host.admin, w.connId), scope: () => Promise.reject(new Error('no scope door is opened')) };
    // Answered, never thrown (#3377): the refusal is the platform's to rebuild.
    expect(await runStripeCall(call, { fetch: mock.fetch, landing })).toEqual({
      ok: false,
      refused: true,
      error: expect.stringMatching(/lands in another scope/),
      uses: [],
      origin: 'unknown',
    });
    await expect(runStripeCall({ ...call, scopeId: w.scopeId }, { fetch: mock.fetch })).rejects.toThrow(/reconcile is not served/);
    expect(mock.requests.length).toBe(before);
    expect(w.landed).toEqual([]);
  });

  it('answers a failed reconcile with its status and who failed, and never with a key in its words', async () => {
    const mock = new StripeMock();
    w = await world(mock);
    await w.bind();
    const { checkoutId } = await w.checkout();
    const call = {
      role: 'reconcile',
      provider: 'stripe',
      connection: { id: w.connId, tenantId: w.tenantId, vertical: 'shop', provider: 'stripe', externalAccountRef: null, expiresAt: null, secret: mock.secret },
      scopeId: w.scopeId,
      record: checkoutId,
      state: [],
    };
    const landing = { state: connectionStateOf(w.host.admin, w.connId), scope: () => Promise.reject(new Error('no scope door is opened')) };
    // A failure whose words carry the key it was made with: a network layer echoing the request, say.
    const failing: FetchLike = async () => {
      throw Object.assign(new Error(`upstream refused the request made with ${mock.secret.secretKey}`), { status: 502 });
    };
    const answer = await runStripeCall(call, { fetch: failing, landing });
    expect(answer).toEqual({ ok: false, refused: false, error: expect.stringMatching(/upstream refused/), uses: [], status: 502, origin: 'provider' });
    expect(JSON.stringify(answer)).not.toContain(mock.secret.secretKey);
    expect(w.landed).toEqual([]);
  });
});

describe('stripe connector — opening a checkout', () => {
  it('refuses a scope the connection is not bound to, before calling Stripe', async () => {
    const mock = new StripeMock();
    w = await world(mock);
    await expect(w.checkout()).rejects.toMatchObject({ status: 409, message: expect.stringMatching(/nowhere to land/) });
    expect(mock.requests).toEqual([]);
  });

  it('opens one session for the order in minor units, and registers the webhook endpoint once', async () => {
    const mock = new StripeMock();
    w = await world(mock);
    await w.bind();
    const answer = await w.checkout({ customerEmail: 'asa@example.com' });
    expect(answer).toEqual({
      connectionId: w.connId,
      checkoutId: expect.stringMatching(/^cs_test_/),
      url: expect.stringMatching(/^https:\/\/checkout\.stripe\.com\//),
      expiresAt: '2026-11-15T11:00:00.000Z',
      live: false,
    });
    expect((await w.checkout({ reference: 'order-30', expiresInMinutes: 30 })).expiresAt).toBe('2026-11-15T10:31:00.000Z');
    const session = mock.sessions.get(answer.checkoutId)!;
    // 2 × 99.50 + 50 SEK, in öre.
    expect(session).toMatchObject({ amount_total: 24900, currency: 'sek', client_reference_id: 'order-17', customer_email: 'asa@example.com' });
    expect(session.metadata).toEqual({ substrat_connection: w.connId, substrat_scope: w.scopeId, substrat_reference: 'order-17' });
    expect(mock.endpoints).toEqual([
      {
        id: expect.any(String),
        url: expect.stringMatching(new RegExp(`^${CALLBACK_BASE}/hooks/stripe/${w.connId}/[0-9a-f]{64}$`)),
        secret: expect.any(String),
        enabledEvents: [...STRIPE_WEBHOOK_EVENTS],
        apiVersion: STRIPE_API_VERSION,
      },
    ]);
    await w.checkout({ reference: 'order-18' });
    expect(mock.endpoints).toHaveLength(1);
  });

  it('answers the same open session for the same ask, and closes it for a changed one', async () => {
    const mock = new StripeMock();
    w = await world(mock);
    await w.bind();
    const first = await w.checkout();
    const sessionsBefore = posts(mock).filter((r) => r === 'POST /v1/checkout/sessions').length;
    expect(await w.checkout()).toEqual(first);
    expect(posts(mock).filter((r) => r === 'POST /v1/checkout/sessions')).toHaveLength(sessionsBefore);

    const changed = await w.checkout({ lines: [{ name: 'Mug', quantity: 3, unitAmount: '99.50' }] });
    expect(changed.checkoutId).not.toBe(first.checkoutId);
    expect(mock.sessions.get(first.checkoutId)!.status).toBe('expired');
    // The closed one's outcome reached the scope before the new one opened.
    expect(w.landed.map((c) => [c.checkoutId, c.status])).toEqual([
      [first.checkoutId, 'open'],
      [first.checkoutId, 'expired'],
    ]);
  });

  it('refuses a second ask for a reference while the first is still opening its session', async () => {
    const mock = new StripeMock();
    w = await world(mock);
    await w.bind();
    // Hold the first ask's call to Stripe open, so the second arrives mid-opening.
    const { release } = holdSessionOpens(w, mock);
    // Either may win the claim: the loser is refused without waiting, the winner waits on Stripe.
    const asks = [w.checkout(), w.checkout()];
    const refused = await Promise.any(asks.map((ask) => ask.then(() => Promise.reject(new Error('opened')), (err: unknown) => err)));
    expect(refused).toMatchObject({ status: 409, message: expect.stringMatching(/being opened/) });
    release();
    const settled = await Promise.allSettled(asks);
    const opened = settled.flatMap((r) => (r.status === 'fulfilled' ? [r.value] : []));
    expect(opened).toHaveLength(1);
    expect(mock.sessions.size).toBe(1);
    // Once opened, the claim holds the session, and the same ask is answered from it.
    expect((await w.checkout()).checkoutId).toBe(opened[0]!.checkoutId);
  });

  it('closes the session of an ask that stalled past its claim, rather than publish a second payable one', async () => {
    const mock = new StripeMock();
    w = await world(mock);
    await w.bind();
    const { entered, release } = holdSessionOpens(w, mock, 1);
    const stalled = w.checkout().catch((err: unknown) => err);
    // Only the stalled ask is running, so the one held call is its own: its claim is taken at the
    // current time, and the later ask starts only once it is. (A tick count raced under load: the
    // later ask could reach Stripe first and take the hold, and nothing would ever release it.)
    await entered;
    w.clock.ms += 3 * 60 * 1000; // past the claim
    const later = await w.checkout();
    release();
    expect(await stalled).toMatchObject({ status: 409, message: expect.stringMatching(/being opened/) });
    const sessions = [...mock.sessions.values()];
    expect(sessions.map((s) => [s.id === later.checkoutId, s.status])).toEqual(expect.arrayContaining([[true, 'open'], [false, 'expired']]));
    expect((await w.checkout()).checkoutId).toBe(later.checkoutId);
  });

  it.each([
    [{ currency: 'ISK', lines: [{ name: 'Mug', quantity: 1, unitAmount: '100' }] }, /does not charge in it/],
    [{ lines: [{ name: 'Mug', quantity: 1, unitAmount: '9.995' }] }, /never rounded/],
  ])('refuses money it would have to guess at: %j', async (over, why) => {
    const mock = new StripeMock();
    w = await world(mock);
    await w.bind();
    const err = await w.checkout(over).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(StripeCheckoutRefusal);
    expect(err).toMatchObject({ status: 400, message: expect.stringMatching(why) });
    expect(posts(mock)).toEqual([]);
  });
});

describe('stripe connector — opening a checkout over the contract (#3377)', () => {
  it('opens one session as one checkout call carrying its scope and the webhook origin, and answers the same ask from it', async () => {
    const mock = new StripeMock();
    w = await world(mock, { byCall: true });
    await w.bind();
    const answer = await w.checkout();
    expect(answer).toMatchObject({ connectionId: w.connId, checkoutId: expect.stringMatching(/^cs_test_/), live: false });
    expect(await w.checkout()).toEqual(answer);
    // The origin the endpoint is registered under reaches the connector only in the call's configuration.
    const call = { role: 'checkout', scopeId: w.scopeId, config: { callbackBase: CALLBACK_BASE } };
    expect(w.served).toEqual([call, call]);
    expect(mock.sessions.size).toBe(1);
    expect(mock.endpoints).toEqual([expect.objectContaining({ url: expect.stringMatching(new RegExp(`^${CALLBACK_BASE}/hooks/stripe/${w.connId}/`)) })]);
  });

  it('keeps a refusal’s own status through the call, so the relay answers the vertical as before', async () => {
    const mock = new StripeMock();
    w = await world(mock, { byCall: true });
    await expect(w.checkout()).rejects.toMatchObject({ status: 409, message: expect.stringMatching(/nowhere to land/) });
    await w.bind();
    const err = await w.checkout({ currency: 'ISK', lines: [{ name: 'Mug', quantity: 1, unitAmount: '100' }] }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(StripeCheckoutRefusal);
    expect(err).toMatchObject({ status: 400 });
    expect(posts(mock)).toEqual([]);
  });

  it('answers a refusal as its result and a failure with its status, neither thrown nor carrying a key, and only the refusal is the app’s to be told', async () => {
    const mock = new StripeMock();
    w = await world(mock, { byCall: true });
    await w.bind();
    const { reference, currency, lines, successUrl, cancelUrl } = w.order();
    const call = {
      role: 'checkout',
      provider: 'stripe',
      connection: { id: w.connId, tenantId: w.tenantId, vertical: 'shop', provider: 'stripe', externalAccountRef: null, expiresAt: null, secret: mock.secret },
      scopeId: w.scopeId,
      checkout: { reference, currency, lines, successUrl, cancelUrl },
      state: [],
    };
    const checkout = { state: connectionStateOf(w.host.admin, w.connId), scope: () => Promise.reject(new Error('no scope door is opened')) };
    const key = mock.secret.secretKey;
    /** Stripe answering a session open with `status`, in words that quote the key. */
    const answering = (status: number): FetchLike => async (url, init) =>
      init?.method === 'POST' && url.endsWith('/v1/checkout/sessions')
        ? (new Response(JSON.stringify({ error: { type: 'api_error', message: `no session for ${key}` } }), { status }) as never)
        : mock.fetch(url, init);

    const refused = await runStripeCall(call, { fetch: answering(400), checkout });
    expect(refused).toEqual({ ok: true, result: { refusal: { status: 400, error: expect.stringMatching(/^Stripe refused the checkout: .*no session for/) } }, state: [], uses: [] });
    const failed = await runStripeCall(call, { fetch: answering(500), checkout });
    expect(failed).toEqual({ ok: false, refused: false, error: expect.stringMatching(/no session for/), uses: [], status: 500, origin: 'provider' });
    expect(JSON.stringify([refused, failed])).not.toContain(key);

    // Through the platform's door: the refusal is rebuilt for the relay to show, the failure is not one.
    w.options.fetch = answering(500);
    const err = await w.checkout().catch((e: unknown) => e);
    expect(err).not.toBeInstanceOf(StripeCheckoutRefusal);
    expect(err).toMatchObject({ name: 'ConnectorCallFailed', status: 500 });
  });

  it('serves a checkout call only for Stripe, and only with the ledger and the scope’s door', async () => {
    const mock = new StripeMock();
    w = await world(mock);
    const call = {
      role: 'checkout',
      provider: 'stripe',
      connection: { id: w.connId, tenantId: w.tenantId, vertical: 'shop', provider: 'stripe', externalAccountRef: null, expiresAt: null, secret: mock.secret },
      scopeId: w.scopeId,
      checkout: { reference: 'order-1', currency: 'SEK', lines: [{ name: 'Mug', quantity: 1, unitAmount: '10' }], successUrl: 'https://shop.example.com/paid', cancelUrl: 'https://shop.example.com/cart' },
      state: [],
    };
    await expect(runStripeCall(call, { fetch: mock.fetch })).rejects.toThrow(/checkout is not served/);
    await expect(runStripeCall({ ...call, provider: 'shopify' }, { fetch: mock.fetch })).rejects.toThrow(/serves stripe, not shopify/);
    expect(mock.requests).toEqual([]);
  });
});

describe('stripe connector — hearing the outcome', () => {
  it('lands a card payment from the webhook once, reads it from Stripe, and then refuses the reference', async () => {
    const mock = new StripeMock();
    w = await world(mock);
    await w.bind();
    const { checkoutId } = await w.checkout();
    const event = mock.pay(checkoutId);

    const outcome = await w.deliver(event);
    expect(outcome).toEqual({ accepted: true, result: { eventId: event.id, type: 'checkout.session.completed', checkoutId, status: 'paid', landed: true } });
    expect(w.landed).toEqual([
      {
        record: 'checkout',
        change: 'upsert',
        connectionId: w.connId,
        checkoutId,
        reference: 'order-17',
        status: 'paid',
        providerStatus: 'complete/paid/succeeded',
        live: false,
        currency: 'SEK',
        amount: '249.00',
        paidAt: '2026-11-15T10:00:00.000Z',
        customerEmail: 'buyer@example.com',
        createdAt: '2026-11-15T10:00:00.000Z',
        observedAt: '2026-11-15T10:00:00.000Z',
      },
    ]);
    // The event and the session were both read back from Stripe.
    expect(mock.requests).toContain(`GET /v1/events/${event.id}`);

    // Stripe delivers again (it does): nothing lands twice, and the sweep agrees.
    expect(await w.deliver(event)).toMatchObject({ accepted: true, result: { status: 'paid', landed: false } });
    expect(await w.sweep()).toMatchObject({ found: 1, checked: 0, landed: 0, webhook: 'registered', failed: [] });
    expect(w.landed).toHaveLength(1);

    await expect(w.checkout()).rejects.toMatchObject({ status: 409, message: expect.stringMatching(/already paid/) });

    // Its row is let go after the keep window; the reference stays refused.
    w.clock.ms += 31 * 24 * 60 * 60 * 1000;
    expect(await w.sweep()).toMatchObject({ pruned: 1 });
    await expect(w.checkout()).rejects.toMatchObject({ status: 409, message: expect.stringMatching(/already paid/) });
  });

  it('follows a delayed payment through processing to failed, and lets the reference be paid again', async () => {
    const mock = new StripeMock();
    w = await world(mock);
    await w.bind();
    const { checkoutId } = await w.checkout();
    mock.payLater(checkoutId);
    await w.sweep();
    expect(w.landed.map((c) => c.status)).toEqual(['processing']);
    await expect(w.checkout()).rejects.toMatchObject({ status: 409, message: expect.stringMatching(/settling/) });

    mock.settle(checkoutId, false);
    await w.sweep();
    expect(w.landed.map((c) => [c.status, c.paidAt])).toEqual([
      ['processing', null],
      ['failed', null],
    ]);
    const again = await w.checkout();
    expect(again.checkoutId).not.toBe(checkoutId);
  });

  it.each([
    ['a wrong token', { token: 'f'.repeat(64) }, /token mismatch/],
    ['a body changed after signing', { body: '{"id":"evt_test_Forged"}' }, /signature/],
    ['a delivery replayed an hour later', { at: Math.floor(Date.parse('2026-11-15T09:00:00Z') / 1000) }, /signature/],
  ])('rejects %s without asking Stripe anything', async (_, tamper, reason) => {
    const mock = new StripeMock();
    w = await world(mock);
    await w.bind();
    const { checkoutId } = await w.checkout();
    const event = mock.pay(checkoutId);
    const before = mock.requests.length;
    expect(await w.deliver(event, tamper)).toEqual({ accepted: false, reason: expect.stringMatching(reason) });
    expect(mock.requests.length).toBe(before);
    expect(w.landed).toEqual([]);
  });

  it('finds the outcome by polling where the key may not register an endpoint', async () => {
    const mock = new StripeMock({ webhooksAllowed: false });
    w = await world(mock);
    await w.bind();
    const { checkoutId } = await w.checkout();
    mock.lapse(checkoutId);
    expect(await w.sweep()).toMatchObject({ found: 1, checked: 1, landed: 1, webhook: 'failed', failed: [] });
    expect(w.landed.map((c) => c.status)).toEqual(['expired']);
    const activity = await w.activity();
    expect(activity.entries[0]).toMatchObject({ title: 'Webhook endpoint', status: 'not registered — outcomes are polled', facts: [{ label: 'Account', value: 'acct_1MockAccount:test' }, { label: 'Why', value: expect.stringMatching(/permissions/) }] });
  });

  it('reads outstanding checkouts in turn, so ones that stay open cannot keep a newer outcome unread', async () => {
    const mock = new StripeMock({ webhooksAllowed: false });
    w = await world(mock);
    await w.bind();
    w.options.checkoutsPerSweep = 2;
    const ids: string[] = [];
    for (const reference of ['order-1', 'order-2', 'order-3']) {
      ids.push((await w.checkout({ reference })).checkoutId);
      w.clock.ms += 1000;
    }
    mock.pay(ids[2]!);
    expect(await w.sweep()).toMatchObject({ checked: 2, landed: 2, caughtUp: false });
    expect(await w.sweep()).toMatchObject({ checked: 2, caughtUp: false });
    expect(w.landed.filter((c) => c.status === 'paid').map((c) => c.checkoutId)).toEqual([ids[2]]);
  });

  it.each([
    ['adopts a session this connection opened whose row was never written', true, 1],
    ['lands nothing for a session opened outside this connection', false, 0],
  ])('%s', async (_, ours, landings) => {
    const mock = new StripeMock();
    w = await world(mock);
    await w.bind();
    await w.checkout({ reference: 'order-1' }); // registers the endpoint
    // Opened at Stripe directly: as this connection would have (the directory write after it
    // failed), or by the tenant's own dashboard.
    const api = new StripeApi({ secret: mock.secret, fetch: mock.fetch });
    const metadata = ours ? { substrat_connection: w.connId, substrat_scope: w.scopeId, substrat_reference: 'order-2' } : {};
    const session = await api.createCheckoutSession(
      { mode: 'payment', success_url: 'https://x/s', cancel_url: 'https://x/c', line_items: [{ quantity: 1, price_data: { currency: 'sek', unit_amount: 1000, product_data: { name: 'Mug' } } }], metadata },
      'direct',
    );
    const outcome = await w.deliver(mock.pay(session.id));
    expect(outcome).toMatchObject({ accepted: true, result: { checkoutId: session.id, landed: ours } });
    expect(w.landed.filter((c) => c.checkoutId === session.id)).toHaveLength(landings);
    if (ours) expect(w.landed.at(-1)).toMatchObject({ reference: 'order-2', status: 'paid', amount: '10.00' });
  });

  it.each([
    ['nothing for one that only expired, when its reference is held by another checkout', 'order-1', 'expired', false],
    ['the payment of one that was paid, though its reference is held by another checkout', 'order-1', 'paid', true],
    ['the expiry of one whose reference nobody else holds', 'order-2', 'expired', true],
  ] as const)('of a session whose row was never written, lands %s', async (_, reference, status, lands) => {
    const mock = new StripeMock();
    w = await world(mock);
    await w.bind();
    const { checkoutId: published } = await w.checkout({ reference: 'order-1' }); // holds order-1, and registers the endpoint
    // Opened at Stripe as this connection would have, and its answer lost.
    const session = await new StripeApi({ secret: mock.secret, fetch: mock.fetch }).createCheckoutSession(
      {
        mode: 'payment', success_url: 'https://x/s', cancel_url: 'https://x/c',
        line_items: [{ quantity: 1, price_data: { currency: 'sek', unit_amount: 1000, product_data: { name: 'Mug' } } }],
        metadata: { substrat_connection: w.connId, substrat_scope: w.scopeId, substrat_reference: reference },
      },
      'direct',
    );
    const outcome = await w.deliver(status === 'paid' ? mock.pay(session.id) : mock.lapse(session.id));
    expect(outcome).toMatchObject({ accepted: true, result: { checkoutId: session.id, landed: lands } });
    // Nor does the sweep land it later: nothing of it was kept to read again.
    await w.sweep();
    expect(w.landed.filter((c) => c.checkoutId === session.id).map((c) => [c.reference, c.status])).toEqual(lands ? [[reference, status]] : []);
    // The reference is still the published checkout's: the same ask is answered from it.
    expect((await w.checkout({ reference: 'order-1' })).checkoutId).toBe(published);
  });
});

describe('stripe connector — one account, one mode', () => {
  /** Stripe as several accounts behind one fetch: each request answered by the account its key belongs to. */
  const accounts = (...mocks: StripeMock[]): FetchLike =>
    (async (input: string, init?: { headers?: Record<string, string> }) => {
      const mock = mocks.find((m) => init?.headers?.['Authorization'] === `Bearer ${m.secretKey}`) ?? mocks[0]!;
      return mock.fetch(input, init as never);
    }) as unknown as FetchLike;

  it('keeps the webhook and every checkout through a rolled key for the same account and mode', async () => {
    const mock = new StripeMock({ secretKey: 'rk_live_51Before00000000', accountId: 'acct_1Same' });
    w = await world(mock);
    await w.bind();
    const { checkoutId } = await w.checkout();
    mock.roll('rk_live_51Rolled00000000');
    await w.repaste('rk_live_51Rolled00000000');
    expect((await w.host.admin.openConnection(w.tenantId, 'shop', 'stripe'))!.secret).toEqual({ secretKey: 'rk_live_51Rolled00000000', account: 'acct_1Same:live' });
    // The endpoint registered under the old key still answers: its call is heard, and the payment lands.
    expect(await w.deliver(mock.pay(checkoutId))).toMatchObject({ accepted: true, result: { checkoutId, status: 'paid', landed: true } });
    expect(await w.sweep()).toMatchObject({ webhook: 'registered', failed: [] });
    expect(mock.endpoints).toHaveLength(1);
  });

  it.each([
    ['a key for another account', 'rk_live_51Other000000000', 'acct_1Other', undefined, /another Stripe account \(acct_1Other\).*\(acct_1Same\).*new connection/],
    ['a test key for the same account', 'rk_test_51Same0000000000', 'acct_1Same', undefined, /test-mode key.*acct_1Same in live mode.*new connection/],
    ['any key, when the stored one was kept without its account', 'rk_live_51Rolled00000000', 'acct_1Same', { secretKey: 'rk_live_51Before00000000' }, /stored without the Stripe account.*new connection/],
  ] as const)('refuses %s at replacement, before anything is stored', async (_, secretKey, accountId, stored, error) => {
    const before = new StripeMock({ secretKey: 'rk_live_51Before00000000', accountId: 'acct_1Same' });
    const candidate = new StripeMock({ secretKey, accountId });
    w = await world(before, { fetch: accounts(before, candidate) });
    if (stored) await w.overwriteKey(stored);
    const kept = (await w.host.admin.openConnection(w.tenantId, 'shop', 'stripe'))!.secret;
    await expect(w.repaste(secretKey)).rejects.toMatchObject({ name: 'StripeKeyRefusal', status: 422, message: expect.stringMatching(error) });
    expect((await w.host.admin.openConnection(w.tenantId, 'shop', 'stripe'))!.secret).toEqual(kept);
  });

  it.each([
    ['will not name', { accountReadable: false, refusalNamesAccount: false }, 422, /Account: Read/],
    ['did not answer for', { rateLimitFirst: 1 }, 503, /nothing was stored; try again/],
  ] as const)('stores no key whose account Stripe %s, so every stored key is pinned', async (_, options, status, error) => {
    const mock = new StripeMock(options);
    await expect(prepareStripeCandidate({ fetch: mock.fetch })(mock.secret, undefined)).rejects.toMatchObject({ status, message: expect.stringMatching(error) });
  });

  it.each([
    ['live', 'refused', 'rk_live_51Gone0000000000', 409, false],
    ['test', 'free', 'rk_test_51Gone0000000000', null, false],
    // #3377: carried, the call answers its mark as a write the platform applies; answered, it lands nothing either.
    ['live (its row carried in the call)', 'refused', 'rk_live_51Gone0000000000', 409, 'carried'],
    ['live (carried, and landing by its answer)', 'refused', 'rk_live_51Gone0000000000', 409, 'answered'],
  ] as const)('holds a %s checkout Stripe no longer has: nothing lands, it is not asked again, and its reference is %s', async (_, __, secretKey, refusal, how) => {
    const mock = new StripeMock({ secretKey });
    w = await world(mock, how === 'answered' ? { carried: true, answered: true } : how ? { carried: true } : {});
    await w.bind();
    const { checkoutId } = await w.checkout();
    await w.sweep();
    mock.forget(checkoutId);
    expect(await w.sweep()).toMatchObject({ checked: 1, missing: 1, failed: [{ said: expect.stringMatching(/no longer has the payment for 'order-17'/) }] });
    const asked = mock.requests.length;
    expect(await w.sweep()).toMatchObject({ checked: 0, missing: 1, failed: [] });
    expect(mock.requests).toHaveLength(asked);
    expect(w.landed.filter((c) => c.checkoutId === checkoutId).map((c) => c.status)).toEqual(['open']);
    const again = w.checkout();
    if (refusal) await expect(again).rejects.toMatchObject({ status: refusal, message: expect.stringMatching(/no longer has.*stays refused/) });
    else expect((await again).checkoutId).not.toBe(checkoutId);
  });

  it('keeps a missing mark that fails to be written to its own checkout: the rest of the batch, a paid one included, still lands', async () => {
    const mock = new StripeMock({ secretKey: 'rk_live_51Gone0000000000' });
    w = await world(mock, { carried: true });
    await w.bind();
    const gone = await w.checkout({ reference: 'order-1' });
    w.clock.ms += 1000;
    const paid = await w.checkout({ reference: 'order-2' });
    mock.forget(gone.checkoutId);
    mock.pay(paid.checkoutId);
    // The call answers its mark as a write (#3377); applying that write to the first row fails.
    const admin = w.host.admin;
    const swap = admin.swapConnectorState.bind(admin);
    let lost = true;
    admin.swapConnectorState = async (id, key, expected, value, of) => {
      if (lost && key === `stripe:checkout:${gone.checkoutId}`) throw new Error('the ledger did not answer');
      return swap(id, key, expected, value, of);
    };

    const swept = await w.sweep();
    expect(swept).toMatchObject({ checked: 2, landed: 1, missing: 0 });
    expect(swept.failed).toEqual([expect.objectContaining({ said: expect.stringMatching(/'order-1' did not land; it is tried again on the next pass/) })]);
    expect(w.landed.map((c) => [c.checkoutId, c.status])).toEqual([[paid.checkoutId, 'paid']]);
    // The ledger answers again: the next pass asks once more, and the call's mark is applied.
    lost = false;
    expect(await w.sweep()).toMatchObject({ checked: 1, missing: 1 });
    expect(await w.sweep()).toMatchObject({ checked: 0, missing: 1 });
  });

  it('counts a reconcile answered with no result it can read as that checkout failing, and reads the rest of the batch', async () => {
    const mock = new StripeMock();
    w = await world(mock);
    await w.bind();
    const rows = [];
    for (const reference of ['order-1', 'order-2', 'order-3', 'order-4']) {
      rows.push(await w.checkout({ reference }));
      w.clock.ms += 1000;
    }
    mock.pay(rows[3]!.checkoutId);
    const pass = stripeSweepPass(w.options);
    const real = firstPartyPassReturnDoor(firstPartyConnectionDoor(w.host, w.connId, 'stripe', { fetch: w.options.fetch, timeoutMs: 30_000 }), 'stripe', stripeReturnCalls(pass));
    // The first three calls answer something that is no result; the fourth is the real call.
    const answers: unknown[] = [undefined, null, 'landed'];
    const door = { ...real, reconcile: async (target: { record: string; scopeId: string }) => (answers.length > 0 ? answers.shift() : real.reconcile(target)) };

    const swept = await sweepStripe(door, pass);
    expect(swept).toMatchObject({ checked: 4, landed: 1, missing: 0 });
    expect(swept.failed.map((f) => f.said)).toEqual(['order-1', 'order-2', 'order-3'].map((r) => `a payment outcome for '${r}' did not land; it is tried again on the next pass`));
    expect(w.landed.filter((c) => c.status === 'paid').map((c) => c.checkoutId)).toEqual([rows[3]!.checkoutId]);
  });

  it('runs each of two accounts connected to one app on its own key (#3211)', async () => {
    const a = new StripeMock({ secretKey: 'rk_live_51First000000000', accountId: 'acct_1First' });
    const b = new StripeMock({ secretKey: 'rk_live_51Second00000000', accountId: 'acct_1Second' });
    w = await world(a, { fetch: accounts(a, b), keyed: true });
    b.useClock(() => w!.clock.ms);
    await w.bind();
    const second = await w.addAccount(b);
    // With two live Stripe connections, a read that names no account throws: each opens by its own.
    const first = await w.checkout();
    const other = await second.checkout();
    expect([...a.sessions.keys()]).toEqual([first.checkoutId]);
    expect([...b.sessions.keys()]).toEqual([other.checkoutId]);
    expect([a.endpoints.length, b.endpoints.length]).toEqual([1, 1]);
    expect(await w.deliver(a.pay(first.checkoutId))).toMatchObject({ accepted: true, result: { checkoutId: first.checkoutId, landed: true } });
    expect(await w.sweep()).toMatchObject({ failed: [] });
    expect(await second.sweep()).toMatchObject({ checked: 1, failed: [] });
    expect((await w.probe()).accountRef).toBe('acct_1First:live');
    expect((await second.probe()).accountRef).toBe('acct_1Second:live');
  });

  it('reads none of what another account wrote with a key that reached the connection past the replacement check', async () => {
    const before = new StripeMock({ secretKey: 'rk_live_51Before00000000', accountId: 'acct_1Old' });
    const after = new StripeMock({ secretKey: 'rk_live_51After000000000', accountId: 'acct_1New' });
    w = await world(before, { fetch: accounts(before, after) });
    after.useClock(() => w!.clock.ms);
    await w.bind();
    const open = await w.checkout();
    // Stored with no account, as only a write past the platform's preparation can: the connector asks Stripe.
    await w.overwriteKey({ secretKey: after.secretKey });

    expect(await w.sweep()).toMatchObject({ webhook: 'registered', missing: 0, failed: [{ said: expect.stringMatching(/'order-17'.*does not reach; it is not read/) }] });
    expect(after.requests.filter((r) => r.includes(open.checkoutId))).toEqual([]);
    expect(after.endpoints).toHaveLength(1);
    // The old account's endpoint is refused before anything is read; the reference is not charged again.
    expect(await w.deliver(before.pay(open.checkoutId))).toEqual({ accepted: false, reason: 'token mismatch' });
    await expect(w.checkout()).rejects.toMatchObject({ status: 409, message: expect.stringMatching(/acct_1Old:live.*acct_1New:live/) });
  });
});

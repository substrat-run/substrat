import { afterEach, describe, expect, it } from 'vitest';
import { paymentCardChange } from '@substrat-run/contracts';
import { STRIPE_WEBHOOK_EVENTS, StripeApi, chargeStripeOverage, createStripeCardSetup, openStripeCardPortal, refreshStripeCard, stripeOverageRecords } from '../src/index.js';
import { StripeMock } from '../src/mock.js';
import { world, type World } from './world.js';

/**
 * Saved cards (D-88, #3186) against `StripeMock`: a bound scope opens a setup page for a holder, the
 * card's standing is read back from Stripe whenever Stripe hints at a change, and it lands whole, in
 * the provider-neutral card shape, through the binding's operation.
 */
let w: World | undefined;
afterEach(() => {
  w?.close();
  w = undefined;
});

const HOLDER = 'team-01';
const ask = { holder: HOLDER, successUrl: 'https://app.example.com/billing?card=saved', cancelUrl: 'https://app.example.com/billing', email: 'owner@team.example' };
const customerCreates = (mock: StripeMock) => mock.requests.filter((r) => r === 'POST /v1/customers');

describe('stripe connector — saving a card', () => {
  it('refuses a scope the connection is not bound to, before calling Stripe', async () => {
    const mock = new StripeMock();
    w = await world(mock);
    await expect(createStripeCardSetup(w.door(), w.scopeId, ask, w.options)).rejects.toMatchObject({ status: 409, message: expect.stringMatching(/not bound/) });
    expect(mock.requests).toEqual([]);
  });

  it('saves a card on one customer per holder, lands its standing from each hint, and lands none once it is removed', async () => {
    const mock = new StripeMock();
    w = await world(mock);
    await w.bind();

    const first = await createStripeCardSetup(w.door(), w.scopeId, ask, w.options);
    expect(first).toMatchObject({ connectionId: w.connId, url: expect.stringMatching(/^https:\/\/checkout\.stripe\.com\//), live: false });
    // A second ask (the person came back) opens a new page on the same customer.
    const second = await createStripeCardSetup(w.door(), w.scopeId, ask, w.options);
    expect(customerCreates(mock)).toHaveLength(1);
    const [customer] = [...mock.customers.values()];
    expect(customer).toMatchObject({ email: 'owner@team.example', metadata: { substrat_connection: w.connId, substrat_scope: w.scopeId, substrat_holder: HOLDER } });
    expect(mock.sessions.get(second.checkoutId)).toMatchObject({ mode: 'setup', customer: customer!.id, client_reference_id: HOLDER });
    // The endpoint asks for the card events too.
    expect(mock.endpoints[0]!.enabledEvents).toEqual([...STRIPE_WEBHOOK_EVENTS]);
    expect(STRIPE_WEBHOOK_EVENTS).toEqual(expect.arrayContaining(['payment_method.attached', 'payment_method.detached', 'customer.updated']));

    const saved = mock.saveCard(second.checkoutId, { brand: 'mastercard', last4: '4444', exp_month: 3, exp_year: 2031 });
    expect(await w.deliver(saved.completed)).toEqual({
      accepted: true,
      result: { eventId: saved.completed['id'], type: 'checkout.session.completed', checkoutId: null, status: null, landed: true },
    });
    const standing = {
      record: 'card',
      change: 'upsert',
      connectionId: w.connId,
      holder: HOLDER,
      customerId: customer!.id,
      hasCard: true,
      card: { brand: 'mastercard', last4: '4444', expMonth: 3, expYear: 2031 },
      live: false,
      observedAt: '2026-11-15T10:00:00.000Z',
    };
    expect(w.landed).toEqual([standing]);
    // The saved card is the one invoices charge: Stripe leaves no default, so the connector set it.
    expect(customer!.defaultPaymentMethod).toBe(saved.paymentMethodId);
    // The attach hint reads the same standing; landing it again is the operation's to take as a no-op.
    expect(await w.deliver(saved.attached)).toMatchObject({ accepted: true, result: { landed: true } });
    expect(w.landed).toEqual([standing, standing]);

    const portal = await openStripeCardPortal(w.door(), w.scopeId, { holder: HOLDER, returnUrl: 'https://app.example.com/billing' }, w.options);
    expect(portal.url).toMatch(/^https:\/\/billing\.stripe\.com\//);

    // Removed in the portal: the detach names the customer only in what it was before.
    w.clock.ms += 60_000;
    expect(await w.deliver(mock.removeCard(saved.paymentMethodId))).toMatchObject({ accepted: true, result: { type: 'payment_method.detached', landed: true } });
    expect(w.landed.at(-1)).toEqual({ ...standing, hasCard: false, card: null, observedAt: '2026-11-15T10:01:00.000Z' });
    // The connector's copy of the shape lands what contracts' own schema reads, unchanged.
    for (const change of w.landed) expect(paymentCardChange.parse(change)).toEqual(change);
  });

  it('makes the older card the default again when the default is removed within the day, and lands it', async () => {
    const mock = new StripeMock();
    w = await world(mock);
    await w.bind();
    const a = mock.saveCard((await createStripeCardSetup(w.door(), w.scopeId, ask, w.options)).checkoutId, { last4: '1111' });
    await w.deliver(a.completed);
    const customer = [...mock.customers.values()][0]!;
    expect(customer.defaultPaymentMethod).toBe(a.paymentMethodId);
    // In the portal, within the day: card B added, made the default, then removed. Stripe clears the default.
    const b = mock.saveCard((await createStripeCardSetup(w.door(), w.scopeId, ask, w.options)).checkoutId, { last4: '2222' });
    await w.deliver(b.attached);
    expect(await w.deliver(mock.chooseDefault(b.paymentMethodId))).toMatchObject({ result: { landed: true } });
    expect(w.landed.at(-1)).toMatchObject({ hasCard: true, card: { last4: '2222' } });
    await w.deliver(mock.removeCard(b.paymentMethodId));
    // Card A is the default again, as Stripe holds it, not only as the connector chose it.
    expect(customer.defaultPaymentMethod).toBe(a.paymentMethodId);
    expect(w.landed.at(-1)).toMatchObject({ hasCard: true, card: { last4: '1111' } });
  });

  it('reads the standing on demand where no webhook can be registered', async () => {
    const mock = new StripeMock();
    w = await world(mock, { callbackBase: null });
    await w.bind();
    expect(await refreshStripeCard(w.door(), w.scopeId, HOLDER, w.options)).toBeNull();
    const { checkoutId } = await createStripeCardSetup(w.door(), w.scopeId, ask, w.options);
    expect(mock.endpoints).toEqual([]);
    mock.saveCard(checkoutId);
    expect(await refreshStripeCard(w.door(), w.scopeId, HOLDER, w.options)).toMatchObject({ hasCard: true, card: { last4: '4242' } });
    expect(w.landed).toHaveLength(1);
  });

  it('lands nothing for a card saved on a customer this connection did not make', async () => {
    const mock = new StripeMock();
    w = await world(mock);
    await w.bind();
    await createStripeCardSetup(w.door(), w.scopeId, ask, w.options);
    // The account's own integration saves a card for a customer of its own, on the same account.
    const api = new StripeApi({ secret: mock.secret, fetch: mock.fetch });
    const theirs = await api.createCustomer({ email: 'buyer@example.com' }, 'their-customer');
    const session = await api.createCheckoutSession({ mode: 'setup', customer: theirs.id, payment_method_types: ['card'], success_url: 'https://x.example/ok', cancel_url: 'https://x.example/no' }, 'their-setup');
    const saved = mock.saveCard(session.id);
    expect(await w.deliver(saved.attached)).toMatchObject({ accepted: true, result: { landed: false } });
    expect(await w.deliver(saved.completed)).toMatchObject({ accepted: true, result: { landed: false } });
    expect(w.landed).toEqual([]);
    expect(mock.customers.get(theirs.id)?.defaultPaymentMethod).toBeNull();
  });

  it("fails no delivery for the account's own customers on a key that may not read customers, and still fails for its own", async () => {
    // A shop's restricted key has no Customers permission, yet its endpoint gets every customer's events.
    const mock = new StripeMock({ customerReadable: false });
    w = await world(mock);
    await w.bind();
    // Our own setup registers the endpoint, on a customer this connection made.
    await createStripeCardSetup(w.door(), w.scopeId, ask, w.options);
    const api = new StripeApi({ secret: mock.secret, fetch: mock.fetch });
    const theirs = await api.createCustomer({ email: 'buyer@example.com' }, 'their-customer');
    const session = await api.createCheckoutSession({ mode: 'setup', customer: theirs.id, payment_method_types: ['card'], success_url: 'https://x.example/ok', cancel_url: 'https://x.example/no' }, 'their-setup');
    const saved = mock.saveCard(session.id);
    const reads = () => mock.requests.filter((r) => r.startsWith('GET /v1/customers/'));
    // The setup session and the customer name no connection of ours: ruled out before any read.
    expect(await w.deliver(saved.completed)).toMatchObject({ accepted: true, result: { landed: false } });
    expect(await w.deliver(mock.updateCustomer(theirs.id, { email: 'new@example.com' }))).toMatchObject({ accepted: true, result: { landed: false } });
    expect(reads()).toEqual([]);
    // A payment method cannot say whose customer it is: Stripe refusing the read means not ours.
    expect(await w.deliver(saved.attached)).toMatchObject({ accepted: true, result: { landed: false } });
    expect(reads()).toHaveLength(1);
    expect(w.landed).toEqual([]);
    // A customer this connection made, unreadable, is a failure rather than nothing to land.
    await expect(refreshStripeCard(w.door(), w.scopeId, HOLDER, w.options)).rejects.toMatchObject({ status: 403 });
  });

  it('refuses a portal for a holder with no customer, and passes on Stripe’s words for a portal never configured', async () => {
    const mock = new StripeMock({ portalConfigured: false });
    w = await world(mock);
    await w.bind();
    const returnUrl = 'https://app.example.com/billing';
    await expect(openStripeCardPortal(w.door(), w.scopeId, { holder: HOLDER, returnUrl }, w.options)).rejects.toMatchObject({ status: 409, message: expect.stringMatching(/no card has been saved/) });
    await createStripeCardSetup(w.door(), w.scopeId, ask, w.options);
    await expect(openStripeCardPortal(w.door(), w.scopeId, { holder: HOLDER, returnUrl }, w.options)).rejects.toMatchObject({
      status: 400,
      message: expect.stringMatching(/saving your customer portal settings/),
    });
  });
});

describe('stripe connector — the monthly overage (D-88)', () => {
  const charge = { holder: HOLDER, period: '2026-11', amountUsd: '2.30', description: 'Usage past the free allowance, November 2026' };

  it('charges a month once, on its own invoice, resuming a charge Stripe failed half-way', async () => {
    const mock = new StripeMock();
    w = await world(mock);
    await w.bind();
    // No card yet: nothing to charge, and Stripe is not asked.
    await expect(chargeStripeOverage(w.door(), w.scopeId, charge, w.options)).rejects.toMatchObject({ status: 409, message: expect.stringMatching(/no card/) });
    const setup = await createStripeCardSetup(w.door(), w.scopeId, ask, w.options);
    mock.saveCard(setup.checkoutId);
    const [customer] = [...mock.customers.values()];
    // Another line already pending on the customer is not swept onto this month's invoice.
    await new StripeApi(await w.door().open(), { apiBase: w.options.apiBase }).createInvoiceItem({ customer: customer!.id, amount: 999, currency: 'usd' }, 'unrelated');

    // Stripe fails the last step: the retry carries on with the same draft and line, opening neither again.
    mock.failInvoiceFinalizes = 1;
    await expect(chargeStripeOverage(w.door(), w.scopeId, charge, w.options)).rejects.toThrow();
    expect([mock.invoices.size, mock.invoiceItems.size]).toEqual([1, 2]);
    const first = await chargeStripeOverage(w.door(), w.scopeId, charge, w.options);
    expect(first).toMatchObject({ amountMinor: 230, status: 'open', already: false, live: false });
    const invoice = mock.invoices.get(first.invoiceId)!;
    expect(invoice).toMatchObject({ customer: customer!.id, status: 'open', amountDue: 230, collection: 'charge_automatically', autoAdvance: true, metadata: { substrat_holder: HOLDER, substrat_period: '2026-11' } });
    expect(invoice.items).toHaveLength(1);

    // Asked again, nothing new is opened; a different amount for the same month is refused.
    const before = mock.requests.length;
    expect(await chargeStripeOverage(w.door(), w.scopeId, charge, w.options)).toMatchObject({ invoiceId: first.invoiceId, already: true });
    expect(mock.requests.length).toBe(before);
    await expect(chargeStripeOverage(w.door(), w.scopeId, { ...charge, amountUsd: '3.00' }, w.options)).rejects.toMatchObject({ status: 409 });
    expect([mock.invoices.size, mock.invoiceItems.size]).toEqual([1, 2]);
    // An amount finer than a cent is the opener's to round, never the connector's.
    await expect(chargeStripeOverage(w.door(), w.scopeId, { ...charge, period: '2026-12', amountUsd: '0.001' }, w.options)).rejects.toMatchObject({ status: 400 });
  });

  it('charges a month once when the record of its line was lost and the retry comes after Stripe forgot the keys', async () => {
    const mock = new StripeMock();
    w = await world(mock);
    await w.bind();
    mock.saveCard((await createStripeCardSetup(w.door(), w.scopeId, ask, w.options)).checkoutId);
    // The worker is evicted between Stripe adding the line and the record of it landing.
    const door = w.door();
    const swap = door.state.swap.bind(door.state);
    const evicted = { ...door, state: { ...door.state, swap: async (key: string, expected: unknown, next: unknown) => {
      if ((next as { itemId?: string | null }).itemId) throw new Error('worker evicted');
      return swap(key, expected, next);
    } } };
    await expect(chargeStripeOverage(evicted, w.scopeId, charge, w.options)).rejects.toThrow('worker evicted');
    expect(mock.invoiceItems.size).toBe(1);
    // A day later, staff run the month again: the line is adopted, not added twice.
    mock.expireIdempotencyKeys();
    const charged = await chargeStripeOverage(w.door(), w.scopeId, charge, w.options);
    expect(charged).toMatchObject({ amountMinor: 230, status: 'open', already: false });
    expect(mock.invoices.get(charged.invoiceId)).toMatchObject({ amountDue: 230, items: [expect.any(String)] });
    expect(mock.requests.filter((r) => r.endsWith('/finalize'))).toHaveLength(1);
  });

  it('charges a month once for the team, not once per install of the billing app', async () => {
    const mock = new StripeMock();
    w = await world(mock);
    await w.bind();
    mock.saveCard((await createStripeCardSetup(w.door(), w.scopeId, ask, w.options)).checkoutId);
    const first = await chargeStripeOverage(w.door(), w.scopeId, charge, w.options);
    // The month as an earlier install of the app recorded it: its record under that install's scope.
    const state = w.door().state;
    const moveTo = async (scope: string, edit: (row: Record<string, unknown>) => Record<string, unknown> = (r) => r) => {
      const { key, value } = (await state.list('stripe:overage:')).find((r) => r.value != null && r.key.includes(`:${HOLDER}:${charge.period}`))!;
      await state.put(key, null);
      await state.put(`stripe:overage:${scope}:${HOLDER}:${charge.period}`, edit(value as Record<string, unknown>));
    };
    await moveTo('earlier-install');
    expect(await stripeOverageRecords(state, HOLDER, charge.period)).toEqual([
      { scopeId: 'earlier-install', invoiceId: first.invoiceId, amountMinor: 230, finalized: true, live: false },
    ]);
    const before = mock.requests.length;
    expect(await chargeStripeOverage(w.door(), w.scopeId, charge, w.options)).toMatchObject({ invoiceId: first.invoiceId, already: true });
    expect(mock.requests.length).toBe(before);
    // Started there and never finished: refused here, rather than opening a second invoice.
    await moveTo('unfinished-install', (r) => ({ ...r, finalized: false }));
    await expect(chargeStripeOverage(w.door(), w.scopeId, charge, w.options)).rejects.toMatchObject({ status: 409, message: expect.stringMatching(/started under install unfinished-install/) });
    expect([mock.invoices.size, mock.requests.length]).toEqual([1, before]);
  });

  it('itemises a month by the plan it opened with, adopting a line whose record was lost', async () => {
    const mock = new StripeMock();
    w = await world(mock);
    await w.bind();
    mock.saveCard((await createStripeCardSetup(w.door(), w.scopeId, ask, w.options)).checkoutId);
    const lines = [
      { key: 'own', description: 'This team', amountMinor: 412 },
      { key: 'managed:tenant-b', description: 'Managed: Bravo (bravo)', amountMinor: 318 },
      { key: 'allowance', description: 'Free allowance', amountMinor: -500 },
    ];
    // Lines that do not sum to the charge are refused before Stripe is asked.
    await expect(chargeStripeOverage(w.door(), w.scopeId, { ...charge, lines: lines.slice(0, 2) }, w.options)).rejects.toMatchObject({ status: 400, message: expect.stringMatching(/sum to 730 cents, not the 230/) });
    expect(mock.invoices.size).toBe(0);
    // Evicted after Stripe made the second line and before its record landed.
    const door = w.door();
    const swap = door.state.swap.bind(door.state);
    const evicted = { ...door, state: { ...door.state, swap: async (key: string, expected: unknown, next: unknown) => {
      if (Object.keys((next as { itemIds?: object }).itemIds ?? {}).length === 2) throw new Error('worker evicted');
      return swap(key, expected, next);
    } } };
    await expect(chargeStripeOverage(evicted, w.scopeId, { ...charge, lines }, w.options)).rejects.toThrow('worker evicted');
    expect(mock.invoiceItems.size).toBe(2);
    // The retry is asked for another split of the same amount; the plan the draft was opened with wins.
    mock.expireIdempotencyKeys();
    const resplit = [{ key: 'own', description: 'This team', amountMinor: 730 }, { key: 'free', description: 'Allowance, re-read', amountMinor: -500 }];
    const charged = await chargeStripeOverage(w.door(), w.scopeId, { ...charge, lines: resplit }, w.options);
    expect(charged).toMatchObject({ amountMinor: 230, status: 'open', already: false });
    const invoice = mock.invoices.get(charged.invoiceId)!;
    expect(invoice.amountDue).toBe(230);
    expect(invoice.items.map((id) => mock.invoiceItems.get(id)).map((i) => [i!.metadata['substrat_line'], i!.amount, i!.description])).toEqual([
      ['own', 412, 'This team'],
      ['managed:tenant-b', 318, 'Managed: Bravo (bravo)'],
      ['allowance', -500, 'Free allowance'],
    ]);
  });

  it('leaves a draft due anything but the month\'s amount for staff, unfinalized', async () => {
    const mock = new StripeMock();
    w = await world(mock);
    await w.bind();
    mock.saveCard((await createStripeCardSetup(w.door(), w.scopeId, ask, w.options)).checkoutId);
    // The first finalize fails, and someone adds a line to the draft in Stripe before the retry.
    mock.failInvoiceFinalizes = 1;
    await expect(chargeStripeOverage(w.door(), w.scopeId, charge, w.options)).rejects.toThrow();
    const [invoice] = [...mock.invoices.values()];
    const [customer] = [...mock.customers.values()];
    await new StripeApi(await w.door().open(), { apiBase: w.options.apiBase }).createInvoiceItem({ customer: customer!.id, invoice: invoice!.id, amount: 100, currency: 'usd' }, 'by-hand');
    await expect(chargeStripeOverage(w.door(), w.scopeId, charge, w.options)).rejects.toMatchObject({ status: 409, message: expect.stringMatching(/due 330 usd, not 230 usd.*left a draft/) });
    expect(invoice!.status).toBe('draft');
  });
});

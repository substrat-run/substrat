/**
 * Does an app file a payment by its `checkoutId`? (#3377)
 *
 * A payment connector lands an outcome at least once: the platform may land the same one again, and
 * says so in `paymentChange`'s own words. An app that keeps one row per checkout is right however
 * often it is told. This holds an app to that, through the landing operation it really binds.
 *
 * ## What each case catches
 *
 * **The same payment twice.** The second landing carries a LATER `observedAt`, because the connector
 * reads the provider again each time, and a later `paidAt` with it, which moves too when there was
 * nothing to charge. So an app that compares the whole message, or takes a new time for a new payment,
 * fails here, where an exact copy would let it through. One row is not enough either: what the
 * payment sets off (a receipt, an order released) must have happened once, so both are counted. And a
 * second landing that throws is a failure: the connector would send it again without end.
 *
 * **An older status late.** `status` only moves forward, so a `processing` that arrives after `paid`
 * changes nothing. It too carries a later `observedAt`: the time says when the connector looked, and
 * two looks can land in the other order, so an app that goes by the time alone fails. `processing`
 * itself sets nothing off, since `paid` is the only status to deliver against.
 *
 * **Two checkouts, one order.** A checkout that failed may be followed by another for the same
 * `reference`. An app that files by `reference` passes the first two cases and fails here: either the
 * failed one shuts the paid one out, or it overwrites it when it lands again. Every checkout that
 * lands is a row, a failed one too, and it stays failed when an older status arrives late.
 *
 * ## What it does not reach
 *
 * Whether the app refuses a test payment (`live`), an amount that is not the order's, or a caller
 * without the key. Those are the app's own tests. Nor how it compares an amount: the suite lands the
 * amount the fixture names, while a provider's carries its currency's decimals (`10.00`).
 */
import { describe, expect, it } from 'vitest';
import { paymentChange, type PaymentChange, type PaymentCheckoutStatus } from '@substrat-run/contracts';
import { ulid } from '@substrat-run/kernel';

/** An order the app has opened and is waiting to be paid for. */
export interface PaymentLandingOrder {
  /** What the app would hand the provider as the checkout's `reference`. */
  readonly reference: string;
  /** What it costs, as a provider's outcome carries it: with the currency's decimals (`10.00`). */
  readonly amount: string;
  readonly currency: string;
}

/** The app under test, as the suite drives and reads it. */
export interface PaymentLandingFixture {
  /** Open a new, unpaid order. Asked once per case. */
  openOrder(): Promise<PaymentLandingOrder>;
  /** Land one outcome through the operation the app binds, as the connection invokes it. */
  land(change: PaymentChange): Promise<unknown>;
  /** EVERY row the app holds about this order's checkouts, read from its table and not made unique on the way. */
  checkouts(reference: string): Promise<readonly { checkoutId: string; status: PaymentCheckoutStatus }[]>;
  /** Whether the app treats the order as paid. */
  isPaid(reference: string): Promise<boolean>;
  /**
   * How many times what a payment sets off has happened for this order: receipts sent, orders
   * released, events another part of the app acts on. Count what must not happen twice.
   */
  effects(reference: string): Promise<number>;
  cleanup?(): Promise<void>;
}

/** One case, apart from the runner, so the suite's own tests can show it red. */
export interface PaymentLandingCase {
  readonly name: string;
  run(app: PaymentLandingFixture): Promise<void>;
}

/** Shaped as a real one, for an app that parses it. */
const CONNECTION = ulid();

/** An outcome of `checkoutId` for `order`, as the connector read it `minute` minutes in. */
const outcome = (order: PaymentLandingOrder, checkoutId: string, status: PaymentCheckoutStatus, minute: number): PaymentChange => {
  const at = (m: number) => `2026-12-01T10:${String(m).padStart(2, '0')}:00.000Z`;
  return paymentChange.parse({
    record: 'checkout',
    change: 'upsert',
    connectionId: CONNECTION,
    checkoutId,
    reference: order.reference,
    status,
    providerStatus: status,
    live: true,
    currency: order.currency,
    amount: order.amount,
    paidAt: status === 'paid' ? at(minute) : null,
    customerEmail: null,
    createdAt: at(0),
    observedAt: at(minute),
  });
};

/** All a case reads of one order, in one value, so a failure shows the whole standing. */
const standing = async (app: PaymentLandingFixture, reference: string) => ({
  checkouts: (await app.checkouts(reference))
    .map(({ checkoutId, status }) => ({ checkoutId, status }))
    .sort((a, b) => (a.checkoutId < b.checkoutId ? -1 : 1)),
  isPaid: await app.isPaid(reference),
  effects: await app.effects(reference),
});

const checkoutNamed = (n: number) => `checkout-${n}-${ulid()}`;

export const paymentLandingCases: readonly PaymentLandingCase[] = [
  {
    name: 'the same payment landed twice is one row, and sets its effect off once',
    async run(app) {
      const order = await app.openOrder();
      const id = checkoutNamed(1);
      await app.land(outcome(order, id, 'paid', 2));
      const once = await standing(app, order.reference);
      expect(once).toMatchObject({ checkouts: [{ checkoutId: id, status: 'paid' }], isPaid: true });
      // The zero guard: a counter that never moves would call a second effect none.
      expect(once.effects, 'effects() counts nothing for a paid order').toBeGreaterThan(0);
      await app.land(outcome(order, id, 'paid', 3));
      expect(await standing(app, order.reference)).toEqual(once);
    },
  },
  {
    name: 'an older status that arrives late leaves a paid checkout paid',
    async run(app) {
      const order = await app.openOrder();
      const id = checkoutNamed(1);
      await app.land(outcome(order, id, 'processing', 2));
      expect(await standing(app, order.reference)).toEqual({ checkouts: [{ checkoutId: id, status: 'processing' }], isPaid: false, effects: 0 });
      await app.land(outcome(order, id, 'paid', 3));
      const paid = await standing(app, order.reference);
      expect(paid).toMatchObject({ checkouts: [{ checkoutId: id, status: 'paid' }], isPaid: true });
      await app.land(outcome(order, id, 'processing', 4));
      expect(await standing(app, order.reference)).toEqual(paid);
    },
  },
  {
    name: 'two checkouts for one order stay apart',
    async run(app) {
      const order = await app.openOrder();
      const [first, second] = [checkoutNamed(1), checkoutNamed(2)];
      await app.land(outcome(order, first, 'failed', 2));
      expect(await standing(app, order.reference)).toEqual({ checkouts: [{ checkoutId: first, status: 'failed' }], isPaid: false, effects: 0 });
      await app.land(outcome(order, second, 'paid', 3));
      const paid = await standing(app, order.reference);
      expect(paid).toMatchObject({ checkouts: [{ checkoutId: first, status: 'failed' }, { checkoutId: second, status: 'paid' }], isPaid: true });
      await app.land(outcome(order, first, 'failed', 4));
      await app.land(outcome(order, first, 'processing', 5));
      expect(await standing(app, order.reference)).toEqual(paid);
    },
  },
];

/**
 * Hold an app's landing operation to `paymentChange`'s delivery rules. An app that lands checkouts
 * runs this in its own suite.
 *
 * ```ts
 * paymentLandingConformanceSuite('shop', async () => ({
 *   openOrder: async () => ({ reference: await newOrder(), amount: '10.00', currency: 'SEK' }),
 *   land: (change) => connection.invoke('shop/record-payment', change),
 *   checkouts: (reference) => rowsOf(reference),
 *   isPaid: async (reference) => (await orderOf(reference)).paidAt !== null,
 *   effects: (reference) => releasesOf(reference),
 * }));
 * ```
 */
export function paymentLandingConformanceSuite(subjectName: string, makeFixture: () => Promise<PaymentLandingFixture>): void {
  describe(`payment outcomes are filed by checkoutId: ${subjectName}`, () => {
    it.each(paymentLandingCases)('$name', async ({ run }) => {
      const app = await makeFixture();
      try {
        await run(app);
      } finally {
        await app.cleanup?.();
      }
    });
  });
}

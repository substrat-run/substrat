import { expect, it } from 'vitest';
import type { PaymentChange, PaymentCheckoutStatus } from '@substrat-run/contracts';
import { ulid } from '@substrat-run/kernel';
import { paymentLandingCases, type PaymentLandingFixture } from '../src/payment-landing-suite.js';

/**
 * The payment landing suite, shown red: one app in memory, right by default, and each way of getting
 * it wrong with exactly the cases that catch it. The same suite passes on a real host in
 * `packages/adapter-sqlite/test/payment-landing.test.ts`.
 */
const RANK: Record<PaymentCheckoutStatus, number> = { open: 0, processing: 1, paid: 2, failed: 2, expired: 2 };

interface Ways {
  /** The key a landing is filed under. */
  fileBy: (c: PaymentChange) => string;
  /** Whether a landing replaces the row already under its key. */
  replaces: (held: PaymentChange, c: PaymentChange) => boolean;
  /** Whether a landing that was filed sets the order's effect off. */
  delivers: (held: PaymentChange | undefined, c: PaymentChange) => boolean;
}

const RIGHT: Ways = {
  fileBy: (c) => c.checkoutId,
  replaces: (held, c) => RANK[c.status] > RANK[held.status],
  delivers: (_, c) => c.status === 'paid',
};

function appOf(ways: Ways): PaymentLandingFixture {
  const rows = new Map<string, PaymentChange>();
  const delivered: string[] = [];
  const of = (reference: string) => [...rows.values()].filter((c) => c.reference === reference);
  return {
    openOrder: async () => ({ reference: `order-${ulid()}`, amount: '10.00', currency: 'SEK' }),
    land: async (c) => {
      const held = rows.get(ways.fileBy(c));
      if (held && !ways.replaces(held, c)) return;
      rows.set(ways.fileBy(c), c);
      if (ways.delivers(held, c)) delivered.push(c.reference);
    },
    checkouts: async (reference) => of(reference),
    isPaid: async (reference) => of(reference).some((c) => c.status === 'paid'),
    effects: async (reference) => delivered.filter((r) => r === reference).length,
  };
}

const [TWICE, LATE, APART] = paymentLandingCases.map((c) => c.name) as [string, string, string];

it.each<[string, Partial<Ways>, string[]]>([
  ['files by checkoutId and only moves forward', {}, []],
  ['adds a row for every landing', { fileBy: () => ulid() }, [TWICE, LATE, APART]],
  ['skips only an exact copy', { replaces: (held, c) => JSON.stringify(held) !== JSON.stringify(c) }, [TWICE, LATE, APART]],
  ['keeps one row and delivers again', { replaces: (held, c) => RANK[c.status] >= RANK[held.status] }, [TWICE]],
  ['refuses the second landing', { replaces: () => { throw new Error('UNIQUE constraint failed'); } }, [TWICE, LATE, APART]],
  ['goes by the time alone', { replaces: (held, c) => c.observedAt > held.observedAt, delivers: (held, c) => c.status === 'paid' && held?.status !== 'paid' }, [LATE, APART]],
  ['takes a new paidAt for a new payment', { replaces: (held, c) => RANK[c.status] > RANK[held.status] || (c.status === 'paid' && c.paidAt !== held.paidAt) }, [TWICE]],
  ['holds its paid rows alone', { replaces: (held) => held.status !== 'paid' }, [APART]],
  ['delivers before the money is in', { delivers: (held) => held === undefined }, [LATE, APART]],
  ['never counts an effect', { delivers: () => false }, [TWICE]],
  ['files by reference, the first final status held', { fileBy: (c) => c.reference }, [APART]],
  ['files by reference, a paid one held', { fileBy: (c) => c.reference, replaces: (held, c) => held.status !== 'paid' && RANK[c.status] >= RANK[held.status] }, [APART]],
])('an app that %s', async (_, ways, caught) => {
  const red: string[] = [];
  for (const { name, run } of paymentLandingCases) await run(appOf({ ...RIGHT, ...ways })).catch(() => red.push(name));
  expect(red).toEqual(caught);
});

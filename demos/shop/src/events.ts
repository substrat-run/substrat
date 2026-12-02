import { entityRef, money } from '@substrat-run/contracts';
import { z } from 'zod';
import { checkoutInput } from './inputs.js';
import { orderLineRow, orderRow } from './schemas.js';

/**
 * The payload of `commerce.order-placed`, the one event Shop emits from code (#3367).
 *
 * No operation's `emits` declares it: checkout builds a fat payload for the invoicing
 * engine that is not a pick of the operation's output. So the module states it in
 * `emittedPayloads`, and the generated AsyncAPI contract (`asyncapi.json`,
 * `pnpm lint:asyncapi --check`) carries it as JSON Schema instead of saying the
 * message is undeclared.
 *
 * Each field is the parser that already holds the value it carries: the order's id
 * and number are the order row's, the payment method is the checkout input's, an
 * article is a line's SKU, and every amount is the platform's `money`. The customer is
 * an `EntityRef`. A billable line's `description`, `qty` and `unit` are text checkout
 * composes for the invoice basis (`qty` is the line's count as a decimal string, `unit`
 * the bag or, for a discount line, the piece), and no other parser holds them.
 *
 * The payload is the one this event always had; the emit site in `module.ts` is held to
 * this schema by `satisfies`, and `test/emitted-payloads.test.ts` parses what the outbox
 * actually holds. Declarative only: the host never reads `emittedPayloads`, so nothing
 * about how the event is emitted or delivered changes, and the invoicing engine keeps
 * its own parse of it.
 */

const order = orderRow.shape;

/** One line of the invoice basis: a bag sold, or the discount as a negative line. */
export const billableLine = z.object({
  // A variant's SKU, or `rabatt` for the discount line.
  article: orderLineRow.shape.sku,
  description: z.string(),
  qty: z.string(),
  unit: z.string(),
  unitPrice: money,
  lineTotal: money,
});

export const orderPlacedPayload = z.object({
  orderId: order.id,
  number: order.number,
  customer: entityRef,
  // Checkout defaults an absent method to `invoice`, so the event always names one.
  paymentMethod: checkoutInput.shape.paymentMethod.unwrap(),
  billable: z.array(billableLine),
  subtotal: money,
  discount: money,
  total: money,
});

/** `ModuleRegistration.emittedPayloads` for `shopModule`: one entry per type its manifest emits. */
export const shopEmittedPayloads = [
  { type: 'commerce.order-placed', schemaVersion: 1, payload: orderPlacedPayload },
] as const;

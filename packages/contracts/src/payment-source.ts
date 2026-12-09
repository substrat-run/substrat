import { z } from 'zod';
import { instant } from './ids.js';
import { currencyCode, moneyAmount } from './money.js';

/**
 * Payment-source vocabulary (#3189): what a vertical sees of a payment it asked a provider to take,
 * whichever provider takes it.
 *
 * A payment source is a connector whose far side takes money from a buyer: a hosted checkout the
 * buyer is sent to, and the outcome the provider reports afterwards. The first is Stripe; Swish and
 * Klarna are the next this vocabulary has to hold. A vertical codes against these names, so moving
 * from one provider to another keeps its landing operation, its tables and the schemas it parses.
 * The CONNECTION is still the provider's (its credential, its probe, its binding).
 *
 * One shape crosses today, {@link paymentChange}, landed through the vertical's own operation, one
 * checkout per invoke. The invariants a provider's connector holds, which no schema here can:
 *
 * - **The outcome is read from the provider, never from a callback's body.** A webhook only tells
 *   the connector to look; what lands is what the provider answers when asked. So a forged or
 *   replayed callback can at most cause a re-read.
 * - **Delivery is at least once, keyed by `checkoutId`.** A landing operation upserts by it and may
 *   see the same status twice. `status` only moves forward (`open` → `processing` → `paid` or
 *   `failed`; `open` → `expired`), so a vertical that sees an older status after a newer one keeps
 *   the newer.
 * - **`reference` is the vertical's own.** It is what the vertical passed when it asked for the
 *   checkout (an order id, an invoice id), handed back unchanged, so the landing operation finds
 *   its own row without a lookup table.
 * - **Money is a decimal string with its currency**, converted from the provider's minor units
 *   exactly, never through a float.
 * - **`live` says whether real money moved.** A provider's test mode completes checkouts with test
 *   cards, so a vertical that ships goods or unlocks access checks it, or refuses test payments in
 *   production itself.
 *
 * What is NOT here, by decision:
 *
 * - **Refunds and disputes.** They change a paid checkout after the fact and want their own record
 *   and their own permission; `change` is a discriminator so they can be added without a bump.
 * - **Subscriptions.** A recurring charge is a different lifecycle from a one-off checkout.
 * - **Line items.** The vertical sent them and holds them; the outcome carries the total charged.
 *
 * `customerEmail` is personal data. A vertical that lands it declares the column as such.
 */

/**
 * Where a checkout stands.
 *
 * - `open`: the buyer has not finished.
 * - `processing`: the buyer finished, and the payment method settles later (a bank debit).
 * - `paid`: the money is the seller's. The only status a vertical should deliver against.
 * - `failed`: the buyer finished, and the payment did not go through.
 * - `expired`: the checkout closed before the buyer finished. Nothing was charged.
 */
export const paymentCheckoutStatus = z.enum(['open', 'processing', 'paid', 'failed', 'expired']);
export type PaymentCheckoutStatus = z.infer<typeof paymentCheckoutStatus>;

/** The statuses a checkout cannot leave. */
export const FINAL_PAYMENT_CHECKOUT_STATUSES: readonly PaymentCheckoutStatus[] = ['paid', 'failed', 'expired'];

/**
 * A checkout as it now stands at the provider.
 *
 * `status` is the one fact a vertical branches on; `providerStatus` is the provider's own words for
 * display, and branching on it binds a vertical to one provider. `amount` is the total the checkout
 * charges (or charged), tax included when the provider adds it.
 */
export const paymentCheckoutUpsert = z.object({
  record: z.literal('checkout'),
  change: z.literal('upsert'),
  connectionId: z.string().min(1),
  /** The checkout's id at the provider — the stable key. */
  checkoutId: z.string().min(1),
  /** The vertical's own reference, exactly as it asked for the checkout. */
  reference: z.string().min(1),
  status: paymentCheckoutStatus,
  providerStatus: z.string(),
  live: z.boolean(),
  currency: currencyCode,
  amount: moneyAmount,
  /** When the provider took the money, or `null` until it has. */
  paidAt: instant.nullable(),
  customerEmail: z.string().nullable(),
  createdAt: instant.nullable(),
  /**
   * When the connector read this status from the provider. A provider that keeps no "last changed"
   * time (Stripe's checkout does not) is read on observation, which is what orders two deliveries.
   */
  observedAt: instant,
});
export type PaymentCheckoutUpsert = z.infer<typeof paymentCheckoutUpsert>;

/**
 * What a payment connector lands through the binding's operation, one checkout per invoke — parsed
 * with this schema on the way out, so a vertical compiled against one version of a connector gets a
 * throw rather than a reshaped record from another.
 */
export const paymentChange = z.discriminatedUnion('record', [paymentCheckoutUpsert]);
export type PaymentChange = z.infer<typeof paymentChange>;

/**
 * A saved card, as the provider now holds it for one holder (D-88, #3186): what a connector lands when
 * a card is added, replaced or removed through the provider's own pages (a hosted setup page, a customer
 * portal). It is a second shape beside {@link paymentChange}, never a member of it, so a vertical that
 * switches over a payment's `record` is not handed one it has no case for. It lands through the
 * operation bound to the scope a card setup was opened for, and only there. A binding records no
 * purpose, so whoever opens a card setup opens it only on a scope whose landing operation takes this
 * shape: the platform opens one only on its billing app's own install, never on a shop's.
 *
 * - **`holder` is the opener's own.** What the caller named when it asked for the setup page (the
 *   platform's billing app names a team), handed back unchanged.
 * - **It is the whole standing, not a delta.** Each landing says whether the holder has a card now,
 *   read from the provider when it lands, so two deliveries out of order are told apart by
 *   `observedAt` and the later wins.
 * - **No card data.** The brand, the last four digits and the expiry, for a person to recognise the
 *   card by; never the number, which neither the platform nor the vertical ever sees.
 */
export const paymentCardChange = z.object({
  record: z.literal('card'),
  change: z.literal('upsert'),
  connectionId: z.string().min(1),
  /** What the opener named the card's holder, unchanged. */
  holder: z.string().min(1),
  /** The provider's customer the card is saved on. */
  customerId: z.string().min(1),
  /** Whether the holder has a card to charge now. */
  hasCard: z.boolean(),
  /** The card that is charged, or null when there is none. */
  card: z
    .object({
      brand: z.string().min(1),
      last4: z.string().regex(/^\d{4}$/),
      expMonth: z.number().int().min(1).max(12),
      expYear: z.number().int().min(2000),
    })
    .nullable(),
  /** Whether the card can be charged real money: false for a provider's test mode. */
  live: z.boolean(),
  /** When the connector read this standing from the provider; the later of two wins. */
  observedAt: instant,
});
export type PaymentCardChange = z.infer<typeof paymentCardChange>;

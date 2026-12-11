import { connectionId as connectionIdSchema, instant } from '@substrat-run/contracts';
import { z } from 'zod';
import { STRIPE_CARD_KEY_PERMISSIONS, StripeApi, StripeApiError, type StripeEvent, type StripePaymentMethod } from './api.js';
import { StripeMoneyError, toMinorUnits } from './money.js';
import type { StripeConnection, StripeConnectionDoor, StripeState } from './connection.js';
import { ensureStripeWebhook, listStripeBindings, StripeAccountMismatch, StripeCheckoutRefusal, type StripeCallOptions } from './index.js';

/**
 * The card standing this connector lands: contracts' `paymentCardChange`, field for field. A copy
 * because no published contracts has it yet and this package's contracts peer floor has to be one a
 * vertical can install (`lint:peer-floor`). Once a release carries it, import it from there and raise
 * the floor to that version, as #4022 did for the failure reader.
 */
export const paymentCardChange = z.object({
  record: z.literal('card'),
  change: z.literal('upsert'),
  connectionId: z.string().min(1),
  holder: z.string().min(1),
  customerId: z.string().min(1),
  hasCard: z.boolean(),
  card: z
    .object({
      brand: z.string().min(1),
      last4: z.string().regex(/^\d{4}$/),
      expMonth: z.number().int().min(1).max(12),
      expYear: z.number().int().min(2000),
    })
    .nullable(),
  live: z.boolean(),
  observedAt: instant,
});
export type PaymentCardChange = z.infer<typeof paymentCardChange>;

/**
 * Saved cards (D-88, #3186): the platform's billing app asks for a hosted page that saves a card for
 * one holder (a team), a portal where the holder replaces or removes it, and hears back whether the
 * holder has a card, in the provider-neutral {@link PaymentCardChange}.
 *
 * - **One Stripe customer per holder,** created on the first setup and kept at
 *   `stripe:customer:<scopeId>:<holder>` in this connection's state, on the account it was made on. Its
 *   metadata names the connection, the scope and the holder, so a webhook about a customer whose row
 *   was never written still finds where it lands.
 * - **The card fact is read, never told.** A completed setup, a card attached or detached, and a
 *   customer updated in the portal are each a hint: the customer and its cards are read back from
 *   Stripe, and what lands is the whole standing then. Delivery is at least once and may come out of
 *   order; `observedAt` orders it.
 * - **The card invoices are charged to** is the customer's default. A holder with cards and no
 *   default (the first card, or the default removed) gets the newest made the default before the
 *   standing lands, so an invoice always has a card to go to while one is saved.
 *
 * What it does NOT do: charge anything (invoice items are the billing app's next step), or keep a
 * card's number, which never leaves Stripe's pages.
 */

/** One holder's Stripe customer, as this connection keeps it. */
export interface StripeCustomerRow {
  customerId: string;
  scopeId: string;
  holder: string;
  /** The account and mode it was created on; it is read with no other. */
  account: string;
  createdAt: string;
}

const CUSTOMER_PREFIX = 'stripe:customer:';
const customerKey = (scopeId: string, holder: string): string => `${CUSTOMER_PREFIX}${scopeId}:${holder}`;

/** How long a setup page stays open; Stripe's range is 30 minutes to a day. */
const SETUP_EXPIRY_SECONDS = 60 * 60;

/** What an opener asks a setup page for. */
export interface StripeCardSetupRequest {
  /** Whose card it is, in the opener's own words (the billing app's team id). Handed back on every landing. */
  holder: string;
  /** Where Stripe sends the person once the card is saved. */
  successUrl: string;
  /** Where Stripe sends the person if they leave without saving one. */
  cancelUrl: string;
  /** Prefilled on the customer when one is created; never changed afterwards. */
  email?: string | null;
}

export interface StripeCardSetup {
  connectionId: string;
  checkoutId: string;
  url: string;
  expiresAt: string;
  live: boolean;
}

/**
 * Open a hosted page that saves a card for `holder`, on this connection's account. Refused before
 * anything is opened when the scope is not bound, since the card's standing would have nowhere to land.
 *
 * The standing lands as a {@link PaymentCardChange} through the operation bound to `scopeId`, which a
 * binding does not mark as taking it. So open one only on a scope whose landing operation takes card
 * records: a shop's binding takes `paymentChange` alone. The platform opens them only on its billing
 * app's own install (`billingCardTarget` in control-plane-api).
 */
export async function createStripeCardSetup(
  door: StripeConnectionDoor,
  scopeId: string,
  request: StripeCardSetupRequest,
  options: StripeCallOptions,
): Promise<StripeCardSetup> {
  const connectionId = connectionIdSchema.parse(door.connectionId);
  if (!(await bound(door.state, scopeId))) {
    throw new StripeCheckoutRefusal(`connection ${connectionId} is not bound to this scope, so a card would have nowhere to land; bind it first`, 409);
  }
  const conn = await door.open();
  const api = new StripeApi(conn, { apiBase: options.apiBase, sleep: options.sleep });
  const customerId = await customerFor(conn, api, scopeId, request, options);
  const metadata = { substrat_connection: connectionId, substrat_scope: scopeId, substrat_holder: request.holder };
  const expiresAt = Math.floor(nowOf(options) / 1000) + SETUP_EXPIRY_SECONDS;
  const session = await refusing('open a card setup', () =>
    api.createCheckoutSession(
      {
        mode: 'setup',
        customer: customerId,
        payment_method_types: ['card'],
        client_reference_id: request.holder,
        success_url: request.successUrl,
        cancel_url: request.cancelUrl,
        expires_at: expiresAt,
        metadata,
        setup_intent_data: { metadata },
      },
      `substrat-setup-${mintToken()}`,
    ),
  );
  if (!session.url) throw new StripeCheckoutRefusal('Stripe opened the card setup without a page to send the person to', 503);
  // Best effort, as for a checkout: without an endpoint the standing lands when it is next asked for.
  await ensureStripeWebhook(conn, api, options).catch(() => undefined);
  return { connectionId, checkoutId: session.id, url: session.url, expiresAt: instant.parse(iso(session.expires_at * 1000)), live: session.livemode };
}

/**
 * Open the portal where `holder` replaces or removes their card. Refused (409) for a holder this
 * connection has made no customer for, as there is no card to manage yet.
 */
export async function openStripeCardPortal(
  door: StripeConnectionDoor,
  scopeId: string,
  request: { holder: string; returnUrl: string },
  options: StripeCallOptions,
): Promise<{ url: string }> {
  if (!(await bound(door.state, scopeId))) {
    throw new StripeCheckoutRefusal(`connection ${door.connectionId} is not bound to this scope; bind it first`, 409);
  }
  const row = await customerRowOf(door.state, scopeId, request.holder);
  if (!row) throw new StripeCheckoutRefusal('no card has been saved for this holder yet; add one first', 409);
  const conn = await door.open();
  const api = new StripeApi(conn, { apiBase: options.apiBase, sleep: options.sleep });
  const account = await api.accountRef();
  if (row.account !== account) throw new StripeCheckoutRefusal(new StripeAccountMismatch(`customer ${row.customerId}`, row.account, account).message, 409);
  const session = await refusing('open the card portal', () =>
    api.createPortalSession({ customer: row.customerId, return_url: request.returnUrl }, `substrat-portal-${mintToken()}`),
  );
  return { url: session.url };
}

/** The customer an event is about, if it is one a card standing moves with; null for any other event. */
export function cardCustomerOf(event: StripeEvent): string | null {
  const object = event.data.object as Record<string, unknown>;
  const str = (v: unknown): string | null => (typeof v === 'string' && v !== '' ? v : null);
  if (event.type.startsWith('checkout.session.') && object['object'] === 'checkout.session') {
    return object['mode'] === 'setup' ? str(object['customer']) : null;
  }
  if (event.type === 'payment_method.attached' || event.type === 'payment_method.detached') {
    return str(object['customer']) ?? str(event.data.previous_attributes?.['customer']);
  }
  if (event.type === 'customer.updated' && object['object'] === 'customer') return str(object['id']);
  return null;
}

/**
 * The connection an event's own object says made it, where the object carries the metadata this
 * connector writes (a customer, a setup session): the id, or null when it names none. Undefined where
 * the object cannot say (a payment method), so only a read of the customer can tell.
 */
export function cardEventMaker(event: StripeEvent): string | null | undefined {
  const object = event.data.object as Record<string, unknown>;
  const carries = (event.type === 'customer.updated' && object['object'] === 'customer') || (event.type.startsWith('checkout.session.') && object['object'] === 'checkout.session');
  if (!carries) return undefined;
  const metadata = object['metadata'];
  const made = metadata && typeof metadata === 'object' ? (metadata as Record<string, unknown>)['substrat_connection'] : undefined;
  return typeof made === 'string' && made !== '' ? made : null;
}

/**
 * Read `customerId` and its cards back from Stripe and land the holder's standing in the scope its row
 * (or, for a row never written, its metadata) names. Nothing lands for a customer this connection did
 * not make, or one whose scope is no longer bound. Throws when the landing fails, so the webhook is
 * answered with a failure and Stripe delivers again.
 *
 * The account's own customers raise the same events (their subscriptions, Dashboard edits, other
 * integrations), and a shop's key may not read customers at all. So a customer with no row is ruled
 * out by `madeBy`, the connection the event's own object names, before any read; and where the object
 * cannot say, Stripe refusing the read (403) or not finding the customer (404) means it is not ours.
 * Either throw would fail the delivery, Stripe would retry it for days and in the end disable the
 * endpoint, with the checkout events a shop's payments rely on.
 */
export async function reconcileStripeCard(
  conn: Pick<StripeConnection, 'connection' | 'state' | 'scope'>,
  api: StripeApi,
  customerId: string,
  options: { now?: () => number; madeBy?: string | null },
): Promise<{ landed: boolean; change: PaymentCardChange | null }> {
  const notOurs = { landed: false, change: null } as const;
  let row = (await customerRows(conn.state)).find((r) => r.customerId === customerId) ?? null;
  if (!row && options.madeBy !== undefined && options.madeBy !== conn.connection.id) return notOurs;
  const account = await api.accountRef();
  if (row && row.account !== account) throw new StripeAccountMismatch(`customer ${customerId}`, row.account, account);
  let customer: Awaited<ReturnType<StripeApi['customer']>>;
  try {
    customer = await api.customer(customerId);
  } catch (err) {
    // A customer of our own that cannot be read is a failure; one with no row is somebody else's.
    if (!row && err instanceof StripeApiError && (err.forbidden || err.status === 404)) return notOurs;
    throw err;
  }
  if (!row) {
    // A customer whose row was not written (Stripe answered the create, the write after it failed).
    const scopeId = customer.metadata['substrat_scope'];
    const holder = customer.metadata['substrat_holder'];
    if (customer.deleted || customer.metadata['substrat_connection'] !== conn.connection.id || !scopeId || !holder) return { landed: false, change: null };
    const adopted: StripeCustomerRow = { customerId, scopeId, holder, account, createdAt: iso(nowOf(options)) };
    row = (await conn.state.swap(customerKey(scopeId, holder), undefined, adopted)) ? adopted : await customerRowOf(conn.state, scopeId, holder);
    if (!row || row.customerId !== customerId) return { landed: false, change: null };
  }
  const binding = (await listStripeBindings(conn.state)).find((b) => b.scopeId === row.scopeId);
  if (!binding) return { landed: false, change: null };

  const cards = customer.deleted ? [] : await api.cards(customerId);
  let charged = cards.find((c) => c.id === customer.invoice_settings.default_payment_method) ?? null;
  if (!charged && cards.length > 0) {
    const chosen = newest(cards);
    // What lands is the default Stripe answers with, never the local choice: a card the invoices
    // cannot charge is no card on file.
    const updated = await api.setDefaultPaymentMethod(customerId, chosen.id, `substrat-default-${mintToken()}`);
    charged = updated.invoice_settings.default_payment_method === chosen.id ? chosen : null;
  }
  const change = paymentCardChange.parse({
    record: 'card',
    change: 'upsert',
    connectionId: conn.connection.id,
    holder: row.holder,
    customerId,
    hasCard: charged !== null,
    card: charged?.card ? { brand: charged.card.brand, last4: charged.card.last4, expMonth: charged.card.exp_month, expYear: charged.card.exp_year } : null,
    live: account.endsWith(':live'),
    observedAt: iso(nowOf(options)),
  });
  const scope = await conn.scope(row.scopeId);
  await scope.invoke(binding.operation, change);
  return { landed: true, change };
}

/**
 * Re-read `holder`'s standing on demand (the opener's floor where no webhook arrives: a key that may
 * not register an endpoint, or a delivery Stripe gave up on). Null for a holder with no customer yet.
 */
export async function refreshStripeCard(
  door: StripeConnectionDoor,
  scopeId: string,
  holder: string,
  options: StripeCallOptions,
): Promise<PaymentCardChange | null> {
  const row = await customerRowOf(door.state, scopeId, holder);
  if (!row) return null;
  const conn = await door.open();
  const api = new StripeApi(conn, { apiBase: options.apiBase, sleep: options.sleep });
  return (await reconcileStripeCard(conn, api, row.customerId, options)).change;
}

/** One team-month's overage (D-88): what the opener asks this connection to charge. */
export interface StripeOverageCharge {
  holder: string;
  /** The UTC month charged for, `YYYY-MM`. */
  period: string;
  /** What is owed, a decimal US dollar amount in whole cents (`2.30`). */
  amountUsd: string;
  /** The line the team reads on its invoice, or the invoice's own description when `lines` is given. */
  description: string;
  /**
   * The charge itemised (D-80: a managed tenant's usage is billed to the team that provisioned it),
   * summing to `amountUsd` in cents. Absent, the invoice carries one line, `description`.
   */
  lines?: readonly StripeOverageLine[];
}

/** One line of an itemised overage invoice. */
export interface StripeOverageLine {
  /** Stable within the team-month (`own`, `managed:<tenantId>`, `allowance`): a retry finds its line by it. */
  key: string;
  description: string;
  /** Whole cents, negative for a credit such as the free allowance. */
  amountMinor: number;
}

/** The most lines one overage invoice carries: the connector reads an invoice's first 100 lines back. */
export const STRIPE_OVERAGE_LINES_MAX = 50;

export interface StripeOverageCharged {
  invoiceId: string;
  amountMinor: number;
  /** Stripe's invoice status after finalizing (`open`, then `paid` once the card is charged). */
  status: string | null;
  /** True when this team-month was charged before, and nothing new was opened. */
  already: boolean;
  live: boolean;
}

/**
 * The record of one team-month's charge, kept at `stripe:overage:<scopeId>:<holder>:<period>` as each
 * step lands, so a retry resumes where the last stopped and a month is never charged twice.
 */
export interface StripeOverageRow {
  holder: string;
  period: string;
  account: string;
  customerId: string;
  amountMinor: number;
  invoiceId: string;
  /** Set once every line is on the invoice: the only line's id, or the first line's when itemised. */
  itemId: string | null;
  /**
   * The itemised plan, kept as the draft is opened: a retry makes these lines, whatever lines it was
   * asked for, so a month's invoice never mixes two plans. Absent for a one-line charge.
   */
  lines?: StripeOverageLine[];
  /** Each itemised line's invoice item, by `key`, as it lands. */
  itemIds?: Record<string, string>;
  finalized: boolean;
  createdAt: string;
}

const OVERAGE_PREFIX = 'stripe:overage:';
const overageKey = (scopeId: string, holder: string, period: string) => `${OVERAGE_PREFIX}${scopeId}:${holder}:${period}`;

/** One team-month's charge as this connection recorded it, under whichever install charged it. */
export interface StripeOverageRecord {
  scopeId: string;
  invoiceId: string;
  amountMinor: number;
  /** Finalized: Stripe was asked to charge the card, so the month is charged. */
  finalized: boolean;
  live: boolean;
}

/**
 * Every charge of `holder`'s `period` this connection recorded, read from its state alone: no call to
 * Stripe and no credential, so a connection that is no longer bound to the install still answers. The
 * control plane asks every other Stripe connection of the billing app before it charges a month through
 * the current one (D-88): a month charged through a connection staff have since moved off is charged.
 */
export async function stripeOverageRecords(state: StripeState, holder: string, period: string): Promise<StripeOverageRecord[]> {
  const records: StripeOverageRecord[] = [];
  for (const { key, value } of await state.list(OVERAGE_PREFIX)) {
    if (!isOverageRow(value) || value.holder !== holder || value.period !== period) continue;
    const scopeId = key.slice(OVERAGE_PREFIX.length).split(':')[0] ?? '';
    records.push({ scopeId, invoiceId: value.invoiceId, amountMinor: value.amountMinor, finalized: value.finalized, live: !value.account.endsWith(':test') });
  }
  return records;
}

/**
 * Charge `holder` for one month's usage past its free allowance (D-88): a draft invoice on the holder's
 * customer, one line on it (or `lines`, each its own item), then finalized so Stripe charges the default card. The draft excludes any
 * other pending line, so a month is billed alone. Each step is recorded as it lands and carries an
 * idempotency key keyed on the team-month, so asking again resumes the charge rather than repeating it,
 * and a month already finalized answers `already` without a call to Stripe. Refused (409) for a holder
 * with no card saved here, and for an amount that differs from the one a charge already started with.
 */
export async function chargeStripeOverage(
  door: StripeConnectionDoor,
  scopeId: string,
  charge: StripeOverageCharge,
  options: StripeCallOptions,
): Promise<StripeOverageCharged> {
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(charge.period)) throw new StripeCheckoutRefusal(`'${charge.period}' is not a month, YYYY-MM`, 400);
  let amountMinor: number;
  try {
    amountMinor = toMinorUnits(charge.amountUsd, 'usd');
  } catch (err) {
    if (err instanceof StripeMoneyError) throw new StripeCheckoutRefusal(err.message, 400);
    throw err;
  }
  if (amountMinor <= 0) throw new StripeCheckoutRefusal('an overage charge is more than nothing', 400);
  const plan = charge.lines === undefined ? null : overagePlan(charge.lines, amountMinor);
  if (!(await bound(door.state, scopeId))) {
    throw new StripeCheckoutRefusal(`connection ${door.connectionId} is not bound to this scope; bind it first`, 409);
  }
  const customer = await customerRowOf(door.state, scopeId, charge.holder);
  if (!customer) throw new StripeCheckoutRefusal('no card has been saved for this holder, so there is nothing to charge', 409);
  const key = overageKey(scopeId, charge.holder, charge.period);
  let raw = await door.state.get(key);
  let row = isOverageRow(raw) ? raw : null;
  if (row && row.amountMinor !== amountMinor) {
    throw new StripeCheckoutRefusal(`${charge.period} was charged at ${row.amountMinor} cents already, not ${amountMinor}`, 409);
  }
  if (row?.finalized) return { invoiceId: row.invoiceId, amountMinor, status: null, already: true, live: !row.account.endsWith(':test') };
  if (!row) {
    // The month is the team's, not the install's: one charged under an earlier install of the billing
    // app, on this connection, is charged.
    const earlier = (await stripeOverageRecords(door.state, charge.holder, charge.period)).find((r) => r.scopeId !== scopeId);
    if (earlier && earlier.amountMinor !== amountMinor) {
      throw new StripeCheckoutRefusal(`${charge.period} was charged at ${earlier.amountMinor} cents already, not ${amountMinor}`, 409);
    }
    if (earlier?.finalized) return { invoiceId: earlier.invoiceId, amountMinor, status: null, already: true, live: earlier.live };
    if (earlier) {
      throw new StripeCheckoutRefusal(
        `${charge.period} was started under install ${earlier.scopeId} (invoice ${earlier.invoiceId}); finish it there, or void the draft in Stripe`,
        409,
      );
    }
  }

  const conn = await door.open();
  const api = new StripeApi(conn, { apiBase: options.apiBase, sleep: options.sleep });
  const account = await api.accountRef();
  if (customer.account !== account) throw new StripeCheckoutRefusal(new StripeAccountMismatch(`customer ${customer.customerId}`, customer.account, account).message, 409);
  if (row && row.account !== account) throw new StripeCheckoutRefusal(new StripeAccountMismatch(`invoice ${row.invoiceId}`, row.account, account).message, 409);
  const digest = await sha256Hex(JSON.stringify([conn.connection.id, account, scopeId, charge.holder, charge.period]));
  const metadata = { substrat_connection: conn.connection.id, substrat_scope: scopeId, substrat_holder: charge.holder, substrat_period: charge.period };
  /** Record the next step; a row another ask recorded first wins, and is carried on from. */
  const record = async (next: StripeOverageRow): Promise<StripeOverageRow> => {
    if (await door.state.swap(key, raw, next)) {
      raw = next;
      return next;
    }
    raw = await door.state.get(key);
    if (!isOverageRow(raw) || raw.amountMinor !== amountMinor) throw new StripeCheckoutRefusal(`${charge.period} is being charged by another request; ask again`, 409);
    return raw;
  };

  if (!row) {
    const draft = await refusing('open an invoice', () =>
      api.createInvoice(
        {
          customer: customer.customerId,
          collection_method: 'charge_automatically',
          auto_advance: false,
          pending_invoice_items_behavior: 'exclude',
          description: charge.description,
          metadata,
        },
        `substrat-overage-invoice-${digest}`,
      ),
    );
    row = await record({
      holder: charge.holder, period: charge.period, account, customerId: customer.customerId, amountMinor,
      invoiceId: draft.id, itemId: null, ...(plan ? { lines: plan, itemIds: {} } : {}), finalized: false, createdAt: iso(nowOf(options)),
    });
  }
  if (!row.itemId && row.lines) {
    const invoiceId = row.invoiceId;
    const planned = row.lines;
    // As for one line: a line an ask made whose record never landed is adopted by its key, not made again.
    const lines = await refusing('read the invoice', () => api.invoiceLines(invoiceId));
    let first = row.itemIds?.[planned[0]!.key] ?? null;
    for (const line of planned) {
      if (row.itemIds?.[line.key]) continue;
      const made = lines.find(
        (l) => l.metadata['substrat_connection'] === conn.connection.id && l.metadata['substrat_holder'] === charge.holder &&
          l.metadata['substrat_period'] === charge.period && l.metadata['substrat_line'] === line.key,
      );
      const itemId = made
        ? made.id
        : (await refusing('add an overage line', () =>
            api.createInvoiceItem(
              { customer: customer.customerId, invoice: invoiceId, amount: line.amountMinor, currency: 'usd', description: line.description, metadata: { ...metadata, substrat_line: line.key } },
              `substrat-overage-item-${digest}-${line.key}`,
            ),
          )).id;
      first ??= itemId;
      row = await record({ ...row, itemIds: { ...row.itemIds, [line.key]: itemId } });
    }
    if (!row.itemId) row = await record({ ...row, itemId: row.itemIds?.[planned[0]!.key] ?? first });
  }
  if (!row.itemId && !row.lines) {
    const invoiceId = row.invoiceId;
    // A line made by an ask whose record never landed is adopted, not made again: past Stripe's day of
    // idempotency the same key would add a second line, and the finalize would charge both.
    const lines = await refusing('read the invoice', () => api.invoiceLines(invoiceId));
    const made = lines.find((l) => l.metadata['substrat_connection'] === conn.connection.id && l.metadata['substrat_holder'] === charge.holder && l.metadata['substrat_period'] === charge.period);
    const itemId = made
      ? made.id
      : (await refusing('add the overage line', () =>
          api.createInvoiceItem(
            { customer: customer.customerId, invoice: invoiceId, amount: amountMinor, currency: 'usd', description: charge.description, metadata },
            `substrat-overage-item-${digest}`,
          ),
        )).id;
    row = await record({ ...row, itemId });
  }
  if (row.finalized) return { invoiceId: row.invoiceId, amountMinor, status: null, already: true, live: !account.endsWith(':test') };
  const invoiceId = row.invoiceId;
  // What Stripe would charge is read back before it is asked to: an invoice due anything but this
  // month's amount is left a draft for staff, never charged.
  const drafted = await refusing('read the invoice', () => api.invoice(invoiceId));
  if (drafted.status !== 'draft') {
    // Finalized by an ask whose record never landed: recorded now, charged once.
    row = await record({ ...row, finalized: true });
    return { invoiceId, amountMinor, status: drafted.status, already: true, live: drafted.livemode ?? !account.endsWith(':test') };
  }
  if (drafted.amount_due !== amountMinor || drafted.currency !== 'usd') {
    throw new StripeCheckoutRefusal(
      `invoice ${invoiceId} is due ${drafted.amount_due} ${drafted.currency}, not ${amountMinor} usd, so it is left a draft for staff to check in Stripe`,
      409,
    );
  }
  const finalized = await refusing('finalize the invoice', () => api.finalizeInvoice(invoiceId, { auto_advance: true }, `substrat-overage-finalize-${digest}`));
  row = await record({ ...row, finalized: true });
  return { invoiceId: row.invoiceId, amountMinor, status: finalized.status, already: false, live: finalized.livemode ?? !account.endsWith(':test') };
}

/**
 * The lines of an itemised charge, checked: each key once and short enough for an idempotency key, each
 * amount whole cents, and the whole summing to what is charged, so the invoice is due exactly that.
 */
function overagePlan(lines: readonly StripeOverageLine[], amountMinor: number): StripeOverageLine[] {
  if (lines.length === 0 || lines.length > STRIPE_OVERAGE_LINES_MAX) {
    throw new StripeCheckoutRefusal(`an itemised charge has 1 to ${STRIPE_OVERAGE_LINES_MAX} lines, not ${lines.length}`, 400);
  }
  const keys = new Set<string>();
  let sum = 0;
  for (const line of lines) {
    if (!/^[A-Za-z0-9:_-]{1,80}$/.test(line.key) || keys.has(line.key)) throw new StripeCheckoutRefusal(`'${line.key}' is not a line key, or is given twice`, 400);
    if (!Number.isSafeInteger(line.amountMinor)) throw new StripeCheckoutRefusal(`line '${line.key}' is not whole cents`, 400);
    if (line.description.trim() === '' || line.description.length > 500) throw new StripeCheckoutRefusal(`line '${line.key}' has no description, or one past 500 characters`, 400);
    keys.add(line.key);
    sum += line.amountMinor;
  }
  if (sum !== amountMinor) throw new StripeCheckoutRefusal(`the lines sum to ${sum} cents, not the ${amountMinor} charged`, 400);
  return lines.map(({ key, description, amountMinor: cents }) => ({ key, description, amountMinor: cents }));
}

function isOverageRow(v: unknown): v is StripeOverageRow {
  return typeof v === 'object' && v !== null && typeof (v as StripeOverageRow).invoiceId === 'string' && typeof (v as StripeOverageRow).amountMinor === 'number';
}

/** The holder's customer on this connection's account: the one it keeps, or a new one. */
async function customerFor(
  conn: Pick<StripeConnection, 'connection' | 'state'>,
  api: StripeApi,
  scopeId: string,
  request: StripeCardSetupRequest,
  options: { now?: () => number },
): Promise<string> {
  const account = await api.accountRef();
  const key = customerKey(scopeId, request.holder);
  const raw = await conn.state.get(key);
  const held = isCustomerRow(raw) ? raw : null;
  if (held && held.account === account) return held.customerId;
  const metadata = { substrat_connection: conn.connection.id, substrat_scope: scopeId, substrat_holder: request.holder };
  // Keyed on what it is made for, so two asks racing within Stripe's idempotency window make one.
  const idempotency = `substrat-customer-${await sha256Hex(JSON.stringify([conn.connection.id, account, scopeId, request.holder, request.email ?? null]))}`;
  const customer = await refusing('save a customer', () =>
    api.createCustomer({ ...(request.email ? { email: request.email } : {}), metadata }, idempotency),
  );
  const row: StripeCustomerRow = { customerId: customer.id, scopeId, holder: request.holder, account, createdAt: iso(nowOf(options)) };
  if (await conn.state.swap(key, raw, row)) return customer.id;
  // Another ask wrote first: its customer is the holder's.
  const winner = await customerRowOf(conn.state, scopeId, request.holder);
  return winner?.account === account ? winner.customerId : customer.id;
}

/** Stripe's refusal in the opener's terms: the key's, the account's, or the request's. */
async function refusing<T>(what: string, call: () => Promise<T>): Promise<T> {
  try {
    return await call();
  } catch (err) {
    if (err instanceof StripeApiError && err.refused) throw new StripeCheckoutRefusal("Stripe no longer accepts this connection's key; reconnect Stripe", 409);
    if (err instanceof StripeApiError && err.forbidden) throw new StripeCheckoutRefusal(`this connection's key may not ${what}; it needs ${STRIPE_CARD_KEY_PERMISSIONS.join(', ')}`, 409);
    // A portal that was never configured on the account, a URL Stripe will not take: Stripe's own words.
    if (err instanceof StripeApiError && err.status >= 400 && err.status < 500) throw new StripeCheckoutRefusal(`Stripe refused to ${what}: ${err.message}`, 400);
    throw err;
  }
}

async function bound(state: StripeState, scopeId: string): Promise<boolean> {
  return (await listStripeBindings(state)).some((b) => b.scopeId === scopeId);
}

async function customerRowOf(state: StripeState, scopeId: string, holder: string): Promise<StripeCustomerRow | null> {
  const raw = await state.get(customerKey(scopeId, holder));
  return isCustomerRow(raw) ? raw : null;
}

async function customerRows(state: StripeState): Promise<StripeCustomerRow[]> {
  return (await state.list(CUSTOMER_PREFIX)).map((r) => r.value).filter(isCustomerRow);
}

function isCustomerRow(v: unknown): v is StripeCustomerRow {
  return typeof v === 'object' && v !== null && typeof (v as StripeCustomerRow).customerId === 'string';
}

const newest = (cards: StripePaymentMethod[]): StripePaymentMethod => cards.reduce((a, b) => (b.created > a.created ? b : a));
const nowOf = (options: { now?: () => number }): number => options.now?.() ?? Date.now();
const iso = (ms: number): string => new Date(ms).toISOString();

function mintToken(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  return [...bytes].map((b) => b.toString(16).padStart(2, '0')).join('');
}

async function sha256Hex(text: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

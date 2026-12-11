import type { FetchLike } from '@substrat-run/kernel';
import { STRIPE_API_BASE, STRIPE_API_VERSION } from './api.js';
import { stripeSignatureHeader } from './signature.js';

/**
 * A Stripe account in memory — the calls the connector makes, enough to run the probe, the
 * checkout round trip and the webhook without Stripe.
 *
 * **What a mock proves:** that our shape works — the pinned version, Bearer auth, the form body,
 * idempotency, the outcome read through the expanded PaymentIntent, the signed webhook. **What it
 * cannot prove:** that our reading of Stripe's API is right. The mock IS our reading; a run against
 * a test-mode account is what checks it.
 *
 * Strict where a convenient mock would let a client be wrong while every test passes:
 *
 * 1. **`Stripe-Version` must be the pinned one**, or the request is a 400.
 * 2. **A POST must be a form body and carry an `Idempotency-Key`.** Stripe takes a POST without
 *    one; this connector never sends one, so a missing key here is the connector's bug.
 * 3. **A reused idempotency key with a different body is a 400**, as Stripe answers it.
 * 4. **A session read without both expands answers `payment_intent` as a bare id**, so a client
 *    that forgets them cannot read an outcome.
 */
export interface StripeMockOptions {
  secretKey?: string;
  accountId?: string;
  /** Null: the account has no dashboard name and no business name. */
  accountName?: string | null;
  /** False: the key is a restricted key without Account read. */
  accountReadable?: boolean;
  /** False: a refusal for a missing permission does not name the account. */
  refusalNamesAccount?: boolean;
  /** False: the key is a restricted key without Checkout Sessions. */
  checkoutAllowed?: boolean;
  /** False: the key is a restricted key without Webhook Endpoints write. */
  webhooksAllowed?: boolean;
  /** False: the key is a restricted key without Customers read, as a shop's is. */
  customerReadable?: boolean;
  /** Answer the first N requests with 429. */
  rateLimitFirst?: number;
  /** The mock's clock, in ms; `Date.now` by default. */
  now?: () => number;
  /** False: the account never saved its customer portal settings, so Stripe opens no portal. */
  portalConfigured?: boolean;
}

type Json = Record<string, unknown>;

interface MockResponse {
  ok: boolean;
  status: number;
  headers: { get(name: string): string | null };
  text(): Promise<string>;
  json(): Promise<unknown>;
}

const respond = (status: number, body: unknown): MockResponse => {
  const text = JSON.stringify(body);
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: { get: () => null },
    text: async () => text,
    json: async () => JSON.parse(text) as unknown,
  };
};
const stripeError = (status: number, message: string, type = 'invalid_request_error', code?: string) =>
  respond(status, { error: { type, message, ...(code ? { code } : {}) } });

/** Stripe's bracket form, decoded into flat `key → value` pairs (arrays keep their brackets). */
function decodeForm(body: string): Map<string, string> {
  const out = new Map<string, string>();
  for (const pair of body.split('&')) {
    if (pair === '') continue;
    const at = pair.indexOf('=');
    out.set(decodeURIComponent(pair.slice(0, at)), decodeURIComponent(pair.slice(at + 1).replace(/\+/g, ' ')));
  }
  return out;
}

/** A POST's `metadata[…]` pairs. */
function metadataOf(form: Map<string, string>): Record<string, string> {
  const metadata: Record<string, string> = {};
  for (const [k, v] of form) {
    const m = /^metadata\[(.+)\]$/.exec(k);
    if (m) metadata[m[1]!] = v;
  }
  return metadata;
}

interface MockSession {
  id: string;
  mode: 'payment' | 'setup';
  customer: string | null;
  status: 'open' | 'complete' | 'expired';
  payment_status: 'paid' | 'unpaid' | 'no_payment_required';
  amount_total: number | null;
  currency: string | null;
  client_reference_id: string | null;
  customer_email: string | null;
  created: number;
  expires_at: number;
  livemode: boolean;
  metadata: Record<string, string>;
  intent: { id: string; status: string; charge: { id: string; created: number } | null };
}

interface MockInvoice {
  id: string;
  customer: string;
  status: string;
  amountDue: number;
  currency: string;
  collection: string;
  autoAdvance: boolean;
  metadata: Record<string, string>;
  items: string[];
}

export class StripeMock {
  private key: string;
  readonly accountId: string;
  readonly requests: string[] = [];
  readonly sessions = new Map<string, MockSession>();
  readonly customers = new Map<string, { id: string; email: string | null; metadata: Record<string, string>; defaultPaymentMethod: string | null; deleted: boolean }>();
  readonly paymentMethods = new Map<string, { id: string; customer: string | null; created: number; card: { brand: string; last4: string; exp_month: number; exp_year: number } }>();
  readonly events = new Map<string, Json>();
  readonly invoiceItems = new Map<string, { id: string; customer: string; amount: number; currency: string; description: string | null; metadata: Record<string, string>; invoice: string | null }>();
  readonly invoices = new Map<string, MockInvoice>();
  /** Forget every idempotency key, as Stripe does a day after a key was first used. */
  expireIdempotencyKeys(): void {
    this.idempotency.clear();
  }

  /** The next this many invoice finalizations fail as a 500, as a Stripe outage would. */
  failInvoiceFinalizes = 0;
  readonly endpoints: { id: string; url: string; secret: string; enabledEvents: string[]; apiVersion: string | null }[] = [];
  private readonly options: StripeMockOptions;
  private readonly idempotency = new Map<string, { body: string; answer: MockResponse }>();
  private counter = 0;
  private limited = 0;

  constructor(options: StripeMockOptions = {}) {
    this.options = options;
    this.key = options.secretKey ?? 'rk_test_51MockKey000000000000';
    this.accountId = options.accountId ?? 'acct_1MockAccount';
  }

  /** The one key this account accepts now. */
  get secretKey(): string {
    return this.key;
  }

  /** The tenant rolls the key in Stripe: the same account and mode, and only the new key is accepted. */
  roll(secretKey: string): void {
    if (secretKey.includes('_live_') !== this.key.includes('_live_')) throw new Error('a rolled key keeps its mode');
    this.key = secretKey;
  }

  /** What the connector's credential is once stored: the one key this account accepts, pinned to its account and mode. */
  get secret(): { secretKey: string; account: string } {
    return { secretKey: this.secretKey, account: `${this.accountId}:${this.secretKey.includes('_live_') ? 'live' : 'test'}` };
  }

  private clock: (() => number) | undefined;

  /** Share a test's clock, so a session's times and the connector's agree. */
  useClock(now: () => number): void {
    this.clock = now;
  }

  private now(): number {
    return (this.clock ?? this.options.now)?.() ?? Date.now();
  }

  private seconds(): number {
    return Math.floor(this.now() / 1000);
  }

  private next(prefix: string): string {
    this.counter += 1;
    const live = this.secretKey.includes('_live_');
    // Only a Checkout Session's id SAYS its mode (`cs_test_…`); an event's, an intent's, a charge's or
    // an endpoint's is one alphanumeric run (`evt_1N…`), and the connector holds an event id to that.
    const shown = prefix === 'cs' ? (live ? 'live_' : 'test_') : '';
    // The account and the mode are still in every id, as Stripe's ids are unique across accounts and
    // across test and live: two mocks never share one, even a test and a live mock of one account.
    const mode = live ? 'Live' : 'Test';
    return `${prefix}_${shown}Mock${mode}${this.accountId.replace(/[^A-Za-z0-9]/g, '')}${String(this.counter).padStart(6, '0')}`;
  }

  get fetch(): FetchLike {
    return (async (input: string, init?: { method?: string; headers?: Record<string, string>; body?: unknown }) =>
      this.answer(input, init?.method ?? 'GET', init?.headers ?? {}, typeof init?.body === 'string' ? init.body : '')) as unknown as FetchLike;
  }

  private answer(input: string, method: string, headers: Record<string, string>, body: string): MockResponse {
    if (!input.startsWith(STRIPE_API_BASE)) throw new TypeError(`fetch failed: getaddrinfo ENOTFOUND (${input.slice(0, 40)})`);
    const pathAndQuery = input.slice(STRIPE_API_BASE.length);
    this.requests.push(`${method} ${pathAndQuery}`);
    if (this.limited < (this.options.rateLimitFirst ?? 0)) {
      this.limited += 1;
      return stripeError(429, 'Too many requests', 'rate_limit_error', 'rate_limit');
    }
    if (headers['Authorization'] !== `Bearer ${this.secretKey}`) {
      return stripeError(401, `Invalid API Key provided: ${(headers['Authorization'] ?? '').slice(7, 15)}****${(headers['Authorization'] ?? '').slice(-4)}`);
    }
    if (headers['Stripe-Version'] !== STRIPE_API_VERSION) return stripeError(400, `Invalid Stripe API version: ${headers['Stripe-Version']}`);
    const [path = '', query = ''] = pathAndQuery.split('?');
    if (method === 'POST') {
      if (headers['Content-Type'] !== 'application/x-www-form-urlencoded') return stripeError(400, 'a POST body must be form-encoded');
      const key = headers['Idempotency-Key'];
      if (!key) return stripeError(400, 'the connector sends every POST with an Idempotency-Key');
      const seen = this.idempotency.get(key);
      if (seen) {
        return seen.body === body
          ? seen.answer
          : stripeError(400, 'Keys for idempotent requests can only be used with the same parameters they were first used with.', 'idempotency_error');
      }
      const answer = this.post(path, decodeForm(body));
      if (answer.ok) this.idempotency.set(key, { body, answer });
      return answer;
    }
    return this.get(path, query);
  }

  private forbidden(permission: string): MockResponse {
    const on = this.options.refusalNamesAccount === false ? '' : ` on account '${this.accountId}'`;
    return stripeError(
      403,
      `The provided key '${this.secretKey.slice(0, 8)}*****${this.secretKey.slice(-4)}' does not have the required permissions for this endpoint${on}. Having the '${permission}' permission would allow this request to continue.`,
    );
  }

  private get(path: string, query: string): MockResponse {
    if (path === '/v1/account') {
      if (this.options.accountReadable === false) return this.forbidden('rak_accounts_kyc_basic_read');
      const name = this.options.accountName === undefined ? 'Acme Mugs' : this.options.accountName;
      return respond(200, { id: this.accountId, object: 'account', country: 'SE', default_currency: 'sek', business_profile: { name }, settings: { dashboard: { display_name: name } } });
    }
    if (path === '/v1/checkout/sessions') {
      if (this.options.checkoutAllowed === false) return this.forbidden('rak_checkout_session_read');
      return respond(200, { object: 'list', data: [], has_more: false });
    }
    if (path === '/v1/webhook_endpoints') {
      if (this.options.webhooksAllowed === false) return this.forbidden('rak_webhook_read');
      return respond(200, { object: 'list', data: [], has_more: false });
    }
    let m = /^\/v1\/checkout\/sessions\/([^/]+)$/.exec(path);
    if (m) {
      if (this.options.checkoutAllowed === false) return this.forbidden('rak_checkout_session_read');
      const session = this.sessions.get(decodeURIComponent(m[1]!));
      if (!session) return stripeError(404, `No such checkout.session: '${m[1]}'`, 'invalid_request_error', 'resource_missing');
      const expands = query.split('&').filter((p) => p.startsWith('expand')).map((p) => decodeURIComponent(p.split('=')[1] ?? ''));
      return respond(200, this.render(session, expands.includes('payment_intent') && expands.includes('payment_intent.latest_charge')));
    }
    m = /^\/v1\/customers\/([^/]+)$/.exec(path);
    if (m) {
      if (this.options.customerReadable === false) return this.forbidden('rak_customer_read');
      const customer = this.customers.get(decodeURIComponent(m[1]!));
      if (!customer) return stripeError(404, `No such customer: '${m[1]}'`, 'invalid_request_error', 'resource_missing');
      return respond(200, this.renderCustomer(customer));
    }
    if (path === '/v1/payment_methods') {
      const pairs = new Map(query.split('&').filter(Boolean).map((p) => { const at = p.indexOf('='); return [decodeURIComponent(p.slice(0, at)), decodeURIComponent(p.slice(at + 1))] as const; }));
      const params = { get: (k: string) => pairs.get(k) ?? null };
      if (params.get('type') !== 'card' || !params.get('customer')) return stripeError(400, 'the connector lists one customer’s cards');
      const data = [...this.paymentMethods.values()]
        .filter((pm) => pm.customer === params.get('customer'))
        .sort((a, b) => b.created - a.created)
        .map((pm) => ({ id: pm.id, object: 'payment_method', type: 'card', created: pm.created, customer: pm.customer, card: pm.card }));
      return respond(200, { object: 'list', data, has_more: false });
    }
    m = /^\/v1\/invoices\/([^/]+)$/.exec(path);
    if (m) {
      const invoice = this.invoices.get(decodeURIComponent(m[1]!));
      return invoice ? respond(200, this.renderInvoice(invoice)) : stripeError(404, `No such invoice: '${m[1]}'`, 'invalid_request_error', 'resource_missing');
    }
    m = /^\/v1\/invoices\/([^/]+)\/lines$/.exec(path);
    if (m) {
      const invoice = this.invoices.get(decodeURIComponent(m[1]!));
      if (!invoice) return stripeError(404, `No such invoice: '${m[1]}'`, 'invalid_request_error', 'resource_missing');
      const data = invoice.items.map((id) => this.invoiceItems.get(id)!).map((i) => ({ id: `il_${i.id}`, object: 'line_item', amount: i.amount, currency: i.currency, metadata: i.metadata }));
      return respond(200, { object: 'list', data, has_more: false });
    }
    m = /^\/v1\/events\/([^/]+)$/.exec(path);
    if (m) {
      const event = this.events.get(decodeURIComponent(m[1]!));
      return event ? respond(200, event) : stripeError(404, `No such event: '${m[1]}'`, 'invalid_request_error', 'resource_missing');
    }
    return stripeError(404, `Unrecognized request URL (GET: ${path})`);
  }

  private post(path: string, form: Map<string, string>): MockResponse {
    if (path === '/v1/checkout/sessions') {
      if (this.options.checkoutAllowed === false) return this.forbidden('rak_checkout_session_write');
      if (form.get('mode') === 'setup') return this.setupSession(form);
      if (form.get('mode') !== 'payment') return stripeError(400, 'mode must be payment or setup here');
      const currencies = new Set<string>();
      let total = 0;
      for (let i = 0; form.has(`line_items[${i}][quantity]`); i += 1) {
        const unit = Number(form.get(`line_items[${i}][price_data][unit_amount]`));
        const quantity = Number(form.get(`line_items[${i}][quantity]`));
        if (!Number.isInteger(unit) || !form.get(`line_items[${i}][price_data][product_data][name]`)) return stripeError(400, `line_items[${i}] is incomplete`);
        currencies.add(form.get(`line_items[${i}][price_data][currency]`) ?? '');
        total += unit * quantity;
      }
      if (currencies.size !== 1) return stripeError(400, 'every line must be in one currency');
      const metadata: Record<string, string> = {};
      for (const [k, v] of form) {
        const mk = /^metadata\[(.+)\]$/.exec(k);
        if (mk) metadata[mk[1]!] = v;
      }
      const id = this.next('cs');
      const session: MockSession = {
        id,
        mode: 'payment',
        customer: null,
        status: 'open',
        payment_status: total === 0 ? 'no_payment_required' : 'unpaid',
        amount_total: total,
        currency: [...currencies][0]!,
        client_reference_id: form.get('client_reference_id') ?? null,
        customer_email: form.get('customer_email') ?? null,
        created: this.seconds(),
        expires_at: Number(form.get('expires_at') ?? this.seconds() + 86_400),
        livemode: this.secretKey.includes('_live_'),
        metadata,
        intent: { id: this.next('pi'), status: 'requires_payment_method', charge: null },
      };
      this.sessions.set(id, session);
      return respond(200, this.render(session, false));
    }
    const m = /^\/v1\/checkout\/sessions\/([^/]+)\/expire$/.exec(path);
    if (m) {
      const session = this.sessions.get(decodeURIComponent(m[1]!));
      if (!session) return stripeError(404, `No such checkout.session: '${m[1]}'`, 'invalid_request_error', 'resource_missing');
      if (session.status !== 'open') return stripeError(400, `Only Checkout Sessions with a status in ["open"] can be expired.`);
      session.status = 'expired';
      this.emit('checkout.session.expired', session);
      return respond(200, this.render(session, false));
    }
    if (path === '/v1/customers') {
      const metadata = metadataOf(form);
      const customer = { id: this.next('cus'), email: form.get('email') ?? null, metadata, defaultPaymentMethod: null, deleted: false };
      this.customers.set(customer.id, customer);
      return respond(200, this.renderCustomer(customer));
    }
    const mc = /^\/v1\/customers\/([^/]+)$/.exec(path);
    if (mc) {
      const customer = this.customers.get(decodeURIComponent(mc[1]!));
      if (!customer || customer.deleted) return stripeError(404, `No such customer: '${mc[1]}'`, 'invalid_request_error', 'resource_missing');
      const pm = form.get('invoice_settings[default_payment_method]');
      if (pm !== undefined) {
        if (this.paymentMethods.get(pm)?.customer !== customer.id) return stripeError(400, `The payment method ${pm} is not attached to customer ${customer.id}`);
        customer.defaultPaymentMethod = pm;
      }
      return respond(200, this.renderCustomer(customer));
    }
    if (path === '/v1/invoiceitems') {
      const customer = this.customers.get(form.get('customer') ?? '');
      if (!customer || customer.deleted) return stripeError(400, `No such customer: '${form.get('customer')}'`);
      const amount = Number(form.get('amount'));
      if (!Number.isInteger(amount) || !form.get('currency')) return stripeError(400, 'amount and currency are required');
      const on = form.get('invoice') ?? null;
      const invoice = on === null ? null : this.invoices.get(on);
      if (on !== null && (!invoice || invoice.customer !== customer.id)) return stripeError(400, `No such invoice: '${on}'`);
      if (invoice && invoice.status !== 'draft') return stripeError(400, `You can only add invoice items to draft invoices; ${on} is ${invoice.status}`);
      const item = { id: this.next('ii'), customer: customer.id, amount, currency: form.get('currency')!, description: form.get('description') ?? null, metadata: metadataOf(form), invoice: on };
      this.invoiceItems.set(item.id, item);
      if (invoice) {
        invoice.items.push(item.id);
        invoice.amountDue += amount;
        invoice.currency = item.currency;
      }
      return respond(200, { id: item.id, object: 'invoiceitem', amount, currency: item.currency, customer: customer.id, invoice: on });
    }
    if (path === '/v1/invoices') {
      const customer = this.customers.get(form.get('customer') ?? '');
      if (!customer || customer.deleted) return stripeError(400, `No such customer: '${form.get('customer')}'`);
      const pending = form.get('pending_invoice_items_behavior') === 'include' ? [...this.invoiceItems.values()].filter((i) => i.customer === customer.id && i.invoice === null) : [];
      const id = this.next('in');
      for (const i of pending) i.invoice = id;
      const invoice: MockInvoice = {
        id, customer: customer.id, status: 'draft', amountDue: pending.reduce((n, i) => n + i.amount, 0), currency: pending[0]?.currency ?? 'usd',
        collection: form.get('collection_method') ?? 'charge_automatically', autoAdvance: form.get('auto_advance') === 'true', metadata: metadataOf(form), items: pending.map((i) => i.id),
      };
      this.invoices.set(id, invoice);
      return respond(200, this.renderInvoice(invoice));
    }
    const mf = /^\/v1\/invoices\/([^/]+)\/finalize$/.exec(path);
    if (mf) {
      const invoice = this.invoices.get(decodeURIComponent(mf[1]!));
      if (!invoice) return stripeError(404, `No such invoice: '${mf[1]}'`, 'invalid_request_error', 'resource_missing');
      if (this.failInvoiceFinalizes > 0) {
        this.failInvoiceFinalizes -= 1;
        return stripeError(500, 'An unknown error occurred', 'api_error');
      }
      if (invoice.status !== 'draft') return stripeError(400, "This invoice is already finalized, you can't re-finalize a non-draft invoice.");
      invoice.status = 'open';
      if (form.has('auto_advance')) invoice.autoAdvance = form.get('auto_advance') === 'true';
      return respond(200, this.renderInvoice(invoice));
    }
    if (path === '/v1/billing_portal/sessions') {
      if (this.options.portalConfigured === false) {
        return stripeError(400, 'No configuration provided and your test mode default configuration has not been created. Provide a configuration or create your default by saving your customer portal settings in test mode.');
      }
      const customer = this.customers.get(form.get('customer') ?? '');
      if (!customer || customer.deleted) return stripeError(400, `No such customer: '${form.get('customer')}'`);
      const id = this.next('bps');
      return respond(200, { id, object: 'billing_portal.session', customer: customer.id, url: `https://billing.stripe.com/p/session/${id}`, return_url: form.get('return_url') ?? null });
    }
    if (path === '/v1/webhook_endpoints') {
      if (this.options.webhooksAllowed === false) return this.forbidden('rak_webhook_write');
      const enabledEvents = [...form].filter(([k]) => k.startsWith('enabled_events[')).map(([, v]) => v);
      const endpoint = { id: this.next('we'), url: form.get('url') ?? '', secret: `whsec_${this.next('sec')}`, enabledEvents, apiVersion: form.get('api_version') ?? null };
      this.endpoints.push(endpoint);
      return respond(200, { id: endpoint.id, object: 'webhook_endpoint', url: endpoint.url, secret: endpoint.secret, status: 'enabled' });
    }
    return stripeError(404, `Unrecognized request URL (POST: ${path})`);
  }

  private renderInvoice(invoice: MockInvoice): Json {
    return { id: invoice.id, object: 'invoice', status: invoice.status, customer: invoice.customer, amount_due: invoice.amountDue, currency: invoice.currency, auto_advance: invoice.autoAdvance, livemode: this.secretKey.includes('_live_') };
  }

  private render(session: MockSession, expanded: boolean): Json {
    const { intent, ...rest } = session;
    return {
      ...rest,
      object: 'checkout.session',
      customer_details: session.status === 'complete' && session.mode === 'payment' ? { email: session.customer_email ?? 'buyer@example.com' } : null,
      url: session.status === 'open' ? `https://checkout.stripe.com/c/pay/${session.id}` : null,
      ...(session.mode === 'setup'
        ? { payment_intent: null, setup_intent: intent.id }
        : {
            payment_intent: expanded
              ? { id: intent.id, object: 'payment_intent', status: intent.status, latest_charge: intent.charge ? { id: intent.charge.id, object: 'charge', created: intent.charge.created, status: 'succeeded' } : null }
              : intent.id,
          }),
    };
  }

  private emit(type: string, session: MockSession): Json {
    const event = { id: this.next('evt'), object: 'event', type, created: this.seconds(), livemode: session.livemode, data: { object: this.render(session, false) } };
    this.events.set(event.id, event);
    return event;
  }

  // ---- What a buyer, a bank and Stripe's clock do: each returns the event Stripe would send ----

  /** The buyer pays by card: the session completes paid at once. */
  pay(checkoutId: string): Json {
    const session = this.must(checkoutId);
    session.status = 'complete';
    session.payment_status = 'paid';
    session.intent = { ...session.intent, status: 'succeeded', charge: { id: this.next('ch'), created: this.seconds() } };
    return this.emit('checkout.session.completed', session);
  }

  /** The buyer finishes with a delayed method (a bank debit): complete, unpaid, settling. */
  payLater(checkoutId: string): Json {
    const session = this.must(checkoutId);
    session.status = 'complete';
    session.intent = { ...session.intent, status: 'processing' };
    return this.emit('checkout.session.completed', session);
  }

  /** The delayed method settles, or fails. */
  settle(checkoutId: string, succeeded: boolean): Json {
    const session = this.must(checkoutId);
    if (succeeded) {
      session.payment_status = 'paid';
      session.intent = { ...session.intent, status: 'succeeded', charge: { id: this.next('ch'), created: this.seconds() } };
      return this.emit('checkout.session.async_payment_succeeded', session);
    }
    session.intent = { ...session.intent, status: 'requires_payment_method' };
    return this.emit('checkout.session.async_payment_failed', session);
  }

  /** The session's time runs out with the buyer gone. */
  lapse(checkoutId: string): Json {
    const session = this.must(checkoutId);
    session.status = 'expired';
    return this.emit('checkout.session.expired', session);
  }

  /** Stripe no longer has the session: its account's test data was deleted, or the account closed. */
  forget(checkoutId: string): void {
    this.must(checkoutId);
    this.sessions.delete(checkoutId);
  }

  private setupSession(form: Map<string, string>): MockResponse {
    const customer = this.customers.get(form.get('customer') ?? '');
    if (!customer || customer.deleted) return stripeError(400, `No such customer: '${form.get('customer')}'`);
    if (form.get('payment_method_types[0]') !== 'card') return stripeError(400, 'currency is required in setup mode unless payment_method_types is set');
    if (form.has('line_items[0][quantity]')) return stripeError(400, 'line_items cannot be passed in setup mode');
    const id = this.next('cs');
    const session: MockSession = {
      id,
      mode: 'setup',
      customer: customer.id,
      status: 'open',
      payment_status: 'no_payment_required',
      amount_total: null,
      currency: null,
      client_reference_id: form.get('client_reference_id') ?? null,
      customer_email: null,
      created: this.seconds(),
      expires_at: Number(form.get('expires_at') ?? this.seconds() + 86_400),
      livemode: this.secretKey.includes('_live_'),
      metadata: metadataOf(form),
      intent: { id: this.next('seti'), status: 'requires_payment_method', charge: null },
    };
    this.sessions.set(id, session);
    return respond(200, this.render(session, false));
  }

  private renderCustomer(customer: { id: string; email: string | null; metadata: Record<string, string>; defaultPaymentMethod: string | null; deleted: boolean }): Json {
    if (customer.deleted) return { id: customer.id, object: 'customer', deleted: true };
    return {
      id: customer.id,
      object: 'customer',
      email: customer.email,
      livemode: this.secretKey.includes('_live_'),
      metadata: customer.metadata,
      invoice_settings: { default_payment_method: customer.defaultPaymentMethod },
    };
  }

  private emitObject(type: string, object: Json, previous?: Json): Json {
    const event = {
      id: this.next('evt'),
      object: 'event',
      type,
      created: this.seconds(),
      livemode: this.secretKey.includes('_live_'),
      data: { object, ...(previous ? { previous_attributes: previous } : {}) },
    };
    this.events.set(event.id, event);
    return event;
  }

  /**
   * The person saves a card on a setup page: the card is attached to the session's customer, the
   * session completes, and Stripe sends both events. The default is left as it was, as Stripe does.
   */
  saveCard(checkoutId: string, card: { brand?: string; last4?: string; exp_month?: number; exp_year?: number } = {}): { completed: Json; attached: Json; paymentMethodId: string } {
    const session = this.must(checkoutId);
    if (session.mode !== 'setup' || !session.customer) throw new Error(`${checkoutId} is not a setup session`);
    const pm = {
      id: this.next('pm'),
      customer: session.customer,
      created: this.seconds(),
      card: { brand: card.brand ?? 'visa', last4: card.last4 ?? '4242', exp_month: card.exp_month ?? 12, exp_year: card.exp_year ?? 2030 },
    };
    this.paymentMethods.set(pm.id, pm);
    session.status = 'complete';
    const attached = this.emitObject('payment_method.attached', { id: pm.id, object: 'payment_method', type: 'card', created: pm.created, customer: pm.customer, card: pm.card });
    return { completed: this.emit('checkout.session.completed', session), attached, paymentMethodId: pm.id };
  }

  /** Someone edits a customer (the account's own Dashboard or integration): Stripe sends `customer.updated`. */
  updateCustomer(customerId: string, fields: { email?: string } = {}): Json {
    const customer = this.customers.get(customerId);
    if (!customer) throw new Error(`no customer ${customerId}`);
    if (fields.email !== undefined) customer.email = fields.email;
    return this.emitObject('customer.updated', this.renderCustomer(customer));
  }

  /** The person makes `paymentMethodId` the default in the portal: Stripe sends `customer.updated`. */
  chooseDefault(paymentMethodId: string): Json {
    const pm = this.paymentMethods.get(paymentMethodId);
    if (!pm?.customer) throw new Error(`${paymentMethodId} is not attached`);
    const customer = this.customers.get(pm.customer)!;
    customer.defaultPaymentMethod = pm.id;
    return this.emitObject('customer.updated', this.renderCustomer(customer));
  }

  /** The person removes a card in the portal: it is detached, and the customer's default goes with it. */
  removeCard(paymentMethodId: string): Json {
    const pm = this.paymentMethods.get(paymentMethodId);
    if (!pm?.customer) throw new Error(`${paymentMethodId} is not attached`);
    const customer = this.customers.get(pm.customer)!;
    if (customer.defaultPaymentMethod === pm.id) customer.defaultPaymentMethod = null;
    const was = pm.customer;
    pm.customer = null;
    return this.emitObject('payment_method.detached', { id: pm.id, object: 'payment_method', type: 'card', created: pm.created, customer: null, card: pm.card }, { customer: was });
  }

  /** What Stripe would POST to the one registered endpoint for `event`: the body and its signature header. */
  async delivery(event: Json, at = this.seconds()): Promise<{ url: string; body: string; signature: string }> {
    const endpoint = this.endpoints.at(-1);
    if (!endpoint) throw new Error('no webhook endpoint registered on the mock account');
    const body = JSON.stringify(event);
    return { url: endpoint.url, body, signature: await stripeSignatureHeader(endpoint.secret, body, at) };
  }

  private must(checkoutId: string): MockSession {
    const session = this.sessions.get(checkoutId);
    if (!session) throw new Error(`no session ${checkoutId}`);
    return session;
  }
}

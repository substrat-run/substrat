import {
  CONNECTION_BINDING_SKIPPED_LISTED,
  commerceChange,
  connectionActivity,
  connectionBindingHealth,
  connectionBindingIssue,
  connectionId as connectionIdSchema,
  currencyCode,
  instant,
  type ConnectionActivity,
  type ConnectionBindingHealth,
  type ConnectionCredential,
  type ConnectionProbe,
  type CurrencyCode,
  type Instant,
  type z,
} from '@substrat-run/contracts';
import type { ConnectionContext, ConnectorConnection, FetchLike, ScopedConnectionContext } from '@substrat-run/kernel';
import { ConnectorRefusal, deadlineFetch, landingRefusalSaid } from '@substrat-run/kernel';
import {
  ShopifyApi,
  ShopifyApiError,
  SHOPIFY_NODES_PAGE,
  SHOPIFY_REQUIRED_SCOPES,
  idOfGid,
  shopifyOrder,
  shopifyProduct,
  shopifySecret,
  type ShopifyOrder,
  type ShopifyProduct,
  type ShopifyResource,
  type ShopifySecret,
  type ShopifyShopInfo,
} from './api.js';
import { orderChange, productChange, updatedAtOf } from './commerce.js';
import { shopDomain, ShopDomainError } from './shop-domain.js';
import { SeenIds } from './seen.js';
import { RowFailures, budgetSpent, verdictOf, SHOPIFY_ROW_ATTEMPTS, ShopifyRowStall, type ShopifyRowFailure } from './failures.js';

export {
  ShopifyApi,
  ShopifyApiError,
  SHOPIFY_API_VERSION,
  SHOPIFY_NESTED_PAGE,
  SHOPIFY_NODES_PAGE,
  SHOPIFY_ORDERS_PAGE,
  SHOPIFY_PRODUCTS_PAGE,
  SHOPIFY_REQUIRED_SCOPES,
  gidOf,
  idOfGid,
  shopifySecret,
  type ShopifyApiOptions,
  type ShopifySecret,
  type ShopifyOrder,
  type ShopifyProduct,
  type ShopifyVariant,
  type ShopifyLineItem,
} from './api.js';
export { orderChange, productChange, shopifyInstant, ShopifyMappingError } from './commerce.js';
export { shopDomain, ShopDomainError } from './shop-domain.js';
export { SEEN_BUCKETS } from './seen.js';
export { SHOPIFY_MAX_SKIPPED, SHOPIFY_ROW_ATTEMPTS, SHOPIFY_SKIPPED_RETRIES, ShopifyRowStall, type ShopifyRowFailure } from './failures.js';
export { ShopifyMock, type ShopifyMockOptions, type MockOrder, type MockProduct } from './mock.js';
export { runShopifyCall, shopifyCallOptionsOf, type ShopifyCallDeps } from './call.js';

/**
 * The Shopify connector — a shop's products and orders, landed in a scope in the provider-neutral
 * commerce shape (`commerceChange` in `@substrat-run/contracts`, #3136), the same shape and through
 * the same kind of landing operation as the WooCommerce connector's. A vertical written against one
 * lands the other's records unchanged; what stays Shopify's is the connection — the shop, the app's
 * client credentials, the probe.
 *
 * Modelled on `connectors/woocommerce` section by section, so the two read side by side. Where they
 * differ, it is because Shopify does:
 *
 * ## The credential is a Dev Dashboard app's client ID and secret
 *
 * The merchant creates an app in Shopify's Dev Dashboard, gives it the read scopes, installs it on
 * their shop, and pastes the shop, the client ID and the client secret. Each pass mints a short-lived
 * access token from them (OAuth client credentials) and keeps it in memory only; see `src/api.ts`.
 *
 * ## Poll-only, read-only
 *
 * As WooCommerce: nothing inside a scope asks for an order, so no dispatch, and
 * {@link sweepShopifyScope} is the whole trigger surface. Every query is a read; the app needs
 * `read_products` and `read_orders`, and is refused at connect time without them.
 *
 * ## The sync is a keyset walk over `updated_at`
 *
 * Products and orders are each read oldest change first (`sortKey: UPDATED_AT`), filtered to
 * `updated_at:>='<cursor − 1 s>'`, and skipping the ids already landed at the cursor's second — the
 * WooCommerce walk's cursor, for the same reason. Within a pass the walk follows Shopify's own
 * GraphQL cursors, which are keyset cursors over the same sort key, so a record saved mid-walk moves
 * behind the walk and is met again rather than shifting another out of sight. A pass that stops at
 * its page budget keeps the GraphQL cursor it stopped at (`resume`), so a bulk edit that saves
 * thousands of products in one second is walked in order across passes instead of re-read from the
 * top each time. The cursor is also saved every {@link SHOPIFY_SAVE_EVERY_ROWS} records, so a pass
 * that dies part-way loses the last few of them rather than everything it landed.
 *
 * **A change younger than {@link SHOPIFY_SETTLE_MS} is left for the next pass.** Shopify answers a
 * filtered list from its search index, which can lag a write by seconds. A walk that landed a row
 * saved at T+5 s before the index held one saved at T would move its cursor past T and never see the
 * first. Leaving the last two minutes to the next pass costs that much freshness and closes the gap.
 *
 * ## What it does NOT see, and says so
 *
 * - **A stock change that does not save the product.** Stock rides on the product row, as
 *   WooCommerce's does, and is fresh only if a sale or an adjustment moves the product's
 *   `updatedAt`. WooCommerce's live test proves that for WooCommerce; whether Shopify's inventory
 *   writes do is NOT yet verified, and an inventory walk of its own is the fix if they do not.
 * - **Orders older than 60 days, without `read_all_orders`.** Shopify hides them from an app without
 *   that scope, silently. The probe says which a connection has (`Order history`), and the reconcile
 *   leaves orders alone without it (below).
 *
 * ## Deletes: a reconcile pass over what was delivered
 *
 * As WooCommerce's (#3224), with Shopify's simpler ground truth: there is no trash, and `nodes(ids:)`
 * answers `null` for an id the shop does not hold, so once per {@link SHOPIFY_RECONCILE_EVERY_MS}
 * the connector asks about every id it delivered, a hundred at a time, and reports each missing one
 * as `removed` / `deleted`. The ids are settled lowest first, products before orders, and the last
 * one settled is kept (`lastSync.reconciling`): a round a pass cannot finish (it asks about at most
 * {@link SHOPIFY_RECONCILE_CHUNKS_PER_SYNC} hundreds, and its time may run out first) goes on from
 * there on the next pass. **Orders are reconciled only when the app holds `read_all_orders`**:
 * without it an order turns invisible at 60 days old, which `nodes` cannot tell from a delete, and
 * reporting it would tell a vertical that a real order was deleted.
 *
 * ## Handed one connection per call (D-73, #3377)
 *
 * As WooCommerce's: the control plane calls the connector over the one call contract
 * ({@link runShopifyCall}), in its own process, handed one opened connection per call, the
 * connection's state for the one scope a sweep is for (`ctx.state`) and a door that lands through
 * that scope's binding as the connection (`ctx.land`). Which connection a binding opens and the
 * bindings themselves are the platform's.
 *
 * ## Where the data lands, one record never holds the walk, a connection is one shop
 *
 * All as WooCommerce's: the platform's binding names the scope, the operation and its permission
 * and refuses a binding whose connection lacks it; a record that cannot land is waited at for
 * {@link SHOPIFY_ROW_ATTEMPTS} passes then skipped, and retried as each reconcile round starts; a
 * connection is keyed on the shop its probe names (`<handle>.myshopify.com`), and a scope may own
 * its shop's connection (`owner: 'scope'`, #3201).
 */

/**
 * The standing grants this connector requires — deliberately empty, for WooCommerce's reason: the
 * permission is whatever the consumer's landing operation checks, so it is verified at bind time.
 */
export const SHOPIFY_CONNECTION_GRANTS = [] as const;

/** How often a binding's delivered ids are reconciled against the shop — every fourth 15-minute pass. */
export const SHOPIFY_RECONCILE_EVERY_MS = 60 * 60 * 1000;

/**
 * How many pages of each resource one sync lands at most: 600 products and 160 orders a pass, at the
 * page sizes in `src/api.ts`, so a busy shop's first pass is spread over a few hours of passes.
 */
export const SHOPIFY_PAGES_PER_SYNC = 40;

/** How many records a walk lands between two saves of its cursor. */
export const SHOPIFY_SAVE_EVERY_ROWS = 25;

/** How many batches (of {@link SHOPIFY_NODES_PAGE} delivered ids) one pass's reconcile asks about at most. */
export const SHOPIFY_RECONCILE_CHUNKS_PER_SYNC = 20;

/** Changes younger than this are left for the next pass, for Shopify's search index to catch up. */
export const SHOPIFY_SETTLE_MS = 2 * 60 * 1000;

/** The provider slug: what its connections and bindings are keyed by. */
export const SHOPIFY_PROVIDER = 'shopify';

/**
 * Where a resource's walk stands: the last change landed, the ids landed at that second, and — when
 * the last pass stopped at its page budget — the query bound and GraphQL cursor it stopped at.
 */
export interface ShopifyCursor {
  at: string | null;
  landedAt: string[];
  resume?: { from: string | null; after: string };
}

/** A reconcile round under way: when it started, and the last delivered id it has settled. */
export interface ShopifyReconcileRound {
  startedAt: string;
  resource: ShopifyResource;
  after: number;
}

/**
 * A binding as the platform keeps it, at `shopify:binding:<scopeId>` in the connection's state, with
 * {@link ShopifySync}, the sweep's own cursor and health, which the sweep reads and writes as
 * `ctx.state`'s `sync` key.
 */
export interface ShopifyBinding {
  scopeId: string;
  tenantId: string;
  vertical: string;
  /** The operation each `commerceChange` lands through — the vertical's, named by whoever binds. */
  operation: string;
  /** The permission `operation` checks, which the connection must hold on `scopeId`. */
  permission: string;
  /** WHICH shop's connection this is: the connection's `externalAccountRef`, its `myshopify.com` name. */
  externalAccountRef?: string | null;
  /** The scope that OWNS this connection (#3201), for a scope's own connection. */
  ownerScopeId?: string | null;
  boundAt: string;
  lastSync?: ShopifySync;
}

/** Where one binding's sweep stands: its cursors, what its last pass landed, and the records it waits at or moved past. */
export interface ShopifySync {
  syncedAt: string;
  products: ShopifyCursor;
  orders: ShopifyCursor;
  /** False when a pass stopped at its page budget with changes still to read. */
  caughtUp: boolean;
  landed: { products: number; orders: number; removed: number };
  /** When the delivered ids were last reconciled in full; absent until the first time. */
  reconciledAt?: string;
  /** The reconcile round a pass left unfinished; the next pass goes on with it. Absent between rounds. */
  reconciling?: ShopifyReconcileRound;
  /** False when the app lacks `read_all_orders`, so deleted orders are not reported. */
  ordersReconciled?: boolean;
  stalled?: ShopifyRowFailure[];
  skipped?: ShopifyRowFailure[];
}

/** The `ctx.state` key a scoped sweep keeps {@link ShopifySync} under; the platform keeps it on the binding. */
export const SHOPIFY_SYNC_STATE = 'sync';

/** What a call is configured with, beside the `fetch` the platform hands it. */
export type ShopifyCallOptions = Omit<ShopifyConnectorOptions, 'fetch'>;

export interface ShopifyConnectorOptions {
  fetch: FetchLike;
  timeoutMs?: number;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
  /** Pages per resource per sync; {@link SHOPIFY_PAGES_PER_SYNC} by default. */
  pagesPerSync?: number;
  /** How often delivered ids are reconciled; {@link SHOPIFY_RECONCILE_EVERY_MS} by default. */
  reconcileEveryMs?: number;
  /** Batches of delivered ids one pass reconciles; {@link SHOPIFY_RECONCILE_CHUNKS_PER_SYNC} by default. */
  reconcileChunksPerSync?: number;
  /** How young a change is left for the next pass; {@link SHOPIFY_SETTLE_MS} by default. */
  settleMs?: number;
}

const issueOf = (f: ShopifyRowFailure): z.input<typeof connectionBindingIssue> => ({
  record: f.resource === 'products' ? 'product' : 'order',
  recordId: String(f.id),
  message: f.error,
  firstFailedAt: f.firstFailedAt,
  failedAt: f.failedAt,
  attempts: f.attempts,
});

/** How one binding fares, in the platform's shape. What a scope's `listBindings` reads. */
export function shopifyBindingHealth(binding: ShopifyBinding): ConnectionBindingHealth {
  const s = binding.lastSync;
  const skipped = [...(s?.skipped ?? [])].sort((a, b) => (a.failedAt < b.failedAt ? -1 : a.failedAt > b.failedAt ? 1 : 0));
  return connectionBindingHealth.parse({
    caughtUp: s ? s.caughtUp : null,
    stalled: (s?.stalled ?? []).map(issueOf),
    skipped: skipped.slice(0, CONNECTION_BINDING_SKIPPED_LISTED).map(issueOf),
    skippedTotal: skipped.length,
  });
}

/** Stop syncing one scope (a tombstone, as for every connector-state row). */
export interface ShopifySyncResult {
  scopeId: string;
  /** False when nothing had changed at the shop since the last sync — nothing was landed. */
  changed: boolean;
  products: number;
  orders: number;
  removed: number;
  caughtUp: boolean;
  skipped: number;
}

/** `at` minus one second, as Shopify's search takes a time. */
function secondBefore(at: string): string {
  return `${new Date(Date.parse(at) - 1000).toISOString().slice(0, 19)}Z`;
}

interface Walk {
  cursor: ShopifyCursor;
  landed: number;
  caughtUp: boolean;
}

interface ReadRow<T> {
  id: number;
  at: Instant | null;
  row: T | null;
  error?: unknown;
}

const GID_TYPE: Record<ShopifyResource, string> = { products: 'Product', orders: 'Order' };

function readRow<T extends { id: string; updatedAt: string }>(raw: unknown, resource: ShopifyResource, parse: (row: unknown) => T): ReadRow<T> {
  const what = resource === 'products' ? 'product' : 'order';
  const r = (raw ?? {}) as { id?: unknown; updatedAt?: unknown };
  const id = typeof r.id === 'string' ? idOfGid(r.id, GID_TYPE[resource]) : null;
  // A row with no id cannot be placed or named at all.
  if (id === null) throw new ShopifyApiError(`a ${what} in the changed list carries no ${GID_TYPE[resource]} id`, 502);
  let row: T;
  try {
    row = parse(raw);
  } catch (error) {
    let at: Instant | null = null;
    try {
      if (typeof r.updatedAt === 'string') at = updatedAtOf({ id: String(r.id), updatedAt: r.updatedAt }, what);
    } catch {
      // No readable date either: it is recorded, and the cursor does not move for it.
    }
    return { id, at, row: null, error };
  }
  try {
    return { id, at: updatedAtOf(row, what), row };
  } catch (error) {
    return { id, at: null, row: null, error };
  }
}

/**
 * Walk one resource from its cursor, landing each fresh row through `land` in change order, and
 * stopping at the first row younger than `until`. The cursor in `walk` is advanced after each landed
 * or skipped row, and its `resume` set to the page the walk is on, so a stall or the page budget
 * leaves the next pass where this one stopped.
 */
async function walkChanged<T extends { id: string; updatedAt: string }>(
  api: ShopifyApi,
  resource: ShopifyResource,
  parse: (row: unknown) => T,
  land: (row: T) => Promise<boolean>,
  failures: RowFailures,
  operation: string,
  walk: Walk,
  pages: number,
  until: string,
  customers: boolean,
  /** Called each time the cursor has moved. */
  moved: () => Promise<void>,
): Promise<void> {
  const resume = walk.cursor.resume;
  const from = resume ? resume.from : walk.cursor.at === null ? null : secondBefore(walk.cursor.at);
  let after: string | null = resume ? resume.after : null;
  for (let request = 0; request < pages; request += 1) {
    // Kept on the cursor before the page is read, so a stall in it resumes at this page.
    walk.cursor = after === null ? withoutResume(walk.cursor) : { ...walk.cursor, resume: { from, after } };
    const page = await api.changedPage(resource, from, after, customers);
    const rows = page.nodes.map((r) => readRow(r, resource, parse));
    for (const r of rows) {
      const { cursor } = walk;
      const id = String(r.id);
      if (r.at !== null && r.at > until) {
        // Too young to trust the index around it: the rest of the list is younger still.
        walk.cursor = withoutResume(walk.cursor);
        walk.caughtUp = true;
        failures.walked(resource);
        return;
      }
      if (r.at !== null && cursor.at !== null && (r.at < cursor.at || (r.at === cursor.at && cursor.landedAt.includes(id)))) continue;
      let landed = false;
      // An unreadable row reads nothing more, so it cannot be what spent the pass.
      const first = r.row !== null && failures.firstTried();
      try {
        if (r.row === null) throw r.error;
        landed = await land(r.row);
        failures.landed(resource, r.id);
      } catch (err) {
        const verdict = verdictOf(err, first);
        if (verdict === 'pass') throw err;
        const outcome = failures.fail(resource, r.id, r.at, err, verdict, operation);
        if (outcome !== 'skip') throw outcome;
      }
      if (r.at === null) continue;
      const { at } = r;
      walk.cursor = { ...walk.cursor, ...(walk.cursor.at === at ? { landedAt: [...walk.cursor.landedAt, id] } : { at, landedAt: [id] }) };
      if (landed) walk.landed += 1;
      await moved();
    }
    if (!page.hasNextPage || page.endCursor === null) {
      walk.cursor = withoutResume(walk.cursor);
      walk.caughtUp = true;
      failures.walked(resource);
      return;
    }
    after = page.endCursor;
  }
  // The page budget ran out: the next pass reads on from the page after the last one landed.
  walk.cursor = { ...walk.cursor, resume: { from, after: after! } };
  failures.walked(resource);
}

function withoutResume(cursor: ShopifyCursor): ShopifyCursor {
  const { resume: _, ...rest } = cursor;
  return rest;
}

/**
 * Settle one resource's delivered ids against the shop, from the one after `round.after`, moving it
 * on as each is settled: every one `nodes` answers `null` for is reported deleted, and forgotten only
 * once its removal has landed. A removal that fails for its own record (the app's operation refused
 * that one) is kept and handed to `refused`, so the next round reports it again, and this one goes on
 * to the next id: one refused removal must not hold back every id after it. A failure that says
 * nothing about the record (the credential, the landing permission) ends it, as it ends the walk.
 * Answers false when `budget` stopped it before the last id.
 */
async function reconcile(
  api: ShopifyApi,
  seen: SeenIds,
  round: ShopifyReconcileRound,
  /** How many batches the pass may still ask about. */
  budget: { chunks: number },
  remove: (id: number) => Promise<void>,
  refused: (id: number, error: unknown) => void,
  /** Called after each batch, with `round` standing at its last id. */
  settled: () => Promise<void>,
): Promise<boolean> {
  await seen.loadAll();
  const due = seen.all().filter((id) => id > round.after);
  for (let i = 0; i < due.length; i += SHOPIFY_NODES_PAGE) {
    if (budget.chunks <= 0) return false;
    budget.chunks -= 1;
    const chunk = due.slice(i, i + SHOPIFY_NODES_PAGE);
    const present = await api.presentIds(seen.resource, chunk);
    for (const id of chunk) {
      if (!present.has(id)) {
        try {
          await remove(id);
          await seen.forget(id);
        } catch (error) {
          if (verdictOf(error) === 'pass') throw error;
          refused(id, error);
        }
      }
      round.after = id;
    }
    await settled();
  }
  return true;
}

/** The scopes the app holds, as the shop reports them. Refuses a shop that lacks a required one. */
function scopesOf(info: ShopifyShopInfo): Set<string> {
  const held = new Set(info.currentAppInstallation.accessScopes.map((s) => s.handle));
  const missing = SHOPIFY_REQUIRED_SCOPES.filter((s) => !held.has(s));
  if (missing.length > 0) {
    throw new ShopifyApiError(`the app lacks ${missing.join(' and ')}: give it in the Dev Dashboard (Versions → Access scopes), release, and update the installation`, 403, 'ACCESS_DENIED');
  }
  return held;
}

function shopCurrency(value: string): CurrencyCode {
  const parsed = currencyCode.safeParse(value.toUpperCase());
  if (!parsed.success) throw new ShopifyApiError(`the shop's currency '${value}' is not an ISO 4217 code`, 502);
  return parsed.data;
}

/**
 * Sync ONE bound scope: read what changed at the shop since the cursor, land each product and
 * order through the binding's operation as the connection itself (`ctx.land`), and move the cursor,
 * kept in `ctx.state` under {@link SHOPIFY_SYNC_STATE}.
 *
 * The platform has already chosen the connection (the shop the binding records, a scope's own),
 * refused a binding of a scope's own connection to another scope, and writes the cursor back only
 * over the binding as the pass started from it, so an unbind or a re-bind made meanwhile wins.
 */
export async function syncShopifyScope(ctx: ScopedConnectionContext, options: ShopifyCallOptions): Promise<ShopifySyncResult> {
  const connectionId = ctx.connection.id;
  const { scopeId } = ctx.scope;
  if (ctx.scope.operation === null) throw new ConnectorRefusal(`shopify: scope ${scopeId} has no binding, so there is nothing to sync into`);
  const operation: string = ctx.scope.operation;
  const conn = connectionOf(ctx, options.timeoutMs ?? 30_000);
  const lastSync = ((await ctx.state.get(SHOPIFY_SYNC_STATE)) ?? undefined) as ShopifySync | undefined;
  const now = (): number => options.now?.() ?? Date.now();
  const api = new ShopifyApi(conn, { sleep: options.sleep, now });
  const pages = options.pagesPerSync ?? SHOPIFY_PAGES_PER_SYNC;
  const until = new Date(now() - (options.settleMs ?? SHOPIFY_SETTLE_MS)).toISOString();

  // Read once per sync: a product states no currency, and what the app may read decides the queries.
  const info = await api.shopInfo();
  const currency = shopCurrency(info.shop.currencyCode);
  const scopes = scopesOf(info);
  const customers = scopes.has('read_customers');
  const allOrders = scopes.has('read_all_orders');
  const land = landingOf(ctx, operation);

  const start: ShopifyCursor = { at: null, landedAt: [] };
  const products: Walk = { cursor: lastSync?.products ?? start, landed: 0, caughtUp: false };
  // An app newly given read_all_orders sees orders its walk has already passed: older than 60 days,
  // and unchanged since, so no "changed since" read would ever meet them. The order walk starts over
  // once, re-landing the recent ones as upserts, which delivery already allows.
  const backfill = lastSync?.ordersReconciled === false && allOrders;
  const orders: Walk = { cursor: (backfill ? undefined : lastSync?.orders) ?? start, landed: 0, caughtUp: false };
  const seenProducts = new SeenIds(ctx.state, 'products');
  const seenOrders = new SeenIds(ctx.state, 'orders');
  const lastReconciled = lastSync?.reconciledAt;
  let reconciling = lastSync?.reconciling;
  const reconcileDue = reconciling !== undefined || lastReconciled === undefined || now() - Date.parse(lastReconciled) >= (options.reconcileEveryMs ?? SHOPIFY_RECONCILE_EVERY_MS);
  let reconciledAt = lastReconciled;
  let removed = 0;
  const failures = new RowFailures(lastSync, () => new Date(now()).toISOString());
  /** What a save is for: everything but when it was made and how much the pass landed. */
  const position = (sync: ShopifySync | undefined): string | undefined => sync && JSON.stringify({ ...sync, syncedAt: undefined, landed: undefined });
  let saved = position(lastSync);
  const save = async (): Promise<void> => {
    // The ids first: a pass that dies between the two writes lands its rows again, which is safe.
    await seenProducts.flush();
    await seenOrders.flush();
    const synced: ShopifySync = {
      syncedAt: new Date(now()).toISOString(),
      products: products.cursor,
      orders: orders.cursor,
      caughtUp: products.caughtUp && orders.caughtUp,
      landed: { products: products.landed, orders: orders.landed, removed },
      ...(reconciledAt === undefined ? {} : { reconciledAt }),
      // A copy: the platform holds what it was handed to compare its next write against, and the round moves on.
      ...(reconciling === undefined ? {} : { reconciling: { ...reconciling } }),
      ordersReconciled: allOrders,
      ...(failures.stalledRows.length === 0 ? {} : { stalled: failures.stalledRows }),
      ...(failures.skipped.length === 0 ? {} : { skipped: failures.skipped }),
    };
    // An idle pass writes nothing: most passes find a shop nobody has touched.
    const at = position(synced);
    if (at === saved) return;
    // The platform writes it only over the binding this pass started from: a scope unbound while
    // the pass ran keeps its tombstone, rather than being bound again by the pass's write.
    await ctx.state.put(SHOPIFY_SYNC_STATE, synced);
    saved = at;
  };
  let unsavedRows = 0;
  const moved = async (): Promise<void> => {
    unsavedRows += 1;
    if (unsavedRows < SHOPIFY_SAVE_EVERY_ROWS) return;
    unsavedRows = 0;
    await save();
  };

  const landProduct = async (row: ShopifyProduct): Promise<boolean> => {
    const more = row.variants.pageInfo.hasNextPage && row.variants.pageInfo.endCursor !== null ? await api.moreVariants(row.id, row.variants.pageInfo.endCursor) : [];
    const change = productChange(connectionId, currency, row, [...row.variants.nodes, ...more]);
    await land(change);
    await seenProducts.live(Number(change.productId));
    return true;
  };
  const landOrder = async (row: ShopifyOrder): Promise<boolean> => {
    const more = row.lineItems.pageInfo.hasNextPage && row.lineItems.pageInfo.endCursor !== null ? await api.moreLineItems(row.id, row.lineItems.pageInfo.endCursor) : [];
    const change = orderChange(connectionId, row, [...row.lineItems.nodes, ...more]);
    await land(change);
    await seenOrders.live(Number(change.orderId));
    return true;
  };
  const parseProduct = (r: unknown): ShopifyProduct => shopifyProduct.parse(r);
  const parseOrder = (r: unknown): ShopifyOrder => shopifyOrder.parse(r);

  let retried = false;
  /** Try each skipped record again by id: landed, it leaves the list; gone, nothing is left to land. */
  async function retrySkipped<T extends { id: string; updatedAt: string }>(resource: ShopifyResource, parse: (r: unknown) => T, land: (r: T) => Promise<boolean>, walk: Walk): Promise<void> {
    for (const skipped of failures.retryable(resource)) {
      const first = !retried;
      retried = true;
      let modifiedAt = skipped.modifiedAt;
      try {
        const raw = await api.record(resource, skipped.id, customers);
        if (raw === null) {
          failures.forget(resource, skipped.id);
          continue;
        }
        const r = readRow(raw, resource, parse);
        modifiedAt = r.at;
        if (r.row === null) throw r.error;
        if (await land(r.row)) walk.landed += 1;
        failures.landed(resource, skipped.id);
      } catch (err) {
        const pass = verdictOf(err) === 'pass';
        // The first retry to spend the pass goes to the back, or it would come first at every round.
        if (!pass || (first && budgetSpent(err))) failures.retryFailed(skipped, modifiedAt, err, operation);
        if (pass) throw err;
      }
    }
  }

  let failure: unknown;
  let removalFailure: Error | undefined;
  let ended = false;
  const step = async (run: () => Promise<void>): Promise<void> => {
    if (ended) return;
    try {
      await run();
    } catch (err) {
      if (err instanceof ShopifyRowStall) {
        failure ??= err;
        // The record spent the pass's share: no later step can read anything.
        if (budgetSpent(err.cause)) ended = true;
      } else {
        failure = err;
        ended = true;
      }
    }
  };
  await step(() => walkChanged(api, 'products', parseProduct, landProduct, failures, operation, products, pages, until, customers, moved));
  await step(() => walkChanged(api, 'orders', parseOrder, landOrder, failures, operation, orders, pages, until, customers, moved));
  if (reconcileDue) {
    // Skipped records are tried again as a round starts: slowly, since each costs a read. The round is
    // saved first, so a retry that ends the pass leaves the next one to go on with the check (#4445).
    if (reconciling === undefined) {
      await step(async () => {
        reconciling = { startedAt: new Date(now()).toISOString(), resource: 'products', after: 0 };
        await save();
        for (const resource of failures.retryOrder()) {
          if (resource === 'products') await retrySkipped('products', parseProduct, landProduct, products);
          else await retrySkipped('orders', parseOrder, landOrder, orders);
        }
      });
    }
    const refused: { id: number; error: unknown }[] = [];
    await step(async () => {
      const round: ShopifyReconcileRound = { ...reconciling! };
      reconciling = round;
      const budget = { chunks: options.reconcileChunksPerSync ?? SHOPIFY_RECONCILE_CHUNKS_PER_SYNC };
      for (const seen of round.resource === 'products' ? [seenProducts, seenOrders] : [seenOrders]) {
        // Without read_all_orders an old order is invisible, which no answer tells from a delete.
        if (seen.resource === 'orders' && !allOrders) continue;
        if (round.resource !== seen.resource) Object.assign(round, { resource: seen.resource, after: 0 });
        const remove = async (id: number): Promise<void> => {
          const key = seen.resource === 'products' ? { record: 'product', productId: String(id) } : { record: 'order', orderId: String(id) };
          await land(commerceChange.parse({ ...key, change: 'removed', connectionId, removal: 'deleted', observedAt: new Date(now()).toISOString() }));
          removed += 1;
        };
        // Out of budget: the round stays where it is, and the next pass goes on with it.
        if (!(await reconcile(api, seen, round, budget, remove, (id, error) => refused.push({ id, error }), save))) return;
      }
      reconciling = undefined;
      reconciledAt = round.startedAt;
    });
    // Kept and reported again next round; said on the pass, without stopping what comes after.
    if (refused.length > 0) {
      const { id, error } = refused[0]!;
      removalFailure = new Error(
        `${refused.length} removal(s) did not land and are reported again next reconcile; first: ${id}: ${error instanceof Error ? error.message : String(error)}`,
        { cause: error },
      );
    }
  }
  await save();
  failure ??= removalFailure;
  if (failure !== undefined) throw failure;
  return {
    scopeId,
    changed: products.landed + orders.landed + removed > 0,
    products: products.landed,
    orders: orders.landed,
    removed,
    caughtUp: products.caughtUp && orders.caughtUp,
    skipped: failures.skipped.length,
  };
}

/** A landing call the app's own operation refused (#3235): `said` is what the binding's tenant may read. */
export class ShopifyLandingRefusal extends Error {
  constructor(
    readonly said: string,
    cause: unknown,
  ) {
    super(cause instanceof Error ? cause.message : String(cause), { cause });
    this.name = 'ShopifyLandingRefusal';
  }
}

/** `ctx.land`, rethrowing an app's own refusal as a {@link ShopifyLandingRefusal}. */
function landingOf(ctx: ScopedConnectionContext, operation: string): (input: unknown) => Promise<void> {
  return async (input) => {
    try {
      await ctx.land(input);
    } catch (err) {
      const said = landingRefusalSaid(operation, err);
      throw said === undefined ? err : new ShopifyLandingRefusal(said, err);
    }
  };
}

/** The opened connection as the API client takes one: the call's credential, behind a deadline. */
function connectionOf(ctx: Pick<ConnectionContext, 'connection' | 'secret' | 'fetch'>, timeoutMs: number): ConnectorConnection {
  return {
    id: ctx.connection.id,
    tenantId: ctx.connection.tenantId,
    vertical: ctx.connection.vertical,
    provider: SHOPIFY_PROVIDER,
    secret: { ...ctx.secret },
    expiresAt: ctx.connection.expiresAt,
    fetch: deadlineFetch(ctx.fetch, timeoutMs),
  };
}

/** What a sweep call answers for one scope: {@link ShopifySyncResult}, or why it did not finish. */
export type ShopifySweepOutcome =
  | ({ ok: true } & ShopifySyncResult)
  | {
      ok: false;
      scopeId: string;
      /** Staff's: it may carry the shop's answer. */
      error: string;
      /** What the binding's tenant may read about it, in the connector's own words, when it has any. */
      said?: string;
    };

/**
 * One scope's sweep, as the `sweep` role answers it. A sync that stopped is an answer, not a failed
 * call: what did land is kept in `ctx.state`, and the next pass resumes after it.
 */
export async function sweepShopifyScope(ctx: ScopedConnectionContext, options: ShopifyCallOptions): Promise<ShopifySweepOutcome> {
  try {
    return { ok: true, ...(await syncShopifyScope(ctx, options)) };
  } catch (err) {
    return {
      ok: false,
      scopeId: ctx.scope.scopeId,
      error: err instanceof Error ? err.message : String(err),
      ...(err instanceof ShopifyRowStall ? { said: err.said() } : err instanceof ShopifyLandingRefusal ? { said: err.said } : {}),
    };
  }
}

/**
 * Probe a credential that is not stored yet — the connect-time check. One mint, the shop query, and
 * the sync's own order query (one row), so each failure says something different: no shop at that
 * name, a client the shop refuses, an app without the scopes a sync needs, an app without the
 * protected customer data access its orders' customer fields need. The answer names the shop and
 * says how far back its orders reach.
 */
export async function probeShopifySecret(secret: Record<string, string>, options: ShopifyConnectorOptions): Promise<ConnectionProbe> {
  const parsed = shopifySecret.safeParse(secret);
  if (!parsed.success) return failed(true, `incomplete Shopify credential: ${parsed.error.issues.map((i) => i.path.join('.')).join(', ')}`);
  try {
    shopDomain(parsed.data.shop);
  } catch (err) {
    return failed(false, err instanceof ShopDomainError ? err.message : String(err));
  }
  return probeWith(candidateConnection(parsed.data, options), options);
}

function candidateConnection(secret: ShopifySecret, options: ShopifyConnectorOptions): ConnectorConnection {
  return {
    id: connectionIdSchema.parse('00000000000000000000000000'), // no row yet; never read
    tenantId: '',
    vertical: '',
    provider: 'shopify',
    secret,
    // The client secret does not expire; it is rotated in the Dev Dashboard.
    expiresAt: null,
    fetch: deadlineFetch(options.fetch, options.timeoutMs ?? 15_000),
  };
}

/**
 * Probe the credential a live connection already holds, as the platform opened it. Verifying is
 * itself a use: the platform records each call made through `ctx.fetch`.
 */
export async function probeShopifyConnection(ctx: Pick<ConnectionContext, 'connection' | 'secret' | 'fetch'>, options: ShopifyCallOptions = {}): Promise<ConnectionProbe> {
  return probeWith(connectionOf(ctx, options.timeoutMs ?? 15_000), options);
}

const failed = (refused: boolean, error: string): ConnectionProbe => ({ ok: false, refused, accountRef: null, accountLabel: null, facts: [], error: error.slice(0, 600) });

const clip = (s: string, n = 200): string => (s.length > n ? `${s.slice(0, n - 1)}…` : s);

async function probeWith(conn: ConnectorConnection, options: ShopifyCallOptions): Promise<ConnectionProbe> {
  // A probe answers a person waiting on a form: a throttle is "busy, try again", not a wait.
  const api = new ShopifyApi(conn, { sleep: options.sleep, maxRateLimitRetries: 0, ...(options.now ? { now: options.now } : {}) });
  try {
    const info = await api.shopInfo();
    const scopes = scopesOf(info);
    // The scopes can all be there and every sweep still fail on orders: their customer fields are
    // protected data, granted apart from read_orders. Ask the sync's own order query, and say so.
    try {
      await api.ordersReadable(scopes.has('read_customers'));
    } catch (err) {
      if (err instanceof ShopifyApiError && err.code === 'ACCESS_DENIED') {
        return failed(
          true,
          `the app may not read orders' customer details: ${err.message} — give it protected customer data access ` +
            `(name, email, phone, address) on the app's API access page in the Dev Dashboard, release, and update the installation`,
        );
      }
      throw err;
    }
    return {
      ok: true,
      refused: false,
      // The shop, which the platform makes the connection's `externalAccountRef`: a credential for the
      // same shop rotates its connection, one for another shop is a connection of its own.
      accountRef: info.shop.myshopifyDomain,
      accountLabel: clip(info.shop.name || info.shop.myshopifyDomain),
      facts: [
        { label: 'Shop', value: clip(info.shop.name || '—') },
        { label: 'Shopify address', value: clip(info.shop.myshopifyDomain) },
        { label: 'Currency', value: clip(info.shop.currencyCode) },
        { label: 'Order history', value: scopes.has('read_all_orders') ? 'every order' : 'the last 60 days only — Shopify grants read_all_orders on request' },
        { label: 'Customer accounts', value: scopes.has('read_customers') ? 'named on each order' : 'not read (no read_customers scope)' },
      ],
      error: null,
    };
  } catch (err) {
    const refused = err instanceof ShopifyApiError && err.refused;
    const notShop = err instanceof ShopifyApiError && err.notStore;
    const message = err instanceof Error ? err.message : String(err);
    if (notShop) return failed(false, `no Shopify shop at ${safeShop(api)}: ${message}`);
    return failed(
      refused,
      refused && err instanceof ShopifyApiError && err.code !== 'ACCESS_DENIED'
        ? `${message} — use the client ID and secret from the app's Settings in the Dev Dashboard, and install the app on this shop first`
        : message,
    );
  }
}

function safeShop(api: ShopifyApi): string {
  try {
    return api.shop();
  } catch {
    return 'that address';
  }
}

const recordName = (f: ShopifyRowFailure): string => `${f.resource === 'products' ? 'product' : 'order'} ${f.id}`;
const ACTIVITY_SKIPPED_NAMED = 10;

function bindingStatus(s: ShopifySync | undefined): string {
  if (!s) return 'bound — not yet synced';
  const stalled = s.stalled ?? [];
  if (stalled.length > 0) return `stalled at ${stalled.map(recordName).join(' and ')}`;
  const skipped = s.skipped?.length ?? 0;
  const base = s.caughtUp ? 'synced' : 'catching up';
  return skipped === 0 ? base : `${base} — ${skipped} skipped`;
}

/**
 * What this connection has been doing, for a console — one entry per bound scope, from the ledger:
 * the bindings the platform holds for it, each with its sweep's {@link ShopifySync}.
 */
export function shopifyConnectionActivity(bindings: readonly ShopifyBinding[]): ConnectionActivity {
  const entries = bindings.map((b) => {
    const key = `${SHOPIFY_PROVIDER}:binding:${b.scopeId}`;
    const s = b.lastSync;
    const skipped = s?.skipped ?? [];
    return {
      key,
      title: `${b.vertical} — ${b.scopeId}`,
      reference: null,
      status: bindingStatus(s),
      at: instant.parse(s?.syncedAt ?? b.boundAt),
      facts: [
        { label: 'Lands through', value: b.operation },
        { label: 'Permission', value: b.permission },
        ...(s
          ? [
              { label: 'Products changed up to', value: s.products.at ?? '—' },
              { label: 'Orders changed up to', value: s.orders.at ?? '—' },
              { label: 'Last pass landed', value: `${s.landed.products} products, ${s.landed.orders} orders, ${s.landed.removed} removals` },
              { label: 'Deletes reconciled', value: `${s.reconciledAt ?? '—'}${s.ordersReconciled === false ? ' (products only: no read_all_orders)' : ''}` },
              ...(s.stalled ?? []).map((f) => ({ label: `Waiting at ${recordName(f)}`, value: `${f.error} — failed ${f.attempts} of ${SHOPIFY_ROW_ATTEMPTS} passes since ${f.firstFailedAt}` })),
              ...skipped.slice(0, ACTIVITY_SKIPPED_NAMED).map((f) => ({ label: `Skipped ${recordName(f)}`, value: `${f.error} — last tried ${f.failedAt}` })),
              ...(skipped.length > ACTIVITY_SKIPPED_NAMED ? [{ label: 'Skipped, not named', value: `${skipped.length - ACTIVITY_SKIPPED_NAMED} more` }] : []),
            ]
          : []),
      ].map((f) => ({ label: f.label.slice(0, 80), value: f.value.slice(0, 400) })),
    };
  });
  return connectionActivity.parse({ source: 'ledger', entries, live: false });
}

/**
 * The platform's preparation of a candidate credential, run before it is stored. It asks the shop
 * for its own `myshopify.com` name and stores that as `shop`, so what a person typed (`acme`,
 * `https://acme.myshopify.com/admin`) is kept in one canonical form. On a replacement it refuses,
 * before anything is stored, a credential for another shop: nothing the connection keeps is true of
 * it. A shop that does not answer is a 503, nothing stored.
 */
export function prepareShopifyCandidate(
  options: ShopifyConnectorOptions,
): (candidate: Record<string, string>, previous: Record<string, string> | undefined) => Promise<{ secret: Record<string, string> }> {
  return async (candidate, previous) => {
    const parsed = shopifySecret.safeParse(candidate);
    if (!parsed.success) throw new ShopifyKeyRefusal(`incomplete Shopify credential: ${parsed.error.issues.map((i) => i.path.join('.')).join(', ')}`, 422);
    const api = new ShopifyApi(candidateConnection(parsed.data, options), { sleep: options.sleep, maxRateLimitRetries: 0 });
    let shop: string;
    try {
      shop = shopDomain((await api.shopInfo()).shop.myshopifyDomain);
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      if (err instanceof ShopDomainError || (err instanceof ShopifyApiError && (err.refused || err.notStore))) throw new ShopifyKeyRefusal(message, 422);
      throw new ShopifyKeyRefusal(`the shop did not say which shop it is, so nothing was stored; try again in a moment (${clip(message)})`, 503);
    }
    if (previous !== undefined && typeof previous.shop === 'string') {
      let before: string | null;
      try {
        before = shopDomain(previous.shop);
      } catch {
        before = null;
      }
      if (before !== shop) {
        throw new ShopifyKeyRefusal(`this app reads the shop ${shop}, and this connection is for ${before ?? 'another shop'}; a connection stays on one shop, so disconnect it, then connect again`, 422);
      }
    }
    return { secret: { shop, clientId: parsed.data.clientId, clientSecret: parsed.data.clientSecret } };
  };
}

/** A credential {@link prepareShopifyCandidate} will not store, with the status the relay answers. */
export class ShopifyKeyRefusal extends Error {
  readonly status: 422 | 503;
  constructor(message: string, status: 422 | 503) {
    super(message);
    this.name = 'ShopifyKeyRefusal';
    this.status = status;
  }
}

/** The stored credential, reduced: the shop and client ID in full, the secret masked. */
export function shopifyCredentialSummary(stored: Readonly<Record<string, unknown>>): ConnectionCredential {
  const secret = shopifySecret.parse(stored);
  return {
    fields: [
      { key: 'shop', label: 'Shop', value: clip(secret.shop), masked: false },
      { key: 'clientId', label: 'Client ID', value: clip(secret.clientId), masked: false },
      { key: 'clientSecret', label: 'Client secret', value: maskSecret(secret.clientSecret), masked: true },
    ],
  };
}

const maskSecret = (value: string): string => (value.length < 8 ? '••••••••' : `••••••••${value.slice(-4)}`);
export { shopifyCredentialHosts } from './credential-hosts.js';

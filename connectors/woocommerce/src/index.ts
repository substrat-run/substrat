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
  type ConnectionId,
  type CurrencyCode,
  type DomainEvent,
  type Instant,
  type z,
} from '@substrat-run/contracts';
import { z as zod } from 'zod';
import type { ConnectionContext, ConnectorConnection, ConnectorOptions, FetchLike, ScopedConnectionContext } from '@substrat-run/kernel';
import { ConnectorRefusal, deadlineFetch, landingRefusalSaid } from '@substrat-run/kernel';
import {
  WooCommerceApi,
  WooCommerceApiError,
  WOOCOMMERCE_MAX_PAGE,
  wcOrder,
  wcProduct,
  woocommerceSecret,
  type WcOrder,
  type WcProduct,
  type WcStoreInfo,
  type WooCommerceSecret,
} from './api.js';
import { modifiedAtOf, orderChange, productChange } from './commerce.js';
import { storeBaseUrl, StoreUrlError, woocommerceStoreRef } from './store-url.js';
import { SeenIds, type SeenResource } from './seen.js';
import { RowFailures, budgetSpent, verdictOf, WOOCOMMERCE_ROW_ATTEMPTS, WooCommerceRemovalsRefused, WooCommerceRowStall, type WooCommerceRowFailure } from './failures.js';

export {
  WooCommerceApi,
  WooCommerceApiError,
  WOOCOMMERCE_API_PATH,
  WOOCOMMERCE_MAX_PAGE,
  woocommerceSecret,
  type WooCommerceApiOptions,
  type WooCommerceSecret,
  type WcOrder,
  type WcProduct,
  type WcVariation,
} from './api.js';
export { gmtInstant, orderChange, productChange, WooCommerceMappingError } from './commerce.js';
export { storeBaseUrl, StoreUrlError, woocommerceStoreRef } from './store-url.js';
export { SEEN_BUCKET_WIDTH } from './seen.js';
export {
  WOOCOMMERCE_MAX_REMOVALS_LISTED,
  WOOCOMMERCE_MAX_SKIPPED,
  WOOCOMMERCE_ROW_ATTEMPTS,
  WOOCOMMERCE_SKIPPED_RETRIES,
  WooCommerceRemovalsRefused,
  WooCommerceRowStall,
  type WooCommerceRowFailure,
} from './failures.js';
export { WooCommerceMock, type WooCommerceMockOptions } from './mock.js';
export { runWooCommerceCall, woocommerceCallOptionsOf, type WooCommerceCallDeps } from './call.js';

/**
 * The WooCommerce connector — a store's products and orders, landed in a scope in the
 * provider-neutral commerce shape (`commerceChange` in `@substrat-run/contracts`, #3136).
 *
 * The vertical codes against that shape, not against WooCommerce: the landing operation, its tables
 * and the schema it parses stay the same when a second store platform's connector lands the same
 * records. What stays WooCommerce's is the connection — the store URL, the key, the probe.
 *
 * ## Reads are polled; two writes are dispatched
 *
 * Nothing inside a scope asks for an order; orders happen at the store and the platform finds out
 * by looking, so {@link sweepWooCommerceScope} is the whole read surface, and every call it makes is a
 * `GET`. A vertical that only reads gives the connection a Read key, which is then all a leaked key
 * is worth.
 *
 * The writes (#3136) are the one thing a scope does ask for: set a variant's stock count, mark an
 * order completed. The vertical emits {@link WOOCOMMERCE_STOCK_SET_REQUESTED} or
 * {@link WOOCOMMERCE_ORDER_COMPLETE_REQUESTED}, and {@link dispatchWooCommerceRequest} writes it through the
 * connection bound to that scope and lands the record as it now stands. Those need a Read/Write key;
 * a Read key's write is refused by the store, and the request fails for good.
 *
 * ## The sync is a keyset walk over "changed since"
 *
 * Products and orders are each read oldest change first (`orderby=modified&order=asc`) from a
 * per-resource cursor: the last change landed, to the second, and the ids landed AT that second.
 * Every request restarts from the cursor rather than asking for page N, because a page-number walk
 * over a list sorted by modification loses rows: an item edited mid-walk moves to the end and shifts
 * an unseen one back across the page boundary, and the cursor then passes it for good. The request
 * asks from one second before the cursor and skips what it already landed, so the walk is correct
 * whether WooCommerce's `modified_after` turns out to include its boundary or not.
 *
 * A pass lands at most {@link WOOCOMMERCE_PAGES_PER_SYNC} pages per resource, so a store's first
 * sweep (every product and order it ever had) is spread over several passes rather than holding one.
 * The cursor is saved every {@link WOOCOMMERCE_SAVE_EVERY_ROWS} records as well as at the end, so a
 * pass that dies part-way loses the last few of them rather than everything it landed.
 *
 * ## What it does NOT see, and says so
 *
 * - **A variation changed without its product.** WooCommerce bumps a variation's own modified date,
 *   not its parent's, and the sync reads a variable product's variations only when the product
 *   itself is in the changed list. A price edited on one variant reaches the scope the next time
 *   the product is saved. Listing every variable product's variations on every pass is the fix, and
 *   its cost is why it is not this slice.
 * - **Draft checkouts** (`checkout-draft`): a cart the block checkout saved, not an order. Skipped.
 *
 * ## One record never holds the walk (#3241)
 *
 * A record the walk cannot land does not stop what comes after it. A row the connector's own
 * mapping refuses is skipped at once; any other failure on one record (its variations read, the
 * vertical's landing operation) makes that resource's walk wait at it for up to
 * {@link WOOCOMMERCE_ROW_ATTEMPTS} passes, then it is skipped too. The other resource's walk and the
 * reconcile run either way. A skipped record is kept on the binding with its error
 * (`lastSync.skipped`), tried again by id on the reconcile cadence, and dropped from the list when it
 * lands; a waiting one is `lastSync.stalled`, and a pass that ends at one fails. Only a failure that
 * says nothing about the record — the key refused, a rate limit, the landing key gone — ends the
 * pass as before. See {@link WooCommerceRowFailure}.
 *
 * ## Stock rides on the product (#3223)
 *
 * Each variant carries its stock — counted or not, how many, in stock / out / on backorder — read
 * from the same product and variation rows the walk already reads, so it costs no request. It is
 * fresh because a stock change saves its product: a sale's `wc_update_product_stock` saves the
 * product (or the variation, which then syncs its product), and a save moves the product's modified
 * date even when only stock changed. `test/live.test.ts` checks that on a real store; it is the
 * whole reason stock needs no cursor of its own.
 *
 * ## Deletes: a reconcile pass over what was delivered (#3224)
 *
 * A deleted record is in no "changed since" list, and a trashed one is left out of every listing
 * by default, so the walk cannot see either. The connector remembers every id it delivered to a
 * scope ({@link SeenIds}, in connector state) and, once per {@link WOOCOMMERCE_RECONCILE_EVERY_MS},
 * asks the store about exactly those ids:
 *
 * 1. which are still there — `include=<100 ids>&status=any&_fields=id`, one request per hundred
 *    delivered ids;
 * 2. of those missing, which are in the trash — the same with `status=trash`, one request per
 *    hundred missing (none when nothing is missing);
 * 3. each still unaccounted for is read on its own, and only WooCommerce's "invalid id" 404 makes
 *    it `deleted`. Deletes are rare, so this is the one per-id cost, and it is what keeps a store
 *    that ignores `include` (a plugin) or answers a 404 from no route from reading as "everything
 *    was deleted". At most {@link WOOCOMMERCE_MAX_PAGE} are read per pass.
 *
 * The ids are settled a hundred at a time, lowest first, products before orders, and the last one
 * settled is kept (`lastSync.reconciling`). A round that a pass cannot finish (it asks about at most
 * {@link WOOCOMMERCE_RECONCILE_CHUNKS_PER_SYNC} hundreds, and its time may run out first) goes on
 * from there on the next pass, so a store with years of orders is asked a little at a time, and
 * every id is reached however slowly the store answers.
 *
 * Each removal lands through the binding's operation as a `commerceChange` with `change:
 * 'removed'`, before its id is marked reported, so a failure re-reports it (at least once). An id
 * that was never delivered is never asked about, so never reported. A trashed id stays watched
 * and is reported again as `deleted` when the trash is emptied; one restored from the trash arrives
 * as an upsert, since restoring saves it.
 *
 * A removal the vertical refuses does not hold the ones after it (#4445). It is still owed: its id
 * stays as delivered, so each round reports it again until it lands, and meanwhile it is listed in
 * `lastSync.skipped` and named in the pass's error. A failure that says nothing about the record (as
 * the walk judges it) ends the pass at that id instead, and the next pass goes on from there.
 *
 * A binding synced before this tracking existed has cursors but no delivered ids. Its walk starts
 * over once (`lastSync.tracksDelivered` absent), re-landing the store as upserts — which delivery
 * already allows — and recording each id as it lands, with progress kept by the ordinary cursor.
 *
 * Webhooks (`product.deleted`, `order.deleted`) would only shorten the wait, never replace this
 * pass, and need an inbound route per store; they are a later slice.
 *
 * ## Handed one connection per call (D-73, #3377)
 *
 * The connector never holds the platform. The control plane calls it over the one connector call
 * contract ({@link runWooCommerceCall}: `connectorScriptCallRequest` → `connectorCallResponse`), in
 * its own process, handed one opened connection per call: the credential, a `fetch` the platform
 * records each use of, the connection's state for the one scope a sweep is for (`ctx.state`), and a
 * door that lands through that scope's binding as the connection (`ctx.land`). Which connection a
 * call is for (the store a binding records, a scope's own), whether the connection holds the landing
 * key, and the bindings themselves are the platform's to decide and keep.
 *
 * ## Where the data lands, and why the connector does not decide
 *
 * As for Planima: the platform's binding names the scope, the operation the records land through and
 * the permission that operation checks, and refuses a binding whose connection does not hold it.
 * What an order MEANS to a business is the vertical's vocabulary.
 *
 * ## A connection is one store (#3219)
 *
 * The platform keys a WooCommerce connection on the store its connect-time probe names
 * ({@link woocommerceStoreRef} of the store's own `home_url`), not on the app: a key for the same
 * store rotates that store's connection and keeps its cursors, and a key for another store becomes a
 * connection of its own. Everything a connection keeps — each binding's cursor — is only true of its
 * store, so the platform opens each by the store its binding records
 * ({@link WooCommerceBinding.externalAccountRef}), and the key is pinned to it before it is stored ({@link prepareWooCommerceCandidate}). A store that moves
 * domain is a new connection; connect the new address, then disconnect the old one.
 *
 * ## A scope may own its shop's connection (#3201)
 *
 * A vertical whose scopes are each one store, each with its own shop, connects each shop as that
 * scope's OWN connection (`owner: 'scope'`, bound through an `on-request` landing, #2732), so a
 * scope is delivered its own shop's products and orders and never a sibling's — orders carry
 * customers' names, emails and addresses. The platform opens a scope's own connection wherever it
 * opens one: the binding records the owner ({@link WooCommerceBinding.ownerScopeId}), every open
 * names it, and a scope's own connection lands in that scope alone.
 */

/**
 * The standing grants this connector requires — deliberately empty, for Planima's reason: the
 * permission is whatever the consumer's landing operation checks, so it is verified at bind time.
 */
export const WOOCOMMERCE_CONNECTION_GRANTS = [] as const;

/** How often a binding's delivered ids are reconciled against the store — every fourth 15-minute pass. */
export const WOOCOMMERCE_RECONCILE_EVERY_MS = 60 * 60 * 1000;

/** How many pages (of {@link WOOCOMMERCE_MAX_PAGE}) of each resource one sync lands at most. */
export const WOOCOMMERCE_PAGES_PER_SYNC = 10;

/** How many records a walk lands between two saves of its cursor. */
export const WOOCOMMERCE_SAVE_EVERY_ROWS = 25;

/** How many batches (of {@link WOOCOMMERCE_MAX_PAGE} delivered ids) one pass's reconcile asks about at most. */
export const WOOCOMMERCE_RECONCILE_CHUNKS_PER_SYNC = 20;

/** The provider slug: what its connections, bindings and dispatch kind are keyed by. */
export const WOOCOMMERCE_PROVIDER = 'woocommerce';

/** Where a resource's walk stands: the last change landed, and the ids landed at that second. */
export interface WooCommerceCursor {
  at: string | null;
  landedAt: string[];
}

/** A reconcile round under way: when it started, and the last delivered id it has settled. */
export interface WooCommerceReconcileRound {
  startedAt: string;
  resource: SeenResource;
  after: number;
}

/**
 * A binding as the platform keeps it, at `woocommerce:binding:<scopeId>` in the connection's state:
 * where the records land, which store and owner the connection is opened by, and {@link WooCommerceSync},
 * the sweep's own cursor and health, which the sweep reads and writes as `ctx.state`'s `sync` key.
 */
export interface WooCommerceBinding {
  scopeId: string;
  tenantId: string;
  vertical: string;
  /** The operation each `commerceChange` lands through — the vertical's, named by whoever binds. */
  operation: string;
  /** The permission `operation` checks, which the connection must hold on `scopeId`. */
  permission: string;
  /**
   * WHICH store's connection this is (#3219): the connection's `externalAccountRef`, the store its
   * probe named ({@link woocommerceStoreRef}). A tenant may connect several stores to one app, each
   * its own connection, so the credential cannot be found from the tenant and vertical alone: the
   * platform opens it by this. Absent on a binding of a connection made before connections were keyed
   * on their store, which is the app's only WooCommerce connection.
   */
  externalAccountRef?: string | null;
  /**
   * The scope that OWNS this connection (#3201), for a scope's own connection: always the bound
   * scope, and the platform opens the credential by it. Absent for the tenant's connection.
   */
  ownerScopeId?: string | null;
  boundAt: string;
  lastSync?: WooCommerceSync;
}

/** Where one binding's sweep stands: its cursors, what its last pass landed, and the records it waits at or moved past. */
export interface WooCommerceSync {
  syncedAt: string;
  products: WooCommerceCursor;
  orders: WooCommerceCursor;
  /** False when a pass stopped at its page budget with changes still to read. */
  caughtUp: boolean;
  /** Removals reported by this pass's reconcile — absent on a binding synced before #3224. */
  landed: { products: number; orders: number; removed?: number };
  /** When the delivered ids were last reconciled in full; absent until the first time. */
  reconciledAt?: string;
  /**
   * Set once the cursors only cover rows whose ids were recorded as delivered (#3224). Absent on a
   * binding synced before that: its walk starts over once, so every delivered id is recorded.
   */
  tracksDelivered?: true;
  /** The reconcile round a pass left unfinished; the next pass goes on with it. Absent between rounds. */
  reconciling?: WooCommerceReconcileRound;
  /** The record each resource's walk waits at, and tries first on the next pass (#3241). Absent when none. */
  stalled?: WooCommerceRowFailure[];
  /** Records the walk moved past without landing (#3241), and refused removals (#4445), each with its error; retried on the reconcile cadence. */
  skipped?: WooCommerceRowFailure[];
}

/** The `ctx.state` key a scoped sweep keeps {@link WooCommerceSync} under; the platform keeps it on the binding. */
export const WOOCOMMERCE_SYNC_STATE = 'sync';

/** What a call is configured with, beside the `fetch` the platform hands it. */
export type WooCommerceCallOptions = Omit<WooCommerceConnectorOptions, 'fetch'>;

export interface WooCommerceConnectorOptions {
  fetch: FetchLike;
  timeoutMs?: number;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
  /** Pages per resource per sync; {@link WOOCOMMERCE_PAGES_PER_SYNC} by default. */
  pagesPerSync?: number;
  /** How often delivered ids are reconciled; {@link WOOCOMMERCE_RECONCILE_EVERY_MS} by default. */
  reconcileEveryMs?: number;
  /** Batches of delivered ids one pass reconciles; {@link WOOCOMMERCE_RECONCILE_CHUNKS_PER_SYNC} by default. */
  reconcileChunksPerSync?: number;
  /** For the live test's local store only. Never set by the platform. */
  allowLocalHttp?: boolean;
}

// Input shapes, parsed by `connectionBindingHealth` below: the stored times are plain strings.
const issueOf = (f: WooCommerceRowFailure): z.input<typeof connectionBindingIssue> => ({
  record: f.resource === 'products' ? 'product' : 'order',
  recordId: String(f.id),
  message: f.error,
  firstFailedAt: f.firstFailedAt,
  failedAt: f.failedAt,
  attempts: f.attempts,
});

/**
 * How one binding fares (#3241), in the platform's shape: the record each walk waits at, the records
 * it moved past, and whether its last pass caught up. What a scope's `listBindings` reads.
 */
export function woocommerceBindingHealth(binding: WooCommerceBinding): ConnectionBindingHealth {
  const s = binding.lastSync;
  const skipped = [...(s?.skipped ?? [])].sort((a, b) => (a.failedAt < b.failedAt ? -1 : a.failedAt > b.failedAt ? 1 : 0));
  return connectionBindingHealth.parse({
    caughtUp: s ? s.caughtUp : null,
    stalled: (s?.stalled ?? []).map(issueOf),
    skipped: skipped.slice(0, CONNECTION_BINDING_SKIPPED_LISTED).map(issueOf),
    skippedTotal: skipped.length,
  });
}

export interface WooCommerceSyncResult {
  scopeId: string;
  /** False when nothing had changed at the store since the last sync — nothing was landed. */
  changed: boolean;
  products: number;
  orders: number;
  /** Products and orders reported removed by this pass's reconcile. */
  removed: number;
  caughtUp: boolean;
  /** Records skipped and not landed since, after this pass (#3241). */
  skipped: number;
}

/** `at` minus one second, in the form `modified_after` takes with `dates_are_gmt=true`. */
function secondBefore(at: string): string {
  return new Date(Date.parse(at) - 1000).toISOString().slice(0, 19);
}

interface Walk {
  cursor: WooCommerceCursor;
  landed: number;
  caughtUp: boolean;
}

/** A changed-list row, read on its own so one malformed row cannot sink its page (#3241). */
interface ReadRow<T> {
  id: number;
  /** Its change time, its place in the walk; `null` when it has no readable date. */
  at: Instant | null;
  /** The parsed row, or `null` with the reason it does not read. */
  row: T | null;
  error?: unknown;
}

function readRow<T extends { id: number }>(raw: unknown, parse: (row: unknown) => T, modifiedAt: (row: T) => Instant, what: string): ReadRow<T> {
  let row: T;
  try {
    row = parse(raw);
  } catch (error) {
    // Unreadable as a whole: placed by its id and its own dates where it has them, so the walk can
    // move past it and say which it was. A row with no id cannot be placed or named at all.
    const r = (raw ?? {}) as { id?: unknown; date_modified_gmt?: unknown; date_created_gmt?: unknown };
    if (typeof r.id !== 'number' || !Number.isInteger(r.id)) throw error;
    const date = (v: unknown): string | null => (typeof v === 'string' ? v : null);
    let at: Instant | null = null;
    try {
      at = modifiedAtOf({ id: r.id, date_modified_gmt: date(r.date_modified_gmt), date_created_gmt: date(r.date_created_gmt) }, what);
    } catch {
      // No readable date either: it is recorded, and the cursor does not move for it.
    }
    return { id: r.id, at, row: null, error };
  }
  try {
    return { id: row.id, at: modifiedAt(row), row };
  } catch (error) {
    return { id: row.id, at: null, row: null, error };
  }
}

/**
 * Walk one resource from its cursor, landing each fresh row through `land` in change order. The
 * cursor in `walk` is advanced after each landed or skipped row, so a stall leaves it on the row
 * before the one it waits at — the caller saves it before rethrowing, and the next pass starts there.
 */
async function walkChanged<T extends { id: number }>(
  api: WooCommerceApi,
  resource: 'products' | 'orders',
  parse: (row: unknown) => T,
  modifiedAt: (row: T) => Instant,
  /** Answers false for a row it deliberately skips: the cursor passes it, the count does not. */
  land: (row: T) => Promise<boolean>,
  failures: RowFailures,
  operation: string,
  walk: Walk,
  pages: number,
  /** Called each time the cursor has moved. */
  moved: () => Promise<void>,
): Promise<void> {
  // Asked from one second before the cursor, the list starts with the rows already landed at the
  // cursor's second (after, if `modified_after` is inclusive, the few of the second before). Whole
  // pages of them are skipped by number: otherwise more rows in one second than a page holds would
  // send every pass back to the same page of landed rows, and the walk would never move.
  const resume = (): number => 1 + Math.floor(walk.cursor.landedAt.length / WOOCOMMERCE_MAX_PAGE);
  const what = resource === 'products' ? 'product' : 'order';
  let page = resume();
  for (let request = 0; request < pages; request += 1) {
    const from = walk.cursor.at;
    const raw = await api.changedPage(resource, from === null ? null : secondBefore(from), page);
    const rows = raw.map((r) => readRow(r, parse, modifiedAt, what));
    const key = (r: ReadRow<T>): string => r.at ?? '';
    rows.sort((a, b) => (key(a) < key(b) ? -1 : key(a) > key(b) ? 1 : a.id - b.id));
    for (const r of rows) {
      const { cursor } = walk;
      const id = String(r.id);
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
        // Not this record's fault: every one after it would fail the same way, so the pass ends.
        if (verdict === 'pass') throw err;
        const outcome = failures.fail(resource, r.id, r.at, err, verdict, operation);
        if (outcome !== 'skip') throw outcome;
      }
      // A row with no readable date has no place in the walk: listed as skipped, the cursor stays.
      if (r.at === null) continue;
      const { at } = r;
      walk.cursor = cursor.at === at ? { at, landedAt: [...cursor.landedAt, id] } : { at, landedAt: [id] };
      if (landed) walk.landed += 1;
      await moved();
    }
    if (raw.length < WOOCOMMERCE_MAX_PAGE) {
      walk.caughtUp = true;
      failures.walked(resource);
      return;
    }
    // A full page that moved the cursor: ask again from the new cursor. One that did not (a page
    // wholly inside one second) can only move on by page number.
    page = walk.cursor.at === from ? page + 1 : resume();
  }
  failures.walked(resource);
}

/**
 * Settle one resource's delivered ids against the store (see "Deletes" above), from the one after
 * `round.after`, moving it on as each is settled. Each removal is landed through `land` before
 * `seen` records it; one that fails for its own record goes to `refused`, and `seen` keeps it as it
 * was, for the next round. Answers false when `budget` stopped it before the last id.
 */
async function reconcile(
  api: WooCommerceApi,
  seen: SeenIds,
  round: WooCommerceReconcileRound,
  /** What the pass may still spend: batches asked about, and ids read one by one. */
  budget: { chunks: number; reads: number },
  remove: (id: number, removal: 'trashed' | 'deleted') => Promise<void>,
  refused: (id: number, error: unknown) => void,
  /** Called once nothing is owed for an id that left the store: its removal landed, or had before. */
  gone: (id: number) => void,
  /** Called after each batch, with `round` standing at its last id. */
  settled: () => Promise<void>,
): Promise<boolean> {
  const resource: SeenResource = seen.resource;
  await seen.loadAll();
  const due = seen.all().filter((t) => t.id > round.after);
  for (let i = 0; i < due.length; i += WOOCOMMERCE_MAX_PAGE) {
    if (budget.chunks <= 0) return false;
    budget.chunks -= 1;
    const chunk = due.slice(i, i + WOOCOMMERCE_MAX_PAGE);
    const present = await api.presentIds(resource, chunk.map((t) => t.id), 'any');
    const missing = chunk.filter((t) => !present.has(t.id));
    const inTrash = await api.presentIds(resource, missing.map((t) => t.id), 'trash');
    for (const t of chunk) {
      if (present.has(t.id)) {
        // Back from the trash: watched as live again. Restoring saves it, so the walk lands its upsert.
        if (t.trashed) await seen.live(t.id);
      } else {
        let status: string | null = 'trash';
        if (!inTrash.has(t.id)) {
          if (budget.reads <= 0) return false;
          budget.reads -= 1;
          status = await api.statusOf(resource, t.id);
        }
        if (status === null || status === 'trash') {
          try {
            if (status === null) {
              await remove(t.id, 'deleted');
              await seen.forget(t.id);
            } else if (!t.trashed) {
              await remove(t.id, 'trashed');
              await seen.trashed(t.id);
            }
            gone(t.id);
          } catch (error) {
            if (verdictOf(error) === 'pass') throw error;
            refused(t.id, error);
          }
        }
        // Any other status: still at the store, missed by the batch read. Nothing to report.
      }
      round.after = t.id;
    }
    await settled();
  }
  return true;
}

/**
 * Sync ONE bound scope: read what changed at the store since the cursor, land each product and
 * order through the binding's operation as the connection itself (`ctx.land`), and move the cursor,
 * kept in `ctx.state` under {@link WOOCOMMERCE_SYNC_STATE}.
 *
 * The platform has already chosen the connection (the store the binding records, a scope's own) and
 * refused a binding of a scope's own connection to another scope, so a context is only ever handed
 * for a connection the scope may be delivered from.
 */
export async function syncWooCommerceScope(ctx: ScopedConnectionContext, options: WooCommerceCallOptions): Promise<WooCommerceSyncResult> {
  const connectionId = ctx.connection.id;
  const { scopeId } = ctx.scope;
  if (ctx.scope.operation === null) throw new ConnectorRefusal(`woocommerce: scope ${scopeId} has no binding, so there is nothing to sync into`);
  const operation: string = ctx.scope.operation;
  const conn = connectionOf(ctx, options.timeoutMs ?? 30_000);
  const api = new WooCommerceApi(conn, { sleep: options.sleep, allowLocalHttp: options.allowLocalHttp });
  const pages = options.pagesPerSync ?? WOOCOMMERCE_PAGES_PER_SYNC;
  const lastSync = ((await ctx.state.get(WOOCOMMERCE_SYNC_STATE)) ?? undefined) as WooCommerceSync | undefined;

  // Read once per sync: a product states no currency, so its prices are in the store's.
  const currency = storeCurrency((await api.storeInfo()).settings.currency);
  // #3235: a refusal from the app's landing operation carries what the tenant may read about it.
  const land = landingOf(ctx, operation);

  // A binding synced before delivered ids were recorded walks the store once more from the start.
  const tracked = lastSync?.tracksDelivered === true;
  const start: WooCommerceCursor = { at: null, landedAt: [] };
  const products: Walk = { cursor: (tracked ? lastSync?.products : undefined) ?? start, landed: 0, caughtUp: false };
  const orders: Walk = { cursor: (tracked ? lastSync?.orders : undefined) ?? start, landed: 0, caughtUp: false };
  const seenProducts = new SeenIds(ctx.state, 'products');
  const seenOrders = new SeenIds(ctx.state, 'orders');
  const now = (): number => options.now?.() ?? Date.now();
  const lastReconciled = lastSync?.reconciledAt;
  let reconciling = lastSync?.reconciling;
  const reconcileDue =
    reconciling !== undefined ||
    lastReconciled === undefined || now() - Date.parse(lastReconciled) >= (options.reconcileEveryMs ?? WOOCOMMERCE_RECONCILE_EVERY_MS);
  let reconciledAt = lastReconciled;
  let removed = 0;
  const failures = new RowFailures(lastSync, () => new Date(now()).toISOString());
  /** What a save is for: everything but when it was made and how much the pass landed. */
  const position = (sync: WooCommerceSync | undefined): string | undefined => sync && JSON.stringify({ ...sync, syncedAt: undefined, landed: undefined });
  let saved = position(lastSync);
  const save = async (): Promise<void> => {
    // The ids first: a pass that dies between the two writes lands its rows again, which is safe;
    // the other order could leave a delivered id unrecorded, and its delete unreported.
    await seenProducts.flush();
    await seenOrders.flush();
    const synced: WooCommerceSync = {
      syncedAt: new Date(now()).toISOString(),
      products: products.cursor,
      orders: orders.cursor,
      caughtUp: products.caughtUp && orders.caughtUp,
      landed: { products: products.landed, orders: orders.landed, removed },
      ...(reconciledAt === undefined ? {} : { reconciledAt }),
      tracksDelivered: true,
      // A copy: the platform holds what it was handed to compare its next write against, and the round moves on.
      ...(reconciling === undefined ? {} : { reconciling: { ...reconciling } }),
      ...(failures.stalledRows.length === 0 ? {} : { stalled: failures.stalledRows }),
      ...(failures.skipped.length === 0 ? {} : { skipped: failures.skipped }),
    };
    // An idle pass writes nothing: most passes find a store nobody has touched.
    const at = position(synced);
    if (at === saved) return;
    await ctx.state.put(WOOCOMMERCE_SYNC_STATE, synced);
    saved = at;
  };
  let unsavedRows = 0;
  const moved = async (): Promise<void> => {
    unsavedRows += 1;
    if (unsavedRows < WOOCOMMERCE_SAVE_EVERY_ROWS) return;
    unsavedRows = 0;
    await save();
  };

  const landProduct = async (row: WcProduct): Promise<boolean> => {
    const variations = row.type === 'variable' ? await api.variations(row.id) : [];
    await land(productChange(connectionId, currency, row, variations));
    await seenProducts.live(row.id);
    return true;
  };
  const landOrder = async (row: WcOrder): Promise<boolean> => {
    if (row.status === 'checkout-draft') return false;
    await land(orderChange(connectionId, row));
    await seenOrders.live(row.id);
    return true;
  };
  const parseProduct = (r: unknown): WcProduct => wcProduct.parse(r);
  const parseOrder = (r: unknown): WcOrder => wcOrder.parse(r);
  const productAt = (r: WcProduct): Instant => modifiedAtOf(r, 'product');
  const orderAt = (r: WcOrder): Instant => modifiedAtOf(r, 'order');

  let retried = false;
  /**
   * Try each skipped record again by id (#3241): landed, it leaves the list; gone or trashed at the
   * store, there is nothing left to land, and a delivered one stays listed until the reconcile has
   * reported its removal (#4445); failing again, it stays, with this pass's reason.
   */
  async function retrySkipped<T extends { id: number }>(
    resource: 'products' | 'orders',
    parse: (r: unknown) => T,
    at: (r: T) => Instant,
    land: (r: T) => Promise<boolean>,
    walk: Walk,
  ): Promise<void> {
    for (const skipped of failures.retryable(resource)) {
      const first = !retried;
      retried = true;
      let modifiedAt = skipped.modifiedAt;
      try {
        const raw = await api.record(resource, skipped.id);
        if (raw === null || (raw as { status?: unknown }).status === 'trash') {
          if (!(await (resource === 'products' ? seenProducts : seenOrders).holds(skipped.id))) failures.forget(resource, skipped.id);
          continue;
        }
        const r = readRow(raw, parse, at, resource === 'products' ? 'product' : 'order');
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

  // Each step runs whether or not the one before stalled at a record: a product that cannot land does
  // not hold the orders, or the reconcile. Any other failure ends the pass where it happened, as it
  // says nothing about one record and the next step would meet it too.
  let failure: unknown;
  let ended = false;
  const step = async (run: () => Promise<void>): Promise<void> => {
    if (ended) return;
    try {
      await run();
    } catch (err) {
      // A failure that ends the pass is the one to report, over a record an earlier step waits at.
      if (err instanceof WooCommerceRowStall) {
        failure ??= err;
        // The record spent the pass's share: no later step can read anything.
        if (budgetSpent(err.cause)) ended = true;
      } else {
        failure = err;
        ended = true;
      }
    }
  };
  await step(() => walkChanged(api, 'products', parseProduct, productAt, landProduct, failures, operation, products, pages, moved));
  await step(() => walkChanged(api, 'orders', parseOrder, orderAt, landOrder, failures, operation, orders, pages, moved));
  if (reconcileDue) {
    // Skipped records are tried again as a round starts: slowly, since each costs a read. The round is
    // saved first, so a retry that ends the pass leaves the next one to go on with the check (#4445).
    if (reconciling === undefined) {
      await step(async () => {
        reconciling = { startedAt: new Date(now()).toISOString(), resource: 'products', after: 0 };
        await save();
        for (const resource of failures.retryOrder()) {
          if (resource === 'products') await retrySkipped('products', parseProduct, productAt, landProduct, products);
          else await retrySkipped('orders', parseOrder, orderAt, landOrder, orders);
        }
      });
    }
    const refused: { resource: SeenResource; id: number; error: unknown }[] = [];
    await step(async () => {
      const round: WooCommerceReconcileRound = { ...reconciling! };
      reconciling = round;
      const budget = { chunks: options.reconcileChunksPerSync ?? WOOCOMMERCE_RECONCILE_CHUNKS_PER_SYNC, reads: WOOCOMMERCE_MAX_PAGE };
      for (const seen of round.resource === 'products' ? [seenProducts, seenOrders] : [seenOrders]) {
        if (round.resource !== seen.resource) Object.assign(round, { resource: seen.resource, after: 0 });
        const remove = async (id: number, removal: 'trashed' | 'deleted'): Promise<void> => {
          const key = seen.resource === 'products' ? { record: 'product', productId: String(id) } : { record: 'order', orderId: String(id) };
          await land(commerceChange.parse({ ...key, change: 'removed', connectionId, removal, observedAt: new Date(now()).toISOString() }));
          removed += 1;
        };
        const refuse = (id: number, error: unknown): void => {
          refused.push({ resource: seen.resource, id, error });
          failures.removalFailed(seen.resource, id, error, operation);
        };
        // Out of budget: the round stays where it is, and the next pass goes on with it.
        if (!(await reconcile(api, seen, round, budget, remove, refuse, (id) => failures.forget(seen.resource, id), save))) return;
      }
      reconciling = undefined;
      reconciledAt = round.startedAt;
    });
    if (refused.length > 0) failure ??= new WooCommerceRemovalsRefused(refused, operation);
  }
  // Keep what did land, so the next pass resumes after it instead of landing it all again.
  await save();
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

function storeCurrency(value: string): CurrencyCode {
  const parsed = currencyCode.safeParse(value.toUpperCase());
  if (!parsed.success) throw new WooCommerceApiError(`the store's currency '${value}' is not an ISO 4217 code`, 502);
  return parsed.data;
}

/**
 * #3235: a landing call the app's own operation refused. `message` is the refusal as thrown, which
 * stays staff's; `said` is what the binding's tenant may read about it (`landingRefusalSaid`).
 */
export class WooCommerceLandingRefusal extends Error {
  constructor(
    readonly said: string,
    cause: unknown,
  ) {
    super(cause instanceof Error ? cause.message : String(cause), { cause });
    this.name = 'WooCommerceLandingRefusal';
  }
}

/** `ctx.land`, rethrowing an app's own refusal as a {@link WooCommerceLandingRefusal}. */
function landingOf(ctx: ScopedConnectionContext, operation: string): (input: unknown) => Promise<void> {
  return async (input) => {
    try {
      await ctx.land(input);
    } catch (err) {
      const said = landingRefusalSaid(operation, err);
      throw said === undefined ? err : new WooCommerceLandingRefusal(said, err);
    }
  };
}

/** The opened connection as the API client takes one: the call's credential, behind a deadline. */
function connectionOf(ctx: ConnectionContext, timeoutMs: number): ConnectorConnection {
  return {
    id: ctx.connection.id,
    tenantId: ctx.connection.tenantId,
    vertical: ctx.connection.vertical,
    provider: WOOCOMMERCE_PROVIDER,
    secret: { ...ctx.secret },
    expiresAt: ctx.connection.expiresAt,
    fetch: deadlineFetch(ctx.fetch, timeoutMs),
  };
}

/** What a sweep call answers for one scope: {@link WooCommerceSyncResult}, or why it did not finish. */
export type WooCommerceSweepOutcome =
  | ({ ok: true } & WooCommerceSyncResult)
  | {
      ok: false;
      scopeId: string;
      /** Staff's: it may carry the store's answer. */
      error: string;
      /** What the binding's tenant may read about it, in the connector's own words (#3235), when it has any. */
      said?: string;
    };

/**
 * One scope's sweep, as the `sweep` role answers it. A sync that stopped (a record the walk waits at, a
 * refusal, the store not answering) is an answer, not a failed call: what did land is kept in
 * `ctx.state`, and the next pass resumes after it.
 */
export async function sweepWooCommerceScope(ctx: ScopedConnectionContext, options: WooCommerceCallOptions): Promise<WooCommerceSweepOutcome> {
  try {
    return { ok: true, ...(await syncWooCommerceScope(ctx, options)) };
  } catch (err) {
    return {
      ok: false,
      scopeId: ctx.scope.scopeId,
      error: err instanceof Error ? err.message : String(err),
      // A record the walk waits at is said in the connector's own words, for the connection's tenant.
      ...(err instanceof WooCommerceRowStall ? { said: err.said() } : err instanceof WooCommerceLandingRefusal || err instanceof WooCommerceRemovalsRefused ? { said: err.said } : {}),
    };
  }
}

/**
 * Probe a credential that is not stored yet — the connect-time check.
 *
 * Two reads, in this order, so each failure says something different: the unauthenticated `wc/v3`
 * index (is there a WooCommerce store at this address?), then the store's own status with the key
 * (does this key read THIS store, and which store is it?). The answer names the store by the URL
 * WordPress reports for itself, which is what tells a person they pasted the key for the shop they
 * meant.
 */
export async function probeWooCommerceSecret(
  secret: Record<string, string>,
  options: WooCommerceConnectorOptions,
): Promise<ConnectionProbe> {
  const parsed = woocommerceSecret.safeParse(secret);
  if (!parsed.success) {
    return failed(true, `incomplete WooCommerce credential: ${parsed.error.issues.map((i) => i.path.join('.')).join(', ')}`);
  }
  try {
    storeBaseUrl(parsed.data.storeUrl, { allowLocalHttp: options.allowLocalHttp });
  } catch (err) {
    return failed(false, err instanceof StoreUrlError ? err.message : String(err));
  }
  return probeWith(candidateConnection(parsed.data, options), options);
}

/** A credential that is not stored yet, as the API client takes one. */
function candidateConnection(secret: WooCommerceSecret, options: WooCommerceConnectorOptions): ConnectorConnection {
  return {
    id: connectionIdSchema.parse('00000000000000000000000000'), // no row yet; never read
    tenantId: '',
    vertical: '',
    provider: 'woocommerce',
    secret,
    // A REST API key does not expire; it is revoked in WooCommerce.
    expiresAt: null,
    fetch: deadlineFetch(options.fetch, options.timeoutMs ?? 15_000),
  };
}

/**
 * The store a key reads ({@link woocommerceStoreRef}), from what the store says of itself: its
 * `home_url`, else its `site_url`, else the address the key was pasted with, which it demonstrably
 * reads. What a connection is keyed on (#3219).
 */
function storeRefOf(info: WcStoreInfo, secret: WooCommerceSecret, options: WooCommerceCallOptions): string | null {
  return (
    woocommerceStoreRef(info.environment.home_url || info.environment.site_url) ??
    woocommerceStoreRef(storeBaseUrl(secret.storeUrl, { allowLocalHttp: options.allowLocalHttp }))
  );
}

/**
 * Probe the credential a live connection already holds, as the platform opened it. Verifying is
 * itself a use: the platform records each call made through `ctx.fetch`.
 */
export async function probeWooCommerceConnection(
  ctx: Pick<ConnectionContext, 'connection' | 'secret' | 'fetch'>,
  options: WooCommerceCallOptions = {},
): Promise<ConnectionProbe> {
  return probeWith(connectionOf(ctx as ConnectionContext, options.timeoutMs ?? 15_000), options);
}

const failed = (refused: boolean, error: string): ConnectionProbe => ({
  ok: false,
  refused,
  accountRef: null,
  accountLabel: null,
  facts: [],
  error: error.slice(0, 600),
});

const clip = (s: string, n = 200): string => (s.length > n ? `${s.slice(0, n - 1)}…` : s);

async function probeWith(conn: ConnectorConnection, options: WooCommerceCallOptions): Promise<ConnectionProbe> {
  // A probe answers a person waiting on a form: a 429 is "busy, try again", not a wait.
  const api = new WooCommerceApi(conn, { sleep: options.sleep, maxRateLimitRetries: 0, allowLocalHttp: options.allowLocalHttp });
  try {
    await api.index();
  } catch (err) {
    const notStore = err instanceof WooCommerceApiError && err.notStore;
    return failed(false, notStore ? `no WooCommerce store at ${api.base()}: ${(err as Error).message}` : String((err as Error).message ?? err));
  }
  try {
    const info = await api.storeInfo();
    const site = info.environment.home_url || info.environment.site_url;
    return {
      ok: true,
      refused: false,
      // The store, which the platform makes the connection's `externalAccountRef` (#3219): a key for
      // the same store rotates its connection, a key for another store is a connection of its own.
      accountRef: storeRefOf(info, woocommerceSecret.parse(conn.secret), options),
      accountLabel: site === '' ? null : clip(site),
      facts: [
        { label: 'Store', value: clip(site || api.base()) },
        { label: 'WooCommerce', value: clip(info.environment.version || 'unknown version') },
        { label: 'Currency', value: clip(info.settings.currency || 'not set') },
      ],
      error: null,
    };
  } catch (err) {
    const refused = err instanceof WooCommerceApiError && err.refused;
    const message = err instanceof Error ? err.message : String(err);
    return failed(
      refused,
      refused
        ? `${message} — the key needs Read permission and must belong to an administrator or a shop manager`
        : message,
    );
  }
}

const recordName = (f: WooCommerceRowFailure): string => `${f.resource === 'products' ? 'product' : 'order'} ${f.id}`;

/** How many skipped records the activity names one by one; the rest are counted. */
const ACTIVITY_SKIPPED_NAMED = 10;

/**
 * A binding's state in a word or three (#3241): one whose walk waits at a record reads `stalled`,
 * never `synced` or `catching up`, and one that moved past records says how many.
 */
function bindingStatus(s: WooCommerceSync | undefined): string {
  if (!s) return 'bound — not yet synced';
  const stalled = s.stalled ?? [];
  if (stalled.length > 0) return `stalled at ${stalled.map(recordName).join(' and ')}`;
  const skipped = s.skipped?.length ?? 0;
  const base = s.caughtUp ? 'synced' : 'catching up';
  return skipped === 0 ? base : `${base} — ${skipped} skipped`;
}

/**
 * What this connection has been doing, for a console — one entry per bound scope, from the ledger:
 * the bindings the platform holds for it, each with its sweep's {@link WooCommerceSync}.
 */
export function woocommerceConnectionActivity(bindings: readonly WooCommerceBinding[]): ConnectionActivity {
  const entries = bindings.map((b) => {
    const key = `${WOOCOMMERCE_PROVIDER}:binding:${b.scopeId}`;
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
              { label: 'Last pass landed', value: `${s.landed.products} products, ${s.landed.orders} orders, ${s.landed.removed ?? 0} removals` },
              { label: 'Deletes reconciled', value: s.reconciledAt ?? '—' },
              ...(s.stalled ?? []).map((f) => ({
                label: `Waiting at ${recordName(f)}`,
                value: `${f.error} — failed ${f.attempts} of ${WOOCOMMERCE_ROW_ATTEMPTS} passes since ${f.firstFailedAt}`,
              })),
              ...skipped.slice(0, ACTIVITY_SKIPPED_NAMED).map((f) => ({
                label: `Skipped ${recordName(f)}`,
                value: `${f.error} — last tried ${f.failedAt}`,
              })),
              ...(skipped.length > ACTIVITY_SKIPPED_NAMED ? [{ label: 'Skipped, not named', value: `${skipped.length - ACTIVITY_SKIPPED_NAMED} more` }] : []),
            ]
          : []),
      ].map((f) => ({ label: f.label.slice(0, 80), value: f.value.slice(0, 400) })),
    };
  });
  return connectionActivity.parse({ source: 'ledger', entries, live: false });
}

/**
 * The platform's preparation of a candidate key (`ConnectionInspector.prepareCandidate`), run before
 * the key is stored, on every way a key reaches a connection. It pins the key to the store it reads
 * ({@link woocommerceStoreRef}), stored with the key as `store`.
 *
 * On a replacement (`previous` is the live connection's credential) it refuses, before anything is
 * stored, a key for another store: nothing the connection keeps (each binding's cursor) is true of
 * that one. The platform keys a WooCommerce connection on the store its probe names (#3219), so
 * `previous` is the same store's credential and this holds trivially — except for a connection made
 * before that, which holds no store and is still shown as `previous` to every key. Such a credential
 * carries no `store` either, so it is judged by the address it was pasted with: the same store if
 * that names the store the new key reads, or the address the new key was pasted with. Refusing
 * otherwise is what stops another store's key replacing it; disconnected, the next key makes a keyed
 * connection.
 *
 * A store that does not answer is a 503, nothing stored: unpinned, a later replacement could not be judged.
 */
export function prepareWooCommerceCandidate(
  options: WooCommerceConnectorOptions,
): (candidate: Record<string, string>, previous: Record<string, string> | undefined) => Promise<{ secret: Record<string, string> }> {
  return async (candidate, previous) => {
    const parsed = woocommerceSecret.safeParse(candidate);
    if (!parsed.success) {
      throw new WooCommerceKeyRefusal(`incomplete WooCommerce credential: ${parsed.error.issues.map((i) => i.path.join('.')).join(', ')}`, 422);
    }
    const api = new WooCommerceApi(candidateConnection(parsed.data, options), {
      sleep: options.sleep,
      maxRateLimitRetries: 0,
      allowLocalHttp: options.allowLocalHttp,
    });
    let store: string | null;
    try {
      store = storeRefOf(await api.storeInfo(), parsed.data, options);
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      if (err instanceof WooCommerceApiError && err.refused) throw new WooCommerceKeyRefusal(message, 422);
      if (err instanceof StoreUrlError) throw new WooCommerceKeyRefusal(message, 422);
      throw new WooCommerceKeyRefusal(`the store did not say which store it is, so nothing was stored; try again in a moment (${clip(message)})`, 503);
    }
    if (store === null) throw new WooCommerceKeyRefusal('the store did not name its own address, so nothing was stored', 422);
    if (previous !== undefined) {
      const asNew = 'a connection stays on one store, so disconnect it, then connect again with this key';
      const pinned = previous.store;
      const pasted = typeof previous.storeUrl === 'string' ? woocommerceStoreRef(previous.storeUrl) : null;
      const same = pinned !== undefined ? pinned === store : pasted !== null && (pasted === store || pasted === woocommerceStoreRef(parsed.data.storeUrl));
      if (!same) {
        throw new WooCommerceKeyRefusal(`this key reads the store at ${store}, and this connection is for ${pinned ?? pasted ?? 'another store'}; ${asNew}`, 422);
      }
    }
    return { secret: { storeUrl: parsed.data.storeUrl, consumerKey: parsed.data.consumerKey, consumerSecret: parsed.data.consumerSecret, store } };
  };
}

/** A key {@link prepareWooCommerceCandidate} will not store, with the status the relay answers. */
export class WooCommerceKeyRefusal extends Error {
  readonly status: 422 | 503;
  constructor(message: string, status: 422 | 503) {
    super(message);
    this.name = 'WooCommerceKeyRefusal';
    this.status = status;
  }
}

/** The stored credential, reduced: the store URL in full, the key and secret masked. */
export function woocommerceCredentialSummary(stored: Readonly<Record<string, unknown>>): ConnectionCredential {
  const secret = woocommerceSecret.parse(stored);
  return {
    fields: [
      { key: 'storeUrl', label: 'Store URL', value: clip(secret.storeUrl), masked: false },
      { key: 'consumerKey', label: 'Consumer key', value: maskSecret(secret.consumerKey), masked: true },
      { key: 'consumerSecret', label: 'Consumer secret', value: maskSecret(secret.consumerSecret), masked: true },
    ],
  };
}

const maskSecret = (value: string): string => (value.length < 8 ? '••••••••' : `••••••••${value.slice(-4)}`);

// -- write-back (#3136, "later slices" 1) ------------------------------------------------------------

/**
 * Set one variant's stock count at the store. The vertical emits it from one of its own operations;
 * {@link declareWooCommerceConnector} routes it to the platform, and {@link dispatchWooCommerceRequest}
 * writes it.
 */
export const WOOCOMMERCE_STOCK_SET_REQUESTED = 'woocommerce.stock-set-requested';
/** Mark one order completed at the store: WooCommerce's "fulfilled and complete". */
export const WOOCOMMERCE_ORDER_COMPLETE_REQUESTED = 'woocommerce.order-complete-requested';

/** The ids a landed `commerceChange` carries, which a request names its record by. */
const storeId = zod.string().regex(/^[1-9]\d{0,14}$/, "a store id is the id a landed record carried, e.g. '42'");

/**
 * The stock request's payload. `connectionId`, `productId` and `variantId` are the ones the
 * product's `commerceChange` carried, so a request names the store it came from and the variant by
 * the id the vertical keys on (the product's own for a product without variants).
 *
 * `quantity` is the count to SET, not a difference: a redelivered request writes the same number
 * again. The price is that a sale at the store between the vertical's read and this write is
 * overwritten; WooCommerce has no compare-and-set. A variant whose count is its product's
 * (`sharedWithProduct`) sets the product's count, which every one of its siblings reports. A count
 * the store did not track before is tracked from this write on.
 */
export const woocommerceStockSetRequested = zod.object({
  requestId: zod.string().min(1).max(200),
  connectionId: zod.string().min(1),
  productId: storeId,
  variantId: storeId,
  quantity: zod.number().int().min(-1_000_000_000).max(1_000_000_000),
});
export type WooCommerceStockSetRequested = zod.infer<typeof woocommerceStockSetRequested>;

/**
 * The order request's payload: the order's `connectionId` and `orderId`, as its `commerceChange`
 * carried them. An order already completed is not written again. A cancelled, refunded, failed,
 * trashed or draft order is refused rather than revived.
 */
export const woocommerceOrderCompleteRequested = zod.object({
  requestId: zod.string().min(1).max(200),
  connectionId: zod.string().min(1),
  orderId: storeId,
});
export type WooCommerceOrderCompleteRequested = zod.infer<typeof woocommerceOrderCompleteRequested>;

/** The statuses a completion refuses to move an order out of. */
const NOT_COMPLETABLE = new Set(['cancelled', 'refunded', 'failed', 'trash', 'checkout-draft']);

/** The write requests the platform routes to {@link dispatchWooCommerceRequest}; another event type is not handed to it. */
export const WOOCOMMERCE_DISPATCHED_EVENTS = [WOOCOMMERCE_STOCK_SET_REQUESTED, WOOCOMMERCE_ORDER_COMPLETE_REQUESTED] as const;

/**
 * The one verb of a vertical's host this declaration uses. Structural, so the connector names no
 * host type: a scope host's `registerConnector` is one.
 */
export interface WooCommerceRoutingHost {
  registerConnector(id: string, eventType: string, handler: () => Promise<never>, options?: ConnectorOptions): void;
}

/**
 * Register both write requests for ROUTING ONLY, on a host that never runs them: a hosted
 * vertical's scope, which holds no credential. The same pattern as `declareBolagsverketConnector`.
 */
export function declareWooCommerceConnector(host: WooCommerceRoutingHost, options: { retry?: ConnectorOptions } = {}): void {
  for (const type of WOOCOMMERCE_DISPATCHED_EVENTS) {
    host.registerConnector(
      type,
      type,
      async () => {
        throw new Error('woocommerce: this host registered the connector for routing only — the platform dispatches it');
      },
      { ...options.retry, provider: WOOCOMMERCE_PROVIDER },
    );
  }
}

const requestOf = (event: DomainEvent): WooCommerceStockSetRequested | WooCommerceOrderCompleteRequested =>
  event.type === WOOCOMMERCE_STOCK_SET_REQUESTED ? woocommerceStockSetRequested.parse(event.payload) : woocommerceOrderCompleteRequested.parse(event.payload);

/**
 * The connection a write request names, which the platform opens for it (#3219, #3201): the
 * `connectionId` of a record the asking scope was delivered. Read before anything else, so a request
 * that does not parse fails before a binding is read or a store is called.
 */
export function woocommerceRequestedConnection(event: DomainEvent): ConnectionId {
  return connectionIdSchema.parse(requestOf(event).connectionId);
}

/**
 * The dispatch half (#3136): write the request to the store, then land the record as it now stands
 * through the scope's binding (`ctx.land`), as an ordinary `commerceChange` upsert. So the vertical
 * reads the store's answer within seconds of asking, rather than at the next pass, and in the shape it
 * already parses. The next pass lands the same record again, which delivery already allows.
 *
 * **Which store** is the platform's to decide before this runs: the request names its connection
 * ({@link woocommerceRequestedConnection}), and the platform writes only through a connection BOUND
 * to the scope that asked, of that scope's tenant and app, and not a scope's own connection bound
 * elsewhere — a scope cannot write to a store it is not delivered from (a terminal refusal) — and
 * waits until the connection holds the landing key, since the write would otherwise happen and its
 * landing fail for good. That is also what makes a tenant's several stores (#3219) and a scope's own
 * shop (#3201) work.
 *
 * **Failures.** A rate limit or an outage is thrown plainly, and the drain retries; every write is
 * absolute, so a retry is safe. Terminal: a key without Write permission (WooCommerce's 401/403), a
 * record the store does not hold, a value the store refuses (400) and an order that cannot be completed.
 */
export async function dispatchWooCommerceRequest(ctx: ScopedConnectionContext, event: DomainEvent, options: WooCommerceCallOptions = {}): Promise<void> {
  if (!(WOOCOMMERCE_DISPATCHED_EVENTS as readonly string[]).includes(event.type)) return;
  const request = requestOf(event);
  const connectionId = ctx.connection.id;
  if (request.connectionId !== connectionId) {
    throw new ConnectorRefusal(`request ${request.requestId} names connection ${request.connectionId}, and this call is for ${connectionId}`);
  }
  const operation = ctx.scope.operation;
  if (operation === null) {
    throw new ConnectorRefusal(`request ${request.requestId}: connection ${connectionId} is not bound to scope ${ctx.scope.scopeId}, so it writes nothing for it`);
  }
  // No 429 waits inside a dispatch: the drain's own retry is the back-off.
  const api = new WooCommerceApi(connectionOf(ctx, options.timeoutMs ?? 30_000), { sleep: options.sleep, allowLocalHttp: options.allowLocalHttp, maxRateLimitRetries: 0 });
  const land = landingOf(ctx, operation);

  try {
    if ('quantity' in request) {
      const productId = Number(request.productId);
      const variantId = Number(request.variantId);
      if (variantId === productId) {
        await api.setProductStock(productId, request.quantity);
      } else {
        const variation = await api.variation(productId, variantId);
        if (variation === null) throw new ConnectorRefusal(`request ${request.requestId}: the store holds no variant ${variantId} of product ${productId}`);
        // A shared count is the product's: writing it on the variation would give that one a count of its own.
        if (variation.manage_stock === 'parent') await api.setProductStock(productId, request.quantity);
        else await api.setVariationStock(productId, variantId, request.quantity);
      }
      const raw = await api.record('products', productId);
      if (raw === null) throw new ConnectorRefusal(`request ${request.requestId}: the store holds no product ${productId}`);
      const row = wcProduct.parse(raw);
      const currency = storeCurrency((await api.storeInfo()).settings.currency);
      const variations = row.type === 'variable' ? await api.variations(row.id) : [];
      await land(productChange(connectionId, currency, row, variations));
    } else {
      const orderId = Number(request.orderId);
      const raw = await api.record('orders', orderId);
      if (raw === null) throw new ConnectorRefusal(`request ${request.requestId}: the store holds no order ${orderId}`);
      let row = wcOrder.parse(raw);
      if (NOT_COMPLETABLE.has(row.status)) {
        throw new ConnectorRefusal(`request ${request.requestId}: order ${orderId} is '${row.status}' at the store, and is not completed from there`);
      }
      if (row.status !== 'completed') row = wcOrder.parse(await api.setOrderStatus(orderId, 'completed'));
      await land(orderChange(connectionId, row));
    }
  } catch (err) {
    // A value or a record the store refuses is the request's fault, and fails it for good. A key
    // without Write permission is already a refusal (`WooCommerceApiError.refused`).
    if (err instanceof WooCommerceApiError && (err.status === 400 || (err.status === 404 && err.code?.endsWith('_invalid_id')))) {
      throw new ConnectorRefusal(`request ${request.requestId}: ${err.message}`);
    }
    throw err;
  }
}
export { woocommerceCredentialHosts } from './credential-hosts.js';

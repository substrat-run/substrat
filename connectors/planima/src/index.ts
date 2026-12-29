import { z } from 'zod';
import {
  connectionActivity,
  instant,
  type ConnectionActivity,
  type ConnectionCredential,
  type ConnectionProbe,
} from '@substrat-run/contracts';
import type { ConnectionContext, FetchLike } from '@substrat-run/kernel';
import { deadlineFetch } from '@substrat-run/kernel';
import { PlanimaApi, PlanimaApiError, PLANIMA_API_BASE, planimaSecret, type PlanimaApiConnection, type PlanimaFacility } from './api.js';
import type { PlanimaBindingDoor, PlanimaCallBinding, PlanimaSweepContext } from './connection.js';
import { BINDING_PREFIX, bindingKey } from './binding.js';
import {
  actionFactIn,
  buildingFact,
  componentFact,
  facilityFact,
  planimaActionFact,
  planimaBuildingFact,
  planimaComponentFact,
  planimaFacilityFact,
} from './plan.js';
import { WALK_PREFIX, isPassSpent, PlanimaPassSpent, walkIn, walkKey, walkedAt, type FacilityRead, type PlanimaWalk } from './walk.js';

// Web-standard everywhere this runs (Node, Workers); declared locally so the
// connector pulls in no platform typings, exactly as `connector-fortnox` does.
declare const AbortSignal: { timeout(ms: number): unknown };
declare const crypto: { subtle: { digest(algorithm: string, data: Uint8Array): Promise<ArrayBuffer> } };
declare const TextEncoder: new () => { encode(input: string): Uint8Array };

export {
  PlanimaApi,
  PlanimaApiError,
  PLANIMA_API_BASE,
  PLANIMA_ACCEPT,
  PLANIMA_MAX_PAGE,
  PLANIMA_ACTION_STATUSES,
  planimaSecret,
  type PlanimaAction,
  type PlanimaApiConnection,
  type PlanimaApiOptions,
  type PlanimaBuilding,
  type PlanimaComponent,
  type PlanimaFacility,
  type PlanimaOrganization,
  type PlanimaSecret,
} from './api.js';
export {
  decimalOf,
  planimaActionFact,
  planimaBuildingFact,
  planimaComponentFact,
  planimaDecimal,
  planimaFacilityFact,
  type PlanimaActionFact,
  type PlanimaBuildingFact,
  type PlanimaComponentFact,
  type PlanimaFacilityFact,
} from './plan.js';
export { PlanimaMock, type PlanimaMockOptions } from './mock.js';
export type { PlanimaBindingDoor, PlanimaCallBinding, PlanimaSweepContext } from './connection.js';
export {
  runPlanimaCall,
  planimaCallConfig,
  planimaSyncOfPages,
  PLANIMA_RATE_WINDOW_KEY,
  PLANIMA_SCRIPT_ROLES,
  type PlanimaCallAnswer,
  type PlanimaCallDeps,
  type PlanimaConnectionSweepResult,
} from './call.js';

/**
 * The Planima connector — the INBOUND half of maintenance-plan integration.
 *
 * [Planima](https://planima.se/) is a Swedish web application for planned facility
 * maintenance (sv. *underhållsplan*). A plan is a tree — organization → facility →
 * building → component — with **actions** hanging off it: dated, priced, categorized
 * work a property owner intends to do in a given year.
 *
 * ## Poll-only, and that is a design fact rather than an omission
 *
 * Like `connector-fortnox` and unlike `connector-scrive`, this connector registers no
 * event handler at all, because nothing inside a scope initiates the work. A vertical
 * does not *ask* for next year's maintenance plan the way it asks for a signature; the
 * plan changes in Planima — a surveyor walks a roof and moves an action from 2031 to
 * 2027 — and the platform finds out by looking.
 *
 * So there is no `registerPlanimaConnector`. {@link sweepPlanimaPlan} is the whole
 * trigger surface, and a deployment binds it into the platform sweeper exactly as it
 * binds Fortnox's.
 *
 * ## Read-only, and the credential is why
 *
 * Planima's API can create and update organizations, facilities, buildings and
 * components. This connector uses none of it. A Planima token carries the full access
 * of the user who minted it — there are no scopes to narrow — so the narrowing that
 * matters is operational: hand this connector a **read-only user's token** and the
 * blast radius of a leaked credential is a maintenance plan someone could already see.
 * A write path would forfeit that, and no vertical has asked for one; when one does,
 * it belongs behind an event and a dispatch, in the shape `connector-scrive` already
 * has.
 *
 * ## Where the data lands, and why the connector does not decide
 *
 * A sweep has no delivered event, so it has neither a scope to write to nor authority
 * to write with. That is declared **once**, explicitly, by {@link bindPlanimaScope}:
 * which scope, which operation to land the plan through, and which permission that
 * operation checks.
 *
 * The operation is the *consumer's*, and that is deliberate. What comes out of Planima
 * is neutral fact — a component, a year, a price, a status string. What a business
 * *means* by them (which status counts as committed spend, which category rolls into
 * which budget line, whether a deferred action still books) is vocabulary, and
 * vocabulary is the vertical's layer.
 */

/**
 * The standing grants this connector requires — deliberately EMPTY, with a mechanism
 * in place of a declaration.
 *
 * The reasoning is `FORTNOX_CONNECTION_GRANTS`'s, and it applies here for the same
 * reason: the permission this connector needs is whatever the *consumer's* landing
 * operation checks, which differs per vertical and is unknown at this package's build
 * time. So the check moves from build time to bind time — {@link bindPlanimaScope}
 * verifies the connection actually holds the named permission in the named scope and
 * **refuses the binding otherwise**, naming what is missing. A sweep can therefore
 * never be configured into a state where it fetches a whole maintenance plan and
 * cannot write it down.
 */
export const PLANIMA_CONNECTION_GRANTS = [] as const;

/** The connector-state key prefix every binding lives under — what the sweep enumerates. */

/**
 * The currency a Planima plan's prices are in — a DECLARED fact, because the API does
 * not carry one.
 *
 * Planima sends `unit_price: 1200` and nothing else: no currency field on the action,
 * the facility, the organization or the account. The product is Swedish and its prices
 * are kronor, so `SEK` is the right default — but it is a default this connector chose,
 * not a value it read, and Substrat money is a `{ amount, currency }` pair that cannot
 * be built without one. Naming it on the binding is what keeps that choice visible and
 * overridable instead of hard-coded three files down.
 */
export const PLANIMA_DEFAULT_CURRENCY = 'SEK';

/**
 * How many years past the current one a sweep reads when a binding names no window.
 *
 * A Swedish maintenance plan is conventionally drawn 30 years out, and almost nothing
 * consumes all of it: the far years are placeholders that move every time a surveyor
 * revisits. Ten years is the horizon a budget actually uses, and — because the window
 * is part of the sync's identity — a shorter one also means the far-future churn does
 * not make every sweep look like a change.
 */
export const PLANIMA_DEFAULT_HORIZON_YEARS = 10;

/** How many action rows ride one `invoke`. */
const PAGE_SIZE = 500;

/**
 * How long one sweep call reads before it stops and leaves the rest to the next pass: 8 minutes.
 * The platform ends a connection's sweep at 10 (`CONNECTOR_SWEEP_MAX_MS`) by refusing its next request,
 * so this stops short of it, with room for a rate limit being sat out. About 480 requests, or 160
 * facilities.
 */
export const PLANIMA_PASS_MS = 8 * 60_000;

/**
 * What the connector remembers about one scope it syncs into.
 *
 * Directory-side (`putConnectorState`) for the same reason Fortnox's binding is: this
 * is a connector's own bookkeeping, it must survive across sweeps, and it must be
 * readable without entering a scope.
 */
export interface PlanimaBinding {
  scopeId: string;
  tenantId: string;
  /** The scope's vertical — half the key that reopens the connection to poll. */
  vertical: string;
  /**
   * The operation the plan is landed through, e.g. `'maintenance/record-plan'`.
   *
   * Named by whoever binds, never defaulted. A default here would be a name this
   * package invented for an operation it does not implement — so the first deployment
   * to get it wrong would find out at sweep time, from an `unknown operation` error
   * three layers down, rather than at bind time from this function.
   */
  operation: string;
  /**
   * The permission `operation` checks, which the connection must hold on `scopeId`.
   *
   * Recorded so the sweep can re-verify cheaply and so an operator can read the whole
   * authority of this binding without opening the vertical's source.
   */
  permission: string;
  /**
   * WHICH Planima organization this scope syncs, or `null` for every one the token can
   * see.
   *
   * A token belongs to a Planima customer account, and an account may hold several
   * organizations — a municipality with one per administration, say. `null` is the
   * right default for the common case of one organization per account, and naming an id
   * is what keeps two scopes on one token from each landing the other's buildings.
   */
  organizationId: number | null;
  /** The currency the plan's prices are read as — see {@link PLANIMA_DEFAULT_CURRENCY}. */
  currency: string;
  /**
   * A FIXED year window, or `null` to read a rolling one from `horizonYears`.
   *
   * Fixed is for a back-fill or a frozen budget year; rolling is what a standing sync
   * wants, because "the next ten years" should still mean that in January.
   */
  window: { fromYear: number; toYear: number } | null;
  /** Years past the current one, when `window` is `null`. */
  horizonYears: number;
  boundAt: string;
  /** Set after the first successful sync — the cursor that makes a re-sync cheap. */
  lastSync?: {
    syncedAt: string;
    /**
     * SHA-256 of the assembled plan AND the window it was read through. Unchanged ⇒
     * the sync is skipped without landing.
     *
     * The window is in here for the reason Fortnox's is: what lands is the plan
     * *filtered to* the window, so the same rows read through a different window are a
     * different result, and hashing the rows alone would make an explicit back-fill
     * over an already-synced organization a silent no-op. It matters more here than
     * there, because this window MOVES on its own — a rolling horizon crosses a new
     * year every January, and without the window in the hash that year's actions would
     * not land until something else about the plan happened to change.
     */
    contentHash: string;
    facilities: number;
    actions: number;
  };
}

/**
 * One page of a maintenance plan, as it crosses into a scope.
 *
 * Parsed with this schema on the way OUT, before every `invoke`. The engine-seam rule
 * (`returns()`) exists because a value crossing a version boundary must be pinned to a
 * published shape rather than to whatever the code currently produces, and a connector
 * seam is the same boundary with a network in the middle: a vertical compiled against
 * one version of this package and running against another must get a throw, never a
 * silently-reshaped plan on a screen.
 *
 * ## The paging shape, and how a consumer reads it
 *
 * Pages are global across one sync and each page names exactly one facility. A
 * facility's buildings and components ride its **first** page only (`facilityHead`) —
 * they are the same on every page of that facility, and repeating a component list
 * across ten pages of actions is bytes through a clone pipe for nothing. So a consumer
 * upserts on `facilityHead`, appends actions on every page, and commits or swaps when
 * `final` arrives.
 */
export const planimaPlanPage = z.object({
  /**
   * Identifies this sync RUN, and stands for ONE content: a page redelivered under it carries
   * the same rows, and no later sync uses it again, so a consumer that skips a (syncId, page) it
   * holds or a sync it already swapped in is never wrong, and a redelivered page cannot double a
   * cost. A plan read and landed in one pass is sent under its content hash, so two syncs of it
   * share one id. A plan landed over several passes is sent under an id of that landing's own,
   * because its facilities are read again as they land and may have been edited since page 0.
   */
  syncId: z.string().min(1),
  connectionId: z.string().min(1),
  /** The organization the facility belongs to, when Planima nested one on it. */
  organization: z.object({ id: z.number().int(), name: z.string() }).nullable(),
  /**
   * The facility this page carries — or `null` on a CLEAR page.
   *
   * A sync that finds no facilities at all still has something to say, and saying
   * nothing is the one answer that corrupts a consumer: it commits or swaps on `final`,
   * so a pass that lands zero pages leaves last month's facilities and actions in place
   * for ever, while the cursor records the empty plan as synced and no later sweep
   * repairs it. So an empty plan lands exactly one page — `facility: null`,
   * `actions: []`, `final: true` — which reads as "this plan is now empty" rather than
   * as silence.
   */
  facility: planimaFacilityFact.nullable(),
  /** The year range the actions on this page were read through — inclusive both ends. */
  window: z.object({ fromYear: z.number().int(), toYear: z.number().int() }),
  /** The currency every `Money` on this page is denominated in; declared, not read — see the binding. */
  currency: z.string(),
  page: z.number().int().nonnegative(),
  pageCount: z.number().int().positive(),
  /** True on the last page of the whole sync — the signal a consumer commits or swaps on. */
  final: z.boolean(),
  /** True on this facility's FIRST page, where its buildings and components ride. */
  facilityHead: z.boolean(),
  buildings: z.array(planimaBuildingFact).default([]),
  components: z.array(planimaComponentFact).default([]),
  actions: z.array(planimaActionFact),
});
export type PlanimaPlanPage = z.infer<typeof planimaPlanPage>;

export interface PlanimaConnectorOptions {
  fetch: FetchLike;
  apiBase?: string;
  timeoutMs?: number;
  /** Injected so a test can assert elapsed time without sleeping. */
  now?: () => number;
  /** Injected for the same reason — the rate-limit throttle waits through this. */
  sleep?: (ms: number) => Promise<void>;
  /**
   * A sliding rate-limit window shared by every client built during one sweep.
   *
   * `sweepPlanimaPlan` creates one and threads it through, because Planima meters per
   * TOKEN: without it, each bound scope's client starts with an empty window and the
   * second scope's requests pile on top of the first's.
   */
  rateWindow?: number[];
  /** How long one sweep call reads before it stops. Default {@link PLANIMA_PASS_MS}. */
  passMs?: number;
}

/**
 * What a read of a stored connection takes beside it: the deployment's configuration and the
 * test clocks. Its `fetch` is the connection's own, which the platform records (#3377).
 */
export type PlanimaReadOptions = Omit<PlanimaConnectorOptions, 'fetch'>;

/**
 * Declare that a connection should sync one scope — the one-time setup a poll-only
 * connector needs in place of a dispatch.
 *
 * **Refuses a binding whose grant is missing**, except for the automatic landing pass
 * after it has validated the declaration and before it writes that grant. The alternative —
 * write the binding, discover at sweep time that the connection cannot invoke the operation —
 * fails in the worst possible place: after a whole maintenance plan has been fetched against a
 * 10-request-per-10-seconds budget, in a background timer nobody is watching. Here it
 * fails in the operator's hands, naming the permission to grant.
 *
 * Handed one connection's binding door (#3377): its state, and a check of its own grants.
 */
export async function bindPlanimaScope(
  door: PlanimaBindingDoor,
  input: {
    tenantId: string;
    scopeId: string;
    vertical: string;
    operation: string;
    permission: string;
    organizationId?: number | null;
    currency?: string;
    window?: { fromYear: number; toYear: number } | null;
    horizonYears?: number;
    /** Internal automatic-pass path: the declaration was checked and its grant follows this write. */
    grantPreflighted?: boolean;
    now?: () => number;
  },
): Promise<PlanimaBinding> {
  if (input.window && input.window.toYear < input.window.fromYear) {
    throw new Error(
      `window ${input.window.fromYear}..${input.window.toYear} ends before it starts — ` +
        `Planima would return nothing and the sync would look like an empty plan`,
    );
  }
  const horizonYears = input.horizonYears ?? PLANIMA_DEFAULT_HORIZON_YEARS;
  if (!Number.isInteger(horizonYears) || horizonYears < 0) {
    throw new Error(`horizonYears must be a non-negative integer, got ${String(input.horizonYears)}`);
  }

  // The same projection the permission checker reads, so a binding is verified against the
  // tuples that will actually gate the invoke — not against a directory row that may not
  // have reached the scope yet.
  const held =
    input.grantPreflighted ||
    (await door.holds({ tenantId: input.tenantId, scopeId: input.scopeId, permission: input.permission }));
  if (!held) {
    throw new Error(
      `this connection does not hold '${input.permission}' on scope ${input.scopeId} — ` +
        `a sweep would fetch the maintenance plan and then fail to land it. Grant it first ` +
        `(grantToConnection), then bind.`,
    );
  }

  const binding: PlanimaBinding = {
    scopeId: input.scopeId,
    tenantId: input.tenantId,
    vertical: input.vertical,
    operation: input.operation,
    permission: input.permission,
    organizationId: input.organizationId ?? null,
    currency: input.currency ?? PLANIMA_DEFAULT_CURRENCY,
    window: input.window ?? null,
    horizonYears,
    boundAt: new Date(input.now?.() ?? Date.now()).toISOString(),
  };
  await door.state.put(bindingKey(input.scopeId), binding);
  return binding;
}

/** Every scope this connection syncs into, read from the connection's own state. */
export async function listPlanimaBindings(state: ConnectionContext['state']): Promise<PlanimaBinding[]> {
  const rows = await state.list(BINDING_PREFIX);
  // Tombstones filtered, exactly as the sweep and the activity projection do.
  // `unbindPlanimaScope` writes `null` under the same key, and casting that to
  // `PlanimaBinding` hands a caller a typed value that throws on the first property
  // read — a lie the type system cannot catch.
  return rows
    .filter((r) => r.value !== null && typeof r.value === 'object')
    .map((r) => r.value as PlanimaBinding);
}

/**
 * The options a Planima binding reads through, as a `sweep-connection` call carries them on the
 * contract's binding (#3377): which organization, the currency, and the window or horizon.
 */
export const planimaBindingOptions = z
  .object({
    organizationId: z.number().int().positive().nullable(),
    currency: z.string().min(1),
    window: z.object({ fromYear: z.number().int(), toYear: z.number().int() }).strict().nullable(),
    horizonYears: z.number().int().min(0),
  })
  .strict();
export type PlanimaBindingOptions = z.infer<typeof planimaBindingOptions>;

/**
 * Every scope this connection syncs into, as a `sweep-connection` call carries it (#3377): the
 * contract's binding (where it lands, and its options), where its connection lives, and the state the
 * call carries for it: the binding's own row, its cursor included, and how far a read of its plan that
 * did not fit one pass has come. The platform reads these
 * through the connector rather than knowing Planima's keys; tombstones are left out, as everywhere.
 */
export async function planimaConnectionBindings(state: ConnectionContext['state']): Promise<PlanimaCallBinding[]> {
  const bindings = await listPlanimaBindings(state);
  const walks = new Map(bindings.length === 0 ? [] : (await state.list(WALK_PREFIX)).map((r) => [r.key, r.value]));
  return bindings.map((b) => {
    const options: PlanimaBindingOptions = { organizationId: b.organizationId, currency: b.currency, window: b.window, horizonYears: b.horizonYears };
    return {
      binding: { scopeId: b.scopeId, operation: b.operation, permission: b.permission, options, declared: options, boundAt: b.boundAt },
      at: { tenantId: b.tenantId, vertical: b.vertical },
      state: [
        { key: bindingKey(b.scopeId), value: b },
        ...(walks.get(walkKey(b.scopeId)) ? [{ key: walkKey(b.scopeId), value: walks.get(walkKey(b.scopeId)) }] : []),
      ],
    };
  });
}

/** A binding's cursor, as its row in the connection's state holds it. */
const planimaLastSync = z
  .object({ syncedAt: z.string(), contentHash: z.string().min(1), facilities: z.number().int().nonnegative(), actions: z.number().int().nonnegative() })
  .strict();

/**
 * One binding as a `sweep-connection` call carries it, read back into Planima's own record: the
 * contract's binding for where it lands and how it reads, the connection for its tenant and
 * vertical, and the cursor (`lastSync`) from the row the call's state carries at its key. A cursor
 * that does not read as one is dropped, so that scope's plan is read and landed again.
 */
export function planimaBindingFromCall(
  connection: { tenantId: string; vertical: string },
  binding: { scopeId: string; operation: string; permission: string; boundAt: string },
  options: PlanimaBindingOptions,
  row: unknown,
): PlanimaBinding {
  const lastSync = row !== null && typeof row === 'object' ? (row as { lastSync?: unknown }).lastSync : undefined;
  const cursor = planimaLastSync.safeParse(lastSync);
  return {
    scopeId: binding.scopeId,
    tenantId: connection.tenantId,
    vertical: connection.vertical,
    operation: binding.operation,
    permission: binding.permission,
    ...options,
    boundAt: binding.boundAt,
    ...(cursor.success ? { lastSync: cursor.data } : {}),
  };
}

/**
 * Stop syncing one scope. The binding row is replaced with a tombstone rather than
 * removed, because `putConnectorState` is the only verb this surface has — and an
 * unbound scope that a later sweep silently re-adopts would be worse than a visible
 * dead row.
 */
export async function unbindPlanimaScope(state: ConnectionContext['state'], scopeId: string): Promise<void> {
  await state.put(bindingKey(scopeId), null);
  if (await state.get(walkKey(scopeId))) await state.put(walkKey(scopeId), null);
}

/** What one scope's sync did. */
export interface PlanimaSyncResult {
  scopeId: string;
  /** False when the plan was identical to the last sync — nothing was landed. */
  changed: boolean;
  syncId: string;
  window: { fromYear: number; toYear: number };
  facilities: number;
  actions: number;
  pages: number;
}

const sha256Hex = async (text: string): Promise<string> => {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('');
};

/** One facility's whole slice of the plan, assembled before anything is hashed or landed. */
interface FacilityPlan {
  facility: ReturnType<typeof facilityFact>;
  organization: { id: number; name: string } | null;
  buildings: ReturnType<typeof buildingFact>[];
  components: ReturnType<typeof componentFact>[];
  actions: ReturnType<typeof actionFactIn>[];
}

/** The window a binding reads through, resolved against the clock for a rolling one. */
export function windowFor(binding: PlanimaBinding, nowMs: number): { fromYear: number; toYear: number } {
  if (binding.window) return binding.window;
  const fromYear = new Date(nowMs).getUTCFullYear();
  return { fromYear, toYear: fromYear + binding.horizonYears };
}

/**
 * What one scope's read answers (#3376's shape): the pages to land through the binding's operation,
 * in order, and the connection state to write once every one of them landed. An unchanged plan answers
 * no pages.
 */
export interface PlanimaScopeRead {
  sync: PlanimaSyncResult;
  land: PlanimaPlanPage[];
  /**
   * Connection-state writes applied only after all of `land` landed: this scope's cursor, or, for a
   * read that stopped, how far it came.
   */
  state: Record<string, unknown>;
  /**
   * Connection-state writes applied BEFORE any of `land` lands, whether or not it then does: what a
   * landing of several passes is about to send, so a landing that fails is never re-sent other rows.
   */
  before?: Record<string, unknown>;
  /** The read stopped before the plan had landed whole; the next pass goes on from `state`. */
  unfinished?: PlanimaUnfinishedRead;
  /** The failure that stopped it, when that is what did. What was read before it is kept in `state`. */
  error?: unknown;
}

/** How far a plan that does not fit one pass has come. */
export interface PlanimaUnfinishedRead {
  scopeId: string;
  /** Facilities the token sees, how many of them are read, and how many of those landed. */
  facilities: number;
  read: number;
  landed: number;
}

/** One pass's share of a read, for a caller that keeps what a stopped read answers. */
export interface PlanimaPass {
  /** The binding's progress row, as the last pass left it (`planima:walk:<scopeId>`). */
  row: unknown;
  /** Whether the pass's share is used up. Asked between requests, once one facility was read. */
  spent(): boolean;
  /** The most pages one answer may land. Absent, any number. */
  maxPages?: number;
}

/**
 * Read ONE bound scope's plan and answer what lands: hash it, and page it in the shape the binding's
 * operation takes. It lands nothing itself (#3377): the platform invokes each page in the scope as
 * the connection (#97), and writes the cursor only after the last page landed.
 *
 * Idempotent and cheap to re-land on a no-op. The whole plan is hashed before any page is
 * answered, and an unchanged hash answers `changed: false` with no pages — which matters because a
 * sweep runs on a timer and most passes find a plan nobody has touched.
 *
 * Note what that does NOT save: the provider reads still happen, because Planima offers
 * no collection-level `updated_at` or ETag to ask "has anything changed" cheaply. The
 * skip saves the writes and the events, not the round trips. Being straight about that
 * is what makes the sweep interval a real decision — every read of a plan costs
 * `1 + 3 × facilities` requests against a 10-per-10-second budget.
 *
 * With `pass`, a read that uses up its share stops between two facilities and answers how far it came
 * (`walk.ts` says how it goes on). The pages it answers are always the next ones of ONE sync, in order:
 * the same `syncId` and `pageCount` as the passes before, and `final` only on the last. A landing under
 * way finishes over the facilities it started with: one changed since it was fingerprinted lands as it
 * is now, one added waits for the next sync, and the cursor is the hash of what landed, so the next sync
 * starts from the plan as it then is. Only a facility it holds that has gone, or that no longer fits the
 * pages it announced, ends that sync unfinished, and another starts.
 * Without `pass`, the read is whole or it throws.
 *
 * `ctx` is the connection the platform opened for this sweep: the binding's own connection, or
 * nothing. The platform refuses to open any other (the credential that reads and the identity that
 * writes must be the same connection), so this never reads one company's plan with another's token.
 */
export async function readPlanimaScope(
  ctx: Pick<ConnectionContext, 'connection' | 'secret' | 'fetch'>,
  binding: PlanimaBinding,
  options: PlanimaReadOptions & { window?: { fromYear: number; toYear: number }; pass?: PlanimaPass },
): Promise<PlanimaScopeRead> {
  const { pass } = options;
  /** Facilities read by THIS call. A pass always reads one, however long it takes, so every pass gets further. */
  const held = new Map<number, FacilityPlan>();
  const spent = () => held.size > 0 && (pass?.spent() ?? false);
  const api = new PlanimaApi(
    { secret: ctx.secret, fetch: ctx.fetch },
    {
      apiBase: options.apiBase,
      now: options.now,
      sleep: options.sleep,
      rateWindow: options.rateWindow,
      spent,
    },
  );

  const nowMs = options.now?.() ?? Date.now();
  const window = options.window ?? windowFor(binding, nowMs);
  const currency = binding.currency || PLANIMA_DEFAULT_CURRENCY;
  const { organizationId, boundAt } = binding;

  const facilities = await api.facilities(organizationId ?? undefined);
  // Sorted by id before anything else touches them. Planima documents no ordering, so
  // two sweeps could legitimately return the same facilities in a different order — and
  // an unsorted hash would then read as a changed plan and re-land the whole thing.
  // The same reasoning applies to every list below.
  facilities.sort((a, b) => a.id - b.id);

  // What earlier passes read, when they read it through what this one reads through.
  const row = pass ? walkIn(pass.row) : null;
  const same = row !== null && row.boundAt === boundAt && row.currency === currency && row.organizationId === organizationId &&
    row.window.fromYear === window.fromYear && row.window.toYear === window.toYear;
  const read = new Map<number, FacilityRead>();
  /**
   * The facilities this read lands, in id order. A landing in progress holds the ones it started
   * over (the keys of its row's `read`), so a facility added since waits for the next sync, and the
   * pages it announced on page 0 stay the pages it sends. Only a facility it holds that has gone
   * since starts it over: there is nothing left to land in its place.
   */
  let order: PlanimaFacility[] = facilities;
  /** The landing an earlier pass started and this one goes on with. */
  let resume: { syncId: string; next: number } | undefined;
  if (same) {
    const byId = new Map(facilities.map((f) => [f.id, f]));
    const started = row.landing ? Object.keys(row.read).map(Number) : [];
    if (row.landing && started.length > 0 && started.every((id) => byId.has(id))) {
      order = started.sort((a, b) => a - b).map((id) => byId.get(id)!);
      resume = row.landing;
    }
    for (const f of order) {
      const before = row.read[String(f.id)];
      if (before) read.set(f.id, before);
    }
  }

  const readFacility = async (facility: PlanimaFacility): Promise<{ plan: FacilityPlan; entry: FacilityRead }> => {
    // Sequential, not `Promise.all`: the client's rate-limit window is a per-instance
    // list, so three concurrent requests would each see an empty window and fire at
    // once. Against a 10-per-10-second budget that is how a sweep of a handful of
    // facilities starts eating 429s.
    const buildings = await api.buildings(facility.id);
    const components = await api.components(facility.id);
    const actions = await api.actions(facility.id, window);
    buildings.sort((a, b) => a.id - b.id);
    components.sort((a, b) => a.id - b.id);
    actions.sort((a, b) => a.id - b.id);
    const plan: FacilityPlan = {
      facility: facilityFact(facility),
      organization: facility.organization
        ? { id: facility.organization.id, name: facility.organization.name }
        : null,
      buildings: buildings.map(buildingFact),
      components: components.map(componentFact),
      actions: actions.map((a) => actionFactIn(a, facility.id, currency)),
    };
    const entry: FacilityRead = [
      // Half a SHA-256: the row carries one per facility, and 128 bits tell two states of one facility apart.
      (await sha256Hex(JSON.stringify(plan))).slice(0, 32),
      Math.max(1, Math.ceil(plan.actions.length / PAGE_SIZE)),
      plan.actions.length,
    ];
    held.set(facility.id, plan);
    read.set(facility.id, entry);
    return { plan, entry };
  };

  const connectionId = ctx.connection.id;
  const land: PlanimaPlanPage[] = [];
  let landing: { syncId: string; next: number; sent?: number } | undefined;
  /** The facility this pass's landing started at: what the passes before it confirmed landed. */
  let from = 0;
  /** The identity an abandoned landing had, so the next one is told apart from it. */
  let abandoned: string | null = null;

  const syncOf = (syncId: string, changed: boolean, pages: number): PlanimaSyncResult => ({
    scopeId: binding.scopeId,
    changed,
    syncId,
    window,
    facilities: order.length,
    actions: order.reduce((n, f) => n + (read.get(f.id)?.[2] ?? 0), 0),
    pages,
  });
  // The WINDOW and the CURRENCY are part of the sync's identity, not just the rows.
  //
  // The window because what lands is the plan filtered to it (Fortnox's lesson, and
  // sharper here because a rolling window moves by itself every January). The currency
  // because it is a declared value rather than a read one: re-binding a scope from SEK
  // to EUR changes every `Money` that lands while leaving every provider row identical,
  // and a hash over the rows alone would call that no change at all.
  const contentHash = () =>
    sha256Hex(JSON.stringify({ window, currency, organizationId, facilities: order.map((f) => [f.id, read.get(f.id)![0]]) }));
  // A binding whose plan has always fit one pass has no progress row, and is written none.
  const walked = pass?.row === null || pass?.row === undefined ? {} : { [walkKey(binding.scopeId)]: { at: new Date(nowMs).toISOString() } };
  const progressOf = (at: { syncId: string; next: number; sent?: number } | undefined): PlanimaWalk => ({
    boundAt,
    window,
    currency,
    organizationId,
    at: new Date(nowMs).toISOString(),
    facilities: order.length,
    read: Object.fromEntries([...read].map(([id, [hash, pages, actions]]) => [String(id), [hash, pages, actions]])),
    ...(at ? { landing: at } : {}),
  });
  /**
   * Written BEFORE this answer's pages land (the platform writes a call's own state first): which
   * facilities they carry under this identity, and the fingerprint of each as sent. If the landing
   * then fails, the next pass knows what the consumer may already hold, and re-sends exactly that
   * or not at all. Only a landing of its own identity has one; a content-hash identity is pinned to
   * its fingerprints whole.
   */
  const before = (): Record<string, unknown> | undefined =>
    landing?.sent === undefined || land.length === 0
      ? undefined
      : { [walkKey(binding.scopeId)]: progressOf({ syncId: landing.syncId, next: from, sent: Math.max(landing.sent, landing.next) }) };

  try {
    for (;;) {
      for (const f of order) {
        if (read.has(f.id)) continue;
        if (spent()) throw new PlanimaPassSpent();
        await readFacility(f);
      }

      // Every page of every facility, counted BEFORE the first is built, because `pageCount`
      // and `final` are on page 0 and a consumer swapping a plan atomically needs to know
      // from the first page how many are coming.
      //
      // Floored at one: a plan with no facilities still lands a single CLEAR page. Landing
      // nothing would leave a consumer holding the previous sync's rows for ever, because
      // it swaps on `final` and no `final` would ever arrive — while the cursor below
      // recorded the empty plan as synced, so no later sweep would repair it either.
      const pageCount = Math.max(1, order.reduce((n, f) => n + read.get(f.id)![1], 0));

      if (resume) {
        // A landing already under way keeps its identity: its page 0 is out with this `syncId`.
        // A row the previous version wrote has no `sent`, and its identity is a content hash:
        // every facility it lands is held to its fingerprint.
        landing = { ...resume };
        from = resume.next;
      } else {
        const hash = await contentHash();
        if (binding.lastSync?.contentHash === hash) return { sync: syncOf(hash, false, 0), land: [], state: walked };
        // ONE `syncId` stands for ONE content, always. A plan this pass read whole lands under its
        // content hash, from what it read, so a redelivery of it is the same plan under the same
        // id. A landing that spans passes cannot know its content when page 0 goes out, because a
        // facility is read again when its turn comes and lands as it is then. So it takes an
        // identity of its own, never a later sync's: the hash it started from, when it started,
        // and the identity before it.
        const whole = order.every((f) => held.has(f.id)) && (pass?.maxPages === undefined || pageCount <= pass.maxPages);
        const identity: string = whole
          ? hash
          : await sha256Hex(JSON.stringify({ landing: hash, at: new Date(nowMs).toISOString(), after: abandoned ?? binding.lastSync?.contentHash ?? null }));
        landing = whole ? { syncId: identity, next: 0 } : { syncId: identity, next: 0, sent: 0 };
        from = 0;
      }
      const syncId: string = landing.syncId;

      if (order.length === 0) {
        // "This plan is now empty", said explicitly. Every facility deleted, an
        // organization filter that matches nothing, a token whose access was narrowed —
        // all of them arrive here, and all of them are a fact the consumer needs.
        land.push(
          planimaPlanPage.parse({
            syncId,
            connectionId,
            organization: null,
            facility: null,
            window,
            currency,
            page: 0,
            pageCount: 1,
            final: true,
            facilityHead: false,
            buildings: [],
            components: [],
            actions: [],
          }),
        );
      }

      let page = order.slice(0, landing.next).reduce((n, f) => n + read.get(f.id)![1], 0);
      let abandon = false;
      for (; landing.next < order.length; landing.next += 1) {
        const facility = order[landing.next]!;
        const [fingerprint, facilityPages] = read.get(facility.id)!;
        if (pass?.maxPages !== undefined && land.length > 0 && land.length + facilityPages > pass.maxPages) throw new PlanimaPassSpent();
        let plan = held.get(facility.id);
        if (!plan) {
          if (spent()) throw new PlanimaPassSpent();
          // Read again, because the row holds a fingerprint and never the rows.
          const again = await readFacility(facility);
          // Pinned: a content-hash identity, or a facility an earlier answer of this landing carried,
          // which the consumer may hold already. It is sent again as it was, or not under this id.
          // Any other lands as it is now, whole: an edit since it was fingerprinted rides this
          // landing rather than starting it over, and `read` now holds what landed.
          const pinned = landing.sent === undefined || landing.next < landing.sent;
          if (again.entry[1] !== facilityPages || (pinned && again.entry[0] !== fingerprint)) {
            abandon = true;
            break;
          }
          plan = again.plan;
        }
        for (let i = 0; i < facilityPages; i += 1) {
          land.push(
            planimaPlanPage.parse({
              syncId,
              connectionId,
              organization: plan.organization,
              facility: plan.facility,
              window,
              currency,
              page,
              pageCount,
              final: page === pageCount - 1,
              facilityHead: i === 0,
              buildings: i === 0 ? plan.buildings : [],
              components: i === 0 ? plan.components : [],
              actions: plan.actions.slice(i * PAGE_SIZE, (i + 1) * PAGE_SIZE),
            }),
          );
          page += 1;
        }
      }
      if (abandon) {
        // This identity cannot be finished without carrying two contents, so nothing more of it
        // lands and it never sends `final`. Another starts over every facility there is now,
        // under a new identity, from the fingerprints already held: none is read twice for it.
        abandoned = syncId;
        land.length = 0;
        landing = undefined;
        resume = undefined;
        order = facilities;
        continue;
      }

      const sync = syncOf(syncId, true, pageCount);
      const synced: PlanimaBinding = {
        ...binding,
        lastSync: {
          syncedAt: new Date(nowMs).toISOString(),
          // What landed, which differs from the plan's hash when the landing started if a facility
          // changed while it landed, and so the next sync lands only what changes after it.
          contentHash: await contentHash(),
          facilities: sync.facilities,
          actions: sync.actions,
        },
      };
      // Applied only AFTER every page landed, so a landing that fails leaves the cursor at the
      // previous hash, and the next sweep lands the same pages of the same sync again.
      const first = before();
      return { sync, land, state: { [bindingKey(binding.scopeId)]: synced, ...walked }, ...(first ? { before: first } : {}) };
    }
  } catch (error) {
    // A read nobody keeps the progress of, or one that got nowhere, is a failure as it always was.
    if (!pass || held.size === 0) throw error;
    const first = before();
    const progress = progressOf(landing && { ...landing, ...(landing.sent === undefined ? {} : { sent: Math.max(landing.sent, landing.next) }) });
    return {
      sync: syncOf(landing?.syncId ?? '', false, land.length),
      land,
      state: { [walkKey(binding.scopeId)]: progress },
      ...(first ? { before: first } : {}),
      unfinished: { scopeId: binding.scopeId, facilities: order.length, read: read.size, landed: landing?.next ?? 0 },
      ...(isPassSpent(error) ? {} : { error }),
    };
  }
}

/**
 * What one sweep of a connection answers (#3376's shape): per scope with something to land or a
 * progress to keep, the pages and the state that follows them; the scopes whose plan was unchanged;
 * the scopes whose read stopped with the pass, and the scopes whose read failed. `more` is true when a
 * plan is still to be read or landed: the next pass goes on with it.
 */
export interface PlanimaConnectionSweep {
  scopes: { scopeId: string; land: PlanimaPlanPage[]; state: Record<string, unknown>; sync: PlanimaSyncResult }[];
  unchanged: PlanimaSyncResult[];
  unfinished: PlanimaUnfinishedRead[];
  /** `whole` says nothing was read for the binding: the only failure the platform's sweep waits on. */
  failed: { scopeId: string; error: string; whole?: true }[];
  more: boolean;
  /**
   * When several bindings share the token: the progress row of each one this sweep read, as it was
   * carried, with only its `at` moved. Written BEFORE anything lands, so a binding whose landing is
   * refused has had its turn too. What it read and landed stays in the scope's own `state`, which
   * replaces this once its pages landed. Also, for any binding, what a landing of several passes is
   * about to send (`PlanimaScopeRead.before`).
   */
  attempted: Record<string, unknown>;
}

/** What one sweep pass over a connection did, once the platform landed its answer. */
export interface PlanimaSweepResult {
  found: number;
  synced: PlanimaSyncResult[];
  unchanged: number;
  /** Plans that did not fit the pass: read or landed in part, and gone on with by the next. */
  unfinished: PlanimaUnfinishedRead[];
  failed: { scopeId: string; error: string; whole?: true }[];
}

/**
 * Read Planima for every scope this connection is bound to, and answer what each should land —
 * the connector's half of a sweep (#3376, #3377). The platform calls it once per connection, with
 * every binding, and lands the answer; a timer calls the platform.
 *
 * ONE rate-limit window for the whole call. Every binding under this connection shares its token,
 * and Planima meters per token — so a per-scope window would let the second scope's first ten
 * requests land on top of the first scope's ten.
 *
 * Robust the way a poller must be: an unchanged plan answers nothing to land, and a failure reading
 * one scope is recorded and stepped over rather than sinking the call — one vertical's broken
 * organization filter must not stop another scope's plan syncing.
 *
 * Bounded: past `passMs` it stops, and a plan it did not finish answers how far it came
 * ({@link readPlanimaScope}). The binding that waited longest is read first, so one whose plan takes
 * several passes, or whose landing is refused every time, does not keep another from being read.
 */
export async function sweepPlanimaConnection(
  ctx: PlanimaSweepContext,
  options: PlanimaReadOptions & { window?: { fromYear: number; toYear: number } },
): Promise<PlanimaConnectionSweep> {
  const rateWindow = options.rateWindow ?? [];
  const spent = passClock(options);
  const row = (b: PlanimaBinding) => ctx.walks?.get(b.scopeId);
  const answer: PlanimaConnectionSweep = { scopes: [], unchanged: [], unfinished: [], failed: [], more: false, attempted: {} };
  const waitedLongest = [...ctx.bindings].sort((a, b) => (walkedAt(row(a)) < walkedAt(row(b)) ? -1 : walkedAt(row(a)) > walkedAt(row(b)) ? 1 : 0));
  for (const [i, binding] of waitedLongest.entries()) {
    if (i > 0 && spent()) {
      answer.more = true;
      break;
    }
    if (ctx.bindings.length > 1) {
      answer.attempted[walkKey(binding.scopeId)] = { ...walkIn(row(binding)), at: new Date(options.now?.() ?? Date.now()).toISOString() };
    }
    try {
      const read = await readPlanimaScope(ctx, binding, { ...options, rateWindow, pass: { row: row(binding), spent } });
      // Written before anything lands, so it holds whether or not the landing does.
      if (read.before) Object.assign(answer.attempted, read.before);
      if (read.sync.changed || Object.keys(read.state).length > 0) answer.scopes.push({ scopeId: binding.scopeId, land: read.land, state: read.state, sync: read.sync });
      if (read.unfinished) {
        answer.unfinished.push(read.unfinished);
        answer.more = true;
      } else if (!read.sync.changed) answer.unchanged.push(read.sync);
      if (read.error !== undefined) answer.failed.push({ scopeId: binding.scopeId, error: textOf(read.error) });
    } catch (err) {
      answer.failed.push({ scopeId: binding.scopeId, error: textOf(err), whole: true });
    }
  }
  return answer;
}

const textOf = (err: unknown): string => (err instanceof Error ? err.message : String(err));

/** Whether a sweep call that starts now has used up its share. */
export function passClock(options: Pick<PlanimaReadOptions, 'now' | 'passMs'>): () => boolean {
  const now = options.now ?? Date.now;
  const until = now() + (options.passMs ?? PLANIMA_PASS_MS);
  return () => now() >= until;
}

/**
 * Probe a credential that is not stored yet — the connect-time check (#605).
 *
 * Takes the candidate secret directly, touches no connection and no store, and records
 * no health: there may be no connection to record against, and a candidate's failure is
 * not a fact about a live one.
 *
 * The probe reads `/organizations`, which is both the cheapest authenticated read
 * Planima offers and the one that answers the question an operator actually has: not
 * "is this token valid" but "does this token see the customer account I meant". A token
 * from the wrong Planima login is perfectly valid and syncs somebody else's buildings.
 */
export async function probePlanimaSecret(
  secret: Record<string, string>,
  options: PlanimaConnectorOptions,
): Promise<ConnectionProbe> {
  const parsed = planimaSecret.safeParse(secret);
  if (!parsed.success) {
    // A malformed credential IS a refusal — Planima would reject it, and there is no
    // point spending a round trip to hear so.
    return {
      ok: false,
      refused: true,
      accountRef: null,
      accountLabel: null,
      facts: [],
      error: `incomplete Planima credential: ${parsed.error.issues
        .map((i) => i.path.join('.'))
        .join(', ')}`,
    };
  }
  // No connection exists yet, so only the credential and a bounded fetch: nothing is recorded.
  return probeWith({ secret: parsed.data, fetch: deadlineFetch(options.fetch, options.timeoutMs ?? 15_000) }, options);
}

/**
 * Probe the credential a live connection already holds, as the platform opened it (#3377).
 * Verifying is itself a use, so the platform records each call `ctx.fetch` makes.
 */
export async function probePlanimaConnection(
  ctx: PlanimaApiConnection,
  options: PlanimaReadOptions,
): Promise<ConnectionProbe> {
  return probeWith({ secret: ctx.secret, fetch: deadlineFetch(ctx.fetch, options.timeoutMs ?? 15_000) }, options);
}

async function probeWith(
  conn: PlanimaApiConnection,
  options: PlanimaReadOptions,
): Promise<ConnectionProbe> {
  const api = new PlanimaApi(conn, {
    apiBase: options.apiBase,
    now: options.now,
    sleep: options.sleep,
    // A probe answers a person waiting on a form. Sitting out a rate limit for tens of
    // seconds to answer them is worse than saying "busy, try again" — and a 429 is not
    // a fact about the credential, which is what a probe is for.
    maxRateLimitRetries: 0,
  });
  try {
    const organizations = await api.organizations();
    return {
      ok: true,
      refused: false,
      // Left null on purpose: a Planima token is one customer ACCOUNT's, and an account
      // may hold several organizations, so no single id names what this credential
      // reads. The dashboard catalog therefore declares no `accountRefField` and a
      // re-paste rotates the one connection in place, which is the right behaviour when
      // there is only ever one.
      accountRef: null,
      accountLabel:
        organizations.length === 1
          ? (organizations[0]?.name ?? null)
          : organizations.length === 0
            ? null
            : `${organizations.length} organizations`,
      facts: [
        { label: 'Organizations', value: String(organizations.length) },
        {
          label: 'Names',
          value:
            organizations.length === 0
              ? '— (the token is valid but sees nothing)'
              : organizations
                  .slice(0, 5)
                  .map((o) => o.name)
                  .join(', ') + (organizations.length > 5 ? `, +${organizations.length - 5} more` : ''),
        },
      ],
      error: null,
    };
  } catch (err) {
    return {
      ok: false,
      // Only "not with this token" counts. A timeout, a 429 or a 5xx says nothing about
      // the credential, and treating it as a refusal would make a Planima outage look
      // like every tenant's token going bad at once.
      refused: err instanceof PlanimaApiError && err.refused,
      accountRef: null,
      accountLabel: null,
      facts: [],
      error: err instanceof Error ? err.message : String(err),
    };
  }
}

/**
 * What this connection has been doing, for a console — one entry per bound scope.
 *
 * Reads the binding ledger rather than the provider: this answers "what has the platform
 * synced", which is the question an operator asks when a plan looks stale, and it
 * answers it without spending a provider round trip against a 10-per-10-second budget.
 *
 * Handed the connection's own state (#3377); it opens no credential.
 */
export async function planimaConnectionActivity(state: ConnectionContext['state']): Promise<ConnectionActivity> {
  const rows = await state.list(BINDING_PREFIX);
  const walks = new Map((await state.list(WALK_PREFIX)).map((r) => [r.key, walkIn(r.value)]));
  const entries = rows
    .filter(({ value }) => value !== null && typeof value === 'object')
    .map(({ key, value }) => {
      const b = value as PlanimaBinding;
      const walk = walks.get(walkKey(b.scopeId));
      return {
        key,
        title: `${b.vertical} — ${b.scopeId}`,
        reference: b.organizationId === null ? null : String(b.organizationId),
        status: b.lastSync ? 'synced' : walk ? 'reading — not yet synced' : 'bound — not yet synced',
        at: instant.parse(b.lastSync?.syncedAt ?? b.boundAt),
        facts: [
          { label: 'Lands through', value: b.operation },
          { label: 'Permission', value: b.permission },
          {
            label: 'Organization',
            value: b.organizationId === null ? 'all the token can see' : String(b.organizationId),
          },
          {
            label: 'Window',
            value: b.window
              ? `${b.window.fromYear}–${b.window.toYear} (fixed)`
              : `rolling, +${b.horizonYears} years`,
          },
          // A plan that takes several passes: how far this read of it has come.
          ...(walk
            ? [
                { label: 'Read so far', value: `${Object.keys(walk.read).length} of ${walk.facilities} facilities` },
                ...(walk.landing ? [{ label: 'Landed so far', value: `${walk.landing.next} of ${walk.facilities} facilities` }] : []),
              ]
            : []),
          ...(b.lastSync
            ? [
                { label: 'Facilities', value: String(b.lastSync.facilities) },
                { label: 'Actions', value: String(b.lastSync.actions) },
                // The content hash IS the sync identity, so an operator comparing two
                // scopes can tell "same plan" from "same moment" at a glance.
                { label: 'Content hash', value: b.lastSync.contentHash.slice(0, 12) },
              ]
            : []),
        ],
      };
    });
  return connectionActivity.parse({
    source: 'ledger',
    entries,
    // Never live: this reads the binding ledger, never the provider. The ledger knows
    // what the platform synced, not what Planima has since changed, and a console that
    // blurs the two invents facts.
    live: false,
  });
}

/**
 * The stored credential, REDUCED (#605) — and for this provider that is one masked
 * field and nothing else.
 *
 * There is no identifier half to show. Fortnox can display its client id and
 * DatabaseNumber unmasked because they name the integration and the company; a Planima
 * credential is a single opaque token and every character of it is secret. So this
 * surface is honest rather than useful, and the useful answer — *which* Planima account
 * this is — comes from {@link probePlanimaConnection}, which reads the organization
 * names back from the provider.
 *
 * Handed the credential the platform opened (#3377); it reads nothing else.
 */
export function planimaCredentialSummary(stored: Readonly<Record<string, unknown>>): ConnectionCredential {
  const secret = planimaSecret.parse(stored);
  return {
    fields: [{ key: 'token', label: 'API token', value: maskSecret(secret.token), masked: true }],
  };
}

/** A bullet run plus the last four — or nothing at all when there is too little to hide behind. */
const maskSecret = (value: string): string =>
  value.length < 8 ? '••••••••' : `••••••••${value.slice(-4)}`;
export { planimaCredentialHosts } from './credential-hosts.js';

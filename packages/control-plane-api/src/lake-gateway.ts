import {
  JOB_PASS_ENDED,
  LAKE_LITERAL,
  LAKE_TEAM_WINDOW_DAYS,
  actor as actorSchema,
  jobPassEndedPayload,
  type JobPassEndedPayload,
  lakeEvent,
  type LakeEvent,
  type LakeEventsInput,
  type LakeEventsPage,
  type TenantId,
} from '@substrat-run/contracts';

/**
 * The Tier-2 lake's query gateway (#1334) — the one path by which anything in the product
 * reads `kernel.events`, and the place the tenant boundary is held for it.
 *
 * Every tenant's events share one Iceberg table, and the sink cannot partition it, so
 * nothing below this file knows whose row is whose. Isolation is therefore made here, in
 * three layers, each enough on its own:
 *
 * 1. **The tenant is an argument, never an input.** `compileLakeEvents` takes it apart from
 *    the filters, and the filter schema (`lakeEventsInput`) has no tenant field and refuses
 *    unknown keys. The caller's only way to name a tenant is the route's path segment, which
 *    the API's authentication has already confined.
 * 2. **The predicate is written first, by the only producer of SQL.** No caller supplies
 *    SQL, an identifier or a fragment: the query is a closed shape, every column is from
 *    the list below, and every value is a literal that passes `LAKE_LITERAL` — an alphabet
 *    with no quote in it — or is refused. `tenant_id = '<tenant>'` is the first conjunct of
 *    every WHERE, and the filters can only AND onto it.
 * 3. **The answer is checked, not trusted.** Every row must carry the tenant asked for. One
 *    that does not fails the whole read with nothing returned: a defect in the layers above
 *    becomes an error rather than a disclosure.
 *
 * The engine is a seam (`LakeQueryEngine`) because §5.3 says it is replaceable — Iceberg is
 * the contract, R2 SQL is today's reader, DuckDB over the same catalog the fallback. The
 * gateway is where the contract lives, so swapping the engine changes none of the above.
 */

/** The query engine over the lake: one SQL statement in, rows keyed by column name out. */
export interface LakeQueryEngine {
  query(sql: string): Promise<readonly Record<string, unknown>[]>;
}

/**
 * Why a team's read is refused, or `null`: `since` is required, and the span from it is at
 * most `LAKE_TEAM_WINDOW_DAYS`. The lake is one table the sink cannot partition by tenant, so
 * a tenant predicate prunes no file: what bounds the bytes a query scans is its `occurred_at`
 * window. The span ends at `until` or now, whichever is earlier, since nothing has occurred
 * after now. Staff reads stay unwindowed, because an audit question must not quietly lose
 * history older than a window nobody asked for.
 */
export function teamWindowRefusal(input: LakeEventsInput, nowMs: number): string | null {
  if (input.since === undefined) return 'a team lake read needs since';
  const end = input.until === undefined ? nowMs : Math.min(Date.parse(input.until), nowMs);
  if (end - Date.parse(input.since) > LAKE_TEAM_WINDOW_DAYS * 86_400_000) {
    return `a team lake read spans at most ${LAKE_TEAM_WINDOW_DAYS} days`;
  }
  return null;
}

/** The lake's one table — `LAKE.namespace`.`LAKE.table` in `scripts/lake-provision.mjs`. */
const LAKE_TABLE = 'kernel.events';

/**
 * The envelope columns a lake read returns. Deliberately NOT `payload`, `subject_id`,
 * `authorization` or `impersonation`: erasure reaches only the rows the drain sealed (#3464),
 * and rows shipped before sealing hold their payloads in the clear, so what was said
 * stays out of every answer. `impersonated` is derived, so the fact of a staff
 * session is visible and the session's own record is not.
 */
const COLUMNS = [
  'id',
  'type',
  'schema_version',
  'occurred_at',
  'tenant_id',
  'scope_id',
  'actor',
  'entity_type',
  'entity_id',
  'pii_class',
  'operation',
  'version',
  'caused_by',
  'invocation_id',
] as const;

/** A row the engine handed back for a tenant other than the one asked about. */
export class LakeTenantMismatchError extends Error {
  constructor(readonly expected: TenantId) {
    super(`lake gateway: the query engine returned a row outside tenant ${expected}; the read is refused whole`);
    this.name = 'LakeTenantMismatchError';
  }
}

/**
 * A value as a SQL string literal. Refuses anything outside `LAKE_LITERAL` rather than
 * escaping it — every caller has already parsed its value against a narrower schema, so a
 * refusal here means a schema and this file have parted company, which must be loud.
 */
function literal(value: string): string {
  if (!LAKE_LITERAL.test(value)) throw new Error(`lake gateway: refusing a literal outside the lake alphabet`);
  return `'${value}'`;
}

/**
 * One page of a tenant's events, newest first, as SQL.
 *
 * No `DISTINCT`. The drain is at-least-once, so a retried batch lands twice, but asking the
 * engine to dedupe makes it dedupe the whole filtered set before it can apply the limit, and
 * R2 SQL names large deduplicating sorts as a timeout risk. Duplicates share an id and the
 * order is by id, so they arrive adjacent; `queryLakeEvents` collapses them, and pages off
 * the engine's own window so a duplicate can shorten a page but never end the walk early.
 * Keyset on `id` (a ULID, so time-ordered) rather than on `occurred_at`, so the cursor is a
 * string comparison every engine agrees on. One row over the limit is asked for, to know
 * whether there is a next page without a second query.
 */
export function compileLakeEvents(tenantId: TenantId, input: LakeEventsInput): string {
  const where = [`tenant_id = ${literal(tenantId)}`];
  if (input.scopeId !== undefined) where.push(`scope_id = ${literal(input.scopeId)}`);
  if (input.type !== undefined) where.push(`type = ${literal(input.type)}`);
  if (input.entityType !== undefined) where.push(`entity_type = ${literal(input.entityType)}`);
  if (input.entityId !== undefined) where.push(`entity_id = ${literal(input.entityId)}`);
  // The shipper sends the decoded actor (`pipelines-sink.ts`), so a principal is its bare id.
  if (input.actor !== undefined) where.push(`actor = ${literal(input.actor)}`);
  if (input.operation !== undefined) where.push(`operation = ${literal(input.operation)}`);
  if (input.version !== undefined) where.push(`version = ${literal(input.version)}`);
  if (input.impersonated) where.push('impersonation IS NOT NULL');
  if (input.since !== undefined) where.push(`occurred_at >= ${literal(input.since)}`);
  if (input.until !== undefined) where.push(`occurred_at < ${literal(input.until)}`);
  if (input.cursor !== undefined) where.push(`id < ${literal(input.cursor)}`);
  return (
    `SELECT ${COLUMNS.join(', ')}, (impersonation IS NOT NULL) AS impersonated ` +
    `FROM ${LAKE_TABLE} WHERE ${where.join(' AND ')} ORDER BY id DESC LIMIT ${input.limit + 1}`
  );
}

/** The stored actor, decoded the way `timelineEntry` decodes it, or the self-naming marker. */
function decodeActor(raw: unknown): LakeEvent['actor'] {
  const direct = actorSchema.safeParse(raw);
  if (direct.success) return direct.data;
  if (typeof raw === 'string') {
    try {
      const parsed = actorSchema.safeParse(JSON.parse(raw));
      if (parsed.success) return parsed.data;
    } catch {
      // not JSON: falls through to the marker
    }
  }
  return { system: 'undecodable' } as LakeEvent['actor'];
}

/** The column as an ISO instant, whether the engine hands back epoch millis or text. */
function instantOf(raw: unknown): string {
  const ms = typeof raw === 'number' ? raw : typeof raw === 'string' ? Date.parse(raw) : Number.NaN;
  if (!Number.isFinite(ms)) throw new Error('lake gateway: a row carried no readable occurred_at');
  return new Date(ms).toISOString();
}

const nullableString = (raw: unknown): string | null => (typeof raw === 'string' ? raw : null);

function toEvent(row: Record<string, unknown>): LakeEvent {
  return lakeEvent.parse({
    id: row.id,
    type: row.type,
    schemaVersion: Number(row.schema_version),
    occurredAt: instantOf(row.occurred_at),
    scopeId: row.scope_id,
    actor: decodeActor(row.actor),
    entityType: row.entity_type,
    entityId: row.entity_id,
    piiClass: row.pii_class,
    operation: nullableString(row.operation),
    version: nullableString(row.version),
    causedBy: nullableString(row.caused_by),
    invocationId: nullableString(row.invocation_id),
    impersonated: row.impersonated === true || row.impersonated === 1,
  });
}

/**
 * One page of `tenantId`'s lake events. Throws `LakeTenantMismatchError` — and returns
 * nothing — if the engine answers with any row of another tenant.
 */
export async function queryLakeEvents(
  engine: LakeQueryEngine,
  tenantId: TenantId,
  input: LakeEventsInput,
): Promise<LakeEventsPage> {
  const rows = await engine.query(compileLakeEvents(tenantId, input));
  // Every row, before any is decoded or dropped: the check is about what the engine
  // returned, not about what this page would have shown.
  if (rows.some((r) => r.tenant_id !== tenantId)) throw new LakeTenantMismatchError(tenantId);
  // The page is the engine's first `limit` rows, deduplicated by id, and the next page starts
  // after the last of THOSE rows. Deciding "more" from the deduplicated list instead would
  // end the walk early whenever a duplicate fell inside the window: `limit + 1` rows with
  // one copy among them dedupe to `limit` events and read as the last page.
  const window = rows.slice(0, input.limit);
  const more = rows.length > input.limit;
  const seen = new Set<string>();
  const page: LakeEvent[] = [];
  for (const row of window) {
    const event = toEvent(row);
    if (seen.has(event.id)) continue;
    seen.add(event.id);
    page.push(event);
  }
  // Rows arrive ordered by id, so the window's last row is a copy of the last event or that
  // event itself: its id is the cursor either way.
  const nextCursor = more ? (page[page.length - 1]?.id ?? null) : null;
  return { events: page, nextCursor, consistency: 'eventual' };
}

/**
 * D-85: one tenant's `job.pass-ended` events in a window, newest first, as SQL: the pass ledger's read.
 * The same closed shape as `compileLakeEvents` (`tenant_id` the first conjunct, every value a checked
 * literal, the `occurred_at` window bounding the scan, keyset on `id`), with one difference it states
 * here: this read returns `payload`.
 *
 * Every other read leaves the payload out, because rows shipped before sealing hold a person's data
 * in the clear. This one asks only for the kernel's own pass record, by its type and its class, and
 * `job.pass-ended` is frozen at `piiClass: 'none'` with no field that names a person (ids, the job's
 * declaration, the placement, times and public host names), so there is nothing in it an erasure
 * would have had to reach. Both predicates are written here, never taken from a caller.
 */
export function compileContainerPasses(
  tenantId: TenantId,
  window: { since: string; until: string },
  page: { limit: number; cursor?: string },
): string {
  const where = [
    `tenant_id = ${literal(tenantId)}`,
    `type = ${literal(JOB_PASS_ENDED)}`,
    `pii_class = 'none'`,
    `schema_version = 1`,
    `occurred_at >= ${literal(window.since)}`,
    `occurred_at < ${literal(window.until)}`,
  ];
  if (page.cursor !== undefined) where.push(`id < ${literal(page.cursor)}`);
  return (
    `SELECT id, tenant_id, scope_id, occurred_at, payload FROM ${LAKE_TABLE} ` +
    `WHERE ${where.join(' AND ')} ORDER BY id DESC LIMIT ${page.limit + 1}`
  );
}

/** D-85: one pass as the lake holds it: the event's id, the scope that wrote it, and its payload. */
export interface LakeContainerPass {
  eventId: string;
  scopeId: string;
  pass: JobPassEndedPayload;
}

/**
 * D-85: one page of `tenantId`'s container passes from the lake (`compileContainerPasses`). Throws
 * `LakeTenantMismatchError`, returning nothing, if the engine answers with a row of another tenant,
 * and throws on a payload that does not parse as the frozen `jobPassEndedPayload`: a pass the ledger
 * cannot read must not drop out of it silently. Deduplicated by event id (the drain is at least once)
 * and by pass, which one close announces once.
 */
export async function queryContainerPasses(
  engine: LakeQueryEngine,
  tenantId: TenantId,
  window: { since: string; until: string },
  page: { limit: number; cursor?: string },
): Promise<{ passes: LakeContainerPass[]; nextCursor: string | null }> {
  const rows = await engine.query(compileContainerPasses(tenantId, window, page));
  if (rows.some((r) => r.tenant_id !== tenantId)) throw new LakeTenantMismatchError(tenantId);
  const window_ = rows.slice(0, page.limit);
  const more = rows.length > page.limit;
  const seen = new Set<string>();
  const passes: LakeContainerPass[] = [];
  for (const row of window_) {
    const raw = typeof row.payload === 'string' ? (JSON.parse(row.payload) as unknown) : row.payload;
    const parsed = jobPassEndedPayload.safeParse(raw);
    if (!parsed.success) throw new Error(`lake gateway: job.pass-ended ${String(row.id)} carries a payload that is not a pass record`);
    if (seen.has(String(row.id)) || seen.has(`pass:${parsed.data.passId}`)) continue;
    seen.add(String(row.id));
    seen.add(`pass:${parsed.data.passId}`);
    passes.push({ eventId: String(row.id), scopeId: String(row.scope_id), pass: parsed.data });
  }
  const last = window_[window_.length - 1];
  return { passes, nextCursor: more && last ? String(last.id) : null };
}

/** #3628: most invocations one trace read asks the lake about, and most events it reads back. */
export const LAKE_TRACE_INVOCATIONS_MAX = 50;
export const LAKE_TRACE_EVENTS_MAX = 500;

/**
 * #3628: the events a trace's invocations emitted, oldest first, as SQL — the same closed shape
 * as `compileLakeEvents`: `tenant_id` the first conjunct, every value a checked literal, and the
 * `occurred_at` window bounding the scan. The invocation ids come from lines already read under
 * this tenant, and the tenant predicate holds whatever they are.
 */
export function compileLakeTraceEvents(
  tenantId: TenantId,
  invocationIds: readonly string[],
  window: { since: string; until: string },
): string {
  const ids = [...new Set(invocationIds)].slice(0, LAKE_TRACE_INVOCATIONS_MAX);
  if (ids.length === 0) throw new Error('lake gateway: a trace read names at least one invocation');
  const where = [
    `tenant_id = ${literal(tenantId)}`,
    `invocation_id IN (${ids.map(literal).join(', ')})`,
    `occurred_at >= ${literal(window.since)}`,
    `occurred_at < ${literal(window.until)}`,
  ];
  return (
    `SELECT ${COLUMNS.join(', ')}, (impersonation IS NOT NULL) AS impersonated ` +
    `FROM ${LAKE_TABLE} WHERE ${where.join(' AND ')} ORDER BY id ASC LIMIT ${LAKE_TRACE_EVENTS_MAX + 1}`
  );
}

/**
 * Target architecture §11: a trace's events in one tenant, oldest first, as SQL, found by the
 * `trace_id` each event carries rather than by the invocations log lines name. The same closed
 * shape as `compileLakeTraceEvents`: `tenant_id` the first conjunct, the trace id a checked literal,
 * the `occurred_at` window bounding the scan. Only against an events table that HAS the column,
 * which is why the trace read asks it only when the host says so (`traceEvents: 'lake'`).
 */
export function compileLakeTraceIdEvents(
  tenantId: TenantId,
  traceId: string,
  window: { since: string; until: string },
  limit: number = LAKE_TRACE_EVENTS_MAX,
): string {
  const where = [
    `tenant_id = ${literal(tenantId)}`,
    `trace_id = ${literal(traceId)}`,
    `occurred_at >= ${literal(window.since)}`,
    `occurred_at < ${literal(window.until)}`,
  ];
  return (
    `SELECT ${COLUMNS.join(', ')}, (impersonation IS NOT NULL) AS impersonated ` +
    `FROM ${LAKE_TABLE} WHERE ${where.join(' AND ')} ORDER BY id ASC LIMIT ${Math.max(1, limit) + 1}`
  );
}

/**
 * #3628: how many rounds of `caused_by` a trace read follows past its invocations' own events.
 * The lake keeps, for every event, the event it was emitted because of (#1237): a consumer's
 * emission, in its own scope or another app's, points at the event that set it off. That link is
 * the lake's own, so it reaches hops no log line names — a consumer on an app whose line carried
 * no trace, or one whose line has not arrived — and it is kept as long as the lake keeps events.
 * Three rounds reach an event's consumer, that consumer's consumer and one more; a chain longer
 * than that says `more`.
 */
export const LAKE_TRACE_CAUSED_ROUNDS = 3;

/**
 * #3628: the events caused by some of a trace's events, oldest first, as SQL: the same closed
 * shape as `compileLakeTraceEvents`, keyed by `caused_by` instead of `invocation_id`. The cause ids
 * are event ids the lake has just answered under this tenant, and the tenant predicate holds
 * whatever they are.
 */
export function compileLakeCausedEvents(
  tenantId: TenantId,
  causeIds: readonly string[],
  window: { since: string; until: string },
  limit: number = LAKE_TRACE_EVENTS_MAX,
): string {
  const ids = [...new Set(causeIds)].slice(0, LAKE_TRACE_INVOCATIONS_MAX);
  if (ids.length === 0) throw new Error('lake gateway: a caused-by read names at least one event');
  const where = [
    `tenant_id = ${literal(tenantId)}`,
    `caused_by IN (${ids.map(literal).join(', ')})`,
    `occurred_at >= ${literal(window.since)}`,
    `occurred_at < ${literal(window.until)}`,
  ];
  return (
    `SELECT ${COLUMNS.join(', ')}, (impersonation IS NOT NULL) AS impersonated ` +
    `FROM ${LAKE_TABLE} WHERE ${where.join(' AND ')} ORDER BY id ASC LIMIT ${Math.max(1, limit) + 1}`
  );
}

/**
 * #3628: one tenant's events for a trace's invocations, and then the events those caused, round by
 * round (`LAKE_TRACE_CAUSED_ROUNDS`), deduplicated by id and within one budget of
 * `LAKE_TRACE_EVENTS_MAX` events. Throws `LakeTenantMismatchError`, returning nothing, if the
 * engine answers any query with another tenant's row. `more` says the lake held more than was
 * read: more invocations or causes than one query names, more events than the budget, or a chain
 * of causes longer than the rounds. `caused` counts the events reached only through `caused_by`.
 *
 * Target architecture §11: given `traceId`, the events carrying that trace id are read too (after
 * the invocations' own, within the same budget), so a trace whose lines are gone or were never read
 * still finds its events, and their causes are followed the same way. `byTrace` counts the events
 * only that read found. An event recorded before the lake carried trace ids is found only through
 * an invocation a line names.
 */
export async function queryLakeTraceEvents(
  engine: LakeQueryEngine,
  tenantId: TenantId,
  invocationIds: readonly string[],
  window: { since: string; until: string },
  opts: { traceId?: string } = {},
): Promise<{ events: LakeEvent[]; more: boolean; caused: number; byTrace: number }> {
  if (invocationIds.length === 0 && opts.traceId === undefined) return { events: [], more: false, caused: 0, byTrace: 0 };
  const seen = new Set<string>();
  const events: LakeEvent[] = [];
  /** Decode and keep a query's rows, after the tenant check over all of them; answer the new ones. */
  const take = (rows: readonly Record<string, unknown>[], budget: number): LakeEvent[] => {
    if (rows.some((r) => r.tenant_id !== tenantId)) throw new LakeTenantMismatchError(tenantId);
    const fresh: LakeEvent[] = [];
    for (const row of rows.slice(0, budget)) {
      const event = toEvent(row);
      if (seen.has(event.id)) continue;
      seen.add(event.id);
      events.push(event);
      fresh.push(event);
    }
    return fresh;
  };
  let frontier: LakeEvent[] = [];
  let more = new Set(invocationIds).size > LAKE_TRACE_INVOCATIONS_MAX;
  if (invocationIds.length > 0) {
    const first = await engine.query(compileLakeTraceEvents(tenantId, invocationIds, window));
    frontier = take(first, LAKE_TRACE_EVENTS_MAX);
    if (first.length > LAKE_TRACE_EVENTS_MAX) more = true;
  }
  let byTrace = 0;
  if (opts.traceId !== undefined) {
    const budget = LAKE_TRACE_EVENTS_MAX - events.length;
    if (budget <= 0) {
      more = true;
    } else {
      const rows = await engine.query(compileLakeTraceIdEvents(tenantId, opts.traceId, window, budget));
      if (rows.length > budget) more = true;
      const fresh = take(rows, budget);
      byTrace = fresh.length;
      frontier = [...frontier, ...fresh];
    }
  }
  let caused = 0;
  for (let round = 0; frontier.length > 0; round += 1) {
    const budget = LAKE_TRACE_EVENTS_MAX - events.length;
    if (round >= LAKE_TRACE_CAUSED_ROUNDS || budget <= 0) {
      // Whether the next round would have found anything is unknown without asking, so a stop
      // with causes still to follow is said, never read as the chain having ended.
      more = true;
      break;
    }
    if (frontier.length > LAKE_TRACE_INVOCATIONS_MAX) more = true;
    const rows = await engine.query(compileLakeCausedEvents(tenantId, frontier.map((e) => e.id), window, budget));
    if (rows.length > budget) more = true;
    frontier = take(rows, budget);
    caused += frontier.length;
  }
  return { events, more, caused, byTrace };
}

/**
 * Target §11, K-74 (#3472): the broker's delivery events, the second table in the lake's bucket
 * (`kernel.broker_deliveries`, `scripts/lake/lakes.mjs`). Each row is a retry, a dead letter and
 * what became of it, or a receiver's pause, carrying the trace its message was committed under. The
 * table holds no payload, no event type and no error text. A delivery that succeeded on its first
 * attempt leaves no row, so the absence of one never says a message was not delivered.
 */
const DELIVERY_TABLE = 'kernel.broker_deliveries';
const DELIVERY_COLUMNS = [
  'seq',
  'at',
  'tenant_id',
  'app',
  'environment',
  'scope_id',
  'channel',
  'receiver',
  'message_id',
  'trace_id',
  'step',
  'outcome',
  'attempts',
  'status',
  'wait_ms',
] as const;
const DELIVERY_STEPS = ['retry', 'dead-letter', 'pause-start', 'pause-end'] as const;

/** A delivery event the engine handed back for a trace or app other than the ones asked about. */
export class LakeDeliveryOutsideError extends Error {
  constructor() {
    super('lake gateway: the query engine returned a delivery event outside the trace or apps asked about; the read is refused whole');
    this.name = 'LakeDeliveryOutsideError';
  }
}

/** Most delivery events one trace read takes; a trace with more says it was cut. */
export const LAKE_TRACE_DELIVERIES_MAX = 200;

/** One delivery event as a trace read keeps it: ids, names, enumerated steps and numbers. */
export interface LakeTraceDelivery {
  at: string;
  app: string;
  scopeId: string;
  channel: string | null;
  receiver: string;
  messageId: string | null;
  step: (typeof DELIVERY_STEPS)[number];
  outcome: string;
  attempts: number;
  /** The receiver's HTTP status, where the attempt got one. */
  status: number | null;
  /** The wait the broker chose: until the next attempt, or the pause's length. */
  waitMs: number | null;
}

/**
 * A trace's delivery events in one tenant's own apps, oldest first, as SQL: `tenant_id` the first
 * conjunct, every value a checked literal, and the `at` window bounding the scan. `apps` are the
 * tenant's own (its scopes' verticals); one outside the lake alphabet is left out, as the broker's
 * Analytics Engine read leaves it out, since no row naming it could be matched by a literal.
 */
export function compileLakeTraceDeliveries(
  tenantId: TenantId,
  traceId: string,
  apps: readonly string[],
  window: { since: string; until: string },
): string {
  const named = [...new Set(apps)].filter((a) => LAKE_LITERAL.test(a));
  if (named.length === 0) throw new Error('lake gateway: a delivery read names at least one of the tenant\'s apps');
  const where = [
    `tenant_id = ${literal(tenantId)}`,
    `trace_id = ${literal(traceId)}`,
    `app IN (${named.map(literal).join(', ')})`,
    `at >= ${literal(window.since)}`,
    `at < ${literal(window.until)}`,
  ];
  return (
    `SELECT ${DELIVERY_COLUMNS.join(', ')} FROM ${DELIVERY_TABLE} WHERE ${where.join(' AND ')} ` +
    `ORDER BY at ASC, seq ASC LIMIT ${LAKE_TRACE_DELIVERIES_MAX + 1}`
  );
}

const filled = (v: unknown): v is string => typeof v === 'string' && v !== '';
const wholeOrNull = (v: unknown): number | null => {
  const n = typeof v === 'number' ? v : typeof v === 'bigint' ? Number(v) : typeof v === 'string' && /^\d+$/.test(v) ? Number(v) : Number.NaN;
  return Number.isSafeInteger(n) ? n : null;
};

/**
 * One tenant's delivery events for one trace, in its own apps, deduplicated on the lake's key
 * (`app, environment, seq`: a re-shipped batch is the same rows). The read is refused whole, with
 * nothing returned, if the engine answers with a row of another tenant (`LakeTenantMismatchError`),
 * another trace or an app it was not asked about (`LakeDeliveryOutsideError`), since each says the
 * predicate was not applied. A
 * row missing what a hop needs (its trace, app, scope, receiver, a known step or a readable time)
 * is left out and counted in `blank`. `more` says the table held more than was read.
 */
export async function queryLakeTraceDeliveries(
  engine: LakeQueryEngine,
  tenantId: TenantId,
  traceId: string,
  apps: readonly string[],
  window: { since: string; until: string },
): Promise<{ deliveries: LakeTraceDelivery[]; more: boolean; blank: number; queried: boolean }> {
  const named = new Set([...apps].filter((a) => LAKE_LITERAL.test(a)));
  if (named.size === 0) return { deliveries: [], more: false, blank: 0, queried: false };
  const rows = await engine.query(compileLakeTraceDeliveries(tenantId, traceId, [...named], window));
  if (rows.some((r) => r.tenant_id !== tenantId)) throw new LakeTenantMismatchError(tenantId);
  if (rows.some((r) => (filled(r.app) && !named.has(r.app)) || (filled(r.trace_id) && r.trace_id !== traceId))) {
    throw new LakeDeliveryOutsideError();
  }
  const seen = new Set<string>();
  const deliveries: LakeTraceDelivery[] = [];
  let blank = 0;
  for (const r of rows.slice(0, LAKE_TRACE_DELIVERIES_MAX)) {
    const ms = typeof r.at === 'number' ? r.at : typeof r.at === 'string' ? Date.parse(r.at) : Number.NaN;
    const step = DELIVERY_STEPS.find((s) => s === r.step);
    if (!filled(r.trace_id) || !filled(r.app) || !filled(r.scope_id) || !filled(r.receiver) || !step || !filled(r.outcome) || !Number.isFinite(ms)) {
      blank += 1;
      continue;
    }
    const key = `${r.app}|${typeof r.environment === 'string' ? r.environment : ''}|${String(r.seq)}`;
    if (seen.has(key)) continue;
    seen.add(key);
    deliveries.push({
      at: new Date(ms).toISOString(),
      app: r.app,
      scopeId: r.scope_id,
      channel: filled(r.channel) ? r.channel : null,
      receiver: r.receiver,
      messageId: filled(r.message_id) ? r.message_id : null,
      step,
      outcome: r.outcome,
      attempts: wholeOrNull(r.attempts) ?? 0,
      status: wholeOrNull(r.status),
      waitMs: wholeOrNull(r.wait_ms),
    });
  }
  return { deliveries, more: rows.length > LAKE_TRACE_DELIVERIES_MAX, blank, queried: true };
}

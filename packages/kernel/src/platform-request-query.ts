import {
  DEFAULT_PLATFORM_REQUEST_HISTORY_LIMIT,
  platformRequest,
  platformRequestFilter,
  type Actor,
  type PlatformRequest,
  type PlatformRequestEntry,
  type PlatformRequestFilter,
  type UndecodablePlatformRequest,
} from '@substrat-run/contracts';
import { capped, rowDecoder, UNDECODED_ACTOR } from './row-decode.js';

/**
 * The one SELECT behind every read of a scope's intent journal (#618).
 *
 * Three surfaces answer the same question from the same table — `ctx.platformRequests` inside an
 * operation, the host's `listPlatformRequestHistory` for the control plane, and the Durable
 * Object's RPC underneath it — and they must not drift on which columns come back or what
 * "newest" means. Ids are ULIDs, so `ORDER BY id DESC` IS newest-first without a second index.
 *
 * The filter is re-parsed here rather than trusted: this builds SQL, and `kind` arrives from an
 * HTTP query string on one of those paths. Values are bound, never interpolated.
 */

/** Every column of `_substrat_platform_requests`, in the order the row mappers expect. */
export const PLATFORM_REQUEST_COLUMNS =
  'id, kind, payload, requested_by, impersonation, status, attempts, last_error, last_failure, result, requested_at, settled_at';

export function platformRequestHistoryQuery(filter?: PlatformRequestFilter): {
  sql: string;
  params: (string | number)[];
} {
  const f = platformRequestFilter.parse(filter ?? {});
  const where: string[] = [];
  const params: (string | number)[] = [];
  if (f.kind !== undefined) {
    where.push('kind = ?');
    params.push(f.kind);
  }
  if (f.status !== undefined) {
    where.push('status = ?');
    params.push(f.status);
  }
  if (f.before !== undefined) {
    where.push('id < ?');
    params.push(f.before);
  }
  params.push(f.limit ?? DEFAULT_PLATFORM_REQUEST_HISTORY_LIMIT);
  return {
    sql:
      `SELECT ${PLATFORM_REQUEST_COLUMNS} FROM _substrat_platform_requests` +
      (where.length ? ` WHERE ${where.join(' AND ')}` : '') +
      ' ORDER BY id DESC LIMIT ?',
    params,
  };
}

/**
 * The stored bytes of one intent row: every column a read returns (`CAST … AS BLOB`, so UTF-8 bytes,
 * not characters). The scalars count too: a row the kernel wrote has them fixed width, but a restored
 * dump inserts them as stored, so an `id` or `requested_at` can be any length. What the page bound
 * below measures a row by.
 */
export const PLATFORM_REQUEST_ROW_BYTES_SQL =
  `COALESCE(LENGTH(CAST(id AS BLOB)), 0) + LENGTH(CAST(kind AS BLOB)) + LENGTH(CAST(payload AS BLOB))
    + LENGTH(CAST(requested_by AS BLOB)) + COALESCE(LENGTH(CAST(impersonation AS BLOB)), 0)
    + LENGTH(CAST(status AS BLOB)) + LENGTH(CAST(attempts AS BLOB))
    + COALESCE(LENGTH(CAST(last_error AS BLOB)), 0) + COALESCE(LENGTH(CAST(last_failure AS BLOB)), 0)
    + COALESCE(LENGTH(CAST(result AS BLOB)), 0) + LENGTH(CAST(requested_at AS BLOB))
    + COALESCE(LENGTH(CAST(settled_at AS BLOB)), 0)`;

/** #4183: the most rows one page of the pending read carries. */
export const PENDING_PAGE_ROWS = 50;

/**
 * #4183: the stored bytes one page of the pending read carries, unless its first row alone is
 * larger, which is then read alone (a Durable Object's row is at most 2 MB, so a page is at most
 * that). 1 MiB stored is at most 6 MiB once JSON escapes it sixfold on the vertical's pending
 * route, held twice on the way through the control plane's client (#4193).
 */
export const PENDING_PAGE_BYTES = 1024 * 1024;

/** #4183: one page of pending rows as the adapters read it, before the rows are decoded. */
export interface PendingPlatformRequestRawPage {
  rows: PlatformRequestRawRow[];
  next: string | null;
  pending: number;
}

/**
 * #4183: read one page of a scope's pending intents, oldest first, after `after` (a cursor this
 * returned, or null for the first page). Both adapters call it with their own statement runner, so
 * the Durable Object and the pure host page identically.
 *
 * The page is ordered and cursored by `rowid`, not by `id`: `id` is nullable on a stored row (an
 * imported dump may carry one, #1637), and a cursor that is null cannot say where it stood, while
 * every row has a rowid, in insertion order. Three statements, none with more than three bound
 * parameters and none with a pattern: the size of the next rows, to pick a prefix within
 * {@link PENDING_PAGE_BYTES} and {@link PENDING_PAGE_ROWS}; that prefix's rows by rowid range; and
 * the count of every pending row. Each runs synchronously inside one call on both adapters, so
 * nothing settles between them.
 */
export function readPendingPlatformRequestPage(
  all: (sql: string, ...params: (string | number)[]) => unknown[],
  after: string | null,
  bounds: { rows?: number; bytes?: number } = {},
): PendingPlatformRequestRawPage {
  const maxRows = bounds.rows ?? PENDING_PAGE_ROWS;
  const maxBytes = bounds.bytes ?? PENDING_PAGE_BYTES;
  const from = pendingPageCursor(after);
  const sizes = all(
    `SELECT rowid AS r, ${PLATFORM_REQUEST_ROW_BYTES_SQL} AS b
       FROM _substrat_platform_requests WHERE status = 'pending' AND rowid > ? ORDER BY rowid LIMIT ?`,
    from,
    maxRows + 1,
  ) as { r: number; b: number }[];
  let taken = 0;
  let bytes = 0;
  while (taken < Math.min(maxRows, sizes.length)) {
    const b = Number(sizes[taken]!.b);
    if (taken > 0 && bytes + b > maxBytes) break;
    bytes += b;
    taken++;
  }
  const [count] = all(`SELECT COUNT(*) AS c FROM _substrat_platform_requests WHERE status = 'pending'`) as { c: number }[];
  const pending = Number(count?.c ?? 0);
  if (taken === 0) return { rows: [], next: null, pending };
  const last = Number(sizes[taken - 1]!.r);
  const rows = all(
    `SELECT ${PLATFORM_REQUEST_COLUMNS} FROM _substrat_platform_requests
       WHERE status = 'pending' AND rowid > ? AND rowid <= ? ORDER BY rowid`,
    from,
    last,
  ) as PlatformRequestRawRow[];
  return { rows, next: sizes.length > taken ? String(last) : null, pending };
}

/**
 * One pending intent by id, or null when there is none pending under it: what a caller looking for
 * one request reads (the control plane's connect doors), so it never carries the rest of a backlog.
 * One statement, one bound parameter, through the primary key.
 */
export function readPendingPlatformRequest(
  all: (sql: string, ...params: (string | number)[]) => unknown[],
  id: string,
): PlatformRequestRawRow | null {
  const [row] = all(`SELECT ${PLATFORM_REQUEST_COLUMNS} FROM _substrat_platform_requests WHERE id = ? AND status = 'pending'`, id);
  return (row as PlatformRequestRawRow | undefined) ?? null;
}

/** A page cursor back to the rowid it stands at; anything else is refused, never read as the start. */
function pendingPageCursor(after: string | null): number {
  if (after === null) return 0;
  if (!/^\d{1,15}$/.test(after)) throw new Error(`not a pending-intent page cursor: ${JSON.stringify(after.slice(0, 32))}`);
  return Number(after);
}

/** A stored `_substrat_platform_requests` row — snake_case, the JSON columns still text. */
export interface PlatformRequestRawRow {
  id: string;
  kind: string;
  payload: string;
  requested_by: string;
  impersonation: string | null;
  status: string;
  attempts: number;
  last_error: string | null;
  last_failure: string | null;
  result: string | null;
  requested_at: string;
  settled_at: string | null;
}

/**
 * What `requestedBy` reads as when the stored actor did not decode. The field is required and
 * an actor has no empty value, so this is a marker that names itself rather than a plausible
 * requester: a guessed principal would be the one thing worse than admitting nobody can tell.
 * The same marker every tolerant spine read uses (#1636), so it is one value, not four.
 */
export const UNDECODED_REQUESTER: Actor = UNDECODED_ACTOR;

/**
 * A stored row → the `PlatformRequest` contract shape — TOLERANTLY, and saying so (#1588).
 *
 * Every read of the journal returns a LIST, and this decode used to be strict: one row whose
 * JSON would not parse threw out of the map and took every other intent on the scope with it.
 * That disabled the drain's own queue, and `listPlatformRequestHistory` too — the read that
 * exists so a settled intent's failure is legible afterwards (#618), switched off by the row
 * that failed. Each field is now decoded against its own contract field, and whatever did not
 * decode is named, by column, in `decodeError`, with the field EMPTY in its place:
 *
 * - a JSON column comes back `null`, or {@link UNDECODED_REQUESTER} for the one that cannot be
 *   null. Never the raw text: a raw `payload` would read as a string payload that was never
 *   sent, which is a guess dressed as a fact.
 * - a nullable scalar (`last_error`, `settled_at`) comes back `null`.
 *
 * **Every value this returns satisfies the contract.** A field is only ever replaced by a value
 * its own schema accepts, so the type is not asserting something the published schema would
 * refuse — a consumer switching on `status` or passing `id` on as a branded id can trust both.
 * The price is the REQUIRED scalars (`id`, `kind`, `status`, `attempts`, `requested_at`): they
 * have no empty value, so a row that breaks one of them cannot be a `PlatformRequest` without
 * lying. It comes back as the OTHER half of the entry instead (#1637), an
 * `UndecodablePlatformRequest`: those five columns as stored, as text, and `decodeError` naming
 * every column it broke. It used to throw, which kept #1588's whole consequence — one row and
 * the scope's journal was unreadable on all three reads — for exactly these columns.
 *
 * A row the kernel wrote decodes whole and carries no `decodeError` at all, so a healthy list
 * is exactly what it was. This is the READ's half of #1587's rule — strict where work happens,
 * tolerant where evidence is read; the work half is the drain, which refuses any row carrying
 * `decodeError` rather than run a handler on it.
 *
 * Reachable without a forge: `importDump` replays a dump's rows verbatim, so a dump from
 * another world, or one edited by hand, is enough. The field-by-field mechanics are
 * `rowDecoder`'s, shared with the history and denial reads (#1636).
 */
export function platformRequestOf(row: PlatformRequestRawRow): PlatformRequestEntry {
  const shape = platformRequest.shape;
  const d = rowDecoder(`platform request row ${JSON.stringify(row.id)}`, 'PlatformRequest');
  return d.finishOr<PlatformRequest, UndecodablePlatformRequest>({
    id: d.required<PlatformRequest['id']>('id', shape.id, row.id),
    kind: d.required<string>('kind', shape.kind, row.kind),
    payload: d.json<unknown>('payload', shape.payload, row.payload, null),
    requestedBy: d.json<Actor>('requested_by', shape.requestedBy, row.requested_by, UNDECODED_REQUESTER),
    impersonation: d.json<PlatformRequest['impersonation']>('impersonation', shape.impersonation, row.impersonation, null),
    status: d.required<PlatformRequest['status']>('status', shape.status, row.status),
    attempts: d.required<number>('attempts', shape.attempts, row.attempts),
    lastError: d.nullable<string>('last_error', shape.lastError, row.last_error),
    failure: d.json<PlatformRequest['failure']>('last_failure', shape.failure, row.last_failure, null),
    result: d.json<unknown>('result', shape.result, row.result, null),
    requestedAt: d.required<PlatformRequest['requestedAt']>('requested_at', shape.requestedAt, row.requested_at),
    settledAt: d.nullable<PlatformRequest['requestedAt']>('settled_at', shape.settledAt, row.settled_at),
  }, (decodeError) => ({
    undecodable: true,
    id: storedText(row.id),
    kind: storedText(row.kind),
    status: storedText(row.status),
    attempts: storedText(row.attempts),
    requestedAt: storedText(row.requested_at),
    decodeError,
  }));
}

/**
 * A stored column as text, whatever SQLite's affinity left in it — `null` only for SQL NULL — and
 * capped the way the decoder caps any value it quotes: a stored id of any length would otherwise
 * ride into the drain's `unsettleable` ids, the sweep log on every tick, and the dashboard card.
 */
function storedText(value: unknown): string | null {
  return value === null || value === undefined ? null : capped(String(value));
}

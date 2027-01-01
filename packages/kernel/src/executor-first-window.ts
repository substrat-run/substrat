/**
 * Which events an executor drain reads for first attempts: the last day's, with the whole outbox walked
 * once a day per delivery (`EXECUTOR_WALK_PERIOD_MS`). Both scope hosts read through this.
 *
 * A drain used to walk every kept event of the executor's type to find the few with no journal row, about
 * two rows read per kept event on every visit, so an idle scope's read grew with its history. Almost
 * every first attempt is made by the emitting operation's own tail, at once; the drain is the net under it.
 *
 * Why the window misses nothing. A full walk that finds NO unattempted event writes a stamp, keyed
 * `executor-walk:<delivery>|<type>`, the walk's time `s` (`ExecutorWalkStamps`: a Durable Object keeps it
 * in `_substrat_meta`, `metaWalkStamps`; the SQLite host in memory, so a restart walks everything). That records that at `s`
 * every event of the type emitted here had a journal row. Until `s + EXECUTOR_WALK_PERIOD_MS` a drain reads
 * only events with ids at or after `now - EXECUTOR_FIRST_WINDOW_MS`, and that bound is always before `s`
 * (the window is the period plus an hour of slack for clocks), so it covers every event emitted after
 * the stamp. Every event before it already had its row. After the period, or with no stamp, the drain
 * walks everything again. A walk that finds something writes no stamp, so a backlog the drain cannot
 * clear in one visit (no room, a hold mid-pass, a lost isolate) is walked on every visit, as before,
 * until it is gone. A scope asleep, suspended or unvisited for longer than the window is past the period
 * too, so its first visit walks everything.
 *
 * Two things could make the stamp untrue, and both clear it: a load (`clearExecutorWalks` in each host's
 * load, which covers import, restore from a dump, copy and move, since a dump's events arrive with old
 * ids beside whatever journal it carries) and a re-drive. A whole-database rewind (a point-in-time
 * restore) takes the stamp back with the rows it describes, so it stays true. A pruned event leaves with
 * its journal rows. A new executor, or one moved to another type, has a key of its own, so its first
 * read walks everything.
 *
 * Inside the window a read starts later still, at the delivery's mark (`executorDeliveredKey`): a time
 * prefix below which every event of the type emitted here has its journal row. Each read that looks for
 * first attempts moves it to the oldest event it found without one, but never closer to now than
 * `EXECUTOR_MARK_SLACK_MS`, in `EXECUTOR_MARK_STEP_MS` steps, so a read walks about the last hour's
 * events rather than the day's, and the mark is written once an hour at most. The slack is for
 * an event minted before the read and committed after it. A journal row is never removed from an event
 * the outbox keeps (a retry, a dead letter and a re-drive all keep theirs; a prune takes the event with
 * it), so the mark stays true. A mark later than the slack's edge for now was written before the clock
 * stepped back, and is not read. It is held to the stamp: it is read only while the stamp allows the
 * window, the day's full walk reads from the start and sets it again, it shares the stamp's key prefix,
 * so whatever clears the stamps (a load, a re-drive) clears it too, and it leaves no dump.
 *
 * A walk that finds an event older than the stamp before it means that stamp was untrue, which should not
 * happen, and that the window could have missed the event: it logs a line and drops the stamp. The walk
 * delivers the event either way. (An event after the stamp, older than the window, is a scope that was
 * not visited for longer than the window: the walk is what the period is for, and nothing is logged.)
 * Retries are not read here: a retry has its journal row, and a host finds the due ones through
 * `_substrat_deliveries_retry_due`.
 */
import type { ScopedSql } from './scope-host.js';
import { ulidFloor } from './ulid.js';

declare const console: { warn(message: string): void };

/** How often a drain walks every kept event of an executor's type: once a day. */
export const EXECUTOR_WALK_PERIOD_MS = 24 * 60 * 60_000;

/**
 * How far back an ordinary drain reads: the period plus an hour, so the bound is always before the stamp
 * that allows it, even with an event id minted on a clock a little ahead of the reader's.
 */
export const EXECUTOR_FIRST_WINDOW_MS = EXECUTOR_WALK_PERIOD_MS + 60 * 60_000;

/**
 * How close to now a delivery's mark may come: an event minted before a read and committed after it
 * must not fall below the mark that read wrote. The window's own hour of slack.
 */
export const EXECUTOR_MARK_SLACK_MS = 60 * 60_000;

/** The mark moves in steps of this, so it is written once an hour at most, however often it is read. */
export const EXECUTOR_MARK_STEP_MS = 60 * 60_000;

/** The key prefix of a walk stamp. */
export const EXECUTOR_WALK_KEY_PREFIX = 'executor-walk:';

/** The stamp's key: one per delivery and event type. */
export const executorWalkKey = (deliveryId: string, eventType: string): string =>
  `${EXECUTOR_WALK_KEY_PREFIX}${deliveryId}|${eventType}`;

/**
 * A delivery's mark: a time prefix below which every event of the type emitted here has its journal row.
 * Under the stamps' prefix, so it is cleared, kept out of a dump and written as bookkeeping as they are.
 */
export const executorDeliveredKey = (deliveryId: string, eventType: string): string => `${executorWalkKey(deliveryId, eventType)}|delivered`;

const STAMP_SQL = `INSERT INTO _substrat_meta (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value`;
const DROP_STAMP_SQL = `DELETE FROM _substrat_meta WHERE key = ?`;
/** Every stamp: a range on the key, `;` being the character after `:`. */
const CLEAR_SQL = `DELETE FROM _substrat_meta WHERE key > 'executor-walk:' AND key < 'executor-walk;'`;

/**
 * Whether one statement is a walk stamp's own write: its text, and its key a stamp's. The scope object
 * takes these as bookkeeping: the stamp records what its drains read, not its data, so it advances no
 * write revision. The key is checked too, so no other `_substrat_meta` row is ever written past it.
 */
export const isExecutorWalkWrite = (sql: string, bindings: readonly unknown[]): boolean => {
  const s = sql.trim().replace(/\s+/g, ' ');
  if (s !== STAMP_SQL && s !== DROP_STAMP_SQL) return false;
  const key = bindings[0];
  return typeof key === 'string' && key.startsWith(EXECUTOR_WALK_KEY_PREFIX);
};

/** Drop every walk stamp in `_substrat_meta`, so the next drain of each delivery walks everything. */
export function clearExecutorWalks(sql: ScopedSql): void {
  sql.exec(CLEAR_SQL);
}

/** Where a host keeps its walk stamps: a key to the walk's time, ISO 8601. */
export interface ExecutorWalkStamps {
  get(key: string): string | null;
  set(key: string, at: string): void;
  drop(key: string): void;
}

/** The stamps in a Durable Object scope's `_substrat_meta` (one row each, about one write a day). */
export const metaWalkStamps = (sql: ScopedSql): ExecutorWalkStamps => ({
  get: (key) => sql.query<{ value: string }>(`SELECT value FROM _substrat_meta WHERE key = ?`, [key])[0]?.value ?? null,
  set: (key, at) => void sql.exec(STAMP_SQL, [key, at]),
  drop: (key) => void sql.exec(DROP_STAMP_SQL, [key]),
});

/** What one drain reads for one delivery's first attempts. */
export interface FirstAttemptBound {
  readonly deliveryId: string;
  readonly eventType: string;
  /** Whether this read walks every kept event. */
  readonly full: boolean;
  /** When the stamp that stood was written (an old one, when `full`), or null for none. */
  readonly stampedAt: number | null;
  /** The id the read starts after: '' for a full walk, else the later of the window's start and the mark (ULID time prefixes). */
  readonly after: string;
  /** The delivery's mark as it stood (`executorDeliveredKey`), or null for none. */
  readonly delivered: string | null;
  /** The window's start, whether or not this read is bounded by it. */
  readonly windowStart: string;
  readonly now: number;
}

/** The latest a mark may stand at `now`: the slack's edge, floored to a step (a ULID time prefix). */
export const markEdge = (now: number): string =>
  ulidFloor(Math.floor(Math.max(0, now - EXECUTOR_MARK_SLACK_MS) / EXECUTOR_MARK_STEP_MS) * EXECUTOR_MARK_STEP_MS).slice(0, 10);

/** The least id an event after a stamp written at `at` can have (a ULID time prefix). */
export const stampFloor = (at: number): string => ulidFloor(Math.max(0, at)).slice(0, 10);

/** The bound a drain at `now` reads by (one stamp read). */
export function firstAttemptBound(stamps: ExecutorWalkStamps, deliveryId: string, eventType: string, now: number): FirstAttemptBound {
  const stamp = stamps.get(executorWalkKey(deliveryId, eventType));
  const at = stamp === null ? Number.NaN : Date.parse(stamp);
  // NaN (no stamp, or one that does not parse) compares false, so it walks. So does a stamp in the
  // future (a clock stepped back): it would hold the walk off for the length of the step.
  const full = !(now - at >= 0 && now - at < EXECUTOR_WALK_PERIOD_MS);
  // A time prefix alone sorts before every id minted in that millisecond, so `id > prefix` keeps them.
  const windowStart = ulidFloor(Math.max(0, now - EXECUTOR_FIRST_WINDOW_MS)).slice(0, 10);
  const delivered = stamps.get(executorDeliveredKey(deliveryId, eventType));
  // A mark above the slack's edge for now was written on a clock since stepped back: an event minted
  // after the step can sort below it with no journal row, so the read starts at the window instead (and
  // the mark is written lower after it).
  const usable = delivered !== null && delivered <= markEdge(now);
  const after = full ? '' : usable && delivered > windowStart ? delivered : windowStart;
  return { deliveryId, eventType, full, stampedAt: Number.isNaN(at) ? null : at, after, delivered, windowStart, now };
}

/**
 * After a read that looked for every first attempt from its bound: move the mark to the oldest event it
 * found without a journal row (`oldest`, its id), or to the slack's edge when it found none, whichever is
 * earlier, in steps. Every event below the bound already had its row (the stamp, or the mark the read
 * started from), and every event read below the new mark had one, so the mark stays true. Written only
 * when it changes.
 */
export function moveDeliveredMark(stamps: ExecutorWalkStamps, bound: FirstAttemptBound, oldest: string | null): void {
  const edge = markEdge(bound.now);
  const found = oldest === null ? null : oldest.slice(0, 10);
  const next = found !== null && found < edge ? found : edge;
  // A bounded read never saw below where it started, so it moves the mark forward only.
  if (!bound.full && next <= bound.after) return;
  if (next !== bound.delivered) stamps.set(executorDeliveredKey(bound.deliveryId, bound.eventType), next);
}

/**
 * The outbox predicate a first-attempt read takes in place of `emittedHere`: emitted here, and after the
 * bound's start. One parameter, `bound.after`. Seeks `_substrat_outbox_type_id` from the later of the two.
 */
export const firstAttemptAfter = (alias = ''): string =>
  `${alias}id > MAX(?, COALESCE((SELECT events_through FROM _substrat_copy_origin WHERE id = 1), ''))`;

/**
 * After a full walk: stamp it where it found no event without a journal row (`oldest` null), else keep
 * walking. An event older than the window found under a stamp is logged, and the stamp dropped.
 */
export function settleFirstAttemptWalk(stamps: ExecutorWalkStamps, bound: FirstAttemptBound, oldest: string | null): void {
  if (!bound.full) return;
  const key = executorWalkKey(bound.deliveryId, bound.eventType);
  if (oldest === null) {
    stamps.set(key, new Date(bound.now).toISOString());
    return;
  }
  if (bound.stampedAt !== null && oldest < stampFloor(bound.stampedAt)) {
    console.warn(
      `substrat: the daily executor walk found a first attempt the window missed (${bound.deliveryId}, ${bound.eventType}, event ${oldest}); this drain delivers it`,
    );
    stamps.drop(key);
    stamps.drop(executorDeliveredKey(bound.deliveryId, bound.eventType));
  }
}

/**
 * The events `deliveryId` owes a first attempt or a due retry, oldest first: `SELECT o.*` rows of the
 * outbox. `firstOnly` leaves the retries out; `firstBefore` keeps only first attempts of events no later
 * than it. `now` is the clock event ids are minted by; `retryNow` (default `now`) the one retry times
 * are written by. The first attempts are read by the bound (`firstAttemptBound`), whatever `firstBefore` says,
 * so a full walk is stamped only when nothing at all is owed. The retries are read from the journal's
 * due ones (`_substrat_deliveries_retry_due`), never by walking the outbox.
 */
export function readDueExecutorRows<Row extends { id: string; occurred_at: string }>(
  sql: ScopedSql,
  stamps: ExecutorWalkStamps,
  deliveryId: string,
  eventType: string,
  { now, retryNow = now, firstOnly, firstBefore }: { now: number; retryNow?: number; firstOnly: boolean; firstBefore: string | null },
): Row[] {
  const bound = firstAttemptBound(stamps, deliveryId, eventType, now);
  const first = sql.query<Row>(
    `SELECT o.* FROM _substrat_outbox o
      LEFT JOIN _substrat_deliveries d ON d.event_id = o.id AND d.consumer_module = ?
      WHERE o.type = ? AND ${firstAttemptAfter('o.')} AND d.event_id IS NULL
      ORDER BY o.id`,
    [deliveryId, eventType, bound.after],
  );
  settleFirstAttemptWalk(stamps, bound, first[0]?.id ?? null);
  moveDeliveredMark(stamps, bound, first[0]?.id ?? null);
  const firstDue = firstBefore === null ? first : first.filter((r) => r.occurred_at <= firstBefore);
  if (firstOnly) return firstDue;
  // CROSS JOIN keeps the journal's due rows as the outer loop, so this never walks the outbox.
  const retries = sql.query<Row>(
    `SELECT o.* FROM _substrat_deliveries d CROSS JOIN _substrat_outbox o ON o.id = d.event_id
      WHERE d.next_attempt_at IS NOT NULL AND d.next_attempt_at <= ? AND d.consumer_module = ?
        AND o.type = ? AND o.id > COALESCE((SELECT events_through FROM _substrat_copy_origin WHERE id = 1), '')`,
    [new Date(retryNow).toISOString(), deliveryId, eventType],
  );
  if (retries.length === 0) return firstDue;
  return [...firstDue, ...retries].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
}

/**
 * The oldest or newest event of one delivery's type that has no journal row yet, read by the drain's bound:
 * its time, or null for none. One seek on `_substrat_outbox_type_id` in id order, which is time order
 * because every id is minted from its `occurred_at` on one rising floor (#956). `since` and `after` (a
 * commit's own events) and `dueBy` keep only events at or after, after, and at or before those times; an
 * event's id is never below its own time, so `since` and `after` also move the seek's start. The oldest
 * read of a full walk with neither settles the walk as a drain's does (`settleFirstAttemptWalk`).
 */
export function firstAttemptEdge(
  sql: ScopedSql,
  stamps: ExecutorWalkStamps,
  deliveryId: string,
  eventType: string,
  { now, edge, since = null, after = null, dueBy = null }: { now: number; edge: 'oldest' | 'newest'; since?: string | null; after?: string | null; dueBy?: string | null },
): string | null {
  const bound = firstAttemptBound(stamps, deliveryId, eventType, now);
  let start = bound.after;
  for (const t of [since, after]) {
    const ms = t === null ? Number.NaN : Date.parse(t);
    if (!Number.isNaN(ms)) start = [start, ulidFloor(Math.max(0, ms)).slice(0, 10)].reduce((a, b) => (a > b ? a : b));
  }
  const row = sql.query<{ id: string; occurred_at: string }>(
    `SELECT o.id, o.occurred_at FROM _substrat_outbox o
      LEFT JOIN _substrat_deliveries d ON d.event_id = o.id AND d.consumer_module = ?
      WHERE o.type = ? AND ${firstAttemptAfter('o.')} AND d.event_id IS NULL
        AND (? IS NULL OR o.occurred_at >= ?) AND (? IS NULL OR o.occurred_at > ?) AND (? IS NULL OR o.occurred_at <= ?)
      ORDER BY o.id ${edge === 'oldest' ? 'ASC' : 'DESC'} LIMIT 1`,
    [deliveryId, eventType, start, since, since, after, after, dueBy, dueBy],
  )[0];
  if (edge === 'oldest' && since === null && after === null && dueBy === null) {
    settleFirstAttemptWalk(stamps, bound, row?.id ?? null);
    moveDeliveredMark(stamps, bound, row?.id ?? null);
  }
  return row?.occurred_at ?? null;
}

/**
 * The walk stamps as the scope hosts use them, gathered so the kernel index carries one name for them
 * (#1978): the reads themselves are `readDueExecutorRows` and `firstAttemptEdge`.
 */
export const executorWalks = {
  /** How often a drain walks every kept event (`EXECUTOR_WALK_PERIOD_MS`). */
  periodMs: EXECUTOR_WALK_PERIOD_MS,
  /** One stamp's key. */
  key: executorWalkKey,
  /** One delivery's mark's key. */
  deliveredKey: executorDeliveredKey,
  /** Whether a statement (its text and bindings) is a stamp's own write: bookkeeping, advancing no write revision. */
  isWrite: isExecutorWalkWrite,
  /** Drop every stamp in `_substrat_meta`. */
  clear: clearExecutorWalks,
  /** The `_substrat_meta` predicate that leaves the stamps out of a dump: they describe this store's journal. */
  notInDump: `key NOT LIKE '${EXECUTOR_WALK_KEY_PREFIX}%'`,
  /** The stamps in a Durable Object scope's `_substrat_meta`. */
  inMeta: metaWalkStamps,
  firstAttemptEdge,
} as const;

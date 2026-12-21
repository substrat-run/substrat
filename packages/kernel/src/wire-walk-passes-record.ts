/**
 * The fleet walk's passes that the last confirming walk is judged from, as a record of their own (K-70).
 * `control-plane-api`'s `wireConfirmation` asks whether the newest APPLIED walk is a confirming one that
 * reached the end of the fleet, chained pass by pass back to its start (RFC wire-signing follow-on 7).
 * It read the `walkWireAuth` rows from the admin log, which may keep only a window: a walk confirmed
 * before the window would then read as unknown, and hold every flip and withdrawal it had admitted.
 *
 * The record keeps each walk row that is not a dry run (`apply` is not `false`, so a row it cannot read
 * is kept too, and read as unreadable), with the row's `after` as written, from the newest row at which
 * the judgement always stops, going newest first, onwards: a pass that starts a walk (`from` null), an
 * applied pass that is not confirming, one refused, ended in an error or with no start time, and a row
 * whose shape is not a pass's. Nothing older can change what `wireConfirmation` answers, so the record
 * stays the length of one walk, not of the log.
 *
 * Two differences from reading the log, both on the side of the walk: a dry run is not among the rows
 * read, so it no longer takes room the walk's passes need, and an unreadable row older than the walk's
 * start no longer makes the walk unknown.
 *
 * The statements below are the only writers. After every `walkWireAuth` row, in the unit that writes
 * it (`adminRecordCatchUpsOf`), an adapter adds the row just written, which is the log's newest by
 * rowid ({@link WIRE_WALK_PASSES_CATCH_UP_NEWEST}), and then drops what is older than the newest
 * stopping row ({@link WIRE_WALK_PASSES_TRIM}). On every start of the directory and after a restore it
 * runs {@link WIRE_WALK_PASSES_CATCH_UP} in place of the first: every kept row whose id is not older
 * than the record's newest stopping row, then the same trim.
 *
 * Neither selects by "newer than the newest id the record holds". An admin id is a ULID from the
 * clock of whatever wrote it, and on the hosted adapter a row can reach this log after rows with newer
 * ids: an audit a cut-over tenant object owes the log is replayed later with the id it was written
 * with, and an isolate's clock can lag another's. Such a row is no less a pass, and one that stops the
 * walk changes what `wireConfirmation` answers. So the record follows the order rows were written in
 * (rowid) to find the row it is owed, and the order they are judged in (id) for everything else. A
 * row older than the newest stopping row is never read, which is why the whole catch-up starts there,
 * and why a row the trim dropped never comes back.
 *
 * Seeding the admin id mint from the log's newest id would not do it instead: the replay above
 * recognises an owed audit by its id, so the row cannot be given a new one.
 */
import type { SwitchSql } from './system-switch.js';

export const WIRE_WALK_PASSES_DDL = `
  CREATE TABLE IF NOT EXISTS wire_walk_passes (
    admin_id  TEXT PRIMARY KEY,
    after     TEXT,
    at        TEXT NOT NULL
  );
`;

/** The admin action a fleet walk's pass is written as. */
export const WIRE_WALK_ACTION = 'walkWireAuth';

/** Not a dry run: `apply` is anything but `false`, and a row that is not JSON is kept, to read as unreadable. */
const kept = (after: string) => `CASE WHEN json_valid(${after}) THEN json_type(${after}, '$.apply') IS NOT 'false' ELSE 1 END`;

/** A row at which `wireConfirmation`, reading newest first, always stops. */
const stops = (after: string) => `CASE WHEN json_valid(${after}) THEN
    json_type(${after}, '$.apply') IS NOT 'true' OR json_type(${after}, '$.confirm') IS NOT 'true'
    OR json_type(${after}, '$.from') IS NOT 'text' OR json_type(${after}, '$.startedAt') IS NOT 'text'
    OR json_type(${after}, '$.refused') IS NOT NULL OR json_type(${after}, '$.error') IS NOT NULL
  ELSE 1 END`;

/** The record's newest stopping row; nothing older is ever read. */
const NEWEST_STOP = `COALESCE((SELECT MAX(p.admin_id) FROM wire_walk_passes p WHERE ${stops('p.after')}), '')`;

/** A start's and a restore's catch-up: every kept walk row from the record's newest stopping row on. */
export const WIRE_WALK_PASSES_CATCH_UP = `
  INSERT INTO wire_walk_passes (admin_id, after, at)
  SELECT a.id, a.after, a.at FROM _substrat_admin_log a
   WHERE a.action = '${WIRE_WALK_ACTION}' AND ${kept('a.after')}
     AND a.id >= ${NEWEST_STOP}
  ON CONFLICT (admin_id) DO NOTHING
`;

/** The in-unit catch-up: the row just written, the log's newest by rowid, if it is a kept walk row. */
export const WIRE_WALK_PASSES_CATCH_UP_NEWEST = `
  INSERT INTO wire_walk_passes (admin_id, after, at)
  SELECT a.id, a.after, a.at FROM _substrat_admin_log a
   WHERE a.rowid = (SELECT MAX(rowid) FROM _substrat_admin_log)
     AND a.action = '${WIRE_WALK_ACTION}' AND ${kept('a.after')}
  ON CONFLICT (admin_id) DO NOTHING
`;

export const WIRE_WALK_PASSES_TRIM = `
  DELETE FROM wire_walk_passes
   WHERE admin_id < (SELECT MAX(admin_id) FROM wire_walk_passes WHERE ${stops('after')})
`;

/** One walk row the record keeps. */
export interface WireWalkPassRecord {
  /** The `walkWireAuth` row it was taken from. */
  readonly adminId: string;
  /** The row's `after` as written; null for one that is not JSON. */
  readonly after: unknown;
  readonly at: string;
}

/** The most rows one read returns. */
export const WIRE_WALK_PASSES_READ_MAX = 500;

/**
 * The kept walk rows, newest first. A limit outside 1 to {@link WIRE_WALK_PASSES_READ_MAX} is refused,
 * never clamped.
 */
export function readWireWalkPasses(db: SwitchSql, limit: number): WireWalkPassRecord[] {
  if (!Number.isInteger(limit) || limit < 1 || limit > WIRE_WALK_PASSES_READ_MAX) {
    throw new RangeError(`a fleet walk pass read takes a limit of 1 to ${WIRE_WALK_PASSES_READ_MAX}`);
  }
  return db.all('SELECT admin_id, after, at FROM wire_walk_passes ORDER BY admin_id DESC LIMIT ?', limit).map((r) => {
    let after: unknown = null;
    try {
      after = typeof r['after'] === 'string' ? JSON.parse(r['after']) : null;
    } catch {
      after = null;
    }
    return { adminId: String(r['admin_id']), after, at: String(r['at']) };
  });
}

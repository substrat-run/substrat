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
 * The two catch-ups below are the only writers, run in this order. The first adds the rows newer than
 * the newest the record holds (admin ids are ULIDs in write order), so a row the second dropped never
 * comes back; the second drops what is older than the newest stopping row. Both adapters run them after
 * every `walkWireAuth` row in the unit that writes it (`adminRecordCatchUpsOf`), on every start of the
 * directory, and after a restore.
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
const KEPT = `CASE WHEN json_valid(after) THEN json_type(after, '$.apply') IS NOT 'false' ELSE 1 END`;

/** A row at which `wireConfirmation`, reading newest first, always stops. */
const STOPS = `CASE WHEN json_valid(after) THEN
    json_type(after, '$.apply') IS NOT 'true' OR json_type(after, '$.confirm') IS NOT 'true'
    OR json_type(after, '$.from') IS NOT 'text' OR json_type(after, '$.startedAt') IS NOT 'text'
    OR json_type(after, '$.refused') IS NOT NULL OR json_type(after, '$.error') IS NOT NULL
  ELSE 1 END`;

export const WIRE_WALK_PASSES_CATCH_UP = `
  INSERT INTO wire_walk_passes (admin_id, after, at)
  SELECT id, after, at FROM _substrat_admin_log
   WHERE action = '${WIRE_WALK_ACTION}' AND ${KEPT}
     AND id > COALESCE((SELECT MAX(admin_id) FROM wire_walk_passes), '')
  ON CONFLICT (admin_id) DO NOTHING
`;

export const WIRE_WALK_PASSES_TRIM = `
  DELETE FROM wire_walk_passes
   WHERE admin_id < (SELECT MAX(admin_id) FROM wire_walk_passes WHERE ${STOPS})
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

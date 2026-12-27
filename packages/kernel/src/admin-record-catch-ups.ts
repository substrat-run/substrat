/**
 * K-70: the records an admin row is the source of, by the row's action. An adapter runs these statements
 * after writing a row of that action, in the same unit (both adapters' `recordAdmin`), so the record never
 * trails its row. Every one is idempotent and moves its record only forward, which is what lets an adapter
 * also run them all on every start and after a restore ({@link ALL_ADMIN_RECORD_CATCH_UPS}): that catches
 * up a directory from before a record, and rows written by code from before it (a rollback).
 *
 * These records are why a decision can stop reading the admin log, which may keep only a window
 * (`control-plane-api`'s `ADMIN_LOG_RECORD_READERS` lists those that still do).
 */
import { OUTSIDE_CONNECTOR_RELEASE_CATCH_UPS } from './outside-connector-release-record.js';
import {
  passReceiptPriorsCatchUpAfter,
  passReceiptRelinkAfter,
  reconcileMarksCatchUpAfter,
  PASS_RECEIPT_ACTION,
  PASS_RECEIPT_PRIORS_CATCH_UP,
  PASS_RECEIPT_PRIORS_TRIM,
  PASS_RECEIPT_PRIOR_NEWEST,
  PASS_RECEIPT_RELINK,
  PASS_RECEIPT_RELINK_NEWEST,
  RECONCILE_MARKS_CATCH_UP,
  RECONCILE_MARK_ACTIONS,
  RECONCILE_MARK_NEWEST,
} from './pass-receipt-record.js';
import {
  STORE_DRIVER_ATTESTATION_ACTION,
  STORE_DRIVER_ATTESTATION_CATCH_UP,
  STORE_DRIVER_GOOD_ROLLOUT_CATCH_UP,
  STORE_DRIVER_ROLLOUT_ACTIONS,
} from './store-driver-deploy-record.js';
import { STUDIO_ADMISSION_ACTION, STUDIO_ADMISSION_CATCH_UP, STUDIO_ADMISSION_CATCH_UP_NEWEST } from './studio-admission-record.js';
import {
  WIRE_WALK_ACTION,
  WIRE_WALK_PASSES_CATCH_UP,
  WIRE_WALK_PASSES_CATCH_UP_NEWEST,
  WIRE_WALK_PASSES_TRIM,
} from './wire-walk-passes-record.js';

const ADMIN_RECORD_CATCH_UPS: Readonly<Record<string, readonly string[]>> = {
  ...Object.fromEntries(Object.entries(OUTSIDE_CONNECTOR_RELEASE_CATCH_UPS).map(([action, stmt]) => [action, [stmt]])),
  [STUDIO_ADMISSION_ACTION]: [STUDIO_ADMISSION_CATCH_UP_NEWEST],
  [STORE_DRIVER_ATTESTATION_ACTION]: [STORE_DRIVER_ATTESTATION_CATCH_UP],
  ...Object.fromEntries(STORE_DRIVER_ROLLOUT_ACTIONS.map((action) => [action, [STORE_DRIVER_GOOD_ROLLOUT_CATCH_UP]])),
  // In this order: the trim reads what the catch-up added.
  [WIRE_WALK_ACTION]: [WIRE_WALK_PASSES_CATCH_UP_NEWEST, WIRE_WALK_PASSES_TRIM],
  // A receipt's prior is taken before its scope's mark moves to the receipt itself; a switch row relinks
  // the receipt it comes before, if one is recorded already, and moves the mark.
  ...Object.fromEntries(RECONCILE_MARK_ACTIONS.map((action) => [action, [PASS_RECEIPT_RELINK_NEWEST, RECONCILE_MARK_NEWEST]])),
  [PASS_RECEIPT_ACTION]: [PASS_RECEIPT_PRIOR_NEWEST, PASS_RECEIPT_RELINK_NEWEST, RECONCILE_MARK_NEWEST, PASS_RECEIPT_PRIORS_TRIM],
};

/**
 * An in-unit catch-up that reads only the row just written, and the statement a start and a restore run
 * in its place, which reads every row of its action: a start has no row just written.
 */
const WHOLE_CATCH_UP_OF: ReadonlyMap<string, string> = new Map([
  [STUDIO_ADMISSION_CATCH_UP_NEWEST, STUDIO_ADMISSION_CATCH_UP],
  [WIRE_WALK_PASSES_CATCH_UP_NEWEST, WIRE_WALK_PASSES_CATCH_UP],
  [PASS_RECEIPT_PRIOR_NEWEST, PASS_RECEIPT_PRIORS_CATCH_UP],
  [PASS_RECEIPT_RELINK_NEWEST, PASS_RECEIPT_RELINK],
  [RECONCILE_MARK_NEWEST, RECONCILE_MARKS_CATCH_UP],
]);

/** The catch-ups a row of `action` is followed by, in its unit; none for an action no record follows. */
export const adminRecordCatchUpsOf = (action: string): readonly string[] =>
  Object.hasOwn(ADMIN_RECORD_CATCH_UPS, action) ? ADMIN_RECORD_CATCH_UPS[action]! : [];

/**
 * Every statement {@link adminRecordCatchUpsOf} answers, once each, with an in-unit statement that reads
 * only the row just written replaced by its whole counterpart: what a start and a restore run.
 */
export const ALL_ADMIN_RECORD_CATCH_UPS: readonly string[] = [
  ...new Set(Object.values(ADMIN_RECORD_CATCH_UPS).flat().map((stmt) => WHOLE_CATCH_UP_OF.get(stmt) ?? stmt)),
];

/**
 * The in-unit statements whose whole counterpart reads every receipt and mark row the log holds, each with
 * the statement a start runs in its place once the whole has run: it reads only the rows after a rowid.
 * The other whole statements read through an index on their own rare action, and stay whole.
 */
const AFTER_CATCH_UP_OF: ReadonlyMap<string, (rowid: number) => string> = new Map([
  [PASS_RECEIPT_PRIOR_NEWEST, passReceiptPriorsCatchUpAfter],
  [PASS_RECEIPT_RELINK_NEWEST, passReceiptRelinkAfter],
  [RECONCILE_MARK_NEWEST, reconcileMarksCatchUpAfter],
]);

/**
 * What a start runs in place of {@link ALL_ADMIN_RECORD_CATCH_UPS} when every row at or below `rowid` has
 * been caught up already (by an earlier start's whole pass, or in its own unit): the same statements in the
 * same order, the three that read every receipt and mark row reading only the rows after `rowid`. A row
 * written after it by code that ran no catch-up of its own (a rollback) is caught up all the same.
 */
export const adminRecordCatchUpsAfter = (rowid: number): readonly string[] => [
  ...new Set(Object.values(ADMIN_RECORD_CATCH_UPS).flat().map((stmt) => AFTER_CATCH_UP_OF.get(stmt)?.(rowid) ?? WHOLE_CATCH_UP_OF.get(stmt) ?? stmt)),
];

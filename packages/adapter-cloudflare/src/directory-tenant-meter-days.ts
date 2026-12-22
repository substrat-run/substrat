/**
 * A tenant's daily meter readings (`_substrat_meter_days`, the pass's snapshot, and
 * `_substrat_meter_days_woken`, the K-69 first wakes' beside it), as the units both stores run: the one
 * directory (`ControlPlaneDO`) and, for a tenant whose directory reads are cut over (K-68 step 3e,
 * `directory-cutover.ts`), the tenant's own `TenantDirectoryDO`. The twentieth family.
 *
 * A reading folds the tenant's own row, scopes and entitlements, which are the object's before this
 * family is (the second, ninth and eighteenth families): the object reads what it decides on, where the
 * directory's copy can lag it by a write still owed. The pass's record of each day it took
 * (`_substrat_meter_day_takes`) is the registry's and stays in the directory: the pass takes the day there,
 * over every tenant that is not cut over, and then asks each cut-over tenant's object for its row. Both
 * readings keep the first of the day, so asking again writes nothing.
 *
 * The statements are the kernel's (`meter-days.ts`); `touchedBy` names the rows, one tenant's day at a time.
 */
import {
  billingRollupHorizon,
  listMeterDayRows,
  pruneTenantMeterDayRows,
  recordPassMeterDayRow,
  recordWokenMeterDayRows,
  type MeterDayFilter,
  type WokenMeterDayResult,
} from '@substrat-run/kernel';
import type { MeterDay, TenantId } from '@substrat-run/contracts';
import { touchedBy, type TouchStore } from './directory-touched-rows.js';
import { doRedactionSql } from './sql.js';

export const METER_DAYS = '_substrat_meter_days';
export const METER_DAYS_WOKEN = '_substrat_meter_days_woken';

/** One unit of the twentieth family, as the directory hands it to a cut-over tenant's object. */
export type MeterDayOp =
  /** The tenant's row of the pass's snapshot of the UTC day of `at`. */
  | { kind: 'pass'; at: string }
  /** The tenant's first-wake reading of the UTC day of `at` (K-69). */
  | { kind: 'woken'; at: string }
  /** The tenant's rows of both tables past a retention of `months`, at most `limit` of each. */
  | { kind: 'prune'; limit: number; months: number | null };

export type MeterDayOpResult = { meterDay: WokenMeterDayResult | number };

/** Run one op in the caller's transaction. */
export function runMeterDayOp(store: TouchStore, tenantId: string, op: MeterDayOp): MeterDayOpResult {
  const tenant = tenantId as TenantId;
  const sql = doRedactionSql(store.sql);
  const dayOf = (at: string) => new Date(at).toISOString().slice(0, 10);
  switch (op.kind) {
    case 'pass':
      return {
        meterDay: touchedBy(store, [{ table: METER_DAYS, where: 'tenant_id = ? AND day = ?', params: [tenantId, dayOf(op.at)] }], () =>
          recordPassMeterDayRow(sql, { tenantId: tenant, at: op.at })),
      };
    case 'woken':
      return {
        meterDay: touchedBy(store, [{ table: METER_DAYS_WOKEN, where: 'tenant_id = ? AND day = ?', params: [tenantId, dayOf(op.at)] }], () =>
          recordWokenMeterDayRows(sql, { tenantId: tenant, at: op.at })),
      };
    case 'prune': {
      const now = Date.now();
      const horizon = billingRollupHorizon(now, op.months);
      if (horizon === null) return { meterDay: 0 };
      const expired = (table: string) => ({ table, where: 'tenant_id = ? AND day < ?', params: [tenantId, horizon] });
      return {
        meterDay: touchedBy(store, [expired(METER_DAYS), expired(METER_DAYS_WOKEN)], () =>
          pruneTenantMeterDayRows(sql, tenant, now, op.limit, op.months)),
      };
    }
    default:
      throw new Error(`unknown meter day op ${(op as { kind: string }).kind}`);
  }
}

/** The family's reads of one tenant. The filter's limit is judged before it is asked. */
export type MeterDayRead = { kind: 'list'; filter: MeterDayFilter };

export function runMeterDayRead(sql: SqlStorage, tenantId: string, q: MeterDayRead): MeterDay[] {
  switch (q.kind) {
    case 'list':
      return listMeterDayRows(doRedactionSql(sql), { ...q.filter, tenantId: tenantId as TenantId });
    default:
      throw new Error(`unknown meter day read ${(q as { kind: string }).kind}`);
  }
}

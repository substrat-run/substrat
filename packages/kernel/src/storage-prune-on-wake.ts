import type { TenantId } from '@substrat-run/contracts';
import type { RedactionSql } from './subject-redaction.js';
import { assertRowLimit } from './retention.js';
import { storageRetentionHorizon } from './storage-gauge.js';
import { directoryLakePruneVerdict, type DirectoryLakeDataset, type DirectoryLakePruneRefusal } from './directory-lake.js';

/**
 * K-69's storage prune, from the tenant's alarm (owner decision 2026-12-21, step 6). The pass's
 * `pruneScopeStorage` deletes the fleet's storage samples past `STORAGE_GAUGE_RETENTION_MONTHS` on its
 * cadence, and stays as the safety net. This deletes one tenant's, on its due-work object's wake, and
 * only when two facts stand in the same transaction as the delete:
 *
 * - **the day's meter reading is committed**: the tenant's first-wake reading of the UTC day of `at`
 *   is in `_substrat_meter_days_woken` (`recordWokenMeterDayRows`). A wake whose reading failed prunes
 *   nothing, so a sample is never gone before the reading of the day it was pruned on;
 * - **an archive copy exists**: for each of the three sample tables, the lake's own prune verdict at
 *   the retention horizon (`directoryLakePruneVerdict`): the data set captures, its backfill reached
 *   the end, and none of its rows older than the horizon is still queued. So every sample deleted here
 *   is one the lake already holds. A data set whose capture is off refuses (`not-capturing`).
 *
 * Refused, it deletes nothing and says why; the pass's prune is the net either way.
 */
export const STORAGE_SAMPLE_DATASETS = ['scope_storage', 'scope_store_storage', 'scope_attachment_storage'] as const satisfies readonly DirectoryLakeDataset[];

/**
 * Why a tenant's storage prune deleted nothing, when it was refused. `cut-over` is the hosted
 * directory's: the tenant's samples are first written to its own directory object (K-68 step 3e),
 * where nothing is captured to the lake, so the pass's prune keeps them.
 */
export type TenantStoragePruneRefusal = 'not-metered' | 'cut-over' | DirectoryLakePruneRefusal;

export interface TenantStoragePruneResult {
  /** Sample rows deleted, across the three tables. */
  pruned: number;
  /** Null when the prune ran (whether or not anything was old enough); otherwise the first guard that failed. */
  refused: TenantStoragePruneRefusal | null;
  /** The data set whose archive verdict refused, when one did. */
  dataset?: DirectoryLakeDataset;
}

export function pruneTenantScopeStorageRows(
  sql: RedactionSql,
  input: { tenantId: TenantId; at: string; limit: number },
): TenantStoragePruneResult {
  let remaining = assertRowLimit('limit', input.limit);
  const nowMs = Date.parse(input.at);
  if (!Number.isFinite(nowMs)) throw new Error(`not an instant: ${input.at}`);
  const day = new Date(nowMs).toISOString().slice(0, 10);
  const metered = sql('SELECT 1 AS m FROM _substrat_meter_days_woken WHERE day = ? AND tenant_id = ?', [day, input.tenantId]) as unknown[];
  if (metered.length === 0) return { pruned: 0, refused: 'not-metered' };
  const horizon = storageRetentionHorizon(nowMs);
  for (const dataset of STORAGE_SAMPLE_DATASETS) {
    const verdict = directoryLakePruneVerdict(sql, dataset, horizon);
    if (verdict.refused !== null) return { pruned: 0, refused: verdict.refused, dataset };
  }
  for (const table of ['_substrat_scope_storage', '_substrat_scope_store_storage', '_substrat_scope_attachment_storage']) {
    if (remaining === 0) break;
    remaining -= sql(
      `DELETE FROM ${table} WHERE rowid IN
         (SELECT rowid FROM ${table} WHERE tenant_id = ? AND day < ? ORDER BY day LIMIT ?) RETURNING 1`,
      [input.tenantId, horizon, remaining],
    ).length;
  }
  return { pruned: input.limit - remaining, refused: null };
}

import { LAKE_LITERAL, type PlatformActorId } from '@substrat-run/contracts';
import {
  DIRECTORY_LAKE_ARCHIVED,
  DIRECTORY_LAKE_DATASETS,
  directoryLakeWindowStart,
  verifyAdminArchive,
  type AdminArchiveUnverified,
  type DirectoryLakeDataset,
  type DirectoryLakeDatasetSpec,
  type DirectoryLakePruneVerdict,
  type DirectoryLakeWindows,
  type HostAdmin,
} from '@substrat-run/kernel';
import { DirectoryLakeMismatchError, lakeKeyLiteral } from './directory-lake-reads.js';
import type { LakeQueryEngine } from './lake-gateway.js';

/**
 * K-70's census (the owner's decision of 2026-12-08 on #3481): before anything is pruned from the
 * directory on the strength of its lake copy, a read-only walk proves the lake holds every row the
 * prune would delete. The prune's own verdict (`directoryLakePruneVerdict`) cannot see two facts,
 * because the directory does not hold them:
 *
 * - **which lake a finished backfill went into.** A lake table recreated without the capture reset
 *   still reads as backfilled in the directory; its old keys are simply not in the lake.
 * - **whether the stream committed what it confirmed.** A confirmed batch licensed deleting the
 *   outbox rows; a row the stream never wrote into the table is missing from the lake.
 *
 * Both show up the same way: a key the directory holds before the cut that the lake does not. So the
 * census reads the keys of exactly the rows a prune would delete (same cut, same order,
 * `readDirectoryLakeCensus`), one page at a time, and asks the lake which of them it holds. It writes
 * nothing; each page records its two reads (the directory's and the lake's) in the access log.
 *
 * A data set is ready for its prune when a walk from `after = 0` to `done` found nothing `missing`
 * and the verdict refuses nothing. Reading that is a person's step; the prune switch is set after it.
 *
 * **The admin log is checked to the row, not to the key** (K-70, the owner's decision of 2026-12-21: the
 * archive is verified before anything is pruned). Its lake row is a projection, so holding the key proves
 * nothing about the archive. For it the census reads each row whole from the directory and every version
 * the lake holds, opens the sealed `_archive` with the directory's key and compares it with the row
 * (`verifyAdminArchive`). A row held but not proven is in `unarchived`, with why. The pass's prune of the
 * admin log does the same before it deletes anything (`adminArchiveLakeOf`).
 *
 * A key of several columns (the day-keyed rollups) ships as a JSON array of its parts. The array's own
 * characters are outside the lake's literal alphabet, so its parts are judged one by one and the
 * literal is written from them (`lakeKeyLiteral`).
 */

/** The most keys one census page checks: one lake query of `row_key IN (…)`. */
export const DIRECTORY_LAKE_CENSUS_PAGE_MAX = 200;

/**
 * How many lake rows a page may answer per key before the page is refused as unreadable. A key has
 * one version per capture or backfill that shipped it, a few at most; the query's LIMIT is this many
 * times the keys asked, and an answer that fills it may have cut a key off, so it proves nothing.
 */
const VERSIONS_PER_KEY = 8;

const LAKE_TABLE = 'kernel.directory';

export type DirectoryLakeCensusRefusal = 'unsupported' | 'no-lake' | 'key-outside-alphabet' | 'answer-full';

export class DirectoryLakeCensusRefused extends Error {
  constructor(readonly reason: DirectoryLakeCensusRefusal, message: string) {
    super(message);
    this.name = 'DirectoryLakeCensusRefused';
  }
}

export interface DirectoryLakeCensusInput {
  dataset: DirectoryLakeDataset;
  /** The cut; the directory's window start (`directoryLakeWindowStart`) by default. */
  before?: string;
  after: number;
  limit: number;
}

export interface DirectoryLakeCensusResult {
  dataset: DirectoryLakeDataset;
  /** The prune's own verdict at this cut, read with the page. */
  verdict: DirectoryLakePruneVerdict;
  after: number;
  /** How many of the directory's rows before the cut this page checked. */
  checked: number;
  /** Those the lake does not hold, each with its own time. Empty on a page that proves its rows. */
  missing: { rowKey: string; at: string }[];
  /**
   * The admin log only: rows the lake holds whose sealed whole copy did not prove out (no `_archive`,
   * shredded, not opening, or not the directory's row), each with why. ABSENT for every other data set.
   * A page proves its admin rows only when `missing` and this are both empty.
   */
  unarchived?: { rowKey: string; at: string; reason: AdminArchiveUnverified }[];
  /** Where the next page starts (`after`), or null when this page read nothing. */
  next: number | null;
  /** Whether this page reached the last row before the cut. */
  done: boolean;
}

export interface DirectoryLakeCensusDeps {
  admin: HostAdmin;
  actor: PlatformActorId;
  lake: LakeQueryEngine | undefined;
  nowMs: number;
  /** The data sets pruned to a window of their own, so the default cut is theirs (the admin log's, K-70). */
  windows?: DirectoryLakeWindows;
}

export async function censusDirectoryLake(deps: DirectoryLakeCensusDeps, input: DirectoryLakeCensusInput): Promise<DirectoryLakeCensusResult> {
  const { admin, actor, lake } = deps;
  if (!admin.directoryLakeCensus) throw new DirectoryLakeCensusRefused('unsupported', 'this host keeps no directory outbox to the lake');
  if (!lake) throw new DirectoryLakeCensusRefused('no-lake', 'this control plane has no lake query engine, so the census has nothing to count against');
  if (input.limit > DIRECTORY_LAKE_CENSUS_PAGE_MAX) {
    throw new DirectoryLakeCensusRefused('answer-full', `a census page checks at most ${DIRECTORY_LAKE_CENSUS_PAGE_MAX} keys`);
  }
  const before = input.before ?? directoryLakeWindowStart(input.dataset, deps.nowMs, deps.windows?.[input.dataset]);
  const archived = input.dataset === DIRECTORY_LAKE_ARCHIVED;
  if (archived && !admin.openAdminArchive) throw new DirectoryLakeCensusRefused('unsupported', 'this host cannot open the admin archive, so the census cannot prove it');
  const page = archived
    ? await admin.directoryLakeCensus(actor, input.dataset, before, input.after, input.limit, { whole: true })
    : await admin.directoryLakeCensus(actor, input.dataset, before, input.after, input.limit);
  const result = { dataset: input.dataset, verdict: page.verdict, after: input.after, next: page.next, done: page.done };
  if (page.rows.length === 0) return { ...result, checked: 0, missing: [], ...(archived ? { unarchived: [] } : {}) };

  const versions = await lakeVersionsOf(admin, actor, lake, input.dataset, [...new Set(page.rows.map((r) => r.rowKey))], archived, {
    until: before, after: input.after, limit: input.limit,
  });
  const missing = page.rows.filter((r) => !versions.has(r.rowKey)).map(({ rowKey, at }) => ({ rowKey, at }));
  if (!archived) return { ...result, checked: page.rows.length, missing };
  const held = page.rows.filter((r) => versions.has(r.rowKey));
  const verdict = await verifyAdminArchive(held, versions, (items) => admin.openAdminArchive!(actor, items));
  return { ...result, checked: page.rows.length, missing, unarchived: verdict.unverified };
}

/**
 * The lake's versions of each key asked for: the `row` column of each, or, without `withRow`, an empty
 * list (the key is held). One query; refused when an answer may have cut a key off. Records the lake read.
 */
async function lakeVersionsOf(
  admin: HostAdmin,
  actor: PlatformActorId,
  lake: LakeQueryEngine,
  dataset: DirectoryLakeDataset,
  keys: readonly string[],
  withRow: boolean,
  params: Record<string, unknown>,
): Promise<Map<string, string[]>> {
  const spec: DirectoryLakeDatasetSpec = DIRECTORY_LAKE_DATASETS[dataset];
  const literals = keys.map((key) => lakeKeyLiteral(key, spec.key.length));
  if (literals.includes(null)) {
    throw new DirectoryLakeCensusRefused('key-outside-alphabet', `a ${dataset} key is outside the lake's literal alphabet, so it cannot be asked for`);
  }
  const cap = keys.length * VERSIONS_PER_KEY;
  const query =
    `SELECT dataset, row_key${withRow ? ', row' : ''} FROM ${LAKE_TABLE} WHERE dataset = '${dataset}' ` +
    `AND row_key IN (${literals.join(', ')}) LIMIT ${cap + 1}`;
  const held = new Map<string, string[]>();
  try {
    const answered = await lake.query(query);
    for (const raw of answered) {
      if (raw['dataset'] !== dataset) throw new DirectoryLakeMismatchError(`data set ${dataset}`);
    }
    if (answered.length > cap) {
      throw new DirectoryLakeCensusRefused('answer-full', `the lake answered more versions than ${VERSIONS_PER_KEY} a key; ask again with a smaller limit`);
    }
    for (const raw of answered) {
      const key = String(raw['row_key']);
      const list = held.get(key) ?? [];
      if (withRow) {
        const row = raw['row'];
        list.push(typeof row === 'string' ? row : JSON.stringify(row ?? null));
      }
      held.set(key, list);
    }
  } finally {
    await admin.recordDelegatedRead(actor, {
      method: 'lakeDirectory',
      tenantId: null,
      scopeId: null,
      params: { dataset, ...params },
      resultCount: held.size,
    });
  }
  return held;
}

/**
 * K-70: the pass's lookup for the admin log's prune (`DirectoryLakeSweepOptions.adminArchiveLake`): every
 * version the lake holds of each admin key, as its `row` column, read from the same table the census reads.
 * Each lookup records its lake read.
 */
export function adminArchiveLakeOf(
  admin: HostAdmin,
  actor: PlatformActorId,
  lake: LakeQueryEngine,
): (rowKeys: readonly string[]) => Promise<ReadonlyMap<string, readonly string[]>> {
  return (rowKeys) => lakeVersionsOf(admin, actor, lake, DIRECTORY_LAKE_ARCHIVED, rowKeys, true, { prune: true, keys: rowKeys.length });
}

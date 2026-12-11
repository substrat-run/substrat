import { LAKE_LITERAL, type PlatformActorId } from '@substrat-run/contracts';
import {
  DIRECTORY_LAKE_DATASETS,
  type DirectoryLakeDataset,
  type DirectoryLakeDatasetSpec,
  type DirectoryLakePruneVerdict,
  type HostAdmin,
} from '@substrat-run/kernel';
import { DirectoryLakeMismatchError, directoryWindowStart } from './directory-lake-reads.js';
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
  /** The cut; the directory's window start (`DIRECTORY_LAKE_WINDOW_DAYS` before now) by default. */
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
}

/**
 * A row key as a SQL string literal, or null when the lake's alphabet does not hold it. A key of one
 * column is its value. A key of several is a JSON array of text parts as `json_array` writes it, and
 * is asked for only when it is exactly that: the number of parts the data set's key has, each empty
 * (a rollup's "no scope", "no object") or inside the alphabet, and nothing else in the text. What is
 * added to the checked parts is then `[`, `]`, `"` and `,` alone, none of which can end the literal.
 */
export function lakeKeyLiteral(rowKey: string, columns: number): string | null {
  if (columns === 1) return LAKE_LITERAL.test(rowKey) ? `'${rowKey}'` : null;
  let parts: unknown;
  try {
    parts = JSON.parse(rowKey);
  } catch {
    return null;
  }
  if (!Array.isArray(parts) || parts.length !== columns) return null;
  if (!parts.every((p) => typeof p === 'string' && (p === '' || LAKE_LITERAL.test(p)))) return null;
  return JSON.stringify(parts) === rowKey ? `'${rowKey}'` : null;
}

export async function censusDirectoryLake(deps: DirectoryLakeCensusDeps, input: DirectoryLakeCensusInput): Promise<DirectoryLakeCensusResult> {
  const { admin, actor, lake } = deps;
  if (!admin.directoryLakeCensus) throw new DirectoryLakeCensusRefused('unsupported', 'this host keeps no directory outbox to the lake');
  if (!lake) throw new DirectoryLakeCensusRefused('no-lake', 'this control plane has no lake query engine, so the census has nothing to count against');
  const spec: DirectoryLakeDatasetSpec = DIRECTORY_LAKE_DATASETS[input.dataset];
  if (input.limit > DIRECTORY_LAKE_CENSUS_PAGE_MAX) {
    throw new DirectoryLakeCensusRefused('answer-full', `a census page checks at most ${DIRECTORY_LAKE_CENSUS_PAGE_MAX} keys`);
  }
  const before = input.before ?? directoryWindowStart(deps.nowMs);
  const page = await admin.directoryLakeCensus(actor, input.dataset, before, input.after, input.limit);
  const result = { dataset: input.dataset, verdict: page.verdict, after: input.after, next: page.next, done: page.done };
  if (page.rows.length === 0) return { ...result, checked: 0, missing: [] };

  const keys = [...new Set(page.rows.map((r) => r.rowKey))];
  const literals = keys.map((key) => lakeKeyLiteral(key, spec.key.length));
  if (literals.includes(null)) {
    throw new DirectoryLakeCensusRefused('key-outside-alphabet', `a ${input.dataset} key is outside the lake's literal alphabet, so it cannot be asked for`);
  }
  const cap = keys.length * VERSIONS_PER_KEY;
  const query =
    `SELECT dataset, row_key FROM ${LAKE_TABLE} WHERE dataset = '${input.dataset}' ` +
    `AND row_key IN (${literals.join(', ')}) LIMIT ${cap + 1}`;
  let held = new Set<string>();
  try {
    const answered = await lake.query(query);
    for (const raw of answered) {
      if (raw['dataset'] !== input.dataset) throw new DirectoryLakeMismatchError(`data set ${input.dataset}`);
    }
    if (answered.length > cap) {
      throw new DirectoryLakeCensusRefused('answer-full', `the lake answered more versions than ${VERSIONS_PER_KEY} a key; ask again with a smaller limit`);
    }
    held = new Set(answered.map((raw) => String(raw['row_key'])));
  } finally {
    await admin.recordDelegatedRead(actor, {
      method: 'lakeDirectory',
      tenantId: null,
      scopeId: null,
      params: { dataset: input.dataset, until: before, after: input.after, limit: input.limit },
      resultCount: held.size,
    });
  }
  return { ...result, checked: page.rows.length, missing: page.rows.filter((r) => !held.has(r.rowKey)) };
}

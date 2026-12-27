import type { AccessLogMethod, AdminAction } from '@substrat-run/contracts';
import { ACCESS_LOG_LAKE_KEEP, ADMIN_LOG_LAKE_KEEP } from './directory-lake-keep.js';

/**
 * What of an admin- or access-log row the directory lake may hold (#3481, option A).
 *
 * The capture triggers copy a row whole (`directory-lake.ts`), and the admin log's `before`/`after`
 * and the access log's `params` are whatever a writer handed them: ids and statuses mostly, but also
 * an external identity's subject id, a staff member's typed reason, a scope's or a team's name, a
 * connection's label, the SQL text of a staff query, an error's text. The lake is a copy no erasure
 * reaches, so it gets a **projection** of those three columns: for each action (each read method),
 * the paths it may keep, and nothing else. A field a writer adds later is dropped until a reviewed
 * change names it here. Every other column ships as it is: ids, the action or method, the times,
 * `on_behalf_of` (principal and tenant ids, K-42's stamp) and `caused_by` (an event id).
 *
 * So the lake's copy of these two data sets is not the record. The directory keeps the whole row and
 * the access log's R2 batches (K-24) keep theirs. The admin log is never pruned from the directory
 * on the strength of its lake copy (`DIRECTORY_LAKE_PROJECTED`); the access log is, to the window,
 * by the owner's decision of 2026-12-08 (#3481), which the control plane's prune switch applies.
 *
 * **A path** names object keys joined by `.`. Where the value at a key is an array, the rest of the
 * path applies to each element. A path that ends keeps the value there whole, whatever it is, so a
 * projection names leaves, not containers that might hold text. Where a value is not the shape the
 * path expects (a string where an object was expected), it is dropped.
 *
 * **Fail closed.** A column that does not parse (the access log cuts `params` at 500 characters, so
 * a long one may not), an action or method with no entry (a row written by code since removed), or a
 * key no path names is dropped. A row that lost anything says so: `_lake.dropped` lists the columns
 * (never the keys, which can be data), and `_lake.projection` is this table's version.
 */
export const DIRECTORY_LAKE_PROJECTION_VERSION = 1;

/**
 * The free-text columns of the two failure logs, which never leave the directory (#3481, step 5): an
 * operation's failure message and its upstream reference, and a sweep run's error. They quote whatever an
 * upstream, a module or a person wrote, and the lake is a copy no erasure reaches. The capture triggers do
 * not copy them (`notShipped` in `DIRECTORY_LAKE_DATASETS`), and `projectDirectoryLakeRow` drops them from a
 * row queued before that, so a row an older trigger queued, or one a rolled-back version queues, ships
 * without them too. Every other column ships: ids, the operation and stage, the code and the fingerprint
 * (`opsFailureFingerprint`, built from the operation, stage and code, never from the text), the times.
 */
export const DIRECTORY_LAKE_UNSHIPPED_TEXT = {
  ops_failures: ['message', 'reference'],
  sweep_runs: ['error'],
} as const satisfies Record<string, readonly string[]>;

/**
 * The data sets whose lake row is a projection, and so whose lake copy is not the whole record: the
 * admin and access logs (their JSON columns, kept per action and per method) and the two failure logs
 * (their text, `DIRECTORY_LAKE_UNSHIPPED_TEXT`). The directory keeps the whole row of each, and is pruned
 * of one on the strength of its lake copy only where an owner decided it (the access log, 2026-12-08).
 */
export const DIRECTORY_LAKE_PROJECTED = ['admin_log', 'access_log', 'ops_failures', 'sweep_runs'] as const;

/** The paths of one JSON column a projection keeps. */
export type LakeKeep = readonly string[];

/** One admin action's projection: the paths of `before` and of `after` the lake may hold. */
export interface AdminLakeKeep {
  before: LakeKeep;
  after: LakeKeep;
}

type KeepTree = true | { [key: string]: KeepTree };

// Null-prototype nodes, so a lookup finds only the names a policy added: an own `__proto__` or
// `constructor` key in a column must read as unnamed, never as `Object.prototype`.
const node = (): { [key: string]: KeepTree } => Object.create(null) as { [key: string]: KeepTree };

function treeOf(keep: LakeKeep): KeepTree | null {
  if (keep.length === 0) return null;
  const root = node();
  for (const path of keep) {
    const parts = path.split('.');
    if (parts.some((p) => p === '')) throw new Error(`directory lake projection: malformed path ${JSON.stringify(path)}`);
    let at = root;
    for (let i = 0; i < parts.length; i++) {
      const part = parts[i]!;
      if (i === parts.length - 1) {
        at[part] = true;
        break;
      }
      const next = at[part];
      if (next === true) break; // a shorter path already keeps the whole value
      at = at[part] = next ?? node();
    }
  }
  return root;
}

/** `value` with only the paths of `tree` kept; `dropped` is whether anything was left out. */
function project(value: unknown, tree: KeepTree): { value: unknown; dropped: boolean } {
  if (tree === true) return { value, dropped: false };
  if (value === null || value === undefined) return { value: null, dropped: false };
  if (Array.isArray(value)) {
    let dropped = false;
    const kept = value.map((e) => {
      const r = project(e, tree);
      dropped ||= r.dropped;
      return r.value;
    });
    return { value: kept, dropped };
  }
  if (typeof value !== 'object') return { value: null, dropped: true };
  const source = value as Record<string, unknown>;
  const out: Record<string, unknown> = {};
  let dropped = false;
  for (const key of Object.keys(source)) {
    // Never assigned through: `out['__proto__'] = …` would set the prototype, not a key.
    if (key === '__proto__') {
      dropped = true;
      continue;
    }
    const sub = tree[key];
    if (sub === undefined) {
      dropped = true;
      continue;
    }
    const r = project(source[key], sub);
    out[key] = r.value;
    dropped ||= r.dropped;
  }
  return { value: out, dropped };
}

/**
 * One JSON column, held as JSON text (or null, as the table stores it), through `keep`. Returns the
 * projected text and whether anything was dropped. A column with nothing kept ships as null.
 */
export function projectLakeColumn(text: unknown, keep: LakeKeep | undefined): { text: string | null; dropped: boolean } {
  if (text === null || text === undefined) return { text: null, dropped: false };
  const tree = keep === undefined ? null : treeOf(keep);
  if (tree === null) return { text: null, dropped: true };
  let parsed: unknown;
  try {
    parsed = typeof text === 'string' ? JSON.parse(text) : text;
  } catch {
    return { text: null, dropped: true };
  }
  const r = project(parsed, tree);
  return { text: r.value === null ? null : JSON.stringify(r.value), dropped: r.dropped };
}

const hasOwn = <T extends object>(table: T, key: string): key is Extract<keyof T, string> =>
  Object.prototype.hasOwnProperty.call(table, key);

/**
 * A captured row (the JSON object text the trigger wrote, or a backfill page's) as the lake may hold
 * it. Data sets other than `DIRECTORY_LAKE_PROJECTED` pass through unchanged; the two failure logs lose their text.
 */
export function projectDirectoryLakeRow(dataset: string, rowText: string): string {
  if (dataset === 'ops_failures' || dataset === 'sweep_runs') {
    // The text is left out whether or not this row holds it: a row the trigger queued since has none,
    // and one queued before has it. `_lake.dropped` names the columns either way, so a reader of the lake
    // can tell an absent column from a lost one.
    const row = JSON.parse(rowText) as Record<string, unknown>;
    for (const column of DIRECTORY_LAKE_UNSHIPPED_TEXT[dataset]) delete row[column];
    row['_lake'] = { projection: DIRECTORY_LAKE_PROJECTION_VERSION, dropped: [...DIRECTORY_LAKE_UNSHIPPED_TEXT[dataset]] };
    return JSON.stringify(row);
  }
  if (dataset !== 'admin_log' && dataset !== 'access_log') return rowText;
  const row = JSON.parse(rowText) as Record<string, unknown>;
  const dropped: string[] = [];
  const put = (column: string, keep: LakeKeep | undefined) => {
    const r = projectLakeColumn(row[column], keep);
    row[column] = r.text;
    if (r.dropped) dropped.push(column);
  };
  if (dataset === 'admin_log') {
    const action = String(row['action']);
    const keep = hasOwn(ADMIN_LOG_LAKE_KEEP, action) ? ADMIN_LOG_LAKE_KEEP[action as AdminAction] : undefined;
    put('before', keep?.before);
    put('after', keep?.after);
  } else {
    const method = String(row['method']);
    put('params', hasOwn(ACCESS_LOG_LAKE_KEEP, method) ? ACCESS_LOG_LAKE_KEEP[method as AccessLogMethod] : undefined);
  }
  row['_lake'] = { projection: DIRECTORY_LAKE_PROJECTION_VERSION, dropped };
  return JSON.stringify(row);
}

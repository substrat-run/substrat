/**
 * Restore one tenant's directory object from its export (D-78, rfc/tenant-scale.md §13): the second
 * recovery tool, for when point-in-time restore (`directory-object-rewind.ts`) cannot help: the object is
 * gone or empty, or the point is further back than the 30 days it reaches. It is an import into a fresh
 * object under a new epoch, as `importDump` is for the one directory.
 *
 * - **A fresh object.** A tenant's object is addressed by the tenant's id, so the fresh one is the same
 *   address with nothing in it. An object that holds rows is refused; `force` empties it first, in the
 *   transaction that loads the export, and the answer carries the bookmark that undoes the restore.
 * - **Its own export only.** The key must be one of this tenant's, and the body must say the same tenant
 *   and jurisdiction. A table or a column with data that this object does not have is refused, never
 *   dropped.
 * - **What is loaded:** the tables placed in a tenant's object, the lake's data sets apart (no export
 *   carries them, and the rows the object holds stay), and the crossings, merged: one the object holds is
 *   kept, since it is newer than the export.
 * - **What is not:** how the object stands with the others (`OBJECT_OWN`): the dual-write's versions and
 *   parked changes, what it owes the directory and the registry, its export and bookmark state. Restoring
 *   those would repeat old work, or skip new: a ledger number the directory has already applied would hide
 *   a later write. The object's next number is therefore above the last one the directory applied.
 * - **An erasure is never undone** (#37). A subject erased after the export was taken still has a working
 *   key in it, so every erasure this object or the directory knows of is laid over what was loaded.
 * - **A new epoch** (#1713), later than any this object or the export names, so a deployment orders what
 *   the restored object sends it after everything it heard before.
 *
 * While the one directory is still every tenant's record (K-68, until step 3f), it decides and this
 * object is its copy: a tenant that is cut over is refused, since its object holds writes the directory
 * applies afterwards. Flip it off first. What the directory wrote since the export is sent again by the
 * backfill, which fills this tenant anew (`DirectoryBackfill.fillAgain`); a row the directory removed
 * since stays, and the comparison (step 3d) counts it as extra. Only the backfill refills: where it is off
 * (`DIRECTORY_BACKFILL`, which needs `DIRECTORY_MIRROR`), nothing does, and the answer's `refill` says so.
 */
import type { Jurisdiction, ScopeDumpTable } from '@substrat-run/contracts';
import { DIRECTORY_LAKE_DATASETS, STORAGE_SAMPLE_DATASETS, storageRetentionHorizon } from '@substrat-run/kernel';
import {
  DIRECTORY_EXPORT_BUCKET_BINDING,
  DIRECTORY_OBJECT_EXPORT_FORMAT,
  DIRECTORY_OBJECT_EXPORT_PREFIX,
  exportedTables,
  tenantExportPrefix,
} from './directory-object-export.js';

/** The prefix of a refusal, so the directory can tell a refusal from a failure across the hop. */
export const DIRECTORY_OBJECT_RESTORE_REFUSED = 'directory object restore refused: ';

function refuse(why: string): never {
  throw new Error(`${DIRECTORY_OBJECT_RESTORE_REFUSED}${why}`);
}

const CROSSINGS = '_substrat_directory_crossings';
/** Tables that say how this object stands with others, not what the tenant has: never loaded. */
const OBJECT_OWN: ReadonlySet<string> = new Set([
  '_substrat_directory_self', '_substrat_directory_bookmarks', '_substrat_directory_schema',
  '_substrat_directory_outbox', '_substrat_directory_capture', '_substrat_directory_archive', '_substrat_directory_prune_cursor',
  'directory_mirror_rows', 'directory_mirror_parked', 'directory_mirror_removed', 'directory_mirror_releases', 'directory_mirror_owed', 'directory_mirror_owed_seq',
]);

/**
 * Tables an export carried before they became lake data sets, which no new export carries (D-78): the
 * storage gauge's samples, since K-69 step 6. A restore still loads them from an export that holds them,
 * replacing the object's own rows of that table, so an export taken before the change restores whole. An
 * export without them leaves the object's samples as they are.
 *
 * Only the samples still inside retention load (`day >= storageRetentionHorizon(now)`): an older export can
 * hold samples the directory has since pruned, by the tenant's wake (K-69) or the pass's net, and a restore
 * that brought them back would hold rows the prune has judged gone. So restore and prune agree on which
 * samples may exist. A table whose every exported sample is past retention is not replaced at all.
 */
const FORMERLY_EXPORTED: ReadonlySet<string> = new Set(STORAGE_SAMPLE_DATASETS.map((d) => DIRECTORY_LAKE_DATASETS[d].table));

/** The account's bucket, as a restore reads it. */
export interface ExportReader {
  list(prefix: string): Promise<string[]>;
  /** The gzipped body, or null where there is none. */
  get(key: string): Promise<ReadableStream | null>;
}

/**
 * The bucket a jurisdiction's exports are written to in the account (`DIRECTORY_EXPORT_BUCKET_BINDING`), or
 * null where none is bound. Needs no switch: an old export is still one. A tenant in a jurisdiction is read
 * from its own jurisdiction's bucket only, never from `global`'s (D-78).
 */
export function directoryObjectExportReaderOf(env: unknown, jurisdiction: Jurisdiction = 'global'): ExportReader | null {
  const bucket = Reflect.get((env ?? {}) as object, DIRECTORY_EXPORT_BUCKET_BINDING[jurisdiction]) as R2Bucket | undefined;
  if (!bucket) return null;
  return {
    list: async (prefix) => (await bucket.list({ prefix })).objects.map((o) => o.key),
    get: async (key) => (await bucket.get(key))?.body ?? null,
  };
}

export interface DirectoryObjectRestoreInput {
  /** One of this tenant's exports, by its whole key. */
  key: string;
  /** Empty an object that holds rows first. */
  force?: boolean;
}

/** An erased subject (#37): its key is a tombstone, whatever an export says. */
export interface ErasedSubject {
  scopeId: string;
  subjectId: string;
  at: string;
}

/** The tenant's erased subjects, as a store of `_substrat_subject_keys` holds them. */
export const erasedSubjectsIn = (sql: SqlStorage, tenantId: string): ErasedSubject[] =>
  sql.exec('SELECT scope_id, subject_id, shredded_at FROM _substrat_subject_keys WHERE tenant_id = ? AND shredded_at IS NOT NULL', tenantId)
    .toArray().map((r) => ({ scopeId: String(r.scope_id), subjectId: String(r.subject_id), at: String(r.shredded_at) }));

export interface DirectoryObjectRestored {
  key: string;
  /** When the export was taken: what the tenant's object now says is true as of then. */
  capturedAt: string;
  /** Rows loaded, per table that had any. */
  rows: Record<string, number>;
  /** The epoch the restored object is in. */
  epoch: number;
  /** The storage just before the restore (a forced rewind to it undoes this), or null without point-in-time recovery. */
  undo: string | null;
}

/**
 * Whether a restore or a rewind will have the backfill send again what the directory wrote after the point
 * (the directory adds it to the answer). `asked: true` names the tables it sends, the ones
 * `DIRECTORY_BACKFILL` names that the mirror copies; a table outside them stays at the point. `asked: false`
 * says why and what a person must do: until then the object holds the point alone, short of every later write.
 */
export type DirectoryRefill = { asked: true; tables: string[] } | { asked: false; why: string };

interface ExportBody {
  format: string;
  kind: string;
  tenantId: string | null;
  jurisdiction: string;
  capturedAt: string;
  tables: ScopeDumpTable[];
}

/** A tenant's exports in the account, newest first: what a restore can name. */
export async function listTenantExports(reader: ExportReader, tenantId: string, jurisdiction: Jurisdiction): Promise<string[]> {
  return (await reader.list(tenantExportPrefix(tenantId, jurisdiction))).sort().reverse();
}

/** The export a restore names, read and judged to be this tenant's. */
export async function readTenantExport(reader: ExportReader, tenantId: string, jurisdiction: Jurisdiction, key: string): Promise<ExportBody> {
  if (!key.startsWith(tenantExportPrefix(tenantId, jurisdiction))) refuse(`${key.startsWith(DIRECTORY_OBJECT_EXPORT_PREFIX) ? 'the export is another object’s' : 'not an export’s key'}`);
  const stream = await reader.get(key);
  if (!stream) refuse('no export has that key');
  const text = await new Response(stream!.pipeThrough(new DecompressionStream('gzip'))).text();
  const body = JSON.parse(text) as ExportBody;
  if (body.format !== DIRECTORY_OBJECT_EXPORT_FORMAT) refuse(`the export's format is ${String(body.format)}, not ${DIRECTORY_OBJECT_EXPORT_FORMAT}`);
  if (body.kind !== 'tenant' || body.tenantId !== tenantId || body.jurisdiction !== jurisdiction) refuse('the export’s body names another object');
  return body;
}

/** An exported cell as SQLite takes it: the export's `cellOf`, undone. */
function valueOf(cell: unknown): SqlStorageValue {
  if (typeof cell !== 'object' || cell === null) return cell as SqlStorageValue;
  const base64 = Reflect.get(cell, '$bytes');
  if (typeof base64 !== 'string') refuse('the export holds a value this restore cannot read');
  return Uint8Array.from(atob(base64 as string), (c) => c.charCodeAt(0)).buffer;
}

/**
 * Load an export into the object, in the caller's one transaction. `placed` is every table placed in a
 * tenant's object. Every refusal throws before the first write, or rolls the caller's transaction back.
 *
 * #37: this per-tenant load keeps the subject-key tombstones across it. The scopes' erasure epochs, the owed
 * erasures, the erasures owed to dependents and the admin-archive key tombstones are decided by the directory,
 * whose whole restore holds them all (`reapplyKeyTombstones`); this load holds them too before any of these
 * families moves to the object.
 */
export function loadTenantExport(
  sql: SqlStorage,
  body: ExportBody,
  placed: ReadonlySet<string>,
  options: { force: boolean; owedAbove: number; erased: readonly ErasedSubject[]; nowMs: number },
): { rows: Record<string, number>; epoch: number } {
  const count = (table: string): number => Number(sql.exec(`SELECT COUNT(*) AS n FROM "${table}"`).one().n);
  if (count('directory_mirror_owed') > 0) refuse('this object still owes the directory writes it made first');
  const tables = exportedTables(sql).filter((t) => placed.has(t) && !OBJECT_OWN.has(t));
  // An older export's samples, only those still inside retention: the prune's horizon decides what may exist.
  const horizon = storageRetentionHorizon(options.nowMs);
  const exported = body.tables.map((table) => {
    if (!FORMERLY_EXPORTED.has(table.name)) return table;
    const day = table.columns.indexOf('day');
    if (day < 0) refuse(`the export holds ${table.name} without its day`);
    return { ...table, rows: table.rows.filter((row) => typeof row[day] === 'string' && (row[day] as string) >= horizon) };
  });
  // A table an older export still carries is replaced too, so the force guard counts it as well.
  const formerly = [...FORMERLY_EXPORTED].filter((t) => placed.has(t) && exported.some((b) => b.name === t && b.rows.length > 0));
  if (!options.force) {
    const held = [...tables, ...formerly].find((t) => count(t) > 0);
    if (held) refuse(`this object holds rows (${held}): force to replace everything in it`);
  }
  const here = new Set([...tables, ...formerly, CROSSINGS]);
  // Parents may load after children; the references are checked when the transaction commits.
  sql.exec('PRAGMA defer_foreign_keys = ON');
  const epochOf = (): number => Number(sql.exec(`SELECT revision FROM lifecycle_revisions WHERE subject = 'directory:epoch'`).toArray()[0]?.revision ?? 0);
  const before = epochOf();
  const tenantId = body.tenantId!;
  const erased = [...options.erased, ...erasedSubjectsIn(sql, tenantId)];
  for (const table of [...tables, ...formerly]) sql.exec(`DELETE FROM "${table}"`);
  // The versions and the parked changes were of the rows just replaced.
  sql.exec('DELETE FROM directory_mirror_rows');
  sql.exec('DELETE FROM directory_mirror_parked');

  const rows: Record<string, number> = {};
  for (const table of exported) {
    if (OBJECT_OWN.has(table.name) || table.rows.length === 0) continue;
    if (!here.has(table.name)) refuse(`the export holds rows of ${table.name}, which this object does not have`);
    const known = new Set(sql.exec(`SELECT name FROM pragma_table_info(?)`, table.name).toArray().map((c) => String(c.name)));
    const kept = table.columns.map((name, at) => ({ name, at })).filter(({ name, at }) => {
      if (known.has(name)) return true;
      if (table.rows.some((row) => row[at] !== null)) refuse(`the export holds ${table.name}.${name}, which this object does not have`);
      return false;
    });
    const insert = `INSERT ${table.name === CROSSINGS ? 'OR IGNORE ' : ''}INTO "${table.name}" (${kept.map((c) => `"${c.name}"`).join(', ')}) VALUES (${kept.map(() => '?').join(', ')})`;
    for (const row of table.rows) sql.exec(insert, ...kept.map((c) => valueOf(row[c.at])));
    rows[table.name] = table.rows.length;
  }

  for (const e of erased) {
    sql.exec(
      `INSERT INTO _substrat_subject_keys (scope_id, subject_id, tenant_id, key_id, wrapped_dek, created_at, shredded_at) VALUES (?, ?, ?, NULL, NULL, ?, ?)
       ON CONFLICT (scope_id, subject_id) DO UPDATE SET key_id = NULL, wrapped_dek = NULL, shredded_at = COALESCE(shredded_at, excluded.shredded_at)`,
      e.scopeId, e.subjectId, tenantId, e.at, e.at,
    );
  }

  const epoch = Math.max(before + 1, epochOf() + 1, options.nowMs);
  sql.exec(`INSERT OR REPLACE INTO lifecycle_revisions (subject, revision) VALUES ('directory:epoch', ?)`, epoch);
  sql.exec(
    `INSERT INTO directory_mirror_owed_seq (id, seq) VALUES (1, ?) ON CONFLICT (id) DO UPDATE SET seq = MAX(seq, excluded.seq)`,
    options.owedAbove,
  );
  return { rows, epoch };
}

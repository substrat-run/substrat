import type { SealedSecret } from './secret-box.js';
import type { SubjectKeyRecords, SubjectKeyRow } from './subject-keys.js';
import type { RedactionSql } from './subject-redaction.js';
import type { DirectoryLakeRow } from './directory-lake.js';

/**
 * K-70, the admin log's whole archive in the lake (the owner's decision of 2026-12-08 on #3481).
 *
 * The lake's copy of an admin row is a projection (`directory-lake-projection.ts`): its `before` and
 * `after` keep only the paths a reviewer named, because the lake is a copy no erasure reached. So the
 * directory keeps every admin row whole, and is never windowed on that copy. This file adds the part
 * the projection drops, in a form an erasure DOES reach: beside the projection, each admin row's lake
 * row carries the whole source row, sealed under its owner's archive key (`_archive`). The projection
 * stays readable to the lake's readers; the sealed row is readable only with the key, which lives in
 * the directory and never in the lake.
 *
 * **Whose key.** One per tenant (`tenant:<id>`), for the rows that name a tenant, and one for the
 * platform (`platform`), for those that name none. An admin row's free text is whatever a writer
 * handed it: a staff member's reason, a team's name, an identity provider's subject id. No one key per
 * person can be read off a row, so the archive is erased per owner: shredding a tenant's key makes
 * every archived row of that tenant unreadable, in every lake file that holds it, at once. The
 * directory's own copy of the admin log is never erased (K-23), so this reaches further than it does.
 * What triggers a shred (a tenant's deletion, an erasure request) is not decided here.
 *
 * **The key store is the subject keys' (#37), one level up.** The crypto, the wrapping by the host's
 * `SecretBox` and the tombstone rule (a shredded owner is never minted a key again) are
 * `createSubjectKeys`'s, over this table instead of `_substrat_subject_keys`, whose keys are a scope's
 * subjects'. The keys live in the directory and travel in its backups, so a directory restored to a
 * point before a shred keeps the tombstones the replaced directory holds, as it does a subject's; a
 * restore onto an empty directory carries the copy's own tombstones, and the erasures after the copy are
 * re-applied from the admin log (K-37 limit 5).
 *
 * **Off by default.** The sweep seals only with `archiveAdminLog` (`DIRECTORY_LAKE_ADMIN_ARCHIVE=on` on
 * the control plane). Off, an admin lake row is the projection alone, as before. On, a row is never
 * shipped without its archive: a batch whose seal fails ships nothing and stays queued, and a host
 * whose box has no key fails every such batch, rather than ship a row the archive would be missing.
 */

/** The version of `_archive`'s shape. */
export const DIRECTORY_LAKE_ARCHIVE_VERSION = 1;

/** The data set whose lake rows carry a sealed whole copy when the archive is on. */
export const DIRECTORY_LAKE_ARCHIVED = 'admin_log' as const;

/**
 * The directory's archive keys: one row per owner, the data key wrapped by the host's `SecretBox`. A
 * shred clears `key_id` and `wrapped_dek` and stamps `shredded_at`, KEEPING the row as the tombstone
 * that stops a later seal from minting the owner a working key again. A literal with no comments and no
 * interpolation, because `lint:spine-ddl` inlines it as written.
 */
export const ADMIN_ARCHIVE_KEYS_DDL = `
  CREATE TABLE IF NOT EXISTS _substrat_admin_archive_keys (
    owner        TEXT PRIMARY KEY,
    key_id       TEXT,
    wrapped_dek  TEXT,
    created_at   TEXT NOT NULL,
    shredded_at  TEXT
  );`;

/** The owner a row of the admin log is archived under: its tenant, or the platform. */
export const adminArchiveOwnerOf = (tenantId: string | null): string => (tenantId === null ? 'platform' : `tenant:${tenantId}`);

/** Whether `owner` is one `adminArchiveOwnerOf` can name. */
export const isAdminArchiveOwner = (owner: string): boolean => owner === 'platform' || /^tenant:[^\s]+$/.test(owner);

interface KeyRow {
  owner: string;
  key_id: string | null;
  wrapped_dek: string | null;
  shredded_at: string | null;
}

const rowOf = (r: KeyRow): SubjectKeyRow => ({ keyId: r.key_id, wrappedDek: r.wrapped_dek, shreddedAt: r.shredded_at });

/**
 * The archive keys' storage port over a directory's SQL, for `createSubjectKeys`: the owner stands
 * where a subject stands. Synchronous, as the directory's SQL is in both adapters.
 */
/** `SubjectKeyRecords`, answered at once: the directory's SQL is synchronous in both adapters. */
export interface AdminArchiveKeyRecords extends SubjectKeyRecords {
  read(owner: string): SubjectKeyRow | undefined;
  readMany(owners: readonly string[]): ReadonlyMap<string, SubjectKeyRow>;
  insert(owner: string, row: { keyId: string; wrappedDek: string; createdAt: string }): void;
  tombstone(owner: string, at: string): { existed: boolean };
}

export function adminArchiveKeyRecords(sql: RedactionSql): AdminArchiveKeyRecords {
  return {
    read: (owner) => {
      const [r] = sql(`SELECT owner, key_id, wrapped_dek, shredded_at FROM _substrat_admin_archive_keys WHERE owner = ?`, [owner]) as KeyRow[];
      return r ? rowOf(r) : undefined;
    },
    readMany: (owners) => {
      const rows = sql(
        `SELECT owner, key_id, wrapped_dek, shredded_at FROM _substrat_admin_archive_keys WHERE owner IN (SELECT value FROM json_each(?))`,
        [JSON.stringify(owners)],
      ) as KeyRow[];
      return new Map(rows.map((r) => [r.owner, rowOf(r)]));
    },
    // `OR IGNORE`: a racing seal or a shred that got there first decides; `createSubjectKeys` reads back.
    insert: (owner, row) => {
      sql(
        `INSERT OR IGNORE INTO _substrat_admin_archive_keys (owner, key_id, wrapped_dek, created_at, shredded_at) VALUES (?, ?, ?, ?, NULL)`,
        [owner, row.keyId, row.wrappedDek, row.createdAt],
      );
    },
    // A tombstone for an owner never sealed too, so a later seal cannot mint one either.
    tombstone: (owner, at) => {
      const [held] = sql(`SELECT wrapped_dek FROM _substrat_admin_archive_keys WHERE owner = ?`, [owner]) as { wrapped_dek: string | null }[];
      sql(
        `INSERT INTO _substrat_admin_archive_keys (owner, key_id, wrapped_dek, created_at, shredded_at) VALUES (?, NULL, NULL, ?, ?)
           ON CONFLICT (owner) DO UPDATE SET key_id = NULL, wrapped_dek = NULL, shredded_at = COALESCE(shredded_at, excluded.shredded_at)`,
        [owner, at, at],
      );
      return { existed: held !== undefined && held.wrapped_dek !== null };
    },
  };
}

/** One owner's whole rows to seal, positionally. */
export interface AdminArchiveSealItem {
  owner: string;
  plaintext: string;
}

/**
 * What an archived lake row carries under `_archive`: the owner and the sealed whole source row, or,
 * for an owner whose key was shredded before the row shipped, `shredded: true` and no ciphertext.
 */
export type DirectoryLakeArchiveCell =
  | { version: number; owner: string; keyId: string; ciphertext: string }
  | { version: number; owner: string; shredded: true };

/**
 * Seal each admin row's whole source row (`whole`, read with `{ whole: true }`) under its owner's key
 * and put it in the lake row as `_archive`. Every other data set passes through unchanged, and `whole`
 * leaves no row this returns. One `seal` call for the whole batch. Throws, so the batch stays queued,
 * when an admin row came without its whole copy (a directory still on the code before this one) or the
 * seal answered the wrong number of cells.
 */
export async function sealAdminArchive(
  rows: readonly DirectoryLakeRow[],
  seal: (items: readonly AdminArchiveSealItem[]) => Promise<readonly (SealedSecret | null)[]>,
): Promise<{ rows: DirectoryLakeRow[]; archived: number; shredded: number }> {
  const at: number[] = [];
  const items: AdminArchiveSealItem[] = [];
  rows.forEach((r, i) => {
    if (r.dataset !== DIRECTORY_LAKE_ARCHIVED) return;
    if (typeof r.whole !== 'string') {
      throw new Error(`directory lake archive: admin row ${r.rowKey} came without its whole copy, so it would ship unarchived`);
    }
    at.push(i);
    items.push({ owner: adminArchiveOwnerOf(r.tenantId), plaintext: r.whole });
  });
  const sealed = items.length > 0 ? await seal(items) : [];
  if (sealed.length !== items.length) throw new Error(`directory lake archive: ${items.length} rows sealed into ${sealed.length} cells`);
  const out = rows.map(({ whole: _whole, ...r }) => r);
  let shredded = 0;
  at.forEach((i, n) => {
    const owner = items[n]!.owner;
    const cell = sealed[n] ?? null;
    if (cell === null) shredded += 1;
    const archive: DirectoryLakeArchiveCell = cell === null
      ? { version: DIRECTORY_LAKE_ARCHIVE_VERSION, owner, shredded: true }
      : { version: DIRECTORY_LAKE_ARCHIVE_VERSION, owner, keyId: cell.keyId, ciphertext: cell.ciphertext };
    const row = JSON.parse(out[i]!.row) as Record<string, unknown>;
    row['_archive'] = archive;
    out[i] = { ...out[i]!, row: JSON.stringify(row) };
  });
  return { rows: out, archived: items.length - shredded, shredded };
}

/** One sealed archive cell to open: the owner whose key sealed it, and the envelope. */
export interface AdminArchiveOpenItem {
  owner: string;
  keyId: string;
  ciphertext: string;
}

/**
 * Why an admin row older than the cut is not proven archived, so the prune keeps it (K-70, the owner's
 * decision of 2026-12-21: the archive is verified before anything is pruned):
 *
 * - `no-whole`: the directory handed the row without its whole copy or its rowid (a directory on the
 *   code before this one), so there is nothing to compare with or to name.
 * - `missing`: the lake holds no version of the row's key.
 * - `no-archive`: the lake holds the key, but no version carries `_archive` for the row's owner: it
 *   reached the lake as its projection only.
 * - `shredded`: every archived version says the owner's key was shredded before it shipped.
 * - `unopenable`: no sealed version opens with the directory's keys (the key was shredded since, or
 *   the cell was sealed by another directory's key).
 * - `differs`: a sealed version opens, and what it holds is not the directory's row.
 */
export type AdminArchiveUnverified = 'no-whole' | 'missing' | 'no-archive' | 'shredded' | 'unopenable' | 'differs';

/** An admin row a prune or a census would take, as the directory hands it (`readDirectoryLakeCensus` with `whole`). */
export interface AdminArchiveCandidate {
  seq?: number;
  rowKey: string;
  at: string;
  tenantId?: string | null;
  whole?: string;
}

export interface AdminArchiveVerification {
  /** The rowids whose sealed copy in the lake opens to the directory's own row, in the order given. */
  verified: number[];
  /** The rest, each with why. */
  unverified: { rowKey: string; at: string; reason: AdminArchiveUnverified }[];
}

/**
 * Prove, row by row, that the lake holds each admin row whole: a version of its key carries `_archive`
 * under the row's own owner, and that cell, opened with the directory's key, is the directory's row.
 * `lake` holds, per row key, the `row` column of every version the lake answered. `open` opens the
 * cells positionally (`HostAdmin.openAdminArchive`), `null` for one it cannot; it is called once, and
 * not at all when no row has a cell to open.
 *
 * Only what this returns as `verified` may be pruned (`pruneDirectoryLakeWindow`). Anything it cannot
 * read is unverified rather than thrown, so one bad version keeps its own row and no other.
 */
export async function verifyAdminArchive(
  rows: readonly AdminArchiveCandidate[],
  lake: ReadonlyMap<string, readonly string[]>,
  open: (items: readonly AdminArchiveOpenItem[]) => Promise<readonly (string | null)[]>,
): Promise<AdminArchiveVerification> {
  const items: AdminArchiveOpenItem[] = [];
  const plans: ({ reason: AdminArchiveUnverified } | { cells: number[] })[] = rows.map((r) => {
    if (r.seq === undefined || typeof r.whole !== 'string') return { reason: 'no-whole' };
    const versions = lake.get(r.rowKey) ?? [];
    if (versions.length === 0) return { reason: 'missing' };
    const owner = adminArchiveOwnerOf(r.tenantId ?? null);
    const cells: number[] = [];
    let shredded = false;
    for (const text of versions) {
      const cell = archiveCellOf(text);
      if (!cell || cell.owner !== owner) continue;
      if ('shredded' in cell) {
        shredded = true;
        continue;
      }
      cells.push(items.length);
      items.push({ owner, keyId: cell.keyId, ciphertext: cell.ciphertext });
    }
    if (cells.length > 0) return { cells };
    return { reason: shredded ? 'shredded' : 'no-archive' };
  });
  const opened = items.length > 0 ? await open(items) : [];
  if (opened.length !== items.length) throw new Error(`directory lake archive: ${items.length} cells opened into ${opened.length}`);
  const out: AdminArchiveVerification = { verified: [], unverified: [] };
  rows.forEach((r, i) => {
    const plan = plans[i]!;
    if ('reason' in plan) {
      out.unverified.push({ rowKey: r.rowKey, at: r.at, reason: plan.reason });
      return;
    }
    const texts = plan.cells.map((n) => opened[n] ?? null).filter((t): t is string => t !== null);
    if (texts.some((t) => sameArchivedRow(t, r.whole!))) out.verified.push(r.seq!);
    else out.unverified.push({ rowKey: r.rowKey, at: r.at, reason: texts.length === 0 ? 'unopenable' : 'differs' });
  });
  return out;
}

/** The `_archive` cell of one lake version's `row` text, or null when it has none it can read. */
function archiveCellOf(text: string): DirectoryLakeArchiveCell | null {
  let row: unknown;
  try {
    row = JSON.parse(text);
  } catch {
    return null;
  }
  const cell = (row as { _archive?: unknown } | null)?._archive as Record<string, unknown> | undefined;
  if (!cell || typeof cell !== 'object' || cell['version'] !== DIRECTORY_LAKE_ARCHIVE_VERSION || typeof cell['owner'] !== 'string') return null;
  if (cell['shredded'] === true) return { version: DIRECTORY_LAKE_ARCHIVE_VERSION, owner: cell['owner'], shredded: true };
  if (typeof cell['keyId'] !== 'string' || typeof cell['ciphertext'] !== 'string') return null;
  return { version: DIRECTORY_LAKE_ARCHIVE_VERSION, owner: cell['owner'], keyId: cell['keyId'], ciphertext: cell['ciphertext'] };
}

/**
 * Whether a row the archive sealed is the directory's row now: the same value in every column. A column
 * the table gained after the seal counts as the same when the directory holds null in it; any other
 * difference, in either direction, is a different row.
 */
function sameArchivedRow(sealed: string, current: string): boolean {
  let a: Record<string, unknown>;
  let b: Record<string, unknown>;
  try {
    a = JSON.parse(sealed) as Record<string, unknown>;
    b = JSON.parse(current) as Record<string, unknown>;
  } catch {
    return false;
  }
  if (!a || !b || typeof a !== 'object' || typeof b !== 'object') return false;
  for (const k of new Set([...Object.keys(a), ...Object.keys(b)])) {
    if (JSON.stringify(a[k] ?? null) !== JSON.stringify(b[k] ?? null)) return false;
  }
  return true;
}

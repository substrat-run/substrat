import { LAKE_LITERAL, type AdminLogEntry, type PlatformActorId } from '@substrat-run/contracts';
import { DIRECTORY_LAKE_ARCHIVE_VERSION, DIRECTORY_LAKE_ARCHIVED, adminArchiveOwnerOf, type HostAdmin } from '@substrat-run/kernel';
import { DirectoryLakeMismatchError, adminLogEntryOfLakeRow } from './directory-lake-reads.js';
import type { LakeQueryEngine } from './lake-gateway.js';

/**
 * K-70: a staff read that opens one admin row's whole archive in the lake. The lake's copy of an admin
 * row is its projection (#3481); with `DIRECTORY_LAKE_ADMIN_ARCHIVE=on` each version the pass ships also
 * carries the whole row sealed under its owner's archive key (`_archive`). Once the admin log is windowed,
 * a row before the window is read everywhere as its projection; this is the one read that answers it
 * whole, for staff, one row at a time (`GET /directory-lake/admin-archive/:id`).
 *
 * **Only the newest version is opened.** The lake may hold several versions of a key (a retried batch, a
 * backfill beside a capture, a row queued again after it shipped). The read takes the newest, by
 * `captured_at` then `seq` as every directory lake read does, and opens that one or none: an older sealed
 * copy never answers for a newer version that carries no seal or a different one, so nothing a later
 * version replaced comes back through this read.
 *
 * **What it answers.** `opened`, with the whole row, when the newest version's cell is sealed under the
 * owner the row names (its tenant, or the platform), opens with the directory's key
 * (`HostAdmin.openAdminArchive`, recorded in the access log) and is the row asked for. Otherwise the
 * projection alone, with why: `missing` (the lake holds no version), `no-archive` (the newest version
 * carries no cell under the row's owner), `shredded` (it says the owner's key was shredded before it
 * shipped), `unopenable` (the directory's keys do not open it: shredded since, or another directory's),
 * `differs` (it opens to something other than this row). It writes nothing but its access rows.
 */

/** How many versions of one key the read accepts before it refuses rather than guess which is newest. */
const VERSIONS_MAX = 8;

const LAKE_TABLE = 'kernel.directory';

export type AdminArchiveReadStatus = 'opened' | 'missing' | 'no-archive' | 'shredded' | 'unopenable' | 'differs';

/**
 * Why the read answers nothing: the host or the control plane cannot (`unsupported`, `no-lake`), the id
 * cannot be asked for (`key-outside-alphabet`), or the lake's versions do not say which is newest
 * (`answer-full`: more than it reads; `unordered`: a version whose `captured_at` is not a time, or whose
 * `seq` is present and not a number).
 */
export type AdminArchiveReadRefusal = 'unsupported' | 'no-lake' | 'key-outside-alphabet' | 'answer-full' | 'unordered';

export class AdminArchiveReadRefused extends Error {
  constructor(readonly reason: AdminArchiveReadRefusal, message: string) {
    super(message);
    this.name = 'AdminArchiveReadRefused';
  }
}

export interface AdminArchiveReadResult {
  id: string;
  status: AdminArchiveReadStatus;
  /** When the directory queued the version read; null when the lake holds none. */
  capturedAt: string | null;
  /** That version as its projection, the row every other read answers; null when the lake holds none. */
  projection: AdminLogEntry | null;
  /** The whole row, opened from the sealed copy; set only when `status` is `opened`. */
  entry: AdminLogEntry | null;
}

export interface AdminArchiveReadDeps {
  admin: HostAdmin;
  actor: PlatformActorId;
  lake: LakeQueryEngine | undefined;
}

/**
 * A version's `seq`: a backfilled version ships none (`backfillDirectoryLake`), and ranks lowest, as in every
 * other directory lake read. One that is present but not a number is NaN, and refused.
 */
const seqOf = (v: unknown): number =>
  v === null || v === undefined || v === '' ? -1 : typeof v === 'number' ? v : typeof v === 'string' ? Number(v) : Number.NaN;
const capturedMsOf = (v: unknown): number => (typeof v === 'number' ? v : typeof v === 'string' ? Date.parse(v) : Number.NaN);
const objectOf = (v: unknown): Record<string, unknown> | null => {
  try {
    const o: unknown = typeof v === 'string' ? JSON.parse(v) : v;
    return o !== null && typeof o === 'object' && !Array.isArray(o) ? (o as Record<string, unknown>) : null;
  } catch {
    return null;
  }
};

export async function readAdminArchive(deps: AdminArchiveReadDeps, id: string): Promise<AdminArchiveReadResult> {
  const { admin, actor, lake } = deps;
  if (!admin.openAdminArchive) throw new AdminArchiveReadRefused('unsupported', 'this host cannot open the admin archive');
  if (!lake) throw new AdminArchiveReadRefused('no-lake', 'this control plane has no lake query engine, so it has no archive to read');
  if (!LAKE_LITERAL.test(id)) throw new AdminArchiveReadRefused('key-outside-alphabet', 'the id is outside the lake\'s literal alphabet, so it cannot be asked for');

  const query =
    `SELECT dataset, row_key, captured_at, seq, row FROM ${LAKE_TABLE} WHERE dataset = '${DIRECTORY_LAKE_ARCHIVED}' ` +
    `AND row_key = '${id}' LIMIT ${VERSIONS_MAX + 1}`;
  let answered: readonly Record<string, unknown>[] = [];
  try {
    answered = await lake.query(query);
    for (const raw of answered) {
      if (raw['dataset'] !== DIRECTORY_LAKE_ARCHIVED || raw['row_key'] !== id) throw new DirectoryLakeMismatchError(`admin row ${id}`);
    }
  } finally {
    await admin.recordDelegatedRead(actor, {
      method: 'lakeDirectory',
      tenantId: null,
      scopeId: null,
      params: { dataset: DIRECTORY_LAKE_ARCHIVED, id },
      resultCount: answered.length > 0 ? 1 : 0,
    });
  }
  if (answered.length > VERSIONS_MAX) {
    throw new AdminArchiveReadRefused('answer-full', `the lake holds more than ${VERSIONS_MAX} versions of ${id}, so the newest cannot be told`);
  }
  if (answered.length === 0) return { id, status: 'missing', capturedAt: null, projection: null, entry: null };

  // A version whose order does not parse would compare false against every other, leaving whichever row
  // the engine answered first as "newest", which may be an older sealed copy. So it is refused instead:
  // a `captured_at` that is not a time, or a `seq` that is there and not a number. A missing `seq` is a
  // backfilled version's, and ranks below a captured one of the same time.
  const ordered = answered.map((raw) => ({ raw, at: capturedMsOf(raw['captured_at']), seq: seqOf(raw['seq']) }));
  if (ordered.some((v) => !Number.isFinite(v.at) || !Number.isFinite(v.seq))) {
    throw new AdminArchiveReadRefused('unordered', `a lake version of ${id} has no readable captured_at or seq, so the newest cannot be told`);
  }
  let newestAt = ordered[0]!;
  for (const v of ordered.slice(1)) {
    if (v.at > newestAt.at || (v.at === newestAt.at && v.seq > newestAt.seq)) newestAt = v;
  }
  const newest = newestAt.raw;
  const row = objectOf(newest['row']);
  if (!row) throw new Error(`directory lake: the newest version of admin row ${id} is not a row`);
  const capturedAt = new Date(newestAt.at).toISOString();
  const { _archive: rawCell, ...projected } = row;
  const projection = adminLogEntryOfLakeRow(projected);
  const answer = (status: AdminArchiveReadStatus, entry: AdminLogEntry | null = null): AdminArchiveReadResult =>
    ({ id, status, capturedAt, projection, entry });

  const owner = adminArchiveOwnerOf(projection.tenantId);
  const cell = objectOf(rawCell);
  if (!cell || cell['version'] !== DIRECTORY_LAKE_ARCHIVE_VERSION || cell['owner'] !== owner) return answer('no-archive');
  if (cell['shredded'] === true) return answer('shredded');
  if (typeof cell['keyId'] !== 'string' || typeof cell['ciphertext'] !== 'string') return answer('no-archive');

  const [opened] = await admin.openAdminArchive(actor, [{ owner, keyId: cell['keyId'], ciphertext: cell['ciphertext'] }]);
  if (opened === null || opened === undefined) return answer('unopenable');
  const whole = objectOf(opened);
  if (!whole || whole['id'] !== id || (whole['tenant_id'] ?? null) !== projection.tenantId) return answer('differs');
  try {
    return answer('opened', adminLogEntryOfLakeRow(whole));
  } catch {
    return answer('differs');
  }
}

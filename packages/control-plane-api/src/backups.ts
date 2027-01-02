/**
 * The scope-backup write seam (#493) — where a reap's recoverable copy goes.
 *
 * A reap frees a scope's Durable Object storage because Cloudflare never garbage-
 * collects a DO, and it is irreversible. Before #493 the operator had to REMEMBER to
 * take a copy first, from a different surface; this seam is what makes "a reap always
 * leaves a recoverable copy" a property of the route instead of a habit.
 *
 * Why a dump and not a snapshot fork. The obvious cheap move — `orchestratedSnapshot`
 * before the reap — does not survive the case the flow exists for. A fork is provisioned
 * INSIDE the vertical's own deployment and activated, so (a) its bytes live in the very
 * deployment a retirement is about to delete, and (b) it counts as a live scope in
 * `countScopesForVertical`, which means it re-blocks the `deleteVertical` the reap was
 * clearing. A dump leaves the deployment entirely, and `POST …/restore` already loads one
 * back, so export→store→restore is the round trip that actually closes.
 *
 * A backup is written a page at a time (#2839), as a paged copy moves a scope (#2450): a scope
 * past one Durable Object RPC (32 MiB) or one isolate cannot be read, held or stored whole.
 *
 * Provider-neutral by the same posture as `ObservabilityReader` and `DeployVerticalFn`:
 * the contract lives here, an implementation lives in its own module (`r2-backups.ts` for
 * Cloudflare R2), and the host injects one. A backup is addressed by (tenant, scope,
 * capturedAt) rather than by a store-shaped key, so the key scheme stays the store's
 * private business and no caller can build a path into someone else's tenant.
 *
 * Fidelity is deliberately FULL, never masked (#493). A masked dump has its PII redacted,
 * so restoring one produces a structurally-valid but factually wrong scope — a backup that
 * cannot restore is a false promise, and the promise is the whole point. This is not the
 * §6 governed pull: the bytes go platform→platform and are never handed to a caller, which
 * is why the export route's masking default does not apply here.
 */

import { ControlPlaneError } from '@substrat-run/control-plane-client';
import type {
  DirectoryBackup,
  DirectoryCopyByReference,
  DirectoryCopyReferenceSummary,
  DirectoryCopyReferenceTable,
  DirectoryCopyTableSize,
  DirectoryDump,
  PlatformActorId,
  ScopeBackup,
  ScopeDump,
  ScopeDumpChange,
  ScopeDumpPageTable,
  ScopeDumpTable,
  ScopeId,
  TenantId,
} from '@substrat-run/contracts';
import type { HostAdmin } from '@substrat-run/kernel';

// `ScopeBackup` — the metadata shape a stored copy reports — is a WIRE shape (the reap
// response, the backups list, the console's table), so it lives in `contracts` beside
// `scopeDump` rather than here. Re-exported for callers that only import this seam.
export type { ScopeBackup, DirectoryBackup };

/** A dump without its tables: what a backup holds beside its entries. */
export type ScopeDumpHeader = Omit<ScopeDump, 'tables'>;

/**
 * One stored part of a backup (#2839): a page of the scope's export, or a batch of the writes
 * the scope took while its pages were read. Read in order, the entries are the dump, exactly as
 * a paged copy stages it (#2450), so no single call or object ever holds the whole scope.
 */
export type ScopeBackupScopeEntry =
  | { kind: 'page'; tables: ScopeDumpPageTable[] }
  | { kind: 'changes'; tables: ScopeDumpChange[] };

/** Any stored part: a scope's, or a page of one of its stores' chains (D-69). */
export type ScopeBackupEntry = ScopeBackupScopeEntry | { kind: 'store-page'; tables: ScopeDumpPageTable[] };

/**
 * One scope store as a backup holds it (D-69): its chain's pages as `store-page` entries under a
 * stage of their own, in chain order, read at `revision`. The manifest lists these in place of the
 * header's inline `stores`, so neither the manifest nor any call holds a store whole.
 */
export interface ScopeBackupStoreEntries {
  binding: string;
  driver: string;
  stageId: string;
  entries: number;
  revision: string;
}

/**
 * A held backup as a restore reads it: its header, how many entries hold its tables, and each
 * entry, read in the order it was written. `storeEntries` names its stores held in pages; a backup
 * written before them carries its stores inline in `header.stores`, and lists none here.
 */
export interface StoredScopeBackup {
  header: ScopeDumpHeader;
  entries: number;
  entry(index: number): Promise<ScopeBackupScopeEntry>;
  storeEntries: ScopeBackupStoreEntries[];
  /** Which plugin the copy is of, where it is one's (`ScopeBackup.inside`). */
  inside?: ScopeBackup['inside'];
  /** Page `seq` of a store's chain, as `storeEntries` names it. */
  storePage(store: Pick<ScopeBackupStoreEntries, 'stageId'>, seq: number): Promise<ScopeDumpPageTable[]>;
}

/**
 * A copy that was written and did not read back as it was written (#4698): an entry missing, changed or
 * unreadable, or a manifest unlike the one filed. Thrown by a store's `commit`; the copy is not kept.
 */
export class CopyUnverified extends Error {
  constructor(readonly what: string) {
    super(`the copy did not read back as it was written: ${what}`);
    this.name = 'CopyUnverified';
  }
}

/** A copy a retirement relies on that is too large to read back inside one commit: it was not checked, so it is not relied on. */
export class CopyReadBackOverBudget extends Error {
  constructor(readonly entries: number, readonly max: number) {
    super(`the copy holds ${entries} entries, more than the ${max} that can be read back in one step, so it was not checked`);
    this.name = 'CopyReadBackOverBudget';
  }
}

/** Per stage id: the entries written in order from 0, and their bytes. */
export type ScopeBackupWritten = Record<string, { entries: number; bytes: number }>;

/**
 * One backup being written. Entries are written under a stage, the copy's attempt: a copy that
 * starts again discards its stage and writes the next one. Nothing is a backup until `commit`.
 */
export interface ScopeBackupWriter {
  /** Store entry `seq` of `stageId`. Writing the same one again replaces it. */
  put(stageId: string, seq: number, entry: ScopeBackupEntry): Promise<void>;
  /** Drop a stage's entries. Best effort: retention reaches whatever is left. */
  discard(stageId: string): Promise<void>;
  /**
   * What this writer has written, per stage: how many entries in order from 0, and their bytes. A
   * backup that a job finishes (D-69) hands this to `begin` in the next invocation, so its commit
   * still knows every entry was written and how large the backup is.
   */
  written(): ScopeBackupWritten;
  /**
   * Make the stage's first `entries` entries the backup, with each store's entries beside them, and
   * return its metadata. Durable before it returns: the reap's whole guarantee is that this resolved
   * before any byte was wiped.
   */
  commit(input: { stageId: string; entries: number; tables: number; storeEntries: readonly ScopeBackupStoreEntries[]; verified?: true }): Promise<ScopeBackup>;
  /**
   * Read `limit` of the entries a commit would name, from `from`, as the commit reads them back, and answer where it got
   * to: a copy job reads a large copy in steps of its own, then commits with `verified`. Rejects as `verify` does.
   */
  readBack?(input: { stageId: string; entries: number; storeEntries: readonly ScopeBackupStoreEntries[] }, window: { from: number; limit: number }): Promise<{ next: number; total: number }>;
}

export interface ScopeBackupStore {
  /** Start writing one full-fidelity backup. Nothing is listed or read until its `commit`. */
  /**
   * `written`: what an earlier writer of this same backup wrote (`ScopeBackupWriter.written`).
   * `expiresAt` (K-79): when the store deletes this copy, filed before its first entry is stored, so
   * even a copy that never finished goes then. Without it the copy is kept while its scope lives.
   * `erasureEpoch`: the scope's erasure epoch, read before the copy's first page and kept in its manifest.
   * `readBack` (#4698): the copy is one a retirement relies on, so its `commit` reads every entry and the manifest back
   * and refuses one that does not match what was written. An ordinary backup does not, and makes no read.
   * `inside` (D-84): a copy of a plugin inside the scope `inside.home`. It is filed under that scope, apart from its own
   * copies: `list` and `get` answer it only when asked for the plugin, and what ends or counts the scope's copies reaches it too.
   */
  begin(input: { inside?: NonNullable<ScopeBackup['inside']>; vertical: string | null; header: ScopeDumpHeader; written?: ScopeBackupWritten; expiresAt?: string; erasureEpoch?: number; readBack?: boolean }): ScopeBackupWriter;
  /**
   * Read one held copy back as `begin({ readBack: true })` does at its commit: every entry against the digest stored with
   * it. Rejects with `CopyUnverified` (or `CopyReadBackOverBudget`) when it does not match, and for a copy with no digests.
   * Absent on a store that cannot: a copy of it is never stood in for a retirement's own.
   */
  verify?(input: { tenantId: string; scopeId: string; capturedAt: string }): Promise<void>;
  /** Every backup held for one scope whose end has not passed, newest first. */
  list(input: { tenantId: string; scopeId: string; /** The copies of this plugin inside the scope, in place of its own. */ inside?: string }): Promise<ScopeBackup[]>;
  /**
   * Whether anything is stored for the scope: a copy that has ended and one that never finished
   * included, until its bytes are deleted. Not what a reader may use, which is `list`.
   */
  holds(input: { tenantId: string; scopeId: string }): Promise<boolean>;
  /** One backup, by its capture time. Null when no such copy is held, or its end has passed. */
  get(input: { tenantId: string; scopeId: string; capturedAt: string; inside?: string }): Promise<StoredScopeBackup | null>;
  /**
   * Give every copy held for one scope an end (K-84): the scope is being deleted, and no copy of it is
   * kept for good. It reaches a copy that never finished too. A copy whose own end is sooner keeps it,
   * so a delete that is retried moves none of them. Throws when any end could not be filed.
   */
  endAll(input: { tenantId: string; scopeId: string; expiresAt: string }): Promise<void>;
}

/** The `reason` of a create refused because its scope id was used before. */
export const SCOPE_ID_USED_REASON = 'scope_id_used';
export const scopeIdUsedRefusal = (scopeId: string): string =>
  `scope id ${scopeId} has been used before: create the scope under a new id`;

/** The scope a create makes under an id its caller named: what the directory's row says once it is made. */
export interface NamedScope {
  tenantId: TenantId;
  scopeId: ScopeId;
  /** Absent where a later attempt may finish the scope under another name, as an install may. */
  slug?: string;
  vertical: string | null;
  /** A child's parent. Absent for a scope with none. */
  parentScopeId?: ScopeId;
  /** Absent for a scope of the home type. */
  scopeType?: string;
}

/**
 * A scope id is used once: a create goes on under an id nothing had, or under its own. With a row in
 * the directory, true unless the row is the scope this create makes: the same app, parent and type,
 * the same slug where the create gives one, and no fork. A retried create finds its own row, whatever
 * its status and whatever is held. With no row, true while copies are held under the id: its scope
 * was removed. Without a store that half asks nothing. Asked by every create whose caller names the
 * id, before it calls an app.
 */
export async function scopeIdUsedBefore(
  admin: Pick<HostAdmin, 'getScopeRecord'>,
  store: Pick<ScopeBackupStore, 'holds'> | undefined,
  actor: PlatformActorId,
  scope: NamedScope,
): Promise<boolean> {
  const { tenantId, scopeId } = scope;
  const row = await admin.getScopeRecord(actor, tenantId, scopeId);
  if (row) {
    return (
      (row.vertical ?? null) !== scope.vertical ||
      (scope.slug !== undefined && row.slug !== scope.slug) ||
      (row.parentScopeId ?? undefined) !== scope.parentScopeId ||
      (row.scopeType ?? undefined) !== scope.scopeType ||
      (row.forkedFrom ?? null) !== null
    );
  }
  return store !== undefined && (await store.holds({ tenantId, scopeId }));
}

/** How long the copies of a deleted scope are kept (K-84): the 30 days a promote's safety copy gets (K-79). */
export const DELETED_SCOPE_BACKUP_TTL_MS = 30 * 86_400_000;

/**
 * End the copies of a scope that is gone, or going (K-84). Nothing without a store.
 */
export async function endBackupsOfDeletedScope(
  store: Pick<ScopeBackupStore, 'endAll'> | undefined,
  tenantId: string,
  scopeId: string,
  expiresAt = new Date(Date.now() + DELETED_SCOPE_BACKUP_TTL_MS).toISOString(),
): Promise<void> {
  await store?.endAll({ tenantId, scopeId, expiresAt });
}

/**
 * Take a scope out of the directory with its copies ended (K-84). Every path that ends a scope does it
 * here, once the deployment holding the scope's storage has wiped it. (A co-located host wipes inside
 * `remove`, so there a wipe that fails leaves the ends filed, and the delete is to be asked for again.)
 *
 * The ends are filed on both sides of `remove`. Before: a bucket that fails leaves the scope there to
 * be asked for again. After: a backup taken meanwhile may have been stored since the first pass, and
 * have found the scope still there when it looked. One stored after `remove` finds it gone, and
 * ends itself. The scope is gone by then, so a second pass that fails says that the delete took effect.
 * `keptMs` is how long the copies are kept from now, for a delete that has a window of its own.
 */
export async function removeScopeEndingBackups<T>(
  store: Pick<ScopeBackupStore, 'endAll'> | undefined,
  tenantId: string,
  scopeId: string,
  remove: () => Promise<T>,
  keptMs = DELETED_SCOPE_BACKUP_TTL_MS,
): Promise<T> {
  const expiresAt = new Date(Date.now() + keptMs).toISOString();
  await endBackupsOfDeletedScope(store, tenantId, scopeId, expiresAt);
  const removed = await remove();
  await endBackupsOfDeletedScope(store, tenantId, scopeId, expiresAt).catch((e: unknown) => {
    throw new ControlPlaneError(
      502,
      `scope ${scopeId} was deleted, but a backup stored during the delete may have been left without an end ` +
        `(${e instanceof Error ? e.message : String(e)}). Do not delete it again: ask for a backup of it, which is refused and files the end`,
    );
  });
  return removed;
}

/**
 * The DIRECTORY-backup store (#40) — the platform's own copy, not a tenant's.
 *
 * A sibling seam rather than a widened `ScopeBackupStore`, because the two are the same
 * mechanism serving different jobs and the difference is worth keeping in the types.
 * A scope backup is taken at a MOMENT — before a reap, before a migration — and is
 * addressed by the scope it came from. A directory backup is taken on a SCHEDULE, has
 * no tenant to be addressed by, and is pruned to a retention window. Only this one
 * needs `delete`, and only this one is ever written by a sweep with no operator behind
 * it.
 *
 * What it defends against is also different, and the distinction is the whole design
 * (#40's own analysis). Per-scope point-in-time recovery already covers corruption
 * inside the account — ~30 days, continuous, and strictly better than a daily copy, so
 * scheduled per-scope backups are deliberately NOT built. The directory is the case PITR
 * cannot answer: it is one Durable Object, and a bug that deletes it outright leaves
 * nothing to rewind. Copies live outside the DO for that reason.
 *
 * Honest scoping: with the store bound in the platform's OWN account (the shape shipped
 * today), this survives losing the directory, not losing the account. The seam is
 * provider-neutral so an off-account target is a drop-in — see control-plane.md §4.9.
 */
export interface DirectoryBackupStore {
  /**
   * Start writing one copy a page at a time (#2868): the directory outgrew being held as one
   * value. Pages go in order from 0, and `commit` makes the copy listed and readable, durable
   * before it returns. A copy that is never committed is never listed; `discard` drops its pages.
   * `bookmark` (#3325) is the directory's PITR bookmark at the copy's instant, listed with it.
   */
  begin(input: { capturedAt: string; bookmark?: string; resume?: DirectoryCopyStage }): DirectoryBackupWriter;
  /** Every directory copy held, newest first. */
  list(): Promise<DirectoryBackup[]>;
  /** One copy's dump, by its capture time, its pages joined. Null when no such copy is held. */
  get(input: { capturedAt: string }): Promise<DirectoryDump | null>;
  /**
   * One copy's pages, in order, read one at a time (#3494): what a restore of a directory too large
   * to hold as one value reads instead of `get`. A copy written before pages existed is one page.
   * Each page is read and checked when the iteration reaches it, so a corrupted or missing page
   * fails the restore there, before the restore commits. Null when no such copy is held.
   */
  pages?(input: { capturedAt: string }): Promise<AsyncIterable<ScopeDumpTable[]> | null>;
  /**
   * One copy's size per table, as its writer counted them, read from its manifest alone. Null when no such copy
   * is held or it carries none (written before sizes were kept).
   */
  tableSizes?(input: { capturedAt: string }): Promise<DirectoryCopyTableSize[] | null>;
  /** Drop one copy, its pages included — how the retention window is enforced. Missing is not an error. */
  delete(input: { capturedAt: string }): Promise<void>;
  /**
   * Note that a copy was started (#2868), before its first page is read. A copy that fails leaves
   * no listed copy, so this is what the schedule waits out instead of trying again every pass.
   */
  markAttempt(input: DirectoryCopyAttempt): Promise<void>;
  /** The newest `markAttempt`, or null when none was noted. */
  lastAttempt(): Promise<DirectoryCopyAttempt | null>;
}

/**
 * The copy most recently started (#2868), as `markAttempt` noted it. `failed`: it threw, and that was
 * reported where it threw. `paused` (#3422): it stopped at its time budget with pages still to read,
 * and the next pass resumes it from here.
 */
export interface DirectoryCopyAttempt {
  attemptedAt: string;
  failed?: boolean;
  paused?: DirectoryCopyPause;
}

/** Where a paused copy stands (#3422): what `begin` resumes, and the cursor of its next page. */
export interface DirectoryCopyPause extends DirectoryCopyStage {
  capturedAt: string;
  bookmark?: string;
  byReference: DirectoryCopyByReference;
  /** The host's cursor of the next page. */
  next: string;
  /** The tables the pages written so far hold. */
  tables: string[];
  /** #3389: each table read by reference, as the pages so far leave it: its rows at the copy's instant and those read. */
  reference?: DirectoryCopyReferenceTable[];
}

/** The pages of one copy written so far (#3422): its stage and each page's size, in order. */
export interface DirectoryCopyStage {
  stageId: string;
  sizes: number[];
  /**
   * Each table's rows and stored bytes in the pages written so far, so a resumed copy goes on counting. Absent
   * from a pause written before sizes were kept: such a copy is stored without sizes, never with a part of them.
   */
  tableSizes?: DirectoryCopyTableSize[];
}

/** One directory copy being written (#2868). */
export interface DirectoryBackupWriter {
  /** Store page `seq` of the copy. */
  put(seq: number, tables: ScopeDumpTable[]): Promise<void>;
  /** Drop every page written; the copy was not finished. */
  discard(): Promise<void>;
  /** Finish the copy of `entries` pages and `tables` tables, and return its metadata. */
  commit(input: { entries: number; tables: number; reference?: DirectoryCopyReferenceSummary }): Promise<DirectoryBackup>;
  /** The pages written so far, what `begin` takes back to resume this copy in a later pass (#3422). */
  stage(): DirectoryCopyStage;
}

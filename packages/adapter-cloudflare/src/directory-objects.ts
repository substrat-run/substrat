/**
 * The two kinds of directory object the Cloudflare adapter's directory splits into (K-68, directory
 * split; rfc/tenant-scale.md §7.1): one global REGISTRY, and one DIRECTORY OBJECT PER TENANT.
 *
 * Step 3a of the migration order (rfc §12): both classes exist, are bound and build their tables,
 * and carry NO traffic. Nothing in the platform addresses them yet. `ControlPlaneDO` stays the one
 * directory every read and write goes to, and its storage is untouched. What they serve today is the
 * intent-first crossing (`@substrat-run/kernel`'s `directory-crossing`): the registry's claims and
 * each object's crossing ledger, so steps 3b on have the mechanism to wire onto.
 *
 * Addressing:
 * - the registry is `idFromName('registry')`, with no jurisdiction. It holds ids, slugs, hostname
 *   claims and the platform's own state (verticals, versions, store drivers), none of it a tenant's
 *   residency-bound data (K-36).
 * - a tenant's object is `idFromName('tenant:' + tenantId)` in its jurisdiction's namespace (K-7):
 *   a `global` tenant in the plain namespace, an `eu` or `us` one in `namespace.jurisdiction(…)`. A
 *   jurisdiction is fixed when the object is created and never changes, and the same name in another
 *   jurisdiction is another object, so the jurisdiction is part of the address. It is recorded on the
 *   registry's `tenant-id` claim, which is where host code will read it from (steps 3b on).
 */
import { meterPlatformEntries, platformObjectWork, type PlatformObjectWork } from './platform-object-work.js';
import { DurableObject } from 'cloudflare:workers';
import { runAlarm } from '@substrat-run/kernel/alarm';
import type { Jurisdiction } from '@substrat-run/contracts';
import {
  claimIn,
  confirmClaimIn,
  crossingIn,
  markCrossingClaimedIn,
  openCrossingsIn,
  readClaimIn,
  recordCrossingIn,
  REGISTRY_OWNER,
  releaseClaimIn,
  runCrossing,
  settleCrossingIn,
  tenantOwnerOf,
  type ClaimInput,
  type ConnectionNamedBy,
  type ClaimNamespace,
  type ClaimOutcome,
  type ClaimRow,
  type ConfirmInput,
  type ConfirmOutcome,
  type CrossingInput,
  type CrossingLedgerPort,
  type CrossingRow,
  type DirectoryClaimsPort,
  type DirectoryObjects,
  type ReleaseInput,
  type SettleInput,
  type SwitchSql,
  applyRegistryTenantSummaryIn,
  listRegistryTenantsIn,
  REGISTRY_TENANTS_DDL,
  REGISTRY_TENANTS_COLUMNS,
  type RegistryTenantPage,
  type RegistryTenantQuery,
  type RegistryTenantSummary,
} from '@substrat-run/kernel';
import { DIRECTORY_PLACEMENT, directoryObjectSchema, type DirectoryObjectKind } from './directory-placement.js';
import { applyMirrorBatch, MIRROR_TARGET_DDL, mirrorTargetStatus, type MirrorTargetStatus } from './directory-mirror-apply.js';
import type { MirrorApplyResult, MirrorBatch, MirrorClaimReport, MirrorSender } from './directory-mirror.js';
import { CLAIMING_TABLES, MIRROR_CLAIMS_DDL, mirrorClaimWork, recordMirrorClaims, settleMirrorReleaseIn, type MirrorClaimWork, type MirrorRelease } from './directory-mirror-claims.js';
import { switchSqlOver } from './scope-do.js';
import { retireTenantIn, type TenantClaimsPort, type TenantRetired } from './directory-tenant-claims.js';
import { compareMirrorRange, type MirrorCompareRequest, type MirrorCompareResult } from './directory-mirror-verify.js';
import { computeRouteReadModelEntry, readRouteSourceOfTenant, VERSION_POLICY_SQL, type RouteSourceRead } from './route-read-model-publisher.js';
import { stampFirstWrite } from './directory-mirror-apply.js';
import { mirrorKeyColumns, type MirrorChange } from './directory-mirror.js';
import {
  CUTOVER_OBJECT_DDL,
  CUTOVER_REGISTRY_COLUMNS,
  CUTOVER_REGISTRY_DDL,
  CUTOVER_TABLE_SET,
  cutoverRecordsIn,
  owedAfterIn,
  owedKeysIn,
  pendingWantsIn,
  readCutoverIn,
  recordCutoverIn,
  owedLedgerIn,
  recordOwedIn,
  rowChangeOf,
  settleWantIn,
  wantCutoverIn,
  type CarriedWrite,
  type CutoverRecord,
  type CutoverSender,
  type CutoverWant,
  type PendingWants,
  type WantCursor,
  type DefineRoleFirst,
  type OwedWrite,
  type RoleOutcome,
  type TupleFirst,
} from './directory-cutover.js';
import { runTupleOp, runTupleRead, type TupleAdminEntry, type TupleOpResult, type TupleRead } from './directory-tenant-tuples.js';
import { defineRoleRow, listRoleRows, readRole, type RoleFilterRows, type RoleRow } from './directory-tenant-roles.js';
import { readOrgRow } from './directory-tenant-orgs.js';
import type { RoleDefinition } from '@substrat-run/contracts';
import {
  armDirectoryObjectExport,
  clearDirectoryObjectExportDue,
  directoryObjectExportConfigOf,
  exportsFrom,
  ensureDirectoryObjectExport,
  expireDirectoryObjectExports,
  readDirectoryObjectExportState,
  runDirectoryObjectExport,
  type DirectoryObjectExportConfig,
  type DirectoryObjectExportOutcome,
  type DirectoryObjectExportState,
  type DirectoryObjectIdentity,
} from './directory-object-export.js';
import {
  armDirectoryObjectAlarm,
  armDirectorySummaryProjection,
  clearDirectorySummaryDue,
  directorySummaryConfigOf,
  ensureDirectorySummaryProjection,
  projectsFrom,
  readDirectorySummaryState,
  runDirectorySummaryProjection,
  type DirectorySummaryConfig,
  type DirectorySummaryOutcome,
  type DirectorySummaryState,
} from './directory-object-summary.js';
import {
  directoryObjectExportReaderOf,
  DIRECTORY_OBJECT_RESTORE_REFUSED,
  listTenantExports,
  loadTenantExport,
  readTenantExport,
  type DirectoryObjectRestored,
  type DirectoryObjectRestoreInput,
  type ErasedSubject,
  type ExportReader,
} from './directory-object-restore.js';
import {
  bookmarkBeforeSchema,
  currentBookmark,
  directoryObjectBookmarksOn,
  listDirectoryObjectBookmarks,
  recordDirectorySchema,
  rewindDirectoryObjectStorage,
  schemaDigestOf,
  DIRECTORY_OBJECT_REWIND_REFUSED,
  type DirectoryObjectBookmarkForTime,
  type DirectoryObjectBookmarks,
  type DirectoryObjectRewindInput,
  type DirectoryObjectRewound,
} from './directory-object-rewind.js';
import {
  armInstallProjection,
  clearInstallProjectionDue,
  ensureInstallProjection,
  forceInstallProjectionIn,
  installProjectionConfigOf,
  readInstallProjectionState,
  requestInstallProjectionIn,
  runInstallProjection,
  type InstallProjectionConfig,
  type InstallProjectionOutcome,
  type InstallProjectionState,
} from './app-install-index.js';
import {
  armConnectionsLake,
  clearConnectionsLakeDue,
  connectionsLakeConfigOf,
  ensureConnectionsLake,
  runConnectionsLake,
  type ConnectionsLakeConfig,
  type ConnectionsLakeOutcome,
} from './directory-connections-lake.js';

/** The registry's object name. */
export const REGISTRY_OBJECT_NAME = 'registry';
/** A tenant directory object's name (rfc §7.1). */
export const tenantDirectoryNameOf = (tenantId: string): string => `tenant:${tenantId}`;

/**
 * Which owner an object belongs to, bound on its first ledger write and refused for any other after
 * (a call that reached the wrong object writes nothing). One row; the registry's owner is fixed.
 */
const DIRECTORY_SELF_DDL = `
  CREATE TABLE IF NOT EXISTS _substrat_directory_self (
    id           INTEGER PRIMARY KEY,
    owner        TEXT NOT NULL,
    jurisdiction TEXT NOT NULL,
    bound_at     TEXT NOT NULL
  );
`;

/** Attempt-and-tolerate ALTER, as `ControlPlaneDO.addColumn` does: DO SQLite restricts PRAGMA. */
function addColumn(sql: SqlStorage, table: string, column: string): void {
  try {
    sql.exec(`ALTER TABLE ${table} ADD COLUMN ${column}`);
  } catch (err) {
    if (!/duplicate column name/i.test((err as Error).message)) throw err;
  }
}

abstract class DirectoryObjectBase extends DurableObject {
  protected readonly sql: SqlStorage;
  /** The rows each RPC method reads and writes, as points in the scope-work dataset; none where the environment binds no dataset (`platform-object-work.ts`). */
  protected readonly objectWork: PlatformObjectWork | undefined;
  protected readonly kernelSql: SwitchSql;
  /** The directory tables placed in this object: the only ones the dual-write may write (step 3b). */
  protected readonly placed: ReadonlySet<string>;
  /** D-78: the object's own export, or null when the deployment has not switched it on. */
  private readonly exportConfig: DirectoryObjectExportConfig | null;
  /** K-68: a tenant object's projection of its summary into the registry, or null where it is off. */
  private readonly summaryConfig: DirectorySummaryConfig | null;
  /** K-68 step 3f, part B: a tenant object's projection of its installs into each app's index, or null where it is off. */
  private readonly installConfig: InstallProjectionConfig | null;
  /** K-68 step 3f, part B3: a tenant object's send of its connections to the lake, or null where it is off. */
  private readonly connectionsLakeConfig: ConnectionsLakeConfig | null;

  constructor(ctx: DurableObjectState, env: unknown, protected readonly kind: DirectoryObjectKind) {
    super(ctx, env as never);
    this.objectWork = platformObjectWork(ctx, env, kind === 'tenant' ? 'TenantDirectoryDO' : 'DirectoryRegistryDO');
    this.sql = this.objectWork?.sql ?? ctx.storage.sql;
    this.exportConfig = directoryObjectExportConfigOf(env);
    this.summaryConfig = kind === 'tenant' ? directorySummaryConfigOf(env, registrySummarySender(env)) : null;
    this.installConfig = kind === 'tenant' ? installProjectionConfigOf(env) : null;
    this.connectionsLakeConfig = kind === 'tenant' ? connectionsLakeConfigOf(env) : null;
    this.kernelSql = switchSqlOver(this.sql);
    this.placed = new Set(Object.entries(DIRECTORY_PLACEMENT).filter(([, p]) => p.to === kind || p.to === 'both').map(([t]) => t));
    // Every statement is `IF NOT EXISTS` and every column tolerated, so a construction after the
    // first runs the same list and changes nothing. One transaction: a construction that fails
    // half-way leaves the object as it was, never a table without its later columns.
    const build = (schema: { digest: string; bookmark: string | null } | null): void => ctx.storage.transactionSync(() => {
      // D-78: the schema built, and the bookmark of the storage before it, where bookmarks are on.
      if (schema) recordDirectorySchema(this.sql, schema.digest, schema.bookmark, new Date().toISOString());
      for (const step of directoryObjectSchema(kind)) {
        if ('exec' in step) this.sql.exec(step.exec);
        else addColumn(this.sql, step.addColumn[0], step.addColumn[1]);
      }
      this.sql.exec(DIRECTORY_SELF_DDL);
      // Step 3b: the per-key versions and parked changes of the directory's dual-write.
      for (const stmt of MIRROR_TARGET_DDL) this.sql.exec(stmt);
      // A tenant object decides its claims (rfc §7.3), so it keeps the releases it owes the registry.
      if (kind === 'tenant') for (const stmt of MIRROR_CLAIMS_DDL) this.sql.exec(stmt);
      // Step 3e: a tenant object's owed ledger (the writes it made first), and the registry's record of each flag.
      for (const stmt of kind === 'tenant' ? CUTOVER_OBJECT_DDL : CUTOVER_REGISTRY_DDL) this.sql.exec(stmt);
      // The registry's want of each flag (`DIRECTORY_CUTOVER_AUTHORITY=registry`), on a record table built before it.
      if (kind !== 'tenant') for (const [table, column] of CUTOVER_REGISTRY_COLUMNS) addColumn(this.sql, table, column);
      // K-68: the staff team list, one summary row per tenant, projected by each tenant object.
      if (kind !== 'tenant') for (const stmt of REGISTRY_TENANTS_DDL) this.sql.exec(stmt);
      if (kind !== 'tenant') for (const [table, column] of REGISTRY_TENANTS_COLUMNS) addColumn(this.sql, table, column);
      // D-78: the export's state row and the triggers that count changes, only where it is on.
      if (this.exportConfig) ensureDirectoryObjectExport(this.sql);
      // K-68: the projection's state row and the triggers that count changes to what the summary carries.
      if (this.summaryConfig) ensureDirectorySummaryProjection(this.sql);
      // K-68 step 3f, part B: the same for the installs each app's index lists.
      if (this.installConfig) ensureInstallProjection(this.sql);
      // K-68 step 3f, part B3: the connections changed since they were last sent to the lake.
      if (this.connectionsLakeConfig) ensureConnectionsLake(this.sql);
    });
    if (!directoryObjectBookmarksOn(env)) {
      build(null);
      return;
    }
    // D-78: before the object's own schema changes, the bookmark of its storage as it was (K-33's rule
    // for a scope's migration pass). Reading it is asynchronous, so the object takes no call until built.
    void ctx.blockConcurrencyWhile(async () => {
      const digest = await schemaDigestOf(this.schemaStatements());
      build({ digest, bookmark: await bookmarkBeforeSchema(ctx.storage, digest) });
    });
  }

  /** Every statement the object builds its schema with: a change to any of them is a schema change. */
  private schemaStatements(): unknown {
    return [
      directoryObjectSchema(this.kind), DIRECTORY_SELF_DDL, MIRROR_TARGET_DDL,
      this.kind === 'tenant' ? [MIRROR_CLAIMS_DDL, CUTOVER_OBJECT_DDL] : [CUTOVER_REGISTRY_DDL, CUTOVER_REGISTRY_COLUMNS, REGISTRY_TENANTS_DDL, REGISTRY_TENANTS_COLUMNS],
    ];
  }

  /** D-78: the bookmarks this object recorded before its schema changes, and its storage's bookmark now. */
  /** With `at`: also what Cloudflare answers for that time, restoring nothing (`listDirectoryObjectBookmarks`). */
  bookmarks(at?: string): Promise<DirectoryObjectBookmarks & { forTime?: DirectoryObjectBookmarkForTime }> {
    return listDirectoryObjectBookmarks(this.ctx.storage, at);
  }

  /**
   * D-78: restore this object's whole storage to a point in time (`rewindDirectoryObjectStorage`). The
   * directory's staff door is the caller, and audits first (`ControlPlaneDO.rewindDirectoryObject`).
   */
  async rewind(input: DirectoryObjectRewindInput, session?: string, appliedSeq?: number): Promise<DirectoryObjectRewound> {
    // Addressed to an instance the directory has fenced (K-68 step 3e): a restarted object is not it.
    if (session !== undefined && session !== this.session) {
      throw new Error(`${DIRECTORY_OBJECT_REWIND_REFUSED}the object restarted since the rewind was asked; ask again`);
    }
    this.rewinding++;
    try {
      const out = await rewindDirectoryObjectStorage(this.ctx, input, Date.now());
      // From here this instance is the storage the restore replaces: a first write it took would be numbered
      // in a ledger the restore takes back, so it is refused, never taken. With no await before this, every
      // write it did take is in the ledger read below, whose number the directory numbers above from now on.
      this.rewound = true;
      const ledger = this.kind === 'tenant' && appliedSeq !== undefined ? owedLedgerIn(this.sql, appliedSeq) : undefined;
      return { ...out, session: this.session, ...(ledger ? { ledger } : {}) };
    } finally {
      this.rewinding--;
    }
  }

  /**
   * Set once this instance's rewind is armed: it refuses first writes, and answers no owed write, until the
   * restart replaces it. An owed write it answered would be from the storage the restore replaces.
   */
  protected rewound = false;
  /** Rewind calls this instance is running: a directory whose reply was lost waits for none (`rewindState`). */
  private rewinding = 0;

  protected assertNotRewound(what = 'write'): void {
    if (this.rewound) throw new Error(`directory object: this instance was rewound and restarts to the restored storage; the ${what} is refused, ask again`);
  }

  /**
   * This instance (`session`), which a rewind's restore replaces on its restart; whether a rewind call is
   * running in it, and whether one was armed. A directory that lost a rewind's reply reads it to learn
   * when the call can no longer arm (K-68 step 3e).
   */
  rewindState(): { session: string; rewinding: boolean; rewound: boolean } {
    return { session: this.session, rewinding: this.rewinding > 0, rewound: this.rewound };
  }

  /**
   * This instance, as an id it took when it started. A rewind's restore lands on the next start, so the
   * directory tells an answer from the storage before the restore by this id (K-68 step 3e's wants).
   */
  protected readonly session: string = crypto.randomUUID();

  /**
   * Every write of this object runs here: one transaction, then (D-78) the export armed if the write
   * changed what an export carries. A method that writes and does not come through here is never
   * exported until another write does, so a new one uses this, not `transactionSync`.
   */
  protected tx<T>(fn: () => T): T {
    const result = this.ctx.storage.transactionSync(fn);
    if (this.exportConfig && this.exportsHere(this.exportConfig)) armDirectoryObjectExport(this.ctx.storage, this.exportConfig, Date.now());
    const projects = (this.summaryConfig !== null || this.installConfig !== null || this.connectionsLakeConfig !== null) && this.projectsHere();
    if (this.summaryConfig && projects) armDirectorySummaryProjection(this.sql, this.summaryConfig, Date.now());
    if (this.installConfig && projects) armInstallProjection(this.sql, this.installConfig, Date.now());
    if (this.connectionsLakeConfig && projects) armConnectionsLake(this.sql, this.connectionsLakeConfig, Date.now());
    // One alarm for every job: the earliest due time wins over the one the export just set.
    if (projects) armDirectoryObjectAlarm(this.ctx.storage);
    return result;
  }

  /**
   * Once bound, whether this object exports (`exportsFrom`); its jurisdiction never changes, and neither
   * does the deployment's configuration within an isolate, so it is read once.
   */
  private exportsFromHere: boolean | null = null;
  private exportsHere(config: DirectoryObjectExportConfig): boolean {
    if (this.exportsFromHere !== null) return this.exportsFromHere;
    const id = this.exportIdentity();
    // An unbound tenant object answers false without caching: the write that binds it decides.
    if (id.kind === 'tenant' && id.tenantId === null) return false;
    return (this.exportsFromHere = exportsFrom(id, config));
  }

  /** K-68: once bound, whether this tenant object projects its summary into the registry (`projectsFrom`). */
  private projectsHere(): boolean {
    const id = this.exportIdentity();
    return id.kind === 'tenant' && projectsFrom(id);
  }

  /**
   * The object's alarm runs its D-78 export and, in a tenant object, its K-68 projection of its summary
   * into the registry; each runs only when owed, and the alarm is then set to the earlier of the two.
   */
  /** The handler's sets know the time it runs for (`runAlarm`): a next alarm is always later than it. */
  override async alarm(info?: AlarmInvocationInfo): Promise<void> {
    await runAlarm(this.ctx.storage, info, () => this.#alarm());
  }

  async #alarm(): Promise<void> {
    // Switched off since it was armed: nothing is due, and a later switch on arms afresh.
    if (!this.exportConfig) clearDirectoryObjectExportDue(this.sql);
    else {
      await this.runExport(this.exportConfig);
      await expireDirectoryObjectExports(this.ctx.storage, this.exportIdentity(), this.exportConfig, Date.now());
    }
    if (this.kind === 'tenant') {
      if (!this.summaryConfig) clearDirectorySummaryDue(this.sql);
      else await this.runSummaryProjection(this.summaryConfig);
      if (!this.installConfig) clearInstallProjectionDue(this.sql);
      else await this.runInstallProjection(this.installConfig);
      if (!this.connectionsLakeConfig) clearConnectionsLakeDue(this.sql);
      else await this.runConnectionsLake(this.connectionsLakeConfig);
    }
    armDirectoryObjectAlarm(this.ctx.storage);
  }

  /** K-68: one summary sent to the registry if one is owed, as this tenant object. */
  protected runSummaryProjection(config: DirectorySummaryConfig): Promise<DirectorySummaryOutcome> {
    const id = this.exportIdentity();
    return runDirectorySummaryProjection(this.sql, { tenantId: id.tenantId, jurisdiction: id.jurisdiction }, config, Date.now());
  }

  /** K-68 step 3f, part B: send this tenant's installs to each app's index whose rows changed, if owed. */
  protected runInstallProjection(config: InstallProjectionConfig): Promise<InstallProjectionOutcome> {
    const id = this.exportIdentity();
    return runInstallProjection(this.sql, { tenantId: id.tenantId, jurisdiction: id.jurisdiction }, config, Date.now());
  }

  /** K-68 step 3f, part B3: send this tenant's changed connections to the lake, if owed. */
  protected runConnectionsLake(config: ConnectionsLakeConfig): Promise<ConnectionsLakeOutcome> {
    const id = this.exportIdentity();
    return runConnectionsLake(this.sql, { tenantId: id.tenantId, jurisdiction: id.jurisdiction }, config, Date.now());
  }

  /** K-68 step 3f, part B: what this tenant object knows of its install projections, or null where never on. Reads only. */
  installProjectionStatus(): InstallProjectionState | null {
    return readInstallProjectionState(this.sql);
  }

  /**
   * K-68 step 3f, part B: make this tenant object's installs due if it never projected them, the backfill
   * of the apps' indexes for a tenant at rest since the switch (`requestInstallProjections` on the
   * directory). Writes nothing but the due time; idempotent.
   */
  requestInstallProjection(): { outcome: DirectorySummaryRequestOutcome } {
    if (!this.installConfig) return { outcome: 'off' };
    if (!this.projectsHere()) return { outcome: 'not-projecting' };
    const outcome = requestInstallProjectionIn(this.sql, this.installConfig, Date.now());
    armDirectoryObjectAlarm(this.ctx.storage);
    return { outcome };
  }

  /**
   * K-68 step 3f, part B: after a rewind or a restore (D-78), send every app again: those this object
   * knows of and `apps`, the ones it had sent before (`forceInstallProjectionIn`). `notSession` is the
   * instance that answered the rewind: still running it, the restore has not landed, and this answers
   * `restarting` and changes nothing, for the directory to ask again.
   */
  reprojectInstalls(apps: readonly string[], notSession?: string): { outcome: DirectorySummaryRequestOutcome | 'restarting' } {
    // Off answers first: a deployment that never projects has nothing to wait a restart for.
    if (!this.installConfig) return { outcome: 'off' };
    if (notSession !== undefined && notSession === this.session) return { outcome: 'restarting' };
    if (!this.projectsHere()) return { outcome: 'not-projecting' };
    this.ctx.storage.transactionSync(() => forceInstallProjectionIn(this.sql, apps, Date.now()));
    armDirectoryObjectAlarm(this.ctx.storage);
    return { outcome: 'due' };
  }

  /** K-68: what this tenant object knows of its summaries, or null where the projection was never on. Reads only. */
  summaryStatus(): DirectorySummaryState | null {
    return readDirectorySummaryState(this.sql);
  }

  /**
   * K-68: make this tenant object's summary due if the registry has never had it — the backfill for a
   * tenant at rest since the projection was switched on, which no write would otherwise arm (a staff
   * pass, `requestTenantSummaries` on the directory). The arm a write makes, without the write, so it
   * is idempotent: an object that projected and has not changed since is left alone, and one that has
   * changed is already due. Writes nothing but the due time.
   */
  requestSummary(): { outcome: DirectorySummaryRequestOutcome } {
    if (!this.summaryConfig) return { outcome: 'off' };
    if (!this.projectsHere()) return { outcome: 'not-projecting' };
    const state = readDirectorySummaryState(this.sql);
    if (state?.projectedAt && state.changeSeq <= state.projectedSeq) return { outcome: 'projected' };
    armDirectorySummaryProjection(this.sql, this.summaryConfig, Date.now());
    armDirectoryObjectAlarm(this.ctx.storage);
    return { outcome: 'due' };
  }

  /** D-78: one export if one is owed (`runDirectoryObjectExport`), as this object. */
  protected runExport(config: DirectoryObjectExportConfig): Promise<DirectoryObjectExportOutcome> {
    return runDirectoryObjectExport(this.ctx.storage, this.exportIdentity(), config, Date.now());
  }

  /** D-78: what this object knows of its exports, or null where the export was never on. Reads only. */
  exportStatus(): DirectoryObjectExportState | null {
    return readDirectoryObjectExportState(this.sql);
  }

  private exportIdentity(): DirectoryObjectIdentity {
    if (this.kind === 'registry') return { kind: 'registry', tenantId: null, jurisdiction: 'global' };
    const [self] = this.sql.exec('SELECT owner, jurisdiction FROM _substrat_directory_self WHERE id = 1').toArray() as { owner: string; jurisdiction: Jurisdiction }[];
    if (!self) return { kind: 'tenant', tenantId: null, jurisdiction: 'global' };
    const prefix = tenantOwnerOf('');
    return { kind: 'tenant', tenantId: self.owner.startsWith(prefix) ? self.owner.slice(prefix.length) : self.owner, jurisdiction: self.jurisdiction };
  }

  /**
   * Step 3b (K-68): apply a batch the directory's dual-write sent (`directory-mirror.ts`). Each
   * change applies once and never backwards (`directory-mirror-apply.ts`). Binds an unbound object to
   * its owner, as a crossing does: the first write an object takes decides whose it is.
   */
  applyMirror(owner: string, jurisdiction: Jurisdiction, batch: MirrorBatch): MirrorApplyResult {
    this.tx(() => this.assertOwner(owner, jurisdiction, true));
    return applyMirrorBatch(
      {
        sql: this.sql, transaction: (fn) => this.tx(fn), tables: this.placed, now: () => Date.now(),
        ...(this.kind === 'tenant' ? { claims: { kernelSql: this.kernelSql, owner }, firstTables: CUTOVER_TABLE_SET, removesOutsideRanges: true } : {}),
      },
      batch,
    );
  }

  /**
   * Step 3d (K-68): this object's rows of one key range, digested and compared with the directory's
   * (`directory-mirror-verify.ts`). Reads only; an object nothing was written to answers that it lacks
   * every key.
   */
  async compareMirror(owner: string, jurisdiction: Jurisdiction, req: MirrorCompareRequest): Promise<MirrorCompareResult> {
    this.assertOwner(owner, jurisdiction, false);
    if (!this.placed.has(req.table)) throw new Error(`${req.table} is not placed in this object`);
    const result = await compareMirrorRange(this.sql, req);
    // Step 3e: a key this object wrote first and still owes the directory is in flight, like a parked one.
    const owed = owedKeysIn(this.sql, req.table, [...result.missing, ...result.differs, ...result.extra]);
    if (owed.length > 0) result.parked = [...new Set([...result.parked, ...owed])];
    const removed = this.sql.exec('SELECT removed FROM directory_mirror_removed WHERE tbl = ?', req.table).toArray()[0] as { removed: number } | undefined;
    if (removed) result.removed = Number(removed.removed);
    return result;
  }

  /** What the dual-write has left here: rows, tombstones, and changes parked for want of a parent. */
  mirrorStatus(): MirrorTargetStatus {
    return mirrorTargetStatus(this.sql);
  }

  /** Step 3e: refuse a first write or a read the object cannot answer for: it was never bound (filled). */
  protected assertBound(owner: string, jurisdiction: Jurisdiction): void {
    this.assertOwner(owner, jurisdiction, false);
    if (this.sql.exec('SELECT 1 FROM _substrat_directory_self WHERE id = 1').toArray().length === 0) {
      throw new Error(`this directory object holds nothing for ${owner}: it is not cut over`);
    }
  }

  /** Refuse a call meant for another object; bind this one to its owner on the first write. */
  protected assertOwner(owner: string, jurisdiction: Jurisdiction, bind: boolean): void {
    const [self] = this.sql.exec('SELECT owner, jurisdiction FROM _substrat_directory_self WHERE id = 1').toArray() as { owner: string; jurisdiction: string }[];
    if (self) {
      if (self.owner !== owner || self.jurisdiction !== jurisdiction) {
        throw new Error(`this directory object is ${self.owner} (${self.jurisdiction}), not ${owner} (${jurisdiction})`);
      }
      return;
    }
    if (bind) {
      this.sql.exec(
        'INSERT INTO _substrat_directory_self (id, owner, jurisdiction, bound_at) VALUES (1, ?, ?, ?)',
        owner, jurisdiction, new Date().toISOString(),
      );
    }
  }

  recordCrossing(owner: string, jurisdiction: Jurisdiction, input: CrossingInput): CrossingRow {
    return this.tx(() => {
      this.assertOwner(owner, jurisdiction, true);
      return recordCrossingIn(this.kernelSql, owner, { ...input, nowMs: Date.now() });
    });
  }

  crossing(owner: string, jurisdiction: Jurisdiction, crossingId: string): CrossingRow | null {
    this.assertOwner(owner, jurisdiction, false);
    return crossingIn(this.kernelSql, owner, crossingId);
  }

  markCrossingClaimed(owner: string, jurisdiction: Jurisdiction, crossingId: string): boolean {
    return this.tx(() => {
      this.assertOwner(owner, jurisdiction, false);
      return markCrossingClaimedIn(this.kernelSql, owner, crossingId, Date.now());
    });
  }

  settleCrossing(owner: string, jurisdiction: Jurisdiction, crossingId: string, settle: SettleInput): boolean {
    return this.tx(() => {
      this.assertOwner(owner, jurisdiction, false);
      return settleCrossingIn(this.kernelSql, owner, crossingId, { ...settle, nowMs: Date.now() });
    });
  }

  openCrossings(owner: string, jurisdiction: Jurisdiction, query: { updatedBefore: string; limit: number }): CrossingRow[] {
    this.assertOwner(owner, jurisdiction, false);
    return openCrossingsIn(this.kernelSql, owner, query);
  }
}

/** The one global registry (rfc §7.1). */
export class DirectoryRegistryDO extends DirectoryObjectBase {
  constructor(ctx: DurableObjectState, env: unknown) {
    super(ctx, env, 'registry');
  }

  claim(input: ClaimInput): ClaimOutcome {
    return this.tx(() => claimIn(this.kernelSql, { ...input, nowMs: Date.now() }));
  }

  confirmClaim(input: ConfirmInput): ConfirmOutcome {
    return this.tx(() => confirmClaimIn(this.kernelSql, { ...input, nowMs: Date.now() }));
  }

  releaseClaim(input: ReleaseInput): { released: boolean } {
    return this.tx(() => releaseClaimIn(this.kernelSql, input));
  }

  readClaim(namespace: ClaimNamespace, key: string): ClaimRow | null {
    return readClaimIn(this.kernelSql, namespace, key);
  }

  /**
   * K-68 step 3f, part B2 (`DIRECTORY_TENANT_CLAIMS=registry`): a tenant's removal, decided here before the
   * directory empties its rows. Tombstones its id and releases its slug in one transaction.
   */
  retireTenantClaims(input: { tenantId: string; slug: string }): TenantRetired {
    return this.tx(() => retireTenantIn(this.kernelSql, { ...input, nowMs: Date.now() }));
  }

  /**
   * K-68: take one tenant's summary for the staff team list, as its directory object sends it. An older
   * or repeated one changes nothing (`applyRegistryTenantSummaryIn`).
   */
  applyTenantSummary(summary: RegistryTenantSummary): { applied: boolean } {
    return this.tx(() => applyRegistryTenantSummaryIn(this.kernelSql, summary));
  }

  /** K-68: a page of the staff team list, saying when its rows were true. Reads only; staff only, at the API. */
  listTenantSummaries(query: RegistryTenantQuery): RegistryTenantPage {
    return listRegistryTenantsIn(this.kernelSql, query);
  }

  /** Step 3d: the dispatch fields of bound versions, by id, from this object's own `vertical_versions`. */
  versionPolicies(ids: readonly string[]): Record<string, unknown>[] {
    return ids.slice(0, 100).flatMap((id) => this.sql.exec(VERSION_POLICY_SQL, id).toArray() as Record<string, unknown>[]);
  }

  /** Step 3e: record a tenant's cut-over flag (`directory-cutover.ts`); only a newer flip replaces one. */
  recordTenantCutover(row: CutoverRecord): void {
    this.tx(() => recordCutoverIn(this.sql, row));
  }

  /** Step 3e: a tenant's cut-over flag as the registry holds it, with its want, or null. */
  tenantCutover(tenantId: string): CutoverRecord | null {
    return readCutoverIn(this.sql, tenantId);
  }

  /**
   * `DIRECTORY_CUTOVER_AUTHORITY=registry`: a flip asked here first, as the tenant's want; the directory
   * adopts it (`directory-cutover.ts`). The latest want replaces any earlier one.
   */
  wantTenantCutover(input: { tenantId: string; to: 'on' | 'off'; at: string; by: string }): CutoverWant {
    return { ...this.tx(() => wantCutoverIn(this.sql, input)), session: this.session };
  }

  /** The wants the directory has not adopted or refused yet, oldest first. */
  pendingTenantCutoverWants(limit: number, after?: WantCursor): PendingWants {
    return { wants: pendingWantsIn(this.sql, limit, after ?? null).map((want) => ({ ...want, session: this.session })), session: this.session };
  }

  /** What the directory made of want `seq`: adopted (`refusal` null) or refused. A newer want stays pending. */
  settleTenantCutoverWant(tenantId: string, seq: number, at: string, refusal: string | null): void {
    this.tx(() => settleWantIn(this.sql, tenantId, seq, at, refusal));
  }

  /**
   * Step 3e: the records with a tenant id in `(after, upTo]`, in id order, for the directory's parity
   * read (`ControlPlaneDO.directoryCutoverParity`). Reads only.
   */
  tenantCutoversIn(range: { after: string; upTo: string | null; limit: number }): { records: CutoverRecord[]; truncated: boolean } {
    return cutoverRecordsIn(this.sql, range);
  }

  /** Step 3d: the serving-policy entries of verticals, by slug, computed from this object's own rows. */
  servingPolicies(slugs: readonly string[]): (Record<string, unknown> | null)[] {
    return slugs.slice(0, 500).map((slug) => computeRouteReadModelEntry(this.sql, `v:${slug}`) as Record<string, unknown> | null);
  }
}

meterPlatformEntries(DirectoryRegistryDO, (self) => (self as { objectWork?: PlatformObjectWork }).objectWork);

/** One per tenant (rfc §7.1): everything that is the tenant's. */
export class TenantDirectoryDO extends DirectoryObjectBase {
  constructor(ctx: DurableObjectState, env: unknown) {
    super(ctx, env, 'tenant');
  }

  /** D-78: where this object's exports are read from (its jurisdiction's bucket), or null where none is bound. */
  private readonly exportReader = (jurisdiction: Jurisdiction): ExportReader | null => directoryObjectExportReaderOf(this.env, jurisdiction);

  /** D-78: this tenant's exports in the account, newest first. Reads only. */
  async exports(owner: string, jurisdiction: Jurisdiction, tenantId: string): Promise<string[]> {
    this.assertOwner(owner, jurisdiction, false);
    const reader = this.exportReader(jurisdiction);
    return reader ? listTenantExports(reader, tenantId, jurisdiction) : [];
  }

  /**
   * D-78: load one of this tenant's exports into this object (`directory-object-restore.ts`). The
   * directory's staff door is the caller: it audits first, refuses a tenant cut over, and says which
   * ledger number it has applied (`owedAbove`) and whom it has erased (`erased`).
   */
  async restoreExport(
    owner: string, jurisdiction: Jurisdiction, tenantId: string, input: DirectoryObjectRestoreInput & { owedAbove: number; erased: readonly ErasedSubject[] },
  ): Promise<DirectoryObjectRestored> {
    this.assertOwner(owner, jurisdiction, false);
    const reader = this.exportReader(jurisdiction);
    if (!reader) throw new Error(`${DIRECTORY_OBJECT_RESTORE_REFUSED}no bucket with exports is bound${jurisdiction === 'global' ? '' : ` for jurisdiction ${jurisdiction}`}`);
    const body = await readTenantExport(reader, tenantId, jurisdiction, input.key);
    const undo = await currentBookmark(this.ctx.storage);
    const loaded = this.tx(() => {
      this.assertOwner(owner, jurisdiction, true);
      return loadTenantExport(this.sql, body, this.placed, { force: input.force ?? false, owedAbove: input.owedAbove, erased: input.erased, nowMs: Date.now() });
    });
    return { key: input.key, capturedAt: body.capturedAt, ...loaded, undo };
  }

  /** Step 3d: a hostname's route read, per hostname, over this object's own hostnames, scopes and tenants. */
  routeSources(owner: string, jurisdiction: Jurisdiction, hostnames: readonly string[]): RouteSourceRead[] {
    this.assertOwner(owner, jurisdiction, false);
    return hostnames.slice(0, 500).map((h) => readRouteSourceOfTenant(this.sql, h));
  }

  // -- step 3e: the cut-over tables, written here first and read here (`directory-cutover.ts`) --

  /**
   * Define a role here first, as the directory would (`defineRoleRow`), in one transaction with the
   * key's version stamp and its entry in the owed ledger; the admin row, its `before` read here, rides
   * the entry to the directory, which writes it with the role.
   */
  defineRoleFirst(owner: string, jurisdiction: Jurisdiction, input: DefineRoleFirst): { outcome: RoleOutcome; seq: number | null } {
    return this.tx(() => {
      this.assertBound(owner, jurisdiction);
      this.assertNotRewound();
      if (owner !== tenantOwnerOf(input.tenantId)) throw new Error(`a role of ${input.tenantId} is not ${owner}'s`);
      const now = new Date().toISOString();
      const outcome = defineRoleRow(this.sql, input.tenantId, input.role, input.reservation, input.seatedInScopes, now);
      if ('refused' in outcome) return { outcome, seq: null };
      const change = rowChangeOf(this.sql, '_substrat_roles', mirrorKeyColumns(this.sql, '_substrat_roles'), [input.tenantId, input.role.key]);
      stampFirstWrite(this.sql, change, input.version, now);
      const seq = recordOwedIn(this.sql, [change], input.audit ? [{ ...input.audit, before: outcome.before }] : [], now, [], input.owedAbove ?? 0);
      return { outcome, seq };
    });
  }

  listRolesFirst(owner: string, jurisdiction: Jurisdiction, filter: RoleFilterRows): RoleRow[] {
    this.assertBound(owner, jurisdiction);
    if (!filter.tenantId || owner !== tenantOwnerOf(filter.tenantId)) throw new Error(`a role list must name ${owner}'s tenant`);
    return listRoleRows(this.sql, filter);
  }

  getRoleFirst(owner: string, jurisdiction: Jurisdiction, tenantId: string, key: string): RoleDefinition | undefined {
    this.assertBound(owner, jurisdiction);
    if (owner !== tenantOwnerOf(tenantId)) throw new Error(`a role of ${tenantId} is not ${owner}'s`);
    return readRole(this.sql, tenantId, key);
  }

  /**
   * The second family: one unit over the tenant's tuples and fences (`runTupleOp`), run here first as
   * the directory would run it, in one transaction with each key's version stamp and the write's entry
   * in the owed ledger. Its admin rows, and whatever the directory writes beside it (`carried`), ride
   * the entry to the directory. A unit that wrote nothing (a refusal) records nothing; one that wrote no
   * row here but owes an admin row (a revoke whose record a racing revocation already tombstoned, while
   * the tuple it removed did move) records an entry of its admin rows alone, as the directory writes it.
   */
  tupleFirst(owner: string, jurisdiction: Jurisdiction, input: TupleFirst): { result: TupleOpResult; seq: number | null } {
    return this.tx(() => {
      this.assertBound(owner, jurisdiction);
      this.assertNotRewound();
      if (owner !== tenantOwnerOf(input.tenantId)) throw new Error(`a tuple of ${input.tenantId} is not ${owner}'s`);
      const touched = new Map<string, { table: string; key: readonly string[] }>();
      // A claiming table's row as it was before the unit (`directory-tenant-hostnames.ts` names a key before
      // writing it): a row it did not hold claims in the registry, one it removed releases (rfc §7.3).
      const before = new Map<string, MirrorChange['row']>();
      const audits: TupleAdminEntry[] = [];
      // What the directory writes beside the unit's rows: handed in by the caller, or named by the unit.
      const carried: CarriedWrite[] = [...(input.carried ?? [])];
      const result = runTupleOp(
        {
          sql: this.sql,
          now: () => new Date().toISOString(),
          admin: (entry) => audits.push(entry),
          // The directory decides an org's existence until orgs are cut over (`TupleOp`); after, this object does.
          orgKnown: (tenantId, orgId) =>
            input.op.kind === 'membership' && input.op.orgKnown !== null ? input.op.orgKnown : readOrgRow(this.sql, tenantId, orgId) !== undefined,
          touched: (table, key) => {
            const id = JSON.stringify([table, ...key]);
            if (CLAIMING_TABLES.has(table) && !touched.has(id)) before.set(id, rowChangeOf(this.sql, table, mirrorKeyColumns(this.sql, table), key).row);
            touched.set(id, { table, key });
          },
          carry: (write) => carried.push(write),
        },
        input.tenantId,
        input.op,
      );
      if (touched.size === 0 && audits.length === 0) return { result, seq: null };
      const now = new Date().toISOString();
      const changes = [...touched.entries()].map(([id, { table, key }]) => {
        const change = rowChangeOf(this.sql, table, mirrorKeyColumns(this.sql, table), key);
        // In the same transaction as the row, as an applied change records it (`directory-mirror-apply.ts`).
        if (CLAIMING_TABLES.has(table)) {
          recordMirrorClaims({ sql: this.sql, kernelSql: this.kernelSql, owner, nowMs: Date.parse(now) }, change, before.get(id) ?? null, input.version);
        }
        return change;
      });
      for (const change of changes) stampFirstWrite(this.sql, change, input.version, now);
      return { result, seq: recordOwedIn(this.sql, changes, audits, now, carried, input.owedAbove ?? 0) };
    });
  }

  /** The second family's reads (`runTupleRead`), answered from this object's rows. */
  tupleRead(owner: string, jurisdiction: Jurisdiction, tenantId: string, q: TupleRead): unknown {
    this.assertBound(owner, jurisdiction);
    if (owner !== tenantOwnerOf(tenantId)) throw new Error(`a tuple read of ${tenantId} is not ${owner}'s`);
    return runTupleRead(this.sql, this.kernelSql, tenantId, q);
  }

  /** Drop what the directory applied; answer what this object still owes it, in `seq` order. */
  owedAfter(owner: string, jurisdiction: Jurisdiction, appliedSeq: number): OwedWrite[] {
    return this.tx(() => {
      this.assertOwner(owner, jurisdiction, false);
      this.assertNotRewound('owed read');
      return owedAfterIn(this.sql, appliedSeq);
    });
  }

  /** Step 3b: one page of the registry claim work this object owes, asked until it is empty. */
  mirrorClaimWork(owner: string, jurisdiction: Jurisdiction): MirrorClaimWork {
    this.assertOwner(owner, jurisdiction, false);
    return mirrorClaimWork(this.sql, this.kernelSql, owner);
  }

  /** Step 3b: the registry answered a release this object owes; drop it once it is done (`directory-mirror-claims.ts`). */
  settleMirrorRelease(owner: string, jurisdiction: Jurisdiction, release: MirrorRelease, released: boolean): boolean {
    return this.tx(() => {
      this.assertOwner(owner, jurisdiction, false);
      return settleMirrorReleaseIn(this.sql, this.kernelSql, owner, release, released);
    });
  }
}

meterPlatformEntries(TenantDirectoryDO, (self) => (self as { objectWork?: PlatformObjectWork }).objectWork);

/**
 * What a tenant object answers when asked for its summary (`requestSummary`): the projection is off in
 * it, it is not one that projects (unbound, or held in a jurisdiction), the registry already has it as
 * it is, or a summary is now due.
 */
export type DirectorySummaryRequestOutcome = 'off' | 'not-projecting' | 'projected' | 'due';

/** The registry's stub. */
export function registryStub(ns: DurableObjectNamespace<DirectoryRegistryDO>): DurableObjectStub<DirectoryRegistryDO> {
  return ns.get(ns.idFromName(REGISTRY_OBJECT_NAME));
}

/** A tenant's directory object, in its jurisdiction's namespace (K-7). */
export function tenantDirectoryStub(
  ns: DurableObjectNamespace<TenantDirectoryDO>,
  tenantId: string,
  jurisdiction: Jurisdiction,
): DurableObjectStub<TenantDirectoryDO> {
  const scoped = jurisdiction === 'global' ? ns : ns.jurisdiction(jurisdiction);
  return scoped.get(scoped.idFromName(tenantDirectoryNameOf(tenantId)));
}

type LedgerRpc = Pick<DirectoryObjectBase, 'recordCrossing' | 'crossing' | 'markCrossingClaimed' | 'settleCrossing' | 'openCrossings'>;

function ledgerPort(stub: LedgerRpc, owner: string, jurisdiction: Jurisdiction): CrossingLedgerPort {
  return {
    owner,
    recordCrossing: async (input) => stub.recordCrossing(owner, jurisdiction, input),
    crossing: async (id) => stub.crossing(owner, jurisdiction, id),
    markCrossingClaimed: async (id) => stub.markCrossingClaimed(owner, jurisdiction, id),
    settleCrossing: async (id, settle) => stub.settleCrossing(owner, jurisdiction, id, settle),
    openCrossings: async (query) => stub.openCrossings(owner, jurisdiction, query),
  };
}

/**
 * The seam (`DirectoryObjects`) over the two namespaces: the registry's ports and each tenant's
 * ledger as RPC stubs, and `complete` as `runCrossing` across them. `jurisdictionOf` answers a
 * tenant's jurisdiction; until something records one, every tenant is `global` (the only value the
 * provisioning boundary accepts, `provisionableJurisdiction`).
 */
export function durableDirectoryObjects(options: {
  registry: DurableObjectNamespace<DirectoryRegistryDO>;
  tenants: DurableObjectNamespace<TenantDirectoryDO>;
  jurisdictionOf?: (tenantId: string) => Jurisdiction;
}): DirectoryObjects {
  const registry = registryStub(options.registry);
  const claims: DirectoryClaimsPort = {
    claim: async (input) => registry.claim(input),
    confirmClaim: async (input) => registry.confirmClaim(input),
    releaseClaim: async (input) => registry.releaseClaim(input),
    readClaim: async (namespace, key) => registry.readClaim(namespace, key),
  };
  const registryPorts = { ...ledgerPort(registry as unknown as LedgerRpc, REGISTRY_OWNER, 'global'), ...claims };
  return {
    registry: () => registryPorts,
    tenant: (tenantId) => {
      const jurisdiction = options.jurisdictionOf?.(tenantId) ?? 'global';
      const stub = tenantDirectoryStub(options.tenants, tenantId, jurisdiction);
      return ledgerPort(stub as unknown as LedgerRpc, tenantOwnerOf(tenantId), jurisdiction);
    },
    complete: (ledger, crossingId) => runCrossing(ledger, claims, crossingId),
  };
}

/**
 * Step 3e: how the directory's cut-over reaches a tenant's object and the registry, or null where the
 * two namespaces are not bound. Every tenant object is addressed `global`, as the dual-write does.
 */
export function durableCutoverSender(env: unknown): CutoverSender | null {
  const registry = Reflect.get(env as object, 'DIRECTORY_REGISTRY');
  const tenants = Reflect.get(env as object, 'TENANT_DIRECTORY');
  if (!isNamespace(registry) || !isNamespace(tenants)) return null;
  const tenantPrefix = tenantOwnerOf('');
  const stubOf = (owner: string) => {
    if (!owner.startsWith(tenantPrefix)) throw new Error(`directory cutover: not a tenant owner: ${owner}`);
    return tenantDirectoryStub(tenants as DurableObjectNamespace<TenantDirectoryDO>, owner.slice(tenantPrefix.length), 'global');
  };
  return {
    defineRoleFirst: async (owner, input) => stubOf(owner).defineRoleFirst(owner, 'global', input),
    listRoles: async (owner, filter) => stubOf(owner).listRolesFirst(owner, 'global', filter),
    getRole: async (owner, tenantId, key) => (await stubOf(owner).getRoleFirst(owner, 'global', tenantId, key)) as RoleDefinition | undefined,
    tupleFirst: async (owner, input) => (await stubOf(owner).tupleFirst(owner, 'global', input)) as { result: TupleOpResult; seq: number | null },
    tupleRead: async (owner, tenantId, q) => stubOf(owner).tupleRead(owner, 'global', tenantId, q),
    owedAfter: async (owner, appliedSeq) => stubOf(owner).owedAfter(owner, 'global', appliedSeq),
    parked: async (owner) => (await stubOf(owner).mirrorStatus()).parked,
    record: async (row) => registryStub(registry as DurableObjectNamespace<DirectoryRegistryDO>).recordTenantCutover(row),
    want: async (input) => (await registryStub(registry as DurableObjectNamespace<DirectoryRegistryDO>).wantTenantCutover(input)) as CutoverWant,
    pendingWants: async (limit, after) => (await registryStub(registry as DurableObjectNamespace<DirectoryRegistryDO>).pendingTenantCutoverWants(limit, after)) as PendingWants,
    settleWant: async (tenantId, seq, at, refusal) => registryStub(registry as DurableObjectNamespace<DirectoryRegistryDO>).settleTenantCutoverWant(tenantId, seq, at, refusal),
    readClaim: async (namespace, key) => {
      const row = await registryStub(registry as DurableObjectNamespace<DirectoryRegistryDO>).readClaim(namespace, key);
      return row ? { holder: row.holder } : null;
    },
  };
}

/** K-68: a tenant object's way to hand its summary to the registry, or null with no registry bound. */
function registrySummarySender(env: unknown): DirectorySummaryConfig['send'] | null {
  const registry = Reflect.get((env ?? {}) as object, 'DIRECTORY_REGISTRY');
  if (!isNamespace(registry)) return null;
  const stub = registryStub(registry as DurableObjectNamespace<DirectoryRegistryDO>);
  return (summary) => stub.applyTenantSummary(summary) as Promise<{ applied: boolean }>;
}

const isNamespace = (value: unknown): value is DurableObjectNamespace =>
  typeof value === 'object' && value !== null && typeof Reflect.get(value, 'idFromName') === 'function' && typeof Reflect.get(value, 'get') === 'function';

/**
 * Step 3b: how the directory's dual-write reaches the objects (`directory-mirror.ts`), or null where
 * the two namespaces are not bound. Every tenant object is addressed `global`, as `durableDirectoryObjects`
 * does until a tenant's jurisdiction is recorded (the only one the provisioning boundary accepts).
 */
/**
 * K-68 (owner decision 2026-12-10): the registry's staff reads that cross tenants, over the
 * deployment's `DIRECTORY_REGISTRY`, or null where it binds none. The team list is the summary each
 * tenant object projects; a hostname's tenant is the registry's own claim, live only (confirmed, or
 * leased and not run out): a released name, or a lease that ran out, answers null.
 */
/**
 * K-68 step 3f, part B2: the registry as the directory asks it to decide a tenant's creation and removal
 * (`directory-tenant-claims.ts`), over the deployment's `DIRECTORY_REGISTRY`, or null where it binds none.
 */
export function durableTenantClaims(env: unknown): TenantClaimsPort | null {
  const registry = Reflect.get(env as object, 'DIRECTORY_REGISTRY');
  if (!isNamespace(registry)) return null;
  const stub = registryStub(registry as DurableObjectNamespace<DirectoryRegistryDO>);
  return {
    claim: async (input) => (await stub.claim(input)) as ClaimOutcome,
    confirmClaim: async (input) => (await stub.confirmClaim(input)) as ConfirmOutcome,
    releaseClaim: async (input) => stub.releaseClaim(input),
    retireTenant: async (input) => (await stub.retireTenantClaims(input)) as TenantRetired,
    tenantRetired: async (tenantId) => (await stub.readClaim('tenant-id', tenantId))?.state === 'tombstone',
  };
}

export function durableRegistryReads(env: unknown): {
  listTenants(query: RegistryTenantQuery): Promise<RegistryTenantPage>;
  hostnameClaim(hostname: string): Promise<{ hostname: string; tenantId: string; scopeId: string | null; state: 'leased' | 'confirmed'; claimedAt: string; confirmedAt: string | null } | null>;
  /** The tenant a connection id or a minted mail tag is claimed for, or null. */
  connectionTenant(by: ConnectionNamedBy): Promise<string | null>;
} | null {
  const registry = Reflect.get(env as object, 'DIRECTORY_REGISTRY');
  if (!isNamespace(registry)) return null;
  const stub = registryStub(registry as DurableObjectNamespace<DirectoryRegistryDO>);
  return {
    listTenants: async (query) => (await stub.listTenantSummaries(query)) as RegistryTenantPage,
    hostnameClaim: async (hostname) => {
      const claim = liveClaim((await stub.readClaim('hostname', hostname)) as ClaimRow | null);
      return claim && {
        hostname, tenantId: claim.holder, scopeId: claim.scopeId, state: claim.state,
        claimedAt: claim.claimedAt, confirmedAt: claim.confirmedAt,
      };
    },
    connectionTenant: async (by) => {
      const claim = 'connectionId' in by ? await stub.readClaim('connection', by.connectionId) : await stub.readClaim('mail-address', by.mailAddress);
      return liveClaim(claim as ClaimRow | null)?.holder ?? null;
    },
  };
}

/** A claim somebody holds now, its holder the tenant's id. A lease that ran out is nobody's
 *  (`directory-crossing.ts`), though its row stays until the next claim. */
function liveClaim(claim: ClaimRow | null): (ClaimRow & { state: 'leased' | 'confirmed' }) | null {
  if (!claim || claim.state === 'tombstone') return null;
  if (claim.state === 'leased' && (claim.leaseUntil === null || claim.leaseUntil <= new Date().toISOString())) return null;
  return { ...claim, state: claim.state };
}

export function durableMirrorSender(env: unknown): MirrorSender | null {
  const registry = Reflect.get(env as object, 'DIRECTORY_REGISTRY');
  const tenants = Reflect.get(env as object, 'TENANT_DIRECTORY');
  if (!isNamespace(registry) || !isNamespace(tenants)) return null;
  const tenantPrefix = tenantOwnerOf('');
  const tenantIdOf = (owner: string): string => {
    if (!owner.startsWith(tenantPrefix)) throw new Error(`directory mirror: not a tenant owner: ${owner}`);
    return owner.slice(tenantPrefix.length);
  };
  const objects = durableDirectoryObjects({
    registry: registry as DurableObjectNamespace<DirectoryRegistryDO>,
    tenants: tenants as DurableObjectNamespace<TenantDirectoryDO>,
  });
  const claims = objects.registry();
  return {
    // Every release first (a hostname handed from one tenant to another is freed before it is claimed
    // again), then every crossing through `runCrossing`, then the releases still left (one whose claim
    // a crossing of this round only just made, such as a tenant that arrived already reaped).
    settleClaims: async (work: readonly { owner: string; claims: MirrorClaimWork }[]): Promise<MirrorClaimReport> => {
      const out: MirrorClaimReport = { claimed: 0, refused: 0, released: 0, errors: 0 };
      const settled = new Set<string>();
      const releaseAll = async () => {
        for (const { owner, claims: w } of work) {
          const stub = tenantDirectoryStub(tenants as DurableObjectNamespace<TenantDirectoryDO>, tenantIdOf(owner), 'global');
          for (const release of w.releases) {
            const id = `${owner}\u0000${release.namespace}\u0000${release.key}\u0000${release.claimId}`;
            if (settled.has(id)) continue;
            try {
              const { released } = await claims.releaseClaim(release);
              if (await stub.settleMirrorRelease(owner, 'global', release, released)) {
                settled.add(id);
                if (released) out.released += 1;
              }
            } catch (err) {
              console.error('directory mirror: a release failed, retried on the next send', err);
              out.errors += 1;
            }
          }
        }
      };
      await releaseAll();
      for (const { owner, claims: w } of work) {
        const ledger = objects.tenant(tenantIdOf(owner));
        for (const crossingId of w.crossings) {
          try {
            const done = await objects.complete(ledger, crossingId);
            if (done.state === 'done') out.claimed += 1;
            else if (done.state === 'failed') out.refused += 1;
          } catch (err) {
            console.error('directory mirror: a claim failed, retried on the next send', err);
            out.errors += 1;
          }
        }
      }
      await releaseAll();
      return out;
    },
    claimWork: async (owner) =>
      tenantDirectoryStub(tenants as DurableObjectNamespace<TenantDirectoryDO>, tenantIdOf(owner), 'global').mirrorClaimWork(owner, 'global'),
    compare: async (owner, req) => {
      if (owner === REGISTRY_OWNER) return registryStub(registry as DurableObjectNamespace<DirectoryRegistryDO>).compareMirror(owner, 'global', req);
      return tenantDirectoryStub(tenants as DurableObjectNamespace<TenantDirectoryDO>, tenantIdOf(owner), 'global').compareMirror(owner, 'global', req);
    },
    routeSources: async (owner, hostnames) =>
      tenantDirectoryStub(tenants as DurableObjectNamespace<TenantDirectoryDO>, tenantIdOf(owner), 'global').routeSources(owner, 'global', hostnames),
    versionPolicies: async (ids) => registryStub(registry as DurableObjectNamespace<DirectoryRegistryDO>).versionPolicies(ids),
    servingPolicies: async (slugs) => registryStub(registry as DurableObjectNamespace<DirectoryRegistryDO>).servingPolicies(slugs),
    send: async (owner, batch) => {
      if (owner === REGISTRY_OWNER) return registryStub(registry as DurableObjectNamespace<DirectoryRegistryDO>).applyMirror(owner, 'global', batch);
      if (!owner.startsWith(tenantPrefix)) throw new Error(`directory mirror: not an owner: ${owner}`);
      const stub = tenantDirectoryStub(tenants as DurableObjectNamespace<TenantDirectoryDO>, owner.slice(tenantPrefix.length), 'global');
      return stub.applyMirror(owner, 'global', batch);
    },
  };
}

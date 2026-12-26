/**
 * Step 3d of the directory split (K-68, directory split; rfc/tenant-scale.md §12): VERIFY. A comparison
 * job reads both sides, owner by owner (the registry, then each tenant in id order), and reports per
 * owner what differs. It decides nothing and moves no read: a report is all it writes.
 *
 * **Off by default, and only beside the mirror.** `DIRECTORY_VERIFY` unset (or `off`) attaches
 * nothing; `on` compares every table the mirror copies, a run at a time, `intervalMs` (six hours)
 * between the end of one run and the start of the next. Switching it off stops it after the page in
 * flight and leaves the last report readable; nothing waits on it.
 *
 * **"Equal" means the same thing on both sides.** A side's rows are read with the capture's own
 * statement (`SELECT t.*`, decoded by `decodeMirrorRow`; the directory's with the backfill's reader,
 * `readOwnerRows`, so with the placement the triggers use) and each is digested by `mirrorRowDigest`.
 * The directory sends one table's page of (key, digest) and the key range it covers; the object
 * digests its own rows in that range and answers which keys it lacks, which it holds beyond the
 * directory's, and which differ.
 *
 * **In flight is not a difference.** A key the answer names is re-read in the directory after the
 * answer came back. It is in flight, and counted apart, when it is still in `directory_mirror_outbox`
 * for that object, when the object holds it parked, or when the directory's row changed since the page
 * was read (the flush may have carried the change to the object between the page and the answer). Only
 * what is left is a difference.
 *
 * **The router's read model, fed from the objects and compared** (the rfc's step 3d). Once an owner's
 * rows show no difference, its read-model entries are built from the objects and compared with the
 * ones the directory publishes, by the same assembly (`routeEntryOfRead`, `servingPolicyEntryOf`):
 * - a tenant: one route entry (`h:`) per hostname of its scopes, from the tenant object's own
 *   hostnames, scopes and tenants (`ROUTE_SOURCE_SQL`) and the registry's version fields;
 * - the registry: one serving-policy entry (`v:`) per vertical, from the registry's own rows.
 * Nothing is written to KV: the router keeps reading what the directory publishes.
 */
import { REGISTRY_OWNER, tenantOwnerOf } from '@substrat-run/kernel';
import {
  MIRROR_OBJECT_OWN_ROWS,
  MIRRORED_TABLES,
  NOT_MIRRORED,
  mirrorKeyColumns,
  mirrorKeySql,
  mirrorKeyTermSql,
  mirrorKeyWhereSql,
  mirrorOwnerRowsSql,
  mirrorCursorOf,
  mirrorRowDigest,
  mirrorTargetsSql,
  objectKindOfOwner,
  quoteIdent,
  decodeMirrorRow,
  type DirectoryMirror,
  type MirrorBackfillPass,
  type MirrorBackfillRunner,
  type MirrorSender,
  type MirrorValue,
} from './directory-mirror.js';
import { ownerFilledByBackfill, readOwnerRows } from './directory-mirror-backfill.js';
import { computeRouteReadModelEntry, routeEntryOfRead } from './route-read-model-publisher.js';
import { publicReadOf } from './route-read-model.js';

// ---------------------------------------------------------------------------
// The object's half: digest its rows of one key range and compare.
// ---------------------------------------------------------------------------

/** One table's page of the directory's rows, as (key, digest), and the key range it covers. */
export interface MirrorCompareRequest {
  table: string;
  /** The range is `(after, upTo]` in key order; null `after` is from the start, null `upTo` to the end. */
  after: string | null;
  upTo: string | null;
  rows: { key: string; digest: string }[];
}

export interface MirrorCompareResult {
  /** Keys the directory holds that the object lacks, and that the object holds beyond the directory's. */
  missing: string[];
  extra: string[];
  /** Keys both hold whose rows differ. */
  differs: string[];
  /** Of those, the keys the object holds parked (in flight, not a difference). */
  parked: string[];
  /** The object held more rows in the range than one answer carries. */
  truncated: boolean;
  /** The copies of this table 3c's ranges removed in the object, by its own count (absent: none, or an older build). */
  removed?: number;
}

/** Rows of a range the object reads at most, so a range a restore left full of extras stays bounded. */
export const MIRROR_COMPARE_MAX_ROWS = 1_000;

/** Rows an object writes itself and the directory never sends: a restored object mints its own epoch (D-78). */
const OBJECT_OWN_ROWS = MIRROR_OBJECT_OWN_ROWS;

/** The object's half: its rows of the request's range, digested and compared. */
export async function compareMirrorRange(sql: SqlStorage, req: MirrorCompareRequest): Promise<MirrorCompareResult> {
  const keys = mirrorKeyColumns(sql, req.table);
  const keyExprs = keys.map((k) => mirrorKeyTermSql(k, 't'));
  const tuple = `(${keyExprs.join(', ')})`;
  const marks = `(${keyExprs.map(() => '?').join(', ')})`;
  const after = mirrorCursorOf(req.after, keys);
  const upTo = req.upTo === null ? null : (JSON.parse(req.upTo) as MirrorValue[]);
  const own = OBJECT_OWN_ROWS[req.table];
  const where = [after ? `${tuple} > ${marks}` : null, upTo ? `${tuple} <= ${marks}` : null, own ? `NOT (${own})` : null].filter((w) => w !== null);
  const rowid = keys[0] === 'rowid' ? ', t.rowid AS "__mirror_rowid"' : '';
  const found = sql
    .exec(
      `SELECT t.*${rowid}, ${mirrorKeySql(keys, 't')} AS "__mirror_key" FROM ${quoteIdent(req.table)} t` +
        (where.length > 0 ? ` WHERE ${where.join(' AND ')}` : '') +
        ` ORDER BY ${keyExprs.join(', ')} LIMIT ?`,
      ...(after ?? []), ...(upTo ?? []), MIRROR_COMPARE_MAX_ROWS + 1,
    )
    .toArray() as Record<string, unknown>[];
  const truncated = found.length > MIRROR_COMPARE_MAX_ROWS;
  const held = new Map<string, string>();
  for (const r of found.slice(0, MIRROR_COMPARE_MAX_ROWS)) held.set(String(r['__mirror_key']), await mirrorRowDigest(decodeMirrorRow(req.table, r).row));
  const wanted = new Map(req.rows.map((r) => [r.key, r.digest]));
  const missing: string[] = [];
  const differs: string[] = [];
  for (const [key, digest] of wanted) {
    const mine = held.get(key);
    if (mine === undefined) missing.push(key);
    else if (mine !== digest) differs.push(key);
  }
  const extra = [...held.keys()].filter((k) => !wanted.has(k));
  const named = [...missing, ...differs, ...extra];
  const parked = named.length === 0
    ? []
    : (sql
        .exec(`SELECT row_key FROM directory_mirror_parked WHERE tbl = ? AND row_key IN (SELECT value FROM json_each(?))`, req.table, JSON.stringify(named))
        .toArray() as { row_key: string }[]).map((r) => r.row_key);
  return { missing, extra, differs, parked, truncated };
}

// ---------------------------------------------------------------------------
// The directory's half: the walk, the report.
// ---------------------------------------------------------------------------

const RUN = 'directory_mirror_verify_run';
const OWNERS = 'directory_mirror_verify';

export const VERIFY_DDL = [
  `CREATE TABLE IF NOT EXISTS ${RUN} (
     id           INTEGER PRIMARY KEY CHECK (id = 1),
     run          INTEGER NOT NULL,
     tables       TEXT NOT NULL,
     phase        TEXT NOT NULL,
     current      TEXT,
     after_tenant TEXT,
     started_at   TEXT NOT NULL,
     finished_at  TEXT
   )`,
  // One row per owner: the comparison in progress (`tally`) and the last one finished (`result`).
  `CREATE TABLE IF NOT EXISTS ${OWNERS} (
     owner       TEXT PRIMARY KEY,
     run         INTEGER NOT NULL,
     ord         INTEGER NOT NULL,
     after       TEXT,
     tally       TEXT NOT NULL,
     started_at  TEXT NOT NULL,
     checked_at  TEXT,
     result      TEXT
   )`,
];

export interface VerifyLimits {
  pageRows: number;
  pagesPerPass: number;
  pauseMs: number;
  /** From the end of one run to the start of the next. */
  intervalMs: number;
  /** Hostnames (a tenant) or verticals (the registry) whose read-model entries one owner compares. */
  entriesPerOwner: number;
}

export const VERIFY_LIMITS: VerifyLimits = {
  pageRows: 100,
  pagesPerPass: 20,
  pauseMs: 1_000,
  intervalMs: 6 * 60 * 60 * 1000,
  entriesPerOwner: 200,
};

/** The switch: unset, empty or `off` compares nothing; `on` compares every mirrored table. Anything else is refused. */
export function parseDirectoryVerify(value: unknown): boolean {
  const text = typeof value === 'string' ? value.trim() : '';
  if (text === '' || text === 'off') return false;
  if (text === 'on') return true;
  throw new Error(`directory verify: ${text} is not on or off`);
}

export type DifferenceKind = 'missing' | 'extra' | 'differs';

/** One owner's comparison: what was read, what differs, what was in flight. */
export interface VerifyTally {
  rows: number;
  missing: number;
  extra: number;
  differs: number;
  inFlight: number;
  /** A range on the object's side held more rows than one answer carries: the extras are a floor. */
  truncated: number;
  /** The first differences, for staff: which table, which key, which kind. */
  sample: { table: string; key: string; kind: DifferenceKind }[];
  /**
   * Keys the object holds beyond the directory's, per table: what a refill's removal (3c's `ranges`) is read
   * against, one run before and one after. Absent from a tally an older build wrote.
   */
  extraByTable?: Record<string, number>;
  /**
   * The copies 3c's ranges removed in the object, per table, by the object's own count as its answers gave it
   * (`directory_mirror_removed`): the number staff read, never a sum of the backfill's answers.
   */
  removedByTable?: Record<string, number>;
  /** The read model fed from the objects: entries compared, how many differ, which. Null until the rows verify. */
  entries: { checked: number; differ: number; inFlight: boolean; sample: string[]; truncated: boolean } | null;
  /** The backfill had filled this owner when its comparison started (null: the backfill is not on). */
  filled: boolean | null;
  /** An object refused a page; the comparison stopped there. */
  error: string | null;
}

export interface VerifyOwner {
  owner: string;
  /** The last finished comparison: when, and what it found. Null until one finished. */
  checkedAt: string | null;
  result: (VerifyTally & { verified: boolean }) | null;
  /** The comparison in progress in the current run, if this owner's is not finished: as the last pass left it. */
  inProgress: VerifyTally | null;
  /** Tables an object may hold an old copy of that no comparison reads: never "equal" (`RETIRED_MIRROR_ROUTES`). */
  notMirrored: readonly { table: string; reason: string }[];
}

/** An owner's last finished comparison (`DirectoryVerify.receiptOf`). */
export interface ComparisonReceipt {
  checkedAt: string;
  result: VerifyTally & { verified: boolean };
  /** The tables it compared, or null when no row keeps them (it finished in an earlier run). */
  tables: string[] | null;
}

export interface VerifyStatus {
  enabled: true;
  run: number | null;
  phase: 'walk' | 'done' | null;
  startedAt: string | null;
  /** When the current run finished (null while it walks), and when the last finished run did. */
  finishedAt: string | null;
  lastFinishedAt: string | null;
  tenants: number;
  /** Owners whose last finished comparison found no difference, found some, or stopped on an error. */
  verified: number;
  differing: number;
  errored: number;
  /** The next run starts no earlier than this. */
  nextRunAt: string | null;
  /** Tables no comparison reads, whatever an object holds of them (`RETIRED_MIRROR_ROUTES`). */
  notMirrored: readonly { table: string; reason: string }[];
}

interface RunRow {
  run: number;
  tables: string;
  phase: 'walk' | 'done';
  current: string | null;
  after_tenant: string | null;
  started_at: string;
  finished_at: string | null;
}

interface OwnerRow {
  owner: string;
  run: number;
  ord: number;
  after: string | null;
  tally: string;
  started_at: string;
  checked_at: string | null;
  result: string | null;
}

/** How the directory reaches the objects for a comparison (`durableMirrorSender`). */
export interface MirrorVerifySender {
  compare(owner: string, req: MirrorCompareRequest): Promise<MirrorCompareResult>;
  /** A tenant object's route reads, one per hostname (`readRouteSourceOfTenant`). */
  routeSources(owner: string, hostnames: readonly string[]): Promise<{ row: Record<string, unknown> | null; refused: { region: string | null; jurisdiction: string | null } | null }[]>;
  /** The registry's version fields by id (`VERSION_POLICY_SQL`). */
  versionPolicies(ids: readonly string[]): Promise<Record<string, unknown>[]>;
  /** The registry's serving-policy entries by slug, as the directory computes them. */
  servingPolicies(slugs: readonly string[]): Promise<(Record<string, unknown> | null)[]>;
}

export interface DirectoryVerifyOptions {
  sql: SqlStorage;
  transaction: <T>(fn: () => T) => T;
  sender: MirrorVerifySender;
  quiet: () => boolean;
  /** Whether 3c's backfill has filled an owner (`DirectoryBackfill.filled`), where it is on; else read from its tables. */
  filledOf?: (owner: string) => boolean | null;
  limits?: Partial<VerifyLimits>;
  now?: () => number;
}

const SAMPLE_MAX = 20;

/** The tenant id the walk stood at before `tenantId`, so the next page reaches `tenantId` again. */
const previousTenantOf = (sql: SqlStorage, tenantId: string): string =>
  (sql.exec(`SELECT tenant_id FROM tenants WHERE tenant_id < ? ORDER BY tenant_id DESC LIMIT 1`, tenantId).toArray()[0] as { tenant_id: string } | undefined)?.tenant_id ?? '';
const tenantPrefix = tenantOwnerOf('');

const emptyTally = (filled: boolean | null): VerifyTally => ({
  rows: 0, missing: 0, extra: 0, differs: 0, inFlight: 0, truncated: 0, sample: [], extraByTable: {}, removedByTable: {}, entries: null, filled, error: null,
});

const verified = (t: VerifyTally): boolean =>
  t.error === null && t.missing + t.extra + t.differs === 0 && t.truncated === 0 && !!t.entries && t.entries.differ === 0;

/** The directory's half of 3d, one per `ControlPlaneDO` instance while the switch is on beside the mirror. */
export class DirectoryVerify implements MirrorBackfillRunner {
  private readonly sql: SqlStorage;
  private readonly limits: VerifyLimits;
  private readonly keys = new Map<string, string[]>();

  constructor(private readonly options: DirectoryVerifyOptions) {
    this.sql = options.sql;
    this.limits = { ...VERIFY_LIMITS, ...options.limits };
  }

  private now(): number {
    return (this.options.now ?? Date.now)();
  }

  private iso(ms = this.now()): string {
    return new Date(ms).toISOString();
  }

  private keyColumns(table: string): string[] {
    let keys = this.keys.get(table);
    if (!keys) this.keys.set(table, (keys = mirrorKeyColumns(this.sql, table)));
    return keys;
  }

  /** Every table the mirror copies now, in placement order. */
  private mirrored(): string[] {
    const on = new Set((this.sql.exec(`SELECT tbl FROM directory_mirror_tables`).toArray() as { tbl: string }[]).map((r) => r.tbl));
    return MIRRORED_TABLES.filter((t) => on.has(t));
  }

  private runRow(): RunRow | null {
    return (this.sql.exec(`SELECT run, tables, phase, current, after_tenant, started_at, finished_at FROM ${RUN} WHERE id = 1`).toArray()[0] as unknown as RunRow | undefined) ?? null;
  }

  private nextRunAt(run: RunRow | null): number | null {
    if (!run || run.phase !== 'done' || run.finished_at === null) return null;
    return Date.parse(run.finished_at) + this.limits.intervalMs;
  }

  wanted(): boolean {
    if (this.mirrored().length === 0) return false;
    const run = this.runRow();
    if (!run || run.phase === 'walk') return true;
    return this.now() >= this.nextRunAt(run)!;
  }

  /** The run in effect, a new one once the last finished and its interval passed. In the caller's transaction. */
  private ensureRun(): RunRow | null {
    const tables = this.mirrored();
    if (tables.length === 0) return null;
    const held = this.runRow();
    if (held && (held.phase === 'walk' || this.now() < this.nextRunAt(held)!)) return held;
    this.sql.exec(
      `INSERT INTO ${RUN} (id, run, tables, phase, current, after_tenant, started_at, finished_at) VALUES (1, ?, ?, 'walk', NULL, NULL, ?, NULL)
         ON CONFLICT (id) DO UPDATE SET run = excluded.run, tables = excluded.tables, phase = 'walk', current = NULL, after_tenant = NULL,
           started_at = excluded.started_at, finished_at = NULL`,
      (held?.run ?? 0) + 1, JSON.stringify(tables), this.iso(),
    );
    return this.runRow();
  }

  private ownerRow(owner: string): OwnerRow | null {
    return (this.sql.exec(`SELECT * FROM ${OWNERS} WHERE owner = ?`, owner).toArray()[0] as unknown as OwnerRow | undefined) ?? null;
  }

  /** The owner the next page is for: the one in progress, else the registry, else the next tenant. Null: the run is done. */
  private nextOwner(run: RunRow): string | null {
    if (run.current) return run.current;
    let owner: string;
    const registry = this.ownerRow(REGISTRY_OWNER);
    if (!registry || registry.run !== run.run) {
      owner = REGISTRY_OWNER;
    } else {
      const next = this.sql.exec(`SELECT tenant_id FROM tenants WHERE tenant_id > ? ORDER BY tenant_id LIMIT 1`, run.after_tenant ?? '').toArray()[0] as
        | { tenant_id: string }
        | undefined;
      if (!next) {
        this.sql.exec(`UPDATE ${RUN} SET phase = 'done', finished_at = ? WHERE id = 1`, this.iso());
        return null;
      }
      owner = tenantOwnerOf(next.tenant_id);
      this.sql.exec(`UPDATE ${RUN} SET after_tenant = ? WHERE id = 1`, next.tenant_id);
    }
    this.sql.exec(`UPDATE ${RUN} SET current = ? WHERE id = 1`, owner);
    this.sql.exec(
      `INSERT INTO ${OWNERS} (owner, run, ord, after, tally, started_at, checked_at, result) VALUES (?, ?, 0, NULL, ?, ?, NULL, NULL)
         ON CONFLICT (owner) DO UPDATE SET run = excluded.run, ord = 0, after = NULL, tally = excluded.tally, started_at = excluded.started_at`,
      owner, run.run, JSON.stringify(emptyTally(this.options.filledOf ? this.options.filledOf(owner) : ownerFilledByBackfill(this.sql, owner))), this.iso(),
    );
    return owner;
  }

  private tablesOf(run: RunRow, owner: string): string[] {
    const kind = objectKindOfOwner(owner);
    return (JSON.parse(run.tables) as string[]).filter((t) => mirrorOwnerRowsSql(t, 't', kind) !== null);
  }

  /** The directory's row of a key as it stands now, digested; null when it is gone or no longer this owner's. */
  private async currentDigest(table: string, owner: string, key: string): Promise<string | null> {
    const keys = this.keyColumns(table);
    const where = mirrorKeyWhereSql(keys, 't');
    const rowid = keys[0] === 'rowid' ? ', t.rowid AS "__mirror_rowid"' : '';
    const found = this.sql
      .exec(`SELECT t.*${rowid} FROM ${quoteIdent(table)} t WHERE ${where} AND ? IN (${mirrorTargetsSql(table, 't').join(', ')})`, ...(JSON.parse(key) as MirrorValue[]), owner)
      .toArray()[0] as Record<string, unknown> | undefined;
    return found ? mirrorRowDigest(decodeMirrorRow(table, found).row) : null;
  }

  private queued(owner: string, table: string): Set<string> {
    return new Set(
      (this.sql.exec(`SELECT row_key FROM directory_mirror_outbox WHERE target = ? AND tbl = ?`, owner, table).toArray() as { row_key: string }[]).map((r) => r.row_key),
    );
  }

  /** One page of one table: read and digest, ask the object, re-read what it named. */
  private async comparePage(run: RunRow, owner: string, row: OwnerRow, tally: VerifyTally): Promise<{ ord: number; after: string | null; done: boolean }> {
    const tables = this.tablesOf(run, owner);
    const page = this.options.transaction(() =>
      readOwnerRows(this.sql, (t) => this.keyColumns(t), tables, owner, { ord: row.ord, after: row.after }, { rows: this.limits.pageRows, bytes: Number.MAX_SAFE_INTEGER, spanTables: false }),
    );
    const table = tables[row.ord];
    if (table === undefined) return { ord: row.ord, after: null, done: true };
    const digests = new Map<string, string>();
    for (const c of page.changes) digests.set(c.key, await mirrorRowDigest(c.row!));
    // The range this page covers: to its last key, or to the end of the table once the page reached it.
    const tableDone = page.ord > row.ord;
    const upTo = tableDone ? null : page.after;
    const answer = await this.options.sender.compare(owner, { table, after: row.after, upTo, rows: [...digests].map(([key, digest]) => ({ key, digest })) });
    tally.rows += page.changes.length;
    if (answer.truncated) tally.truncated += 1;
    // Every range of a table answers the same count: set, never added.
    if (answer.removed) (tally.removedByTable ??= {})[table] = answer.removed;
    const queued = this.queued(owner, table);
    const parked = new Set(answer.parked);
    const named: { key: string; kind: DifferenceKind }[] = [
      ...answer.missing.map((key) => ({ key, kind: 'missing' as const })),
      ...answer.differs.map((key) => ({ key, kind: 'differs' as const })),
      ...answer.extra.map((key) => ({ key, kind: 'extra' as const })),
    ];
    for (const { key, kind } of named) {
      const now = await this.currentDigest(table, owner, key);
      // Changed since the page was read (or, for an extra, written since): the flush is carrying it.
      const moved = kind === 'extra' ? now !== null : now !== digests.get(key);
      if (queued.has(key) || parked.has(key) || moved) {
        tally.inFlight += 1;
        continue;
      }
      tally[kind] += 1;
      if (kind === 'extra') (tally.extraByTable ??= {})[table] = (tally.extraByTable[table] ?? 0) + 1;
      if (tally.sample.length < SAMPLE_MAX) tally.sample.push({ table, key, kind });
    }
    return { ord: page.ord, after: tableDone ? null : page.after, done: page.done };
  }

  /** The owner's read-model entries, built from the objects and compared with the directory's. */
  private async compareEntries(owner: string): Promise<NonNullable<VerifyTally['entries']>> {
    const { sender } = this.options;
    const limit = this.limits.entriesPerOwner;
    const inFlight = this.sql.exec(`SELECT 1 FROM directory_mirror_outbox WHERE target = ? LIMIT 1`, owner).toArray().length > 0;
    const out = { checked: 0, differ: 0, inFlight, sample: [] as string[], truncated: false };
    if (inFlight) return out;
    if (owner === REGISTRY_OWNER) {
      const slugs = (this.sql.exec(`SELECT slug FROM verticals ORDER BY slug LIMIT ?`, limit + 1).toArray() as { slug: string }[]).map((r) => r.slug);
      out.truncated = slugs.length > limit;
      const mine = slugs.slice(0, limit);
      const theirs = await sender.servingPolicies(mine);
      mine.forEach((slug, i) => {
        out.checked += 1;
        if (JSON.stringify(computeRouteReadModelEntry(this.sql, `v:${slug}`)) !== JSON.stringify(theirs[i] ?? null)) {
          out.differ += 1;
          if (out.sample.length < SAMPLE_MAX) out.sample.push(`v:${slug}`);
        }
      });
      return out;
    }
    const tenantId = owner.slice(tenantPrefix.length);
    const hostnames = (this.sql.exec(
      `SELECT h.hostname FROM hostnames h WHERE h.scope_id IN (SELECT s.scope_id FROM scopes s WHERE s.tenant_id = ?) AND h.tenant_id = ? ORDER BY h.hostname LIMIT ?`,
      tenantId, tenantId, limit + 1,
    ).toArray() as { hostname: string }[]).map((r) => r.hostname);
    out.truncated = hostnames.length > limit;
    const mine = hostnames.slice(0, limit);
    if (mine.length === 0) return out;
    const expected = mine.map((h) => JSON.stringify(computeRouteReadModelEntry(this.sql, `h:${h}`)));
    const reads = await sender.routeSources(owner, mine);
    const ids = [...new Set(reads.map((r) => r.row?.['vertical_version_id']).filter((id): id is string => typeof id === 'string'))];
    const versions = new Map((ids.length > 0 ? await sender.versionPolicies(ids) : []).map((v) => [String(v['version_id']), v]));
    mine.forEach((hostname, i) => {
      out.checked += 1;
      const read = reads[i] ?? { row: null, refused: null };
      const id = read.row?.['vertical_version_id'];
      const v = typeof id === 'string' ? versions.get(id) : undefined;
      // A bound version the registry does not hold reads as the directory's LEFT JOIN does: none.
      const version = v
        ? { id: String(v['version_id']), deployment_ref: v['version_ref'] as string | null, outbound_json: v['outbound_json'] as string | null, calls_json: v['calls_json'] as string | null, scope_stores_json: v['scope_stores_json'] as string | null, ...publicReadOf({ public_read_json: v['public_read_json'] as string | null }) }
        : null;
      if (JSON.stringify(routeEntryOfRead(read, version)) !== expected[i]) {
        out.differ += 1;
        if (out.sample.length < SAMPLE_MAX) out.sample.push(`h:${hostname}`);
      }
    });
    return out;
  }

  /**
   * A table this run compares was switched on after the owner's comparison began: the dual-write was stopped
   * and resumed, or switched off and on, part-way through. What changed meanwhile was never queued, and the
   * tables read before it are not read again, so the comparison finishes without a result (`forget`). Judged
   * on `since`, so it holds whether or not the comparison was switched on when the dual-write came back.
   */
  private switchedOnSince(owner: string, run: RunRow): boolean {
    return this.sql.exec(
      `SELECT 1 FROM directory_mirror_tables WHERE since >= (SELECT started_at FROM ${OWNERS} WHERE owner = ?) AND tbl IN (SELECT value FROM json_each(?)) LIMIT 1`,
      owner, run.tables,
    ).toArray().length > 0;
  }

  /** Record an owner's progress, or finish it: the tally becomes its result, and the walk moves on. */
  private save(run: RunRow, owner: string, at: { ord: number; after: string | null }, tally: VerifyTally, finished: boolean): number {
    return this.options.transaction(() => {
      const held = this.runRow();
      if (!held || held.run !== run.run) return 0;
      let rows = this.sql.exec(`UPDATE ${OWNERS} SET ord = ?, after = ?, tally = ? WHERE owner = ? AND run = ?`, at.ord, at.after, JSON.stringify(tally), owner, run.run).rowsWritten;
      if (finished) {
        const result = { ...tally, verified: verified(tally) };
        if (this.switchedOnSince(owner, run)) this.forget(owner);
        // Not for a comparison begun before its object's storage was replaced (`forget`).
        rows += this.sql.exec(`UPDATE ${OWNERS} SET checked_at = ?, result = ? WHERE owner = ? AND started_at <> ''`, this.iso(), JSON.stringify(result), owner).rowsWritten;
        rows += this.sql.exec(`UPDATE ${RUN} SET current = NULL WHERE id = 1`).rowsWritten;
      }
      return rows;
    });
  }

  /**
   * One pass. The owner in progress keeps its cursor and tally here between its pages, and they are
   * written once: when it finishes, or when the pass ends with it unfinished, whichever way the pass ends.
   * An owner that spans passes therefore resumes where the last pass stopped; one whose pass the isolate
   * dropped resumes where the pass before it stopped, and reads those pages again. Passes never overlap
   * (the mirror runs them one at a time), so nothing else moves the cursor while it is held.
   */
  async pass(): Promise<MirrorBackfillPass> {
    const before = this.runRow()?.phase;
    const out: MirrorBackfillPass = {
      pages: 0, rows: 0, filled: 0, failed: 0, claims: false, more: false, nextAt: null, deferred: false, rowsWrittenDirectory: 0, rowsWrittenObjects: 0,
    };
    type Progress = { at: { ord: number; after: string | null }; tally: VerifyTally };
    let held: (Progress & { run: RunRow; owner: string }) | null = null;
    try {
      for (let i = 0; i < this.limits.pagesPerPass; i++) {
        if (!this.options.quiet()) {
          out.deferred = true;
          out.more = true;
          return out;
        }
        const picked = this.options.transaction(() => {
          const run = this.ensureRun();
          if (!run || run.phase === 'done') return null;
          const owner = this.nextOwner(run);
          if (!owner) return null;
          const row = this.ownerRow(owner);
          // An owner in progress whose row is gone: start it again on the next page.
          if (!row || row.run !== run.run) {
            this.sql.exec(`UPDATE ${RUN} SET current = NULL WHERE id = 1`);
            if (run.after_tenant !== null && owner !== REGISTRY_OWNER) this.sql.exec(`UPDATE ${RUN} SET after_tenant = ? WHERE id = 1`, previousTenantOf(this.sql, owner.slice(tenantPrefix.length)));
            return 'again' as const;
          }
          return { run, owner, row };
        });
        if (picked === 'again') {
          // Its row is gone, so it starts again from its first table, and what this pass held of it goes too.
          held = null;
          continue;
        }
        if (!picked) break;
        const { run, owner } = picked;
        // This pass's own progress on the owner (the walk stays on an unfinished owner), else what the last pass saved.
        const from: Progress = held ?? { at: { ord: picked.row.ord, after: picked.row.after }, tally: JSON.parse(picked.row.tally) as VerifyTally };
        held = null;
        const tally = from.tally;
        const readBefore = tally.rows;
        let at: { ord: number; after: string | null; done: boolean };
        try {
          at = await this.comparePage(run, owner, { ...picked.row, ord: from.at.ord, after: from.at.after }, tally);
          if (at.done) tally.entries = tally.missing + tally.extra + tally.differs === 0 ? await this.compareEntries(owner) : null;
        } catch (err) {
          console.error(`directory verify: ${owner} stopped on an error; the next run compares it again`, err);
          tally.error = String((err as Error)?.message ?? err).slice(0, 500);
          out.rowsWrittenDirectory += this.save(run, owner, from.at, tally, true);
          out.failed += 1;
          continue;
        }
        out.pages += 1;
        out.rows += tally.rows - readBefore;
        if (at.done) {
          out.rowsWrittenDirectory += this.save(run, owner, at, tally, true);
          out.filled += 1;
        } else {
          held = { run, owner, at: { ord: at.ord, after: at.after }, tally };
        }
      }
    } finally {
      // The pass ends with an owner unfinished (its page budget spent, a running method, a throw): save where it stands.
      if (held) out.rowsWrittenDirectory += this.save(held.run, held.owner, held.at, held.tally, false);
    }
    const run = this.runRow();
    if (run?.phase === 'done' && (out.pages > 0 || out.failed > 0 || before !== 'done')) this.logRun(run);
    if (run?.phase === 'done') {
      out.more = true;
      out.nextAt = this.nextRunAt(run);
    } else {
      out.more = this.wanted();
      if (out.more) out.nextAt = this.now() + this.limits.pauseMs;
    }
    return out;
  }

  /**
   * One line when a run ends, so its verdict can be read from the logs as well as from the staff report:
   * counts, and the tables a difference was sampled in. No owner and no key: the report names those.
   */
  private logRun(run: RunRow): void {
    // Only the owners this run compared: a row an earlier run left (a tenant restored away since) is the
    // staff report's history, not this run's verdict.
    const { tenants } = this.status();
    const c = this.sql.exec(
      `SELECT SUM(CASE WHEN json_extract(result, '$.verified') = 1 THEN 1 ELSE 0 END) AS ok,
              SUM(CASE WHEN result IS NOT NULL AND json_extract(result, '$.verified') = 0 AND json_extract(result, '$.error') IS NULL THEN 1 ELSE 0 END) AS differing,
              SUM(CASE WHEN json_extract(result, '$.error') IS NOT NULL THEN 1 ELSE 0 END) AS errored
         FROM ${OWNERS} WHERE run = ?`,
      run.run,
    ).one() as { ok: number | null; differing: number | null; errored: number | null };
    const [equal, differing, errored] = [Number(c.ok ?? 0), Number(c.differing ?? 0), Number(c.errored ?? 0)];
    const samples = this.sql.exec(
      `SELECT json_extract(s.value, '$.table') || ' ' || json_extract(s.value, '$.kind') AS at, COUNT(*) AS n
         FROM ${OWNERS} o, json_each(o.result, '$.sample') s WHERE o.run = ? GROUP BY 1 ORDER BY 2 DESC, 1 LIMIT 20`,
      run.run,
    ).toArray() as { at: string; n: number }[];
    console.log(JSON.stringify({
      directoryVerify: 'run', run: run.run, tenants, verified: equal, differing, errored, samples: Object.fromEntries(samples.map((s) => [s.at, Number(s.n)])),
    }));
  }

  status(): VerifyStatus {
    const run = this.runRow();
    const tenants = Number((this.sql.exec(`SELECT COUNT(*) AS n FROM tenants`).one() as { n: number }).n);
    const counts = this.sql.exec(
      `SELECT SUM(CASE WHEN json_extract(result, '$.verified') = 1 THEN 1 ELSE 0 END) AS ok,
              SUM(CASE WHEN result IS NOT NULL AND json_extract(result, '$.verified') = 0 AND json_extract(result, '$.error') IS NULL THEN 1 ELSE 0 END) AS differing,
              SUM(CASE WHEN json_extract(result, '$.error') IS NOT NULL THEN 1 ELSE 0 END) AS errored,
              MAX(checked_at) AS last
         FROM ${OWNERS}`,
    ).one() as { ok: number | null; differing: number | null; errored: number | null; last: string | null };
    const next = this.nextRunAt(run);
    return {
      enabled: true,
      run: run?.run ?? null,
      phase: run?.phase ?? null,
      startedAt: run?.started_at ?? null,
      finishedAt: run?.finished_at ?? null,
      lastFinishedAt: run?.phase === 'done' ? run.finished_at : counts.last,
      tenants,
      verified: Number(counts.ok ?? 0),
      differing: Number(counts.differing ?? 0),
      errored: Number(counts.errored ?? 0),
      nextRunAt: next === null ? null : this.iso(next),
      notMirrored: NOT_MIRRORED,
    };
  }

  /**
   * The owner's last finished comparison, and the tables it compared when a row still says so. A run
   * fixes its tables when it starts (`ensureRun`), and only the run row keeps them, so they are known
   * only for a comparison that finished in the run the row holds. Null `tables`: it finished in an
   * earlier run, or this run is comparing the owner again. A table the mirror switched on during a
   * run is not in that run's tables. Null: no comparison of this owner has finished. Read-only.
   */
  receiptOf(owner: string): ComparisonReceipt | null {
    const row = this.ownerRow(owner);
    if (!row || row.checked_at === null || row.result === null) return null;
    const run = this.runRow();
    const tables = run && row.run === run.run && run.current !== owner ? this.tablesOf(run, owner) : null;
    return { checkedAt: row.checked_at, result: JSON.parse(row.result) as NonNullable<VerifyOwner['result']>, tables };
  }

  /**
   * An owner's object was replaced under it (D-78: a restore, a rewind): its last comparison says nothing
   * about what the object now holds, so no flip may rest on it, and one in progress finishes without a
   * result. The next run compares it again. Also how `save` ends a comparison the dual-write was off during.
   */
  forget(owner: string): void {
    this.sql.exec(`UPDATE ${OWNERS} SET checked_at = NULL, result = NULL, started_at = '' WHERE owner = ?`, owner);
  }

  /** A page of owners' reports in owner order after `after`, or the one `owner` names. */
  owners(query: { after?: string; owner?: string; limit?: number } = {}): VerifyOwner[] {
    const limit = Math.max(1, Math.min(query.limit ?? 100, 500));
    const run = this.runRow();
    const rows = (query.owner
      ? this.sql.exec(`SELECT * FROM ${OWNERS} WHERE owner = ?`, query.owner)
      : this.sql.exec(`SELECT * FROM ${OWNERS} WHERE owner > ? ORDER BY owner LIMIT ?`, query.after ?? '', limit)
    ).toArray() as unknown as OwnerRow[];
    return rows.map((r) => ({
      owner: r.owner,
      checkedAt: r.checked_at,
      result: r.result === null ? null : (JSON.parse(r.result) as VerifyOwner['result']),
      inProgress: run && run.current === r.owner ? (JSON.parse(r.tally) as VerifyTally) : null,
      notMirrored: NOT_MIRRORED,
    }));
  }
}

/** The verify sender's half of a `MirrorSender`, or null when the sender cannot compare. */
const verifySenderOf = (sender: MirrorSender): MirrorVerifySender | null =>
  sender.compare && sender.routeSources && sender.versionPolicies && sender.servingPolicies
    ? { compare: sender.compare, routeSources: sender.routeSources, versionPolicies: sender.versionPolicies, servingPolicies: sender.servingPolicies }
    : null;

/**
 * The directory's comparison as its environment sets it, attached to its mirror: null when
 * `DIRECTORY_VERIFY` is off or refused, or there is no mirror. Its tables are created only when on.
 */
export function directoryVerifyFor(
  env: unknown,
  mirror: DirectoryMirror | null,
  limits?: Partial<VerifyLimits>,
  filledOf?: (owner: string) => boolean | null,
): DirectoryVerify | null {
  let on: boolean;
  try {
    on = parseDirectoryVerify(Reflect.get(env as object, 'DIRECTORY_VERIFY'));
  } catch (err) {
    console.error('directory verify: DIRECTORY_VERIFY refused, the comparison stays off:', (err as Error).message);
    return null;
  }
  if (!on) return null;
  if (!mirror) {
    console.error('directory verify: DIRECTORY_VERIFY is on but the mirror is off (DIRECTORY_MIRROR); nothing is compared');
    return null;
  }
  const { sql, transaction, sender, quiet, now } = mirror.options;
  const verifySender = verifySenderOf(sender);
  if (!verifySender) {
    console.error('directory verify: the mirror cannot reach the objects for a comparison; nothing is compared');
    return null;
  }
  const verify = new DirectoryVerify({
    sql, transaction, sender: verifySender, quiet, ...(filledOf ? { filledOf } : {}), ...(limits ? { limits } : {}), ...(now ? { now } : {}),
  });
  transaction(() => {
    for (const stmt of VERIFY_DDL) sql.exec(stmt);
  });
  mirror.attachBackfill(verify);
  return verify;
}

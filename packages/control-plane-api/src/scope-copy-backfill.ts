import type { AdminAction, AdminLogEntry, ChannelHistoryEntry, PlatformActorId, ScopeId, TenantId } from '@substrat-run/contracts';
import { BACKFILL_MOVE_ID, withheldOpsFailure, type HostAdmin } from '@substrat-run/kernel';
import { hasCarriedAwayTombstone, listAllScopeScriptCopies, routeOfScope, type ScopeCopyCleanup } from './scope-copy-cleanup.js';

/**
 * The backfill of copies made before the directory's copy ledger existed (#1722).
 *
 * A copy move records both its scripts in the ledger before it writes, so reap and erasure reach
 * every copy made since. A scope's data lived in other scripts before that, and nothing names
 * those copies to reap or erasure. The admin log is never swept, so a scope's own rows say where
 * it was routed, and so where its store was. This walks the log, oldest first, one page per
 * call, and records each such script the ledger does not know yet as `retained`.
 *
 * **Where a scope's data lived** is derived from the scope's whole timeline, never from one row:
 * - **A pin.** Each `setScopeServingRef` row names the serving script before and after; while
 *   pinned, the scope's route was that script. The pin at birth is the first such row's `before`,
 *   or the directory's current pin when the scope has none. An unpin routes the scope to what it
 *   falls back on, the version bound then (or its slug, never bound), which is a home too.
 * - **A bind while unpinned.** A `bindScopeVersion` row names a version (and a promote's row the
 *   version before it), whose registry row names its script. It is a home only while the scope was
 *   not pinned: a pinned scope's bind (a private vertical's promote moves the pointer of every
 *   served install) routes nothing there, and its script never held the scope's store.
 * - **Birth by slug.** A non-preview scope born unpinned was provisioned through its vertical's
 *   slug, into the script of the version on `prod` at that instant (`listChannelHistory`), and no
 *   later row names that script unless a bind happens to. A preview is born by its own bind.
 * - **A fork** is born into the script its source was routed to at that instant, whatever pin its
 *   own row took, derived the same way from the source's timeline (the source's slug resolves to
 *   its vertical's serving script when that vertical served in place then).
 *
 * What cannot be derived is a **failure**: reported in every response, written as an ops record on
 * a real run (`scope.copy-backfill`), never marked clean, and reported again on a re-run. That is a
 * row naming no version, a version the registry no longer holds or that names no script, a scope
 * or fork source whose directory row is gone, a scope with no `provisionScope` row (its other rows
 * are still derived), a slug with no `prod` version at the time or one that changed while the store
 * may have been born (from `BIRTH_WINDOW_MS` before the birth row to the scope's activation: the
 * row can come before or after the birth, see `slugAt`), a script no deployment answers for, and a
 * store that cannot be read.
 *
 * - **Never a wipe, never a phantom.** `retained` is reached by reap and erasure and is never swept.
 *   A real run reads one thing, the derived home's `_substrat_meta`, for the tombstone that proves
 *   an earlier wipe ran. A dry run touches no store at all: it resolves each script's deployment and
 *   reports what a real run would check.
 * - **Taken over by the ledger.** Once a move's own entry for the same script settles `done`, the
 *   backfilled entry settles with it (`COPY_BACKFILL_SUPERSEDE_SQL`).
 * - **Idempotent and resumable.** `backfillScopeScriptCopy` writes nothing for a script the ledger
 *   already names for the scope; `nextCursor` is the last row read. Admin-log ids are minted before
 *   their row is written, so a row in flight while a page is read can sort below the cursor and be
 *   skipped. That is harmless here: the rows this exists for were written before the ledger existed.
 * - **No race with a live move.** The entry is never pending, so no move's confirmation and no lease
 *   sweep acts on it; a reap claim refuses it, and an erasure that read the inventory first refuses
 *   to finalize on the changed count and is retried.
 * - **Erasures that came first.** Each recorded entry is audited as `backfillScopeCopy` with the
 *   erasure epoch it was written under, and every erasure records its own (`ErasureEpochStamp`). A
 *   subject whose last erasure did not reach the latest recorded copy (`erasedBeforeBackfill`) is
 *   reported by every run, and a real run writes an ops record for each scope (`erased-before`).
 *   Erasing them again is the operator's call.
 */

export const BACKFILL_PAGE_MAX = 200;

/**
 * How long BEFORE its `provisionScope` row a store may have been born. `POST /verticals/:slug/instances`
 * provisions in the vertical first and writes the directory row after, inside one request, whose
 * `retryTransient` waits about three seconds at most, and whose calls to a script just made wait no
 * later than a minute after it was (`FRESH_SCRIPT_MS`): fifteen minutes is a generous margin over
 * that, not a measured bound. The other side of the window has no constant (`birthEnd`).
 */
export const BIRTH_WINDOW_MS = 15 * 60_000;

export type CopyBackfillOutcome =
  /** Dry run: a derived home whose deployment resolves; a real run checks its store, then records it. */
  | 'would-record'
  | 'recorded'
  /** The ledger already names this script for the scope. */
  | 'ledgered'
  /** The scope routes to this script now: the route reaches it. */
  | 'route'
  /** The store holds a wipe's tombstone: nothing of the scope is left there. */
  | 'wiped'
  | 'failure';

export interface CopyBackfillEntry {
  /** The admin-log row the script was derived from. */
  fromLogId: string;
  tenantId: string | null;
  scopeId: string | null;
  scriptRef: string | null;
  outcome: CopyBackfillOutcome;
  /** Why a failure is one. */
  reason?: string;
}

export interface CopyBackfillPage {
  dryRun: boolean;
  /** The last row read: pass it back as `cursor` to go on. */
  nextCursor: string | null;
  /** The page came back short: the log has no more rows after `nextCursor`. */
  done: boolean;
  rowsRead: number;
  entries: CopyBackfillEntry[];
  counts: Record<CopyBackfillOutcome, number>;
  /**
   * Scopes on this page with a backfilled copy and subjects erased there before it was recorded:
   * those erasures never reached it, so each subject must be erased again. Reported, never run.
   */
  erasedBefore: { tenantId: string; scopeId: string; subjects: string[] }[];
}

type Candidate = { scriptRef: string } | { failure: string };
type Version = Awaited<ReturnType<HostAdmin['getVersion']>>;

/** The rows a page walks: each can name a home. */
const TIMELINE: AdminAction[] = ['provisionScope', 'bindScopeVersion', 'setScopeServingRef'];
/** A scope's own rows: those, and its activation, which bounds its birth. */
const SCOPE_TIMELINE: AdminAction[] = [...TIMELINE, 'activateScope'];

const objectOf = (v: unknown): Record<string, unknown> | null =>
  v !== null && typeof v === 'object' && !Array.isArray(v) ? v as Record<string, unknown> : null;
const stringOf = (v: unknown): string | null => typeof v === 'string' && v.length > 0 ? v : null;

/** Every row an admin-log filter matches, oldest first. */
async function allRows(admin: HostAdmin, actor: PlatformActorId, filter: Parameters<HostAdmin['auditLog']>[1]): Promise<AdminLogEntry[]> {
  const out: AdminLogEntry[] = [];
  for (;;) {
    const page = await admin.auditLog(actor, { ...filter, order: 'asc', limit: BACKFILL_PAGE_MAX,
      ...(out.length ? { cursor: out[out.length - 1]!.id } : {}) });
    out.push(...page);
    if (page.length < BACKFILL_PAGE_MAX) return out;
  }
}

/** One scope's own rows and directory state: what every derivation for it reads. */
interface Timeline {
  tenantId: TenantId;
  scopeId: ScopeId;
  /** The directory row now, absent once the scope was deleted. */
  exists: boolean;
  servingRefNow: string | null;
  /** The vertical its birth row names, else the directory's. */
  vertical: string | null;
  route: string | null;
  rows: AdminLogEntry[];
  provision: AdminLogEntry | undefined;
  /** Scripts the ledger names for the scope, and those the backfill recorded that are still open. */
  known: Set<string>;
  backfilled: Set<string>;
}

/**
 * The scope's pin just before log row `id`: a script, null when unpinned, undefined when nothing
 * says (a deleted scope that never moved its pin: its birth pin was on the row that is gone).
 */
function pinnedBefore(tl: Timeline, id: string): string | null | undefined {
  const serving = tl.rows.filter((r) => r.action === 'setScopeServingRef');
  const last = serving.filter((r) => r.id < id).at(-1);
  if (last) return stringOf(objectOf(last.after)?.servingRef);
  if (serving.length) return stringOf(objectOf(serving[0]!.before)?.servingRef);
  return tl.exists ? tl.servingRefNow : undefined;
}

/**
 * The latest a scope's store can have been born: its first activation after its birth row, which a
 * provision writes once the store exists, else its next bind or pin (a move that needed the store),
 * else unknown (`null`, any later time).
 */
function birthEnd(tl: Timeline, provision: AdminLogEntry): string | null {
  const after = tl.rows.filter((r) => r.id > provision.id);
  return (after.find((r) => r.action === 'activateScope') ?? after.find((r) => r.action !== 'provisionScope'))?.at ?? null;
}

class Deriver {
  private readonly versions = new Map<string, Promise<Version>>();
  private readonly timelines = new Map<string, Promise<Timeline>>();
  private readonly prodHistory = new Map<string, Promise<ChannelHistoryEntry[]>>();
  private servingHistory: Promise<AdminLogEntry[]> | undefined;

  constructor(private readonly input: ScopeCopyCleanup) {}

  versionOf(id: string, vertical: string): Promise<Version> {
    const key = `${vertical}/${id}`;
    if (!this.versions.has(key)) this.versions.set(key, this.input.admin.getVersion(this.input.actor, id, vertical));
    return this.versions.get(key)!;
  }

  timeline(tenantId: TenantId, scopeId: ScopeId): Promise<Timeline> {
    const key = `${tenantId}/${scopeId}`;
    if (!this.timelines.has(key)) this.timelines.set(key, this.load(tenantId, scopeId));
    return this.timelines.get(key)!;
  }

  private async load(tenantId: TenantId, scopeId: ScopeId): Promise<Timeline> {
    const { admin, actor } = this.input;
    const [scope, rows, copies] = await Promise.all([
      admin.getScopeRecord(actor, tenantId, scopeId),
      allRows(admin, actor, { tenantId, scopeId, action: SCOPE_TIMELINE }),
      listAllScopeScriptCopies(admin, actor, tenantId, scopeId),
    ]);
    const provision = rows.find((r) => r.action === 'provisionScope');
    return {
      tenantId, scopeId,
      exists: Boolean(scope),
      servingRefNow: scope?.servingRef ?? null,
      route: scope ? await routeOfScope(this.input, scope, (id, vertical) => this.versionOf(id, vertical)) : null,
      rows,
      provision,
      vertical: (provision ? stringOf(objectOf(provision.after)?.vertical) ?? provision.vertical : null) ?? scope?.vertical ?? null,
      known: new Set(copies.map((c) => c.scriptRef)),
      backfilled: new Set(copies.filter((c) => c.moveId === BACKFILL_MOVE_ID && c.state !== 'done').map((c) => c.scriptRef)),
    };
  }

  /** A version's script, or why it has none. */
  async scriptOf(id: string, vertical: string): Promise<Candidate> {
    const v = await this.versionOf(id, vertical);
    if (!v) return { failure: `version ${id} of '${vertical}' is not in the registry` };
    if (!v.deploymentRef) return { failure: `version ${id} of '${vertical}' names no deployment script` };
    return { scriptRef: v.deploymentRef };
  }

  /**
   * Where `vertical`'s slug resolved for a store born around `at`: its serving script when it served
   * in place, else prod's. Ordered against other tables by time alone, and the birth is not at `at`
   * itself. The install path writes the directory row after the vertical provisioned the store
   * (`BIRTH_WINDOW_MS` before it); the dashboard's connected install writes it first and provisions
   * after, and a retried install provisions again with no new row. So the birth lies anywhere from
   * `BIRTH_WINDOW_MS` before `at` to `until`, the first evidence the store exists (`birthEnd`), or
   * any time after when there is none, and a slug change in that window is ambiguous, never a guess.
   */
  private async slugAt(vertical: string, at: string, until: string | null): Promise<Candidate> {
    const { admin, actor } = this.input;
    this.servingHistory ??= allRows(admin, actor, { action: 'setVerticalServing' });
    const from = new Date(Date.parse(at) - BIRTH_WINDOW_MS).toISOString();
    const inWindow = (when: string) => when >= from && (until === null || when <= until);
    const ambiguous = {
      failure: `'${vertical}' changed where its slug resolves between ${from} and ${until ?? 'any later time'}, ` +
        'where the store was born, so the script it was born in is not known',
    };
    const servingRows = (await this.servingHistory).filter((r) => r.vertical === vertical || objectOf(r.after)?.vertical === vertical);
    if (servingRows.some((r) => inWindow(r.at))) return ambiguous;
    const serving = servingRows.filter((r) => r.at < at).at(-1);
    const servingRef = serving ? stringOf(objectOf(serving.after)?.ref) : null;
    if (servingRef) return { scriptRef: servingRef };
    if (!this.prodHistory.has(vertical)) this.prodHistory.set(vertical, (async () => {
      const out: ChannelHistoryEntry[] = [];
      for (;;) {
        const page = await admin.listChannelHistory(actor, vertical, 'prod',
          { order: 'asc', limit: BACKFILL_PAGE_MAX, ...(out.length ? { cursor: out[out.length - 1]!.id } : {}) });
        out.push(...page);
        if (page.length < BACKFILL_PAGE_MAX) return out;
      }
    })());
    const history = await this.prodHistory.get(vertical)!;
    if (history.some((e) => inWindow(e.at))) return ambiguous;
    const prod = history.filter((e) => e.at < at).at(-1);
    if (!prod) return { failure: `'${vertical}' had no prod version at ${at}, so the script its slug resolved to is not known` };
    return this.scriptOf(prod.versionId, vertical);
  }

  /**
   * The script `tl`'s scope was routed to just before log row `id` was written at `at`. When that is
   * its slug, the resolution is read over `at` to `until`, as `slugAt` says.
   */
  async routeAt(tl: Timeline, id: string, at: string, until: string | null): Promise<Candidate> {
    const pin = pinnedBefore(tl, id);
    if (pin === undefined) return { failure: `scope ${tl.scopeId} is gone and its pin at the time is not in the log` };
    return pin ? { scriptRef: pin } : this.unpinnedRouteAt(tl, id, at, until);
  }

  /** Where `tl`'s scope routed just before row `id` with no pin: its bound version, else its slug. */
  async unpinnedRouteAt(tl: Timeline, id: string, at: string, until: string | null = at): Promise<Candidate> {
    const bind = tl.rows.filter((r) => r.action === 'bindScopeVersion' && r.id < id).at(-1);
    if (bind) {
      const after = objectOf(bind.after);
      const versionId = stringOf(after?.versionId);
      const vertical = stringOf(after?.vertical) ?? bind.vertical;
      if (!versionId || !vertical) return { failure: `bind row ${bind.id} names no version or app` };
      return this.scriptOf(versionId, vertical);
    }
    if (!tl.vertical) return { failure: 'its app is not in the log or the directory' };
    return this.slugAt(tl.vertical, at, until);
  }

  /** The script one timeline row names as a home of its scope, or why it cannot be derived. */
  async candidatesOf(tl: Timeline, row: AdminLogEntry): Promise<Candidate[]> {
    const before = objectOf(row.before);
    const after = objectOf(row.after);
    if (row.action === 'setScopeServingRef') {
      const pins = [stringOf(before?.servingRef), stringOf(after?.servingRef)]
        .filter((ref): ref is string => ref !== null)
        .map((scriptRef): Candidate => ({ scriptRef }));
      // An unpin routes the scope to what it falls back on: the version bound then, or its slug.
      return stringOf(after?.servingRef) ? pins : [...pins, await this.unpinnedRouteAt(tl, row.id, row.at)];
    }
    if (row.action === 'bindScopeVersion') {
      // Pinned, the bind moved a pointer and routed nothing: its script never held the store.
      if (pinnedBefore(tl, row.id)) return [];
      const vertical = stringOf(after?.vertical) ?? row.vertical;
      const versionId = stringOf(after?.versionId);
      if (!versionId || !vertical) return [{ failure: 'the bind row names no version or app' }];
      const ids = [versionId, stringOf(before?.versionId)].filter((v): v is string => v !== null);
      return Promise.all(ids.map((id) => this.scriptOf(id, vertical)));
    }
    // provisionScope: where the store was born, when no other row names it.
    if (row.id !== tl.provision?.id) return [];
    if (after?.kind === 'preview') return []; // born by its bind
    const vertical = stringOf(after?.vertical) ?? row.vertical;
    if (!vertical) return [];
    // A fork's bytes went into its source's route, whatever pin its own row took: before #2130 its
    // directory row inherited the vertical's serving ref like any install's (review r2).
    const forkedFrom = stringOf(after?.forkedFrom);
    if (forkedFrom) {
      const source = await this.timeline(tl.tenantId, forkedFrom as ScopeId);
      if (!source.exists && !source.rows.length) return [{ failure: `the fork's source ${forkedFrom} is not in the directory or the log` }];
      return [await this.routeAt(source, row.id, row.at, birthEnd(tl, row))];
    }
    if (pinnedBefore(tl, row.id)) return []; // born on its pin, which its rows or its route name
    return [await this.slugAt(vertical, row.at, birthEnd(tl, row))];
  }
}

export async function backfillScopeScriptCopies(
  input: ScopeCopyCleanup,
  opts: { dryRun: boolean; cursor?: string; limit?: number },
): Promise<CopyBackfillPage> {
  const { admin, actor } = input;
  const limit = Math.min(Math.max(opts.limit ?? 100, 1), BACKFILL_PAGE_MAX);
  const rows = await admin.auditLog(actor, { action: TIMELINE, order: 'asc', limit, ...(opts.cursor ? { cursor: opts.cursor } : {}) });
  const derive = new Deriver(input);
  const entries: CopyBackfillEntry[] = [];
  const seen = new Map<string, Timeline>();
  const unborn = new Set<string>();
  // #2554: a failure whose reason quotes what a store read threw, beside the reason without it. The
  // page (staff's) carries the throw; the scope's tenant's row says only the reason, and staff's
  // row the throw, under one reference (`withheldOpsFailure`).
  const answeredReasons = new WeakMap<CopyBackfillEntry, string>();
  for (const row of rows) {
    const tenantId = row.tenantId as TenantId | null;
    const scopeId = row.scopeId as ScopeId | null;
    const base = { fromLogId: row.id, tenantId, scopeId };
    const failure = (scriptRef: string | null, reason: string, thrown?: string) => {
      const entry: CopyBackfillEntry = { ...base, scriptRef, outcome: 'failure', reason: thrown === undefined ? reason : `${reason} (${thrown})` };
      entries.push(entry);
      if (thrown !== undefined) answeredReasons.set(entry, reason);
    };
    if (!tenantId || !scopeId) { failure(null, 'the row names no tenant or scope'); continue; }
    const tl = await derive.timeline(tenantId, scopeId);
    seen.set(`${tenantId}/${scopeId}`, tl);
    if (!tl.exists) { failure(null, 'the scope has no directory row; a copy it left has no ledger anchor'); continue; }
    // No birth row: the birth is a failure, once per scope on the page; its binds and pins still count.
    if (!tl.provision && !unborn.has(`${tenantId}/${scopeId}`)) {
      unborn.add(`${tenantId}/${scopeId}`);
      failure(null, 'the scope has no provisionScope row; the script it was born in is not in the log');
    }
    for (const c of await derive.candidatesOf(tl, row)) {
      if ('failure' in c) { failure(null, c.failure); continue; }
      const scriptRef = c.scriptRef;
      const at = { ...base, scriptRef };
      if (tl.route === scriptRef) { entries.push({ ...at, outcome: 'route' }); continue; }
      if (tl.known.has(scriptRef)) { entries.push({ ...at, outcome: 'ledgered' }); continue; }
      const holder = await input.resolveRef(scriptRef, { tenantId, id: scopeId }).catch(() => undefined);
      if (!holder) { failure(scriptRef, 'no deployment resolves for this script'); continue; }
      if (opts.dryRun) { entries.push({ ...at, outcome: 'would-record' }); continue; }
      try {
        if (await hasCarriedAwayTombstone(holder, scopeId)) {
          tl.known.add(scriptRef); // a later row naming it is answered from here
          entries.push({ ...at, outcome: 'wiped' });
          continue;
        }
      } catch (e) {
        failure(scriptRef, 'the store could not be read', e instanceof Error ? e.message : String(e));
        continue;
      }
      const result = await admin.backfillScopeScriptCopy(actor, tenantId, scopeId, scriptRef, { fromLogId: row.id });
      if (result === 'reaping') { failure(scriptRef, 'the scope is being reaped; the reap does not reach this copy'); continue; }
      if (result === 'missing') { failure(scriptRef, 'the scope has no directory row'); continue; }
      tl.known.add(scriptRef);
      if (result === 'recorded') tl.backfilled.add(scriptRef);
      entries.push({ ...at, outcome: result });
    }
  }
  const erasedBefore = (await Promise.all([...seen.values()].filter((tl) => tl.backfilled.size > 0)
    .map(async (tl) => ({ tenantId: tl.tenantId, scopeId: tl.scopeId, subjects: await erasedBeforeBackfill(admin, actor, tl) }))))
    .filter((s) => s.subjects.length > 0);
  if (!opts.dryRun) {
    await Promise.all([
      ...entries.filter((e) => e.outcome === 'failure').map((e) => {
        const tenantId = e.tenantId as TenantId | null;
        const message = (reason: string | undefined) =>
          `admin-log row ${e.fromLogId}${e.scriptRef ? ` (script '${e.scriptRef}')` : ''}: ${reason} — ` +
          'a copy this may name is not in the copy ledger, so reap and erasure do not reach it (#1722)';
        const at = { actor, operation: 'scope.copy-backfill', stage: 'unresolved', scopeId: e.scopeId as ScopeId | null };
        const answered = answeredReasons.get(e);
        return admin.recordOpsFailure(
          tenantId && answered !== undefined
            ? withheldOpsFailure({ ...at, tenantId }, message(e.reason), (reference) => `${message(answered)} (reference ${reference})`)
            : { ...at, tenantId, message: message(e.reason) },
        );
      }),
      ...erasedBefore.map((s) => admin.recordOpsFailure({
        actor, operation: 'scope.copy-backfill', stage: 'erased-before',
        tenantId: s.tenantId as TenantId, scopeId: s.scopeId as ScopeId,
        message: `${s.subjects.length} subject(s) erased in scope ${s.scopeId} before its historic copies were ledgered: ` +
          'those erasures never reached the copies, so each must be erased again (#1722)',
      })),
    ]);
  }
  const counts = { 'would-record': 0, recorded: 0, ledgered: 0, route: 0, wiped: 0, failure: 0 };
  for (const e of entries) counts[e.outcome]++;
  return {
    dryRun: opts.dryRun,
    nextCursor: rows.at(-1)?.id ?? opts.cursor ?? null,
    done: rows.length < limit,
    rowsRead: rows.length,
    entries,
    counts,
    erasedBefore,
  };
}

/**
 * The subjects whose last erasure in the scope never reached its latest backfilled copy. Every row
 * carries the erasure epoch it ran under (`before.erasureEpoch`): the backfill the epoch read in its
 * insert's own transaction, an erasure an `ErasureEpochStamp`.
 * - An **orchestrated** erasure claimed the copy inventory at its epoch. A claim that came first
 *   moved the epoch past what it compared, so it is below the backfill's epoch even when its audit
 *   row landed later, and missed the copy; one that came after counted the copy and redacted it.
 * - A **direct** shred took no claim and redacted only the scope's own store. It never reaches a
 *   script copy, and a backfilled entry is always one, so it is missed whatever its epoch.
 * - A row with **no stamp** (written before the stamps) cannot be ordered, so it is missed: the
 *   re-erasure that asks for sees the open copy and goes orchestrated, which converges.
 * Each backfill row commits with its entry, in the insert's own unit, so a backfilled entry always
 * has one; a scope found without any still counts every erased subject, the safe answer.
 */
async function erasedBeforeBackfill(admin: HostAdmin, actor: PlatformActorId, tl: Timeline): Promise<string[]> {
  const filter = { tenantId: tl.tenantId, scopeId: tl.scopeId };
  const [shreds, backfills] = await Promise.all([
    allRows(admin, actor, { ...filter, action: 'shredSubject' }),
    allRows(admin, actor, { ...filter, action: 'backfillScopeCopy' }),
  ]);
  const before = (r: AdminLogEntry) => objectOf(r.before);
  const epochOf = (r: AdminLogEntry): number | null => {
    const v = before(r)?.erasureEpoch;
    return typeof v === 'number' ? v : null;
  };
  const last = new Map<string, AdminLogEntry>();
  for (const r of shreds) {
    const subject = stringOf(objectOf(r.after)?.subjectId);
    if (subject) last.set(subject, r);
  }
  // The latest copy is the one recorded at the highest epoch, not the last row by id: two runs that
  // overlap can land their rows out of epoch order (on Cloudflare the row follows the insert).
  const epochs = backfills.map(epochOf).filter((e): e is number => e !== null);
  const theirs = epochs.length ? Math.max(...epochs) : null;
  const missed = (r: AdminLogEntry): boolean => {
    const mine = epochOf(r);
    if (mine === null || theirs === null || before(r)?.path !== 'orchestrated') return true;
    return mine < theirs;
  };
  return [...last].filter(([, r]) => missed(r)).map(([subject]) => subject).sort();
}

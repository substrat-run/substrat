import { errorCodeOf, type PlatformActorId, type Scope, type ScopeId, type TenantId } from '@substrat-run/contracts';
import { ControlPlaneError } from '@substrat-run/control-plane-client';
import { CARRIED_AWAY_KEY, SCOPE_COPY_LEASE_MS, SIGN_IN_RECORDS_MOVE_ID, STRANDED_COPY_STATE, STRANDED_MOVE_ID, isLiveCopyState, isPrimaryScope, metaValueIn, moveMarkOf, MOVE_SEAL_MS, ulid, type HostAdmin, type LoadMarker, type ScopeScriptCopy } from '@substrat-run/kernel';
import type { ClientScope } from './platform-wire.js';
import type { ScopeDeployment } from './scope-deployment.js';
import { unrecordedMovesRefusal } from './moved-from-scripts.js';
import { ENDINGS_NOT_TAKEN, SIGN_IN_RECORDS_CHANGED, dropArrivedRecords, dropLeftRecords, dropPeopleLeft, keepsSignInRecords, lastOfTeamIn, leftRecordsOf, scriptKeepsNoSignInStore, signInMissing, signInRecordsIn, type LeftRecords } from './sign-in-move.js';
import { SignInRecordsRefused, type SignInRecords } from './sign-in-records.js';
import type { ListNamespaceScriptsFn } from './pruned-marks.js';
import { UNDER_MARK_MS, answered } from './sign-in-record.js';
import { AUDITED_CALL_DEADLINE_MS, type VerticalClient } from './vertical-client.js';

export interface ScopeCopyCleanup {
  admin: HostAdmin;
  actor: PlatformActorId;
  resolveRef: (scriptRef: string, on: ClientScope | null) => Promise<VerticalClient | undefined>;
  /**
   * Every script in the namespace `resolveRef` reaches into: what says that one is gone (`noLongerThere`). Without it
   * none is taken to be, and what waits for a script goes on waiting.
   */
  listScripts?: ListNamespaceScriptsFn;
}

/**
 * How long after a scope's route changed a request may still reach the script it left: the router answers from its
 * published routes for about four minutes (`ROUTE_MEMORY_TTL_MS`), under the five that D-77 allows.
 */
export const STALE_ROUTE_MS = 5 * 60_000;

/**
 * What one sweep did with one copy (#3540), for a caller that keeps receipts of which runner settled
 * it: `done`, `kept` and `retained` are the states it settled the entry in by its own wipe or
 * judgement; `foundWiped`, an eligible copy whose wipe this runner was refused because the store
 * already holds the tombstone of an earlier wipe (another runner's, or an earlier attempt whose ledger
 * write failed), so it only settled the ledger `done`; `skipped`, an entry it looked at and left (still
 * live or unrouted, or claimed by another runner); `failed`, one it threw on and left for the next run.
 */
export type ScopeCopyOutcome = 'done' | 'foundWiped' | 'kept' | 'retained' | 'skipped' | 'failed';

/** Called once per copy a sweep looked at. Awaited; a throw is logged and never fails the sweep. */
export type ScopeCopyObserver = (copy: ScopeScriptCopy, outcome: ScopeCopyOutcome) => void | Promise<void>;

async function observe(onCopy: ScopeCopyObserver | undefined, copy: ScopeScriptCopy, outcome: ScopeCopyOutcome): Promise<void> {
  if (!onCopy) return;
  try {
    await onCopy(copy, outcome);
  } catch (err) {
    console.error('scope-copy cleanup: a copy observer failed; the sweep goes on', { scopeId: copy.scopeId, err });
  }
}

/** Do not discard the directory's last pointer to a copy when dispatch is unavailable. */
export async function assertNoUnreachableScopeCopies(
  admin: HostAdmin, actor: PlatformActorId, tenantId: TenantId, scopeId: ScopeId,
): Promise<void> {
  for (const state of ['pending', 'eligible', 'retained', 'kept'] as const) {
    if ((await admin.listScopeScriptCopies(actor, { tenantId, scopeId, state, limit: 1 })).length) {
      throw new Error(`scope ${scopeId} has a ${state} script copy, but script dispatch is unavailable`);
    }
  }
}

/** Stable keyset walk for a scope. Reap holds a claim; erasure checks the final
 * row count atomically, so a move recorded during this walk forces a retry. */
export async function listAllScopeScriptCopies(
  admin: Pick<HostAdmin, 'listScopeScriptCopies'>, actor: PlatformActorId, tenantId: TenantId, scopeId: ScopeId,
): Promise<ScopeScriptCopy[]> {
  const copies: ScopeScriptCopy[] = [];
  let after: { scriptRef: string; moveId: string } | undefined;
  for (;;) {
    const page = await admin.listScopeScriptCopies(actor, { tenantId, scopeId, limit: 100, ...(after ? { after } : {}) });
    copies.push(...page);
    if (page.length < 100) return copies;
    const last = page[page.length - 1]!;
    after = { scriptRef: last.scriptRef, moveId: last.moveId };
  }
}

/**
 * Whether another move that may still land is going to this script. Its target is then not for a move that ended to
 * empty, whatever that one had loaded there.
 */
export async function anotherMoveGoesTo(
  admin: Pick<HostAdmin, 'listScopeScriptCopies'>, actor: PlatformActorId,
  { tenantId, scopeId }: { tenantId: TenantId; scopeId: ScopeId }, script: string,
  /** The move that ended, and any others known to have: a sweep's claim renews the lease of a move that died. */
  ended: readonly string[],
): Promise<boolean> {
  const now = Date.now();
  return (await listAllScopeScriptCopies(admin, actor, tenantId, scopeId)).some((c) =>
    c.scriptRef === script && !ended.includes(c.moveId) && c.role === 'destination' && c.state === 'pending'
    && c.leaseUntil !== null && Date.parse(c.leaseUntil) > now);
}

/**
 * Run an erasure's redaction in a script the scope left. It writes to the copy there, and the clean-up keeps a copy
 * written to since its move read it. So where the copy is as the move read it, and nothing but an erasure can have
 * written to it since, the entry says from now on what the copy holds.
 *
 * The proof is the store's own: one a move left takes no write but an erasure's (`MoveSealCall`, `leave`), and once it
 * is opened again that move cannot leave it a second time. So the same move named before the first reading and after
 * the last says it stood shut in between. The revision alone would not: a redaction that finds nothing need not move
 * it, and one other write would then look like it. It is still held to one step, so whatever else moved it is seen.
 * A store that was not left, or cannot say so, is kept as before; so is one whose entry cannot be brought along, and
 * the erasure stands.
 */
export async function redactingLeftCopy<T>(
  { admin, actor }: Pick<ScopeCopyCleanup, 'admin' | 'actor'>, copies: readonly ScopeScriptCopy[], script: string,
  holder: Pick<VerticalClient, 'loadMarker'> & Partial<Pick<VerticalClient, 'moveSeal'>>, redact: () => Promise<T>,
): Promise<T> {
  const entries = copies.filter((c) => c.scriptRef === script && c.state === 'eligible' && c.revision !== null && c.moveId !== SIGN_IN_RECORDS_MOVE_ID);
  const marker = () => holder.loadMarker(entries[0]!.scopeId);
  const left = entries.length > 0 ? await leftBy(holder, entries[0]!.scopeId).catch(() => null) : null;
  const before = left !== null ? await marker().catch(() => null) : null;
  const redacted = await redact();
  if (!before || before === 'unfenced') return redacted;
  const asRead = entries.filter((c) => c.loadStamp === before.loadStamp && c.revision === before.revision);
  try {
    const after = asRead.length > 0 ? await marker() : null;
    // A redaction that finds nothing moves the revision by one too, but only because a statement of it with a quoted `;`
    // is counted as a write (`isWriteStatement`). Were it not counted, the entry would already say what the copy holds.
    if (!after || after === 'unfenced' || after.loadStamp !== before.loadStamp || Number(after.revision) !== Number(before.revision) + 1) return redacted;
    if ((await leftBy(holder, entries[0]!.scopeId)) !== left) return redacted;
    for (const c of asRead) await admin.settleScopeScriptCopy(actor, c.tenantId, c.scopeId, script, c.moveId, 'eligible', after);
  } catch (err) {
    console.error('erasure: the copy a move left was redacted, and its entry could not be brought along; it is kept for staff', { scopeId: entries[0]!.scopeId, err });
  }
  return redacted;
}

/** Which move left this store shut, or null: none did, it was opened since, or its deployment cannot say. Changes nothing. */
async function leftBy(holder: Partial<Pick<VerticalClient, 'moveSeal'>>, scopeId: ScopeId): Promise<string | null> {
  if (typeof holder.moveSeal !== 'function') return null;
  const asked = await holder.moveSeal(scopeId, { act: 'open', moveId: null });
  return asked !== 'unfenced' && 'left' in asked ? asked.left ?? null : null;
}

/** The directory's current routing decision, with no fallback to a different script. */
async function routeOf(input: Pick<ScopeCopyCleanup, 'admin' | 'actor'>, tenantId: TenantId, scopeId: ScopeId): Promise<string | null> {
  const scope = await input.admin.getScopeRecord(input.actor, tenantId, scopeId);
  return scope ? routeOfScope(input, scope) : null;
}

/** `routeOf` for a scope record already read; `versionOf` lets a caller share its version reads. */
export async function routeOfScope(
  input: { admin: Pick<HostAdmin, 'getVersion'>; actor: PlatformActorId },
  scope: { servingRef?: string | null; vertical?: string | null; verticalVersionId?: string | null },
  versionOf: (id: string, vertical: string) => Promise<{ deploymentRef: string | null } | undefined> =
    (id, vertical) => input.admin.getVersion(input.actor, id, vertical),
): Promise<string | null> {
  if (scope.servingRef) return scope.servingRef;
  if (!scope.vertical || !scope.verticalVersionId) return null;
  return (await versionOf(scope.verticalVersionId, scope.vertical))?.deploymentRef ?? null;
}

/**
 * What the mark on the scope's store in this script says. `wiped`: its data went to another script, which is the proof
 * that a wipe ran. `in-facet`: a move between the scope's two forms wrote it, so the rows are, or were, in the other
 * form of the same script: a version that binds the supervisor class answers for the facet, and one that does not
 * answers for the object. It is no proof of a wipe.
 */
export async function storeMark(holder: Pick<VerticalClient, 'readTombstoneTable'>, scopeId: ScopeId): Promise<'none' | 'wiped' | 'in-facet'> {
  const meta = await holder.readTombstoneTable(scopeId, { table: '_substrat_meta', limit: 100, offset: 0 });
  const mark = metaValueIn(meta.rows, meta.columns, CARRIED_AWAY_KEY);
  if (mark === null) return 'none';
  return carriedAwayTo(mark)?.startsWith(CLASS_MOVE_MARK_PREFIX) ? 'in-facet' : 'wiped';
}

/** The `to` of a `carried_away` mark's stored value, or null where it names none. */
export function carriedAwayTo(mark: string | null): string | null {
  try {
    const to = mark === null ? null : (JSON.parse(mark) as { to?: unknown }).to;
    return typeof to === 'string' ? to : null;
  } catch {
    return null;
  }
}

/**
 * The `to` a class move writes into its mark: adapter-cloudflare's `classMoveTarget`, which never
 * names a script (a script name holds no colon), so a carry's mark (#1722) is never read as one.
 */
export const CLASS_MOVE_MARK_PREFIX = 'scope-class:';

/** Where the tombstone of the scope's store in this script says its data went: a script or a class. Null where there is none, or it does not say. */
export async function storeCarriedAwayTo(holder: VerticalClient, scopeId: ScopeId): Promise<string | null> {
  // A client assembled from part of one has no such read, as `sealedMarkOf` allows for.
  if (typeof holder.readTombstoneTable !== 'function') return null;
  const meta = await holder.readTombstoneTable(scopeId, { table: '_substrat_meta', limit: 100, offset: 0 });
  return carriedAwayTo(metaValueIn(meta.rows, meta.columns, CARRIED_AWAY_KEY));
}

/** How often a release is tried: a wipe refused in between writes on the mark, which refuses the release that read before it. */
const RELEASE_TRIES = 3;

/** What `releaseLiveCopy` needs of the directory, and of the deployment holding the store. */
export type LiveCopyAdmin = Pick<HostAdmin,
  'getScopeRecord' | 'getVersion' | 'listScopeScriptCopies' | 'settleScopeScriptCopy' | 'recordKeptCopyResolution' | 'recordOpsFailure'>;
export type LiveCopyHolder = Pick<VerticalClient, 'keptCopy' | 'loadMarker' | 'releaseKeptCopy'> & Partial<Pick<VerticalClient, 'moveSeal'>>;

/**
 * Open a store a move left (`MoveSealCall`, `leave`) where the scope is routed to it again without a load: the route is
 * what says which store takes writes. Which move left it is read before the route, and the opening names that move, so
 * one that leaves the store meanwhile stands. True when this opened it.
 */
export async function openServedStore(
  { admin, actor }: { admin: Pick<HostAdmin, 'getScopeRecord' | 'getVersion'>; actor: PlatformActorId },
  { tenantId, scopeId }: { tenantId: TenantId; scopeId: ScopeId },
  script: string,
  holder: Partial<Pick<VerticalClient, 'moveSeal'>>,
  routeNow?: () => Promise<string | null>,
): Promise<boolean> {
  return (await openIfServed({ admin, actor }, { tenantId, scopeId }, script, holder, routeNow)) === 'opened';
}

/** `openServedStore`, in full. `open`: the store waits for nothing. `shut`: it does, and the scope is routed elsewhere or another move has it by now. */
async function openIfServed(
  { admin, actor }: { admin: Pick<HostAdmin, 'getScopeRecord' | 'getVersion'>; actor: PlatformActorId },
  { tenantId, scopeId }: { tenantId: TenantId; scopeId: ScopeId },
  script: string,
  holder: Partial<Pick<VerticalClient, 'moveSeal'>>,
  routeNow?: () => Promise<string | null>,
): Promise<'opened' | 'open' | 'shut'> {
  if (typeof holder.moveSeal !== 'function') return 'open';
  const left = await leftBy(holder, scopeId);
  if (left === null) return 'open';
  const scope = routeNow ? null : await admin.getScopeRecord(actor, tenantId, scopeId);
  const route = routeNow ? await routeNow() : scope ? await routeOfScope({ admin, actor }, scope) : null;
  if (route !== script) return 'shut';
  const opened = await holder.moveSeal(scopeId, { act: 'open', moveId: left });
  return opened !== 'unfenced' && 'done' in opened ? 'opened' : 'shut';
}

/**
 * Open the store a scope is routed to, asked by a store of it that a move loaded and nothing has opened (`MoveAwaits`). The
 * question is a nudge and is not believed: which store is served is the directory's word, and which move it awaits its own.
 * One that was opened by this has its mark as kept taken off too, as the move would have asked for. True when this opened it.
 *
 * Where there was none to open, each script a move took the scope to is asked what it awaits, and a copy whose move has
 * ended is emptied (`settleAwaited`), so that it asks no more. One script that does not answer holds up no other: its store asks again.
 */
export async function openRoutedStore(
  { admin, actor, resolveRef }: ScopeCopyCleanup,
  ids: { tenantId: TenantId; scopeId: ScopeId },
): Promise<boolean> {
  const scope = await admin.getScopeRecord(actor, ids.tenantId, ids.scopeId);
  const route = scope ? await routeOfScope({ admin, actor }, scope) : null;
  const holder = scope && route ? await resolveRef(route, scope) : undefined;
  if (!scope || !holder || !route) return false;
  if (await openServedStore({ admin, actor }, ids, route, holder)) {
    await releaseLiveCopy({ admin, actor }, ids, route, holder);
    return true;
  }
  const loaded = (await listAllScopeScriptCopies(admin, actor, ids.tenantId, ids.scopeId)).filter((c) => c.role === 'destination' && c.scriptRef !== route);
  for (const script of new Set(loaded.map((c) => c.scriptRef))) {
    try {
      const at = await (await resolveRef(script, scope))?.loadMarker(ids.scopeId);
      if (at && at !== 'unfenced' && at.awaits) await settleAwaited({ admin, actor, resolveRef }, { ...ids, scriptRef: script }, at.awaits);
    } catch (err) {
      console.error('a copy a move loaded could not be settled; it asks again', { scopeId: ids.scopeId, script, err });
    }
  }
  return false;
}

/**
 * What becomes of a store that is shut for the load of move `moveId`, asked after the store said so. Nothing while that
 * move may still land. Once it has ended it is settled as one that died is (`settledStateOf`): its mark goes first, so no
 * bind of it lands any more, and the route is read after that. The store is opened where the scope is served from it, and
 * emptied where it is not: nothing was ever written there that the served store lacks. False where the directory knows no such move.
 */
async function settleAwaited(input: ScopeCopyCleanup, at: Pick<ScopeScriptCopy, 'tenantId' | 'scopeId' | 'scriptRef'>, moveId: string): Promise<boolean> {
  const copy = (await listAllScopeScriptCopies(input.admin, input.actor, at.tenantId, at.scopeId))
    .find((c) => c.scriptRef === at.scriptRef && c.moveId === moveId && c.role === 'destination');
  if (!copy) return false;
  if (copy.state !== 'pending' && (await settledStateOf(input, copy, [], moveId)) === 'done' && copy.state !== 'done') {
    await input.admin.settleScopeScriptCopy(input.actor, copy.tenantId, copy.scopeId, copy.scriptRef, copy.moveId, 'done');
  }
  return true;
}

/**
 * Take a kept copy's mark off the store a scope is served from (#1722). A wipe that is refused marks the store it
 * was sent to, and a move back to that script can land between the wipe's reading of the route and the wipe, or
 * between the move's load and its route change. The mark then stands on the live store, which runs no background
 * work and refuses every load. So whoever may have marked a store, or has just routed a scope to one, asks here.
 * One a move left is opened first (`openServedStore`).
 *
 * `script` is where `holder`'s store is. Nothing is done where there is no mark (`unmarked`) or where the scope is
 * not routed to that script (`elsewhere`: a kept copy, for staff). The store is read before the route and the
 * release is fenced on the mark and the load stamp read, since a wipe refused after it writes on the mark. What
 * the app writes meanwhile refuses nothing, but in a deployment that compares the write revision alone. A release
 * goes to the admin log, as staff's own does, and settles the script's `kept` entries.
 *
 * `marked`: it is live and the mark could not be taken off. Staff are told, with the request that does it.
 */
export async function releaseLiveCopy(
  { admin, actor }: { admin: LiveCopyAdmin; actor: PlatformActorId },
  { tenantId, scopeId }: { tenantId: TenantId; scopeId: ScopeId },
  script: string,
  holder: LiveCopyHolder,
  /** Where the scope is routed now; a carry has its own reading (`currentRoute`). */
  routeNow?: () => Promise<string | null>,
): Promise<'unmarked' | 'elsewhere' | 'released' | 'marked'> {
  await openServedStore({ admin, actor }, { tenantId, scopeId }, script, holder, routeNow);
  let kept = await holder.keptCopy(scopeId);
  if (!kept) return 'unmarked';
  let revision: string | null = null;
  let owed: ScopeScriptCopy[] = [];
  try {
    for (let tries = 1; ; tries += 1) {
      const marker = await holder.loadMarker(scopeId);
      if (marker === 'unfenced') throw new ControlPlaneError(501, 'its deployment cannot say what it holds');
      // Read before the release: a move that keeps this script's copy again has an entry of its own, and that stays.
      owed = (await listAllScopeScriptCopies(admin, actor, tenantId, scopeId)).filter((c) => c.state === 'kept' && c.scriptRef === script);
      const scope = await admin.getScopeRecord(actor, tenantId, scopeId);
      if (!scope || (await (routeNow ? routeNow() : routeOfScope({ admin, actor }, scope))) !== script) return 'elsewhere';
      const out = await holder.releaseKeptCopy({
        scopeId,
        revision: marker.revision,
        loadStamp: marker.loadStamp,
        mark: kept,
        ...(!isPrimaryScope(scope) ? { markCopy: { kind: scope.kind, forkedFrom: scope.forkedFrom } } : {}),
      });
      if ('released' in out) {
        revision = marker.revision;
        break;
      }
      if (out.refused === 'not-kept') return 'unmarked';
      if (tries === RELEASE_TRIES) throw new ControlPlaneError(409, 'the copy changed since it was read');
      const again = await holder.keptCopy(scopeId);
      if (!again) return 'unmarked';
      kept = again;
    }
  } catch (err) {
    const why = err instanceof Error ? err.message : String(err);
    await admin.recordOpsFailure({
      actor,
      operation: 'scope.carry',
      stage: 'live-copy-marked',
      tenantId: null,
      scopeId,
      status: err instanceof ControlPlaneError ? err.status : 500,
      message: `scope ${scopeId} is served from its copy in '${script}', which is still marked as kept, so its schedules, ` +
        `deliveries and jobs may not run: taking the mark off failed (${why}). Release it: POST /tenants/${tenantId}/scopes/` +
        `${scopeId}/kept-copy/resolve with ${JSON.stringify({ script, action: 'release', acknowledge: { release: true } })}`,
    });
    return 'marked';
  }
  // The store works again; what is left is the record of it. The revision is the one read with the mark: the store
  // may have taken writes since, which the release does not compare.
  try {
    await admin.recordKeptCopyResolution(actor, tenantId, scopeId, {
      action: 'release', script, liveScript: null, keptAt: kept.keptAt, revisionBefore: revision, revisionAfter: revision,
    });
    for (const copy of owed) {
      await admin.settleScopeScriptCopy(actor, tenantId, scopeId, copy.scriptRef, copy.moveId, 'done', { loadStamp: copy.loadStamp, revision: copy.revision });
    }
  } catch (err) {
    console.error('kept copy: released as the live store, but not all of it was recorded', { scopeId, err });
  }
  return 'released';
}

/**
 * `releaseLiveCopy` for a reconcile whose answer says the store it reached is marked (`keptCopy`): the reconcile
 * reaches the script the scope routes to, so it finds a mark left on a live store by any earlier move. `scope` is the
 * record the deployment was chosen from. Never throws: the reconcile has landed.
 */
export async function releaseReconciledCopy(
  input: { admin: LiveCopyAdmin; actor: PlatformActorId },
  scope: Pick<Scope, 'tenantId' | 'id' | 'servingRef' | 'vertical' | 'verticalVersionId'>,
  reached: ScopeDeployment,
  answer: { keptCopy?: true } | 'unsupported' | null,
): Promise<void> {
  if (!answer || answer === 'unsupported' || answer.keptCopy !== true) return;
  try {
    // The script the client is: a serving pin that did not resolve fell back to the bound version's own.
    const script = reached.via === 'slug' ? null
      : await routeOfScope(input, reached.via === 'serving-script' ? scope : { ...scope, servingRef: null });
    if (script) await releaseLiveCopy(input, { tenantId: scope.tenantId, scopeId: scope.id }, script, reached.client);
  } catch (err) {
    console.error('kept copy: a reconcile found the mark, and it could not be judged; the next one asks again', { scopeId: scope.id, err });
  }
}

/** A removed scope's sign-in records, asked of the script again. Kept named while it does not hand them over. */
async function clearOwedSignInRecords(input: ScopeCopyCleanup, copy: ScopeScriptCopy): Promise<'done' | 'skipped'> {
  const { tenantId, scopeId, scriptRef, moveId } = copy;
  const holder = await input.resolveRef(scriptRef, { tenantId, id: scopeId });
  if (!holder) throw new Error(`copy script '${scriptRef}' cannot be reached`);
  // A script that is gone took them with it, and settling the entry as it was deleted may have failed.
  const cleared = await clearSignInRecords(input, tenantId, scopeId, holder, scriptRef).catch(async (e: unknown) => {
    if (await noLongerThere(input, scriptRef, e)) return true;
    throw e;
  });
  if (!cleared) {
    // To the back of the queue: it may be long before this one answers.
    await input.admin.touchScopeScriptCopy(input.actor, tenantId, scopeId, scriptRef, moveId);
    return 'skipped';
  }
  await input.admin.settleScopeScriptCopy(input.actor, tenantId, scopeId, scriptRef, moveId, 'done');
  return 'done';
}

/** One eligible source. A changed store is kept, never discarded to satisfy the ledger; a pre-fence one is retained. */
export async function retryScopeScriptCopy(input: ScopeCopyCleanup, copy: ScopeScriptCopy): Promise<'done' | 'kept' | 'retained' | 'skipped'> {
  const outcome = await retryEligibleCopy(input, copy, new Date());
  return outcome === 'foundWiped' ? 'done' : outcome;
}

/** Staff's words for what of a copy the sweep leaves, by the stage of their row. */
const KEPT_SOURCE = {
  'source-copy-kept': (copy: ScopeScriptCopy) => `scope ${copy.scopeId}'s old copy changed after move ${copy.moveId} read it, so it was kept: it holds what ` +
    `reached it in between, which the move did not copy (#1722). GET /tenants/${copy.tenantId}/scopes/${copy.scopeId}/copies ` +
    'names its script, and POST …/kept-copy/resolve settles it',
  'sign-in-missing': (copy: ScopeScriptCopy) => signInMissing(copy.scopeId, copy.scriptRef, copy.moveId),
  'sign-in-records-kept': (copy: ScopeScriptCopy) => `scope ${copy.scopeId}'s old copy in '${copy.scriptRef}' was removed after move ${copy.moveId}, but its sign-in ` +
    'records there changed as they were about to go, so they were kept: a setting, an invite, or who may sign in. Only they are left, so there is no ' +
    'kept copy to resolve, and the scope is not moved back to that script until someone has looked at them',
  'sign-in-not-compared': (copy: ScopeScriptCopy) => `the script '${copy.scriptRef}', which scope ${copy.scopeId} left with move ${copy.moveId}, does not say what it ` +
    'holds of the scope\'s sign-in records, so they cannot be compared with what that move took along. Someone has to look at them there: once a newer version is uploaded to it, or by hand where it is a version\'s own script',
  'left-unopened': (copy: ScopeScriptCopy) => `scope ${copy.scopeId} left the script '${copy.scriptRef}' with move ${copy.moveId}, without its data. An earlier move had ` +
    'brought the data there, and it was never opened. It may be the only copy, so it is kept and stays shut. Check whether the app misses data from before ' +
    'that move. If it does not, nothing is to be done. If it does, the data has to be brought over by hand: do not remove the app or the script before that',
  'load-not-known': (copy: ScopeScriptCopy) => `the script '${copy.scriptRef}', which scope ${copy.scopeId} left with move ${copy.moveId}, holds a load of the scope ` +
    'by a move the platform has no record of, and is shut until that move says it is served. Nothing there was changed or removed, and someone has to look at it',
  'copy-in-facet': (copy: ScopeScriptCopy) => `scope ${copy.scopeId}'s old copy in '${copy.scriptRef}', which it left with move ${copy.moveId}, is in its facet there, and the ` +
    'version on that script does not bind the supervisor class (SupervisedScopeDO), so nothing reaches it. It waits, and is asked again at each clean-up. An erasure or a removal of ' +
    'the scope is refused meanwhile. Serve a version that declares substrat.entry.scopes: "new-supervised" on that script: the copy is then removed by itself',
};

/**
 * Staff's row for a copy the sweep is about to settle `kept`, as a carry that keeps its own source writes one:
 * the scope no longer reads what is in it, and only a person can say what becomes of it. Written before the
 * settle, so a failure of either leaves the copy to the next sweep; once per move, by the move's id.
 */
async function recordKeptSource({ admin, actor }: ScopeCopyCleanup, copy: ScopeScriptCopy, why: keyof typeof KEPT_SOURCE = 'source-copy-kept'): Promise<void> {
  const row = { operation: 'scope.carry', scopeId: copy.scopeId, reference: copy.moveId };
  // Another row of the move says that its copy holds something, but for those that say it is not known (`follow`,
  // `tellOfSilentSource`). None says that the scope runs without its records, or that only these are left.
  const told = (stage: string | null | undefined) =>
    stage === why || (why === 'source-copy-kept' && stage !== 'sign-in-unread' && stage !== 'sign-in-not-compared' && stage !== 'load-not-known' && stage !== 'copy-in-facet' && stage !== ENDINGS_NOT_TAKEN);
  if ((await admin.listOpsFailures(actor, { ...row, limit: 100 })).some((f) => told(f.stage))) return;
  await admin.recordOpsFailure({
    ...row,
    actor,
    stage: why,
    tenantId: null,
    status: 409,
    code: 'conflict',
    message: KEPT_SOURCE[why](copy),
  });
}

/**
 * Asked right before a script's sign-in records of the scope go, for the move that had brought them there
 * (`broughtBy`): they are what says that this move took any along. Where the script it left has a copy still to be
 * settled and does not say what it holds, nobody can say so afterwards, so staff are told now, once per move. A script
 * that is only down throws, and the records stay for a later try. One that refuses keeps its own copy named.
 */
export async function tellOfSilentSource(
  input: ScopeCopyCleanup, scope: Scope, route: string | null, broughtBy: string | undefined,
): Promise<void> {
  if (!broughtBy) return;
  const source = (await listAllScopeScriptCopies(input.admin, input.actor, scope.tenantId, scope.id)).find((c) =>
    c.moveId === broughtBy && c.role === 'source' && c.scriptRef !== route && (c.state === 'eligible' || c.state === 'kept'));
  if (!source) return;
  const holder = await input.resolveRef(source.scriptRef, scope);
  if (!holder) throw new ControlPlaneError(502, `copy script '${source.scriptRef}' cannot be reached`);
  try {
    if ((await signInRecordsIn(holder, scope.tenantId, scope.id)) !== null) return;
  } catch (e) {
    if (e instanceof SignInRecordsRefused && e.why !== 'failed') return;
    throw e;
  }
  await recordKeptSource(input, source, 'sign-in-not-compared');
}

/**
 * An eligible copy the scope is served from again: it was moved back. There is nothing to wipe, but a wipe sent
 * before the move back can still arrive, or have arrived with its answer lost. The store refuses it, and marks the
 * copy as kept: the live one. So the store is asked for a mark, which comes off (`releaseLiveCopy`).
 *
 * Asked until no such wipe can be under way, which the ledger has to show: the scope's newest move is the one that
 * brought it here, later than this entry's, and its bind landed (a `done` destination entry; the bind settles it in
 * its own write, and only inside the lease the entry keeps). The wipe was sent before that bind, so it is over one
 * lease after that lease, and the entry is settled then: the route names this script for a reap and an erasure, and
 * a later move away has its own entry. A return the ledger does not show, or a later move that failed and kept its
 * copy here, leaves the entry as it is, asked each pass until the scope moves again.
 */
async function settleCopyBackInUse(
  input: ScopeCopyCleanup, scope: Scope, copy: ScopeScriptCopy,
): Promise<'done' | 'kept' | 'skipped'> {
  const { admin, actor } = input;
  const settle = async (state: 'done' | 'kept') => {
    await admin.settleScopeScriptCopy(actor, copy.tenantId, copy.scopeId, copy.scriptRef, copy.moveId,
      state, { loadStamp: copy.loadStamp, revision: copy.revision });
    return state;
  };
  // Judged on what the ledger says before the store is asked: a wipe that is over by then has left its mark.
  const moves = (await listAllScopeScriptCopies(admin, actor, copy.tenantId, copy.scopeId)).filter((c) => c.role !== null);
  // A later move whose copy here is `done` is passed over: it ended with the scope still here, or its copy here was
  // wiped, and a late wipe leaves no mark on a wiped store.
  const passedOver = new Set(moves.filter((c) => c.scriptRef === copy.scriptRef && c.role === 'source' && c.state === 'done').map((c) => c.moveId));
  const newest = moves.reduce((id, c) => (c.moveId > id && !passedOver.has(c.moveId) ? c.moveId : id), copy.moveId);
  const back = moves.find((c) => c.moveId === newest && c.moveId !== copy.moveId && c.scriptRef === copy.scriptRef
    && c.role === 'destination' && c.state === 'done' && c.leaseUntil !== null);
  const over = back !== undefined && Date.now() >= Date.parse(back.leaseUntil!) + SCOPE_COPY_LEASE_MS;
  const holder = await input.resolveRef(copy.scriptRef, scope);
  if (!holder) throw new Error(`copy script '${copy.scriptRef}' cannot be reached`);
  const live = await releaseLiveCopy(input, copy, copy.scriptRef, holder);
  // Staff have the row now. Settled, so that the next pass does not file it again.
  if (live === 'marked') return settle('kept');
  return over && live !== 'elsewhere' ? settle('done') : 'skipped';
}

/**
 * Whether an erasure of the scope is still owed and this script, which does not say what it holds of the sign-in
 * records, may be one it waits for. An erasure asks the scripts a live entry names and no others, so an entry
 * settled now would let it end with the person still held here. It ends once the script takes the mark or hands its
 * records over (the app pushed again), once the script is gone, or with the app, whose removal names it anew.
 */
export async function erasureMayWaitFor(
  { admin, actor }: Pick<ScopeCopyCleanup, 'admin' | 'actor'>, scope: Scope, ref: string,
): Promise<boolean> {
  const owed = (await admin.owedErasures?.(actor, scope.tenantId))?.erasures.some((e) => e.scopeId === scope.id) ?? false;
  return owed && !(await scriptKeepsNoSignInStore(admin, actor, scope, ref));
}

const saysNotFound = (e: unknown): boolean => e instanceof ControlPlaneError && /\bWorker not found\b/.test(e.message);

/**
 * Whether the ledger says the scope's copy in script `ref`, which it does not run on, was wiped: the last move that names
 * the script left it, and that entry is settled. A move that went there says nothing of it: its entry is settled when it
 * lands, with the data in place. Move ids are in the order they were made.
 */
export function wipedByLedger(copies: readonly ScopeScriptCopy[], ref: string): boolean {
  const last = copies.filter((c) => c.scriptRef === ref && c.role !== null).sort((a, b) => (a.moveId < b.moveId ? -1 : 1)).at(-1);
  return last?.role === 'source' && last.state === 'done';
}

/** Whether the ledger says a move landed the scope's data in script `ref`, and no later one that it was wiped there. */
export const landedByLedger = (copies: readonly ScopeScriptCopy[], ref: string): boolean =>
  !wipedByLedger(copies, ref) && copies.some((c) => c.scriptRef === ref && c.role === 'destination' && c.state === 'done');

/**
 * Whether a scope may be from before its app was served in place, when it ran wherever the app's name led. One made since
 * is pinned to the serving script when it is made, and no move ever brought it from anywhere else. A fork holds what it
 * was copied from, in the script its first entry names. One made before moves were recorded may have been brought with no
 * entry to say so.
 */
export const mayPredateServing = (
  scope: Pick<Scope, 'forkedFrom' | 'servingRef' | 'createdAt'>, copies: readonly ScopeScriptCopy[], serving: string | null | undefined,
): boolean =>
  !scope.forkedFrom && (!scope.servingRef || unrecordedMovesRefusal(scope.createdAt) !== null || copies.some((c) => c.scriptRef !== serving
    || (c.role === 'destination' && !copies.some((from) => from.moveId === c.moveId && from.role === 'source'))));

/**
 * Whether script `ref`, which failed with `e`, is gone from the dispatch namespace. The runtime's words for one it does
 * not find only raise the question: it says them of a script just uploaded too, for as long as that is not found
 * everywhere (K-29), and an app can answer them itself. The namespace's own list answers it. One that cannot be read, or
 * is empty, says nothing, and the script is then not taken to be gone.
 */
export async function noLongerThere(input: Pick<ScopeCopyCleanup, 'listScripts'>, ref: string, e: unknown): Promise<boolean> {
  if (!input.listScripts || !saysNotFound(e)) return false;
  try {
    const scripts = await input.listScripts();
    return scripts.length > 0 && !scripts.includes(ref);
  } catch (err) {
    console.error('scope-copy cleanup: a script was not found, and the list of scripts could not be read; its entry stays', { ref, err });
    return false;
  }
}

/** `input` whose list of scripts is read once at most, a failed read included: for one run over many copies. */
export function listingOnce<T extends Pick<ScopeCopyCleanup, 'listScripts'>>(input: T): T {
  const { listScripts } = input;
  if (!listScripts) return input;
  let read: Promise<readonly string[]> | undefined;
  return { ...input, listScripts: () => (read ??= listScripts()) };
}

/** Open the store the scope is routed to, if it is shut. False where that has to be asked again: the scope was moved on meanwhile. */
async function routedStoreOpen(input: ScopeCopyCleanup, scope: Scope, route: string): Promise<boolean> {
  const serving = await input.resolveRef(route, scope);
  if (!serving) throw new Error(`script '${route}', which the scope is served from, cannot be reached`);
  const opened = await openIfServed(input, { tenantId: scope.tenantId, scopeId: scope.id }, route, serving);
  if (opened === 'opened') await releaseLiveCopy(input, { tenantId: scope.tenantId, scopeId: scope.id }, route, serving);
  return opened !== 'shut';
}

/**
 * Whether this store holds the load of a later move, and that move landed: the scope was served from here again, and
 * whichever move took it on names this copy as its own source.
 */
async function servedSince({ admin, actor }: ScopeCopyCleanup, copy: ScopeScriptCopy, loadStamp: string | null): Promise<boolean> {
  if (loadStamp === null || loadStamp === copy.loadStamp) return false;
  const copies = await listAllScopeScriptCopies(admin, actor, copy.tenantId, copy.scopeId);
  return copies.some((c) => {
    if (c.scriptRef !== copy.scriptRef || c.role !== 'destination' || c.moveId === copy.moveId || c.state !== 'done' || c.loadStamp !== loadStamp) return false;
    // A move that did not land settles its source `done` without a marker.
    const from = copies.find((o) => o.moveId === c.moveId && o.role === 'source');
    return from !== undefined && (from.state !== 'done' || from.loadStamp !== null);
  });
}

/** Whether a later move of the scope went to the script of this copy, landed or not. */
const wentThereSince = async ({ admin, actor }: ScopeCopyCleanup, copy: ScopeScriptCopy): Promise<boolean> =>
  (await listAllScopeScriptCopies(admin, actor, copy.tenantId, copy.scopeId))
    .some((c) => c.scriptRef === copy.scriptRef && c.role === 'destination' && c.moveId > copy.moveId);

/**
 * Run `act`, which shuts or empties an old copy, while no bind can bring the scope back to it: under the scope's mark, with
 * the route read once it is given. Null, and nothing done, where another move, another pass or a delivery has the scope, or
 * it is not routed to `route` any more. The mark has a name of its own, so that nobody else ends it: a pass over the same
 * entry would, and whoever settles the other end of its move.
 *
 * A call that got no answer may still run, so its mark is left to end by itself, and a pass before that does nothing here.
 * `until`: inside the mark still, by which what `act` sends is to be done.
 */
export async function whileRoutedTo<T>(
  input: Pick<ScopeCopyCleanup, 'admin' | 'actor'>, copy: Pick<ScopeScriptCopy, 'tenantId' | 'scopeId'>, route: string, act: (until: number) => Promise<T>,
): Promise<T | null> {
  const asked = Date.now();
  const marked = await input.admin.markScopeMove?.(input.actor, copy.tenantId, copy.scopeId, ulid());
  if (marked && 'refused' in marked) return null;
  const release = async () => {
    if (marked) await input.admin.releaseScopeSettings?.(input.actor, copy.tenantId, copy.scopeId, marked.mark).catch(() => undefined);
  };
  try {
    const now = await routeOf(input, copy.tenantId, copy.scopeId);
    const until = asked + UNDER_MARK_MS;
    const inTime = !marked || Date.now() + AUDITED_CALL_DEADLINE_MS <= until;
    const done = now === route && inTime ? await act(until) : null;
    await release();
    return done;
  } catch (e) {
    if (answered(e)) await release();
    throw e;
  }
}

/** `retryScopeScriptCopy`, telling a wipe this runner made from one it found already made (#3540's receipts). */
async function retryEligibleCopy(
  input: ScopeCopyCleanup, copy: ScopeScriptCopy, sweptAt: Date,
): Promise<'done' | 'foundWiped' | 'kept' | 'retained' | 'skipped'> {
  if (copy.state !== 'eligible') return 'skipped';
  if (copy.moveId === SIGN_IN_RECORDS_MOVE_ID) return clearOwedSignInRecords(input, copy);
  const scope = await input.admin.getScopeRecord(input.actor, copy.tenantId, copy.scopeId);
  if (!scope) return 'skipped'; // a reap must drain before it removes the row
  let route = await routeOf(input, copy.tenantId, copy.scopeId);
  if (!route) return 'skipped';
  const holder = await input.resolveRef(copy.scriptRef, scope);
  if (!holder) throw new Error(`copy script '${copy.scriptRef}' cannot be reached`);
  const ofMove = copy.role === 'source' && typeof holder.moveSeal === 'function';
  if (route === copy.scriptRef) {
    // Served again: what this move holds here ends first, so that a `leave` of it that is still on its way finds nothing to shut.
    if (ofMove) await holder.moveSeal(copy.scopeId, { act: 'release', moveId: copy.moveId });
    return settleCopyBackInUse(input, scope, copy);
  }
  // Said again, as the move's own may never have arrived: until it does the store takes writes that are served to nobody.
  let at: LoadMarker | 'unfenced' = 'unfenced';
  /** Its deployment has no route to shut it by, so its store never says since when it is, whatever else it knows. */
  let cannotShut = false;
  try {
    if (ofMove) {
      const marker = () => holder.loadMarker(copy.scopeId, { deadlineMs: AUDITED_CALL_DEADLINE_MS });
      const said = await holder.moveSeal(copy.scopeId, { act: 'leave', moveId: copy.moveId });
      cannotShut = said === 'unfenced';
      at = await marker();
      // Nothing of the move is held there any more, so that shut nothing: the store is held again, as it was just read, and
      // then left. Not one a later move brought the scope to: that one's own entry shuts it.
      if (said !== 'unfenced' && 'refused' in said && at !== 'unfenced' && at.shutSince === null && !(await servedSince(input, copy, at.loadStamp))) {
        const read = at;
        const shut = await whileRoutedTo(input, copy, route, async () => {
          const held = await holder.moveSeal(copy.scopeId, { act: 'seal', moveId: copy.moveId, ms: MOVE_SEAL_MS, expect: { loadStamp: read.loadStamp, revision: read.revision } });
          if (held === 'unfenced' || !('done' in held)) return read;
          await holder.moveSeal(copy.scopeId, { act: 'leave', moveId: copy.moveId });
          return marker();
        });
        if (shut === null) return 'skipped';
        at = shut;
      }
    }
  } catch (e) {
    if (!(await noLongerThere(input, copy.scriptRef, e))) throw e;
  }
  // The scope may have been moved back before that arrived. Then the store is opened again, by the name of the move that left it.
  route = await routeOf(input, copy.tenantId, copy.scopeId);
  if (!route) return 'skipped';
  if (route === copy.scriptRef) return settleCopyBackInUse(input, scope, copy);
  const later = at !== 'unfenced' && await servedSince(input, copy, at.loadStamp);
  // The other store of the copy, before anything of it goes: changed there, the copy is kept whole.
  const records = { admin: input.admin, actor: input.actor, copy, holder, primary: isPrimaryScope(scope), resolveRef: (ref: string) => input.resolveRef(ref, scope), route, routeNow: () => routeOf(input, copy.tenantId, copy.scopeId), later };
  let left: LeftRecords;
  try {
    left = await leftRecordsOf(records);
  } catch (e) {
    // A script that is gone took its storage with it. Its entry would fail for good, and an owed erasure with it.
    if (!saysNotFound(e) || !(await erasureMayWaitFor(input, scope, copy.scriptRef)) || !(await noLongerThere(input, copy.scriptRef, e))) throw e;
    if (!(await routedStoreOpen(input, scope, route))) return 'skipped';
    await input.admin.settleScopeScriptCopy(input.actor, copy.tenantId, copy.scopeId, copy.scriptRef, copy.moveId,
      'done', { loadStamp: copy.loadStamp, revision: copy.revision });
    return 'done';
  }
  if (left.state === 'moved') return 'skipped';
  // Before this entry ends, which is the last that asks: the move's own may not have arrived.
  if (!(await routedStoreOpen(input, scope, route))) return 'skipped';
  // Another move's load is here, and that move has not opened it: it goes by what became of that move. This entry ends in a later pass.
  if (!later && at !== 'unfenced' && at.awaits) {
    if (!(await settleAwaited(input, copy, at.awaits))) await recordKeptSource(input, copy, 'load-not-known');
    return 'skipped';
  }
  // The app's sign-in store has no seal, so a request that comes by an earlier route may still change it. It stays, to be
  // compared again, until none can come: the route changed inside the move's lease, which its entry keeps, and a request
  // that the scope's store let through did so before it shut, which that store says, whatever was loaded there or wiped
  // since. One that will be kept for staff waits too: its entry is what sends on who was signed out. One that says it is not
  // shut yet is never done with, and one that cannot be shut, or from before it said so, goes by the lease alone. An empty sign-in store waits only
  // where a later move went there, which may have emptied it. Judged by when this pass began: what it sent on was read after that.
  const shutSince = at === 'unfenced' || cannotShut ? undefined : at.shutSince;
  const settled = shutSince === null ? Infinity : Math.max(copy.leaseUntil === null ? 0 : Date.parse(copy.leaseUntil), shutSince ?? 0) + STALE_ROUTE_MS;
  const mayChange = async () => left.state !== 'none' || (isPrimaryScope(scope) && (await wentThereSince(input, copy)));
  /** Still eligible, the one state that is asked again: a `kept` copy waits for a person, and this one only for a version. */
  const waitsInFacet = async (): Promise<'skipped'> => {
    await recordKeptSource(input, copy, 'copy-in-facet');
    await input.admin.touchScopeScriptCopy(input.actor, copy.tenantId, copy.scopeId, copy.scriptRef, copy.moveId);
    return 'skipped';
  };
  if (sweptAt.getTime() < settled && (await mayChange())) {
    // The emptied object of a scope in its facet may never say that it is shut, so what it waits for is said here too.
    return shutSince === null && (await storeMark(holder, copy.scopeId)) === 'in-facet' ? waitsInFacet() : 'skipped';
  }
  // The scope was served from here again since, and moved on: what is here is for the entry of the move that took it on.
  if (later) {
    await input.admin.settleScopeScriptCopy(input.actor, copy.tenantId, copy.scopeId, copy.scriptRef, copy.moveId,
      'done', { loadStamp: copy.loadStamp, revision: copy.revision });
    return 'done';
  }
  const carriedTo = route;
  const result = await whileRoutedTo(input, copy, carriedTo, (until) => holder.wipeCarriedCopy({
    scopeId: copy.scopeId,
    expectLoadStamp: copy.loadStamp,
    expectRevision: left.state === 'changed' ? SIGN_IN_RECORDS_CHANGED : copy.revision,
    protectIfChanged: true,
    ...(shutSince !== undefined ? { notAfter: new Date(until).toISOString() } : {}),
    carriedTo,
    at: new Date().toISOString(),
    ...(!isPrimaryScope(scope) ? { markCopy: { kind: scope.kind, forkedFrom: scope.forkedFrom } } : {}),
  }, { deadlineMs: AUDITED_CALL_DEADLINE_MS }));
  if (result === null) return 'skipped';
  if (result === 'unfenced') {
    // A script built before the fence is never wiped (#3230): an unconditional wipe could land
    // after a rollback made it live again. Its copy stays, reached by reap and erasure. (An entry
    // a carry promoted and then left, its request dying before it settled the same way.)
    await input.admin.settleScopeScriptCopy(input.actor, copy.tenantId, copy.scopeId, copy.scriptRef, copy.moveId,
      'retained', { loadStamp: copy.loadStamp, revision: copy.revision });
    return 'retained';
  }
  if (!result.wiped) {
    // An earlier wipe may have committed and only the ledger receipt failed. Its tombstone is
    // proof of deletion, whereas a changed store with no tombstone must be kept for review.
    const mark = await storeMark(holder, copy.scopeId);
    if (mark === 'in-facet') return waitsInFacet();
    const alreadyWiped = mark === 'wiped';
    // The scope may have been moved back here since the route was read above: then this is its live store, and
    // the mark the refusal left on it comes off.
    if (!alreadyWiped && (await routeOf(input, copy.tenantId, copy.scopeId)) === copy.scriptRef) {
      const live = await releaseLiveCopy(input, copy, copy.scriptRef, holder);
      if (live !== 'elsewhere') {
        const state = live === 'marked' ? 'kept' : 'done';
        await input.admin.settleScopeScriptCopy(input.actor, copy.tenantId, copy.scopeId, copy.scriptRef, copy.moveId,
          state, { loadStamp: copy.loadStamp, revision: copy.revision });
        return state;
      }
    }
    if (!alreadyWiped) {
      await recordKeptSource(input, copy, left.state === 'changed' && left.missing ? 'sign-in-missing' : undefined);
      await input.admin.settleScopeScriptCopy(input.actor, copy.tenantId, copy.scopeId, copy.scriptRef, copy.moveId,
        'kept', { loadStamp: copy.loadStamp, revision: copy.revision });
      return 'kept';
    }
  }
  if (left.state === 'left') await tellOfSilentSource(input, scope, route, left.arrivedWith);
  // The scope's own copy is gone. What changed in the other store between the two stays, named for staff, reap and erasure.
  const { state } = left;
  const digest = left.state === 'left' ? left.digest : null;
  // In the script the scope is served from they would be its own, so not one goes while it can come back.
  const gone = state === 'changed' ? false : digest === null && isPrimaryScope(scope) ? true : await whileRoutedTo(input, copy, carriedTo, async () => {
    if (digest !== null && !(await dropLeftRecords(records, digest))) return false;
    if (!isPrimaryScope(scope)) await dropPeopleLeft(holder, copy);
    return true;
  });
  if (gone === null) return 'skipped';
  if (!gone) {
    await recordKeptSource(input, copy, left.state === 'changed' && left.missing ? 'sign-in-missing' : 'sign-in-records-kept');
    await input.admin.settleScopeScriptCopy(input.actor, copy.tenantId, copy.scopeId, copy.scriptRef, copy.moveId,
      'retained', { loadStamp: copy.loadStamp, revision: copy.revision });
    return 'retained';
  }
  if (left.state === 'none' && left.unknown && (await erasureMayWaitFor(input, scope, copy.scriptRef))) return 'skipped';
  await input.admin.settleScopeScriptCopy(input.actor, copy.tenantId, copy.scopeId, copy.scriptRef, copy.moveId,
    'done', { loadStamp: copy.loadStamp, revision: copy.revision });
  return result.wiped ? 'done' : 'foundWiped';
}

/**
 * Bounded scheduled pass. Failures stay eligible and are retried on the next pass. K-69 (#3650):
 * `tenantId` retries only that tenant's, for the tenant's own alarm. `skip` leaves a copy untouched
 * and unreported (#3540: one this pass just handed to its tenant's alarm); it still takes a place in
 * the page.
 */
export async function retryScopeScriptCopies(
  input: ScopeCopyCleanup, limit = 100, tenantId?: TenantId, onCopy?: ScopeCopyObserver, scopeId?: ScopeId,
  skip?: (copy: ScopeScriptCopy) => boolean, now?: Date,
): Promise<{ tried: number; done: number; failed: number }> {
  if (scopeId !== undefined && tenantId === undefined) throw new TypeError('a scope copy retry requires the tenant');
  const listed = await input.admin.listScopeScriptCopies(input.actor, { state: 'eligible', limit, tenantId, scopeId });
  const copies = skip ? listed.filter((copy) => !skip(copy)) : listed;
  const run = listingOnce(input);
  let done = 0;
  let failed = 0;
  for (const copy of copies) {
    let outcome: ScopeCopyOutcome;
    try {
      outcome = await retryEligibleCopy(run, copy, now ?? new Date());
      if (outcome === 'done' || outcome === 'foundWiped') done++;
      if (tenantId && outcome === 'skipped') {
        await input.admin.touchScopeScriptCopy(input.actor, copy.tenantId, copy.scopeId, copy.scriptRef, copy.moveId);
      }
    } catch (err) {
      console.error('scope-copy cleanup: a copy could not be settled; it stays for the next sweep', { scopeId: copy.scopeId, moveId: copy.moveId, err });
      failed++;
      outcome = 'failed';
      await input.admin.touchScopeScriptCopy(input.actor, copy.tenantId, copy.scopeId, copy.scriptRef, copy.moveId);
    }
    await observe(onCopy, copy, outcome);
  }
  return { tried: copies.length, done, failed };
}

/**
 * Crash recovery (#1722): settle the pending entries of moves whose lease ran out, a carry, adopt
 * or rebind that died between recording its copies and confirming its bind. Bounded, idempotent,
 * and never racing a live move: an entry is claimed only once its lease has run out, and a move
 * past its lease can no longer confirm a bind, so whichever claims it acts alone.
 *
 * An expired entry has no confirmed bind (the confirmation settles every entry of the move in
 * the bind's own write). So for each one:
 * - the scope routes to its script: that store is live, and the route reaches it (`done`);
 * - a destination of a scope with no script on record, or of a move that names none it read from: `retained`. The
 *   scope may run in that store or have its only data there, and the sweep never wipes a script the scope resolves to,
 *   by its pin, its version or its app's slug;
 * - a destination another open move is going to: `retained`, that move's to settle;
 * - a destination the scope does not route to: its restore, if it ever landed, is wiped, fenced
 *   on the load stamp the move recorded before restoring. The wipe loads the tombstone over the
 *   whole store, so nothing of the scope, an erased subject's rows included, is left in it, and
 *   its new load stamp refuses a late restore that still expects the store it read (`done`). A
 *   refused fence, or a deployment with no fenced wipe, keeps the entry (`retained`, still
 *   reached by reap and erasure): the restore may not have landed yet;
 * - a source the scope no longer routes to (another move took the route since): `retained`.
 *
 * A failure leaves the entry claimed until the sweep's lease runs out, and a later pass takes it
 * again. Until then erasure and reap answer retry-later, as they do for any pending move.
 */
export async function settleExpiredScopeScriptCopies(
  input: ScopeCopyCleanup, opts: { now?: Date; limit?: number; tenantId?: TenantId; scopeId?: ScopeId; onCopy?: ScopeCopyObserver } = {},
): Promise<{ claimed: number; settled: number; failed: number }> {
  const now = opts.now ?? new Date();
  const owner = `sweep:${ulid()}`;
  const claimed = await input.admin.claimExpiredScopeScriptCopies(input.actor, {
    now: now.toISOString(),
    leaseUntil: new Date(now.getTime() + SCOPE_COPY_LEASE_MS).toISOString(),
    owner,
    limit: opts.limit ?? 50,
    // K-69 (#3650): a tenant's own alarm claims only its own entries, optionally in one scope.
    tenantId: opts.tenantId,
    scopeId: opts.scopeId,
  });
  let settled = 0;
  let failed = 0;
  for (const copy of claimed) {
    let outcome: ScopeCopyOutcome;
    try {
      const state = await settledStateOf(input, copy, claimed.map((c) => c.moveId));
      if (await input.admin.settleScopeScriptCopy(input.actor, copy.tenantId, copy.scopeId, copy.scriptRef, copy.moveId,
        state, undefined, { claimedBy: owner })) {
        settled++;
        outcome = state;
      } else {
        outcome = 'skipped';
      }
    } catch {
      failed++;
      outcome = 'failed';
    }
    await observe(opts.onCopy, copy, outcome);
  }
  return { claimed: claimed.length, settled, failed };
}

/**
 * Whether this dead move may have brought sign-in records to its destination, for a script there that does not say
 * what it holds. It has not where the version on that script is known to keep no sign-in store, and the script it
 * left keeps none of them: what an earlier version took in is still in the script when a later one names no such store.
 */
async function tookSignIn(input: ScopeCopyCleanup, copy: ScopeScriptCopy, scope: Scope): Promise<boolean> {
  if (!(await scriptKeepsNoSignInStore(input.admin, input.actor, scope, copy.scriptRef))) return true;
  const left = (await listAllScopeScriptCopies(input.admin, input.actor, copy.tenantId, copy.scopeId))
    .find((c) => c.moveId === copy.moveId && c.role === 'source')?.scriptRef;
  if (!left) return false;
  const source = await input.resolveRef(left, scope);
  return !source || keepsSignInRecords(source, copy.tenantId, copy.scopeId);
}

/** Whether the ledger names the script this entry's move read the scope from: another one than it goes to. */
async function namesSource({ admin, actor }: ScopeCopyCleanup, copy: ScopeScriptCopy): Promise<boolean> {
  return (await listAllScopeScriptCopies(admin, actor, copy.tenantId, copy.scopeId))
    .some((c) => c.moveId === copy.moveId && c.role === 'source');
}

/** `dead`: the moves this pass claimed, none of which can land any more. `awaits`: the store said it is shut for this move, and is emptied only if it still is. */
async function settledStateOf(input: ScopeCopyCleanup, copy: ScopeScriptCopy, dead: readonly string[], awaits?: string): Promise<'done' | 'retained'> {
  const scope = await input.admin.getScopeRecord(input.actor, copy.tenantId, copy.scopeId);
  if (!scope) return 'retained';
  // Without its mark no bind of the move changes the route, one that passed its check included. So the route is read after that.
  await input.admin.releaseScopeSettings?.(input.actor, copy.tenantId, copy.scopeId, moveMarkOf(copy.moveId));
  const route = await routeOf(input, copy.tenantId, copy.scopeId);
  if (route === copy.scriptRef) {
    if (!(await routedStoreOpen(input, scope, route))) throw new Error(`scope ${copy.scopeId} was moved on while its store in '${route}' was being opened`);
    return 'done';
  }
  if (copy.role !== 'destination' || !copy.loadStamp) return 'retained';
  // A later move took the scope from here, so this was the served copy, opened or not, and may be the only one: that move's
  // entry says what becomes of it. One that is shut is opened by nobody any more, so staff are told.
  const taken = (await listAllScopeScriptCopies(input.admin, input.actor, copy.tenantId, copy.scopeId))
    .find((c) => c.scriptRef === copy.scriptRef && c.role === 'source' && c.moveId > copy.moveId);
  if (taken) {
    if (awaits) await recordKeptSource(input, taken, 'left-unopened');
    return 'retained';
  }
  // With no script on record the scope may run in this one, as its app resolves by slug. And a move that names no script
  // it read from may have read this one: then it is the scope's own store, whatever it was bound to since.
  if (route === null || !(await namesSource(input, copy))) return 'retained';
  const holder = await input.resolveRef(copy.scriptRef, scope);
  if (!holder) throw new Error(`copy script '${copy.scriptRef}' cannot be reached`);
  // First, and whatever the rest answers: this move can no longer land, so the sign-in records it brought are nobody's.
  const dropped = (await dropArrivedRecords(holder, copy.tenantId, copy.scopeId, copy.moveId)) ?? !(await tookSignIn(input, copy, scope));
  if (await anotherMoveGoesTo(input.admin, input.actor, copy, copy.scriptRef, dead)) return 'retained';
  // A store that is shut for this move was never served from its load. One that was opened since is not for this to empty.
  const at = awaits ? { awaits } : await holder.loadMarker(copy.scopeId);
  const result = await holder.wipeCarriedCopy({
    scopeId: copy.scopeId,
    expectLoadStamp: copy.loadStamp,
    ...(at !== 'unfenced' && at.awaits === copy.moveId ? { expectAwaits: copy.moveId } : {}),
    carriedTo: route ?? copy.scriptRef,
    at: new Date().toISOString(),
    ...(!isPrimaryScope(scope) ? { markCopy: { kind: scope.kind, forkedFrom: scope.forkedFrom } } : {}),
  });
  // Only a wipe that ran ends this copy. A refused fence may mean the restore has not landed
  // YET: a move that is slow rather than dead can still restore after its lease ran out, and
  // the entry must then still name the script for reap and erasure. So must one whose sign-in records may be there.
  return result !== 'unfenced' && result.wiped && dropped ? 'done' : 'retained';
}

/**
 * The copy ledger's crashed moves first, then eligible source wipes. An owner runs only its tenant,
 * or a single scope of that tenant for the copy probe.
 * `onCopy` hears what became of each copy looked at (#3540's receipts). `skip` applies to the
 * eligible wipes only: an expired claim is leased to one runner, so it never acts twice.
 */
export async function sweepScopeScriptCopies(
  input: ScopeCopyCleanup,
  opts: { tenantId?: TenantId; scopeId?: ScopeId; onCopy?: ScopeCopyObserver; skip?: (copy: ScopeScriptCopy) => boolean; now?: Date } = {},
): Promise<{ expired: number; retried: number; failed: number }> {
  const expired = await settleExpiredScopeScriptCopies(input, opts);
  const retried = await retryScopeScriptCopies(input, 100, opts.tenantId, opts.onCopy, opts.scopeId, opts.skip, opts.now);
  return { expired: expired.claimed, retried: retried.tried, failed: expired.failed + retried.failed };
}

/**
 * The ops record of storage a reap left in place (#1722): a script that predates
 * `/internal/delete-scope` answered 501. Every reap path that strands writes it, before the
 * directory row can go, so the bytes left behind stay visible once the row is gone. `where`
 * names the deployment (a script ref, quoted, or how it was resolved).
 */
export async function recordStrandedStorage(
  admin: HostAdmin, actor: PlatformActorId, tenantId: TenantId, scopeId: ScopeId, where: string,
): Promise<void> {
  await admin.recordOpsFailure({
    actor,
    operation: 'scope.reap',
    stage: 'storage-stranded',
    tenantId,
    scopeId,
    status: 501,
    message: `scope ${scopeId}'s storage in ${where} was left in place: that script predates /internal/delete-scope, ` +
      'so its bytes go only when the script itself is removed (#1722)',
  });
}

/**
 * A destructive reap reaches every named script before the directory forgets the scope.
 * `storageStranded` when a script answered 501 to its delete: it predates the verb, so its bytes
 * are unreachable through every platform verb and die with the script at orphan cleanup (#248).
 * The reap goes on (a 501 must never pin a directory row forever), but never silently: each
 * stranded script is recorded (`recordStrandedStorage`) first, for every caller (the reap
 * routes, the preview reap and the GC sweep's reaps), so the bytes left behind stay visible after
 * the row is gone. A record that cannot be written fails the reap, which is then retried. The
 * reap routes' slug fallback (`reapScopeStorage`) records what it strands the same way.
 */
export async function reapScopeScriptCopies(
  input: ScopeCopyCleanup, tenantId: TenantId, scopeId: ScopeId,
): Promise<{ storageStranded: boolean }> {
  await claimScopeScriptReap(input, tenantId, scopeId);
  return drainScopeScriptCopies(input, tenantId, scopeId);
}

/**
 * The reap claim. The directory claim and new move records serialize on one store. A carry that
 * already began refuses the reap (412) and keeps it retryable; one starting later cannot restore
 * bytes after the scripts have been drained and the row removed. A reap that unroutes the scope
 * takes this before it destroys anything (#2285), so a refusal leaves the scope routed and whole.
 * Taking a claim already held resumes it.
 */
export async function claimScopeScriptReap(
  input: Pick<ScopeCopyCleanup, 'admin' | 'actor'>, tenantId: TenantId, scopeId: ScopeId,
  /**
   * #3314: the GC's form, claimed only while the expiry is still due (`beginScopeScriptReap`). D-83:
   * `unlessEnvironment`, a push's form, refused (`conflict`) for a named environment's preview.
   */
  opts?: { expiredBy?: string; unlessEnvironment?: boolean },
): Promise<void> {
  await input.admin.beginScopeScriptReap(input.actor, tenantId, scopeId, opts).catch((error: unknown) => {
    if (errorCodeOf(error) === 'precondition_failed') {
      throw new ControlPlaneError(412, error instanceof Error ? error.message : String(error));
    }
    throw error;
  });
}

/** The binding a deployment keeps a scope's storage under: what the generated entry hands its host as `scope`. */
export const SCOPE_STORAGE_BINDING = 'SCOPE';

/** A version id as a per-version script name ends in it (`deploymentRefFor`): a lowercased ULID after the last `-`. */
const ARCHIVE_REF_VERSION = /-([0-9a-hjkmnp-tv-z]{26})$/;

/**
 * The version on the script `ref`, as the directory records it: the one the app's serving record names for the ref
 * (its serving script, or an earlier major's), an environment's serving record names, or the one a per-version
 * script is named after. Undefined when none of those is found.
 */
export async function versionOnScript(
  admin: HostAdmin, actor: PlatformActorId, tenantId: TenantId, slug: string, ref: string,
): Promise<string | undefined> {
  const serving = await admin.verticalServing(actor, slug);
  let id = serving?.ref === ref ? serving.versionId : serving?.earlier?.find((e) => e.ref === ref)?.versionId;
  if (!id) {
    const environments = await admin.listEnvironments(actor, tenantId, slug).catch(() => []);
    id = environments.find((e) => e.serving?.ref === ref)?.serving?.versionId;
  }
  if (id) return id;
  const named = ARCHIVE_REF_VERSION.exec(ref)?.[1];
  const version = named ? await admin.getVersion(actor, named.toUpperCase(), slug) : undefined;
  return version?.deploymentRef === ref ? version.id : undefined;
}

/**
 * #5537: the storage class of the script `ref` holds the scope's storage in: the class the version on that script
 * binds `SCOPE` to, from the version's stored manifest. Null when that version is not found, or the manifest names no such binding
 * (pushed before manifests were stored, or a worker that names it otherwise). Never throws: a read that fails is
 * null too, since the reap it is part of must not stop on it.
 */
export async function strandedClassOf(
  admin: HostAdmin, actor: PlatformActorId, tenantId: TenantId, scopeId: ScopeId, ref: string,
): Promise<string | null> {
  try {
    const slug = (await admin.getScopeRecord(actor, tenantId, scopeId))?.vertical;
    const versionId = slug ? await versionOnScript(admin, actor, tenantId, slug, ref) : undefined;
    if (!slug || !versionId) return null;
    const manifest = await admin.versionManifest(actor, slug, versionId);
    if (!manifest) return null;
    const bindings = (JSON.parse(manifest) as { bindings?: unknown }).bindings;
    if (!Array.isArray(bindings)) return null;
    const scope = bindings.find((b): b is { class_name: string } =>
      typeof b === 'object' && b !== null && (b as { type?: unknown }).type === 'durable_object_namespace'
      && (b as { name?: unknown }).name === SCOPE_STORAGE_BINDING && typeof (b as { class_name?: unknown }).class_name === 'string');
    return scope?.class_name ?? null;
  } catch {
    return null;
  }
}

/**
 * #5537: whether `ref` is recorded as holding storage of the scope that a reap could not wipe, and no live entry names
 * it (it was not used again since). Such a script is not asked again, and not recorded again: one storage is one entry.
 */
export function strandedOnly(copies: readonly ScopeScriptCopy[], ref: string): boolean {
  return copies.some((c) => c.scriptRef === ref && c.state === STRANDED_COPY_STATE)
    && !copies.some((c) => c.scriptRef === ref && isLiveCopyState(c.state));
}

/**
 * #5537: record that `ref` holds storage of the scope a reap could not wipe. Each live entry naming the script
 * becomes `stranded`; a script no live entry names (the scope's route, or the deployment its app resolves to)
 * gets one under `STRANDED_MOVE_ID`, unless an entry of `copies` already records it stranded (a reap tried again),
 * so one storage is listed once. Each records the script's storage class (`strandedClassOf`).
 */
export async function strandScopeScriptCopies(
  input: Pick<ScopeCopyCleanup, 'admin' | 'actor'>, tenantId: TenantId, scopeId: ScopeId, ref: string,
  copies: readonly ScopeScriptCopy[],
): Promise<void> {
  if (strandedOnly(copies, ref)) return;
  const live = copies.filter((c) => c.scriptRef === ref && isLiveCopyState(c.state));
  const strandedClass = await strandedClassOf(input.admin, input.actor, tenantId, scopeId, ref);
  for (const copy of live.length > 0 ? live : [{ scriptRef: ref, moveId: STRANDED_MOVE_ID }]) {
    await input.admin.settleScopeScriptCopy(input.actor, tenantId, scopeId, ref, copy.moveId, 'stranded', undefined, { strandedClass });
  }
}

/**
 * A copy of another scope that never had a name: a snapshot. Nobody can have signed in to it, so records a script will
 * not hand over are nobody's: its removal files and owes nothing for them, and an erasure owes no mark there. Asked of
 * the admin log, which keeps every bind: a reap's own unroute has taken the names by the time a failed one is tried
 * again. Where the log's window has pruned the bind of an old snapshot that was pinned and named, that snapshot counts
 * as nameless too.
 */
export async function isNamelessSnapshot(
  admin: Pick<HostAdmin, 'getScopeRecord' | 'auditLog'>, actor: PlatformActorId, tenantId: TenantId, scopeId: ScopeId,
): Promise<boolean> {
  const scope = await admin.getScopeRecord(actor, tenantId, scopeId);
  if (!scope?.forkedFrom || scope.kind === 'preview') return false;
  return (await admin.auditLog(actor, { tenantId, scopeId, action: 'bindHostname', limit: 1 })).length === 0;
}

/**
 * A reaped scope's sign-in records in one script: who signs in, the invites, the owner's seat and the people, in
 * the app's sign-in store, which `/internal/delete-scope` leaves. Read, then removed as read; for the team's last
 * scope in the script, the team's sessions too. A store written to in between is read once more.
 *
 * False where they may still be there: the script did not hand them over (one uploaded before the platform's
 * identity module does not, nor does one that is down) and it binds such a store, or which it binds is not known.
 * The script then gets an ops record and, with `owe`, its own entry in the copy ledger, which the copy sweep asks
 * again until it answers or the script itself is removed. A script that answered that it failed throws, so the
 * reap is tried again.
 */
export async function reapSignInRecords(
  input: Pick<ScopeCopyCleanup, 'admin' | 'actor'> & {
    /** `admin` for what is read of the team's other scopes, where a reap with many scripts asks each thing once (`askedOnce`). */
    team?: HostAdmin;
    /**
     * Nothing on record names the script for the scope. One with no sign-in record of it is then left as it is: what it
     * keeps of the team's sessions is another scope's, and goes with that one's records.
     */
    unnamed?: boolean;
  }, tenantId: TenantId, scopeId: ScopeId, holder: VerticalClient, ref: string | null,
  copies: readonly ScopeScriptCopy[],
  /** False where no sweep reaches a script by name. */
  owe = true,
): Promise<boolean> {
  if (typeof holder.signInRecords !== 'function' || (await clearSignInRecords(input, tenantId, scopeId, holder, ref))) return true;
  if (await isNamelessSnapshot(input.admin, input.actor, tenantId, scopeId)) return true;
  await input.admin.recordOpsFailure({
    actor: input.actor,
    operation: 'scope.reap',
    stage: 'sign-in-records-left',
    tenantId,
    scopeId,
    status: 409,
    message: `scope ${scopeId}'s sign-in records in ${ref ? `'${ref}'` : 'the deployment its app resolves to'} were left in place: ` +
      'that script did not hand them over, as one that is down or was uploaded before the platform could read them does not' +
      (ref && owe ? '. It is asked again until it does; removing the script removes them' : ''),
  });
  if (ref && owe) await oweSignInRecords(input, tenantId, scopeId, ref, copies);
  return false;
}

/**
 * Name `ref` as still holding the reaped scope's sign-in records. The scope's store there is gone, so its other
 * entries for the script are done: what is left has one entry, written first, so a failure in between keeps it named.
 */
async function oweSignInRecords(
  { admin, actor }: Pick<ScopeCopyCleanup, 'admin' | 'actor'>, tenantId: TenantId, scopeId: ScopeId, ref: string,
  copies: readonly ScopeScriptCopy[],
): Promise<void> {
  await admin.settleScopeScriptCopy(actor, tenantId, scopeId, ref, SIGN_IN_RECORDS_MOVE_ID, 'eligible');
  for (const copy of copies) {
    if (copy.scriptRef === ref && copy.moveId !== SIGN_IN_RECORDS_MOVE_ID && isLiveCopyState(copy.state)) {
      await admin.settleScopeScriptCopy(actor, tenantId, scopeId, ref, copy.moveId, 'done');
    }
  }
}

async function clearSignInRecords(
  { admin, actor, team = admin, unnamed }: Pick<ScopeCopyCleanup, 'admin' | 'actor'> & { team?: HostAdmin; unnamed?: boolean }, tenantId: TenantId, scopeId: ScopeId, holder: VerticalClient, ref: string | null,
): Promise<boolean> {
  for (let again = false; ; again = true) {
    let held: SignInRecords;
    try {
      held = await holder.signInRecords('read', tenantId, scopeId, {});
    } catch (e) {
      if (!(e instanceof SignInRecordsRefused) || e.why === 'failed') throw e;
      // Nothing to hand over only where the version on the script is known to keep no sign-in store.
      const scope = ref === null ? null : await admin.getScopeRecord(actor, tenantId, scopeId);
      return !!scope && scriptKeepsNoSignInStore(admin, actor, scope, ref!);
    }
    if (unnamed && held.empty && held.ended.length === 0) return true;
    const sessions = ref !== null && await lastOfTeamIn(team, actor, tenantId, scopeId, ref);
    try {
      await holder.signInRecords('clear', tenantId, scopeId, { expect: { kind: 'digest', digest: held.digest }, sessions });
      return true;
    } catch (e) {
      if (again || !(e instanceof SignInRecordsRefused) || (e.why !== 'changed' && e.why !== 'unexpected')) throw e;
    }
  }
}

/** The entries of one script a `settleRecordsGoneWithScript` read takes; a full page fails the read. */
const GONE_SCRIPT_ROWS = 5000;

/**
 * A deleted script keeps nothing, so the entries naming sign-in records left there are done. The script is
 * already gone, so a failure here is logged and not thrown: the entry stays, and the copy sweep settles it.
 * So it is with a delete that found no script (`deleted: false`): that answer does not prove which thing was not
 * found, and the sweep asks the namespace's own list (`noLongerThere`).
 */
export async function settleRecordsGoneWithScript(
  admin: HostAdmin, actor: PlatformActorId, vertical: string, ref: string, { deleted }: { readonly deleted: boolean },
): Promise<void> {
  if (!deleted) return;
  try {
    const { copies } = await admin.scriptHolds(actor, { refs: [ref], vertical, limit: GONE_SCRIPT_ROWS });
    for (const c of copies) {
      if (c.scriptRef === ref && c.moveId === SIGN_IN_RECORDS_MOVE_ID && isLiveCopyState(c.state)) {
        await admin.settleScopeScriptCopy(actor, c.tenantId, c.scopeId, ref, c.moveId, 'done');
      }
    }
  } catch (err) {
    console.error('a deleted script could not be taken off the copy ledger', { ref, err });
  }
}

/** The scripts that may still hold a reaped scope's sign-in records, for the answer to its removal. */
export async function signInRecordsOwedAt(
  admin: HostAdmin, actor: PlatformActorId, tenantId: TenantId, scopeId: ScopeId,
): Promise<string[]> {
  return (await listAllScopeScriptCopies(admin, actor, tenantId, scopeId))
    .filter((c) => c.moveId === SIGN_IN_RECORDS_MOVE_ID && isLiveCopyState(c.state))
    .map((c) => c.scriptRef);
}

/**
 * `reapScopeScriptCopies` past its claim: delete through every named script, the scope's store and its sign-in
 * records, then settle the ledger. A script that cannot delete the scope leaves its entries `stranded`
 * (`strandScopeScriptCopies`); one that keeps the records is left named by one `eligible` entry
 * (`reapSignInRecords`); every other live entry settles `done`.
 */
export async function drainScopeScriptCopies(
  input: ScopeCopyCleanup, tenantId: TenantId, scopeId: ScopeId,
  opts: {
    /** A team's reap by a person: a script that cannot delete the scope refuses it, and nothing is recorded stranded. */
    refuseUndeletable?: boolean;
    /** The scheduled team reap, which wipes a kept copy too: each one wiped is named in the admin log. */
    recordKeptWiped?: boolean;
    /** The scope's ledger, read by the caller under the reap's claim, which lets no move add to it. */
    copies?: readonly ScopeScriptCopy[];
  } = {},
): Promise<{ storageStranded: boolean }> {
  const copies = opts.copies ?? await listAllScopeScriptCopies(input.admin, input.actor, tenantId, scopeId);
  const current = await routeOf(input, tenantId, scopeId);
  // A stranded entry (#5537) is not asked again: its script predates the delete, and its row stays as it is. Nor is
  // the route when a stranded entry is all that names it (a reap tried again after it stranded there); a live entry
  // naming the same script (it was used again since) is asked like any other.
  const refs = new Set(copies.filter((c) => isLiveCopyState(c.state)).map((c) => c.scriptRef));
  const stranded = new Set<string>();
  // The route already stranded is still what holds the scope's storage, so this reap says so too: the try that
  // stranded it may have failed later, and its answer never reached the caller.
  if (current && strandedOnly(copies, current)) stranded.add(current);
  else if (current) refs.add(current);
  const recordsLeft = new Set<string>();
  for (const ref of refs) {
    const client = await input.resolveRef(ref, { tenantId, id: scopeId });
    if (!client) throw new Error(`copy script '${ref}' cannot be reached for reap`);
    // The routed script holds the app itself, not a copy kept beside it.
    const kept = opts.recordKeptWiped && ref !== current ? copies.filter((c) => c.scriptRef === ref && c.state === 'kept') : [];
    // Read for the row before the wipe takes it. A script that cannot say leaves the time blank, not the copy.
    const mark = kept.length ? await client.keptCopy?.(scopeId).catch(() => null) : null;
    try {
      await client.deleteScope({ tenantId, scopeId });
    } catch (e) {
      if (opts.refuseUndeletable || !(e instanceof ControlPlaneError && e.status === 501)) throw e;
      await recordStrandedStorage(input.admin, input.actor, tenantId, scopeId, `'${ref}'`);
      await strandScopeScriptCopies(input, tenantId, scopeId, ref, copies);
      stranded.add(ref);
    }
    // Named before the clear below, which may settle the kept entries: a retry finds them only until then.
    if (kept.length && !stranded.has(ref)) {
      await input.admin.recordKeptCopyResolution(input.actor, tenantId, scopeId, {
        action: 'discard', script: ref, liveScript: null, keptAt: mark?.keptAt ?? '',
        revisionBefore: mark?.revision ?? kept[0]!.revision, revisionAfter: null,
      });
    }
    if (!stranded.has(ref) && !(await reapSignInRecords(input, tenantId, scopeId, client, ref, copies))) recordsLeft.add(ref);
    if (kept.length && !stranded.has(ref)) {
      // Settled here, so a try that fails later in this scope does not name the copy again.
      for (const copy of kept) await input.admin.settleScopeScriptCopy(input.actor, tenantId, scopeId, ref, copy.moveId, 'done');
    }
  }
  for (const copy of copies) {
    if (isLiveCopyState(copy.state) && !stranded.has(copy.scriptRef) && !recordsLeft.has(copy.scriptRef)) {
      await input.admin.settleScopeScriptCopy(input.actor, tenantId, scopeId, copy.scriptRef, copy.moveId, 'done');
    }
  }
  return { storageStranded: stranded.size > 0 };
}

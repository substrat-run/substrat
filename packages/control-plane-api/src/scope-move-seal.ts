import type { PlatformActorId, Scope, ScopeId } from '@substrat-run/contracts';
import { ControlPlaneError } from '@substrat-run/control-plane-client';
import { isPrimaryScope, moveMarkOf, ulidTime, MOVE_FLIP_MS, MOVE_SEAL_MS, type HostAdmin, type LoadMarker, type MoveUnheld } from '@substrat-run/kernel';
import { storeCarriedAwayTo, CLASS_MOVE_MARK_PREFIX, listAllScopeScriptCopies, retryScopeScriptCopy } from './scope-copy-cleanup.js';
import { storeHoldsData } from './scope-held.js';
import type { VerticalClient } from './vertical-client.js';

/**
 * The last steps of a move of a scope between two scripts (`moveOntoServing`, `bindAfterCarry`): the scope is served
 * from a copy that holds what its source confirmed, and that is this move's own. The target is held to the stamp the
 * move's load left there, so no other move loads or empties it. The source is sealed in the step that reads it for the last time
 * (`MoveSealCall`), the directory changes the route within `flipMs` of that or not at all, and the source is then left
 * sealed for good. A move that ends before its route changed lets both go; one that died says nothing, and each
 * store's own clock lets it go after `sealMs`. The target takes no call of the app from its load until it is opened, once
 * the route names it (`MoveAwaits`): no clock opens it. Which of the two a store is told follows the route, read once no bind of
 * the move can land (`endMove`), and never the bind's answer alone.
 */
export interface MoveSealTimes {
  sealMs: number;
  flipMs: number;
}
export const MOVE_SEAL_TIMES: MoveSealTimes = { sealMs: MOVE_SEAL_MS, flipMs: MOVE_FLIP_MS };

/** A move's copy: its two stores, and what each held when the move read or loaded it. */
export interface MoveCopy {
  scopeId: ScopeId;
  moveId: string;
  source: VerticalClient;
  dest: VerticalClient;
  /** The source's marker, read with the export. */
  sourceMarker: LoadMarker;
  /** The stamp the move's load left in the target. */
  restoredStamp: string;
  /** The target has been shut since that load, and is opened once it is served. */
  shut?: true | undefined;
}

/** Sealed: the route may change until `notAfter`. Or why it may not, with nothing left sealed. */
export type MoveSealed =
  | ({ notAfter: string } & MoveUnheld)
  | { refused: 'source-changed' | 'not-own-copy' | 'busy' };

type Retry = <T>(fn: () => Promise<T>) => Promise<T>;

/**
 * A move that stopped for a reason of its own: nothing was routed or bound and the scope is served as it was. A class
 * of its own so a promote's adoption names the install it left, with `why`, and goes on (`adoptAndRebindOwnedScopes`).
 */
export class InstallLeft extends ControlPlaneError {
  constructor(status: number, message: string, readonly why: string, detail?: { code: 'precondition_failed'; cause: unknown }) {
    super(status, message, undefined, detail);
  }
}

/** The move outlasted its lease, in the words `e` refused it with. */
export const leaseLapsed = (e: Error): InstallLeft => new InstallLeft(
  412, e.message,
  'its move took longer than a move may, so it is served as it was; promote this version again',
  { code: 'precondition_failed', cause: e },
);

/** `holder`'s own word, or `unfenced` for one that has no such route. */
const sealIn = async (holder: VerticalClient, scopeId: ScopeId, call: Parameters<VerticalClient['moveSeal']>[1]) =>
  typeof holder.moveSeal === 'function' ? holder.moveSeal(scopeId, call) : 'unfenced' as const;

/** Take a move to where its route may change. Whatever it throws, or answers but `notAfter`, leaves nothing sealed for longer than `sealMs`. */
export async function sealMove(move: MoveCopy, times: MoveSealTimes, retry: Retry): Promise<MoveSealed> {
  const { scopeId, moveId } = move;
  // Read before the first call, so the route's time runs out before the seal's does.
  const notAfter = new Date(Date.now() + times.flipMs).toISOString();
  try {
    // The target first, so the source is sealed for as short a time as can be.
    const held = await retry(() => sealIn(move.dest, scopeId, { act: 'hold', moveId, ms: times.sealMs, expect: { loadStamp: move.restoredStamp } }));
    const targetNotHeld = held === 'unfenced' ? { targetNotHeld: true as const } : {};
    if (held === 'unfenced') {
      const at = await retry(() => move.dest.loadMarker(scopeId));
      if (at !== 'unfenced' && at.loadStamp !== move.restoredStamp) return await unsealed(move, 'not-own-copy', retry);
    } else if ('refused' in held) return await unsealed(move, held.refused === 'busy' ? 'busy' : 'not-own-copy', retry);
    const sealed = await retry(() => sealIn(move.source, scopeId, { act: 'seal', moveId, ms: times.sealMs, expect: move.sourceMarker }));
    if (sealed === 'unfenced') {
      const at = await retry(() => move.source.loadMarker(scopeId));
      if (at !== 'unfenced' && (at.loadStamp !== move.sourceMarker.loadStamp || at.revision !== move.sourceMarker.revision)) {
        return await unsealed(move, 'source-changed', retry);
      }
      return { notAfter, sourceNotSealed: true, ...targetNotHeld };
    }
    if ('refused' in sealed) return await unsealed(move, sealed.refused === 'busy' ? 'busy' : 'source-changed', retry);
    return { notAfter, ...targetNotHeld };
  } catch (e) {
    await unsealMove(move, retry);
    throw e;
  }
}

const unsealed = async (move: MoveCopy, refused: Extract<MoveSealed, { refused: unknown }>['refused'], retry: Retry): Promise<MoveSealed> => {
  await unsealMove(move, retry);
  return { refused };
};

/**
 * Let a move's stores go. Only for a move whose route can no longer change (`endMove`), or whose bind was never sent.
 * Best effort: a store that did not hear it lets itself go.
 */
export async function unsealMove({ scopeId, moveId, source, dest }: MoveCopy, retry: Retry): Promise<void> {
  await Promise.allSettled([source, dest].map((holder) => retry(() => sealIn(holder, scopeId, { act: 'release', moveId }))));
}

/**
 * The route has changed: the source takes no write again, and the target, served now, is opened and loads like any store.
 * A source that could not be told holds still for the time it was given and no longer, so its failure is `told`. A target
 * that could not be opened is asked again by whoever looks at the store the scope is served from (`openServedStore`).
 */
export async function leaveMovedSource(
  { scopeId, moveId, source, dest, shut }: MoveCopy, retry: Retry, told: (e: unknown) => Promise<void> | void,
): Promise<void> {
  const [left] = await Promise.allSettled([
    retry(() => sealIn(source, scopeId, { act: 'leave', moveId })), retry(() => sealIn(dest, scopeId, { act: shut ? 'open' : 'release', moveId })),
  ]);
  if (left.status === 'rejected') await told(left.reason);
}

/** How long past `notAfter` a bind that gave no answer is given to have ended, for clocks that differ. */
const UNANSWERED_MARGIN_MS = 500;

/**
 * Wait until a bind that was sent and gave no answer can no longer land: the write that changes a route judges
 * `notAfter` by its own clock, whether or not its stores could be held.
 */
export async function outlastBind(sealed: { notAfter?: string }): Promise<void> {
  if (!sealed.notAfter) return;
  const ms = Date.parse(sealed.notAfter) + UNANSWERED_MARGIN_MS - Date.now();
  if (ms > 0) await new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Tell a move's stores how it ended, once no bind of it can land any more. The route is what says: a source the scope
 * is still routed to takes writes again, one it is routed away from is left. Where the route cannot be read neither is
 * told, and each store's own clock lets it go. Routed to neither, it was moved on by another: this move's copy is served
 * to nobody, and stays shut.
 */
export async function endMove(
  move: MoveCopy, { from, to }: { from: string | null; to: string }, route: () => Promise<string | null>, retry: Retry, told: (e: unknown) => Promise<void> | void,
): Promise<void> {
  let now: string | null;
  try {
    now = await route();
  } catch {
    return;
  }
  if (now === null || now === from) await unsealMove(move, retry);
  else await leaveMovedSource(now === to ? move : { ...move, shut: undefined }, retry, told);
}

/** Whether a store can stay shut from a move's load until it is served: one that can says what it awaits, if only that it awaits nothing. */
export const keepsShut = (at: LoadMarker | 'unfenced' | undefined): boolean => at !== undefined && at !== 'unfenced' && at.awaits !== undefined;

/** An install goes to no script that would serve its copy before the route names it. A preview or a fork is a copy, and goes there as before. */
function refuseUnlessShut(scope: Scope, script: string, at: LoadMarker | 'unfenced' | undefined): void {
  if (keepsShut(at) || !isPrimaryScope(scope)) return;
  throw new InstallLeft(
    409,
    `The version in '${script}' was released with an older kernel, and no app can be moved to such a version any more. Nothing was changed: ` +
      'the app runs where it did, with all its data. Release it again with a current kernel, and move it then',
    'the version it goes to was released with an older kernel, and no app can be moved to such a version any more, so it is served as it was; ' +
      'release the app again with a current kernel, and promote that version',
  );
}

/** How long after it began a move of a copy is taken to be at work still. Nothing rests on it: a move that is ended changes nothing. */
const AT_WORK_MS = 5 * 60_000;

/**
 * End the move a store awaits, which is not one of this request's own, before this move loads over it: its entries, and
 * then its mark, without which its bind changes nothing. So it has landed by then or never does. The caller reads the route
 * after that, and stops if it is not where it began.
 */
async function endAwaited(
  input: { admin: HostAdmin; actor: PlatformActorId; retry: Retry }, scope: Scope, script: string, moveId: string,
): Promise<void> {
  const { admin, actor } = input;
  const entries = (await listAllScopeScriptCopies(admin, actor, scope.tenantId, scope.id)).filter((c) => c.moveId === moveId);
  const target = entries.find((c) => c.role === 'destination' && c.scriptRef === script);
  const source = entries.find((c) => c.role === 'source');
  const open = entries.length > 0 && entries.every((c) => c.state === 'pending' && c.leaseUntil !== null && Date.parse(c.leaseUntil) > Date.now());
  // An install's second move is refused by the ledger as it begins (`unlessMoving`).
  if (open && isPrimaryScope(scope)) return;
  // A copy's is not, so a push made again goes on over one that died. One that may still be at work is let finish.
  const atWork = open && Date.now() < ulidTime(moveId) + AT_WORK_MS;
  const landed = target?.state === 'done' && (source?.state !== 'done' || source.loadStamp !== null);
  if (atWork || landed) {
    throw new InstallLeft(
      409,
      `another move of scope ${scope.id} to '${script}' has not ended yet, so nothing was loaded there and nothing was moved or bound. Try again in a few minutes`,
      'another move of it had not ended yet, so it is served as it was; promote this version again in a few minutes',
    );
  }
  for (const c of entries) if (c.state === 'pending') await admin.settleScopeScriptCopy(actor, c.tenantId, c.scopeId, c.scriptRef, c.moveId, 'retained', undefined, { ifPending: true });
  await input.retry(async () => admin.releaseScopeSettings?.(actor, scope.tenantId, scope.id, moveMarkOf(moveId)));
}

/** A move without its data binds the scope to what is there: not to a store that is shut for another move's load. */
export async function refuseAwaited(scope: Scope, script: string, holder: VerticalClient, retry: Retry): Promise<void> {
  const at = await retry(() => holder.loadMarker(scope.id));
  if (at === 'unfenced' || !at.awaits) return;
  throw new ControlPlaneError(
    409,
    `'${script}' holds the copy of scope ${scope.id} that another move took there and did not finish, so nothing was moved or bound. Move the scope there with its data`,
  );
}

/**
 * Whether a scope, an install or a copy, was ever on `script`, or a move of it was given to load there: what is there, or was wiped, is a copy
 * of its data, so it is not set up there as if it had none. A source that is `done` without a marker is of a move the app did not leave by.
 * One that is `retained` without one may be so too, and is counted: the app was there when that move began.
 */
export async function hasBeenOn(admin: HostAdmin, actor: PlatformActorId, scope: Scope, script: string): Promise<boolean> {
  return (await listAllScopeScriptCopies(admin, actor, scope.tenantId, scope.id)).some((c) =>
    c.scriptRef === script && (c.role === 'destination' ? c.loadStamp !== null : c.role === 'source' && (c.state !== 'done' || c.loadStamp !== null)));
}

/**
 * Refuse to move a scope, an install or a copy, without its data onto a script it was on, or that a move of it was given to load (`hasBeenOn`):
 * what is there is a copy of its data, in whatever state moves and clean-ups have brought it. A move with the data loads
 * over it and is fenced on what it finds, so it is not held to this. The move without data writes an entry of its
 * own that names no load, so one that failed can be made again. This stays whichever way an install may be moved.
 *
 * Not to be loosened: the clean-up of an old copy relies on it.
 */
export async function refuseOntoEarlierLoad(
  { admin, actor }: { admin: HostAdmin; actor: PlatformActorId }, scope: Scope, script: string,
): Promise<void> {
  if (!(await hasBeenOn(admin, actor, scope, script))) return;
  throw new ControlPlaneError(
    409,
    `This app has been on '${script}', or a move took its data there, so it cannot be moved there without its data. Nothing was moved. ` +
      'Move it there with its data instead: send this again without `abandonData`. Or move it to an app it has never been on',
  );
}

/**
 * A move onto a script the scope was moved off before loads over the copy left there, so that copy has to be what the
 * earlier move read. One that was written to since is kept for staff, as its clean-up keeps it, and the move refused.
 *
 * Only a write on top of what was read counts: a store another load replaced since holds that load, which the load of
 * this move is fenced on.
 *
 * Answers what the copy holds where it is the one left there, so the load is fenced on that and not on a later reading.
 */
async function refuseOverChangedCopy(
  input: { admin: HostAdmin; actor: PlatformActorId }, scope: Scope, script: string, holder: VerticalClient,
): Promise<LoadMarker | undefined> {
  const { admin, actor } = input;
  const left = (await listAllScopeScriptCopies(admin, actor, scope.tenantId, scope.id))
    // A source with its marker is one whose move landed: a move that did not settles its source without one.
    .filter((c) => c.scriptRef === script && c.role === 'source' && c.loadStamp !== null)
    .reduce<Awaited<ReturnType<typeof listAllScopeScriptCopies>>[number] | undefined>((a, b) => (a && a.moveId > b.moveId ? a : b), undefined);
  if (!left || (left.state !== 'eligible' && left.state !== 'retained')) return undefined;
  const at = await holder.loadMarker(scope.id);
  if (at === 'unfenced' || at.loadStamp !== left.loadStamp) return undefined;
  if (at.revision === left.revision) return at;
  if (left.state === 'retained') {
    await admin.settleScopeScriptCopy(actor, left.tenantId, left.scopeId, left.scriptRef, left.moveId, 'eligible',
      { loadStamp: left.loadStamp, revision: left.revision });
  }
  const kept = await retryScopeScriptCopy({ admin, actor, resolveRef: async () => holder }, { ...left, state: 'eligible' });
  if (kept === 'done') return undefined;
  throw new InstallLeft(
    409,
    `the copy of scope ${scope.id} in '${script}' changed after the scope was moved off it, so nothing was loaded over it ` +
      `and nothing was moved or bound. GET /tenants/${scope.tenantId}/scopes/${scope.id}/copies names it, and POST ` +
      `…/kept-copy/resolve settles it${kept === 'skipped' ? ', once it is marked as kept, which takes some minutes' : ''}; then move the scope again`,
    `the copy an earlier move left in '${script}' changed since, so it is kept for staff and the app is served as it was; ` +
      'promote this version again once staff has settled that copy',
  );
}

const NO_MOVE_LEFT = 'that no move on record left there';
const LEFT_WITHOUT_ITS_DATA = 'that the scope left there when it was moved without its data';

/** The target of a move holds data of the scope that no move on record took along or loaded. Staff have a row of it, so no caller files another. */
export class TargetHoldsData extends InstallLeft {
  constructor(readonly scopeId: ScopeId, script: string, whose: string = NO_MOVE_LEFT) {
    super(
      409,
      `'${script}' holds data of scope ${scopeId} ${whose}, so nothing was loaded over it and nothing was ` +
        'moved or bound. Which of the two is right is for platform staff to say: both are as they were. Write to us, and send this again once it is settled',
      `the script it goes to holds data of it ${whose}, so nothing was loaded over it and the app is served as it ` +
        'was; platform staff have to look at both first',
    );
  }
}

/** An install with no script on record that was not adopted: its rows are elsewhere or a script never can say (409), or one could not say now (503). Nothing was written. */
export class DataNotWhereServed extends InstallLeft {
  constructor(status: 409 | 503, readonly scopeId: ScopeId, message: string, why: string) {
    super(status, message, why);
  }
}

/**
 * Whether the ledger accounts for what a script holds of a scope, `at` being its marker: the copy a move that landed
 * left there, or the one a move that did not loaded. By the stamp of the load where both name one: a move whose load
 * never landed names a stamp the store does not hold. An entry of no move (a backfill's) names the script while it is open.
 */
export const accountedFor = (copies: Awaited<ReturnType<typeof listAllScopeScriptCopies>>, script: string, at: LoadMarker | 'unfenced'): boolean =>
  copies.some((c) => {
    if (c.scriptRef !== script || c.state === 'stranded') return false;
    const other = copies.find((o) => o.moveId === c.moveId && o.role !== null && o.role !== c.role);
    if (c.role === 'destination') {
      // It loaded nothing, or names no script it came from.
      if (c.loadStamp === null || other === undefined) return false;
      // A `done` target was served since, unless the same move copied again: then its source is `done` with no marker.
      if (c.state === 'done' && !(other.state === 'done' && other.loadStamp === null)) return false;
    } else {
      if (c.state === 'done') return false; // the copy it named is gone
      // A source with no marker was left by its move only where that move's target is `done`: otherwise the scope stayed.
      // And its data went along only where that target names a load (`leftWithoutData`).
      if (c.loadStamp === null) return c.role === null || (other?.state === 'done' && other.loadStamp !== null);
    }
    return at !== 'unfenced' && c.loadStamp === at.loadStamp;
  });

/**
 * Whether what a script holds of a scope, `at` being its marker, is what an install that had not come up left there when it
 * was moved on without its data: that move's target is `done` and names no load. A move that names no target is not one: it
 * may have taken an install that was in use. Not once the scope came back: a later move that took it from the script says
 * so, and so does the load the store holds.
 */
export function leftWithoutData(copies: Awaited<ReturnType<typeof listAllScopeScriptCopies>>, script: string, at: LoadMarker | 'unfenced'): boolean {
  const here = copies.filter((c) => c.scriptRef === script);
  return here.some((left) =>
    left.role === 'source' && left.state !== 'done' && left.loadStamp === null
    && copies.some((to) => to.moveId === left.moveId && to.role === 'destination' && to.state === 'done' && to.loadStamp === null)
    && !here.some((c) => c.moveId > left.moveId && (c.role === 'source'
      ? c.state !== 'done' || c.loadStamp !== null || c.revision !== null
      : c.loadStamp !== null && at !== 'unfenced' && c.loadStamp === at.loadStamp)));
}

/** Once for a scope and a script, whatever is tried again. The refusal stands without it. */
async function tellStaffOfHeldTarget({ admin, actor }: { admin: HostAdmin; actor: PlatformActorId }, scope: Scope, script: string, whose: string): Promise<void> {
  const row = { operation: 'scope.move', scopeId: scope.id, reference: script };
  const stage = 'target-holds-data';
  try {
    if ((await admin.listOpsFailures(actor, { ...row, limit: 100 })).some((f) => f.stage === stage)) return;
    await admin.recordOpsFailure({
      ...row, actor, stage, tenantId: null, status: 409, code: 'conflict',
      message: `scope ${scope.id} was to be moved onto '${script}', which holds data of it ${whose}. Nothing was moved, and no move ` +
        'loads over it until someone has looked at both. GET ' + `/tenants/${scope.tenantId}/scopes/${scope.id}/kept-copy?script=<it> shows both, ` +
        'and POST …/kept-copy/resolve lets the copy there go',
    });
  } catch (err) {
    console.error('move: a target holds data no move accounts for, and staff could not be told; the next try tells them', { scopeId: scope.id, script, err });
  }
}

/**
 * A script whose own record says a facet holds the scope, and which answers from the scope's object: the version it runs has
 * no supervisor class. The record outlives every load (scope-facets.md §6), so the scope is loaded there only by a
 * version that follows it. A script that serves both classes sends this read on to the facet and answers no such mark,
 * except while a rollback is between its seal and its route. One that predates the read (404, 501) holds no record.
 */
export async function heldInFacet(holder: VerticalClient, scopeId: ScopeId, retry: Retry): Promise<boolean> {
  try {
    return (await retry(() => storeCarriedAwayTo(holder, scopeId)))?.startsWith(CLASS_MOVE_MARK_PREFIX) ?? false;
  } catch (e) {
    if (e instanceof ControlPlaneError && (e.status === 404 || e.status === 501)) return false;
    throw e;
  }
}

/** {@link heldInFacet}, asked by a move: refused where it is so, and where the script cannot say. */
async function refuseHeldInFacet(scope: Scope, script: string, holder: VerticalClient, retry: Retry): Promise<void> {
  let held: boolean;
  try {
    held = await heldInFacet(holder, scope.id, retry);
  } catch (e) {
    throw new InstallLeft(
      409,
      `'${script}' could not say whether a facet holds scope ${scope.id} there (${e instanceof Error ? e.message : String(e)}), so nothing was loaded ` +
        'there and nothing was moved or bound. Send this again',
      'the script it goes to could not say whether a facet holds it there, so it is served as it was; promote this version again',
    );
  }
  if (!held) return;
  throw new InstallLeft(
    409,
    `'${script}' keeps scope ${scope.id} in a facet, and the version it runs does not serve it from there, so nothing was loaded there and nothing ` +
      'was moved or bound. Serve a version with the supervisor class (SupervisedScopeDO) on that script, or let a move of the scope between ' +
      'its two classes there end, then move the scope again',
    'the script it goes to keeps it in a facet, and the version there has no supervisor class (SupervisedScopeDO), so it is served as it was; ' +
      'promote a version that has the class',
  );
}

/**
 * Asked by every move that loads a scope into a script, before it writes anything. The load replaces what the script
 * holds of the scope, so that has to be nothing, or a copy the ledger accounts for, as the move that left it read it
 * (`refuseOverChangedCopy`). Anything else is refused and left as it is, and so is a script that cannot say.
 *
 * Answers the marker of what was judged, for the first load to be fenced on: a write that comes after it refuses that load.
 * `undefined` where the script keeps no marker.
 */
export async function judgeMoveTarget(
  input: {
    admin: HostAdmin; actor: PlatformActorId; retry: Retry;
    /** The earlier moves of this request, whose copy this one replaces. */
    own?: readonly string[];
  }, scope: Scope, script: string, holder: VerticalClient,
): Promise<LoadMarker | undefined> {
  const { admin, actor, retry } = input;
  await refuseHeldInFacet(scope, script, holder, retry);
  const left = await refuseOverChangedCopy(input, scope, script, holder);
  if (left) {
    refuseUnlessShut(scope, script, left);
    return left;
  }
  let at: LoadMarker | 'unfenced';
  let filled: boolean;
  let whose = NO_MOVE_LEFT;
  try {
    // Before the tables, so that a write between the two refuses the load.
    at = await retry(() => holder.loadMarker(scope.id));
    const copies = await listAllScopeScriptCopies(admin, actor, scope.tenantId, scope.id);
    filled = !accountedFor(copies, script, at) && await storeHoldsData(holder, scope.id, retry);
    if (filled && leftWithoutData(copies, script, at)) whose = LEFT_WITHOUT_ITS_DATA;
  } catch (e) {
    throw new InstallLeft(
      409,
      `'${script}' could not say whether it holds data of scope ${scope.id} (${e instanceof Error ? e.message : String(e)}), so nothing was loaded ` +
        'there and nothing was moved or bound. Send this again',
      'the script it goes to could not say whether it holds data of it, so it is served as it was; promote this version again',
    );
  }
  refuseUnlessShut(scope, script, at);
  if (at !== 'unfenced' && at.awaits && !input.own?.includes(at.awaits)) await endAwaited(input, scope, script, at.awaits);
  if (filled) {
    // A move that landed since this one read the scope: what is there is what it serves now.
    const now = await admin.getScopeRecord(actor, scope.tenantId, scope.id);
    if (!now || (now.verticalVersionId ?? null) !== (scope.verticalVersionId ?? null) || (now.servingRef ?? null) !== (scope.servingRef ?? null)) {
      throw new InstallLeft(
        412,
        `scope ${scope.id} was re-pointed while its data was being copied to '${script}', so nothing was moved or bound. Reload the scope and retry`,
        'another move of it landed meanwhile, so this one left it as it is; promote this version again',
      );
    }
    await tellStaffOfHeldTarget(input, scope, script, whose);
    throw new TargetHoldsData(scope.id, script, whose);
  }
  return at === 'unfenced' ? undefined : at;
}

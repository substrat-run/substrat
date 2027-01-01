import type { PlatformActorId, Scope, ScopeId } from '@substrat-run/contracts';
import { ControlPlaneError } from '@substrat-run/control-plane-client';
import { isPrimaryScope, MOVE_FLIP_MS, MOVE_SEAL_MS, type HostAdmin, type LoadMarker, type MoveUnheld } from '@substrat-run/kernel';
import { listAllScopeScriptCopies, retryScopeScriptCopy } from './scope-copy-cleanup.js';
import { storeHoldsData } from './scope-held.js';
import type { VerticalClient } from './vertical-client.js';

/**
 * The last steps of a move of a scope between two scripts (`moveOntoServing`, `bindAfterCarry`): the scope is served
 * from a copy that holds what its source confirmed, and that is this move's own. The target is held to the stamp the
 * move's load left there, so no other move loads or empties it. The source is sealed in the step that reads it for the last time
 * (`MoveSealCall`), the directory changes the route within `flipMs` of that or not at all, and the source is then left
 * sealed for good. A move that ends before its route changed lets both go; one that died says nothing, and each
 * store's own clock lets it go after `sealMs`. Which of the two a store is told follows the route, read once no bind of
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
 * The route has changed: the source takes no write again, and the target, served now, loads like any store. A source
 * that could not be told holds still for the time it was given and no longer, so its failure is `told`.
 */
export async function leaveMovedSource(
  { scopeId, moveId, source, dest }: MoveCopy, retry: Retry, told: (e: unknown) => Promise<void> | void,
): Promise<void> {
  const [left] = await Promise.allSettled([
    retry(() => sealIn(source, scopeId, { act: 'leave', moveId })), retry(() => sealIn(dest, scopeId, { act: 'release', moveId })),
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
 * told, and each store's own clock lets it go.
 */
export async function endMove(
  move: MoveCopy, sourceRef: string | null, route: () => Promise<string | null>, retry: Retry, told: (e: unknown) => Promise<void> | void,
): Promise<void> {
  let now: string | null;
  try {
    now = await route();
  } catch {
    return;
  }
  if (now === null || now === sourceRef) await unsealMove(move, retry);
  else await leaveMovedSource(move, retry, told);
}

/**
 * For now an install is moved one way: never onto a script it has been served from. Remove this, its option
 * (`movesOneWay`), `refuseMoveBack`, the two lines that call it and the sentence in `apps/docs/guide/deploying.md` when a
 * way back by a move is released.
 */
export const MOVES_ONE_WAY = true;

/** Refuse to move an install onto a script it was served from before. A preview or a fork is a copy, and is not held to it. */
export async function refuseMoveBack({ admin, actor }: { admin: HostAdmin; actor: PlatformActorId }, scope: Scope, script: string): Promise<void> {
  if (!isPrimaryScope(scope)) return;
  const copies = await listAllScopeScriptCopies(admin, actor, scope.tenantId, scope.id);
  // The script a move that landed left: it names the marker it read there, or its target is `done` and it is not. A move
  // that did not land settles its source without a marker, and one that copied again settles both its ends `done`.
  const servedThere = copies.some((c) => c.scriptRef === script && c.role === 'source' && (c.loadStamp !== null
    || (c.state !== 'done' && copies.some((o) => o.moveId === c.moveId && o.role === 'destination' && o.state === 'done'))));
  if (!servedThere) return;
  throw new InstallLeft(
    409,
    'This app has already run where you asked to move it, and for now an app is moved one way at a time, never back. Nothing was changed: ' +
      'it runs where it did, with all its data. You can keep using it there. If you need to go back, write to us',
    'it has already run where this would move it, and for now an app is moved one way at a time, never back; it is served as it was. ' +
      'If it needs to go back, write to us',
  );
}

/**
 * Refuse to move an install without its data onto a script an earlier move of it was given to load, however that move
 * ended: what it loaded may be there, and may still be on its way or about to be emptied. A move with the data loads over
 * it and is fenced on what it finds, so it is not held to this. The move without data writes an entry of its own that
 * names no load, so one that failed can be made again. This stays whichever way an install may be moved.
 */
export async function refuseOntoEarlierLoad(
  { admin, actor }: { admin: HostAdmin; actor: PlatformActorId }, scope: Scope, script: string,
): Promise<void> {
  if (!isPrimaryScope(scope)) return;
  const copies = await listAllScopeScriptCopies(admin, actor, scope.tenantId, scope.id);
  if (!copies.some((c) => c.scriptRef === script && c.role === 'destination' && c.loadStamp !== null)) return;
  throw new ControlPlaneError(
    409,
    `An earlier move of this app took its data to '${script}', so it cannot be moved there without its data. Nothing was moved. ` +
      'Move it there with its data instead: send this again without `abandonData`',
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
      '…/kept-copy/resolve settles it; then move the scope again',
    `the copy an earlier move left in '${script}' changed since, so it is kept for staff and the app is served as it was; ` +
      'promote this version again once staff has settled that copy',
  );
}

/** The target of a move holds data of the scope that no move on record left there. Staff have a row of it, so no caller files another. */
export class TargetHoldsData extends InstallLeft {
  constructor(readonly scopeId: ScopeId, script: string) {
    super(
      409,
      `'${script}' holds data of scope ${scopeId} that no move on record left there, so nothing was loaded over it and nothing was ` +
        'moved or bound. Which of the two is right is for platform staff to say: both are as they were',
      `the script it goes to holds data of it that no move on record left there, so nothing was loaded over it and the app is served as it ` +
        'was; platform staff have to look at both first',
    );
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
      if (c.loadStamp === null) return c.role === null || other?.state === 'done';
    }
    return at !== 'unfenced' && c.loadStamp === at.loadStamp;
  });

/** Once for a scope and a script, whatever is tried again. The refusal stands without it. */
async function tellStaffOfHeldTarget({ admin, actor }: { admin: HostAdmin; actor: PlatformActorId }, scope: Scope, script: string): Promise<void> {
  const row = { operation: 'scope.move', scopeId: scope.id, reference: script };
  const stage = 'target-holds-data';
  try {
    if ((await admin.listOpsFailures(actor, { ...row, limit: 100 })).some((f) => f.stage === stage)) return;
    await admin.recordOpsFailure({
      ...row, actor, stage, tenantId: null, status: 409, code: 'conflict',
      message: `scope ${scope.id} was to be moved onto '${script}', which holds data of it that no move on record left there. Nothing was moved, and no move ` +
        'loads over it until someone has looked at both. GET ' + `/tenants/${scope.tenantId}/scopes/${scope.id}/kept-copy?script=<it> shows both, ` +
        'and POST …/kept-copy/resolve lets the copy there go',
    });
  } catch (err) {
    console.error('move: a target holds data no move accounts for, and staff could not be told; the next try tells them', { scopeId: scope.id, script, err });
  }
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
  input: { admin: HostAdmin; actor: PlatformActorId; retry: Retry; oneWay: boolean }, scope: Scope, script: string, holder: VerticalClient,
): Promise<LoadMarker | undefined> {
  const { admin, actor, retry } = input;
  if (input.oneWay) await refuseMoveBack(input, scope, script);
  const left = await refuseOverChangedCopy(input, scope, script, holder);
  if (left) return left;
  let at: LoadMarker | 'unfenced';
  let filled: boolean;
  try {
    // Before the tables, so that a write between the two refuses the load.
    at = await retry(() => holder.loadMarker(scope.id));
    filled = !accountedFor(await listAllScopeScriptCopies(admin, actor, scope.tenantId, scope.id), script, at)
      && await storeHoldsData(holder, scope.id, retry);
  } catch (e) {
    throw new InstallLeft(
      409,
      `'${script}' could not say whether it holds data of scope ${scope.id} (${e instanceof Error ? e.message : String(e)}), so nothing was loaded ` +
        'there and nothing was moved or bound. Send this again',
      'the script it goes to could not say whether it holds data of it, so it is served as it was; promote this version again',
    );
  }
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
    await tellStaffOfHeldTarget(input, scope, script);
    throw new TargetHoldsData(scope.id, script);
  }
  return at === 'unfenced' ? undefined : at;
}

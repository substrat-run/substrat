import type { PlatformActorId, Scope, ScopeId } from '@substrat-run/contracts';
import { ControlPlaneError } from '@substrat-run/control-plane-client';
import { MOVE_FLIP_MS, MOVE_SEAL_MS, type HostAdmin, type LoadMarker } from '@substrat-run/kernel';
import { listAllScopeScriptCopies, retryScopeScriptCopy } from './scope-copy-cleanup.js';
import type { VerticalClient } from './vertical-client.js';

/**
 * The last steps of a move of a scope between two scripts (`moveOntoServing`, `bindAfterCarry`): the scope is served
 * from a copy that holds what its source confirmed, and that is this move's own. The target is held to the stamp the
 * move's load left there, so no other move loads or empties it. The source is sealed in the step that reads it for the last time
 * (`MoveSealCall`), the directory changes the route within `flipMs` of that or not at all, and the source is then left
 * sealed for good. A move that ends before its route changed lets both go; one that died says nothing, and each
 * store's own clock lets it go after `sealMs`.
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
  | {
      notAfter: string;
      /** The source runs a deployment that cannot seal: it was read right before the route changes, and no more. */
      sourceNotSealed?: true;
    }
  | { refused: 'source-changed' | 'not-own-copy' | 'busy' };

type Retry = <T>(fn: () => Promise<T>) => Promise<T>;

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
    if (held === 'unfenced') {
      const at = await retry(() => move.dest.loadMarker(scopeId));
      if (at !== 'unfenced' && at.loadStamp !== move.restoredStamp) return await unsealed(move, 'not-own-copy');
    } else if ('refused' in held) return await unsealed(move, held.refused === 'busy' ? 'busy' : 'not-own-copy');
    const sealed = await retry(() => sealIn(move.source, scopeId, { act: 'seal', moveId, ms: times.sealMs, expect: move.sourceMarker }));
    if (sealed === 'unfenced') {
      if (!(await sourceAsRead(move, retry))) return await unsealed(move, 'source-changed');
      return { notAfter, sourceNotSealed: true };
    }
    if ('refused' in sealed) return await unsealed(move, sealed.refused === 'busy' ? 'busy' : 'source-changed');
    return { notAfter };
  } catch (e) {
    await unsealMove(move);
    throw e;
  }
}

/** Whether the source still holds what the move read. One that keeps no marker is taken to. */
export async function sourceAsRead(move: MoveCopy, retry: Retry): Promise<boolean> {
  const at = await retry(() => move.source.loadMarker(move.scopeId));
  return at === 'unfenced' || (at.loadStamp === move.sourceMarker.loadStamp && at.revision === move.sourceMarker.revision);
}

const unsealed = async (move: MoveCopy, refused: Extract<MoveSealed, { refused: unknown }>['refused']): Promise<MoveSealed> => {
  await unsealMove(move);
  return { refused };
};

/**
 * Let a move's stores go. Only for a move whose route can no longer change: its bind was never sent, or the ledger has
 * settled it. Best effort: a store that did not hear it lets itself go.
 */
export async function unsealMove({ scopeId, moveId, source, dest }: MoveCopy): Promise<void> {
  await Promise.allSettled([source, dest].map((holder) => sealIn(holder, scopeId, { act: 'release', moveId })));
}

/** The route has changed: the source takes no write again, and the target, served now, loads like any store. Best effort: until its clean-up, its seal stands for the time it was given. */
export async function leaveMovedSource({ scopeId, moveId, source, dest }: MoveCopy): Promise<void> {
  await Promise.allSettled([sealIn(source, scopeId, { act: 'leave', moveId }), sealIn(dest, scopeId, { act: 'release', moveId })]);
}

/**
 * A move onto a script the scope was moved off before loads over the copy left there, so that copy has to be what the
 * earlier move read. One that was written to since is kept for staff, as its clean-up keeps it, and the move refused.
 *
 * Only a write on top of what was read counts: a store another load replaced since holds that load, which the load of
 * this move is fenced on.
 */
export async function refuseOverChangedCopy(
  input: { admin: HostAdmin; actor: PlatformActorId }, scope: Scope, script: string, holder: VerticalClient,
): Promise<void> {
  const { admin, actor } = input;
  const left = (await listAllScopeScriptCopies(admin, actor, scope.tenantId, scope.id))
    // A source with its marker is one whose move landed: a move that did not settles its source without one.
    .filter((c) => c.scriptRef === script && c.role === 'source' && c.loadStamp !== null)
    .reduce<Awaited<ReturnType<typeof listAllScopeScriptCopies>>[number] | undefined>((a, b) => (a && a.moveId > b.moveId ? a : b), undefined);
  if (!left || (left.state !== 'eligible' && left.state !== 'retained')) return;
  const at = await holder.loadMarker(scope.id);
  if (at === 'unfenced' || at.loadStamp !== left.loadStamp || at.revision === left.revision) return;
  if (left.state === 'retained') {
    await admin.settleScopeScriptCopy(actor, left.tenantId, left.scopeId, left.scriptRef, left.moveId, 'eligible',
      { loadStamp: left.loadStamp, revision: left.revision });
  }
  const kept = await retryScopeScriptCopy({ admin, actor, resolveRef: async () => holder }, { ...left, state: 'eligible' });
  if (kept === 'done') return;
  throw new ControlPlaneError(
    409,
    `the copy of scope ${scope.id} in '${script}' changed after the scope was moved off it, so nothing was loaded over it ` +
      `and nothing was moved or bound. GET /tenants/${scope.tenantId}/scopes/${scope.id}/copies names it, and POST ` +
      '…/kept-copy/resolve settles it; then move the scope again',
  );
}

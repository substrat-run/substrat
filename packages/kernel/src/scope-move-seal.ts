import type { LoadMarker } from './carried-copy.js';

/**
 * A move of a scope between two scripts holds both stores still while its route changes: the source takes no write,
 * and the target no other load. One record in each store, named by the move, that ends by the store's own clock.
 *
 * The rules, judged in the store in one step with the write (`judgeMoveSeal`):
 * - `seal` (the source) and `hold` (the target) are taken only while the store holds what the move read or loaded, and
 *   while no other move has one there. That comparison is the move's last read of its source.
 * - Both end `ms` later without anyone's help, so a move that died leaves the app writable. The directory refuses the
 *   route change well before that (`MOVE_FLIP_MS`), so it never changes over a store that was let go.
 * - `release` ends the move's own early: a move that will not land.
 * - `leave` makes the source's stand for good: the route has changed. Nothing but a load, the tombstone, a kept
 *   copy's resolution or `open` ends it, so a release that arrives late does not. Since when the store is served to
 *   nobody is in its marker (`LoadMarker.shutSince`), and a load or a wipe of a store left does not start that anew.
 * - `open` ends one that was left, in a store the scope is routed to again without a load. Asked with no move, it
 *   answers which move left it (`left`) and changes nothing; the caller reads the route after that, and names the move.
 *
 * A store a move has loaded is not served until the route has changed. It says so itself (`MoveAwaits`), beside the
 * seal, and is shut meanwhile: no call of the app, no schedule. Only `open` by that move's name ends it, or another load:
 * neither the clock nor a `release` does.
 */
export type MoveSealCall =
  | { act: 'seal'; moveId: string; ms: number; expect: LoadMarker }
  | { act: 'hold'; moveId: string; ms: number; expect: { loadStamp: string | null } }
  | { act: 'release'; moveId: string }
  | { act: 'leave'; moveId: string }
  | { act: 'open'; moveId: string | null };

/** `changed`: the store does not hold what the move said, or holds no seal of that move. `busy`: another move has it. `left`: `open`'s, the move that left the store or the one it awaits. */
export type MoveSealAnswer = { done: true } | { refused: 'changed' | 'busy'; left?: string };

/** What a store keeps of the move it is held still for. */
export interface MoveSeal {
  moveId: string;
  side: 'source' | 'target';
  /** The store's load stamp when it was taken: a store loaded since is not the one this holds. */
  loadStamp: string | null;
  /** Until when, in epoch ms of the store's own clock. */
  until: number;
  /** The route has changed: a source that takes no write again. */
  left?: true;
}

/** What a store keeps from a move's load until it is served: written in the load's own transaction, and ended by `open`, a wipe or another load. */
export interface MoveAwaits {
  moveId: string;
  /** The load's stamp: a store loaded since awaits nothing of this move. */
  loadStamp: string;
  /** How often the store has asked to be opened, for how long it waits before it asks again. */
  asked?: number;
}

/**
 * What a move goes on without, for its answer and its row in the admin log: the ends that were read and not held,
 * each in a deployment that predates the seal, and the classes it left.
 */
export interface MoveUnheld {
  /** The deployment the scope left: it was read right before the route changed. */
  sourceNotSealed?: true;
  /** The deployment the scope went to: its load stamp was read right before the route changed. */
  targetNotHeld?: true;
  /**
   * No answer said that the scope's parent and children were looked at in the step that changed the route (K-64): that
   * step ran in a store from before the rule, or its answer was lost. The move stands.
   */
  familyNotJudged?: true;
  /**
   * Durable Object classes the script it left was given by an earlier version, and the version the scope ran no
   * longer declares: what they hold stays on that script. `classes` is null where no record says which there are.
   * `vertical` is the app they are of, whose publisher the names are for.
   */
  classesLeft?: { vertical: string; script: string; classes: string[] | null };
}
export const moveUnheldOf = (moved: MoveUnheld | undefined): MoveUnheld => ({
  ...(moved?.sourceNotSealed ? { sourceNotSealed: true } : {}), ...(moved?.targetNotHeld ? { targetNotHeld: true } : {}),
  ...(moved?.familyNotJudged ? { familyNotJudged: true } : {}),
  ...(moved?.classesLeft ? { classesLeft: moved.classesLeft } : {}),
});

/** How long a store is held for a move that says nothing more. */
export const MOVE_SEAL_MS = 60_000;
/** How long after a move began to seal its route may still change. The rest of `MOVE_SEAL_MS` is for clocks that differ. */
export const MOVE_FLIP_MS = 30_000;
/** The longest a store may be asked to hold. */
export const MOVE_SEAL_MAX_MS = 5 * 60_000;

/** The seal, while it holds. */
export const moveSealInForce = (seal: MoveSeal | null, nowMs: number): MoveSeal | null =>
  seal !== null && (seal.left === true || nowMs < seal.until) ? seal : null;

/** What `call` leaves the store with, given what it has: the record to keep (null: none), or the refusal. `opened`: the store awaits its move no longer. */
export function judgeMoveSeal(
  held: MoveSeal | null, store: LoadMarker, call: MoveSealCall, nowMs: number,
): { seal: MoveSeal | null; opened?: true } | Extract<MoveSealAnswer, { refused: unknown }> {
  if (call.act === 'release') {
    return held?.moveId === call.moveId && held.left !== true ? { seal: null } : { refused: 'changed' };
  }
  if (call.act === 'leave') {
    return held?.moveId === call.moveId && held.side === 'source' ? { seal: { ...held, left: true } } : { refused: 'changed' };
  }
  const awaits = store.awaits ?? null;
  if (call.act === 'open') {
    // The move's own hold ends with it, as its `release` would have ended it. Another move's stays.
    if (awaits !== null && awaits === call.moveId) return { seal: held?.moveId === call.moveId ? null : held, opened: true };
    if (awaits !== null) return { refused: 'changed', left: awaits };
    if (held?.left !== true) return { refused: 'changed' };
    return held.moveId === call.moveId ? { seal: null } : { refused: 'changed', left: held.moveId };
  }
  const inForce = moveSealInForce(held, nowMs);
  if (inForce?.left) return { refused: 'changed' };
  if (inForce && inForce.moveId !== call.moveId) return { refused: 'busy' };
  // A store nobody is served from is no move's source: letting that move go would open it without the route's word.
  if (call.act === 'seal' && awaits !== null) return { refused: 'changed' };
  if (store.loadStamp !== call.expect.loadStamp) return { refused: 'changed' };
  if (call.act === 'seal' && store.revision !== call.expect.revision) return { refused: 'changed' };
  return { seal: { moveId: call.moveId, side: call.act === 'seal' ? 'source' : 'target', loadStamp: store.loadStamp, until: nowMs + call.ms } };
}

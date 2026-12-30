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
 * - `leave` makes the source's stand for good: the route has changed. Nothing but a load, the tombstone or a kept
 *   copy's resolution ends it, so a release that arrives late does not.
 */
export type MoveSealCall =
  | { act: 'seal'; moveId: string; ms: number; expect: LoadMarker }
  | { act: 'hold'; moveId: string; ms: number; expect: { loadStamp: string | null } }
  | { act: 'release'; moveId: string }
  | { act: 'leave'; moveId: string };

/** `changed`: the store does not hold what the move said, or holds no seal of that move. `busy`: another move has it. */
export type MoveSealAnswer = { done: true } | { refused: 'changed' | 'busy' };

/** What a store keeps of the move it is held still for. */
export interface MoveSeal {
  moveId: string;
  side: 'source' | 'target';
  /** Until when, in epoch ms of the store's own clock. */
  until: number;
  /** The route has changed: a source that takes no write again. */
  left?: true;
}

/** How long a store is held for a move that says nothing more. */
export const MOVE_SEAL_MS = 60_000;
/** How long after a move began to seal its route may still change. The rest of `MOVE_SEAL_MS` is for clocks that differ. */
export const MOVE_FLIP_MS = 30_000;
/** The longest a store may be asked to hold. */
export const MOVE_SEAL_MAX_MS = 5 * 60_000;

/** The seal, while it holds. */
export const moveSealInForce = (seal: MoveSeal | null, nowMs: number): MoveSeal | null =>
  seal !== null && (seal.left === true || nowMs < seal.until) ? seal : null;

/** What `call` leaves the store with, given what it has: the record to keep (null: none), or the refusal. */
export function judgeMoveSeal(
  held: MoveSeal | null, store: LoadMarker, call: MoveSealCall, nowMs: number,
): { seal: MoveSeal | null } | Extract<MoveSealAnswer, { refused: unknown }> {
  if (call.act === 'release') {
    return held?.moveId === call.moveId && held.left !== true ? { seal: null } : { refused: 'changed' };
  }
  if (call.act === 'leave') {
    return held?.moveId === call.moveId && held.side === 'source' ? { seal: { ...held, left: true } } : { refused: 'changed' };
  }
  const inForce = moveSealInForce(held, nowMs);
  if (inForce?.left) return { refused: 'changed' };
  if (inForce && inForce.moveId !== call.moveId) return { refused: 'busy' };
  if (store.loadStamp !== call.expect.loadStamp) return { refused: 'changed' };
  if (call.act === 'seal' && store.revision !== call.expect.revision) return { refused: 'changed' };
  return { seal: { moveId: call.moveId, side: call.act === 'seal' ? 'source' : 'target', until: nowMs + call.ms } };
}

/**
 * A moved scope starts with no rewind points of its own. A bookmark belongs to the storage that made it, so one
 * the old storage recorded, or a raw one nobody can place, is no point of the storage that holds the scope now.
 * A move's last load step records the time from which THIS object holds the scope (`HELD_SINCE_KEY`, in
 * key-value storage, which no dump carries): no copy, fork, restore or later move brings another object's
 * value along, and an ordinary restore into the same object writes nothing.
 */

/** How long the platform keeps rewind history: a raw bookmark from before a move can be one until then. */
export const REWIND_HISTORY_MS = 30 * 24 * 60 * 60 * 1000;

/** The sentence a rewind refused because the scope was moved answers. */
export function rewindMovedRefusalText(heldSince: string): string {
  return `this scope was moved at ${heldSince}, and rewind points from before it belong to the old storage; a moved scope starts with no rewind points of its own`;
}

/**
 * Whether a rewind to a bookmark is refused because the scope was moved to this object at `heldSince` (null: it
 * never was). A recorded bookmark (`takenAt`) is refused when taken before then, `force` or not. A raw one
 * (null: no row) is refused while the move is younger than the platform's rewind history, since nothing tells
 * whose it is; after that, as before the move.
 */
export function rewindCrossesMove(input: { heldSince: string | null; takenAt: string | null; now: number }): boolean {
  if (input.heldSince === null) return false;
  const since = Date.parse(input.heldSince);
  if (Number.isNaN(since)) return true;
  if (input.takenAt === null) return input.now - since < REWIND_HISTORY_MS;
  const taken = Date.parse(input.takenAt);
  return Number.isNaN(taken) || taken < since;
}

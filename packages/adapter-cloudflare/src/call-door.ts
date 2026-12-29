/**
 * Track B, a busy scope's move (`FACET_MOVE_CALL_HOLD_MS`, scope-facets.md §6): the door the calls an
 * app's route sends a scope come through (`serveCall`, `serveSigned`), and the hold a move puts on it
 * from its last page to its seal. One class for both sides of a move, so a move into a facet (the
 * source is the object form) and a rollback (the source is the supervisor) hold their source's calls
 * the same way, for the same bound.
 *
 * Memory only: a reset ends a hold, and the calls it held with it, none of them run. Integrity never
 * rests on it: the seal is fenced on what the copy read, so a call that gets past the hold is refused
 * there, as always.
 */
import { FACET_MOVE_CALL_HOLD_MAX_MS } from './scope-facet-move.js';

/**
 * How long after a hold's end (`heldUntil`) the work it deferred is armed for. The end is read when the hold
 * begins, and workerd's clock moves only at I/O, so the hold's own timer can run a few ms after it: an alarm armed
 * at the end itself could still find the hold and arm again for a time already past.
 */
export const HOLD_END_SLACK_MS = 50;

export class CallDoor {
  #hold: { id: string; until: number; released: Promise<void>; end: () => void } | null = null;
  /** The calls past the door and not yet answered, and who waits for there to be none (`hold`). */
  #inside = 0;
  #idle: (() => void)[] = [];

  /** Run one call that came through the door: after the hold on it, if any, which it waits out once. */
  async through<T>(body: () => Promise<T>): Promise<T> {
    if (this.#hold) await this.#hold.released;
    this.#inside++;
    try {
      return await body();
    } finally {
      if (--this.#inside === 0) for (const idle of this.#idle.splice(0)) idle();
    }
  }

  /**
   * Hold the calls at the door for at most `ms` (capped at `FACET_MOVE_CALL_HOLD_MAX_MS`). The bound
   * counts from this call, not from when the calls already inside have finished: the door shuts at
   * once, the answer waits for those calls, and the time they take comes out of the same bound (the
   * move's own `holdUntil` counts from the same moment). The hold ends at the bound by itself, whoever
   * began it, so a move that stops holding it delays no call longer. `held: false` when another hold is
   * on, or the calls inside outlasted the bound.
   */
  async hold(holdId: string, ms: number): Promise<{ held: boolean }> {
    if (this.#hold) return { held: this.#hold.id === holdId };
    const bound = Math.min(Math.max(ms, 0), FACET_MOVE_CALL_HOLD_MAX_MS);
    if (bound === 0) return { held: false };
    let open!: () => void;
    const released = new Promise<void>((resolve) => (open = resolve));
    const timer = setTimeout(() => hold.end(), bound);
    const hold = {
      id: holdId,
      until: Date.now() + bound,
      released,
      end: () => {
        clearTimeout(timer);
        if (this.#hold === hold) this.#hold = null;
        open();
      },
    };
    this.#hold = hold;
    // A call already past the door may still write: the hold counts once it has answered.
    if (this.#inside > 0) await Promise.race([new Promise<void>((idle) => this.#idle.push(idle)), released]);
    return { held: this.#hold === hold };
  }

  /** When the hold on the door ends at the latest (epoch ms), or null when none stands. */
  heldUntil(): number | null {
    return this.#hold?.until ?? null;
  }

  /**
   * Work that does not come through the door but may write the store (the scope's alarm): run now, counted as a
   * call inside, so a hold begun meanwhile waits for it as for any call and answers `held: false` if it outlasts
   * the hold's bound. Under a hold already standing it does not run, and the answer says until when the hold
   * stands at the latest, for the caller to come back then (decision (a), scope-facets.md §6).
   */
  async unlessHeld<T>(body: () => Promise<T>): Promise<{ ran: true; value: T } | { heldUntil: number }> {
    if (this.#hold) return { heldUntil: this.#hold.until };
    this.#inside++;
    try {
      return { ran: true, value: await body() };
    } finally {
      if (--this.#inside === 0) for (const idle of this.#idle.splice(0)) idle();
    }
  }

  /** End the hold `holdId` began, letting the calls it held run. False when it had ended already. */
  release(holdId: string): { released: boolean } {
    const hold = this.#hold;
    if (hold?.id !== holdId) return { released: false };
    hold.end();
    return { released: true };
  }
}

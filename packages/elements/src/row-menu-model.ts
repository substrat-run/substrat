/**
 * What a row's menu knows, with no DOM in it: which actions it offers for a row, when the browser's own
 * menu must be left alone, where the menu goes on the screen, and a long press.
 *
 * **A menu is an accelerator, never the only way.** Every action it offers is also reachable without the
 * gesture (the row's buttons and "More", the bulk bar), so the gesture can fail on a device without
 * touching what a person can do.
 *
 * **A refused action is not shown as possible.** An action's optional `allowed(row)` is a courtesy
 * (hiding is not a lock: the server decides, and a 403 after a run is remembered for that row until the
 * next read). It is synchronous only. An `allowed` that throws, that answers a promise, or that arrives
 * after the menu's time budget has run out makes the action "not offered"; it never stops the menu
 * opening.
 */
import { actionsIn, type RowAction } from './entity-table-model.js';

/** What `allowed` calls may spend, together, before the rest count as not offered. */
export const ALLOWED_BUDGET_MS = 50;

export interface MenuEntry<T> {
  action: RowAction<T>;
  /** Runs once per selected row, rather than for this row alone. */
  bulk: boolean;
}

/** Whether `action` is offered for `rows`: allowed for each, and not refused. Never throws, never waits. */
export function isOffered<T>(action: RowAction<T>, rows: readonly T[], refused: (action: RowAction<T>, row: T) => boolean = () => false, spent: { over: boolean; start: number } = { over: false, start: performance.now() }): boolean {
  for (const row of rows) {
    if (refused(action, row)) return false;
    if (!action.allowed) continue;
    if (spent.over || performance.now() - spent.start > ALLOWED_BUDGET_MS) {
      spent.over = true;
      return false;
    }
    try {
      // `=== true`: a promise, `undefined` or a truthy non-boolean is "not offered", not "offered".
      if ((action.allowed(row) as unknown) !== true) return false;
    } catch {
      return false;
    }
  }
  return true;
}

/**
 * The entries for a row's menu: the row's own actions, or — when the row is part of a selection of more
 * than one — the bulk actions, each only if allowed for every selected row. An action not offered is
 * left out, not greyed.
 */
export function menuEntries<T>(
  actions: readonly RowAction<T>[],
  view: string | null,
  row: T,
  selected: readonly T[],
  rowIsSelected: boolean,
  refused: (action: RowAction<T>, row: T) => boolean = () => false,
): MenuEntry<T>[] {
  const spent = { over: false, start: performance.now() };
  if (rowIsSelected && selected.length > 1) {
    return actionsIn(actions, view, true)
      .filter((a) => isOffered(a, selected, refused, spent))
      .map((action) => ({ action, bulk: true }));
  }
  return actionsIn(actions, view)
    .filter((a) => isOffered(a, [row], refused, spent))
    .map((action) => ({ action, bulk: false }));
}

export interface NativeMenuFacts {
  /** The context-menu feature is on for this table. */
  enabled: boolean;
  /** The target is, or is inside, a link, a form control or editable text. */
  onLinkOrControl: boolean;
  /** Text is selected inside the row. */
  selectedTextInRow: boolean;
  /** Shift is held: by convention, "the browser's menu, please". */
  shift: boolean;
  /** How many entries the menu would have. */
  offered: number;
}

/** Whether the browser's own menu must still open. Anything short of a clear yes leaves it alone. */
export const keepsNativeMenu = (f: NativeMenuFacts): boolean => !f.enabled || f.onLinkOrControl || f.selectedTextInRow || f.shift || f.offered === 0;

/** Where a menu of `size` goes for a request at `(x, y)`: there if it fits, else pulled back inside the viewport. */
export function placeMenu(at: { x: number; y: number }, size: { width: number; height: number }, viewport: { width: number; height: number }, margin = 4): { x: number; y: number } {
  const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(v, Math.max(lo, hi)));
  return { x: clamp(at.x, margin, viewport.width - size.width - margin), y: clamp(at.y, margin, viewport.height - size.height - margin) };
}

/** Moved further than this (px) and a press is a scroll, not a long press. */
export const LONG_PRESS_SLOP = 8;

/**
 * One finger held in one place. It fires once after `ms`, unless it moved past the slop or ended first.
 * The timer functions are injected so a test needs no real wait.
 */
export class LongPress {
  #timer: unknown = null;
  #x = 0;
  #y = 0;

  constructor(
    private readonly ms: number,
    private readonly timers: { set(fn: () => void, ms: number): unknown; clear(handle: unknown): void } = { set: (fn, ms) => setTimeout(fn, ms), clear: (h) => clearTimeout(h as ReturnType<typeof setTimeout>) },
  ) {}

  get pending(): boolean {
    return this.#timer !== null;
  }

  start(x: number, y: number, fire: (x: number, y: number) => void): void {
    this.cancel();
    this.#x = x;
    this.#y = y;
    this.#timer = this.timers.set(() => {
      this.#timer = null;
      fire(this.#x, this.#y);
    }, this.ms);
  }

  /** The finger moved. Returns whether that cancelled the press. */
  move(x: number, y: number): boolean {
    if (this.#timer === null || Math.hypot(x - this.#x, y - this.#y) <= LONG_PRESS_SLOP) return false;
    this.cancel();
    return true;
  }

  cancel(): void {
    if (this.#timer !== null) this.timers.clear(this.#timer);
    this.#timer = null;
  }
}

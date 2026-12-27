/**
 * What an activity strip knows, with no DOM in it: one record's timeline read a page at a time, and
 * who each entry is drawn as having done it.
 *
 * It is the kernel's TIMELINE shape and nothing more — what happened (`type`), when, and by whom —
 * not `readHistory`'s payload, authorization chain or impersonation stamp. Those are a disclosure
 * decision for the app, which can put what it chooses into a type's label.
 *
 * Who. The app's read says it, or does not: an entry with no actor, and an actor the app's
 * `resolveActor` has no name for, are drawn the same (`who: null`, "Someone"), and the state holds
 * no actor and no id, so nothing downstream can draw one. A system or connection actor gets a word
 * only when `resolveActor` returns one for it. A failing `resolveActor` is "no name".
 *
 * A read is a page (`load`), then `more()` for the next. An answer to an older read never overwrites
 * a newer one.
 */

/** The kernel's actor, as `readTimeline` decodes it: a principal's id, or a system or connection. */
export type ActivityActor = string | { system: string } | { connection: string };

export interface ActivityEntry {
  id: string;
  type: string;
  occurredAt: string;
  /** Omit it, or send null, to say nothing of who. */
  actor?: ActivityActor | null;
  /** The entry's payload was erased: it happened, and no more is known. */
  erased?: boolean;
  /** The kernel's `decodeError`: the row could not be read whole. Its text is never drawn. */
  decodeError?: string;
}

export interface ActivityPage {
  entries: ActivityEntry[];
  nextCursor: string | null;
}

export interface ActivitySource {
  /** The app's read of one record's timeline, behind its own permission check. A 403 is a wall. */
  load(query: { cursor?: string }): Promise<ActivityPage>;
  /** A name for an actor, or nothing. The only way a name reaches the screen. */
  resolveActor?(actor: ActivityActor): string | null | undefined | Promise<string | null | undefined>;
}

/** What is drawn for one entry. No actor, no id of one. */
export interface ActivityRow {
  id: string;
  type: string;
  occurredAt: string;
  who: string | null;
  kind: 'event' | 'erased' | 'unreadable';
}

export type ActivityPhase = 'loading' | 'ready' | 'forbidden' | 'error';

export interface ActivityState {
  phase: ActivityPhase;
  rows: ActivityRow[];
  /** There is an older page to ask for. */
  more: boolean;
  /** A page is being read over rows already shown. */
  busy: boolean;
  /** A read over rows already shown failed; they stay. */
  problem: boolean;
}

const statusOf = (error: unknown): number | undefined => {
  const status = (error as { status?: unknown } | null)?.status;
  return typeof status === 'number' ? status : undefined;
};

const keyOf = (actor: ActivityActor): string => (typeof actor === 'string' ? `p:${actor}` : 'system' in actor ? `s:${actor.system}` : `c:${actor.connection}`);

export class ActivityModel {
  state: ActivityState = { phase: 'loading', rows: [], more: false, busy: false, problem: false };

  #generation = 0;
  #cursor: string | null = null;
  /** Names already asked for, by actor; null is "no name". Never in the state. */
  readonly #names = new Map<string, string | null>();
  readonly #asking = new Map<string, Promise<void>>();

  constructor(
    private readonly source: ActivitySource,
    private readonly onChange: (state: ActivityState) => void,
  ) {}

  #set(patch: Partial<ActivityState>): void {
    this.state = { ...this.state, ...patch };
    this.onChange(this.state);
  }

  /** Read the newest page. Over rows already shown it is a refresh and a failure leaves them. */
  async load(): Promise<void> {
    const generation = ++this.#generation;
    const shown = this.state.phase === 'ready';
    this.#set(shown ? { busy: true, problem: false } : { phase: 'loading', problem: false });
    try {
      const page = await this.source.load({});
      const rows = await this.#rowsOf(page.entries);
      if (generation !== this.#generation) return;
      this.#cursor = page.nextCursor;
      this.#set({ phase: 'ready', rows, more: page.nextCursor !== null, busy: false, problem: false });
    } catch (error) {
      if (generation !== this.#generation) return;
      this.#fail(error, shown);
    }
  }

  /** Read the next, older page and add it below. A read begun since (a reload) wins. */
  async more(): Promise<void> {
    const cursor = this.#cursor;
    if (cursor === null || this.state.busy || this.state.phase !== 'ready') return;
    const generation = this.#generation;
    this.#set({ busy: true, problem: false });
    try {
      const page = await this.source.load({ cursor });
      const rows = await this.#rowsOf(page.entries);
      if (generation !== this.#generation) return;
      const seen = new Set(this.state.rows.map((r) => r.id));
      this.#cursor = page.nextCursor;
      this.#set({ rows: [...this.state.rows, ...rows.filter((r) => !seen.has(r.id))], more: page.nextCursor !== null, busy: false });
    } catch (error) {
      if (generation !== this.#generation) return;
      this.#fail(error, true);
    }
  }

  #fail(error: unknown, shown: boolean): void {
    if (statusOf(error) === 403) this.#set({ phase: 'forbidden', rows: [], more: false, busy: false, problem: false });
    else if (shown) this.#set({ busy: false, problem: true });
    else this.#set({ phase: 'error', rows: [], more: false, busy: false, problem: false });
  }

  async #rowsOf(entries: ActivityEntry[]): Promise<ActivityRow[]> {
    const unreadable = (e: ActivityEntry) => e.decodeError !== undefined;
    await Promise.all(entries.filter((e) => !unreadable(e) && !e.erased && e.actor != null).map((e) => this.#name(e.actor!)));
    return entries.map((e) => {
      const kind = unreadable(e) ? 'unreadable' : e.erased ? 'erased' : 'event';
      const who = kind === 'event' && e.actor != null ? (this.#names.get(keyOf(e.actor)) ?? null) : null;
      return { id: e.id, type: e.type, occurredAt: e.occurredAt, who, kind };
    });
  }

  #name(actor: ActivityActor): Promise<void> {
    const key = keyOf(actor);
    let asking = this.#asking.get(key);
    if (!asking) {
      asking = (async () => {
        let name: string | null = null;
        try {
          const said = await this.source.resolveActor?.(actor);
          if (typeof said === 'string' && said.trim() !== '') name = said.trim();
        } catch {
          // No name.
        }
        this.#names.set(key, name);
      })();
      this.#asking.set(key, asking);
    }
    return asking;
  }
}

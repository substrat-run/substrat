/**
 * What an activity strip knows, with no DOM in it: one record's timeline read a page at a time, who
 * each entry is drawn as having done it, and a comment added through the app's own write.
 *
 * It is the kernel's TIMELINE shape and nothing more — what happened (`type`), when, and by whom —
 * not `readHistory`'s payload, authorization chain or impersonation stamp. Those are a disclosure
 * decision for the app, which can put what it chooses into a type's label.
 *
 * Who. The app's operation decides, per caller, on the server: an entry carries `who`, the words to
 * show, or none. The element has no actor in its types: it copies the fields it draws
 * (`id`, `type`, `occurredAt`, `who`, `comment`) and the two flags that say an entry is erased or
 * unreadable, and ignores anything else an entry carries, so an extra field never reaches its state,
 * the DOM or an event.
 *
 * Comments are the app's: the platform stores none. `load` puts a comment's text on its entry, and
 * `comment`, when the source has one, saves a new one.
 *
 * A read is a page (`load`), then `more()` for the next. An answer to an older read never overwrites
 * a newer one.
 */

export interface ActivityEntry {
  id: string;
  type: string;
  occurredAt: string;
  /** Who did it, as the words to show; omit it, or send null, to say nothing of who. Decided by the app's operation. */
  who?: string | null;
  /** The entry's payload was erased: it happened, and no more is known. */
  erased?: boolean;
  /** The row could not be read whole. */
  unreadable?: boolean;
  /** What somebody wrote, for an entry that is a comment. Drawn as text, under who wrote it. */
  comment?: string;
}

export interface ActivityPage {
  entries: ActivityEntry[];
  nextCursor: string | null;
}

export interface ActivitySource {
  /** The app's read of one record's timeline, behind its own permission check. A 403 is a wall. */
  load(query: { cursor?: string }): Promise<ActivityPage>;
  /**
   * The app's write of one comment on this record, behind its own permission check; resolves to the
   * entry `load` would now give for it. Absent, there is no comment box, so leave it off for a person
   * who may not comment. Once it resolves the comment counts as saved; an answer with no string `id`
   * is not drawn, and the timeline is read again. A rejection keeps the text to send again, though
   * the save may have happened and only the answer been lost: tolerate the same comment twice.
   */
  comment?(text: string): Promise<ActivityEntry>;
}

/** What is drawn for one entry. No actor, no id of one. */
export interface ActivityRow {
  id: string;
  type: string;
  occurredAt: string;
  who: string | null;
  kind: 'event' | 'comment' | 'erased' | 'unreadable';
  /** The text, on a `comment` alone. */
  comment?: string;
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
  /** A comment is being saved. */
  sending: boolean;
  /** The last comment was not saved: the app answered 403, or the write failed. */
  refused: 'forbidden' | 'failed' | null;
}

const statusOf = (error: unknown): number | undefined => {
  const status = (error as { status?: unknown } | null)?.status;
  return typeof status === 'number' ? status : undefined;
};

export class ActivityModel {
  state: ActivityState = { phase: 'loading', rows: [], more: false, busy: false, problem: false, sending: false, refused: null };

  #generation = 0;
  /** A read of the newest page is in flight. */
  #loading = false;
  #cursor: string | null = null;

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
    this.#loading = true;
    try {
      const page = await this.source.load({});
      const rows = this.#rowsOf(page.entries);
      if (generation !== this.#generation) return;
      this.#loading = false;
      this.#cursor = page.nextCursor;
      this.#set({ phase: 'ready', rows, more: page.nextCursor !== null, busy: false, problem: false });
    } catch (error) {
      if (generation !== this.#generation) return;
      this.#loading = false;
      this.#fail(error, shown);
    }
  }

  /** Save a comment and show its entry. Whether it was saved; a blank one is not sent. */
  async comment(text: string): Promise<boolean> {
    const body = text.trim();
    if (!this.source.comment || !body || this.state.sending || this.state.phase !== 'ready') return false;
    this.#set({ sending: true, refused: null });
    let saved: Partial<ActivityEntry> | null | undefined;
    try {
      saved = await this.source.comment(body);
    } catch (error) {
      this.#set({ sending: false, refused: statusOf(error) === 403 ? 'forbidden' : 'failed' });
      return false;
    }
    // The write is done: whatever it answered, saying it failed would have it sent twice.
    if (typeof saved?.id !== 'string') {
      this.#set({ sending: false });
      void this.load();
      return true;
    }
    const [row] = this.#rowsOf([saved as ActivityEntry]);
    this.#set({ sending: false, rows: [row!, ...this.state.rows.filter((r) => r.id !== row!.id)] });
    // A read begun before the save may answer without it, and would take the row away again.
    if (this.#loading) void this.load();
    return true;
  }

  /** Read the next, older page and add it below. A read begun since (a reload) wins. */
  async more(): Promise<void> {
    const cursor = this.#cursor;
    if (cursor === null || this.state.busy || this.state.phase !== 'ready') return;
    const generation = this.#generation;
    this.#set({ busy: true, problem: false });
    try {
      const page = await this.source.load({ cursor });
      const rows = this.#rowsOf(page.entries);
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

  /** Only the fields drawn are copied: whatever else an entry carries goes no further. */
  #rowsOf(entries: ActivityEntry[]): ActivityRow[] {
    return entries.map((e) => {
      const comment = typeof e.comment === 'string' && e.comment.trim() !== '' ? e.comment : null;
      const kind = e.unreadable ? 'unreadable' : e.erased ? 'erased' : comment !== null ? 'comment' : 'event';
      const who = (kind === 'event' || kind === 'comment') && typeof e.who === 'string' && e.who.trim() !== '' ? e.who.trim() : null;
      const row: ActivityRow = { id: String(e.id), type: String(e.type), occurredAt: String(e.occurredAt), who, kind };
      return kind === 'comment' ? { ...row, comment: comment! } : row;
    });
  }
}

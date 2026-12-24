/**
 * What `<sub-reference-picker>` decides, with no DOM in it: which read answers the typed term,
 * which answer is the latest (a slow answer to an older term never replaces a newer one), how
 * the next page is appended, and which key is active in the list. A second renderer gets the
 * same answers from the same code.
 *
 * Imports nothing, so a helper costs no element. Its types are `entity-table-model`'s,
 * structurally, so a generated client's `TableSource` is a `ReferenceSource` as it stands.
 *
 *   - an empty term browses: the first page of the read, in the read's own order;
 *   - a term at least `minSearch` long searches: the source's `search` when it has one (a
 *     capped answer says so), its `read` with `q` otherwise; a shorter one browses again;
 *   - a 403 is a WALL ("you may not see these"), never an empty list;
 *   - an empty answer to a term is "no matches", and an empty answer to none is "nothing here".
 */

export interface ReferencePage<T> {
  entries: T[];
  next: string | null;
  total: number | null;
}

export interface ReferenceSearchResult<T> {
  results: T[];
  capped: boolean;
}

/** What the picker asks its source for — `entity-table-model`'s `TableQuery`, structurally. */
export interface ReferenceQuery {
  view: string | null;
  sort: string | null;
  order: 'asc' | 'desc';
  filters: Readonly<Record<string, string>>;
  q: string;
  limit: number | null;
}

/** Where the rows come from: a `TableSource`'s `read`, `follow` and `search`, and optionally `get` for one row by id. */
export interface ReferenceSource<T> {
  read(query: ReferenceQuery): Promise<ReferencePage<T>>;
  follow(next: string): Promise<ReferencePage<T>>;
  search?(q: string, query: ReferenceQuery): Promise<ReferenceSearchResult<T>>;
  /** The referenced row by its id, or null when it is gone or not visible. Absent, the id is shown. */
  get?(id: string): Promise<T | null>;
}

export type PickerPhase = 'idle' | 'loading' | 'ready' | 'forbidden' | 'failed';

export interface PickerState<T> {
  phase: PickerPhase;
  /** The term the latest read was made for; while `phase` is `loading` the rows are still the previous answer's. */
  term: string;
  /** The term the rows on screen answer, or null while none is. Only a row of an answer to what is typed may be chosen. */
  answered: string | null;
  rows: T[];
  next: string | null;
  /** A search that stopped at its cap. */
  capped: boolean;
  loadingMore: boolean;
  message: string | null;
  /** The key of the highlighted row (`aria-activedescendant`), or null. */
  active: string | null;
}

export interface PickerOptions<T> {
  keyOf?: (row: T) => string;
  /** The shortest term that searches. Two is the platform's prefix-index floor. */
  minSearch?: number;
  /** Rows asked for per page. Passed on as the read's `limit`. */
  pageSize?: number | null;
  /** Equality filters on every read, e.g. only the open lists. */
  filters?: Readonly<Record<string, string>>;
}

const statusOf = (error: unknown): number | undefined => {
  const status = (error as { status?: unknown } | null)?.status;
  return typeof status === 'number' ? status : undefined;
};

const messageOf = (error: unknown) => (error instanceof Error ? error.message : String(error));

/** One step through `count` entries from `from` (null: before the first), wrapping at both ends. */
export function stepIndex(from: number | null, count: number, direction: 1 | -1): number | null {
  if (count === 0) return null;
  if (from === null) return direction === 1 ? 0 : count - 1;
  return (from + direction + count) % count;
}

export class ReferencePickerModel<T> {
  state: PickerState<T>;
  readonly keyOf: (row: T) => string;
  readonly minSearch: number;
  readonly #source: ReferenceSource<T>;
  readonly #filters: Readonly<Record<string, string>>;
  readonly #pageSize: number | null;
  /** The newest read's number: an answer carrying an older one is dropped. */
  #sequence = 0;

  constructor(
    source: ReferenceSource<T>,
    private readonly onChange: (state: PickerState<T>) => void,
    options: PickerOptions<T> = {},
  ) {
    this.#source = source;
    this.keyOf = options.keyOf ?? ((row) => String((row as { id?: unknown }).id));
    this.minSearch = options.minSearch ?? 2;
    this.#pageSize = options.pageSize ?? null;
    this.#filters = options.filters ?? {};
    this.state = { phase: 'idle', term: '', answered: null, rows: [], next: null, capped: false, loadingMore: false, message: null, active: null };
  }

  /** The term the person typed: reads for it and replaces the rows when the answer is the newest. */
  async search(raw: string): Promise<void> {
    const term = raw.trim();
    const mine = ++this.#sequence;
    // The rows stay on screen while the next answer is awaited: a list that blanks at each
    // keystroke flickers, and the active row would be lost under the finger.
    this.#set({ phase: 'loading', term, loadingMore: false, message: null });
    try {
      const searching = term.length >= this.minSearch;
      const query = this.#query(searching ? term : '');
      let rows: T[];
      let next: string | null = null;
      let capped = false;
      if (searching && this.#source.search) {
        const answer = await this.#source.search(term, query);
        rows = answer.results;
        capped = answer.capped;
      } else {
        const page = await this.#source.read(query);
        rows = page.entries;
        next = page.next;
      }
      if (mine !== this.#sequence) return;
      this.#set({ phase: 'ready', answered: term, rows, next, capped, active: this.#keep(rows) });
    } catch (error) {
      if (mine !== this.#sequence) return;
      this.#set({ ...this.#failure(error), answered: null, rows: [], next: null, capped: false, active: null });
    }
  }

  /** Append the next page. A no-op with none, or while one is already coming. */
  async more(): Promise<void> {
    const { next, loadingMore, phase } = this.state;
    if (next === null || loadingMore || phase !== 'ready') return;
    const mine = this.#sequence;
    this.#set({ loadingMore: true });
    try {
      const page = await this.#source.follow(next);
      if (mine !== this.#sequence) return;
      this.#set({ rows: [...this.state.rows, ...page.entries], next: page.next, loadingMore: false });
    } catch (error) {
      if (mine !== this.#sequence) return;
      // The rows already shown stay; only the paging failed.
      this.#set({ loadingMore: false, message: statusOf(error) === 403 ? null : messageOf(error) });
    }
  }

  /** The row for an id, for the label of a value the list has not loaded. Null when it cannot be read. */
  async resolve(id: string): Promise<T | null> {
    const held = this.state.rows.find((row) => this.keyOf(row) === id);
    if (held) return held;
    try {
      return (await this.#source.get?.(id)) ?? null;
    } catch {
      return null;
    }
  }

  /** Move the highlight one row, wrapping. */
  move(direction: 1 | -1): void {
    const keys = this.state.rows.map(this.keyOf);
    const at = this.state.active === null ? null : keys.indexOf(this.state.active);
    const to = stepIndex(at === null || at < 0 ? null : at, keys.length, direction);
    this.#set({ active: to === null ? null : keys[to]! });
  }

  highlight(key: string | null): void {
    if (key !== this.state.active) this.#set({ active: key });
  }

  /** Forget the rows, so a closed list opens on a fresh read. */
  reset(): void {
    this.#sequence++;
    this.#set({ phase: 'idle', term: '', answered: null, rows: [], next: null, capped: false, loadingMore: false, message: null, active: null });
  }

  #query(q: string): ReferenceQuery {
    return { view: null, sort: null, order: 'asc', filters: this.#filters, q, limit: this.#pageSize };
  }

  /** The active row stays active across a read that still holds it; otherwise the first one is. */
  #keep(rows: T[]): string | null {
    const keys = rows.map(this.keyOf);
    return this.state.active !== null && keys.includes(this.state.active) ? this.state.active : (keys[0] ?? null);
  }

  #failure(error: unknown): Pick<PickerState<T>, 'phase' | 'message'> {
    return statusOf(error) === 403 ? { phase: 'forbidden', message: null } : { phase: 'failed', message: messageOf(error) };
  }

  #set(change: Partial<PickerState<T>>): void {
    this.state = { ...this.state, ...change };
    this.onChange(this.state);
  }
}

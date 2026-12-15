/**
 * How a screen reaches the API, and how what it shows stays current (#4361).
 *
 * `api` is the client generated from the model (`api.generated.ts`, never edited by hand): one
 * typed method per operation, so a misspelled operation or field is a compile error. `reads` names
 * each declared read, and `@substrat-run/app-client` keeps every read a page shows current: it asks
 * for them together, again every minute while the tab is visible, when the tab comes back, and
 * after every write made through `act`. A screen holds no fetch, cache or polling code of its own.
 *
 * - `shown(reads.getItem({ id }), (item) => html`…`)`: a read the screen shows itself.
 * - `<sub-entity-table ${keptCurrent(reads.listItems({}))} .source=${tableOf(api.listItems)}>`:
 *   a table over a paged read, reloaded when what the read answers changes.
 * - `act(() => api.addItem({ name }))`: a write; every read on the page is asked for again after it.
 */
import { act } from '@substrat-run/app-client';
import { live, type Live, type ReadOf } from '@substrat-run/app-client/lit';
import type { Page, TableQuery, TableSource } from '@substrat-run/elements';
import { html, noChange, type TemplateResult } from 'lit';
import { AsyncDirective, directive, PartType, type ElementPart, type PartInfo } from 'lit/async-directive.js';
import { ApiError, createClient, reads, type Paged } from './api.generated.js';

export { act, ApiError, reads };

/** The app's API, at `/api` on the page's own origin, sent with the session cookie. */
export const api = createClient({ fetch: (input, init) => fetch(input, { credentials: 'same-origin', ...init }) });

/** What `live` needs of a host, for a directive that has no element of its own. */
interface Controller {
  hostUpdate?(): void;
  hostConnected?(): void;
  hostDisconnected?(): void;
}

/** A directive that watches one read: `changed` runs whenever what the page holds for it moves. */
abstract class Watching<T> extends AsyncDirective {
  #read: ReadOf<T> | undefined;
  #controller: Controller | undefined;
  protected readonly live: Live<T> = live<T>(
    {
      addController: (c) => {
        this.#controller = c;
      },
      removeController: () => {},
      requestUpdate: () => {
        if (this.isConnected) this.changed();
      },
      updateComplete: Promise.resolve(true),
    },
    () => this.#read,
  );

  /** Point the watch at `read`; the same read again keeps what the page already holds. */
  protected watch(read: ReadOf<T>): void {
    this.#read = read;
    this.#controller?.hostUpdate?.();
  }

  protected abstract changed(): void;

  protected override disconnected(): void {
    this.#controller?.hostDisconnected?.();
  }
  protected override reconnected(): void {
    this.#controller?.hostConnected?.();
  }
}

/** A refusal or a failure, said as one: never "Loading…" for ever and never an empty page. */
function unshown(state: Live<unknown>): TemplateResult {
  if (state.status === 'refused') {
    const status = state.error.status;
    if (status === 401 || status === 403) return html`<p role="alert">You do not have access to this.</p>`;
    if (status === 404) return html`<p role="alert">This is not here any more.</p>`;
  }
  if (state.status === 'refused' || state.status === 'failed') return html`<p role="alert">This could not be loaded.</p>`;
  return html`<p>Loading…</p>`;
}

class ShownDirective<T> extends Watching<T> {
  #view: ((value: T) => unknown) | undefined;

  render(read: ReadOf<T>, view: (value: T) => unknown): unknown {
    this.#view = view;
    this.watch(read);
    return this.#draw();
  }

  protected changed(): void {
    this.setValue(this.#draw());
  }

  #draw(): unknown {
    const state = this.live;
    return state.status === 'ready' ? this.#view!(state.data) : unshown(state);
  }
}

/**
 * A read the screen shows itself, kept current: its view once it answers, a refusal or a failure
 * said as one. `${shown(reads.getItem({ id }), (item) => html`<h1>${item.name}</h1>`)}`.
 */
export const shown = directive(ShownDirective) as <T>(read: ReadOf<T>, view: (value: T) => unknown) => unknown;

class KeptCurrentDirective<T> extends Watching<T> {
  #table: (Element & { reload?(): Promise<void> }) | undefined;
  #seen: string | undefined;
  #key: string | undefined;

  constructor(part: PartInfo) {
    super(part);
    if (part.type !== PartType.ELEMENT) throw new Error('keptCurrent goes on the table element itself: <sub-entity-table ${keptCurrent(…)}>');
  }

  render(_read: ReadOf<T>): unknown {
    return noChange;
  }

  override update(part: ElementPart, [read]: [ReadOf<T>]): unknown {
    this.#table = part.element;
    const key = JSON.stringify([read.operation, read.input ?? {}]);
    if (key !== this.#key) {
      this.#key = key;
      this.#seen = undefined;
    }
    this.watch(read);
    return noChange;
  }

  /** The table reads its own pages; this only tells it when the first one is not what it was. */
  protected changed(): void {
    if (this.live.status !== 'ready') return;
    const now = JSON.stringify(this.live.data);
    if (this.#seen !== undefined && now !== this.#seen) void this.#table?.reload?.();
    this.#seen = now;
  }
}

/**
 * Keeps a `<sub-entity-table>` current: the read is watched alongside every other read on the page,
 * and the table reloads when what it answers changes, after a write made anywhere or by anyone.
 * Name the read the table's source reads: `${keptCurrent(reads.listItems({}))}`.
 */
export const keptCurrent = directive(KeptCurrentDirective) as <T>(read: ReadOf<T>) => unknown;

/**
 * What `<sub-entity-table>` reads from: a paged method of `api`, handed the table's sort, order and
 * limit. A table that declares views, filters or search wraps the method itself, as `LISTS` does in
 * `todo`'s `app/src/elements.tsx`.
 */
export function tableOf<T, S extends string = string>(
  read: (input: { sort?: S; order?: 'asc' | 'desc'; limit?: number }) => Promise<Paged<T>>,
): TableSource<T, S> {
  return {
    read: ({ sort, order, limit }: TableQuery<S>): Promise<Page<T>> =>
      read({ ...(sort ? { sort } : {}), ...(order ? { order } : {}), ...(limit ? { limit } : {}) }),
    follow: (next) => api.follow<T>(next),
  };
}

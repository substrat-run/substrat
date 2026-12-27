/**
 * `<sub-filter-bar>` — the views, equality filters and search box of a read, bound to a
 * `TableQuery`. It is the table's own toolbar, taken out so a screen can use it beside a table, a
 * board or anything else that reads with a query, and so the table has no second copy of it.
 *
 * ## Who owns the state
 *
 * Whoever holds the query. The bar keeps none: it draws the `query` it is given, and a change is an
 * event carrying the NEXT query for the owner to apply (`sub-filter-change`, `{ query, change }`).
 * Applying it and giving it back is the whole contract, so two things bound to one query cannot
 * fight: there is one value, and an echo of it changes nothing. The one thing the bar holds is a
 * term still being typed; it is sent after `debounce` ms, and dropped if the term in the query changes
 * under it (a search cleared or replaced elsewhere). The owner handing back the term the bar just sent
 * is not a change, so an owner that answers later (a store, the URL) loses nothing typed in between.
 *   - `<sub-entity-table>` is the owner of its own query: its toolbar is this bar, handed its model's
 *     query. A screen that shares one query between a table and a bar hands both the same value and
 *     applies `sub-filter-change` to it (the table takes a changed `query` property too).
 *
 * Properties (objects, so not attributes):
 *   `views`      — `TableView[]`: `{ id, label }`, drawn as a switch when there are two or more.
 *   `filters`    — `TableFilter[]`: `{ key, label, options: [{ value, label }] }`, one select each.
 *   `query`      — the `TableQuery` (or its `view`, `filters` and `q`) the bar shows.
 *   `searchViews`— the views a search covers, when not all.
 *   `labels`     — `Partial<FilterBarLabels>`, see "Words"
 * Attributes: `searchable` (the read has a search; without it there is no search box),
 * `search-label`, `min-search` (the shortest term that searches, 2), `debounce` (ms, 250), and
 * `searching` — set it when the owner knows better than the term does (the table does, from its
 * read's mode); unset, a term of `min-search` letters in a searchable view is a search.
 * Events: `sub-filter-change` `{ query, change }`; `change` is `{ kind: 'view' | 'filter' |
 * 'search' | 'clear', … }`. It neither bubbles nor is composed: listen on the bar itself, and a bar
 * inside another element's shadow root is heard by that element alone.
 * Methods: `cancel()` drops a term still being typed.
 *
 * ## Words
 *
 * `labels`, then the registry for `lang` (`registerFilterBarLabels('sv', {…})`), then English. The
 * search word is Web Awesome's own.
 */
import '@awesome.me/webawesome/dist/components/input/input.js';
import '@awesome.me/webawesome/dist/components/option/option.js';
import '@awesome.me/webawesome/dist/components/radio/radio.js';
import '@awesome.me/webawesome/dist/components/radio-group/radio-group.js';
import '@awesome.me/webawesome/dist/components/select/select.js';
import { css, html, nothing, type PropertyValues } from 'lit';
import { MIN_SEARCH, FilterBarModel, type FilterChange, type TableFilter, type TableView } from './filter-bar-model.js';
import type { TableQuery } from './entity-table-model.js';
import { LabelsController, ownWords, registerLabels } from './internal/labels.js';
import { langOf } from './internal/lang.js';
import SubstratElement from './internal/substrat-element.js';

export interface FilterBarLabels {
  /** The views switch's accessible name. */
  view: string;
  /** The search field's label and placeholder, when `search-label` is not set. */
  search: string;
  /** A filter's placeholder, while it filters nothing. */
  anyValue: string;
  /** On a filter, while a search is on. */
  searchNotFiltered: string;
}

/** The bar's English words: the last fallback, and a start for a translation. */
export const FILTER_BAR_LABELS: Readonly<FilterBarLabels> = {
  view: 'View',
  search: 'Search',
  anyValue: 'Any',
  searchNotFiltered: 'A search is ranked, not filtered: clear it to filter',
};

const PREFIX = 'sub-filter-bar';

/** The word Web Awesome already has, by its key. */
const SHARED = { search: 'search' } as const satisfies Partial<Record<keyof FilterBarLabels, string>>;

/** Register the bar's words for a language, beside Web Awesome's own. Words not given stay English. */
export function registerFilterBarLabels(code: string, labels: Partial<FilterBarLabels>): void {
  registerLabels(PREFIX, code, labels, SHARED);
}

registerLabels(PREFIX, 'en', ownWords(FILTER_BAR_LABELS, SHARED));

/** How long a typed term waits before it is sent, so a word is one change, not five. */
const DEBOUNCE_MS = 250;

export class SubFilterBar<S extends string = string> extends SubstratElement {
  static properties = {
    views: { attribute: false },
    filters: { attribute: false },
    query: { attribute: false },
    searchViews: { attribute: false },
    labels: { attribute: false },
    searchable: { type: Boolean, reflect: true },
    searchLabel: { attribute: 'search-label' },
    minSearch: { type: Number, attribute: 'min-search' },
    debounce: { type: Number },
    searching: { type: Boolean },
  };

  declare views: TableView[];
  declare filters: TableFilter[];
  declare query: Partial<TableQuery<S>> | undefined;
  declare searchViews: readonly string[] | undefined;
  declare labels: Partial<FilterBarLabels> | undefined;
  declare searchable: boolean;
  declare searchLabel: string | undefined;
  declare minSearch: number;
  declare debounce: number;
  declare searching: boolean | undefined;

  readonly #translations = new LabelsController<FilterBarLabels>(this, PREFIX, FILTER_BAR_LABELS, SHARED);
  #timer: ReturnType<typeof setTimeout> | undefined;
  #seenQ = '';
  /** The term being typed, shown in the field until it is sent: the owner's older echo must not overwrite it. */
  #typed = '';
  /** The last term sent, so the owner handing it back is an echo, not a change under the person's hands. */
  #sent: string | undefined;

  constructor() {
    super();
    this.views = [];
    this.filters = [];
    this.searchable = false;
    this.minSearch = MIN_SEARCH;
    this.debounce = DEBOUNCE_MS;
  }

  get #lang(): string {
    return langOf(this) ?? (typeof navigator === 'undefined' ? 'en' : navigator.language);
  }

  /** The query as drawn: what it does not say is "no view, no filter, no term". */
  get #query(): TableQuery<S> {
    return { view: null, sort: null, order: 'asc', filters: {}, q: '', limit: null, ...this.query } as TableQuery<S>;
  }

  /** Drop a term still being typed. */
  cancel(): void {
    clearTimeout(this.#timer);
    this.#timer = undefined;
  }

  disconnectedCallback(): void {
    super.disconnectedCallback();
    this.cancel();
  }

  protected willUpdate(changed: PropertyValues): void {
    super.willUpdate(changed);
    // The owner's query is the truth: a term the owner no longer has is not sent after it.
    // Its echo of what the bar sent is not a change: with an owner that answers later (a store, the URL)
    // the person may have typed on since.
    const q = this.#query.q;
    if (q !== this.#seenQ) {
      this.#seenQ = q;
      if (q !== this.#sent) {
        this.cancel();
        this.#sent = undefined;
      }
    }
  }

  #model(): FilterBarModel {
    return new FilterBarModel({
      views: this.views,
      filters: this.filters,
      searchable: this.searchable,
      searchViews: this.searchViews,
      minSearch: this.minSearch,
    });
  }

  #send(change: FilterChange): void {
    this.dispatchEvent(new CustomEvent('sub-filter-change', { detail: { query: this.#model().next(this.#query, change), change } }));
  }

  #onSearch(e: Event): void {
    const q = (e.target as HTMLInputElement).value ?? '';
    this.cancel();
    this.#typed = q;
    this.#timer = setTimeout(() => {
      this.#timer = undefined;
      this.#sent = q;
      this.#send({ kind: 'search', q });
    }, this.debounce);
  }

  static css = css`
    :host {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      gap: var(--wa-space-s);
      font-family: var(--wa-font-family-body);
      color: var(--wa-color-text-normal);
    }
    .grow {
      flex: 1 1 12rem;
      max-width: 22rem;
    }
    wa-select {
      width: 12rem;
    }
    /* "Status  Open": a filter keeps its name once it has a value, the way a chip does. */
    .filter-name {
      color: var(--wa-color-text-quiet);
      font-size: var(--wa-font-size-xs);
      margin-inline-end: var(--wa-space-2xs);
    }
    /* Every labelled control in here labels itself for a screen reader only (.vh), and its
       label part keeps a margin regardless, which makes it taller than a button of the same size. */
    wa-input::part(form-control-label),
    wa-select::part(form-control-label),
    wa-radio-group::part(form-control-label) {
      margin: 0;
    }
    .vh {
      position: absolute;
      width: 1px;
      height: 1px;
      overflow: hidden;
      clip-path: inset(50%);
      white-space: nowrap;
    }
  `;

  render() {
    const model = this.#model();
    const query = this.#query;
    const words = this.#translations.resolve(this.#lang, this.labels);
    const lang = this.#lang;
    const searching = this.searching ?? model.searching(query);
    return html`${model.showsViews
      ? html`<wa-radio-group
          lang=${lang}
          size="s"
          orientation="horizontal"
          .value=${query.view}
          @change=${(e: Event) => this.#send({ kind: 'view', view: (e.target as HTMLInputElement).value })}
        >
          <span slot="label" class="vh">${words.view}</span>
          ${this.views.map((v) => html`<wa-radio lang=${lang} appearance="button" value=${v.id}>${v.label}</wa-radio>`)}
        </wa-radio-group>`
      : nothing}
    ${model.searchable(query)
      ? html`<wa-input
          lang=${lang}
          class="grow"
          size="s"
          type="search"
          with-clear
          placeholder=${this.searchLabel ?? words.search}
          .value=${this.#timer !== undefined ? this.#typed : query.q}
          @input=${(e: Event) => this.#onSearch(e)}
        >
          <span slot="label" class="vh">${this.searchLabel ?? words.search}</span>
        </wa-input>`
      : nothing}
    ${this.filters.map(
      (f) => html`<wa-select
        lang=${lang}
        size="s"
        with-clear
        placeholder=${words.anyValue}
        .value=${query.filters[f.key] ?? ''}
        ?disabled=${searching}
        title=${searching ? words.searchNotFiltered : nothing}
        @change=${(e: Event) => this.#send({ kind: 'filter', key: f.key, value: (e.target as HTMLSelectElement).value || null })}
      >
        <span slot="label" class="vh">${f.label}</span>
        <span slot="start" class="filter-name" aria-hidden="true">${f.label}</span>
        ${f.options.map((o) => html`<wa-option lang=${lang} value=${o.value}>${o.label}</wa-option>`)}
      </wa-select>`,
    )}`;
  }
}

if (!customElements.get('sub-filter-bar')) customElements.define('sub-filter-bar', SubFilterBar);

declare global {
  interface HTMLElementTagNameMap {
    'sub-filter-bar': SubFilterBar;
  }
}

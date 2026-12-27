/**
 * What a filter bar knows, with no DOM in it: the views, equality filters and search term of a
 * read, and what each change does to a `TableQuery`.
 *
 * The bar owns no query. It is told one, and a change returns the NEXT one (`FilterBarModel.next`)
 * for whoever owns the state to apply: `<sub-entity-table>` applies it to its model's query, a
 * screen applies it to the query it keeps and hands to the table or anything else that reads.
 * The table's own toolbar is this bar, so a table and a standalone bar answer the same way.
 *
 * Rules held here once:
 *
 *   - a filter set to nothing is removed, not kept as an empty string;
 *   - search is a different read from a filtered page: a term at least `minSearch` long, in a
 *     view the source can search, switches the read into search mode, and filters are paused
 *     while it is on (`filtersPaused`), since a ranked search is not filtered;
 *   - a view the source cannot search has no search box.
 */
import type { TableQuery } from './entity-table-model.js';

/** A view of the read: a named subset the person switches between. */
export interface TableView {
  id: string;
  label: string;
}

export interface TableFilter {
  /** A declared filterable column — the read's own input field. */
  key: string;
  label: string;
  options: readonly { value: string; label: string }[];
}

/** The shortest term that searches. Two is the platform's prefix-index floor. */
export const MIN_SEARCH = 2;

/** What the source can search: it has a search read, and maybe only over some views. */
export interface SearchAbility {
  search: boolean;
  /** The views search covers, when it does not cover them all. */
  searchViews?: readonly string[] | undefined;
}

/** The equality filters after one is set (a value) or removed (`null` or empty). */
export function filtersWith(filters: Readonly<Record<string, string>>, key: string, value: string | null): Record<string, string> {
  const rest = { ...filters };
  delete rest[key];
  return value === null || value === '' ? rest : { ...rest, [key]: value };
}

/** The view is one the source can search. */
export const searchableIn = (ability: SearchAbility, view: string | null): boolean =>
  ability.search && (!ability.searchViews || view === null || ability.searchViews.includes(view));

/** The term is long enough to search, and there is a search to ask in this view. */
export const searchingIn = (ability: SearchAbility, query: Pick<TableQuery, 'view' | 'q'>, minSearch: number = MIN_SEARCH): boolean =>
  searchableIn(ability, query.view) && query.q.trim().length >= minSearch;

/** One thing a person did in the bar. */
export type FilterChange =
  | { kind: 'view'; view: string }
  | { kind: 'filter'; key: string; value: string | null }
  | { kind: 'search'; q: string }
  /** The search term and every filter dropped — what "No matches" offers. */
  | { kind: 'clear' };

export interface FilterBarSpec {
  views?: readonly TableView[];
  filters?: readonly TableFilter[];
  /** The source has a search read. */
  searchable?: boolean;
  searchViews?: readonly string[] | undefined;
  minSearch?: number;
}

export class FilterBarModel {
  readonly views: readonly TableView[];
  readonly filters: readonly TableFilter[];
  readonly minSearch: number;
  readonly #ability: SearchAbility;

  constructor(spec: FilterBarSpec) {
    this.views = spec.views ?? [];
    this.filters = spec.filters ?? [];
    this.minSearch = spec.minSearch ?? MIN_SEARCH;
    this.#ability = { search: spec.searchable ?? false, searchViews: spec.searchViews };
  }

  /** More than one view to switch between. */
  get showsViews(): boolean {
    return this.views.length > 1;
  }

  /** Search is on offer in the query's view. */
  searchable(query: Pick<TableQuery, 'view'>): boolean {
    return searchableIn(this.#ability, query.view);
  }

  /** The query is a search. */
  searching(query: Pick<TableQuery, 'view' | 'q'>): boolean {
    return searchingIn(this.#ability, query, this.minSearch);
  }

  /** Nothing to draw: no views to switch, no search, no filter. */
  empty(query: Pick<TableQuery, 'view'>): boolean {
    return !this.showsViews && !this.searchable(query) && this.filters.length === 0;
  }

  /** The query after a change. */
  next<S extends string>(query: TableQuery<S>, change: FilterChange): TableQuery<S> {
    switch (change.kind) {
      case 'view':
        return { ...query, view: change.view };
      case 'filter':
        return { ...query, filters: filtersWith(query.filters, change.key, change.value) };
      case 'search':
        return { ...query, q: change.q };
      case 'clear':
        return { ...query, q: '', filters: {} };
    }
  }
}

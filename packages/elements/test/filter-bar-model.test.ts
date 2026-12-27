import { describe, expect, it } from 'vitest';
import { FilterBarModel, MIN_SEARCH, filtersWith, searchableIn, searchingIn } from '../src/filter-bar-model.js';
import type { TableQuery } from '../src/entity-table-model.js';

const query: TableQuery = { view: 'open', sort: 'name', order: 'desc', filters: { status: 'a' }, q: '', limit: 25 };
const model = new FilterBarModel({
  views: [{ id: 'open', label: 'Open' }, { id: 'archive', label: 'Archive' }],
  filters: [{ key: 'status', label: 'Status', options: [{ value: 'a', label: 'A' }] }],
  searchable: true,
  searchViews: ['open'],
});

describe('what a change does to the query', () => {
  it('changes only what was changed: the view, a filter or the term, leaving sort, order and limit', () => {
    expect(model.next(query, { kind: 'view', view: 'archive' })).toEqual({ ...query, view: 'archive' });
    expect(model.next(query, { kind: 'filter', key: 'kind', value: 'b' }).filters).toEqual({ status: 'a', kind: 'b' });
    expect(model.next(query, { kind: 'search', q: 'abc' })).toEqual({ ...query, q: 'abc' });
  });

  it('removes a filter set to nothing, and a clear drops the term and every filter', () => {
    expect(filtersWith({ a: '1', b: '2' }, 'a', null)).toEqual({ b: '2' });
    expect(filtersWith({ a: '1' }, 'a', '')).toEqual({});
    expect(model.next({ ...query, q: 'abc' }, { kind: 'clear' })).toEqual({ ...query, q: '', filters: {} });
  });

  it('leaves the query it was given alone', () => {
    const before = JSON.stringify(query);
    model.next(query, { kind: 'filter', key: 'x', value: 'y' });
    expect(JSON.stringify(query)).toBe(before);
  });
});

describe('search', () => {
  it('is on offer in a view the source can search, and not in another', () => {
    expect([model.searchable({ view: 'open' }), model.searchable({ view: 'archive' }), model.searchable({ view: null })]).toEqual([true, false, true]);
    expect(searchableIn({ search: false }, null)).toBe(false);
  });

  it('starts at the minimum term, trimmed, and only where it can search', () => {
    expect(MIN_SEARCH).toBe(2);
    expect([model.searching({ view: 'open', q: 'a' }), model.searching({ view: 'open', q: ' ab ' }), model.searching({ view: 'archive', q: 'abc' })]).toEqual([false, true, false]);
    expect(searchingIn({ search: true }, { view: null, q: 'abc' }, 4)).toBe(false);
  });
});

describe('what there is to draw', () => {
  it('is nothing with no views to switch, no search and no filter', () => {
    expect(new FilterBarModel({ views: [{ id: 'x', label: 'X' }] }).empty({ view: 'x' })).toBe(true);
    expect(model.empty({ view: 'open' })).toBe(false);
    expect(new FilterBarModel({ searchable: true }).empty({ view: null })).toBe(false);
  });
});

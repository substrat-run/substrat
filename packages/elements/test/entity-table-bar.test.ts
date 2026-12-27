// @vitest-environment jsdom
/** The table's toolbar is the filter bar: one owner of the query, and a screen's value wins. */
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import type { SubEntityTable } from '../src/entity-table.js';
import type { Page, TableQuery, TableSource } from '../src/entity-table-model.js';

type Row = { id: string };
const flush = () => new Promise((resolve) => setTimeout(resolve, 0));
const page = (ids: string[]): Page<Row> => ({ entries: ids.map((id) => ({ id })), next: null, total: ids.length });

beforeAll(async () => {
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
  vi.stubGlobal('IntersectionObserver', class { observe() {} disconnect() {} });
  vi.stubGlobal('CSS', { escape: (s: string) => s });
  await import('../src/entity-table.js');
});

afterEach(() => document.body.replaceChildren());

async function table(reads: TableQuery[]) {
  const source: TableSource<Row> = {
    read: async (query) => (reads.push(query), page(['a'])),
    follow: async () => page([]),
    search: async () => ({ results: [], capped: false }),
  };
  const el = document.createElement('sub-entity-table') as SubEntityTable<Row>;
  Object.assign(el, {
    columns: [{ key: 'id', label: 'Id' }],
    source,
    views: [{ id: 'open', label: 'Open' }, { id: 'all', label: 'All' }],
    filters: [{ key: 'status', label: 'Status', options: [{ value: 'a', label: 'A' }] }],
  });
  document.body.append(el);
  for (let i = 0; i < 4; i++) {
    await flush();
    await el.updateComplete;
  }
  return el;
}

const settle = async (el: SubEntityTable<Row>) => {
  for (let i = 0; i < 4; i++) {
    await flush();
    await el.updateComplete;
  }
};

describe('the table’s toolbar', () => {
  it('is a filter bar over the table’s own query, and a change in it reads once', async () => {
    const reads: TableQuery[] = [];
    const el = await table(reads);
    const bar = el.shadowRoot!.querySelector('sub-filter-bar') as HTMLElement & { query: TableQuery };
    expect(bar.query).toMatchObject({ view: 'open', filters: {} });
    const select = bar.shadowRoot!.querySelector<HTMLElement & { value: string }>('wa-select')!;
    select.value = 'a';
    select.dispatchEvent(new Event('change', { bubbles: true }));
    await settle(el);
    expect(reads.map((r) => r.filters)).toEqual([{}, { status: 'a' }]);
  });

  it('keeps the bar’s event inside: a screen hears the table’s own sub-query-change, not the bar’s', async () => {
    const el = await table([]);
    const heard: string[] = [];
    for (const name of ['sub-filter-change', 'sub-query-change']) document.body.addEventListener(name, () => heard.push(name));
    const bar = el.shadowRoot!.querySelector('sub-filter-bar')!;
    const group = bar.shadowRoot!.querySelector<HTMLElement & { value: string }>('wa-radio-group')!;
    group.value = 'all';
    group.dispatchEvent(new Event('change', { bubbles: true }));
    await settle(el);
    expect(heard).toEqual(['sub-query-change']);
  });

  it('takes a query a screen sets afterwards, applying only what differs, and the echo changes nothing', async () => {
    const reads: TableQuery[] = [];
    const el = await table(reads);
    el.query = { view: 'all', filters: { status: 'a' } };
    await settle(el);
    expect(reads.map((r) => [r.view, r.filters])).toEqual([['open', {}], ['all', { status: 'a' }]]);
    el.query = { view: 'all', filters: { status: 'a' } };
    await settle(el);
    expect(reads).toHaveLength(2);
  });
});

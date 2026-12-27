// @vitest-environment jsdom
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import type { SubFilterBar } from '../src/filter-bar.js';
import type { TableQuery } from '../src/entity-table-model.js';

const flush = (ms = 0) => new Promise((resolve) => setTimeout(resolve, ms));

beforeAll(async () => {
  await import('../src/filter-bar.js');
});

afterEach(() => document.body.replaceChildren());

async function bar(props: Partial<SubFilterBar> = {}): Promise<{ el: SubFilterBar; sent: Array<{ query: TableQuery; change: { kind: string } }> }> {
  const el = document.createElement('sub-filter-bar') as SubFilterBar;
  Object.assign(el, {
    views: [{ id: 'open', label: 'Open' }, { id: 'all', label: 'All' }],
    filters: [{ key: 'status', label: 'Status', options: [{ value: 'a', label: 'A' }] }],
    searchable: true,
    debounce: 5,
    query: { view: 'open', filters: {}, q: '' },
    ...props,
  });
  const sent: Array<{ query: TableQuery; change: { kind: string } }> = [];
  el.addEventListener('sub-filter-change', (e) => sent.push((e as CustomEvent).detail));
  document.body.append(el);
  await el.updateComplete;
  return { el, sent };
}

const root = (el: SubFilterBar) => el.shadowRoot!;
const typed = (el: SubFilterBar, value: string) => {
  const input = root(el).querySelector<HTMLElement & { value: string }>('wa-input')!;
  input.value = value;
  input.dispatchEvent(new Event('input', { bubbles: true }));
};

describe('<sub-filter-bar>', () => {
  it('draws what it is given: the views, a search box, a select per filter', async () => {
    const { el } = await bar();
    expect(root(el).querySelectorAll('wa-radio').length).toBe(2);
    expect(root(el).querySelector('wa-input')).not.toBeNull();
    expect(root(el).querySelectorAll('wa-select').length).toBe(1);
    const none = await bar({ views: [], filters: [], searchable: false });
    expect(root(none.el).querySelector('wa-radio-group, wa-input, wa-select')).toBeNull();
  });

  it('keeps no state of its own: a change is the next query for the owner, and the query it was given is left as it was', async () => {
    const { el, sent } = await bar({ query: { view: 'open', filters: { status: 'a' }, q: '', sort: 'name', order: 'desc', limit: 25 } });
    const select = root(el).querySelector<HTMLElement & { value: string }>('wa-select')!;
    select.value = '';
    select.dispatchEvent(new Event('change', { bubbles: true }));
    expect(sent).toHaveLength(1);
    expect(sent[0]!.query).toMatchObject({ view: 'open', filters: {}, sort: 'name', order: 'desc', limit: 25 });
    expect((el.query as TableQuery).filters).toEqual({ status: 'a' });
  });

  it('sends a view change', async () => {
    const { el, sent } = await bar();
    const group = root(el).querySelector<HTMLElement & { value: string }>('wa-radio-group')!;
    group.value = 'all';
    group.dispatchEvent(new Event('change', { bubbles: true }));
    expect(sent[0]!.change).toEqual({ kind: 'view', view: 'all' });
    expect(sent[0]!.query.view).toBe('all');
  });

  it('sends a typed term once, after the debounce, not on every key', async () => {
    const { el, sent } = await bar();
    typed(el, 'a');
    typed(el, 'ab');
    typed(el, 'abc');
    expect(sent).toHaveLength(0);
    await flush(30);
    expect(sent.map((s) => s.change)).toEqual([{ kind: 'search', q: 'abc' }]);
  });

  it('drops a term still being typed when the owner’s query changes under it', async () => {
    const { el, sent } = await bar({ debounce: 20 });
    typed(el, 'abc');
    el.query = { view: 'open', filters: {}, q: 'other' };
    await el.updateComplete;
    await flush(40);
    expect(sent).toHaveLength(0);
  });

  it('pauses filters while a search is on, by the term or by the owner’s say', async () => {
    const select = (el: SubFilterBar) => root(el).querySelector('wa-select') as HTMLElement;
    const searching = await bar({ query: { view: 'open', filters: {}, q: 'abc' } });
    expect(select(searching.el).hasAttribute('disabled')).toBe(true);
    const short = await bar({ query: { view: 'open', filters: {}, q: 'a' } });
    expect(select(short.el).hasAttribute('disabled')).toBe(false);
    const told = await bar({ query: { view: 'open', filters: {}, q: 'a' }, searching: true });
    expect(select(told.el).hasAttribute('disabled')).toBe(true);
  });

  it('has no search box in a view the search does not cover', async () => {
    const { el } = await bar({ searchViews: ['all'] });
    expect(root(el).querySelector('wa-input')).toBeNull();
  });

  it('does not drop what was typed on after a send when the owner, answering later, hands the sent term back', async () => {
    const { el, sent } = await bar({ debounce: 60 });
    // An owner that applies a change a moment later, as a store or the URL does.
    el.addEventListener('sub-filter-change', (e) => {
      const { query } = (e as CustomEvent<{ query: TableQuery }>).detail;
      setTimeout(() => (el.query = query), 20);
    });
    typed(el, 'ab');
    await flush(65);
    expect(sent.map((s) => s.change)).toEqual([{ kind: 'search', q: 'ab' }]);
    typed(el, 'abc');
    await flush(30);
    // The echo of 'ab' has landed by now; 'abc' is still on its way, and still in the field.
    expect(((el.query as TableQuery).q)).toBe('ab');
    await el.updateComplete;
    expect((root(el).querySelector('wa-input') as HTMLElement & { value: string }).value).toBe('abc');
    await flush(60);
    expect(sent.map((s) => (s.change as { q?: string }).q)).toEqual(['ab', 'abc']);
  });
});

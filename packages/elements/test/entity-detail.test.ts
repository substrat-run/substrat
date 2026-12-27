// @vitest-environment jsdom
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import type { RelatedList, SubEntityDetail } from '../src/entity-detail.js';
import type { RowAction, TableSource } from '../src/entity-table-model.js';
import type { SubEntityTable } from '../src/entity-table.js';

interface Order {
  id: string;
  status: string;
  site: string;
}
interface Line {
  id: string;
}

const flush = () => new Promise((resolve) => setTimeout(resolve, 0));
const order: Order = { id: 'o1', status: 'open', site: '/sites/1' };

class Refusal extends Error {
  constructor(readonly status: number) {
    super('x');
  }
}

beforeAll(async () => {
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
  vi.stubGlobal('IntersectionObserver', class { observe() {} disconnect() {} });
  vi.stubGlobal('CSS', { escape: (s: string) => s });
  await import('../src/entity-detail.js');
});

afterEach(() => document.body.replaceChildren());

async function detail(props: Partial<SubEntityDetail<Order>>): Promise<SubEntityDetail<Order>> {
  const el = document.createElement('sub-entity-detail') as SubEntityDetail<Order>;
  Object.assign(el, {
    fields: [
      { key: 'status', label: 'Status', kind: 'badge' },
      { key: 'site', label: 'Site', href: (o: Order) => o.site },
    ],
    ...props,
  });
  document.body.append(el);
  await flush();
  await el.updateComplete;
  return el;
}

const root = (el: SubEntityDetail<Order>) => el.shadowRoot!;
const callout = (el: SubEntityDetail<Order>) => root(el).querySelector('wa-callout')?.textContent?.replace(/\s+/g, ' ').trim();

describe('<sub-entity-detail>', () => {
  it('draws the fields as label/value pairs, in the table’s cell markup', async () => {
    const el = await detail({ record: order });
    expect([...root(el).querySelectorAll('dt')].map((dt) => dt.textContent)).toEqual(['Status', 'Site']);
    expect(root(el).querySelector('dd wa-badge')?.textContent).toBe('open');
    expect(root(el).querySelector('dd a')?.getAttribute('href')).toBe('/sites/1');
  });

  it('draws a link whose address would run script as plain text', async () => {
    const el = await detail({ record: { ...order, site: 'javascript:alert(1)' } });
    expect(root(el).querySelector('dd a')).toBeNull();
    expect(root(el).querySelectorAll('dd')[1]!.textContent).toBe('javascript:alert(1)');
  });

  it.each([
    [404, 'This record was not found.'],
    [403, 'You may not see this.'],
    [500, 'Could not load.'],
  ])('says a %s in its own words', async (status, said) => {
    const el = await detail({ load: () => Promise.reject(new Refusal(status)) });
    expect(callout(el)).toContain(said);
    expect(root(el).querySelector('dl')).toBeNull();
  });

  it('offers to try a failed read again', async () => {
    let reads = 0;
    const el = await detail({ load: async () => (++reads === 1 ? Promise.reject(new Refusal(500)) : order) });
    (root(el).querySelector('wa-button') as HTMLElement).click();
    await flush();
    await el.updateComplete;
    expect(reads).toBe(2);
    expect(root(el).querySelector('dd wa-badge')?.textContent).toBe('open');
  });

  it('says it is loading while it reads, as a status', async () => {
    const el = document.createElement('sub-entity-detail') as SubEntityDetail<Order>;
    el.load = () => new Promise(() => undefined);
    document.body.append(el);
    await el.updateComplete;
    expect(root(el).querySelector('[role=status]')?.textContent).toContain('Loading');
    expect(root(el).querySelector('section')?.getAttribute('aria-busy')).toBe('true');
  });

  it('runs an action on the record, reads again and says it is done', async () => {
    const done: unknown[] = [];
    const run = vi.fn(async () => undefined);
    const actions: RowAction<Order>[] = [{ id: 'close', label: 'Close', run }];
    const el = await detail({ record: order, actions, heading: 'Order 1' });
    el.addEventListener('sub-action-done', (e) => done.push((e as CustomEvent).detail));
    (root(el).querySelector('header wa-button') as HTMLElement).click();
    await flush();
    expect(run).toHaveBeenCalledWith(order);
    expect(done).toEqual([{ action: 'close', record: order }]);
  });

  it('shows a refused action above the record, which stays', async () => {
    const actions: RowAction<Order>[] = [{ id: 'close', label: 'Close', run: async () => Promise.reject(new Refusal(403)) }];
    const el = await detail({ record: order, actions });
    (root(el).querySelector('header wa-button') as HTMLElement).click();
    await flush();
    await el.updateComplete;
    expect(callout(el)).toContain('You may not do that.');
    expect(root(el).querySelector('dd wa-badge')).not.toBeNull();
  });

  it('draws each related list as an embedded table over its own read, the same one on a redraw', async () => {
    const source: TableSource<Line> = { read: async () => ({ entries: [], next: null, total: 0 }), follow: async () => ({ entries: [], next: null, total: 0 }) };
    const make = vi.fn(() => source);
    const related: RelatedList<Order, Line>[] = [
      { id: 'lines', label: 'Lines', columns: [{ key: 'id', label: 'Id' }], source: make },
      { id: 'refunds', label: 'Refunds', columns: [], source: make, when: (o) => o.status === 'closed' },
    ];
    const el = await detail({ record: order, related });
    const tables = [...root(el).querySelectorAll('sub-entity-table')] as SubEntityTable<Line>[];
    expect(tables.map((t) => t.label)).toEqual(['Lines']);
    expect(tables[0]!.source).toBe(source);
    el.heading = 'Again';
    await el.updateComplete;
    expect(make).toHaveBeenCalledTimes(1);
  });

  it('draws only the newest read: a slower answer for the load it replaced lands nowhere', async () => {
    const answers: Record<string, (o: Order) => void> = {};
    const slow = (id: string) => () => new Promise<Order>((resolve) => (answers[id] = resolve));
    const el = await detail({ load: slow('first') });
    el.load = slow('second');
    await el.updateComplete;
    answers['second']!({ ...order, status: 'second' });
    await flush();
    await el.updateComplete;
    answers['first']!({ ...order, status: 'first' });
    await flush();
    await el.updateComplete;
    expect(root(el).querySelector('dd wa-badge')?.textContent).toBe('second');
  });
});

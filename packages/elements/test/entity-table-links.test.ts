// @vitest-environment jsdom
/** A table cell's link goes through the one address rule the detail's fields follow. */
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import type { SubEntityTable } from '../src/entity-table.js';

type Row = { id: string; to: string };
const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

beforeAll(async () => {
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
  vi.stubGlobal('IntersectionObserver', class { observe() {} disconnect() {} });
  vi.stubGlobal('CSS', { escape: (s: string) => s });
  await import('../src/entity-table.js');
});

afterEach(() => document.body.replaceChildren());

async function cells(rows: Row[]): Promise<HTMLElement[]> {
  const el = document.createElement('sub-entity-table') as SubEntityTable<Row>;
  Object.assign(el, {
    columns: [{ key: 'id', label: 'Id' }, { key: 'to', label: 'To', href: (r: Row) => r.to }],
    source: { read: async () => ({ entries: rows, next: null, total: rows.length }), follow: async () => ({ entries: [], next: null, total: 0 }) },
  });
  document.body.append(el);
  for (let i = 0; i < 4; i++) {
    await flush();
    await el.updateComplete;
  }
  return [...el.shadowRoot!.querySelectorAll<HTMLElement>('tbody tr td:nth-child(2)')];
}

describe('a table cell’s link', () => {
  it.each(['#/lists/1', '/lists/1', 'https://example.com/x', 'mailto:a@b.c', 'tel:+4612345'])('is drawn for %s', async (to) => {
    const [cell] = await cells([{ id: 'a', to }]);
    expect(cell!.querySelector('a')?.getAttribute('href')).toBe(to);
  });

  it.each(['javascript:alert(1)', ' JavaScript:alert(1)', 'data:text/html,x', 'vbscript:x'])('is not drawn for %s, whose text stays', async (to) => {
    const [cell] = await cells([{ id: 'a', to }]);
    expect(cell!.querySelector('a')).toBeNull();
    expect(cell!.textContent).toBe(to);
  });
});

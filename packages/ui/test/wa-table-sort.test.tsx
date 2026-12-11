// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';
import type { SubEntityTable } from '@substrat-run/elements';
import { Table, sortRows } from '../src/wa/Table';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

it('sorts a row without a value last, either way round', () => {
  const rows = [{ v: null }, { v: 2 }, { v: 10 }];
  expect(sortRows(rows, (r) => r.v, 'asc').map((r) => r.v)).toEqual([2, 10, null]);
  expect(sortRows(rows, (r) => r.v, 'desc').map((r) => r.v)).toEqual([10, 2, null]);
});

it('starts from the given sort, reads every page in the sort asked for, and reports a changed one', async () => {
  const container = document.createElement('div');
  const root = createRoot(container);
  const onSort = vi.fn();
  act(() =>
    root.render(
      <Table paged rows={[{ n: 2 }, { n: 1 }, { n: 3 }]} columns={[{ header: 'N', key: 'n', sort: (r) => r.n }]} sort={{ header: 'N', order: 'desc' }} onSort={onSort} />,
    ),
  );
  const table = container.querySelector('sub-entity-table') as SubEntityTable<{ row: { n: number } }>;
  expect(table.query).toMatchObject({ sort: 'N', order: 'desc' });
  const asked = { sort: 'N', order: 'desc', limit: 2 } as Parameters<NonNullable<typeof table.source>['read']>[0];
  const first = await table.source!.read(asked);
  const second = await table.source!.follow(first.next!);
  expect([...first.entries, ...second.entries].map((l) => l.row.n)).toEqual([3, 2, 1]);

  table.dispatchEvent(new CustomEvent('sub-query-change', { detail: { query: { sort: null, order: 'asc' } } }));
  expect(onSort).toHaveBeenCalledWith(null);
  act(() => root.unmount());
});

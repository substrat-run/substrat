import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it, vi } from 'vitest';
import type { Scope } from '@substrat-run/contracts';
import { createApi } from '../src/lib/api';
import { BackupDialog } from '../src/patterns/ScopeActionDialog';
import { BackupsCard } from '../src/patterns/BackupsCard';
import { Scopes } from '../src/views/Scopes';

const history = vi.hoisted(() => vi.fn((_load: unknown, _deps: readonly unknown[]) => ({
  state: { state: 'ok', value: [{ capturedAt: 'latest-manual-copy', size: 12, tables: 0 }] },
  reload: vi.fn(),
})));
vi.mock('../src/components', async real => {
  const ui = await real<typeof import('../src/components')>();
  return {
    ...ui,
    useRequest: history,
    // The custom table normally renders its cells only after mounting.
    Table: (props: React.ComponentProps<typeof ui.Table>) => props.label === 'Backups'
      ? <>{props.columns.map(c => <span key={c.header}>{c.render?.(props.rows[0], 0)}</span>)}</>
      : <ui.Table {...props} />,
  };
});

it('keeps the list and backup history free of destructive actions and explains which scopes are included', () => {
  vi.stubGlobal('window', { location: { search: '?status=all' } });
  try {
    const parent = { id: 'a', tenantId: 't', slug: 'parent', name: 'Parent', jurisdiction: 'global', status: 'active',
      kind: 'main', parentScopeId: null, forkedFrom: null, expiresAt: null } as Scope;
    const child = { ...parent, id: 'b', slug: 'child', parentScopeId: parent.id, status: 'archived', archivedAt: '2026-01-01T00:00:00.000Z' } as Scope;
    const context = {
      api: createApi(null), tenants: new Map(), scopes: [parent, child],
      retention: { archivedScopeDays: 0, scopeBackupDays: 0 },
      runs: { run: null, start: vi.fn(), stop: vi.fn(), close: vi.fn() },
    };
    const list = renderToStaticMarkup(<Scopes {...context} hostnames={[]} onOpen={vi.fn()} />);
    const card = renderToStaticMarkup(<BackupsCard {...context} scope={parent} />);
    expect(card).toContain('latest-manual-copy');
    expect(card).toContain('Unconfirmed');
    expect(card).toContain('Age unknown');
    renderToStaticMarkup(<BackupsCard {...context} scope={child} />);
    const archivedKey = history.mock.lastCall?.[1];
    renderToStaticMarkup(<BackupsCard {...context} scope={{ ...child, status: 'reaped' }} />);
    expect(history.mock.lastCall?.[1]).not.toEqual(archivedKey);
    const dialog = renderToStaticMarkup(<BackupDialog {...context} asked={[parent]} onClose={vi.fn()} />);
    expect(list).toContain('Back up');
    for (const html of [card, dialog]) {
      expect(html).toContain('next sweep can remove this backup');
      expect(html).toContain('/child');
    }
    expect(dialog).toContain('Back up 1');
    expect(dialog).toContain('Select them explicitly');
    expect(list + card + dialog).not.toMatch(/>(?:Archive|Delete|Restore|Reap|Erase|Prune)\b/i);
  } finally {
    vi.unstubAllGlobals();
  }
});

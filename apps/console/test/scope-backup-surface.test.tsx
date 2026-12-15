import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it, vi } from 'vitest';
import type { Scope } from '@substrat-run/contracts';
import { createApi } from '../src/lib/api';
import { BackupDialog } from '../src/patterns/ScopeActionDialog';
import { BackupsCard } from '../src/patterns/BackupsCard';
import { Scopes } from '../src/views/Scopes';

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

import { describe, expect, it } from 'vitest';
import type { Scope, VerticalVersion } from '@substrat-run/contracts';
import { buildPackagesList } from '../src/build-packages-list.js';

const scope = (over: Record<string, unknown>) =>
  ({ status: 'active', vertical: 'acme', verticalVersionId: null, servingRef: null, ...over }) as unknown as Scope;
const version = (id: string, createdAt: string, packages?: { name: string; version: string }[]) =>
  ({ id, version: `v-${id}`, createdAt, origin: packages ? { source: 'cli', packages } : null }) as unknown as VerticalVersion;

describe('buildPackagesList', () => {
  it('groups active scopes by the version they run, oldest first, and reads absent as null', async () => {
    const versions: Record<string, VerticalVersion> = {
      new: version('new', '2026-06-01T00:00:00Z', [{ name: '@substrat-run/kernel', version: '0.3.0' }]),
      old: version('old', '2026-01-01T00:00:00Z'),
    };
    const rows = await buildPackagesList(
      [
        scope({ verticalVersionId: 'new' }),
        scope({ verticalVersionId: 'old' }),
        scope({ verticalVersionId: 'old' }),
        scope({ verticalVersionId: 'old', status: 'archived' }),
        scope({ verticalVersionId: 'new', vertical: null }),
      ],
      new Map(),
      async (_app, id) => versions[id],
    );
    expect(rows.map((r) => [r.versionId, r.scopes, r.packages])).toEqual([
      ['old', 2, null],
      ['new', 1, [{ name: '@substrat-run/kernel', version: '0.3.0' }]],
    ]);
  });

  it('keeps a scope with no readable version, first', async () => {
    const rows = await buildPackagesList(
      [scope({ verticalVersionId: 'gone' }), scope({ verticalVersionId: null })],
      new Map(),
      async () => { throw new Error('unreadable'); },
    );
    expect(rows.map((r) => [r.versionId, r.version, r.packages])).toEqual([[null, null, null], ['gone', null, null]]);
  });

  it('groups a scope on a serving script under the version that script serves, not the one it is bound to', async () => {
    const versions: Record<string, VerticalVersion> = {
      old: version('old', '2026-01-01T00:00:00Z'),
      served: version('served', '2026-06-01T00:00:00Z', [{ name: '@substrat-run/kernel', version: '0.3.0' }]),
    };
    const rows = await buildPackagesList(
      [scope({ verticalVersionId: 'old', servingRef: 'acme-serving' }), scope({ verticalVersionId: 'old' })],
      new Map([['acme', { ref: 'acme-serving', versionId: 'served' }]]),
      async (_app, id) => versions[id],
    );
    expect(rows.map((r) => [r.versionId, r.scopes])).toEqual([['old', 1], ['served', 1]]);
  });
});

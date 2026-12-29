import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { platformActorId, scopeId, tenantId } from '@substrat-run/contracts';
import { ulid, UNSAFE_allowAllChecker } from '@substrat-run/kernel';
import { directoryRestoreSuite, erasureMod } from '@substrat-run/contract-tests';
import { SqliteScopeHost } from '../src/index.js';
import { readDirectoryFile } from './directory-file.js';

/**
 * #1912 on the pure adapter: `restoreDirectory` builds every directory table from this code's
 * schema and takes only the dump's rows. Each case gets a host over a directory file of its own,
 * and reads that file through its own connection, so an export's access-log row never enters a
 * comparison.
 */
const staff = platformActorId.parse('01JZ00000000000000000000ST');

directoryRestoreSuite('adapter-sqlite', {
  open: async () => {
    const dir = mkdtempSync(join(tmpdir(), 'directory-restore-tables-'));
    const host = new SqliteScopeHost({ dir });
    return {
      snapshot: async () => readDirectoryFile(dir).filter((t) => !t.name.startsWith('private_continuation_') && t.name !== 'private_owed_scope_erasures' && t.name !== 'private_scope_erasure_log'),
      restore: (tables) => host.admin.restoreDirectory(staff, { capturedAt: '2026-09-29T00:00:00.000Z', tables }),
      restorePaged: (pages) =>
        host.admin.restoreDirectoryPaged!(staff, {
          capturedAt: '2026-09-29T00:00:00.000Z',
          // The suite restores over the directory it populated.
          overwrite: true,
          pages: (async function* () {
            yield* pages;
          })(),
        }),
      registerVertical: (slug) => host.admin.registerVertical(staff, { slug, name: slug, source: 'builtin' }),
      // The restore runs #1764's split itself, before it returns.
      settle: async () => {},
      close: async () => {
        await host.close();
        rmSync(dir, { recursive: true, force: true });
      },
    };
  },
});

// A load's owed erasures (PR 1's marks) live in the directory but never in a dump. The scopes' own files
// are not replaced by a directory restore, so what a load brought back into them is still there: the
// marks have to outlive the replace, whole and paged.
it.each(['whole', 'paged'] as const)('the erasures a load left a scope owing outlive a directory restore (%s)', async (how) => {
  const dir = mkdtempSync(join(tmpdir(), 'directory-restore-owed-'));
  const host = new SqliteScopeHost({ dir });
  try {
    const directory = (host as unknown as { directory: { prepare(sql: string): { run(...a: unknown[]): unknown; all(...a: unknown[]): unknown[] } } }).directory;
    directory.prepare('INSERT INTO private_owed_scope_erasures (scope_id, subject_id, owed_at) VALUES (?, ?, ?)').run('scope-a', 'subject-a', '2026-09-20T00:00:00.000Z');
    // And the scope's recent erasures (#37), which every load into it owes.
    directory.prepare('INSERT INTO private_scope_erasure_log (scope_id, subject_id, at) VALUES (?, ?, ?)').run('scope-a', 'subject-b', '2026-09-21T00:00:00.000Z');
    const tables = readDirectoryFile(dir).filter((t) => !t.name.startsWith('private_'));
    if (how === 'whole') await host.admin.restoreDirectory(staff, { capturedAt: '2026-09-29T00:00:00.000Z', tables });
    else {
      await host.admin.restoreDirectoryPaged!(staff, {
        capturedAt: '2026-09-29T00:00:00.000Z',
        overwrite: true,
        pages: (async function* () {
          yield tables;
        })(),
      });
    }
    expect(directory.prepare('SELECT scope_id, subject_id, owed_at FROM private_owed_scope_erasures').all()).toEqual([
      { scope_id: 'scope-a', subject_id: 'subject-a', owed_at: '2026-09-20T00:00:00.000Z' },
    ]);
    expect(directory.prepare('SELECT scope_id, subject_id, at FROM private_scope_erasure_log').all()).toEqual([
      { scope_id: 'scope-a', subject_id: 'subject-b', at: '2026-09-21T00:00:00.000Z' },
    ]);
  } finally {
    await host.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

// End to end: a copy of the scope taken before an erasure is fenced by the epoch it
// read. Restoring the directory from before the erasure must not bring that epoch back: the copy would
// count as taken after it.
it('an erasure, then the directory restored from before it: a copy from before the erasure no longer counts', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'directory-restore-epoch-'));
  const host = new SqliteScopeHost({ dir, checker: UNSAFE_allowAllChecker });
  try {
    host.registerModule(erasureMod);
    const t = tenantId.parse(ulid());
    const s = scopeId.parse(ulid());
    await host.admin.createTenant(staff, { id: t, slug: `epoch-${t.toLowerCase()}`, name: 'Epoch' });
    await host.admin.grantEntitlement(staff, t, 'erasure');
    await host.provisionScope(staff, { tenantId: t, scopeId: s, vertical: 'erasure-vertical' });
    await host.admin.activateScope(staff, t, s);
    // The copy: taken now, at this epoch.
    const copyEpoch = await host.admin.scopeErasureEpoch(staff, t, s);
    const before = await host.admin.exportDirectory(staff);
    // As the platform's erasure route does: fenced by the scope state it read, which moves the epoch.
    await host.admin.shredSubject(staff, t, s, ulid(), { versionId: null, servingRef: null, epoch: copyEpoch, copyCount: 0 });
    const erasedAt = await host.admin.scopeErasureEpoch(staff, t, s);
    expect(erasedAt).toBeGreaterThan(copyEpoch);

    await host.admin.restoreDirectory(staff, before);
    // Past both: neither the copy's epoch nor the erasure's comes back.
    expect(await host.admin.scopeErasureEpoch(staff, t, s)).toBe(erasedAt + 1);
  } finally {
    await host.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

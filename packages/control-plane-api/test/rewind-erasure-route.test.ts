import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { SqliteScopeHost } from '@substrat-run/adapter-sqlite';
import { ulid } from '@substrat-run/kernel';
import { platformActorId, scopeId, tenantId, type ScopeBackup } from '@substrat-run/contracts';
import { DEV_ACTOR_HEADER, UNSAFE_devPlatformActorAuth, type ScopeBackupStore } from '../src/index.js';
import { createControlPlaneApi } from './setup/build-fixtures.js';

/**
 * #37: the rewind route hands the host what it judges a rewind across an erasure by: the bookmark's
 * recorded time, and the newest restorable copy from before it, which the refusal names as the way out
 * (null: none is held). The host's judgement itself is the kernel's and each adapter's to test.
 */
describe('the rewind route hands the host the bookmark time and the copy from before the promote', () => {
  const staff = platformActorId.parse(ulid());
  const headers = { [DEV_ACTOR_HEADER]: staff, 'content-type': 'application/json' };
  const takenAt = '2026-12-01T12:00:00.000Z';
  let copies: ScopeBackup[] = [];
  let dir: string;
  let host: SqliteScopeHost;
  let app: ReturnType<typeof createControlPlaneApi>;
  beforeAll(() => {
    dir = mkdtempSync(join(tmpdir(), 'cp-rewind-erasure-'));
    host = new SqliteScopeHost({ dir });
    const scopeBackups = { list: async () => copies } as unknown as ScopeBackupStore;
    app = createControlPlaneApi({ host, authenticate: UNSAFE_devPlatformActorAuth(), scopeBackups });
  });
  afterAll(async () => {
    await host.close();
    rmSync(dir, { recursive: true, force: true });
  });

  it('passes the time and the newest restorable copy at or before it, and null when there is none', async () => {
    const t = tenantId.parse(ulid());
    const s = scopeId.parse(ulid());
    await host.admin.createTenant(staff, { id: t, slug: `rewind-${t.toLowerCase()}`, name: 'Rewind' });
    await host.provisionScope(staff, { tenantId: t, scopeId: s });
    vi.spyOn(host.admin, 'scopeMigrationBookmarks').mockResolvedValue([{ bookmark: 'bm', takenAt, pending: [] }]);
    const rewind = vi.spyOn(host.admin, 'rewindScope').mockResolvedValue({ rewindingTo: 'bm' });
    const copy = (capturedAt: string, tables = 3) => ({ tenantId: t, scopeId: s, vertical: null, capturedAt, size: 10, tables });
    const post = () => app.request(`/tenants/${t}/scopes/${s}/rewind`, { method: 'POST', headers, body: JSON.stringify({ bookmark: 'bm', force: true }) });

    copies = [copy('2026-11-30T00:00:00.000Z'), copy('2026-12-01T11:59:00.000Z'), copy('2026-12-01T11:59:30.000Z', 0), copy('2026-12-01T12:05:00.000Z')];
    expect((await post()).status).toBe(200);
    expect(rewind.mock.calls.at(-1)?.[4]).toMatchObject({ force: true, bookmarkTakenAt: takenAt, promoteCopy: { capturedAt: '2026-12-01T11:59:00.000Z' } });

    copies = [copy('2026-12-01T12:05:00.000Z')];
    expect((await post()).status).toBe(200);
    expect(rewind.mock.calls.at(-1)?.[4]).toMatchObject({ bookmarkTakenAt: takenAt, promoteCopy: null });
  });
});

import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import { describe, expect, it } from 'vitest';
import { platformActorId, scopeId, tenantId } from '@substrat-run/contracts';
import { ulid } from '@substrat-run/kernel';
import { SqliteScopeHost } from '../src/index.js';

/** #5537: the window prune deletes old admin-log rows, and the revision is read from that log. */
describe('a scope status revision over a pruned admin log', () => {
  it('still moves when the status changes after old rows were deleted', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'substrat-scope-revisions-'));
    const host = new SqliteScopeHost({ dir });
    try {
      const staff = platformActorId.parse(ulid());
      const t = tenantId.parse(ulid());
      const s = scopeId.parse(ulid());
      await host.admin.createTenant(staff, { id: t, slug: 'acme', name: 'Acme' });
      await host.provisionScope(staff, { tenantId: t, scopeId: s });
      await host.admin.activateScope(staff, t, s);
      const bounce = async () => {
        await host.admin.suspendScope(staff, t, s);
        await host.admin.unsuspendScope(staff, t, s);
      };
      const read = async () => (await host.admin.scopeLifecycleRevisions(staff, t, [s]))[s];
      await bounce();
      const confirmed = await read();

      // The two oldest of the three status-change rows, as a prune of the window takes them.
      const db = new Database(join(dir, '_directory.sqlite'));
      const deleted = db
        .prepare(
          `DELETE FROM _substrat_admin_log WHERE rowid IN (SELECT rowid FROM _substrat_admin_log
            WHERE scope_id = ? AND action IN ('activateScope', 'suspendScope', 'unsuspendScope') ORDER BY rowid LIMIT 2)`,
        )
        .run(s).changes;
      db.close();
      expect(deleted).toBe(2);
      expect(await read()).toBe(confirmed);

      await bounce();
      expect(await read()).not.toBe(confirmed);
    } finally {
      await host.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

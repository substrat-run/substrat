import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import { afterEach, describe, expect, it } from 'vitest';
import { moduleId, platformActorId, scopeId, tenantId } from '@substrat-run/contracts';
import { ulid } from '@substrat-run/kernel';
import { scheduleMod } from '@substrat-run/contract-tests';
import { SqliteScopeHost } from '../src/index.js';

const SCHED = moduleId.parse('@test/sched');

/**
 * K-70: the status read explains a module that is off (who switched it off, why, when) from the switch's
 * own record, never from the admin log, which may keep only a window. Staged as the window would: the
 * switch's admin rows are deleted from the directory, and the explanation stays.
 */
describe('who switched a module off outlives the admin rows that said so (K-70)', () => {
  let dir: string | undefined;
  afterEach(() => {
    if (dir) rmSync(dir, { recursive: true, force: true });
    dir = undefined;
  });

  it('explains an OFF module from its switch record once the admin log no longer holds the switch call', async () => {
    dir = mkdtempSync(join(tmpdir(), 'substrat-switched-off-by-'));
    const host = new SqliteScopeHost({ dir });
    host.registerModule(scheduleMod);
    const staff = platformActorId.parse(ulid());
    const t = tenantId.parse(ulid());
    const s = scopeId.parse(ulid());
    await host.admin.createTenant(staff, { id: t, slug: `off-by-${t.slice(-10).toLowerCase()}`, name: 'Off by' });
    await host.admin.grantEntitlement(staff, t, 'sched');
    await host.provisionScope(staff, { tenantId: t, scopeId: s });
    await host.admin.activateScope(staff, t, s);
    const node = { tenantId: t, scopeId: s };
    await host.admin.revokeFromSystem(staff, { moduleId: SCHED, node, reason: 'incident' });
    const [entry] = await host.admin.systemGrantsStatus!(staff, node);
    expect(entry).toMatchObject({ moduleId: SCHED, schedules: 'off', switchedOff: { actor: staff, reason: 'incident' }, recorded: 'off' });

    const directory = new Database(join(dir, '_directory.sqlite'));
    const pruned = directory.prepare(`DELETE FROM _substrat_admin_log WHERE action = 'revokeFromSystem'`).run();
    directory.close();
    expect(pruned.changes).toBeGreaterThan(0);
    expect(await host.admin.systemGrantsStatus!(staff, node)).toEqual([entry]);
    await host.close();
  });
});

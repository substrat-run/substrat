/**
 * A restore into a scope the load will owe erasures for moves the scope's erasure epoch once, BEFORE the load: a copy read
 * earlier stops counting, and a refused move stops the restore with nothing loaded. A restore owing nothing moves nothing.
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, expect, it } from 'vitest';
import { platformActorId, principalId, scopeId, tenantId } from '@substrat-run/contracts';
import { ulid, UNSAFE_allowAllChecker } from '@substrat-run/kernel';
import { erasureMod } from '@substrat-run/contract-tests';
import { SqliteScopeHost } from '../src/index.js';

const dir = mkdtempSync(join(tmpdir(), 'substrat-restore-epoch-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

it('moves the epoch once before a load that owes an erasure, refuses the load when the move is refused, and moves nothing when none is owed', async () => {
  const t = tenantId.parse(ulid());
  const s = scopeId.parse(ulid());
  const staff = platformActorId.parse(ulid());
  const alice = principalId.parse(ulid());
  const who = ulid();
  const host = new SqliteScopeHost({ dir, checker: UNSAFE_allowAllChecker });
  host.registerModule(erasureMod);
  const directory = (host as unknown as { directory: { exec(sql: string): void } }).directory;
  try {
    await host.admin.createTenant(staff, { id: t, slug: `epoch-${t.toLowerCase()}`, name: 'Epoch' });
    await host.admin.grantEntitlement(staff, t, 'erasure');
    await host.provisionScope(staff, { tenantId: t, scopeId: s, vertical: 'erasure-vertical' });
    await host.admin.activateScope(staff, t, s);
    const scope = await host.getScope(alice, t, s);
    await scope.invoke('erasure/put', { sql: 'INSERT INTO er_people (id, email, name) VALUES (?, ?, ?)', params: [who, 'p@example.test', 'Pat Person'] });
    const before = await host.admin.exportScope(staff, t, s);

    // Nothing erased yet: the load owes nothing, so the epoch stays.
    const e0 = await host.admin.scopeErasureEpoch(staff, t, s);
    await host.restoreScope(staff, t, s, before);
    expect(await host.admin.scopeErasureEpoch(staff, t, s)).toBe(e0);

    await host.admin.shredSubject(staff, t, s, who);
    const erased = await host.admin.scopeErasureEpoch(staff, t, s);

    // The move is refused: the restore is refused with the person still erased and nothing loaded.
    directory.exec("CREATE TRIGGER stop_bump BEFORE UPDATE OF erasure_epoch ON scopes BEGIN SELECT RAISE(ABORT, 'stopped'); END");
    await expect(host.restoreScope(staff, t, s, before)).rejects.toThrow();
    directory.exec('DROP TRIGGER stop_bump');
    expect(await host.admin.scopeErasureEpoch(staff, t, s)).toBe(erased);
    expect(await scope.invoke('erasure/read', { sql: 'SELECT email FROM er_people WHERE id = ?', params: [who] })).toEqual([{ email: null }]);

    // The load owes the erasure: the epoch moved once, before it, and the person is erased again.
    await host.restoreScope(staff, t, s, before);
    expect(await host.admin.scopeErasureEpoch(staff, t, s)).toBe(erased + 1);
    expect(await scope.invoke('erasure/read', { sql: 'SELECT email FROM er_people WHERE id = ?', params: [who] })).toEqual([{ email: null }]);
  } finally {
    await host.close();
  }
}, 15_000);

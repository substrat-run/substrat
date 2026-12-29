import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { platformActorId, scopeId, tenantId } from '@substrat-run/contracts';
import { runPlatformSweep, ulid, type FetchLike, type SweepRunInput } from '@substrat-run/kernel';
import { scheduleMod } from '@substrat-run/contract-tests';
import { SqliteScopeHost } from '../src/index.js';

/**
 * A pass over a REAL host: a schedule that ran leaves its row, one that was not due leaves none,
 * except the one pulse a scope gets in its window, which is what tells a dashboard the sweeper
 * reached it.
 */
describe('a swept schedule that is not due leaves no sweep-run row', () => {
  const dir = mkdtempSync(join(tmpdir(), 'substrat-not-due-'));
  const host = new SqliteScopeHost({ dir });
  const staff = platformActorId.parse(ulid());
  const t = tenantId.parse(ulid());
  const s = scopeId.parse(ulid());
  const recorded: SweepRunInput[] = [];

  const sweep = () =>
    runPlatformSweep(host, {
      actor: staff,
      fetch: (() => Promise.reject(new Error('unused'))) as unknown as FetchLike,
      sweepers: {},
      drainRetries: false,
      gcSnapshots: false,
      reconcileMigrations: false,
      recordSweepRun: async (e) => void recorded.push(e),
    });
  const at = (minute: number) => vi.setSystemTime(Date.UTC(2099, 0, 1, 10, minute, 0, 0));

  beforeAll(async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    host.registerModule(scheduleMod);
    await host.admin.createTenant(staff, { id: t, slug: `not-due-${t.toLowerCase()}`, name: 'Not due' });
    await host.admin.grantEntitlement(staff, t, 'sched');
    await host.provisionScope(staff, { tenantId: t, scopeId: s, vertical: 'sched-vertical' });
    await host.admin.activateScope(staff, t, s);
  });
  afterAll(async () => {
    vi.useRealTimers();
    await host.close();
    rmSync(dir, { recursive: true, force: true });
  });

  it('writes the run, then nothing outside the pulse window, then one pulse inside it', async () => {
    at(5); // outside the window
    await sweep();
    expect(recorded.length).toBeGreaterThan(0);
    expect(recorded.every((r) => r.outcome === 'ok')).toBe(true);
    recorded.length = 0;
    at(7); // nothing is due again, and the pass is outside the window
    expect((await sweep()).schedules).toMatchObject({ fired: 0, skipped: expect.any(Number) });
    expect(recorded).toEqual([]);
    // #37: an idle pass erases nobody, so it writes no row to the scope's erasure log.
    const directory = (host as unknown as { directory: { prepare(q: string): { get(...p: unknown[]): unknown } } }).directory;
    expect(directory.prepare('SELECT count(*) AS n FROM private_scope_erasure_log WHERE scope_id = ?').get(s), 'rows written to private_scope_erasure_log by an idle pass').toEqual({ n: 0 });
    at(10); // the window opens: one row for the scope, not one per schedule
    await sweep();
    expect(recorded).toHaveLength(1);
    expect(recorded[0]).toMatchObject({ kind: 'schedule', outcome: 'skipped', scopeId: s });
  });
});

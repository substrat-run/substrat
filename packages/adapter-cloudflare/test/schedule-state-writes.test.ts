/**
 * The schedule-state row is written only when what readers use changed — the time, the
 * status or the call that ran. A write costs a thousand times a read, so the row is read first.
 */
import { env, runInDurableObject } from 'cloudflare:test';
import { beforeAll, expect, it } from 'vitest';
import { platformActorId, principalId, scopeId, tenantId } from '@substrat-run/contracts';
import { listMod } from '@substrat-run/contract-tests';
import { ulid, UNSAFE_allowAllChecker, webCryptoSecretBox } from '@substrat-run/kernel';
import { CloudflareScopeHost } from './test-host.js';
import { warmControlPlane } from './do-warmup.js';

beforeAll(() => warmControlPlane(env.CONTROL_PLANE));

it('recordScheduleRun writes a row only when the time, the status or the call changed', async () => {
  const host = new CloudflareScopeHost({
    scope: env.SCOPE,
    controlPlane: env.CONTROL_PLANE,
    secretBox: webCryptoSecretBox('test-key', new Uint8Array(32).fill(7)),
    checker: UNSAFE_allowAllChecker,
  });
  host.registerModule(listMod);
  const staff = platformActorId.parse(ulid());
  const t = tenantId.parse(ulid());
  const s = scopeId.parse(ulid());
  await host.admin.createTenant(staff, { id: t, slug: `schedule-state-${ulid().toLowerCase()}`, name: 'Schedule state' });
  await host.admin.grantEntitlement(staff, t, 'list');
  await host.provisionScope(staff, { tenantId: t, scopeId: s, vertical: 'list-vertical' });
  try {
    await host.admin.activateScope(staff, t, s);
    await host.getScope(principalId.parse(ulid()), t, s);
    const writes = await runInDurableObject(env.SCOPE.get(env.SCOPE.idFromName(s)), async (instance, state) => {
      const sql = state.storage.sql;
      sql.exec('CREATE TABLE t_writes (n INTEGER)');
      for (const event of ['INSERT', 'UPDATE']) {
        sql.exec(`CREATE TRIGGER t_${event} AFTER ${event} ON _substrat_schedule_state BEGIN INSERT INTO t_writes VALUES (1); END`);
      }
      const record = (at: string, status: 'ok' | 'failed', call: string) =>
        (instance as unknown as { recordScheduleRun(...a: unknown[]): Promise<void> }).recordScheduleRun('t/op', at, status, 'schedule', call);
      await record('2026-01-01T00:00:00.000Z', 'ok', 'c1'); // new row: a write
      await record('2026-01-01T00:00:00.000Z', 'ok', 'c1'); // identical: none
      await record('2026-01-01T00:02:00.000Z', 'ok', 'c2'); // a later run: a write
      await record('2026-01-01T00:02:00.000Z', 'failed', 'c2'); // status moved: a write
      return (sql.exec('SELECT COUNT(*) AS n FROM t_writes').one() as { n: number }).n;
    });
    expect(writes).toBe(3);
  } finally {
    await host.admin.archiveScope(staff, t, s);
    await host.close();
  }
});

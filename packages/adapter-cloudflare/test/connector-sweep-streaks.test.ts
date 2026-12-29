import { env, runInDurableObject } from 'cloudflare:test';
import { beforeAll, describe, expect, it } from 'vitest';
import { connectorSweepAttemptsStatement, connectorSweepStreaksStatement, ulid } from '@substrat-run/kernel';
import type { ControlPlaneDO } from '../src/control-plane-do.js';
import { tenantDirectoryStub } from '../src/directory-objects.js';
import { seed } from './directory-split-fixture.js';
import { warmControlPlane } from './do-warmup.js';

/**
 * `listConnectorSweepStreaks` on the hosted directory: its statement reads the sweep record through an
 * index wherever it runs, leaves a skipped connection's history unread, and a cut-over tenant's
 * object is asked in batches.
 */
const SINCE = '2026-12-26T00:00:00.000Z';
/** The names the statements give the sweep table. */
const SWEEP_TABLE = ['o', 'ok', 'a', 'r', 'newest', 't'];

beforeAll(() => warmControlPlane(env.CONTROL_PLANE));

describe('the sweep-streak read', () => {
  const directory = () => env.CONTROL_PLANE.get(env.CONTROL_PLANE.idFromName(`sweep-streaks-${ulid()}`));

  it.each([
    ['the directory', directory],
    ['a tenant object', () => tenantDirectoryStub(env.TENANT_DIRECTORY, ulid(), 'global')],
  ] as const)('reads the sweep record through an index in %s', async (_where, stub) => {
    const statements = [
      connectorSweepStreaksStatement(['a', 'b'], SINCE, [{ id: 'i', unit: 'a', error: null, at: SINCE }]),
      connectorSweepAttemptsStatement(['a', 'b']),
    ];
    const steps = await runInDurableObject(stub() as DurableObjectStub, (_i, state) =>
      statements.flatMap(({ sql, params }) =>
        state.storage.sql.exec(`EXPLAIN QUERY PLAN ${sql}`, ...params).toArray().map((r) => String(r['detail']))));
    const ofTable = steps.filter((s) => SWEEP_TABLE.includes(/^(?:SCAN|SEARCH) (\w+)/.exec(s)?.[1] ?? ''));
    expect(new Set(ofTable.map((s) => s.split(' ')[1]))).toEqual(new Set(SWEEP_TABLE));
    for (const step of ofTable) {
      expect(step).toEqual(expect.stringMatching(/^SEARCH \w+ USING (COVERING )?INDEX (_substrat_sweep_runs_unit|sqlite_autoindex__substrat_sweep_runs_1) /));
    }
  });

  it('reads none of the history of a connection that is skipped on every pass', async () => {
    const rows = 1000;
    const read = await runInDurableObject(directory(), (_i, state) => {
      // Two connections with the same failed history; only what their newest row says differs.
      for (const [unit, newest] of [['skipped-since', 'skipped'], ['still-failing', 'failed']] as const) {
        state.storage.sql.exec(
          `WITH RECURSIVE n(i) AS (SELECT 0 UNION ALL SELECT i + 1 FROM n WHERE i < ?)
          INSERT INTO _substrat_sweep_runs (id, kind, unit, outcome, at)
          SELECT printf('%s-%06d', ?, i), 'connector', ?, CASE WHEN i = ? THEN ? ELSE 'failed' END,
            strftime('%Y-%m-%dT%H:%M:%fZ', ?, printf('+%d minutes', i)) FROM n`,
          rows, unit, unit, rows, newest, SINCE,
        );
      }
      return ['skipped-since', 'still-failing'].map((unit) => {
        const { sql, params } = connectorSweepStreaksStatement([unit], SINCE);
        const cursor = state.storage.sql.exec(sql, ...params);
        const listed = cursor.toArray().length;
        return { listed, rowsRead: cursor.rowsRead };
      });
    });
    expect(read[0]!.listed).toBe(0);
    expect(read[0]!.rowsRead).toBeLessThan(20);
    // The twin shows the count does see a history that is read.
    expect(read[1]!.listed).toBe(1);
    expect(read[1]!.rowsRead).toBeGreaterThan(rows);
  });

  it('asks each cut-over tenant once, at most eight of them at a time', async () => {
    const tenants = Array.from({ length: 20 }, () => ulid());
    // Two connections each: one question per tenant, not per connection.
    const connections = tenants.flatMap((tenantId) => [{ id: ulid(), tenantId }, { id: ulid(), tenantId }]);
    const seen = await runInDurableObject(directory(), async (instance) => {
      const asked: string[] = [];
      let inFlight = 0;
      let most = 0;
      Reflect.set(instance, 'ledgersCutOver', () => true);
      Reflect.set(instance, 'ledgerRead', async (tenantId: string) => {
        asked.push(tenantId);
        most = Math.max(most, ++inFlight);
        await new Promise((resolve) => setTimeout(resolve, 5));
        inFlight -= 1;
        return [];
      });
      await (instance as unknown as ControlPlaneDO).listConnectorSweepStreaks({ connections, succeededSince: SINCE });
      return { asked, most };
    });
    expect([...seen.asked].sort()).toEqual([...tenants].sort());
    expect(seen.most).toBe(8);
  });

  it('lists a moved tenant’s connection that was skipped and then attempted again', async () => {
    const directory = env.BACKFILL_CONTROL_PLANE.get(env.BACKFILL_CONTROL_PLANE.idFromName(`sweep-streaks-moved-${ulid()}`));
    const w = await runInDurableObject(directory, (_i, state) => {
      const seeded = seed(state.storage.sql);
      state.storage.sql.exec(`DELETE FROM directory_mirror_outbox`);
      return seeded;
    });
    for (let i = 0; i < 50 && (await directory.settleDirectoryBackfill())?.length !== 0; i++) await new Promise((r) => setTimeout(r, 10));
    for (let i = 0; i < 50; i++) {
      await directory.settleDirectoryVerify();
      const status = await directory.directoryVerifyStatus();
      if (status.enabled && status.phase === 'done') break;
      await new Promise((r) => setTimeout(r, 10));
    }
    await directory.settleDirectoryMirror();
    expect(await directory.cutOverTenantDirectory(w.t, 'on', 'staff:test')).toMatchObject({ row: { state: 'on' } });

    const hoursAgo = (hours: number) => new Date(Date.now() - hours * 3_600_000).toISOString();
    const [since, skippedAt, attemptedAt] = [hoursAgo(30), hoursAgo(2), hoursAgo(1)];
    const record = (n: number, kind: string, outcome: string, at: string, tenant: string | null, error: string | null) =>
      directory.recordSweepRun({
        id: `${w.connection}-${n}`, kind, unit: w.connection, outcome, tenant_id: tenant, scope_id: null, vertical: null, version: null,
        operation: 'sweep.connector:scrive', connection_id: w.connection, error, elapsed_ms: null, request_id: null, event_type: null,
        observed_at: null, platform_requests: null, at,
      } as never);
    const listed = () =>
      directory.listConnectorSweepStreaks({ connections: [{ id: w.connection, tenantId: w.t }], succeededSince: hoursAgo(24) });

    await record(1, 'connector', 'failed', since, w.t, 'refused');
    await record(2, 'connector', 'skipped', skippedAt, w.t, null);
    // The directory's copy of the outcome rows is dropped, so only the tenant's object can answer for them.
    await directory.settleDirectoryCutover();
    await runInDurableObject(directory, (_i, state) => {
      state.storage.sql.exec(`INSERT INTO directory_mirror_cutover_applying (id) VALUES (1)`);
      state.storage.sql.exec(`DELETE FROM _substrat_sweep_runs WHERE unit = ?`, w.connection);
      state.storage.sql.exec(`DELETE FROM directory_mirror_cutover_applying`);
    });
    expect(await listed()).toEqual([]);

    // The sweep that died: its attempt row carries no tenant, so it stays in the directory while the
    // outcome rows are in the tenant's object. The directory hands it over with the question.
    await record(3, 'connector-attempt', 'started', attemptedAt, null, 'the pass ended');
    expect(await listed()).toMatchObject([{ unit: w.connection, failures: 2, since, last_attempt_at: attemptedAt, reason: 'refused' }]);
    // Nothing of the outcome rows came back here, so the run above was read from the object.
    const here = await runInDurableObject(directory, (_i, state) =>
      state.storage.sql.exec(`SELECT kind FROM _substrat_sweep_runs WHERE unit = ?`, w.connection).toArray().map((r) => r['kind']));
    expect(here).toEqual(['connector-attempt']);
  });
});

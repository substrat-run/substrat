import { env, runInDurableObject } from 'cloudflare:test';
import { beforeAll, describe, expect, it } from 'vitest';
import { connectionId, platformActorId, scopeId, tenantId } from '@substrat-run/contracts';
import { runConnectorSweep, ulid, webCryptoSecretBox, type ConnectorSweepOptions, type FetchLike } from '@substrat-run/kernel';
import { CloudflareScopeHost } from './test-host.js';
import { warmControlPlane } from './do-warmup.js';

/**
 * What one connector sweep writes in the directory, by the Durable Object's own rows-written counter
 * (index entries included): the attempt as a marker in connector state, and an OK that landed nothing
 * standing on the newest identical row for an hour (`CONNECTOR_OK_REPEAT_MS`).
 */
describe("a connector sweep's rows in the directory", () => {
  beforeAll(() => warmControlPlane(env.CONTROL_PLANE));

  const staff = platformActorId.parse(ulid());
  const directory = () => env.CONTROL_PLANE.get(env.CONTROL_PLANE.idFromName('control-plane'));
  const MIN = 60_000;

  /** Rows written in the directory while `body` runs, by table. */
  const measured = async (body: () => Promise<unknown>) => {
    const byTable: Record<string, number> = {};
    await runInDurableObject(directory(), (_i, state) => {
      const sql = state.storage.sql;
      const exec = sql.exec.bind(sql);
      (sql as { exec: SqlStorage['exec'] }).exec = ((query: string, ...b: unknown[]) => {
        const c = exec(query, ...b);
        if (c.rowsWritten > 0) {
          const table = /(?:INSERT(?: OR \w+)? INTO|UPDATE|DELETE FROM)\s+(\w+)/i.exec(query)?.[1] ?? 'other';
          byTable[table] = (byTable[table] ?? 0) + c.rowsWritten;
        }
        return c;
      }) as SqlStorage['exec'];
    });
    try {
      await body();
    } finally {
      await runInDurableObject(directory(), (_i, state) => { delete (state.storage.sql as { exec?: unknown }).exec; });
    }
    return byTable;
  };

  const world = async () => {
    const host = new CloudflareScopeHost({
      scope: env.SCOPE,
      controlPlane: env.CONTROL_PLANE,
      secretBox: webCryptoSecretBox('test-key', new Uint8Array(32).fill(7)),
      fetch: (async () => new Response('{}')) as FetchLike,
    });
    const t = tenantId.parse(ulid());
    const id = connectionId.parse(ulid());
    await host.admin.createTenant(staff, { id: t, slug: `t-${t.toLowerCase()}`, name: 'T' });
    await host.provisionScope(staff, { tenantId: t, scopeId: scopeId.parse(ulid()), vertical: 'docs' });
    await host.admin.createConnection(staff, { id, tenantId: t, vertical: 'docs', provider: 'acme', label: 'acme', secret: { apiToken: 'x' } });
    // Near the wall clock: the sweep-run prune judges retention by it, and would take older rows.
    const clock = { now: Date.now() - 6 * 60 * MIN };
    let landed = 0;
    let failing = false;
    const options: ConnectorSweepOptions = {
      actor: staff,
      fetch: (async () => new Response('{}')) as FetchLike,
      sweepers: { acme: async () => { if (failing) throw new Error('provider down'); return { landed }; } },
      connections: [(await host.admin.listConnections(staff, { tenantId: t }))[0]!],
      clock: () => clock.now,
      recordSweepRun: (e) => host.admin.recordSweepRun({ ...e, at: new Date(clock.now).toISOString() }),
      recordSweepAttempt: (e) => host.admin.recordSweepRun(e),
    };
    const sweep = (land = 0, fail = false) => { landed = land; failing = fail; return runConnectorSweep(host, options); };
    return { host, id, clock, sweep };
  };

  it('writes 2 rows for a sweep that landed nothing, where the attempt row, the outcome row and the crash check wrote 20', async () => {
    const { host, id, clock, sweep } = await world();
    // What a sweep wrote before: the crash check's two reads of attempt rows (each a logged read, outside
    // a pass's summary), the attempt row, then the outcome row, each with its index entries.
    const before = await measured(async () => {
      await host.admin.listSweepRuns(staff, { kind: 'connector-attempt', unit: id, limit: 8 });
      await host.admin.listSweepRuns(staff, { kind: 'connector', unit: id, limit: 1 });
      await host.admin.recordSweepRun({ kind: 'connector-attempt', unit: id, outcome: 'started', tenantId: null, connectionId: id, at: new Date(clock.now).toISOString() });
      await host.admin.recordSweepRun({ kind: 'connector', unit: id, outcome: 'ok', connectionId: id, at: new Date(clock.now).toISOString() });
    });
    expect(before).toEqual({ _substrat_access_log: 8, _substrat_sweep_runs: 12 });

    clock.now += 15 * MIN;
    const first = await measured(() => sweep()); // the marker's first write is an insert; the OK repeats the row above
    clock.now += 15 * MIN;
    const steady = await measured(() => sweep()); // an identical OK, inside the hour
    clock.now += 15 * MIN;
    const landing = await measured(() => sweep(3)); // landed something: always its row
    clock.now += 15 * MIN;
    const afterLanding = await measured(() => sweep());
    // Every sweep here also makes one logged read the marker does not touch (4 access rows); the first,
    // with no marker yet, reads the attempt rows as before (8 more).
    expect({ first, steady, landing, afterLanding }).toEqual({
      first: { _substrat_access_log: 12, _substrat_connector_state: 3 },
      steady: { _substrat_access_log: 4, _substrat_connector_state: 2 },
      landing: { _substrat_access_log: 4, _substrat_connector_state: 2, _substrat_sweep_runs: 6 },
      afterLanding: { _substrat_access_log: 4, _substrat_connector_state: 2 },
    });
  });

  it('writes the OK row again once the hour is past, and a failure at once', async () => {
    const { clock, sweep } = await world();
    await sweep();
    clock.now += 61 * MIN;
    expect((await measured(() => sweep()))._substrat_sweep_runs).toBe(6);
    clock.now += 15 * MIN;
    expect((await measured(() => sweep()))._substrat_sweep_runs).toBeUndefined();
    clock.now += 15 * MIN;
    expect((await measured(() => sweep(0, true)))._substrat_sweep_runs).toBe(6);
    clock.now += 15 * MIN; // the first OK after it is written too
    expect((await measured(() => sweep()))._substrat_sweep_runs).toBe(6);
  });
});

import { env, runInDurableObject } from 'cloudflare:test';
import { beforeAll, describe, expect, it } from 'vitest';
import { platformActorId } from '@substrat-run/contracts';
import { globalFetch, runPlatformSweep, ulid } from '@substrat-run/kernel';
import type { AccessLogPruneHold } from '@substrat-run/kernel';
import type { AdminEntryInput, ControlPlaneDO } from '../src/control-plane-do.js';
import { warmControlPlane } from './do-warmup.js';
import { CloudflareScopeHost } from './test-host.js';

/**
 * K-24 with K-70: in a directory with a lake, an access-log row leaves only once the file store AND the lake
 * have confirmed it. A capture that is off, a backfill not finished and a row still queued for the lake each
 * keep it, and the directory says why and since when (`accessLogPruneHold`). Without a lake, read from the
 * host's configuration, the file store's confirmation alone, as before.
 *
 * Each case plants a directory filled like an old one: drained rows from an earlier day, undrained rows after
 * them, and the capture and the outbox in the state the case names. Judged by the rows each statement wrote,
 * per table, as the SQL cursor counts them for the Durable Object's bill (one per access-log row deleted).
 */
const DRAINED = 3_000;
const UNDRAINED = 1_000;
const LIMIT = 5_000;
/** The drained rows are minutes of one old day, the undrained ones the day after. */
const atOf = (i: number) => (i <= DRAINED
  ? new Date(Date.UTC(2026, 10, 1) + i * 1000).toISOString()
  : new Date(Date.UTC(2026, 10, 2) + i * 1000).toISOString());
const FIRST_AT = atOf(1);
/** The oldest row still queued for the lake: drained row 2 001. */
const QUEUED_FROM = 2_001;

type Capture = 'off' | 'not-backfilled' | 'backfilled';

const plant = (name: string, capture: Capture, queued: boolean, queuedFrom = QUEUED_FROM) =>
  runInDurableObject(env.CONTROL_PLANE.get(env.CONTROL_PLANE.idFromName(name)), (_i, state) => {
    const sql = state.storage.sql;
    sql.exec(
      `WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < ${DRAINED + UNDRAINED})
       INSERT INTO _substrat_access_log (id, actor, method, tenant_id, scope_id, params, result_count, drained_at, at)
       SELECT printf('01%024d', i), 'sweep', 'getScopeRecord', 't', 's', NULL, 1,
              CASE WHEN i <= ${DRAINED} THEN '2026-11-03T00:00:00.000Z' END,
              CASE WHEN i <= ${DRAINED} THEN strftime('%Y-%m-%dT%H:%M:%fZ', '2026-11-01', '+' || i || ' seconds')
                   ELSE strftime('%Y-%m-%dT%H:%M:%fZ', '2026-11-02', '+' || i || ' seconds') END FROM n`,
    );
    if (capture !== 'off') {
      sql.exec(
        `INSERT INTO _substrat_directory_capture (dataset, since, backfilled_at) VALUES ('access_log', '2026-10-01T00:00:00.000Z', ?)`,
        capture === 'backfilled' ? '2026-10-02T00:00:00.000Z' : null,
      );
    }
    // A lake pass that failed, or has not run yet: these rows wait in the outbox, unacknowledged.
    if (queued) {
      sql.exec(
        `WITH RECURSIVE n(i) AS (SELECT ${queuedFrom} UNION ALL SELECT i + 1 FROM n WHERE i < ${DRAINED + UNDRAINED})
         INSERT INTO _substrat_directory_outbox (dataset, row_key, at, captured_at, row)
         SELECT 'access_log', printf('01%024d', i),
                CASE WHEN i <= ${DRAINED} THEN strftime('%Y-%m-%dT%H:%M:%fZ', '2026-11-01', '+' || i || ' seconds')
                     ELSE strftime('%Y-%m-%dT%H:%M:%fZ', '2026-11-02', '+' || i || ' seconds') END,
                '2026-11-03T00:00:00.000Z', '{}' FROM n`,
      );
    }
  });

/** One prune and the read of what it held, with the rows each wrote, by the table its statement names. */
const prune = (name: string, lake: boolean) =>
  runInDurableObject(env.CONTROL_PLANE.get(env.CONTROL_PLANE.idFromName(name)), (instance, state) => {
    const sql = state.storage.sql;
    const exec = sql.exec.bind(sql);
    const written: Record<string, number> = {};
    const cursors: { rowsRead: number }[] = [];
    sql.exec = ((q: string, ...bindings: unknown[]) => {
      const cursor = exec(q, ...bindings);
      cursors.push(cursor);
      const table = /(?:INTO|UPDATE|FROM)\s+(_substrat_\w+)/i.exec(q)?.[1] ?? q.slice(0, 40);
      if (cursor.rowsWritten > 0) written[table] = (written[table] ?? 0) + cursor.rowsWritten;
      return cursor;
    }) as typeof sql.exec;
    try {
      const dir = instance as unknown as ControlPlaneDO;
      const pruned = dir.pruneAccessLog(LIMIT, undefined, { lake });
      const held = dir.accessLogPruneHold(lake);
      // Read once every statement has been consumed: a cursor counts the rows it has stepped over.
      const read = cursors.reduce((n, c) => n + c.rowsRead, 0);
      const left = exec(`SELECT COUNT(*) AS n, SUM(drained_at IS NULL) AS undrained FROM _substrat_access_log`).one() as { n: number; undrained: number };
      return { pruned, held, left, written, read };
    } finally {
      sql.exec = exec;
    }
  });

const held = (reason: AccessLogPruneHold['reason'], oldestUnconfirmedAt: string): AccessLogPruneHold => ({ reason, oldestUnconfirmedAt });

describe('an access-log row leaves the directory only once both copies hold it', () => {
  beforeAll(() => warmControlPlane(env.CONTROL_PLANE));

  it.each([
    ['the access log is not captured', 'off', false, held('not-capturing', FIRST_AT)],
    ['its backfill has not finished', 'not-backfilled', false, held('not-backfilled', FIRST_AT)],
  ] as const)('with a lake, prunes nothing while %s, writes nothing, and says why', async (_name, capture, queued, why) => {
    const name = `access-log-held-${ulid()}`;
    await plant(name, capture, queued);
    const r = await prune(name, true);
    expect(r.pruned).toBe(0);
    expect(r.left).toEqual({ n: DRAINED + UNDRAINED, undrained: UNDRAINED });
    expect(r.held).toEqual(why);
    expect(r.written).toEqual({});
  });

  // A host configured without a lake whose directory still captures for one, or holds rows queued for it:
  // a binding lost by mistake. The prune refuses against the contradiction; it does not infer a lake.
  it.each([
    ['still captures the access log', 'backfilled', false],
    ['still holds rows queued for the lake', 'off', true],
  ] as const)('without a lake, prunes nothing while the directory %s, and says so', async (_name, capture, queued) => {
    const name = `access-log-unbound-${ulid()}`;
    await plant(name, capture, queued);
    const r = await prune(name, false);
    expect(r.pruned).toBe(0);
    expect(r.left).toEqual({ n: DRAINED + UNDRAINED, undrained: UNDRAINED });
    expect(r.held).toEqual(held('lake-not-bound', FIRST_AT));
    expect(r.written).toEqual({});
  });

  // A lake stuck since the first drained row: every row is queued for it. The prune and the hold read stop at the
  // oldest drained row and the first queued row no younger than it, however long the backlog.
  it('with a stuck lake, prunes nothing and reads a few rows, not the backlog', async () => {
    const name = `access-log-stuck-${ulid()}`;
    await plant(name, 'backfilled', true, 1);
    const r = await prune(name, true);
    expect(r.pruned).toBe(0);
    expect(r.held).toEqual(held('queued-for-lake', FIRST_AT));
    expect(r.written).toEqual({});
    expect(r.read).toBeLessThanOrEqual(12);
  });

  it('with a lake, prunes only the drained rows the lake has confirmed, and keeps those still queued for it', async () => {
    const name = `access-log-queued-${ulid()}`;
    await plant(name, 'backfilled', true);
    const r = await prune(name, true);
    const confirmed = QUEUED_FROM - 1;
    expect(r.pruned).toBe(confirmed);
    expect(r.left).toEqual({ n: DRAINED + UNDRAINED - confirmed, undrained: UNDRAINED });
    expect(r.held).toEqual(held('queued-for-lake', atOf(QUEUED_FROM)));
    expect(r.written).toEqual({ _substrat_access_log: confirmed });
  });

  it.each([
    ['with a lake that has confirmed every row', true, 'backfilled'],
    ['without a lake, on the file store alone', false, 'off'],
  ] as const)('%s, prunes every drained row and keeps the undrained', async (_name, lake, capture) => {
    const name = `access-log-pruned-${ulid()}`;
    await plant(name, capture, false);
    const r = await prune(name, lake);
    expect(r.pruned).toBe(DRAINED);
    expect(r.left).toEqual({ n: UNDRAINED, undrained: UNDRAINED });
    expect(r.held).toBeNull();
    expect(r.written).toEqual({ _substrat_access_log: DRAINED });
  });

  it("the lake's own window prune keeps a row the file store has not confirmed", async () => {
    const name = `access-log-window-${ulid()}`;
    await plant(name, 'backfilled', false);
    const audit: AdminEntryInput = {
      id: ulid(), actor: 'staff', action: 'pruneDirectoryLakeWindow', tenantId: null, scopeId: null, vertical: null,
      before: null, after: null, at: '2026-12-01T00:00:00.000Z',
    } as AdminEntryInput;
    const r = await runInDurableObject(env.CONTROL_PLANE.get(env.CONTROL_PLANE.idFromName(name)), (instance, state) => {
      const out = (instance as unknown as ControlPlaneDO).pruneDirectoryLakeWindow('access_log', '2027-01-01T00:00:00.000Z', LIMIT, audit);
      return { out, undrained: (state.storage.sql.exec(`SELECT COUNT(*) AS n FROM _substrat_access_log`).one() as { n: number }).n };
    });
    expect(r.out).toEqual({ pruned: DRAINED, refused: null });
    expect(r.undrained).toBe(UNDRAINED);
  });

  // The way out of `lake-not-bound` an operator follows to retire a lake, walked on one directory: while the
  // stream is still bound, capture off for one pass (the phase drops the capture and drains the queue), then
  // unbound. The drained rows prune on the file store's word, and nothing is held. Unbound first instead, it holds.
  it('a lake retired by switching capture off while bound, then unbinding, prunes again; unbinding first holds', async () => {
    const staff = platformActorId.parse(ulid());
    const bound = new CloudflareScopeHost({ scope: env.SCOPE, controlPlane: env.CONTROL_PLANE });
    const unbound = new CloudflareScopeHost({ scope: env.SCOPE, controlPlane: env.CONTROL_PLANE, directoryLake: false });
    const directory = env.CONTROL_PLANE.get(env.CONTROL_PLANE.idFromName('control-plane'));
    const count = (q: string) => runInDurableObject(directory, (_i, state) => (state.storage.sql.exec(q).one() as { n: number }).n);
    const shipped: unknown[] = [];
    const lakePass = (capture: readonly ('access_log')[]) => runPlatformSweep(bound, {
      actor: staff, fetch: globalFetch, sweepers: {},
      directoryLake: { sink: { ship: async (rows) => { shipped.push(...rows); return { ref: 'lake/batch' }; } }, capture },
    });
    try {
      // Bound and capturing: the access rows written from here on are queued for the lake, then drained to the
      // file store. Their queue is held back, as by a lake that has not taken them yet.
      await lakePass(['access_log']);
      await runInDurableObject(directory, (_i, state) => {
        for (let i = 0; i < 50; i++) {
          state.storage.sql.exec(
            `INSERT INTO _substrat_access_log (id, actor, method, result_count, drained_at, at) VALUES (?, 'sweep', 'getScopeRecord', 1, '2026-11-03T00:00:00.000Z', ?)`,
            `00${String(i).padStart(24, '0')}`, new Date(Date.UTC(2026, 10, 1) + i * 1000).toISOString(),
          );
        }
      });
      expect(await count(`SELECT COUNT(*) AS n FROM _substrat_directory_outbox WHERE dataset = 'access_log'`)).toBeGreaterThanOrEqual(50);

      // Unbound first, the lost binding: the directory still captures and holds the queue, so nothing is pruned.
      expect(await unbound.admin.pruneAccessLog(staff, 500)).toBe(0);
      expect(await unbound.admin.accessLogPruneHold!(staff)).toMatchObject({ reason: 'lake-not-bound' });

      // Capture off while still bound: one pass drops the capture and ships what was queued.
      const off = await lakePass([]);
      expect(off.directoryLake?.capture?.disabled).toEqual(['access_log']);
      expect(await count(`SELECT COUNT(*) AS n FROM _substrat_directory_capture WHERE dataset = 'access_log'`)).toBe(0);
      expect(await count(`SELECT COUNT(*) AS n FROM _substrat_directory_outbox WHERE dataset = 'access_log'`)).toBe(0);
      expect(shipped.length).toBeGreaterThanOrEqual(50);

      // Then unbound: the file store's word alone, and nothing held.
      expect(await unbound.admin.pruneAccessLog(staff, 500)).toBeGreaterThanOrEqual(50);
      expect(await count(`SELECT COUNT(*) AS n FROM _substrat_access_log WHERE drained_at IS NOT NULL`)).toBe(0);
      expect(await unbound.admin.accessLogPruneHold!(staff)).toBeNull();
    } finally {
      await bound.close();
      await unbound.close();
    }
  });
});

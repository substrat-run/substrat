import { env, runInDurableObject } from 'cloudflare:test';
import { beforeAll, describe, expect, it } from 'vitest';
import { ulid } from '@substrat-run/kernel';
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

const plant = (name: string, capture: Capture, queued: boolean) =>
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
        `WITH RECURSIVE n(i) AS (SELECT ${QUEUED_FROM} UNION ALL SELECT i + 1 FROM n WHERE i < ${DRAINED + UNDRAINED})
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
    sql.exec = ((q: string, ...bindings: unknown[]) => {
      const cursor = exec(q, ...bindings);
      const table = /(?:INTO|UPDATE|FROM)\s+(_substrat_\w+)/i.exec(q)?.[1] ?? q.slice(0, 40);
      if (cursor.rowsWritten > 0) written[table] = (written[table] ?? 0) + cursor.rowsWritten;
      return cursor;
    }) as typeof sql.exec;
    try {
      const dir = instance as unknown as ControlPlaneDO;
      const pruned = dir.pruneAccessLog(LIMIT, undefined, { lake });
      const held = dir.accessLogPruneHold();
      const left = exec(`SELECT COUNT(*) AS n, SUM(drained_at IS NULL) AS undrained FROM _substrat_access_log`).one() as { n: number; undrained: number };
      return { pruned, held, left, written };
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

  it('a host reads whether it has a lake from its configuration, and only one with a lake reports a hold', () => {
    const lake = new CloudflareScopeHost({ scope: env.SCOPE, controlPlane: env.CONTROL_PLANE });
    const none = new CloudflareScopeHost({ scope: env.SCOPE, controlPlane: env.CONTROL_PLANE, directoryLake: false });
    expect(typeof lake.admin.accessLogPruneHold).toBe('function');
    expect(none.admin.accessLogPruneHold).toBeUndefined();
  });
});

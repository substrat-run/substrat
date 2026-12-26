/**
 * What an idle scope reads and writes, per table, on each thing that wakes it with nobody using it:
 * a wake (the constructor and the first migration pass after it, which every visit to an evicted
 * object pays), the scope sweeper's visit (every two minutes), and the control plane's pass (every
 * fifteen). A Durable Object bills every row a statement reads, and these run on every scope of
 * every app all day, so a scan here is paid fleet-wide whether or not anyone uses the app.
 *
 * Each case plants a history (settled events, deliveries, platform requests, job runs, denials,
 * refusals, idempotency records) and counts every statement's own cursor. The counts must not move
 * when the history grows eightfold, and each table stays within its budget. `sqlite_master` is
 * held to no reads outside the migration pass: it has no index, so a lookup by name there reads
 * every object in the schema (`src/table-exists.ts`), which was nearly all an idle scope read.
 */
import { env, runInDurableObject } from 'cloudflare:test';
import { describe, expect, it } from 'vitest';
import { permissionKey, principalId, scopeId, tenantId, type ScopeId, type TenantId } from '@substrat-run/contracts';
import { ulid } from '@substrat-run/kernel';
import { TRASH_MODULE_ID } from '@substrat-run/contract-tests';
import { purgeDueHost } from './worker.js';
import { byTable, countRows, overBudget, worst, type RowsByTable, type Statement } from './rows-by-table.js';

const SMALL = 1_000;
const LARGE = 8_000;
const KEYS = ['box:read', 'box:write', 'box:archive', 'box:trash', 'box:delete', 'due:write', 'due:read'].map((k) => permissionKey.parse(k));
const host = purgeDueHost(env.PURGE_DUE_SCOPE);
const scopeDo = (s: ScopeId) => env.PURGE_DUE_SCOPE.get(env.PURGE_DUE_SCOPE.idFromName(s));

/** `n` rows of settled history in each table an idle pass could walk, spread over thirty days. */
function plantHistory(sql: SqlStorage, n: number, t: TenantId, s: ScopeId): void {
  const k = `WITH RECURSIVE k(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM k WHERE i < ${n})`;
  const at = `strftime('%Y-%m-%dT%H:%M:%fZ', 'now', '-' || ((${n} - i) * 2592000 / ${n}) || ' seconds')`;
  const id = `'01H' || printf('%023d', i)`;
  sql.exec(`${k} INSERT INTO _substrat_outbox (id, type, schema_version, occurred_at, tenant_id, scope_id, actor, entity_type, entity_id, pii_class, payload, operation, entity_seq, drained_at)
    SELECT ${id}, 'box.added', 1, ${at}, '${t}', '${s}', 'p', 'box', 'e' || (i % 500), 'none', '{}', 'box/add', i, ${at} FROM k`);
  sql.exec(`${k} INSERT INTO _substrat_deliveries (event_id, consumer_module, delivered_at, attempts) SELECT ${id}, '${TRASH_MODULE_ID}', ${at}, 1 FROM k`);
  sql.exec(`${k} INSERT INTO _substrat_platform_requests (id, kind, payload, requested_by, status, attempts, requested_at, settled_at)
    SELECT ${id}, 'sweep-runs', '{}', '{}', 'done', 1, ${at}, ${at} FROM k`);
  sql.exec(`${k} INSERT INTO _substrat_job_runs (id, module_id, job, instance, payload, status, started_at, updated_at, ended_at)
    SELECT ${id}, '${TRASH_MODULE_ID}', 'j', 'i' || i, '{}', 'completed', ${at}, ${at}, ${at} FROM k`);
  sql.exec(`${k} INSERT INTO _substrat_denials (id, actor, permission, tenant_id, scope_id, operation, at, drained_at)
    SELECT ${id}, 'p', 'box:read', '${t}', '${s}', 'box/x', ${at}, ${at} FROM k`);
  sql.exec(`${k} INSERT INTO _substrat_refusals (id, kind, tenant_id, scope_id, operation, actor, at, drained_at)
    SELECT ${id}, 'guard', '${t}', '${s}', 'box/x', 'p', ${at}, ${at} FROM k`);
  sql.exec(`${k} INSERT INTO _substrat_idempotency (subject, key, operation, fingerprint, recorded_at) SELECT 'p', 'k' || i, 'box/x', 'f', ${at} FROM k`);
}

/** The scope sweeper's visit, as its pass makes it (`scope-sweeper-do.ts`). */
async function sweeperVisit(t: TenantId, s: ScopeId): Promise<void> {
  await host.lifecycleHeld(s);
  await host.drainDue(t, s, { alarmRunsRetries: true });
  await host.runDueJobs(t, s);
  for (const reg of host.registeredSchedules().filter((r) => r.schedules.length > 0)) {
    await host.runDueSchedules(reg.moduleId, t, s, { earlierPurgeRequests: 0, alarmRunsPurges: true, alarmRunsDue: true });
  }
}

interface ControlPlaneCalls {
  migrate(): Promise<unknown>;
  pendingPlatformRequestPage(after: string | null): Promise<unknown>;
  undrainedEventsReadIfHeld(limit: number, offset?: number): Promise<unknown>;
  pruneDrainedEvents(drainedBefore: string, limit: number, executors: readonly unknown[], due?: boolean): Promise<number>;
}

/** The calls the control plane's pass makes into every active scope, every time (`platform-sweep.ts`). */
async function controlPlanePass(s: ScopeId): Promise<void> {
  const stub = scopeDo(s) as unknown as ControlPlaneCalls;
  await stub.migrate();
  await stub.pendingPlatformRequestPage(null);
  await stub.undrainedEventsReadIfHeld(200, 0);
  await stub.pruneDrainedEvents(new Date(Date.now() - 40 * 86_400_000).toISOString(), 500, [], false);
}

type Pass = 'wake' | 'sweeper visit' | 'control plane pass';

/** Each pass's statements on a scope holding `n` rows of history. */
async function measure(n: number): Promise<Record<Pass, Statement[]>> {
  const t = tenantId.parse(ulid());
  const s = scopeId.parse(ulid());
  await host.provisionScopeLocal({
    tenantId: t,
    scopeId: s,
    owner: principalId.parse(ulid()),
    roles: [{ key: 'boxer', permissions: KEYS, source: 'vertical' }],
    ownerRoleKey: 'boxer',
  });
  await runInDurableObject(scopeDo(s), (_i, state) => plantHistory(state.storage.sql, n, t, s));
  // Whatever the planted history makes due is done once, before anything is counted.
  await sweeperVisit(t, s);
  await controlPlanePass(s);

  const out = {} as Record<Pass, Statement[]>;
  const counted = await countRows(scopeDo(s));
  // A wake: the class constructed over the object's storage, then the first migration pass it runs.
  await runInDurableObject(scopeDo(s), async (instance, state) => {
    const Scope = (instance as object).constructor as new (state: DurableObjectState, env: unknown) => ControlPlaneCalls;
    await new Scope(state, env).migrate();
  });
  out.wake = counted.statements.splice(0);
  await sweeperVisit(t, s);
  out['sweeper visit'] = counted.statements.splice(0);
  await controlPlanePass(s);
  out['control plane pass'] = counted.statements.splice(0);
  await counted.stop();
  return out;
}

/**
 * Per table, what one pass may read and write, for this scope class (every contract-test module:
 * about 390 schema objects and 240 journaled migrations). `sqlite_master` appears only on the wake,
 * for the migration pass's one read of the catalogue (its derived objects are judged by their DDL),
 * and the wake reads the migrations journal whole; both are the schema's size, never the history's.
 */
const BUDGET: Record<Pass, RowsByTable> = {
  wake: {
    sqlite_master: { read: 450, written: 0 },
    pragma: { read: 90, written: 0 },
    _substrat_migrations: { read: 800, written: 0 },
    _substrat_meta: { read: 20, written: 0 },
    _substrat_outbox: { read: 2, written: 0 },
    _substrat_platform_requests: { read: 2, written: 0 },
  },
  // Each trash table is one seek on its purge index: the earliest binned row, which decides the alarm.
  'sweeper visit': {
    pragma: { read: 12, written: 0 },
    _substrat_meta: { read: 10, written: 0 },
    _substrat_attachments: { read: 2, written: 0 },
    _substrat_tuples: { read: 4, written: 0 },
    _substrat_copy_origin: { read: 6, written: 0 },
    _substrat_schedule_state: { read: 4, written: 0 },
    _substrat_job_runs: { read: 2, written: 0 },
    rp_boxes: { read: 2, written: 0 },
    purgereq_rows: { read: 2, written: 0 },
    purgetwo_a: { read: 2, written: 0 },
    purgetwo_b: { read: 2, written: 0 },
    trash_boxes: { read: 2, written: 0 },
    trash_floors: { read: 2, written: 0 },
  },
  'control plane pass': {
    pragma: { read: 2, written: 0 },
    _substrat_meta: { read: 4, written: 0 },
    _substrat_outbox: { read: 4, written: 0 },
    _substrat_platform_requests: { read: 2, written: 0 },
    _substrat_outbox_pruned: { read: 2, written: 0 },
  },
};

describe('an idle scope pays for its schema and its due work, never for its history', () => {
  it('a wake, a sweeper visit and a control plane pass each read the same rows per table at 1k and 8k rows of history, within budget', async () => {
    const small = await measure(SMALL);
    const large = await measure(LARGE);
    for (const pass of Object.keys(BUDGET) as Pass[]) {
      const rows = byTable(large[pass]);
      expect(overBudget(rows, BUDGET[pass]), `${pass} at ${LARGE} rows of history:\n${worst(large[pass])}`).toEqual([]);
      expect(rows, `${pass}: what it reads must not grow with the history:\n${worst(large[pass])}`).toEqual(byTable(small[pass]));
    }
  });
});

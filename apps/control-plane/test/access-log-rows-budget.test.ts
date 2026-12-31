/**
 * The rows one access-log row costs when it is written, per table (K-24, K-73), counted as a Durable
 * Object counts them, index entries included (`tools/vitest/rows-written.mjs`). The row, its key and its
 * index by tenant, which the directory mirror's backfill reads a tenant's rows through. The index by actor
 * is dropped: no read outside the tests filtered on it, and a directory built before keeps none either.
 */
import { env, runInDurableObject } from 'cloudflare:test';
import { expect, it } from 'vitest';
import { CloudflareScopeHost, DirectoryRegistryDO, TenantDirectoryDO } from '@substrat-run/adapter-cloudflare';
import { ControlPlaneDO } from '../src/worker.js';
import { platformActorId } from '@substrat-run/contracts';
import { ulid } from '@substrat-run/kernel';
import { warmControlPlane } from './do-warmup.js';
import { countRowsWritten } from '../../../tools/vitest/rows-written.mjs';

const directory = () => env.CONTROL_PLANE.get(env.CONTROL_PLANE.idFromName('control-plane'));

it('one logged read writes its access-log row within budget, and the directory keeps no index by actor', async () => {
  await warmControlPlane(env.CONTROL_PLANE);
  const host = new CloudflareScopeHost({ scope: env.SCOPE, controlPlane: env.CONTROL_PLANE });
  let storage!: { sql: SqlStorage; put: unknown };
  const indexes = await runInDurableObject(directory(), async (_i, state) => {
    storage = state.storage as never;
    return state.storage.sql
      .exec("SELECT name FROM sqlite_master WHERE type = 'index' AND tbl_name = '_substrat_access_log' ORDER BY name")
      .toArray()
      .map((r) => r.name);
  });
  const rows = countRowsWritten(() => storage);
  try {
    await host.admin.listVerticals(platformActorId.parse(ulid()));
  } finally {
    rows.stop();
  }
  expect({ indexes, rows: rows.total() }).toEqual({
    indexes: ['_substrat_access_log_tenant', 'sqlite_autoindex__substrat_access_log_1'],
    rows: { 'control-plane:_substrat_access_log': 3 },
  });
});

/**
 * Production's case: a directory, a registry object and a tenant object built BEFORE the drop. Each still
 * holds the index; the first construction of the new code drops it, and a second writes nothing.
 */
it.each([
  ['the directory', 'CONTROL_PLANE', ControlPlaneDO],
  ['the registry object', 'DIRECTORY_REGISTRY', DirectoryRegistryDO],
  ['a tenant object', 'TENANT_DIRECTORY', TenantDirectoryDO],
] as const)('%s built before the drop loses the index at its first construction, and the next one writes nothing', async (_name, binding, Ctor) => {
  await warmControlPlane(env.CONTROL_PLANE);
  const ns = Reflect.get(env, binding) as DurableObjectNamespace;
  const name = binding === 'CONTROL_PLANE' ? 'control-plane' : `pre-drop-${ulid()}`;
  await runInDurableObject(ns.get(ns.idFromName(name)), async (_i, state) => {
    const sql = state.storage.sql;
    const actorIndex = () =>
      sql.exec("SELECT 1 FROM sqlite_master WHERE type = 'index' AND name = '_substrat_access_log_actor'").toArray().length;
    // The index as the code before this change built it.
    sql.exec('CREATE INDEX IF NOT EXISTS _substrat_access_log_actor ON _substrat_access_log (actor, id)');
    expect(actorIndex()).toBe(1);
    new Ctor(state as never, env as never);
    await state.blockConcurrencyWhile(async () => {});
    expect(actorIndex()).toBe(0);
    const again = countRowsWritten(() => state.storage as never);
    try {
      new Ctor(state as never, env as never);
      await state.blockConcurrencyWhile(async () => {});
    } finally {
      again.stop();
    }
    expect(actorIndex()).toBe(0);
    expect(again.total()['control-plane:_substrat_access_log'] ?? 0).toBe(0);
    expect(again.statements().filter((s) => s.sql.includes('_substrat_access_log_actor'))).toEqual([]);
  });
});

/**
 * One drain of the access log, as the platform pass runs it (`sweepAccessLog`): the read of what has not
 * left, then, once the sink holds it, the delete of what it shipped, then the prune of rows an earlier
 * release stamped. Counted against the stamp and the prune it replaces, over the same four shipped rows,
 * rows written per table (index entries included) and rows read, so a write that creeps back names its
 * table. The admin log keeps both entries either way.
 */
it('one drain of four shipped rows writes each row once as it leaves, and the admin log keeps both entries', async () => {
  await warmControlPlane(env.CONTROL_PLANE);
  const host = new CloudflareScopeHost({ scope: env.SCOPE, controlPlane: env.CONTROL_PLANE });
  const staff = platformActorId.parse(ulid());
  let storage!: { sql: SqlStorage; put: unknown };
  await runInDurableObject(directory(), async (_i, state) => {
    storage = state.storage as never;
  });
  /** Rows read by every statement the directory runs while `work` does. */
  const readDuring = async (work: () => Promise<void>): Promise<number> => {
    const proto = Object.getPrototypeOf(storage.sql) as { exec: (...a: unknown[]) => { rowsRead: number } };
    const exec = proto.exec;
    const cursors: { rowsRead: number }[] = [];
    proto.exec = function (this: unknown, ...a: unknown[]) {
      const c = exec.apply(this, a);
      cursors.push(c);
      return c;
    };
    try {
      await work();
    } finally {
      proto.exec = exec;
    }
    return cursors.reduce((n, c) => n + c.rowsRead, 0);
  };
  const reader = platformActorId.parse(ulid());
  /** A clean log, then four rows waiting, as the read of one pass finds them. */
  const fourWaiting = async () => {
    const all = await host.admin.accessLog(staff, { drained: false, order: 'asc', limit: 500 });
    if (all.length > 0) await host.admin.deleteShippedAccessLog(staff, all.map((r) => r.id), new Date().toISOString());
    await host.admin.pruneAccessLog(staff, 500);
    for (let i = 0; i < 3; i++) await host.admin.listVerticals(reader);
  };
  const drain = async (shipped: (ids: string[], at: string) => Promise<unknown>) => {
    const rows = countRowsWritten(() => storage);
    let read = 0;
    try {
      read = await readDuring(async () => {
        const pending = await host.admin.accessLog(staff, { drained: false, order: 'asc', limit: 500 });
        expect(pending).toHaveLength(4);
        await shipped(pending.map((r) => r.id), new Date().toISOString());
        await host.admin.pruneAccessLog(staff, 500);
      });
    } finally {
      rows.stop();
    }
    return { written: rows.total(), read };
  };

  await fourWaiting();
  const before = await drain(async (ids, at) => host.admin.markAccessLogDrained(staff, ids[ids.length - 1]!, at));
  await fourWaiting();
  const after = await drain(async (ids, at) => host.admin.deleteShippedAccessLog(staff, ids, at));
  // The read's own access row (3: the row, its key, its index by tenant) either way. Before: four stamps
  // and four deletes; after: four deletes. The admin log's two entries, `drainAccessLog` and
  // `pruneAccessLog`, are the same seven rows each either way. Reads: the stamp's walk is gone, and the delete goes by id.
  expect({ before, after }).toEqual({
    before: { read: 26, written: { 'control-plane:_substrat_access_log': 3 + 4 + 4, 'control-plane:_substrat_admin_log': 14 } },
    after: { read: 13, written: { 'control-plane:_substrat_access_log': 3 + 4, 'control-plane:_substrat_admin_log': 14 } },
  });
});

/**
 * A row is removed only once its own shipment is confirmed: the delete is by the shipped ids, so a row
 * written after the batch was read stays for its own shipment, whatever its id.
 */
it('a row not in the batch is not deleted with it, whatever its id', async () => {
  await warmControlPlane(env.CONTROL_PLANE);
  const host = new CloudflareScopeHost({ scope: env.SCOPE, controlPlane: env.CONTROL_PLANE });
  const staff = platformActorId.parse(ulid());
  await host.admin.listVerticals(platformActorId.parse(ulid()));
  const pending = await host.admin.accessLog(staff, { drained: false, order: 'asc', limit: 500 });
  const last = pending[pending.length - 1]!.id;
  // An id inside the batch's range: the last id with its last character above '0' set to '0'.
  const at = [...last].findLastIndex((c) => c !== '0');
  const other = `${last.slice(0, at)}0${last.slice(at + 1)}`;
  expect(other < last && !pending.some((r) => r.id === other)).toBe(true);
  await runInDurableObject(directory(), (instance) => {
    (instance as unknown as ControlPlaneDO).recordAccess({ id: other, actor: staff, method: 'listVerticals', tenantId: null, scopeId: null, params: null, resultCount: 0, at: new Date().toISOString() });
  });
  expect(await host.admin.deleteShippedAccessLog(staff, pending.map((r) => r.id), new Date().toISOString())).toBe(pending.length);
  const left = await runInDurableObject(directory(), (_i, state) =>
    state.storage.sql.exec('SELECT drained_at FROM _substrat_access_log WHERE id = ?', other).toArray());
  expect(left).toEqual([{ drained_at: null }]);
});

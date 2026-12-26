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

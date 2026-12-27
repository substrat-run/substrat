/**
 * The rows one construction of the directory writes, per table, counted as a Durable Object counts them,
 * index entries included (`tools/vitest/rows-written.mjs`). The directory is rebuilt whenever it wakes, so
 * a schema pass that rewrites something writes it on every wake: building `scopes_tenant_slug` writes an
 * entry for every live scope. A directory that has run before writes nothing when it wakes.
 */
import { env, runInDurableObject } from 'cloudflare:test';
import { expect, it } from 'vitest';
import { ulid } from '@substrat-run/kernel';
import { ControlPlaneDO } from '../src/worker.js';
import { warmControlPlane } from './do-warmup.js';
import { countRowsWritten } from '../../../tools/vitest/rows-written.mjs';

const LIVE_SCOPES = 40;
const PARTIAL = "WHERE status NOT IN ('archived', 'reaped')";

const slugIndexSql = (sql: SqlStorage) =>
  (sql.exec("SELECT sql FROM sqlite_master WHERE type = 'index' AND name = 'scopes_tenant_slug'").toArray()[0] as { sql: string } | undefined)?.sql;

it('a directory holding live scopes writes no row when it wakes', async () => {
  await warmControlPlane(env.CONTROL_PLANE);
  await runInDurableObject(env.CONTROL_PLANE.get(env.CONTROL_PLANE.idFromName('control-plane')), async (_i, state) => {
    const sql = state.storage.sql;
    const tenant = `wake-${ulid()}`;
    sql.exec(
      `WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < ?)
       INSERT INTO scopes (scope_id, tenant_id, slug, kind, status, created_at)
       SELECT ? || '-' || i, ?, 'wake-' || i, 'scope', 'active', '2026-12-01T00:00:00.000Z' FROM n`,
      LIVE_SCOPES, tenant, tenant,
    );
    // Once, as every directory that has run before has: the backfills fill what a raw insert leaves out.
    new ControlPlaneDO(state as never, env as never);
    await state.blockConcurrencyWhile(async () => {});
    const rows = countRowsWritten(() => state.storage as never);
    try {
      new ControlPlaneDO(state as never, env as never);
      await state.blockConcurrencyWhile(async () => {});
    } finally {
      rows.stop();
    }
    expect(rows.total()).toEqual({});
    expect(slugIndexSql(sql)).toContain(PARTIAL);
  });
});

it('a directory still holding the full slug index gets the partial one at its next construction', async () => {
  await warmControlPlane(env.CONTROL_PLANE);
  await runInDurableObject(env.CONTROL_PLANE.get(env.CONTROL_PLANE.idFromName('control-plane')), async (_i, state) => {
    const sql = state.storage.sql;
    // The index as a directory from before the partial one built it.
    sql.exec('DROP INDEX scopes_tenant_slug');
    sql.exec('CREATE UNIQUE INDEX scopes_tenant_slug ON scopes (tenant_id, slug)');
    expect(slugIndexSql(sql)).not.toContain(PARTIAL);
    new ControlPlaneDO(state as never, env as never);
    await state.blockConcurrencyWhile(async () => {});
    expect(slugIndexSql(sql)).toContain(PARTIAL);
  });
});

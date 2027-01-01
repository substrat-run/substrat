import { env, runInDurableObject } from 'cloudflare:test';
import { beforeAll, expect, it } from 'vitest';
import type { DirectoryDumpPage } from '@substrat-run/contracts';
import { ulid } from '@substrat-run/kernel';
import { warmControlPlane } from './do-warmup.js';

/**
 * #3389: the first page of a by-reference copy says which tables it reads live and how many rows each held at
 * the copy's instant, which is what the copy's verdict is judged against. Reading them writes nothing: the
 * budget below is the rows the first page writes per table, `rowsWritten` of each cursor, index entries included.
 */
beforeAll(() => warmControlPlane(env.CONTROL_PLANE));

it('names each table read by reference with its rows at the instant, and writes none of them', async () => {
  const stub = env.CONTROL_PLANE.get(env.CONTROL_PLANE.idFromName(`ref-tables-${ulid()}`));
  const { page, written, held } = await runInDurableObject(stub, async (instance, state) => {
    const sql = state.storage.sql;
    for (let i = 0; i < 4; i++) {
      sql.exec(
        `INSERT INTO _substrat_access_log (id, actor, method, tenant_id, scope_id, params, result_count, at) VALUES (?, 'a', 'm', NULL, NULL, NULL, 1, '2026-12-27T00:00:00.000Z')`,
        `acc-${i}`,
      );
    }
    const exec = sql.exec.bind(sql);
    const opened: { q: string; c: { rowsWritten: number } }[] = [];
    sql.exec = ((q: string, ...b: unknown[]) => {
      const c = exec(q, ...b);
      opened.push({ q, c });
      return c;
    }) as typeof sql.exec;
    let first: DirectoryDumpPage;
    try {
      first = await (instance as unknown as { exportDumpPage(c: null, o: object): Promise<DirectoryDumpPage> }).exportDumpPage(null, { byReference: 'on', maxBytes: 1 });
    } finally {
      sql.exec = exec;
    }
    const per: Record<string, number> = {};
    for (const { q, c } of opened) {
      if (!c.rowsWritten) continue;
      const name = /\b(?:INTO|UPDATE)\s+"?([A-Za-z_][A-Za-z0-9_]*)/i.exec(q)?.[1] ?? 'DDL';
      per[name] = (per[name] ?? 0) + c.rowsWritten;
    }
    return { page: first, written: per, held: Number(sql.exec(`SELECT count(*) AS n FROM _substrat_access_log`).one().n) };
  });
  expect(page.referenceTables).toEqual(expect.arrayContaining([{ table: '_substrat_access_log', kind: 'log', rows: held }]));
  expect(page.referenceTables!.map((t) => t.table).sort()).toEqual([
    '_substrat_access_log', '_substrat_admin_log', '_substrat_cost_days', '_substrat_ops_failures', '_substrat_sweep_runs', 'vertical_version_migrations',
  ]);
  for (const t of page.referenceTables!) expect(written[t.table], `${t.table} wrote rows on the first page: ${JSON.stringify(written)}`).toBeUndefined();
  expect(written['_directory_copy_tables'] ?? 0, JSON.stringify(written)).toBeLessThanOrEqual(120);
});

it('names them on a copy of ONE page too, whose first page is also its last and drops the snapshot', async () => {
  const stub = env.CONTROL_PLANE.get(env.CONTROL_PLANE.idFromName(`ref-tables-one-${ulid()}`));
  const page = await runInDurableObject(stub, (instance) =>
    (instance as unknown as { exportDumpPage(c: null, o: object): Promise<DirectoryDumpPage> }).exportDumpPage(null, { byReference: 'on', maxBytes: 1e9 }));
  expect(page.next).toBeNull();
  expect(page.referenceTables!.length).toBe(6);
});

import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import type { SqliteScopeHost } from '@substrat-run/adapter-sqlite';
import { buildDemoHost, meridianManifest, meridianModule, seedDemo, type DemoWorld, type ExpenseRow } from '../src/index.js';

/**
 * The payloads Meridian states for the `hr.*` events it emits from code (#3367) are the payloads
 * it actually emits. `emittedPayloads` is declarative — the host never reads it — so nothing else
 * would notice a declaration that drifted from an emit site: the generated `asyncapi.json` would
 * publish the wrong shape and stay green under its own `--check`.
 *
 * Every event type is driven once through its operation (both expense decisions, and time with no
 * project so `projectId` is null), and every `hr.*` row in the outbox is parsed by the schema the
 * module states for its (type, schemaVersion).
 */
describe('Meridian emitted payloads (#3367)', () => {
  let dir: string;
  let host: SqliteScopeHost;
  let w: DemoWorld;

  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), 'substrat-hr-payloads-'));
    host = buildDemoHost(dir);
    w = await seedDemo(host, dir);
  });

  afterAll(async () => {
    await host.close();
    rmSync(dir, { recursive: true, force: true });
  });

  it('states one payload per hr.* type it emits, and every emitted payload parses under it', async () => {
    const key = (e: { type: string; schemaVersion: number }) => `${e.type}@v${e.schemaVersion}`;
    const declared = new Map((meridianModule.emittedPayloads ?? []).map((e) => [key(e), e.payload]));
    expect([...declared.keys()].sort()).toEqual(meridianManifest.events.emits.map(key).sort());

    const elin = await host.getScope(w.elin, w.t1, w.sSe);
    const mats = await host.getScope(w.mats, w.t1, w.sSe);
    const petra = await host.getScope(w.petra, w.t1, w.sSe);
    await elin.invoke('hr/log-time', { employeeId: w.elinEmpId, projectId: w.projectId, workDate: '2026-07-13', hours: '8' });
    await elin.invoke('hr/log-time', { employeeId: w.elinEmpId, workDate: '2026-07-14', hours: '7.5' });
    for (const decision of ['approve', 'reject'] as const) {
      const exp = await elin.invoke<ExpenseRow>('hr/submit-expense', {
        employeeId: w.elinEmpId, description: 'Tåg', amount: '640', category: 'travel',
      });
      await mats.invoke('hr/decide-expense', { expenseId: exp.id, decision });
    }
    await petra.invoke('hr/payroll-export', { fromDate: '2026-07-01', toDate: '2026-07-31' });

    const db = new Database(join(dir, `${w.t1}__${w.sSe}.sqlite`), { readonly: true });
    const rows = db
      .prepare(`SELECT type, schema_version, payload FROM _substrat_outbox WHERE type LIKE 'hr.%' ORDER BY id`)
      .all() as { type: string; schema_version: number; payload: string }[];
    db.close();

    const refused = rows.flatMap((r) => {
      const result = declared.get(key({ type: r.type, schemaVersion: r.schema_version }))!.safeParse(JSON.parse(r.payload));
      return result.success ? [] : [{ type: r.type, payload: r.payload, issues: result.error.issues }];
    });
    expect(refused).toEqual([]);
    expect(new Set(rows.map((r) => key({ type: r.type, schemaVersion: r.schema_version })))).toEqual(new Set(declared.keys()));
  });
});

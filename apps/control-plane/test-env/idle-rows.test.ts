import { env, runDurableObjectAlarm, runInDurableObject } from 'cloudflare:test';
import { beforeAll, describe, expect, it, vi } from 'vitest';
import { appInstallIndexStub, CloudflareScopeHost, kickCoalescerName, registryStub, tenantDirectoryStub } from '@substrat-run/adapter-cloudflare';
import { platformActorId, scopeId, tenantId } from '@substrat-run/contracts';
import { ulid } from '@substrat-run/kernel';
import worker, { drainScopeAnswer } from '../src/worker.js';
import { countRowsWritten, totalOf, useStorage } from '../../../packages/adapter-cloudflare/test/rows-written.js';
import { warmControlPlane } from '../test/do-warmup.js';

/**
 * The directory split's rows written while nothing happens, under TEST's own switches (`env.test`:
 * the mirror, the backfill, the comparison, the cut-over, the tenant summary and the install index).
 */
const actor = platformActorId.parse(ulid());
const host = () => new CloudflareScopeHost({ scope: env.SCOPE, controlPlane: env.CONTROL_PLANE });
const directory = () => env.CONTROL_PLANE.get(env.CONTROL_PLANE.idFromName('control-plane')) as unknown as {
  settleDirectoryMirror(): Promise<unknown>;
  settleDirectoryBackfill(): Promise<unknown>;
  settleDirectoryVerify(): Promise<unknown>;
  setTenantName(tenantId: string, name: string): Promise<unknown>;
  pruneTelemetry(limit: number): Promise<unknown>;
};

const MINUTE = 60_000;
declare const __REGION_DDL__: string;
const TENANTS = 3;

describe('rows written by an idle directory split (TEST switches)', () => {
  const tenants: string[] = [];
  const scopes: { t: string; s: string }[] = [];
  /** The statements that read the most rows, the rest summed. */
  const seen = new Map<string, { statements: number; rows: number }>();
  const top = (r: Record<string, { statements: number; rows: number }>, n = 12) => {
    const all = Object.entries(r);
    for (const [k, v] of all) {
      const was = seen.get(k) ?? { statements: 0, rows: 0 };
      seen.set(k, { statements: was.statements + v.statements, rows: was.rows + v.rows });
    }
    const rest = all.slice(n).reduce((a, [, v]) => ({ statements: a.statements + v.statements, rows: a.rows + v.rows }), { statements: 0, rows: 0 });
    const byKind: Record<string, number> = {};
    for (const [k, v] of all) byKind[k.split(' ')[0]!] = (byKind[k.split(' ')[0]!] ?? 0) + v.rows;
    return { total: all.reduce((a, [, v]) => a + v.rows, 0), byKind, top: Object.fromEntries(all.slice(0, n).map(([k, v]) => [k.slice(0, 260), v])), rest };
  };
  const app = `idle-${ulid().toLowerCase()}`;
  /** Every object the split keeps for this fleet, whose alarms an idle period fires. */
  const objects = (): { name: string; stub: DurableObjectStub }[] => [
    { name: 'directory', stub: env.CONTROL_PLANE.get(env.CONTROL_PLANE.idFromName('control-plane')) },
    { name: 'registry', stub: registryStub(env.DIRECTORY_REGISTRY as never) as unknown as DurableObjectStub },
    { name: 'install-index', stub: appInstallIndexStub(env.APP_INSTALL_INDEX as never, app) as unknown as DurableObjectStub },
    ...tenants.map((t) => ({ name: `tenant ${t.slice(-4)}`, stub: tenantDirectoryStub(env.TENANT_DIRECTORY as never, t, 'global') as unknown as DurableObjectStub })),
  ];
  /** Fire each object's alarm that falls due within `ms`, once. */
  const alarmsWithin = async (ms: number) => {
    const fired: string[] = [];
    for (const { name, stub } of objects()) {
      const at = await runInDurableObject(stub, (_i, state) => state.storage.getAlarm());
      if (at !== null && at <= Date.now() + ms && (await runDurableObjectAlarm(stub))) fired.push(name);
    }
    return fired;
  };
  const settle = async () => {
    for (let i = 0; i < 6; i++) {
      await directory().settleDirectoryMirror();
      await directory().settleDirectoryBackfill();
      await directory().settleDirectoryVerify();
      await alarmsWithin(10 * MINUTE);
    }
  };
  const ageTenantObjects = async (ms: number) => {
    for (const t of tenants) {
      await runInDurableObject(tenantDirectoryStub(env.TENANT_DIRECTORY as never, t, 'global') as unknown as DurableObjectStub, (_i, state: DurableObjectState) => {
        for (const table of ['_substrat_directory_summary', '_substrat_install_projection']) {
          const back = (col: string) => `${col} = CASE WHEN ${col} IS NULL THEN NULL ELSE strftime('%Y-%m-%dT%H:%M:%fZ', ${col}, '-${ms / 1000} seconds') END`;
          state.storage.sql.exec(`UPDATE ${table} SET ${back('projected_at')}, ${back('due_at')} WHERE id = 1`);
        }
      });
    }
  };
  const pass = (cron: string, laterMs = 0) =>
    worker.scheduled({ cron, scheduledTime: Date.now() + laterMs } as ScheduledController, env as never);

  beforeAll(async () => {
    await warmControlPlane(env.CONTROL_PLANE);
    const db = env.AUTH_DB as D1Database;
    await db.batch(__REGION_DDL__.split(';').filter((sql) => sql.trim()).map((sql) => db.prepare(sql)));
    await runInDurableObject(env.CONTROL_PLANE.get(env.CONTROL_PLANE.idFromName('control-plane')), (_i, state) => useStorage(state.storage));
    const h = host();
    for (let i = 0; i < TENANTS; i++) {
      const t = tenantId.parse(ulid());
      tenants.push(t);
      await h.admin.createTenant(actor, { id: t, slug: `idle-${t.toLowerCase()}`, name: 'Idle' });
      if (i === 0) await h.admin.registerVertical(actor, { slug: app, name: 'Idle', source: 'cli', ownerTenant: t });
      for (let j = 0; j < 2; j++) {
        const s = scopeId.parse(ulid());
        await h.provisionScope(actor, { tenantId: t, scopeId: s, ...(i === 0 ? { vertical: app } : {}) });
        scopes.push({ t, s });
        await h.admin.activateScope(actor, t, s);
      }
    }
    await settle();
  }, 600_000);

  it('survey', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.spyOn(console, 'log').mockImplementation(() => {});
    const rows = countRowsWritten();
    rows.take();
    const minute = { fired: await alarmsWithin(MINUTE), rows: rows.take() };

    // The first quarter-hour takes what is due once a day (the directory's copy, the meter day);
    // the second is the steady one.
    const runQuarter = async (laterMs: number) => {
      const quarter: Record<string, Record<string, number>> = {};
      const reads: Record<string, unknown> = {};
      await pass('*/15 * * * *', laterMs);
      quarter['*/15 pass'] = rows.take();
      reads['*/15 pass'] = top(rows.takeReads());
      for (let i = 0; i < 5; i++) await pass('*/3 * * * *', laterMs + i * 3 * MINUTE);
      quarter['5 × */3 pass'] = rows.take();
      reads['5 × */3 pass'] = top(rows.takeReads());
      // The clock does not move in the pool: a quarter-hour passing is the projections' times moving back.
      await ageTenantObjects(15 * MINUTE);
      rows.take();
      const fired = await alarmsWithin(15 * MINUTE);
      await directory().settleDirectoryMirror();
      quarter['alarms and flush'] = rows.take();
      reads['alarms and flush'] = top(rows.takeReads());
      return { quarter, fired, reads };
    };
    const first = await runQuarter(0);
    await runQuarter(15 * MINUTE);
    await runQuarter(30 * MINUTE);
    const dump = () => runInDurableObject(tenantDirectoryStub(env.TENANT_DIRECTORY as never, tenants[0]!, 'global') as unknown as DurableObjectStub, (_i, state: DurableObjectState) =>
      ['_substrat_directory_summary', '_substrat_install_projection'].map((t) => state.storage.sql.exec(`SELECT change_seq, projected_seq, projected_at, due_at, attempted_at FROM ${t}`).one()));
    console.info(`IDLE-DUMP before ${JSON.stringify(await dump())}`);
    const steady = await runQuarter(45 * MINUTE);
    const nextDay = await runQuarter(24 * 60 * MINUTE + 45 * MINUTE);
    console.info(`IDLE-READS ${JSON.stringify(steady.reads, null, 1)}`);
    console.info(`IDLE-NEXTDAY ${JSON.stringify(nextDay.quarter)}`);
    console.info(`IDLE-DUMP after ${JSON.stringify(await dump())} ${JSON.stringify(steady.quarter)}`);
    const directoryRows = await runInDurableObject(env.CONTROL_PLANE.get(env.CONTROL_PLANE.idFromName('control-plane')), (_i, state) => {
      let n = 0;
      for (const { name } of state.storage.sql.exec(`SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' AND name NOT LIKE '_cf_%'`).toArray() as { name: string }[])
        n += Number(state.storage.sql.exec(`SELECT count(*) AS n FROM "${name}"`).one().n);
      return n;
    });
    const cp = env.CONTROL_PLANE.get(env.CONTROL_PLANE.idFromName('control-plane'));
    const logs = await runInDurableObject(cp, (_i, state) => ({
      admin: state.storage.sql.exec(`SELECT action, tenant_id IS NOT NULL AS t FROM _substrat_admin_log ORDER BY rowid DESC LIMIT 8`).toArray(),
      access: state.storage.sql.exec(`SELECT method, actor FROM _substrat_access_log ORDER BY rowid DESC LIMIT 6`).toArray(),
      adminIdx: state.storage.sql.exec(`SELECT name FROM sqlite_master WHERE type = 'index' AND tbl_name IN ('_substrat_admin_log','_substrat_access_log','_substrat_sweep_runs')`).toArray(),
    }));
    console.info(`IDLE-LOGS ${JSON.stringify(logs)}`);
    rows.take();
    // One comparison run, as one comes due every six hours: the last one's end moved back seven.
    await runInDurableObject(cp, (_i, state) => {
      state.storage.sql.exec(`UPDATE directory_mirror_verify_run SET finished_at = strftime('%Y-%m-%dT%H:%M:%fZ', finished_at, '-7 hours'), started_at = strftime('%Y-%m-%dT%H:%M:%fZ', started_at, '-7 hours') WHERE finished_at IS NOT NULL`);
    });
    rows.take();
    for (let i = 0; i < 10; i++) await directory().settleDirectoryVerify();
    console.info(`IDLE-VERIFY ${JSON.stringify(rows.take())}`);
    console.info(`IDLE-SIZE tenants=${tenants.length} directoryRows=${directoryRows}`);

    await directory().setTenantName(tenants[0]!, 'Renamed');
    await directory().settleDirectoryMirror();
    const write = { 'setTenantName + flush': rows.take() };
    const writeAlarms = { fired: await alarmsWithin(15 * MINUTE), rows: rows.take() };

    console.info(`IDLE-ROWS ${JSON.stringify({ minute, first: first.quarter, quarter: { ...steady.quarter, fired: steady.fired }, write, writeAlarms, triggers: rows.triggersOn() }, null, 1)}`);
    console.info(`IDLE-TOTALS ${JSON.stringify({
      minute: totalOf(minute.rows),
      first: Object.fromEntries(Object.entries(first.quarter).map(([k, v]) => [k, totalOf(v)])),
      quarter: Object.fromEntries(Object.entries(steady.quarter).map(([k, v]) => [k, totalOf(v)])),
      write: totalOf(write['setTenantName + flush']),
      writeAlarms: totalOf(writeAlarms.rows),
    })}`);
    expect(tenants).toHaveLength(TENANTS);
  }, 300_000);
  it('one empty kicked drain, one pulse landing and its retention delete', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.spyOn(console, 'log').mockImplementation(() => {});
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const rows = countRowsWritten();
    const { t, s } = scopes[0]!;
    await settle();
    rows.take();
    rows.takeReads();
    const out: Record<string, unknown> = {};

    // The kick a scope's sweeper sends when it raised its report: the drain object queues it, its alarm drains.
    const answer = await drainScopeAnswer(env as never, { tenantId: t, scopeId: s, platformRequests: true });
    const kick = env.PLATFORM_DRAIN_KICK.get(env.PLATFORM_DRAIN_KICK.idFromName(kickCoalescerName(tenantId.parse(t), scopeId.parse(s))));
    const kicked = await runDurableObjectAlarm(kick);
    await directory().settleDirectoryMirror();
    out['empty kicked drain'] = { answer: await answer.json(), kicked, written: rows.take(), read: top(rows.takeReads()) };

    // The pulse as the drain lands it (sweepRunsHandler), recorded already past its retention so the prune takes it.
    const at = new Date(Date.now() - 15 * 24 * 60 * MINUTE).toISOString();
    await host().admin.recordSweepRun({
      kind: 'schedule', unit: `${s}:pulse/op`, outcome: 'skipped', tenantId: t as never, scopeId: s as never, vertical: app,
      version: null, operation: 'pulse/op', eventType: null, observedAt: null, error: null, elapsedMs: null,
      at: at as never, requestId: ulid(),
    } as never);
    await directory().settleDirectoryMirror();
    out['pulse landing'] = { written: rows.take(), read: top(rows.takeReads()) };
    await ageTenantObjects(15 * MINUTE);
    rows.take();
    rows.takeReads();
    out['pulse landing (alarms)'] = { fired: await alarmsWithin(15 * MINUTE), written: rows.take(), read: top(rows.takeReads()) };

    const pruned = await directory().pruneTelemetry(100);
    await directory().settleDirectoryMirror();
    out['retention delete'] = { pruned, written: rows.take(), read: top(rows.takeReads()) };
    out.sweepRunsLeft = await runInDurableObject(env.CONTROL_PLANE.get(env.CONTROL_PLANE.idFromName('control-plane')), (_i, state) =>
      state.storage.sql.exec(`SELECT unit, at, tenant_id FROM _substrat_sweep_runs WHERE unit LIKE '%pulse/op'`).toArray());
    out.schema = await runInDurableObject(tenantDirectoryStub(env.TENANT_DIRECTORY as never, t, 'global') as unknown as DurableObjectStub, (_i, state: DurableObjectState) =>
      state.storage.sql.exec(`SELECT type, count(*) AS n FROM sqlite_master GROUP BY type`).toArray());
    out.probes = await runInDurableObject(tenantDirectoryStub(env.TENANT_DIRECTORY as never, t, 'global') as unknown as DurableObjectStub, (_i, state: DurableObjectState) => {
      const read = (q: string, ...b: unknown[]) => { try { const c = state.storage.sql.exec(q, ...b); const n = c.toArray().length; return { n, rowsRead: c.rowsRead }; } catch (e) { return String(e); } };
      return {
        master: read(`SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?`, '_substrat_directory_summary'),
        masterAbsent: read(`SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?`, '_substrat_connections_lake'),
        tableList: read(`SELECT 1 FROM pragma_table_list(?)`, '_substrat_directory_summary'),
        tableListAbsent: read(`SELECT 1 FROM pragma_table_list(?)`, '_substrat_connections_lake'),
        tableListWhere: read(`SELECT 1 FROM pragma_table_list WHERE name = ?`, '_substrat_directory_summary'),
      };
    });
    out.plans = await runInDurableObject(env.CONTROL_PLANE.get(env.CONTROL_PLANE.idFromName('control-plane')), (_i, state) => {
      const scans: Record<string, unknown> = {};
      for (const [key, v] of seen) {
        if (!key.startsWith('directory ')) continue;
        const q = key.slice('directory '.length);
        if (!/^\s*(SELECT|WITH|UPDATE|DELETE)/i.test(q)) continue;
        try {
          const plan = (state.storage.sql.exec(`EXPLAIN QUERY PLAN ${q}`, ...Array.from({ length: (q.match(/\?/g) ?? []).length }, () => null)).toArray() as { detail: string }[]).map((r) => r.detail);
          if (/LIMIT 1$/.test(q)) continue;
          if (plan.some((d) => /^SCAN (?!json_each|CONSTANT)/.test(d) && !/COVERING INDEX|USING INDEX/.test(d))) scans[q.slice(0, 220)] = { ...v, plan };
        } catch (e) { scans[q.slice(0, 220)] = { ...v, error: String(e).slice(0, 120) }; }
      }
      return scans;
    });
    out.directorySchema = await runInDurableObject(env.CONTROL_PLANE.get(env.CONTROL_PLANE.idFromName('control-plane')), (_i, state) =>
      state.storage.sql.exec(`SELECT type, count(*) AS n FROM sqlite_master GROUP BY type`).toArray());
    console.info(`IDLE-PULSE ${JSON.stringify(out, null, 1)}`);
  }, 300_000);
  it('one push and one promote', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.spyOn(console, 'log').mockImplementation(() => {});
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const rows = countRowsWritten();
    await settle();
    rows.take();
    rows.takeReads();
    const out: Record<string, unknown> = {};
    const h = host();
    const id = ulid();
    // A push as the API stores it, through the audited seam (the upload and the API's own reads around it are not here).
    await h.admin.publishVersion(actor, {
      id, verticalSlug: app, version: `1.0.${id.toLowerCase()}`, manifestDigest: `m-${id}`, permissionDigest: 'p', migrationDigest: 'g',
      deploymentRef: `idle-${id.toLowerCase()}`, manifestJson: JSON.stringify({}),
    } as never);
    await directory().settleDirectoryMirror();
    out.push = { written: rows.take(), read: top(rows.takeReads(), 15) };
    try {
      await h.admin.promoteVersion(actor, app, 'prod' as never, id);
      out.promoteOutcome = 'promoted';
    } catch (e) {
      out.promoteOutcome = String(e).slice(0, 200);
    }
    await directory().settleDirectoryMirror();
    out.promote = { written: rows.take(), read: top(rows.takeReads(), 15) };
    await ageTenantObjects(15 * MINUTE);
    rows.take();
    rows.takeReads();
    out.alarms = { fired: await alarmsWithin(15 * MINUTE), written: rows.take(), read: top(rows.takeReads()) };
    out.plans = await runInDurableObject(env.CONTROL_PLANE.get(env.CONTROL_PLANE.idFromName('control-plane')), (_i, state) => {
      const scans: Record<string, unknown> = {};
      for (const [key, v] of seen) {
        if (!key.startsWith('directory ')) continue;
        const q = key.slice('directory '.length);
        if (!/^\s*(SELECT|WITH|UPDATE|DELETE)/i.test(q) || /LIMIT 1$/.test(q)) continue;
        try {
          const plan = (state.storage.sql.exec(`EXPLAIN QUERY PLAN ${q}`, ...Array.from({ length: (q.match(/\?/g) ?? []).length }, () => null)).toArray() as { detail: string }[]).map((r) => r.detail);
          if (plan.some((d) => /^SCAN (?!json_each|CONSTANT|pragma_)/.test(d) && !/COVERING INDEX|USING INDEX/.test(d))) scans[q.slice(0, 220)] = { ...v, plan };
        } catch (e) { scans[q.slice(0, 220)] = { ...v, error: String(e).slice(0, 120) }; }
      }
      return scans;
    });
    console.info(`IDLE-PUSH ${JSON.stringify(out, null, 1)}`);
  }, 300_000);
});

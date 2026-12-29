import { env, runInDurableObject } from 'cloudflare:test';
import { expect, it } from 'vitest';
import { ulid } from '@substrat-run/kernel';
import { countRowsWritten } from '../../../tools/vitest/rows-written.mjs';
import { FAILURE_REPEAT_REFRESH_MS, SKIP_REPEAT_REFRESH_MS } from '../src/directory-tenant-ledgers.js';

// A held scope (suspended, or under a suspended tenant) keeps every due schedule due, and its sweeper
// says so for each of them on every pass, two minutes apart: an hour is thirty passes of seven entries.
const SCHEDULES = ['wake', 'reap', 'assign', 'escalate', 'tag', 'close', 'notify'];
const PASS_MS = 120_000;
const HOUR_START = Date.parse('2030-01-01T10:00:00.000Z');
const NOW = '2026-11-26T00:00:00.000Z';
const HELD = "held by the scope's lifecycle";
const SILENT_AFTER_MS = 30 * 60_000; // the dashboard's `SWEEPER_SILENT_AFTER_MS`

type Directory = {
  createTenant(id: string, slug: string, name: string, at: string): Promise<unknown>;
  recordSweepRun(row: object): unknown;
  settleDirectoryMirror(): Promise<unknown>;
};

let seq = 0;
const entry = (tenant: string, scope: string, operation: string, atMs: number, over: Record<string, unknown> = {}) => ({
  // Ids in arrival order, as the directory's own ulid gives them.
  id: `${String(++seq).padStart(10, '0')}-${operation}`, kind: 'schedule', unit: `${scope}:${operation}`, outcome: 'skipped',
  tenant_id: tenant, scope_id: scope, vertical: 'acme', version: 'v1', operation, connection_id: null, error: HELD,
  elapsed_ms: null, request_id: `req-${seq}`, event_type: null, observed_at: null, platform_requests: null,
  at: new Date(atMs).toISOString(), ...over,
});

/** One held scope's hour, on a fresh directory of `ns`: rows written per table, and its longest gap without a row. */
async function heldHour(ns: DurableObjectNamespace, mirrored: boolean) {
  const stub = ns.get(ns.idFromName(`repeat-${ulid()}`));
  const directory = stub as unknown as Directory;
  const tenant = ulid();
  const scope = ulid();
  await directory.createTenant(tenant, `r-${tenant.toLowerCase()}`, 'Held', NOW);
  if (mirrored) await directory.settleDirectoryMirror();
  const counter = await runInDurableObject(stub, (_i, state) => countRowsWritten(() => state.storage));
  for (let at = HOUR_START; at < HOUR_START + 3_600_000; at += PASS_MS) {
    for (const op of SCHEDULES) await directory.recordSweepRun(entry(tenant, scope, op, at));
  }
  if (mirrored) await directory.settleDirectoryMirror();
  const written = counter.total();
  counter.stop();
  const times = await runInDurableObject(stub, (_i, state) =>
    (state.storage.sql.exec(`SELECT at FROM _substrat_sweep_runs WHERE scope_id = ? ORDER BY at`, scope).toArray() as { at: string }[]).map((r) => Date.parse(r.at)));
  let gap = 0;
  for (let i = 1; i < times.length; i++) gap = Math.max(gap, times[i]! - times[i - 1]!);
  return { written, rows: times.length, gap };
}

const sum = (w: Record<string, number>, part: string) => Object.entries(w).filter(([t]) => t.includes(part)).reduce((n, [, v]) => n + v, 0);
const all = (w: Record<string, number>) => Object.values(w).reduce((n, v) => n + v, 0);

it('a held scope with seven schedules writes one row per schedule a twenty-minute window for an hour, mirror off and on, and never looks silent', async () => {
  const off = await heldHour(env.CONTROL_PLANE, false);
  const on = await heldHour(env.MIRROR_CONTROL_PLANE, true);
  const report = `rows written per table: mirror off ${JSON.stringify(off.written)}, mirror on ${JSON.stringify(on.written)}`;
  console.info(`SWEEP-REPEAT ${JSON.stringify({ off: { total: all(off.written), rows: off.rows }, on: { total: all(on.written), rows: on.rows } })}`);
  // Before: a row for every entry, 210 an hour, each the table and its five indexes: 1,260 rows. With the mirror on,
  // also the outbox row, its state, the tenant object's copy (the table and six indexes) and its mirror mark: 16 an
  // entry, 3,360. Now three windows of seven.
  expect(off.rows).toBe(3 * SCHEDULES.length);
  expect(on.rows).toBe(3 * SCHEDULES.length);
  expect(sum(off.written, '_substrat_sweep_runs'), report).toBeLessThanOrEqual(3 * SCHEDULES.length * 6);
  expect(all(off.written), report).toBeLessThanOrEqual(3 * SCHEDULES.length * 6);
  expect(all(on.written), report).toBeLessThanOrEqual(3 * SCHEDULES.length * 16);
  // The scope's newest row is its liveness: renewed inside the dashboard's thirty minutes.
  expect(off.gap).toBeLessThanOrEqual(SKIP_REPEAT_REFRESH_MS);
  expect(off.gap).toBeLessThan(SILENT_AFTER_MS);
}, 60_000);

it('an entry is written when its outcome, reason, error or version changes, when a run fires, when it is older than the newest, and once its window is over', async () => {
  const stub = env.CONTROL_PLANE.get(env.CONTROL_PLANE.idFromName(`repeat-${ulid()}`));
  const directory = stub as unknown as Directory;
  const tenant = ulid();
  const scope = ulid();
  const t = HOUR_START;
  const m = 60_000;
  const sent: [number, Record<string, unknown>, boolean][] = [
    [0, {}, true],
    [2 * m, {}, false], // the same, two minutes on
    [4 * m, { error: 'switched off or held on this scope' }, true], // another reason
    [6 * m, { error: 'switched off or held on this scope', version: 'v2' }, true], // another version
    [8 * m, { outcome: 'failed', error: 'boom', version: 'v2' }, true],
    [10 * m, { outcome: 'failed', error: 'boom', version: 'v2' }, false],
    [12 * m, { outcome: 'failed', error: 'other', version: 'v2' }, true], // another error
    [14 * m, { outcome: 'ok', error: null, version: 'v2' }, true], // a run that fired
    [16 * m, { outcome: 'ok', error: null, version: 'v2' }, true], // and every one after it
    [18 * m, { outcome: 'failed', error: 'other', version: 'v2' }, true], // the newest is the ok run
    [18 * m + FAILURE_REPEAT_REFRESH_MS - 1, { outcome: 'failed', error: 'other', version: 'v2' }, false],
    [18 * m + FAILURE_REPEAT_REFRESH_MS, { outcome: 'failed', error: 'other', version: 'v2' }, true], // its window is over
    [17 * m, { outcome: 'failed', error: 'other', version: 'v2' }, true], // older than the newest: never held back
  ];
  for (const [after, over] of sent) await directory.recordSweepRun(entry(tenant, scope, 'tick', t + after, over));
  const kept = await runInDurableObject(stub, (_i, state) =>
    (state.storage.sql.exec(`SELECT at FROM _substrat_sweep_runs WHERE scope_id = ? ORDER BY id`, scope).toArray() as { at: string }[]).map((r) => Date.parse(r.at) - t));
  expect(kept).toEqual(sent.filter(([, , written]) => written).map(([after]) => after));
});

it('a schedule that fails on every pass, beside its scope\'s pulse, writes one failure and one pulse a window for an hour, and never looks silent', async () => {
  // A one-minute schedule that always fails, run by every pass two minutes apart, and the scope's pulse in the
  // first three minutes of every ten (`schedulePulseDue`): the two share the unit `<scope>:<operation>`. Each
  // compared with the unit's newest row, the other broke its hold, and both were written in every pass of the
  // pulse window: four rows a window. Now a failure is compared with the newest run and a pulse with the newest pulse.
  const stub = env.CONTROL_PLANE.get(env.CONTROL_PLANE.idFromName(`repeat-${ulid()}`));
  const directory = stub as unknown as Directory;
  const tenant = ulid();
  const scope = ulid();
  await directory.createTenant(tenant, `r-${tenant.toLowerCase()}`, 'Failing', NOW);
  const counter = await runInDurableObject(stub, (_i, state) => countRowsWritten(() => state.storage));
  for (let at = HOUR_START; at < HOUR_START + 3_600_000; at += PASS_MS) {
    await directory.recordSweepRun(entry(tenant, scope, 'tick', at, { outcome: 'failed', error: 'the provider is down' }));
    if (at % (10 * 60_000) < 3 * 60_000) await directory.recordSweepRun(entry(tenant, scope, 'tick', at + 1, { error: null }));
  }
  const written = counter.total();
  counter.stop();
  const rows = await runInDurableObject(stub, (_i, state) =>
    state.storage.sql.exec(`SELECT outcome, at FROM _substrat_sweep_runs WHERE scope_id = ? ORDER BY id`, scope).toArray() as { outcome: string; at: string }[]);
  const report = `rows written per table: ${JSON.stringify(written)}; rows ${JSON.stringify(rows.map((r) => `${r.outcome} ${r.at.slice(11, 16)}`))}`;
  // Six windows: a failure and a pulse in each, each row the table and its five indexes. Before: 25 rows, the two
  // breaking each other's hold in both passes of the pulse window (150 rows written to the table, 55 to the findings).
  expect(rows.filter((r) => r.outcome === 'failed'), report).toHaveLength(6);
  expect(rows.filter((r) => r.outcome === 'skipped'), report).toHaveLength(6);
  expect(sum(written, '_substrat_sweep_runs'), report).toBeLessThanOrEqual(12 * 6);
  // A written failure observes its finding; a held one does not.
  expect(sum(written, '_substrat_findings'), report).toBeLessThanOrEqual(27);
  expect(Object.keys(written).filter((t) => !t.includes('_substrat_sweep_runs') && !t.includes('_substrat_findings')), report).toEqual([]);
  // The newest failure is the schedule's `lastRun`: at most the failure window old at every pass.
  const failures = rows.filter((r) => r.outcome === 'failed').map((r) => Date.parse(r.at));
  for (let i = 1; i < failures.length; i++) expect(failures[i]! - failures[i - 1]!).toBeLessThanOrEqual(FAILURE_REPEAT_REFRESH_MS + PASS_MS);
  const times = rows.map((r) => Date.parse(r.at));
  for (let i = 1; i < times.length; i++) expect(times[i]! - times[i - 1]!).toBeLessThan(SILENT_AFTER_MS);
}, 30_000);

import { env, runInDurableObject } from 'cloudflare:test';
import { beforeAll, expect, it } from 'vitest';
import { countRowsWritten } from '../../../tools/vitest/rows-written.js';
import { warmControlPlane } from './do-warmup.js';

// What an adapter older than the pulse window sends for a scope with nothing due: after the platform's
// own filter (`sweepRunsHandler`), one `skipped` schedule entry per request, every pass inside the
// first three minutes of each ten, and passes are two minutes apart, so a scope pulses twice a window.
const SCOPES = 256;
const PASS_MS = 120_000;
const MIN = 60_000;
const HOUR_START = Date.parse('2030-01-01T10:00:00.000Z');
const scopes = Array.from({ length: SCOPES }, (_, i) => `01SCOPE${String(i).padStart(19, '0')}`);

type Cp = {
  recordSweepRun(row: object): unknown;
  recordSweepPulses(input: object): { held: number };
  listSweepRuns(q: object): { id: string; scopeId: string; at: string; tenantId: string | null; version: string | null }[];
  pruneTelemetry(limit: number): { sweepRuns: number };
};
const inCp = <T>(f: (cp: Cp, state: DurableObjectState) => Promise<T> | T): Promise<T> =>
  runInDurableObject(env.CONTROL_PLANE.get(env.CONTROL_PLANE.idFromName('control-plane')), (i, s) => f(i as unknown as Cp, s));

const pulse = (scope: string, atMs: number, over: Record<string, unknown> = {}) => ({
  id: `${atMs}-${scope}`, kind: 'schedule', unit: `${scope}:tick`, outcome: 'skipped', tenant_id: 'TENANT-A', scope_id: scope,
  vertical: 'acme', version: 'v1', operation: 'tick', connection_id: null, error: null, elapsed_ms: null,
  request_id: `req-${atMs}-${scope}`, event_type: null, observed_at: null, platform_requests: null, at: new Date(atMs).toISOString(), ...over,
});

beforeAll(async () => {
  await warmControlPlane(env.CONTROL_PLANE);
  await inCp((_cp, state) => {
    const add = (id: string, tenant: string) =>
      state.storage.sql.exec(`INSERT OR IGNORE INTO scopes (scope_id, tenant_id, vertical, created_at) VALUES (?, ?, 'acme', '2030-01-01T00:00:00.000Z')`, id, tenant);
    for (const s of scopes) add(s, 'TENANT-A');
    add('01SCOPEB000000000000000001', 'TENANT-B');
    add('01SCOPEC000000000000000001', 'TENANT-A');
    add('01SCOPED000000000000000001', 'TENANT-A');
  });
});

it('an hour of idle pulses from 256 scopes writes at most one key-value row per scope per window, and no sweep-run row', async () => {
  const result = await inCp(async (cp, state) => {
    const counter = countRowsWritten(() => state.storage);
    const kvPuts: string[] = [];
    const kv = state.storage.kv;
    const put = kv.put.bind(kv);
    (kv as { put: unknown }).put = (key: string, value: unknown) => { kvPuts.push(key); return put(key, value); };
    let sent = 0;
    for (let at = HOUR_START; at < HOUR_START + 3_600_000; at += PASS_MS) {
      if (at % 600_000 >= 180_000) continue; // `schedulePulseDue`
      for (const scope of scopes) { sent += 1; await cp.recordSweepRun(pulse(scope, at)); }
    }
    const written = counter.total();
    counter.stop();
    (kv as { put: unknown }).put = put;
    return { sent, written, kvPuts: kvPuts.length, readback: cp.listSweepRuns({ kind: 'schedule', limit: 1000 }).filter((r) => scopes.includes(r.scopeId)).length };
  });
  expect(result.sent).toBe(SCOPES * 12); // twelve requests a scope an hour arrive; the held stamp takes six
  const sweepRows = Object.entries(result.written).filter(([table]) => table.includes('_substrat_sweep_runs'));
  expect(sweepRows, `rows written per table: ${JSON.stringify(result.written)}`).toEqual([]);
  expect(result.kvPuts).toBeLessThanOrEqual(SCOPES * 6);
  expect(result.readback).toBe(SCOPES);
}, 120_000);

it('reads: a tenant sees only its own, a scope read is one key, a scope never heard from is absent, a stamp keeps its age', async () => {
  await inCp(async (cp) => {
    const t = HOUR_START + 5 * 3_600_000;
    await cp.recordSweepRun(pulse('01SCOPEB000000000000000001', t, { tenant_id: 'TENANT-B' }));
    await cp.recordSweepRun(pulse('01SCOPEC000000000000000001', t - 31 * MIN));
    expect((await cp.listSweepRuns({ tenantId: 'TENANT-B', limit: 50 })).map((r) => r.scopeId)).toEqual(['01SCOPEB000000000000000001']);
    expect((await cp.listSweepRuns({ tenantId: 'TENANT-A', limit: 1000 })).some((r) => r.scopeId === '01SCOPEB000000000000000001')).toBe(false);
    expect(await cp.listSweepRuns({ scopeId: '01SCOPED000000000000000001', limit: 1 })).toEqual([]); // never pulsed
    const [lost] = await cp.listSweepRuns({ scopeId: '01SCOPEC000000000000000001', limit: 1 });
    expect(lost!.at).toBe(new Date(t - 31 * MIN).toISOString()); // a sweeper that stopped keeps its last instant, so its reader ages it to silent
    expect(await cp.listSweepRuns({ scopeId: '01SCOPEB000000000000000001', outcome: 'ok' })).toEqual([]);
  });
});

it('paging with a cursor shows each stamp once and skips none', async () => {
  const seen = await inCp(async (cp) => {
    const t = HOUR_START + 7 * 3_600_000;
    for (const scope of scopes) await cp.recordSweepRun(pulse(scope, t + scopes.indexOf(scope) * 1000));
    await cp.recordSweepRun(pulse('01SCOPEB000000000000000001', t, { tenant_id: 'TENANT-B' }));
    const out: string[] = [];
    let cursor: string | undefined;
    for (;;) {
      const page = await cp.listSweepRuns({ kind: 'schedule', limit: 100, ...(cursor ? { cursor } : {}) });
      out.push(...page.map((r) => r.id));
      if (page.length < 100) break;
      cursor = page.at(-1)!.id;
    }
    return out;
  });
  expect(new Set(seen).size).toBe(seen.length);
  expect(seen.length).toBeGreaterThanOrEqual(SCOPES);
  expect([...seen].sort().reverse()).toEqual(seen);
});

it('a late pulse never moves a stamp back, a move to another version replaces it at once, and a pulse for a scope the directory lacks is dropped', async () => {
  await inCp(async (cp) => {
    const scope = '01SCOPEC000000000000000001';
    const t = HOUR_START + 6 * 3_600_000;
    await cp.recordSweepRun(pulse(scope, t));
    await cp.recordSweepRun(pulse(scope, t - 5 * MIN, { version: 'v0' })); // the old version, late
    expect((await cp.listSweepRuns({ scopeId: scope, limit: 1 }))[0]).toMatchObject({ at: new Date(t).toISOString(), version: 'v1' });
    await cp.recordSweepRun(pulse(scope, t + MIN, { version: 'v2' })); // within eight minutes, but a move
    expect((await cp.listSweepRuns({ scopeId: scope, limit: 1 }))[0]).toMatchObject({ version: 'v2' });
    await cp.recordSweepRun(pulse('01SCOPEGONE00000000000000', t));
    expect(await cp.listSweepRuns({ scopeId: '01SCOPEGONE00000000000000', limit: 1 })).toEqual([]);
  });
});

it('the prune drops a stamp past the retention, and one whose scope is gone once it is an hour old, and writes nothing when none is', async () => {
  const out = await inCp(async (cp, state) => {
    const now = Date.now();
    state.storage.kv.put('pulse:01SCOPED000000000000000001', { at: new Date(now - 15 * 86_400_000).toISOString(), unit: 'x', tenantId: 'TENANT-A', scopeId: '01SCOPED000000000000000001', vertical: 'acme', version: 'v1', operation: 'tick' });
    state.storage.kv.put('pulse:01SCOPEB000000000000000001', { at: new Date(now - 2 * 3_600_000).toISOString(), unit: 'x', tenantId: 'TENANT-B', scopeId: '01SCOPEB000000000000000001', vertical: 'acme', version: 'v1', operation: 'tick' });
    state.storage.sql.exec(`DELETE FROM scopes WHERE scope_id = '01SCOPEB000000000000000001'`);
    const counter = countRowsWritten(() => state.storage);
    const first = cp.pruneTelemetry(100).sweepRuns;
    const held = [...state.storage.kv.list({ prefix: 'pulse:' })].length;
    const wrote = counter.total();
    const second = cp.pruneTelemetry(100).sweepRuns;
    counter.stop();
    return { first, held, second, wrote, bGone: (await cp.listSweepRuns({ scopeId: '01SCOPEB000000000000000001', limit: 1 })).length };
  });
  expect(out, JSON.stringify(out)).toMatchObject({ first: expect.any(Number) });
  expect(out, JSON.stringify(out)).toMatchObject({ first: 2 }); // the 15-day stamp, and B's, two hours old with its scope gone
  expect(out.bGone).toBe(0);
  expect(out.second).toBe(0);
});

it('the same hour from an adapter that reports its idle scopes once a window is six calls, holds a stamp per scope, writes no sweep-run row, and vouches only for its own vertical', async () => {
  const out = await inCp(async (cp, state) => {
    state.storage.sql.exec(`INSERT OR IGNORE INTO scopes (scope_id, tenant_id, vertical, created_at) VALUES ('01SCOPEOTHER00000000000001', 'TENANT-A', 'other', '2030-01-01T00:00:00.000Z')`);
    const counter = countRowsWritten(() => state.storage);
    const t0 = HOUR_START + 8 * 3_600_000;
    let calls = 0;
    let held = 0;
    for (let at = t0; at < t0 + 3_600_000; at += 600_000) {
      calls += 1;
      held += cp.recordSweepPulses({
        vertical: 'acme', version: 'v1', at: new Date(at + 30_000).toISOString(),
        pulses: [...scopes, '01SCOPEOTHER00000000000001'].map((scopeId) => ({ scopeId, operation: 'tick' })),
      }).held;
    }
    const written = counter.total();
    counter.stop();
    return { calls, held, written, other: cp.listSweepRuns({ scopeId: '01SCOPEOTHER00000000000001', limit: 1 }).length };
  });
  expect(out.calls).toBe(6);
  expect(Object.keys(out.written).filter((k) => k.includes('_substrat_sweep_runs')), JSON.stringify(out.written)).toEqual([]);
  expect(out.held).toBe(SCOPES * 6);
  expect(out.other).toBe(0);
}, 120_000);

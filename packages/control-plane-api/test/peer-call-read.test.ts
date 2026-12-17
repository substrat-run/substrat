import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { SqliteScopeHost } from '@substrat-run/adapter-sqlite';
import { ulid } from '@substrat-run/kernel';
import { platformActorId, tenantId } from '@substrat-run/contracts';
import { createControlPlaneApi } from './setup/build-fixtures.js';
import { createCfObservabilityReader } from '../src/cf-observability.js';
import { DEV_ACTOR_HEADER, UNSAFE_devPlatformActorAuth, peerCallReport, type ObservabilityReader, type PeerCallCounts } from '../src/index.js';

/** D-90: the read of which deployed apps make a synchronous call into another app that is no query. */

afterEach(() => vi.unstubAllGlobals());

describe('the Cloudflare reader counts the lines a target’s door writes', () => {
  const line = (vertical: string | null, operation: string, extra: Record<string, unknown> = {}) => ({
    substrat: 'invocation',
    path: '/internal/vertical-invoke',
    principalKind: 'vertical',
    vertical,
    operation,
    eventCount: 0,
    ...extra,
  });
  const LINES = [
    // A command the switch would refuse, and one that wrote although declared a query.
    ...Array.from({ length: 2 }, () => line('acme/target', 'peer/note', { peerCaller: 'acme/caller', peerQuery: false, eventCount: 1 })),
    line('acme/target', 'peer/list', { peerCaller: 'acme/caller', peerQuery: true }),
    line('acme/target', 'peer/list', { peerCaller: 'acme/other', peerQuery: true, eventCount: 2 }),
    // A target whose host cannot say what is a query.
    line('acme/target', 'peer/odd', { peerCaller: 'acme/caller' }),
    // Queued calls (K-81): counted apart by operation and caller, out of `calls`, `emitted` and
    // `untargeted` even when they wrote. The control plane's delivery names no target; one that
    // does is still queued.
    line(null, 'peer/list', { peerCaller: 'acme/caller', peerQueued: true, eventCount: 1 }),
    line(null, 'peer/queue', { peerCaller: 'acme/caller', peerQueued: true, eventCount: 1 }),
    line('acme/target', 'peer/queue', { peerCaller: 'acme/caller', peerQueued: true }),
    // A target built before the field: no calling app named.
    line('acme/old', 'peer/note'),
    line('acme/old', 'peer/note'),
    // No target named.
    line(null, 'peer/note'),
    // Not a call from another app: a person's, another path, an app's own line.
    line('acme/target', 'peer/note', { principalKind: 'principal', peerCaller: 'acme/caller', peerQuery: false }),
    line('acme/target', 'peer/note', { path: '/api/notes', peerCaller: 'acme/caller', peerQuery: false }),
    { ...line('acme/target', 'peer/note', { peerCaller: 'acme/caller', peerQuery: false }), substrat: 'log' },
  ];
  type Filter = { key: string; operation: string; value: unknown } | { kind: 'group'; filterCombination: 'or' | 'and'; filters: Filter[] };
  const matches = (l: Record<string, unknown>, f: Filter): boolean => {
    if ('kind' in f) return f.filterCombination === 'or' ? f.filters.some((g) => matches(l, g)) : f.filters.every((g) => matches(l, g));
    if (f.operation === 'gte') return typeof l[f.key] === 'number' && (l[f.key] as number) >= (f.value as number);
    return l[f.key] === f.value;
  };

  it.each([
    ['leaves out a line whose group-by field is null', true],
    ['answers a null field as a group of its own', false],
  ])('a backend that %s: the same counts', async (_, dropsNull) => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async (_url: string, init: { body: string }) => {
        const { groupBys, filters } = (JSON.parse(init.body) as { parameters: { groupBys: Array<{ value: string }>; filters: Filter[] } }).parameters;
        const groups = new Map<string, { groups: Array<{ key: string; value: string | null }>; value: number }>();
        for (const l of LINES as Record<string, unknown>[]) {
          if (!filters.every((f) => matches(l, f))) continue;
          const values = groupBys.map(({ value: key }) => ({ key, value: (l[key] as string | undefined) ?? null }));
          if (dropsNull && values.some((v) => v.value === null)) continue;
          const id = JSON.stringify(values);
          groups.set(id, { groups: values, value: (groups.get(id)?.value ?? 0) + 1 });
        }
        const series = [{ time: '2026-12-02T00:00:00.000Z', data: [...groups.values()] }];
        return new Response(JSON.stringify({ success: true, result: { calculations: [{ series }] } }), { status: 200 });
      }),
    );
    const counts = await createCfObservabilityReader({ accountId: 'acct', apiToken: 't' }).peerCallCounts!({
      since: '2026-12-02T00:00:00.000Z',
      until: '2026-12-09T00:00:00.000Z',
    });
    const key = (r: { target: string; operation: string; caller?: string }) => `${r.target} ${r.operation} ${r.caller ?? ''}`;
    expect([...counts.rows].sort((a, b) => key(a).localeCompare(key(b)))).toEqual([
      { target: 'acme/target', operation: 'peer/list', caller: 'acme/caller', calls: 1, query: 1, notQuery: 0, emitted: 0 },
      { target: 'acme/target', operation: 'peer/list', caller: 'acme/other', calls: 1, query: 1, notQuery: 0, emitted: 1 },
      { target: 'acme/target', operation: 'peer/note', caller: 'acme/caller', calls: 2, query: 0, notQuery: 2, emitted: 2 },
      { target: 'acme/target', operation: 'peer/odd', caller: 'acme/caller', calls: 1, query: 0, notQuery: 0, emitted: 0 },
    ]);
    expect([...counts.queued].sort((a, b) => a.operation.localeCompare(b.operation))).toEqual([
      { operation: 'peer/list', caller: 'acme/caller', calls: 1 },
      { operation: 'peer/queue', caller: 'acme/caller', calls: 2 },
    ]);
    expect(counts).toMatchObject({ unnamed: [{ target: 'acme/old', operation: 'peer/note', calls: 2 }], untargeted: 1, sampled: false, complete: true });

    const report = peerCallReport(counts);
    expect(report.rows.map((r) => [r.operation, r.caller, r.verdict])).toEqual([
      ['peer/note', 'acme/caller', 'command'],
      ['peer/list', 'acme/other', 'command'],
      ['peer/odd', 'acme/caller', 'unknown'],
      ['peer/list', 'acme/caller', 'query'],
    ]);
    expect(report.summary).toEqual({ command: 2, query: 1, unknown: 1, queued: 3, unnamed: 2, untargeted: 1 });
    expect(report.clear).toBe(false);
  });

  it('a query-level sample marks the counts sampled, whatever each point says', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => {
        const series = [{ time: '2026-12-02T00:00:00.000Z', data: [{ groups: [{ key: 'principalKind', value: 'vertical' }], value: 1, sampleInterval: 1 }] }];
        return new Response(JSON.stringify({ success: true, result: { calculations: [{ series }], statistics: { abr_level: 10 } } }), { status: 200 });
      }),
    );
    const counts = await createCfObservabilityReader({ accountId: 'acct', apiToken: 't' }).peerCallCounts!({ since: '2026-12-02T00:00:00.000Z', until: '2026-12-09T00:00:00.000Z' });
    expect(counts.sampled).toBe(true);
  });

  it('a window of queries and queued calls, all attributed, whole and exact, is clear; an incomplete or sampled one is not', () => {
    const counts: PeerCallCounts = {
      since: 'a',
      until: 'b',
      rows: [{ target: 't', operation: 'o', caller: 'c', calls: 3, query: 3, notQuery: 0, emitted: 0 }],
      queued: [{ operation: 'write', caller: 'c', calls: 4 }],
      unnamed: [],
      untargeted: 0,
      sampled: false,
      complete: true,
    };
    expect(peerCallReport(counts).clear).toBe(true);
    expect(peerCallReport({ ...counts, complete: false }).clear).toBe(false);
    expect(peerCallReport({ ...counts, sampled: true }).clear).toBe(false);
  });
});

describe('GET /observability/peer-calls', () => {
  let dir: string;
  let host: SqliteScopeHost;
  const asStaff = { [DEV_ACTOR_HEADER]: platformActorId.parse(ulid()) };
  const BUILDER_HEADER = 'x-test-builder';
  const windows: { since: string; until: string }[] = [];
  const reader = {
    serviceMetrics: async () => [],
    recentLogs: async () => ({ events: [], incomplete: false }),
    peerCallCounts: async (w: { since: string; until: string }) => {
      windows.push(w);
      return { ...w, rows: [{ target: 't', operation: 'o', caller: 'c', calls: 1, query: 0, notQuery: 1, emitted: 0 }], queued: [], unnamed: [], untargeted: 0, sampled: false, complete: true };
    },
  } as unknown as ObservabilityReader;
  const appWith = (observability?: ObservabilityReader) =>
    createControlPlaneApi({
      host,
      authenticate: UNSAFE_devPlatformActorAuth(),
      authenticateBuilder: (req: Request) =>
        req.headers.get(BUILDER_HEADER) ? { actor: platformActorId.parse(ulid()), tenantId: tenantId.parse(ulid()), tenantSlug: 'builder-co' } : null,
      observability,
    });
  beforeAll(() => {
    dir = mkdtempSync(join(tmpdir(), 'cp-peer-calls-'));
    host = new SqliteScopeHost({ dir });
  });
  afterAll(async () => {
    await host.close();
    rmSync(dir, { recursive: true, force: true });
  });

  it('answers staff the judged rows over the log store’s whole retention by default, and a narrower window when asked', async () => {
    const app = appWith(reader);
    const res = await app.request('/observability/peer-calls', { headers: asStaff });
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ rows: [{ caller: 'c', verdict: 'command' }], summary: { command: 1 }, clear: false });
    const span = (w: { since: string; until: string }) => (Date.parse(w.until) - Date.parse(w.since)) / 3_600_000;
    expect(span(windows.at(-1)!)).toBe(168);
    await app.request('/observability/peer-calls?hours=24', { headers: asStaff });
    expect(span(windows.at(-1)!)).toBe(24);
    expect((await app.request('/observability/peer-calls?hours=169', { headers: asStaff })).status).toBe(400);
  });

  it('refuses a builder, and answers 501 where no reader counts the calls', async () => {
    expect((await appWith(reader).request('/observability/peer-calls', { headers: { [BUILDER_HEADER]: '1' } })).status).toBe(403);
    expect((await appWith(undefined).request('/observability/peer-calls', { headers: asStaff })).status).toBe(501);
  });
});

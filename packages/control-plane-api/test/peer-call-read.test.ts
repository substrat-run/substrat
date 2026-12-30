import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { SqliteScopeHost } from '@substrat-run/adapter-sqlite';
import { ulid } from '@substrat-run/kernel';
import { platformActorId, tenantId } from '@substrat-run/contracts';
import { createControlPlaneApi } from './setup/build-fixtures.js';
import { createCfObservabilityReader } from '../src/cf-observability.js';
import {
  DEV_ACTOR_HEADER,
  UNSAFE_devPlatformActorAuth,
  peerCallParts,
  peerCallReport,
  readPeerCallsInParts,
  type ObservabilityReader,
  type PeerCallCounts,
  type PeerCallReport,
} from '../src/index.js';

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

  /** Answers each query from `lines`; a null group-by field drops the line, or is a group of its own. */
  const store = (lines: readonly Record<string, unknown>[], dropsNull = true, before?: (query: number) => void) => {
    let asked = 0;
    return vi.fn(async (_url: string, init: { body: string }) => {
      before?.(++asked);
      const { groupBys, filters } = (JSON.parse(init.body) as { parameters: { groupBys: Array<{ value: string }>; filters: Filter[] } }).parameters;
      const groups = new Map<string, { groups: Array<{ key: string; value: string | null }>; value: number }>();
      for (const l of lines) {
        if (!filters.every((f) => matches(l, f))) continue;
        const values = groupBys.map(({ value: key }) => ({ key, value: (l[key] as string | undefined) ?? null }));
        if (dropsNull && values.some((v) => v.value === null)) continue;
        const id = JSON.stringify(values);
        groups.set(id, { groups: values, value: (groups.get(id)?.value ?? 0) + 1 });
      }
      const series = [{ time: '2026-12-02T00:00:00.000Z', data: [...groups.values()] }];
      return new Response(JSON.stringify({ success: true, result: { calculations: [{ series }] } }), { status: 200 });
    });
  };

  it.each([
    ['leaves out a line whose group-by field is null', true],
    ['answers a null field as a group of its own', false],
  ])('a backend that %s: the same counts', async (_, dropsNull) => {
    vi.stubGlobal('fetch', store(LINES, dropsNull));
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
    expect(report.summary).toEqual({ command: 2, query: 1, unknown: 1, queued: 3, unnamed: 2, untargeted: 1, unplaced: 0 });
    expect(report.clear).toBe(false);
  });

  it('given the environment’s namespaces, counts its own lines alone, and the lines that name none apart', async () => {
    const query = (service: string, namespace?: string) => ({
      ...line('acme/target', 'peer/list', { peerCaller: 'acme/caller', peerQuery: true }),
      '$metadata.service': service,
      ...(namespace ? { '$workers.dispatchNamespace': namespace } : {}),
    });
    const own = [query('app-a', 'apps'), query('app-b', 'apps-further'), query('substrat-dashboard')];
    // Another environment's: a script of the same name, and a platform worker of the other kind.
    const others = [query('app-a', 'apps-test'), query('substrat-dashboard-test')];
    const read = async (lines: Record<string, unknown>[], namespaces?: [string, ...string[]]) => {
      const fetch = store(lines);
      vi.stubGlobal('fetch', fetch);
      const counts = await createCfObservabilityReader({ accountId: 'acct', apiToken: 't', ...(namespaces ? { namespaces } : {}) }).peerCallCounts!({ since: '2026-12-02T00:00:00.000Z', until: '2026-12-09T00:00:00.000Z' });
      return { report: peerCallReport(counts), queries: fetch.mock.calls.length };
    };
    const { report, queries } = await read([...own, ...others], ['apps', 'apps-further']);
    expect(report).toMatchObject({ rows: [{ calls: 3, query: 3 }], untargeted: 0, unplaced: 0, clear: true });
    expect(queries).toBe(12);
    // A line that names no namespace and is no platform worker's is in no row, and the window is not clear.
    expect((await read([...own, ...others, query('app-c')], ['apps', 'apps-further'])).report).toMatchObject({ rows: [{ calls: 3 }], summary: { unplaced: 1 }, clear: false });
    expect((await read([...own, ...others], ['apps-test'])).report).toMatchObject({ rows: [{ calls: 2 }], unplaced: 0 });
    // An account of one environment names no namespaces: every line counts, in the nine queries.
    expect(await read([...own, ...others, query('app-c')])).toMatchObject({ report: { rows: [{ calls: 6 }], unplaced: 0, clear: true }, queries: 9 });
  });

  describe('given the environment’s namespaces, no line is hidden', () => {
    const mine = (l: Record<string, unknown>) => ({ '$metadata.service': 'app-a', '$workers.dispatchNamespace': 'apps', ...l });
    const query = { peerCaller: 'acme/caller', peerQuery: true };
    const reportOf = async (fetch: ReturnType<typeof store>) => {
      vi.stubGlobal('fetch', fetch);
      return peerCallReport(await createCfObservabilityReader({ accountId: 'acct', apiToken: 't', namespaces: ['apps'] }).peerCallCounts!({ since: '2026-12-02T00:00:00.000Z', until: '2026-12-09T00:00:00.000Z' }));
    };

    // Each line has a number of its own in the summary; the other is of a kind that is taken away from that number.
    it.each<[keyof PeerCallReport['summary'], string, Record<string, unknown>, Record<string, unknown>]>([
      ['unplaced', 'a line that names no namespace', { ...line('acme/target', 'peer/list', query), '$metadata.service': 'app-c' }, mine(line('acme/target', 'peer/list', query))],
      ['command', 'a call that wrote', mine(line('acme/target', 'peer/list', { ...query, eventCount: 1 })), mine(line('acme/target', 'peer/list', { ...query, peerQueued: true, eventCount: 1 }))],
      ['unknown', 'a call nothing says is a query', mine(line('acme/target', 'peer/list', { peerCaller: 'acme/caller' })), mine(line('acme/target', 'peer/list', query))],
      ['unnamed', 'a call that names no caller', mine(line('acme/target', 'peer/list')), mine(line('acme/target', 'peer/list', query))],
      ['untargeted', 'a call that names no target', mine(line(null, 'peer/list', query)), mine(line('acme/target', 'peer/list', query))],
    ])('%s counts %s, whenever another line arrives', async (count, _name, gap, late) => {
      for (let at = 1; at <= 12; at++) {
        const lines = [gap];
        const report = await reportOf(store(lines, true, (n) => { if (n === at) lines.push(late); }));
        expect(lines).toHaveLength(2);
        expect([at, report.summary[count] >= 1, report.clear]).toEqual([at, true, false]);
      }
    });

    it('a store that does not filter on the namespace does not answer an empty window as clear', async () => {
      const lines = [
        mine(line('acme/target', 'peer/note', { peerCaller: 'acme/caller', peerQuery: false, eventCount: 1 })),
        { ...line('acme/target', 'peer/list', query), '$metadata.service': 'substrat-dashboard' },
      ];
      const healthy = store(lines);
      const dead = vi.fn(async (url: string, init: { body: string }) =>
        healthy(url, { body: init.body.replaceAll('"key":"$workers.dispatchNamespace"', '"key":"no-such-field"') }));
      expect(await reportOf(dead as unknown as typeof healthy)).toMatchObject({ unplaced: 0, complete: false, clear: false });
      expect(await reportOf(healthy)).toMatchObject({ summary: { command: 1, query: 1 }, complete: true });
    });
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
      unplaced: 0,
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
      return { ...w, rows: [{ target: 't', operation: 'o', caller: 'c', calls: 1, query: 0, notQuery: 1, emitted: 0 }], queued: [], unnamed: [], untargeted: 0, unplaced: 0, sampled: false, complete: true };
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
    // The whole retention is read as seven days, one after another, each its own reader call.
    const parts = windows.splice(0);
    expect(parts.map(span)).toEqual([24, 24, 24, 24, 24, 24, 24]);
    for (let i = 1; i < parts.length; i++) expect(parts[i]!.since).toBe(parts[i - 1]!.until);
    // A window of one part is one call, answered as it always was, with no parts.
    const short = await app.request('/observability/peer-calls?hours=24', { headers: asStaff });
    expect(windows.map(span)).toEqual([24]);
    expect(await short.json()).not.toHaveProperty('parts');
    expect((await app.request('/observability/peer-calls?hours=169', { headers: asStaff })).status).toBe(400);
  });

  it('adds the parts into one answer and continues from a window an earlier answer named', async () => {
    windows.length = 0;
    const app = appWith(reader);
    const all = (await (await app.request('/observability/peer-calls?hours=48', { headers: asStaff })).json()) as Record<string, unknown>;
    // Each part answered one call: two parts add to two, read whole.
    expect(all).toMatchObject({ rows: [{ calls: 2, notQuery: 2 }], complete: true, next: null });
    expect((all.parts as unknown[]).length).toBe(2);
    const until = new Date(Date.now() - 60_000).toISOString();
    const since = new Date(Date.parse(until) - 30 * 3_600_000).toISOString();
    windows.length = 0;
    const res = await app.request(`/observability/peer-calls?since=${since}&until=${until}`, { headers: asStaff });
    expect(res.status).toBe(200);
    expect(windows[0]!.since).toBe(since);
    expect(windows.at(-1)!.until).toBe(until);
    // Both or neither; a window outside what the log store keeps, or ending after now, is refused.
    expect((await app.request(`/observability/peer-calls?since=${since}`, { headers: asStaff })).status).toBe(400);
    // A continuation older than what the log store keeps is read from the edge on, and is never clear.
    windows.length = 0;
    const old = new Date(Date.now() - 170 * 3_600_000).toISOString();
    const aged = (await (await app.request(`/observability/peer-calls?since=${old}&until=${until}`, { headers: asStaff })).json()) as Record<string, unknown>;
    expect(aged).toMatchObject({ complete: false, clear: false, clamped: { asked: old } });
    const edge = Date.parse((aged.clamped as { readFrom: string }).readFrom);
    expect(Math.abs(edge - (Date.now() - 168 * 3_600_000))).toBeLessThan(60_000);
    expect(windows[0]!.since).toBe((aged.clamped as { readFrom: string }).readFrom);
    // A window wholly older than that has nothing left to read, and is refused with what to do.
    const older = new Date(Date.now() - 169 * 3_600_000).toISOString();
    const gone = await app.request(`/observability/peer-calls?since=${old}&until=${older}`, { headers: asStaff });
    expect(gone.status).toBe(400);
    expect(JSON.stringify(await gone.json())).toMatch(/start a chain inside that/);
    const later = new Date(Date.now() + 3_600_000).toISOString();
    expect((await app.request(`/observability/peer-calls?since=${since}&until=${later}`, { headers: asStaff })).status).toBe(400);
  });

  it('refuses a builder, and answers 501 where no reader counts the calls', async () => {
    expect((await appWith(reader).request('/observability/peer-calls', { headers: { [BUILDER_HEADER]: '1' } })).status).toBe(403);
    expect((await appWith(undefined).request('/observability/peer-calls', { headers: asStaff })).status).toBe(501);
  });
});

describe('a long window read in parts (D-90)', () => {
  const HOUR = 3_600_000;
  const T0 = Date.parse('2026-12-21T00:00:00.000Z');
  const window = { since: new Date(T0).toISOString(), until: new Date(T0 + 50 * HOUR).toISOString() };
  const opts = { partMs: 24 * HOUR, maxParts: 7, budgetMs: 60_000 };
  /** A command call at each of these instants, read half-open as the reader's own span split assumes. */
  const at = [T0, T0 + 24 * HOUR - 1, T0 + 24 * HOUR, T0 + 48 * HOUR, T0 + 50 * HOUR - 1];
  const countsOf = (w: { since: string; until: string }, over: Partial<PeerCallCounts> = {}): PeerCallCounts => {
    const n = at.filter((t) => t >= Date.parse(w.since) && t < Date.parse(w.until)).length;
    return {
      ...w,
      rows: n > 0 ? [{ target: 't', operation: 'o', caller: 'c', calls: n, query: 0, notQuery: n, emitted: 0 }] : [],
      queued: n > 0 ? [{ operation: 'q', caller: 'c', calls: n }] : [],
      unnamed: [],
      untargeted: n,
      unplaced: n,
      sampled: false,
      complete: true,
      ...over,
    };
  };

  it('cuts the window into consecutive parts whose edges meet: every instant in exactly one, an edge in the later', async () => {
    const parts = peerCallParts(Date.parse(window.since), Date.parse(window.until), opts.partMs);
    expect(parts.map((p) => (p.until - p.since) / HOUR)).toEqual([24, 24, 2]);
    expect(parts[0]!.since).toBe(T0);
    expect(parts.at(-1)!.until).toBe(T0 + 50 * HOUR);
    const read = await readPeerCallsInParts(async (w) => countsOf(w), window, opts);
    // The sums equal one read of the whole window: no instant lost at an edge, none counted twice.
    const whole = countsOf(window);
    expect(read.counts.rows).toEqual(whole.rows);
    expect(read.counts.queued).toEqual(whole.queued);
    expect(read.counts.untargeted).toBe(whole.untargeted);
    expect(read.counts.unplaced).toBe(whole.unplaced);
    expect(read).toMatchObject({ next: null, counts: { since: window.since, until: window.until, complete: true, sampled: false } });
    expect(read.parts.map((p) => p.status)).toEqual(['read', 'read', 'read']);
  });

  it('a part that fails is named with its window and cause, nothing after it is read, and the answer is not clear', async () => {
    const asked: string[] = [];
    const busy = Object.assign(new Error('the log store is busy (HTTP 429: too many queries)'), { logStore: { cause: 'busy', status: 429, detail: 'too many queries' } });
    const read = await readPeerCallsInParts(
      async (w) => {
        asked.push(w.since);
        if (asked.length === 2) throw busy;
        return countsOf(w, { rows: [{ target: 't', operation: 'o', caller: 'c', calls: 1, query: 1, notQuery: 0, emitted: 0 }], queued: [], untargeted: 0, unplaced: 0 });
      },
      window,
      opts,
    );
    expect(asked).toHaveLength(2);
    expect(read.parts).toEqual([
      { since: window.since, until: new Date(T0 + 24 * HOUR).toISOString(), status: 'read', sampled: false, complete: true },
      { since: new Date(T0 + 24 * HOUR).toISOString(), until: new Date(T0 + 48 * HOUR).toISOString(), status: 'failed', failure: { cause: 'busy', status: 429, detail: 'too many queries' } },
    ]);
    expect(read.next).toEqual({ since: new Date(T0 + 24 * HOUR).toISOString(), until: window.until });
    // The first part alone was a clean query, yet the window is not clear: the failed part is no empty part.
    expect(read.counts.complete).toBe(false);
    expect(peerCallReport(read.counts).clear).toBe(false);
    // An error that is not the log store's says so.
    const other = await readPeerCallsInParts(async () => { throw new Error('socket hang up'); }, window, opts);
    expect(other.parts[0]!.failure).toEqual({ cause: 'error', status: null, detail: 'socket hang up' });
  });

  it('a sampled part, or one whose group page filled, keeps the whole answer from being clear', async () => {
    const clean = (w: { since: string; until: string }) => countsOf(w, { rows: [], queued: [], untargeted: 0, unplaced: 0 });
    expect(peerCallReport((await readPeerCallsInParts(async (w) => clean(w), window, opts)).counts).clear).toBe(true);
    for (const over of [{ sampled: true }, { complete: false }]) {
      let i = 0;
      const read = await readPeerCallsInParts(async (w) => (i++ === 1 ? { ...clean(w), ...over } : clean(w)), window, opts);
      expect(read.parts[1]).toMatchObject({ status: 'read', ...over });
      expect(read.next).toBeNull();
      expect(peerCallReport(read.counts).clear).toBe(false);
    }
  });

  it('stops before a part past the cap or the time budget, and names where to continue', async () => {
    const capped = await readPeerCallsInParts(async (w) => countsOf(w), window, { ...opts, maxParts: 2 });
    expect(capped.parts).toHaveLength(2);
    expect(capped.next).toEqual({ since: new Date(T0 + 48 * HOUR).toISOString(), until: window.until });
    expect(capped.counts.complete).toBe(false);
    let clock = 0;
    const timed = await readPeerCallsInParts(async (w) => ((clock += 40_000), countsOf(w)), window, { ...opts, budgetMs: 60_000, now: () => clock });
    expect(timed.parts).toHaveLength(2);
    expect(timed.next?.since).toBe(new Date(T0 + 48 * HOUR).toISOString());
  });
});

describe('the Cloudflare reader on a log store that does not answer (D-90)', () => {
  const read = () => createCfObservabilityReader({ accountId: 'acct', apiToken: 't' }).peerCallCounts!({ since: '2026-12-02T00:00:00.000Z', until: '2026-12-03T00:00:00.000Z' });

  it.each([
    [429, '{"errors":[{"message":"rate limited"}]}', 503, 'busy', /busy \(HTTP 429: rate limited\)/],
    [504, 'error code: 504', 504, 'timeout', /timed out .*\(HTTP 504\)/],
    [400, '{"errors":[{"message":"query too large"}]}', 502, 'refused', /refused the query \(HTTP 400\): query too large/],
  ])('an HTTP %s answers %s, and the error keeps the store’s own status and words', async (status, body, ours, cause, text) => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response(body, { status })));
    const err = (await read().catch((e: unknown) => e)) as { status: number; message: string; logStore: unknown };
    expect(err.status).toBe(ours);
    expect(err.message).toMatch(text);
    expect(err.logStore).toMatchObject({ cause, status });
  });

  it('cuts an account id out of the store’s words before they reach the error', async () => {
    const id = '0123456789abcdef0123456789ABCDEF';
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ errors: [{ message: `no access to /accounts/${id}/workers` }] }), { status: 403 })));
    const err = (await read().catch((e: unknown) => e)) as { message: string; logStore: { detail: string } };
    expect(err.logStore.detail).toBe('no access to /accounts/<redacted>/workers');
    expect(err.message).not.toContain(id);
  });

  it('has at most three of its queries in flight at once', async () => {
    let inFlight = 0;
    let most = 0;
    let asked = 0;
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => {
        inFlight++;
        asked++;
        most = Math.max(most, inFlight);
        await new Promise((r) => setTimeout(r, 1));
        inFlight--;
        return new Response(JSON.stringify({ success: true, result: { calculations: [{ series: [] }] } }), { status: 200 });
      }),
    );
    await read();
    expect(asked).toBe(9);
    expect(most).toBe(3);
  });
});

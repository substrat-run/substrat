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
  LOG_COUNT_NAMES,
  UNSAFE_devPlatformActorAuth,
  readLogCountsInParts,
  type LogCountsPart,
  type ObservabilityReader,
} from '../src/index.js';

/** The read of counts from the log store: a fixed list, read in parts, a count it could not read is null and never 0. */

afterEach(() => vi.unstubAllGlobals());

const PASS = 'substrat: read signals pass: {stale} stale of {suspect} suspect, {missed} missed, {defects} defects';
const MISSED = 'substrat: read signals missed a change an ask found';
const DEFECT = 'substrat: read signals defect: a read the notes called clean changed';
const CP = 'substrat-control-plane';

describe('the Cloudflare reader counts the fixed list from recorded lines', () => {
  const log = (service: string, template: string) => ({ substrat: 'log', '$metadata.service': service, template, message: 'a body that is never read', tenantId: 'tenant-secret' });
  const build = (build: string, asked: boolean, client: string, team: string | null) => ({
    substrat: 'deploy-build', '$metadata.service': CP, build, asked, client, tenantId: team,
  });
  const upCall = (family: string | null, admitted: string, service = CP) => ({ substrat: 'up-call', '$metadata.service': service, family, admitted });
  const LINES: Record<string, unknown>[] = [
    log('app-a', PASS), log('app-a', PASS), log('app-b', PASS), log('app-a', MISSED), log('app-b', DEFECT),
    // Not the lines of the list: another template, another kind.
    log('app-a', 'substrat: something else'), { ...log('app-a', PASS), substrat: 'invocation' },
    { substrat: 'invocation', '$metadata.service': 'app-a', path: '/api/live' },
    { substrat: 'invocation', '$metadata.service': 'app-a', path: '/api/live' },
    { substrat: 'invocation', '$metadata.service': 'app-b', path: '/api/live' },
    { substrat: 'invocation', '$metadata.service': 'app-b', path: '/api/other' },
    build('waited', false, 'cli', 'team-1'), build('waited', false, 'cli', 'team-2'), build('waited', false, 'cli', null),
    build('accepted', true, 'cli', 'team-1'), build('accepted', true, 'studio', null),
    { ...build('waited', false, 'cli', null), '$metadata.service': 'an-app-posing' },
    upCall('drain-prompt', 'per-deployment'), upCall('drain-prompt', 'credential'), upCall('email-relay', 'credential'),
    upCall(null, 'credential'), upCall(null, 'proof'), upCall('email-relay', 'credential', 'an-app-posing'),
  ];
  type Filter = { key: string; operation: string; value: unknown } | { kind: 'group'; filterCombination: 'or' | 'and'; filters: Filter[] };
  const matches = (l: Record<string, unknown>, f: Filter): boolean =>
    'kind' in f ? (f.filterCombination === 'or' ? f.filters.some((g) => matches(l, g)) : f.filters.every((g) => matches(l, g))) : l[f.key] === f.value;
  /** Answers each query from LINES the way the store does: a line with a null group-by field is left out. */
  const store = (refuse?: (filters: Filter[]) => Response | null, lines = LINES, before?: (query: number) => void) => {
    let asked = 0;
    return vi.fn(async (_url: string, init: { body: string }) => {
      before?.(++asked);
      const { groupBys, filters } = (JSON.parse(init.body) as { parameters: { groupBys: Array<{ value: string }>; filters: Filter[] } }).parameters;
      const refused = refuse?.(filters);
      if (refused) return refused;
      const groups = new Map<string, { groups: Array<{ key: string; value: unknown }>; value: number }>();
      for (const l of lines) {
        if (!filters.every((f) => matches(l, f))) continue;
        const values = groupBys.map(({ value: key }) => ({ key, value: l[key] ?? null }));
        if (values.some((v) => v.value === null)) continue;
        const id = JSON.stringify(values);
        groups.set(id, { groups: values, value: (groups.get(id)?.value ?? 0) + 1 });
      }
      return new Response(JSON.stringify({ success: true, result: { calculations: [{ series: [{ time: '2026-12-02T00:00:00.000Z', data: [...groups.values()] }] }] } }), { status: 200 });
    });
  };
  const reader = (namespaces?: [string, ...string[]]) => createCfObservabilityReader({ accountId: 'acct', apiToken: 't', ...(namespaces ? { namespaces } : {}) });
  const window = { since: '2026-12-02T00:00:00.000Z', until: '2026-12-03T00:00:00.000Z' };

  it('counts each line of the list by its fields, the derived ones from the two they are made of, and leaves every team’s id out', async () => {
    vi.stubGlobal('fetch', store());
    const part = await reader().logCounts!(window);
    const rows = (name: (typeof LOG_COUNT_NAMES)[number]) => {
      const one = part[name];
      if (!one.ok) throw new Error(`${name} failed`);
      return [...one.rows].sort((a, b) => JSON.stringify(a.labels).localeCompare(JSON.stringify(b.labels)));
    };
    expect(rows('readSignalsPass')).toEqual([{ labels: { script: 'app-a' }, count: 2 }, { labels: { script: 'app-b' }, count: 1 }]);
    expect(rows('readSignalsMissed')).toEqual([{ labels: { script: 'app-a' }, count: 1 }]);
    expect(rows('readSignalsDefect')).toEqual([{ labels: { script: 'app-b' }, count: 1 }]);
    expect(rows('liveRequests')).toEqual([{ labels: { script: 'app-a' }, count: 2 }, { labels: { script: 'app-b' }, count: 1 }]);
    // Only the control plane's own lines: the app posing as it is not counted.
    expect(rows('deployBuild')).toEqual([
      { labels: { build: 'accepted', asked: 'true', client: 'cli' }, count: 1 },
      { labels: { build: 'accepted', asked: 'true', client: 'studio' }, count: 1 },
      { labels: { build: 'waited', asked: 'false', client: 'cli' }, count: 3 },
    ]);
    expect(rows('deployBuildNoTeam')).toEqual([
      { labels: { build: 'accepted', asked: 'true', client: 'studio' }, count: 1 },
      { labels: { build: 'waited', asked: 'false', client: 'cli' }, count: 1 },
    ]);
    expect(rows('upCall')).toEqual([
      { labels: { family: 'drain-prompt', admitted: 'credential' }, count: 1 },
      { labels: { family: 'drain-prompt', admitted: 'per-deployment' }, count: 1 },
      { labels: { family: 'email-relay', admitted: 'credential' }, count: 1 },
    ]);
    expect(rows('upCallUnlisted')).toEqual([{ labels: { admitted: 'credential' }, count: 1 }, { labels: { admitted: 'proof' }, count: 1 }]);
    expect(JSON.stringify(part)).not.toMatch(/team-|tenant-secret|never read/);
  });

  it('answers a count the store refuses as failed with its cause, and the others as read', async () => {
    vi.stubGlobal('fetch', store((filters) => (JSON.stringify(filters).includes('"up-call"') ? new Response('{"errors":[{"message":"rate limited"}]}', { status: 429 }) : null)));
    const part = await reader().logCounts!(window);
    expect(part.upCall).toMatchObject({ ok: false, failure: { cause: 'busy', status: 429 } });
    // A derived count is only as good as the counts it is made of.
    expect(part.upCallUnlisted).toMatchObject({ ok: false, failure: { cause: 'busy' } });
    expect(part.readSignalsPass.ok && part.liveRequests.ok && part.deployBuildNoTeam.ok).toBe(true);
  });

  describe('given the environment’s namespaces', () => {
    const inNamespace = (namespace: string, l: Record<string, unknown>) => ({ ...l, '$workers.dispatchNamespace': namespace });
    const live = (service: string) => ({ substrat: 'invocation', '$metadata.service': service, path: '/api/live' });
    const OWN = [
      inNamespace('apps', log('app-a', PASS)), inNamespace('apps', log('app-a', MISSED)), inNamespace('apps', log('app-a', DEFECT)), inNamespace('apps', live('app-a')),
      log('substrat-dashboard', PASS), build('waited', false, 'cli', null), upCall('email-relay', 'credential'),
    ];
    // Another environment's: a script of the same name, and the platform workers of the other kind.
    const OTHERS = [
      inNamespace('apps-test', log('app-a', PASS)), inNamespace('apps-test', log('app-a', MISSED)), inNamespace('apps-test', log('app-a', DEFECT)), inNamespace('apps-test', live('app-a')),
      log('substrat-dashboard-test', PASS),
      { ...build('waited', false, 'cli', null), '$metadata.service': `${CP}-test` }, upCall('email-relay', 'credential', `${CP}-test`),
    ];
    const APP_COUNTS = ['readSignalsPass', 'readSignalsMissed', 'readSignalsDefect', 'liveRequests'] as const;
    const read = async (lines: Record<string, unknown>[], refuse?: (filters: Filter[]) => Response | null) => {
      vi.stubGlobal('fetch', store(refuse, lines));
      return reader(['apps']).logCounts!(window);
    };
    const one = (script: string) => ({ labels: { script }, count: 1 });

    it('counts its own lines alone, a platform worker’s among them, and the control plane’s of its own kind', async () => {
      const part = await read([...OWN, ...OTHERS]);
      expect(part.readSignalsPass).toMatchObject({ rows: [one('app-a'), one('substrat-dashboard')], complete: true });
      for (const name of ['readSignalsMissed', 'readSignalsDefect', 'liveRequests'] as const) expect(part[name]).toMatchObject({ rows: [one('app-a')], complete: true });
      for (const name of ['deployBuild', 'deployBuildNoTeam', 'upCall', 'upCallAll'] as const) expect(part[name]).toMatchObject({ rows: [{ count: 1 }], complete: true });
      expect(part.unplaced).toEqual({ ok: true, rows: [], sampled: false, complete: true });
    });

    it('counts the lines that name no namespace by kind, and answers the app counts of that kind as not whole', async () => {
      const part = await read([...OWN, ...OTHERS, live('app-b'), live('app-b')]);
      expect(part.unplaced).toMatchObject({ rows: [{ labels: { kind: 'invocation' }, count: 2 }] });
      expect(part.liveRequests).toMatchObject({ rows: [one('app-a')], complete: false });
      expect(part.readSignalsPass).toMatchObject({ complete: true });
      const logs = await read([...OWN, log('app-b', DEFECT)]);
      expect(APP_COUNTS.map((name) => logs[name].ok && logs[name].complete)).toEqual([false, false, false, true]);
    });

    it('answers no app count as whole when the lines that name none could not be counted', async () => {
      // The queries of that count alone name every app line in one group.
      const part = await read(OWN, (filters) => (JSON.stringify(filters).includes('"and"') ? new Response('{"errors":[]}', { status: 429 }) : null));
      expect(part.unplaced).toMatchObject({ ok: false, failure: { cause: 'busy' } });
      for (const name of APP_COUNTS) expect(part[name]).toMatchObject({ ok: true, complete: false });
      expect(part.upCall).toMatchObject({ ok: true, complete: true });
    });

    it('answers no app count as whole when the store does not filter on the namespace', async () => {
      const healthy = store(undefined, OWN);
      vi.stubGlobal('fetch', vi.fn(async (url: string, init: { body: string }) =>
        healthy(url, { body: init.body.replaceAll('"key":"$workers.dispatchNamespace"', '"key":"no-such-field"') })));
      const part = await reader(['apps']).logCounts!(window);
      expect(part.unplaced).toMatchObject({ ok: true, rows: [] });
      expect(APP_COUNTS.map((name) => part[name].ok && part[name].complete)).toEqual([false, false, false, false]);
      expect(part.deployBuild).toMatchObject({ complete: true });
    });

    it('answers the count of a line that names our namespace and no service as not whole', async () => {
      const part = await read([...OWN, inNamespace('apps', { ...live('x'), '$metadata.service': null })]);
      expect(part.liveRequests).toMatchObject({ rows: [one('app-a')], complete: false });
      expect(part.readSignalsPass).toMatchObject({ complete: true });
    });

    it('hides no line behind one that arrives during the read', async () => {
      const gap = [live('app-b'), build('waited', false, 'cli', null), upCall(null, 'credential')];
      const late = [inNamespace('apps', live('app-a')), build('waited', false, 'cli', 'team-1'), upCall('email-relay', 'credential')];
      for (let at = 1; at <= 11; at++) {
        const lines: Record<string, unknown>[] = [...gap];
        vi.stubGlobal('fetch', store(undefined, lines, (n) => { if (n === at) lines.push(...late); }));
        const part = await reader(['apps']).logCounts!(window);
        expect(lines).toHaveLength(6);
        for (const name of ['unplaced', 'deployBuildNoTeam', 'upCallUnlisted'] as const) expect([at, name, part[name]]).toMatchObject([at, name, { ok: true, rows: [{}] }]);
        expect(part.liveRequests).toMatchObject({ complete: false });
      }
    });
  });
});

describe('a window read in parts', () => {
  const HOUR = 3_600_000;
  const T0 = Date.parse('2026-12-01T00:00:00.000Z');
  const window = { since: new Date(T0).toISOString(), until: new Date(T0 + 72 * HOUR).toISOString() };
  const opts = { partMs: 24 * HOUR, maxParts: 7, budgetMs: 45_000 };
  const failure = { ok: false, failure: { cause: 'timeout', status: 504, detail: 'late' } } as const;
  const read = (count: number) => ({ ok: true, rows: count === 0 ? [] : [{ labels: { script: 'app-a' }, count }], sampled: false, complete: true }) as const;
  const part = (over: Partial<Record<(typeof LOG_COUNT_NAMES)[number], unknown>> = {}, count = 1) =>
    Object.fromEntries(LOG_COUNT_NAMES.map((n) => [n, over[n] ?? read(count)])) as unknown as LogCountsPart;

  it('names a failed part, goes on with the rest, and adds what was read, never counting a failed part as none', async () => {
    let n = 0;
    const answer = await readLogCountsInParts(async () => part(++n === 2 ? { liveRequests: failure } : {}), window, opts);
    expect(answer.counts.liveRequests).toMatchObject({
      rows: [{ labels: { script: 'app-a' }, count: 2 }],
      cause: null,
      complete: false,
      unread: [{ since: new Date(T0 + 24 * HOUR).toISOString(), until: new Date(T0 + 48 * HOUR).toISOString(), cause: 'timeout', status: 504 }],
    });
    expect(answer.counts.readSignalsPass).toMatchObject({ rows: [{ labels: { script: 'app-a' }, count: 3 }], complete: true, unread: [] });
    expect(answer.parts.map((p) => p.read)).toEqual([true, false, true]);
    expect(answer.next).toBeNull();
  });

  it('answers a count none of whose parts was read as null with its cause, and a read count of nothing as an empty list', async () => {
    const answer = await readLogCountsInParts(async () => part({ readSignalsDefect: failure, readSignalsMissed: read(0) }), window, opts);
    expect(answer.counts.readSignalsDefect).toMatchObject({ rows: null, cause: 'timeout', complete: false });
    expect(answer.counts.readSignalsDefect.unread).toHaveLength(3);
    expect(answer.counts.readSignalsMissed).toMatchObject({ rows: [], cause: null, complete: true });
    // A read that throws as a whole fails every count of its part.
    const thrown = await readLogCountsInParts(async () => { throw new Error('unreachable'); }, { ...window, until: new Date(T0 + 24 * HOUR).toISOString() }, opts);
    expect(LOG_COUNT_NAMES.map((name) => thrown.counts[name])).toEqual(LOG_COUNT_NAMES.map(() => expect.objectContaining({ rows: null, cause: 'error' })));
  });

  it('stops before a part past the cap and names where to continue, the counts not whole', async () => {
    const answer = await readLogCountsInParts(async () => part(), window, { ...opts, maxParts: 2 });
    expect(answer.parts).toHaveLength(2);
    expect(answer.next).toEqual({ since: new Date(T0 + 48 * HOUR).toISOString(), until: window.until });
    expect(answer.counts.liveRequests.complete).toBe(false);
  });
});

describe('GET /observability/log-counts', () => {
  let dir: string;
  let host: SqliteScopeHost;
  const asStaff = { [DEV_ACTOR_HEADER]: platformActorId.parse(ulid()) };
  const BUILDER_HEADER = 'x-test-builder';
  const windows: { since: string; until: string }[] = [];
  const reader = {
    serviceMetrics: async () => [],
    recentLogs: async () => ({ events: [], incomplete: false }),
    logCounts: async (w: { since: string; until: string }) => {
      windows.push(w);
      return Object.fromEntries(LOG_COUNT_NAMES.map((n) => [n, { ok: true, rows: [{ labels: { script: 'app-a' }, count: 1 }], sampled: false, complete: true }]));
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
    dir = mkdtempSync(join(tmpdir(), 'cp-log-counts-'));
    host = new SqliteScopeHost({ dir });
  });
  afterAll(async () => {
    await host.close();
    rmSync(dir, { recursive: true, force: true });
  });

  it('answers staff the fixed list over a day by default, and the window asked in parts of a day', async () => {
    const app = appWith(reader);
    const res = await app.request('/observability/log-counts', { headers: asStaff });
    expect(res.status).toBe(200);
    const body = (await res.json()) as { counts: Record<string, unknown>; next: unknown };
    expect(Object.keys(body.counts)).toEqual([...LOG_COUNT_NAMES]);
    expect(body.next).toBeNull();
    expect(windows.splice(0)).toHaveLength(1);
    const now = Date.now();
    const until = new Date(now - 60_000).toISOString();
    const since = new Date(now - 60_000 - 50 * 3_600_000).toISOString();
    expect((await app.request(`/observability/log-counts?since=${since}&until=${until}`, { headers: asStaff })).status).toBe(200);
    expect(windows.splice(0).map((w) => (Date.parse(w.until) - Date.parse(w.since)) / 3_600_000)).toEqual([24, 24, 2]);
    // A filter from the caller is not a thing: nothing in the query names one, and an unknown one is not read.
    await app.request('/observability/log-counts?path=/x&template=y', { headers: asStaff });
    expect(JSON.stringify(windows.splice(0))).not.toMatch(/\/x|template/);
  });

  it('refuses a window not ending by now or past what is kept, a start without an end, a person confined to a tenant, and an unconfigured plane', async () => {
    const app = appWith(reader);
    const now = Date.now();
    const iso = (ms: number) => new Date(ms).toISOString();
    expect((await app.request(`/observability/log-counts?since=${iso(now - 3_600_000)}`, { headers: asStaff })).status).toBe(400);
    expect((await app.request(`/observability/log-counts?since=${iso(now)}&until=${iso(now + 3_600_000)}`, { headers: asStaff })).status).toBe(400);
    expect((await app.request(`/observability/log-counts?since=${iso(now - 20 * 86_400_000)}&until=${iso(now - 10 * 86_400_000)}`, { headers: asStaff })).status).toBe(400);
    expect((await app.request('/observability/log-counts', { headers: { [BUILDER_HEADER]: '1' } })).status).toBe(403);
    expect((await appWith(undefined).request('/observability/log-counts', { headers: asStaff })).status).toBe(501);
  });
});

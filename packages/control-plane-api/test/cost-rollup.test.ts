import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { SqliteScopeHost } from '@substrat-run/adapter-sqlite';
import { ulid } from '@substrat-run/kernel';
import { COST_UNNAMED_LABEL, platformActorId, R2_ACCOUNT_BUCKET, type CloudflareUsageDay } from '@substrat-run/contracts';
import { createCloudflareUsageDayReader, createControlPlaneApi, DEV_ACTOR_HEADER, UNSAFE_devPlatformActorAuth } from '../src/index.js';
import { createObservabilityVolumeReader, OBSERVABILITY_MIN_SPLIT_MS } from '../src/observability-volume.js';

/**
 * The Cloudflare cost rollup's reader and routes (#3316). The reader runs against a small stand-in
 * for the GraphQL API that applies the keyset filter, the order and the limit the reader asks for,
 * so a reader that dropped a page or repeated one would read wrong rows here. Attribution through
 * the directory is the kernel's, held in its own suite.
 */

type Row = Record<string, unknown>;
const DATASETS: Record<string, { key: string; rows: Row[] }> = {
  workersInvocationsAdaptive: {
    key: 'scriptName',
    rows: [
      {
        dimensions: { scriptName: 'tenant-a-crm' },
        sum: { cpuTimeUs: 1500 },
        confidence: { sum: { cpuTimeUs: { lower: 1400.5, upper: 1599.5, isValid: true } } },
      },
      // Cloudflare calls this interval invalid: no interval is kept, never a made-up one.
      { dimensions: { scriptName: 'substrat-router' }, sum: { cpuTimeUs: 99 }, confidence: { sum: { cpuTimeUs: { lower: 1, upper: 2, isValid: false } } } },
    ],
  },
  durableObjectsInvocationsAdaptiveGroups: {
    key: 'namespaceId',
    rows: [{ dimensions: { namespaceId: 'ns-1', scriptName: 'tenant-a-crm' }, sum: { requests: 10 } }],
  },
  durableObjectsPeriodicGroups: {
    key: 'objectId',
    // An unnamed object answers its name as an empty string, or not at all.
    rows: ['c', 'a', 'b'].map((c) => ({
      dimensions: { namespaceId: 'ns-1', objectId: c.repeat(64), ...(c === 'a' ? { name: 'tenant:01JZ0000000000000000TEN001' } : c === 'b' ? { name: '' } : {}) },
      sum: { rowsRead: 1, rowsWritten: 2, storageWriteUnits: 0, duration: 0.5 },
    })),
  },
  containersUsageAdaptiveGroups: {
    key: 'instanceId',
    rows: [
      // Cloudflare answers a label the container was started without as an empty string.
      { dimensions: { instanceId: 'i-2', applicationId: 'app-1', tenant: '', app: '' }, sum: { cpuTimeSec: 1, allocatedMemory: 2, allocatedDisk: 3, txBytes: 4 } },
      { dimensions: { instanceId: 'i-1', applicationId: 'app-1', tenant: '01JZ0000000000000000TEN001', app: 'acme/crm' }, sum: { cpuTimeSec: 5, allocatedMemory: 6, allocatedDisk: 7, txBytes: 8 } },
    ],
  },
  // R2 (#3316): one storage row per bucket, its peak of the day; operations per bucket and action.
  r2StorageAdaptiveGroups: {
    key: 'bucketName',
    rows: ['blob-b', 'blob-a', 'substrat-lake'].map((bucketName, i) => ({ dimensions: { bucketName }, max: { payloadSize: 1000 * (i + 1), metadataSize: i } })),
  },
  r2OperationsAdaptiveGroups: {
    key: 'bucketName',
    rows: [
      { dimensions: { bucketName: 'blob-a', actionType: 'PutObject' }, sum: { requests: 3 } },
      { dimensions: { bucketName: 'blob-a', actionType: 'GetObject' }, sum: { requests: 9 } },
    ],
  },
};
/** The reader's clock: 2026-11-20 is inside container usage's retention, 2026-10-01 is not. */
const NOW = () => Date.parse('2026-11-21T12:00:00Z');

/** One telemetry `calculations` ask (#3358), as the volume reader sends it. */
type TelemetryAsk = { timeframe: { from: number; to: number }; parameters: { datasets: string[]; groupBys: Array<{ value: string }> } };
/** A telemetry answer: per group, its key values and the two figures, under the reader's aliases. */
const telemetryAnswer = (groups: Array<{ keys: Record<string, string>; events: number; bytes?: number }>) =>
  Response.json({
    success: true,
    result: {
      calculations: [
        { alias: 'events', aggregates: groups.map((g) => ({ value: g.events, groups: Object.entries(g.keys).map(([key, value]) => ({ key, value })) })) },
        {
          alias: 'bytes',
          aggregates: groups.filter((g) => g.bytes !== undefined).map((g) => ({ value: g.bytes, groups: Object.entries(g.keys).map(([key, value]) => ({ key, value })) })),
        },
      ],
    },
  });

/** The dispatch namespace's script list, in pages of the size asked, by cursor. */
const SCRIPT_NAMES = ['tenant-a-crm', 'tenant-a-crm-01kq0000000000000000000v01', 'substrat-router'];

function cloudflare(opts: { emptyRows?: boolean; refuse?: string; refuseR2?: string; telemetry?: (ask: TelemetryAsk) => Response; dispatch?: () => Response } = {}) {
  const calls: string[] = [];
  const fetch = async (url: string, init?: RequestInit): Promise<Response> => {
    if (url.includes('/telemetry/query')) {
      const ask = JSON.parse(String(init?.body)) as TelemetryAsk;
      calls.push(`telemetry:${ask.parameters.datasets[0]}`);
      return opts.telemetry ? opts.telemetry(ask) : telemetryAnswer([]);
    }
    if (url.includes('/workers/dispatch/namespaces/')) {
      const u = new URL(url);
      const from = Number(u.searchParams.get('cursor') ?? 0);
      const size = Number(u.searchParams.get('per_page'));
      calls.push(`scripts@${from}`);
      if (opts.dispatch) return opts.dispatch();
      const page = SCRIPT_NAMES.slice(from, from + size);
      const next = from + size < SCRIPT_NAMES.length ? String(from + size) : undefined;
      return Response.json({ result: page.map((id) => ({ id })), result_info: next ? { cursor: next } : {} });
    }
    if (url.includes('/durable_objects/namespaces')) {
      calls.push('namespaces');
      return Response.json({ result: [{ id: 'ns-1', script: 'tenant-a-crm', class: 'ScopeDO', name: 'x' }] });
    }
    const { query, variables } = JSON.parse(String(init?.body)) as { query: string; variables: { after?: string; day: string } };
    if (opts.refuseR2 && query.includes('r2')) return Response.json({ data: null, errors: [{ message: opts.refuseR2 }] });
    if (opts.refuse) return Response.json({ data: null, errors: [{ message: opts.refuse }] });
    const after = variables.after ?? '';
    const name = Object.keys(DATASETS).find((d) => query.includes(`${d}(`))!;
    const { key } = DATASETS[name]!;
    // Cloudflare answers some rows with an empty name (an account-level R2 call, a script it cannot name).
    const rows = [...DATASETS[name]!.rows];
    const empty: Record<string, Row[]> = {
      workersInvocationsAdaptive: [{ dimensions: { scriptName: '' }, sum: { cpuTimeUs: 7 }, confidence: { sum: { cpuTimeUs: { isValid: false } } } }],
      durableObjectsInvocationsAdaptiveGroups: [{ dimensions: { namespaceId: '', scriptName: '' }, sum: { requests: 3 } }],
      durableObjectsPeriodicGroups: [{ dimensions: { namespaceId: '', objectId: '' }, sum: { rowsRead: 4, rowsWritten: 1, storageWriteUnits: 0, duration: 0.25 } }],
      containersUsageAdaptiveGroups: [{ dimensions: { instanceId: '', applicationId: '', tenant: '', app: '' }, sum: { cpuTimeSec: 2, allocatedMemory: 0, allocatedDisk: 0, txBytes: 9 } }],
      r2StorageAdaptiveGroups: [{ dimensions: { bucketName: '' }, max: { payloadSize: 10, metadataSize: 5 } }],
      r2OperationsAdaptiveGroups: [
        { dimensions: { bucketName: '', actionType: 'ListBuckets' }, sum: { requests: 4 } },
        { dimensions: { bucketName: '', actionType: 'UsageSummary' }, sum: { requests: 6 } },
        { dimensions: { bucketName: 'blob-a', actionType: '' }, sum: { requests: 2 } },
      ],
    };
    if (opts.emptyRows) rows.push(...(empty[name] ?? []));
    const inclusive = query.includes(`${key}_geq`);
    const limit = Number(/limit: (\d+)/.exec(query)![1]);
    const keyOf = (r: Row) => String((r['dimensions'] as Row)[key]);
    const page = rows
      .filter((r) => (!query.includes(`${key}_g`) || (inclusive ? keyOf(r) >= after : keyOf(r) > after)))
      .sort((a, b) => keyOf(a).localeCompare(keyOf(b)))
      .slice(0, limit);
    calls.push(`${name}>${after.slice(0, 1) || '-'}`);
    return Response.json({ data: { viewer: { accounts: [{ rows: page }] } }, errors: null });
  };
  return { fetch, calls };
}

describe('the cost rollup reader', () => {
  it('reads every page of each dataset, keeps a valid interval only, and lists the namespaces once per reader', async () => {
    const cf = cloudflare();
    const read = createCloudflareUsageDayReader({ accountId: 'acct', apiToken: 't', fetch: cf.fetch, pageSize: 2, now: NOW });
    const day = await read('2026-11-20');
    expect(day.containers).toEqual([
      { applicationId: 'app-1', instanceId: 'i-1', tenant: '01JZ0000000000000000TEN001', app: 'acme/crm', cpuTimeSec: 5, allocatedMemory: 6, allocatedDisk: 7, txBytes: 8 },
      { applicationId: 'app-1', instanceId: 'i-2', tenant: null, app: null, cpuTimeSec: 1, allocatedMemory: 2, allocatedDisk: 3, txBytes: 4 },
    ]);
    expect(day.workers).toEqual([
      { script: 'substrat-router', cpuTimeUs: 99 },
      { script: 'tenant-a-crm', cpuTimeUs: 1500, lower: 1400.5, upper: 1599.5 },
    ]);
    expect(day.doObjects.map((o) => `${o.objectId[0]} ${o.name ?? '-'}`)).toEqual(['a tenant:01JZ0000000000000000TEN001', 'b -', 'c -']);
    expect(day.namespaces).toEqual([{ id: 'ns-1', script: 'tenant-a-crm', class: 'ScopeDO' }]);
    await read('2026-11-19');
    // Three objects in pages of two: a second page after `b`. One namespace list for both days.
    expect(cf.calls.filter((c) => c.startsWith('durableObjectsPeriodicGroups'))).toEqual([
      'durableObjectsPeriodicGroups>-',
      'durableObjectsPeriodicGroups>b',
      'durableObjectsPeriodicGroups>-',
      'durableObjectsPeriodicGroups>b',
    ]);
    expect(cf.calls.filter((c) => c === 'namespaces')).toHaveLength(1);
  });

  it("lists the dispatch namespace's scripts by cursor for a day still current, counts them for every day, and leaves a failed list out rather than failing the day (wfp_script_days)", async () => {
    const cf = cloudflare();
    const read = (c: ReturnType<typeof cloudflare>, day: string, dispatchNamespace?: string) =>
      createCloudflareUsageDayReader({ accountId: 'acct', apiToken: 't', fetch: c.fetch, now: NOW, ...(dispatchNamespace ? { dispatchNamespace } : {}) })(day);
    const current = await read(cf, '2026-11-20', 'ns-d');
    expect(current.scripts?.map((s) => s.script)).toEqual(SCRIPT_NAMES);
    expect(current.dispatchScripts).toBe(3);
    // The other environment's namespace (`<namespace>-test`) is listed beside it, for attribution only.
    expect(current.otherEnvironmentScripts?.map((s) => s.script)).toEqual(SCRIPT_NAMES);
    // An environment whose own namespace already ends so has no other to read.
    expect((await read(cloudflare(), '2026-11-20', 'ns-d-test')).otherEnvironmentScripts).toBeUndefined();
    // A failed read of the other list leaves that field out and keeps the day's own scripts.
    let asked = 0;
    const half = await read(cloudflare({ dispatch: () => (asked++ === 0 ? Response.json({ result: [], result_info: {} }) : new Response('no', { status: 403 })) }), '2026-11-20', 'ns-d');
    expect([half.scripts, half.otherEnvironmentScripts]).toEqual([[], undefined]);
    // A day older than the list is current for carries the count, not the names: today's list says nothing of it.
    const old = await read(cf, '2026-11-10', 'ns-d');
    expect(old.scripts).toBeUndefined();
    expect(old.dispatchScripts).toBe(3);
    // A list Cloudflare refuses leaves the day without either, and does not fail it.
    const failing = await read(cloudflare({ dispatch: () => new Response('no', { status: 403 }) }), '2026-11-20', 'ns-d');
    expect([failing.scripts, failing.dispatchScripts]).toEqual([undefined, undefined]);
    const none = cloudflare();
    expect((await read(none, '2026-11-20')).dispatchScripts).toBeUndefined();
    expect(none.calls.some((c) => c.startsWith('scripts@'))).toBe(false);
  });

  it("reads the other environment's list once per reader, and its failure changes no day's own scripts or names", async () => {
    const cf = cloudflare();
    const reader = createCloudflareUsageDayReader({ accountId: 'acct', apiToken: 't', fetch: cf.fetch, now: NOW, dispatchNamespace: 'ns-d' });
    const first = await reader('2026-11-20');
    const second = await reader('2026-11-19');
    // One page of ours and one of the other, however many days the reader serves.
    expect(cf.calls.filter((c) => c.startsWith('scripts@'))).toHaveLength(2);
    expect(second.otherEnvironmentScripts).toEqual(first.otherEnvironmentScripts);
    // The other list failing: the day is the same as one read without it, field for field.
    let asked = 0;
    const down = cloudflare({ dispatch: () => (asked++ % 2 === 0 ? Response.json({ result: SCRIPT_NAMES.map((id) => ({ id })), result_info: {} }) : new Response('no', { status: 500 })) });
    const failing = await createCloudflareUsageDayReader({ accountId: 'acct', apiToken: 't', fetch: down.fetch, now: NOW, dispatchNamespace: 'ns-d' })('2026-11-20');
    const { otherEnvironmentScripts, ...rest } = failing;
    expect(otherEnvironmentScripts).toBeUndefined();
    const { otherEnvironmentScripts: _kept, ...firstRest } = first;
    expect(rest).toEqual(firstRest);
  });

  it('reads a day older than Cloudflare keeps container usage and R2 for without them, rather than having the day refused (#3316)', async () => {
    const cf = cloudflare();
    const day = await createCloudflareUsageDayReader({ accountId: 'acct', apiToken: 't', fetch: cf.fetch, now: NOW })('2026-10-01');
    // Nor R2, which answers for 31 days.
    expect(day.r2).toBeUndefined();
    expect(cf.calls.filter((c) => c.startsWith('r2'))).toEqual([]);
    expect(day.containers).toBeUndefined();
    expect(day.workers).toHaveLength(2);
    expect(cf.calls.some((c) => c.startsWith('containersUsageAdaptiveGroups'))).toBe(false);
  });

  it('reads observability volume when turned on, only for a day the telemetry still holds whole (#3358)', async () => {
    const cf = cloudflare({
      telemetry: (ask) =>
        ask.parameters.datasets[0] === 'otel'
          ? telemetryAnswer([{ keys: { '$metadata.service': 'tenant-a-crm' }, events: 40 }])
          : telemetryAnswer([
              { keys: { '$metadata.service': 'tenant-a-crm', tenantId: '01JZ0000000000000000TEN001', scopeId: '01JZ0000000000000000SCP001' }, events: 10, bytes: 4000 },
              // A line naming no tenant: the backend leaves the group's value empty.
              { keys: { '$metadata.service': 'tenant-a-crm', tenantId: '', scopeId: '' }, events: 3, bytes: 900 },
            ]),
    });
    const read = (on: boolean) => createCloudflareUsageDayReader({ accountId: 'acct', apiToken: 't', fetch: cf.fetch, now: NOW, observabilityVolume: on });
    expect((await read(true)('2026-11-20')).observability).toEqual([
      { signal: 'logs', script: 'tenant-a-crm', tenantId: '01JZ0000000000000000TEN001', scopeId: '01JZ0000000000000000SCP001', events: 10, bytes: 4000 },
      { signal: 'logs', script: 'tenant-a-crm', tenantId: null, scopeId: null, events: 3, bytes: 900 },
      // No size reported for the spans: kept as unmeasured, never as 0 bytes.
      { signal: 'spans', script: 'tenant-a-crm', tenantId: null, scopeId: null, events: 40, bytes: null },
    ]);
    cf.calls.length = 0;
    // Seven days back the telemetry no longer holds the whole day; off, it is never asked.
    expect((await read(true)('2026-11-14')).observability).toBeUndefined();
    expect((await read(false)('2026-11-20')).observability).toBeUndefined();
    expect(cf.calls.filter((c) => c.startsWith('telemetry'))).toEqual([]);
  });

  it('splits a full or timed-out volume answer by time and adds the halves; a span still full leaves the day without it (#3358)', async () => {
    const HOUR = OBSERVABILITY_MIN_SPLIT_MS;
    const line = (n: number) => ({ keys: { '$metadata.service': `s-${n}`, tenantId: '', scopeId: '' }, events: 1, bytes: 10 });
    const reader = (answer: (ask: TelemetryAsk) => Response) =>
      createObservabilityVolumeReader({ accountId: 'acct', apiToken: 't', groupLimit: 2, fetch: cloudflare({ telemetry: answer }).fetch });
    const width = (ask: TelemetryAsk) => ask.timeframe.to - ask.timeframe.from;
    // The whole day times out; each half then answers the same script, and the halves add.
    const split = await reader((ask) => {
      if (ask.parameters.datasets[0] === 'otel') return telemetryAnswer([]);
      if (width(ask) === 86_400_000) return new Response('timeout', { status: 504 });
      return telemetryAnswer([line(1)]);
    })('2026-11-20');
    expect(split).toEqual({ rows: [{ signal: 'logs', script: 's-1', tenantId: null, scopeId: null, events: 2, bytes: 20 }] });
    // Full at every width down to an hour: the day cannot be read whole.
    expect(await reader((ask) => telemetryAnswer(ask.parameters.datasets[0] === 'otel' ? [] : [line(1), line(2)]))('2026-11-20')).toEqual({ saturated: true });
    // Still timing out at an hour is a failure, so the cost day is read again later.
    await expect(reader((ask) => (width(ask) <= HOUR ? new Response('', { status: 524 }) : new Response('', { status: 504 })))('2026-11-20')).rejects.toThrow(/timed out/);
  });

  it('reads each bucket\'s peak stored bytes and its operations per action; a refused R2 read leaves the day without R2, never fails it (#3316)', async () => {
    const day = await createCloudflareUsageDayReader({ accountId: 'acct', apiToken: 't', fetch: cloudflare().fetch, pageSize: 2, now: NOW })('2026-11-20');
    expect(day.r2).toEqual({
      storage: [
        { bucket: 'blob-a', payloadBytes: 2000, metadataBytes: 1 },
        { bucket: 'blob-b', payloadBytes: 1000, metadataBytes: 0 },
        { bucket: 'substrat-lake', payloadBytes: 3000, metadataBytes: 2 },
      ],
      operations: [
        { bucket: 'blob-a', actionType: 'PutObject', requests: 3 },
        { bucket: 'blob-a', actionType: 'GetObject', requests: 9 },
      ],
    });
    // The sweep's re-read of a day read without R2 asks R2 alone.
    const cf = cloudflare();
    const alone = await createCloudflareUsageDayReader({ accountId: 'acct', apiToken: 't', fetch: cf.fetch, now: NOW }).r2('2026-11-20');
    expect(alone).toEqual(day.r2);
    expect(cf.calls.every((c) => c.startsWith('r2'))).toBe(true);
    const refused = await createCloudflareUsageDayReader({ accountId: 'acct', apiToken: 't', fetch: cloudflare({ refuseR2: 'not authorized' }).fetch, now: NOW })('2026-11-20');
    expect(refused.r2).toBeUndefined();
    expect(refused.workers).toHaveLength(2);
  });

  it('counts a row Cloudflare answers with an empty name under a label no name can carry, once, in every dataset, and the day still reads', async () => {
    const cf = cloudflare({ emptyRows: true });
    const day = await createCloudflareUsageDayReader({ accountId: 'acct', apiToken: 't', fetch: cf.fetch, pageSize: 2, now: NOW })('2026-11-20');
    const sum = (rows: Array<{ [k: string]: unknown }>, f: string) => rows.reduce((n, r) => n + (r[f] as number), 0);
    expect(COST_UNNAMED_LABEL).not.toMatch(/^[a-z0-9_-]+$/i);
    expect(R2_ACCOUNT_BUCKET).not.toMatch(/^[a-z0-9][a-z0-9-]{1,61}[a-z0-9]$/);
    // The totals are what the stand-in answered: 1500 + 99 + 7, never a row dropped or read twice.
    expect(day.workers.map((w) => w.script)).toEqual(['(unnamed)', 'substrat-router', 'tenant-a-crm']);
    expect(sum(day.workers, 'cpuTimeUs')).toBe(1500 + 99 + 7);
    expect(day.doInvocations).toContainEqual({ namespaceId: '(unnamed)', script: '(unnamed)', requests: 3 });
    expect(sum(day.doInvocations, 'requests')).toBe(13);
    expect(day.doObjects.filter((o) => o.objectId === '(unnamed)')).toHaveLength(1);
    expect(sum(day.doObjects, 'rowsRead')).toBe(3 + 4);
    expect(day.containers).toContainEqual(expect.objectContaining({ applicationId: '(unnamed)', instanceId: '(unnamed)', tenant: null, txBytes: 9 }));
    expect(day.containers).toHaveLength(3);
    expect(day.r2?.storage).toContainEqual({ bucket: R2_ACCOUNT_BUCKET, payloadBytes: 10, metadataBytes: 5 });
    expect(day.r2?.storage).toHaveLength(4);
    expect(day.r2?.operations.filter((o) => o.bucket === R2_ACCOUNT_BUCKET)).toEqual([
      { bucket: R2_ACCOUNT_BUCKET, actionType: 'ListBuckets', requests: 4 },
      { bucket: R2_ACCOUNT_BUCKET, actionType: 'UsageSummary', requests: 6 },
    ]);
    expect(sum(day.r2!.operations, 'requests')).toBe(3 + 9 + 4 + 6 + 2);
    expect(day.r2?.operations).toContainEqual({ bucket: 'blob-a', actionType: '(unnamed)', requests: 2 });
    // No page asked past an empty name with a bound that leaves it out: the first page has none.
    expect(cf.calls.some((c) => c.startsWith('workersInvocationsAdaptive>-'))).toBe(true);
  });

  it('fails the day on a GraphQL refusal, rather than reading it as a day without usage', async () => {
    const read = createCloudflareUsageDayReader({ accountId: 'acct', apiToken: 't', fetch: cloudflare({ refuse: 'not authorized' }).fetch });
    await expect(read('2026-11-20')).rejects.toThrow(/refused the read: not authorized/);
  });
});

describe('/meters/cloudflare-costs (#3316)', () => {
  const staff = platformActorId.parse(ulid());
  const asStaff = { [DEV_ACTOR_HEADER]: staff, 'content-type': 'application/json' };
  const usage: CloudflareUsageDay = {
    day: '2026-08-24',
    workers: [{ script: 'substrat-router', cpuTimeUs: 99 }, { script: 'no-such-vertical', cpuTimeUs: 5 }],
    doInvocations: [],
    doObjects: [{ namespaceId: 'ns-9', objectId: 'e'.repeat(64), rowsRead: 0, rowsWritten: 7, storageWriteUnits: 0, duration: 0 }],
    namespaces: [],
  };
  let dir: string;
  let host: SqliteScopeHost;
  let app: ReturnType<typeof createControlPlaneApi>;
  beforeAll(() => {
    dir = mkdtempSync(join(tmpdir(), 'cp-cost-rollup-'));
    host = new SqliteScopeHost({ dir });
    app = createControlPlaneApi({ host, authenticate: UNSAFE_devPlatformActorAuth() });
  });
  afterAll(async () => {
    await host.close();
    rmSync(dir, { recursive: true, force: true });
  });

  it('loads a snapshot day through the directory once, refuses it a second time, and serves it with the day ledger', async () => {
    const post = (body: unknown) => app.request('/meters/cloudflare-costs/days', { method: 'POST', headers: asStaff, body: JSON.stringify(body) });
    const loaded = await post(usage);
    expect(loaded.status).toBe(201);
    expect(await loaded.json()).toEqual({ day: '2026-08-24', recorded: 3 });
    expect((await post(usage)).status).toBe(409);
    expect((await post({ ...usage, day: new Date().toISOString().slice(0, 10) })).status).toBe(400);

    const res = await app.request('/meters/cloudflare-costs?since=2026-08-24&until=2026-08-24', { headers: asStaff });
    const body = (await res.json()) as { rows: { script: string; attribution: string; dimension: string; quantity: string; tenantId: string | null }[]; days: { day: string; rows: number }[] };
    expect(body.rows.map((r) => `${r.script} ${r.dimension} ${r.attribution} ${r.quantity} ${r.tenantId}`)).toEqual([
      // A namespace nobody can name a script for is reported apart, attributed to no one.
      ' do_rows_written unknown 7 null',
      'no-such-vertical worker_cpu_us unknown 5 null',
      'substrat-router worker_cpu_us platform 99 null',
    ]);
    expect(body.days).toMatchObject([{ day: '2026-08-24', rows: 3 }]);
    // A page of one row is continued from its last row until the window is whole: nothing is skipped or repeated.
    const walked: string[] = [];
    let cursor: string | null = null;
    for (let pages = 0; pages < 5; pages++) {
      const page = await app.request(`/meters/cloudflare-costs?since=2026-08-24&until=2026-08-24&limit=1${cursor ? `&cursor=${cursor}` : ''}`, { headers: asStaff });
      const read = (await page.json()) as { rows: { script: string; dimension: string }[]; truncated: boolean; nextCursor: string | null };
      walked.push(...read.rows.map((r) => `${r.script} ${r.dimension}`));
      expect(read.truncated).toBe(read.nextCursor !== null);
      if (!(cursor = read.nextCursor)) break;
    }
    expect(walked).toEqual(body.rows.map((r) => `${r.script} ${r.dimension}`));
    expect(cursor).toBeNull();
    expect((await app.request('/meters/cloudflare-costs?cursor=not-one', { headers: asStaff })).status).toBe(400);
    const unmapped = await app.request('/meters/cloudflare-costs?since=2026-08-24&until=2026-08-24&attribution=platform', { headers: asStaff });
    expect(((await unmapped.json()) as { rows: unknown[] }).rows).toHaveLength(1);
    expect((await app.request('/meters/cloudflare-costs')).status).toBe(401);
  });

  it('backfills container usage onto a read day, charging an unlabelled builder sandbox to its team (#3316)', async () => {
    // Runs after the snapshot test above, which read 2026-08-24.
    const team = ulid();
    await host.admin.createTenant(staff, { id: team, slug: 'acme', name: 'Acme' });
    const sandbox = 'd'.repeat(64);
    const asked: string[] = [];
    const backfill = createControlPlaneApi({
      host,
      authenticate: UNSAFE_devPlatformActorAuth(),
      builderSandboxObjects: async (tenantId) => {
        asked.push(tenantId);
        return tenantId === team ? [{ objectId: sandbox, app: 'acme/crm' }] : [];
      },
    });
    const box = { applicationId: 'app-1', tenant: null, app: null, cpuTimeSec: 10, allocatedMemory: 0, allocatedDisk: 0, txBytes: 0 };
    const post = () =>
      backfill.request('/meters/cloudflare-costs/containers', {
        method: 'POST',
        headers: asStaff,
        body: JSON.stringify({
          days: [
            { day: '2026-08-24', containers: [{ ...box, instanceId: sandbox }, { ...box, instanceId: 'e'.repeat(64) }] },
            { day: '2026-08-25', containers: [{ ...box, instanceId: sandbox }] },
          ],
        }),
      });
    const first = await post();
    expect(first.status).toBe(201);
    // The day the rollup never read is left for the rollup to read itself.
    expect(await first.json()).toEqual({
      matched: 2,
      days: [
        { day: '2026-08-24', recorded: 2, refused: null },
        { day: '2026-08-25', recorded: 0, refused: 'not-read' },
      ],
    });
    expect(asked).toContain(team);
    const res = await app.request('/meters/cloudflare-costs?since=2026-08-24&until=2026-08-24&attribution=container', { headers: asStaff });
    expect(((await res.json()) as { rows: unknown[] }).rows).toEqual([
      expect.objectContaining({ objectId: sandbox, dimension: 'container_cpu_s', tenantId: team, vertical: 'acme/crm', quantity: '10' }),
    ]);
    // A second load does not count the day's containers twice.
    expect(((await (await post()).json()) as { days: unknown[] }).days[0]).toEqual({ day: '2026-08-24', recorded: 0, refused: 'already-recorded' });
  });
});

/**
 * A connection at its daily limit (`connection-sweep-do.ts`), through the worker's own
 * `ConnectionSweepDO` and directory: nothing that arms or sweeps a connection starts it again that day,
 * staff read that it stopped and until when, and with the pass owning the sweep nothing changes.
 */
import { env, runInDurableObject } from 'cloudflare:test';
import { beforeAll, describe, expect, it, vi } from 'vitest';
import { CloudflareScopeHost, CONNECTION_SWEEP_COMMON_NAME, connectionSweepName, type ConnectionSweepDo } from '@substrat-run/adapter-cloudflare';
import { PlanimaMock } from '@substrat-run/connector-planima';
import { connectionId, permissionKey, platformActorId, scopeId, tenantId, type Connection } from '@substrat-run/contracts';
import { ulid, webCryptoSecretBox, type ScopeHost } from '@substrat-run/kernel';
import {
  checkConnectionSweeps,
  checkOverdueConnectionSweeps,
  CONNECTION_SWEEP_DAILY_LIMITS,
  connectionSweepLimited,
  connectionSweepRefOf,
  noticeConnectionSweepCount,
} from '../src/connection-sweep.js';
import { connectionInspectorsFor, connectorSweepReadsLong } from '../src/connectors.js';
import worker, { armUpsertedConnections, ConnectionSweepDO } from '../src/worker.js';
import { warmControlPlane } from './do-warmup.js';

const MIN = 60_000;
const staff = platformActorId.parse(ulid());
const sweeps = () => Reflect.get(env, 'CONNECTION_SWEEP') as DurableObjectNamespace;
const stubOf = (id: string) => sweeps().get(sweeps().idFromName(connectionSweepName(id)));
const host = () =>
  new CloudflareScopeHost({
    scope: env.SCOPE,
    controlPlane: env.CONTROL_PLANE,
    secretBox: webCryptoSecretBox('sb1', Uint8Array.from(atob(env.SECRET_BOX_KEY!), (ch) => ch.charCodeAt(0))),
  });

beforeAll(async () => {
  await warmControlPlane(env.CONTROL_PLANE);
});

/** A live connection bound to one scope, so a sweep of it has something to poll and leaves a row. */
async function connection(): Promise<Connection> {
  const t = tenantId.parse(ulid());
  const h = host();
  await h.admin.createTenant(staff, { id: t, slug: `cap-${t.toLowerCase()}`, name: 'Cap' });
  await h.admin.registerVertical(staff, { slug: 'capped', name: 'Capped', source: 'cli' }).catch(() => undefined);
  const id = connectionId.parse(ulid());
  await h.admin.createConnection(staff, { id, tenantId: t, vertical: 'capped', provider: 'fortnox', label: 'fortnox', scopes: [], secret: { token: 'x' } });
  const row = (await h.admin.listConnections(staff, { tenantId: t }))[0]!;
  const door = {
    admin: h.admin,
    connectionGrantsInScope: async () => [{ connectionId: id, permission: permissionKey.parse('ledger:record') }],
  } as unknown as ScopeHost;
  await connectionInspectorsFor({})['fortnox']!.bindScope!(door, row, {
    tenantId: t, scopeId: scopeId.parse(ulid()), vertical: 'capped', operation: 'ledger/record-period', permission: 'ledger:record',
  });
  return row;
}

/** Use up today's runs, as the object counts them, and let a check find it: armed for tomorrow and recorded. */
async function atLimit(c: Connection): Promise<number> {
  await runInDurableObject(stubOf(c.id), async (_i, state) =>
    state.storage.put('day', { day: new Date().toISOString().slice(0, 10), runs: CONNECTION_SWEEP_DAILY_LIMITS.runs, activeMs: 0 }));
  await (stubOf(c.id) as unknown as ConnectionSweepDo).ensure(connectionSweepRefOf(c));
  return (await alarmOf(c))!;
}

const alarmOf = (c: Connection) => runInDurableObject(stubOf(c.id), async (_i, state) => state.storage.getAlarm());
const rowsOf = (c: Connection) => host().admin.listSweepRuns(staff, { unit: c.id });
const unreachable = {
  idFromName: (name: string) => name,
  get: () => ({ ensure: async () => Promise.reject(new Error('unreachable')) }),
} as unknown as DurableObjectNamespace;
const quiet = () => [vi.spyOn(console, 'warn'), vi.spyOn(console, 'log'), vi.spyOn(console, 'error')].map((s) => s.mockImplementation(() => {}));

describe('a connection at its daily limit', () => {
  it('is recorded once for staff, with when its scheduled syncs start again', async () => {
    const c = await connection();
    const resumes = await atLimit(c);
    const nextDay = Date.parse(new Date().toISOString().slice(0, 10)) + 24 * 60 * MIN;
    // 00:00 UTC, spread over the first run's five minutes.
    expect(resumes - nextDay).toBeGreaterThanOrEqual(0);
    expect(resumes - nextDay).toBeLessThan(5 * MIN);
    await (stubOf(c.id) as unknown as ConnectionSweepDo).ensure(connectionSweepRefOf(c));
    expect(await rowsOf(c)).toEqual([
      expect.objectContaining({
        kind: 'connector-limit',
        outcome: 'skipped',
        connectionId: c.id,
        error: expect.stringContaining(`scheduled syncs start again at ${new Date(resumes).toISOString()}`),
      }),
    ]);
    expect(await connectionSweepLimited(host(), c, Date.now())).toBe(true);
    expect(await connectionSweepLimited(host(), c, resumes)).toBe(false);
  });

  it('leaves a sweep that died before the notice still counted as dead', async () => {
    const c = await connection();
    const ago = (minutes: number) => new Date(Date.now() - minutes * MIN).toISOString();
    const died = (minutes: number) => ({ holder: ulid(), startedAt: ago(minutes), until: ago(minutes - 10) });
    await host().admin.putConnectorState(c.id, 'platform:sweep-attempt', { ...died(60), open: true, pending: [died(90), died(80), died(70)] }, { tenantId: c.tenantId });
    await atLimit(c);
    const spies = quiet();
    try {
      await worker.scheduled({} as ScheduledController, { ...env, SECRET_BOX_KEY: undefined } as never);
    } finally {
      spies.forEach((s) => s.mockRestore());
    }
    expect(await host().admin.listSweepRuns(staff, { kind: 'connector-attempt', unit: c.id })).toHaveLength(4);
  });

  it('leaves a failing connection on the failing syncs', async () => {
    const c = await connection();
    await host().admin.recordSweepRun({ kind: 'connector', unit: c.id, connectionId: c.id, tenantId: c.tenantId, outcome: 'failed', error: 'refused' });
    await atLimit(c);
    const streaks = await host().admin.listConnectorSweepStreaks(staff, {
      connections: [{ id: c.id, tenantId: c.tenantId }],
      succeededSince: new Date(Date.now() - 24 * 60 * MIN).toISOString(),
    });
    expect(streaks).toEqual([expect.objectContaining({ unit: c.id, failures: 1, reason: 'refused' })]);
  });

  it('is not swept by the pass when its object cannot be reached, and is by a pass that owns every sweep', async () => {
    const [capped, other] = [await connection(), await connection()];
    await atLimit(capped);
    // Without the box no credential opens, so a sweep that runs fails before a provider is asked.
    const passEnv = { ...env, SECRET_BOX_KEY: undefined, CONNECTION_SWEEP: unreachable };
    const spies = quiet();
    try {
      await worker.scheduled({} as ScheduledController, { ...passEnv, CONNECTOR_SWEEP_OWNER: 'connection' } as never);
      expect((await rowsOf(capped)).map((r) => r.outcome)).toEqual(['skipped']);
      expect((await rowsOf(other)).map((r) => r.outcome)).toEqual(['failed']);

      // Unset, the limit's note is read by nobody: the pass sweeps it as it always has.
      await worker.scheduled({} as ScheduledController, passEnv as never);
      expect((await rowsOf(capped)).map((r) => r.outcome).sort()).toEqual(['failed', 'skipped']);
    } finally {
      spies.forEach((s) => s.mockRestore());
    }
  });

  it('a note that cannot be read leaves an unreachable connection for the next pass', async () => {
    const c = await connection();
    const broken = { admin: { getConnectorState: async () => Promise.reject(new Error('directory down')) } } as unknown as ScopeHost;
    const spies = quiet();
    try {
      const { sweepInPass } = await checkConnectionSweeps(unreachable, [c], 'connection', (x) => connectionSweepLimited(broken, x, Date.now()));
      expect(sweepInPass).toEqual([]);
    } finally {
      spies.forEach((s) => s.mockRestore());
    }
  });

  it('is not started again by the check, by the index check or by a re-stored credential', async () => {
    const c = await connection();
    const resumes = await atLimit(c);
    const spies = quiet();
    try {
      expect((await checkConnectionSweeps(sweeps(), [c])).check.held).toBe(1);
      expect(await alarmOf(c)).toBe(resumes);
      const index = { overdueConnections: async () => ({ connections: [{ ...connectionSweepRefOf(c), nextAt: 0, lagMs: 2 * 60 * MIN }], next: null }) };
      expect((await checkOverdueConnectionSweeps(index, sweeps(), Date.now())).held).toBe(1);
      expect(await alarmOf(c)).toBe(resumes);
      await armUpsertedConnections(
        { ...env, CONNECTOR_SWEEP_OWNER: 'connection', CONNECTOR_SWEEP_CHECK: 'compare' } as never,
        { tenantId: c.tenantId, vertical: c.vertical, provider: c.provider },
      );
      expect(await alarmOf(c)).toBe(resumes);
      // The log line says the upsert did ask the object.
      expect(spies[1]).toHaveBeenCalledWith('connector-upsert-arm', expect.objectContaining({ held: 1 }));
    } finally {
      spies.forEach((s) => s.mockRestore());
    }
  });
});

describe("a connection's limits as the worker's object applies them", () => {
  it('are 200 runs and 80 minutes active, and 160 for a connector that declares long passes', async () => {
    expect(CONNECTION_SWEEP_DAILY_LIMITS).toEqual({
      runs: 200, activeMs: 80 * MIN, longPassActiveMs: 160 * MIN,
      guaranteedMs: 20 * MIN, commonMs: 320 * MIN, sizedForConnections: 70, noticeAboveConnections: 60,
    });
    expect(['planima', 'fortnox', 'app.connector'].map(connectorSweepReadsLong)).toEqual([true, false, false]);
    // Armed for tomorrow and recorded, or not, after this much active time today.
    const stoppedAfter = async (provider: string, minutes: number) => {
      const c = { ...(await connection()), provider };
      await runInDurableObject(stubOf(c.id), async (_i, state) =>
        state.storage.put('day', { day: new Date().toISOString().slice(0, 10), runs: 0, activeMs: minutes * MIN }));
      await (stubOf(c.id) as unknown as ConnectionSweepDo).ensure(connectionSweepRefOf(c));
      return (await rowsOf(c)).length === 1;
    };
    expect(await stoppedAfter('fortnox', 79)).toBe(false);
    expect(await stoppedAfter('fortnox', 80)).toBe(true);
    expect(await stoppedAfter('planima', 159)).toBe(false);
    expect(await stoppedAfter('planima', 160)).toBe(true);
  });
});

describe('the common part of the daily time', () => {
  const failures = async (operation: string) => host().admin.listOpsFailures(staff, { operation, limit: 100 });

  it('records which connection uses it, and holds one off the pass once it is used up', async () => {
    const c = await connection();
    const day = new Date().toISOString().slice(0, 10);
    const common = sweeps().get(sweeps().idFromName(CONNECTION_SWEEP_COMMON_NAME));
    // A connection that was failing before the common part stopped it.
    await host().admin.recordSweepRun({ kind: 'connector', unit: c.id, connectionId: c.id, tenantId: c.tenantId, outcome: 'failed', error: 'refused' });
    await runInDurableObject(common, async (_i, state) => state.storage.put('common', { day, usedMs: CONNECTION_SWEEP_DAILY_LIMITS.commonMs, open: [] }));
    try {
      await runInDurableObject(stubOf(c.id), async (_i, state) => {
        const object = new ConnectionSweepDO(state, { ...env, CONNECTOR_SWEEP_OWNER: 'connection' } as never);
        await object.ensure(connectionSweepRefOf(c));
        await state.storage.put('day', { day, runs: 0, activeMs: 21 * MIN });
        await object.alarm!();
      });
      // Who used the common part, and that it stopped this one: two notices, no sweep's outcome.
      expect((await rowsOf(c)).filter((r) => r.kind !== 'connector').map((r) => [r.kind, r.error]).sort()).toEqual([
        ['connector-limit', expect.stringContaining('stopped: the common part of the daily sweep time is used up (0 runs, 21 minutes')],
        ['connector-limit', expect.stringContaining('using the common part of the daily sweep time: 21 minutes')],
      ]);
      expect(await connectionSweepLimited(host(), c, Date.now())).toBe(true);
      // No `connector` row was added, so no attempt is settled and the run of failures stands.
      expect((await rowsOf(c)).filter((r) => r.kind === 'connector')).toHaveLength(1);
      const streaks = await host().admin.listConnectorSweepStreaks(staff, {
        connections: [{ id: c.id, tenantId: c.tenantId }],
        succeededSince: new Date(Date.now() - 24 * 60 * MIN).toISOString(),
      });
      expect(streaks).toEqual([expect.objectContaining({ unit: c.id, failures: 1, reason: 'refused' })]);
    } finally {
      await runInDurableObject(common, async (_i, state) => state.storage.deleteAll());
    }
  });

  it('tells staff once a day when the objects sweep more connections than the bound was sized for', async () => {
    const h = host();
    const notices = async () => (await failures('connector.sweep-connections')).map((f) => f.message);
    await noticeConnectionSweepCount(h, staff, 60, Date.now());
    expect(await notices()).toEqual([]);
    await noticeConnectionSweepCount(h, staff, 61, Date.now());
    await noticeConnectionSweepCount(h, staff, 62, Date.now());
    expect(await notices()).toEqual([expect.stringContaining('sweeps 61 connections on their own schedule, above 60')]);
  });
});

describe('a sweep row of a kind this build does not know', () => {
  it('reads as unknown, and the rest of the page with it', async () => {
    const unit = ulid();
    await host().admin.recordSweepRun({ kind: 'schedule', unit, outcome: 'ok' });
    // What a newer build writes: no writer here can name it.
    await host().admin.recordSweepRun({ kind: 'made-up' as never, unit, outcome: 'skipped' });
    expect((await host().admin.listSweepRuns(staff, { unit })).map((r) => r.kind).sort()).toEqual(['schedule', 'unknown']);
  });
});

describe('over the change of UTC day', () => {
  // Planima is read again two hours after its last pass at the soonest, and the new day starts at 00:00 UTC. The clock
  // is the case's own, so no run of the suite depends on when it is made, and a day ahead: an alarm set in the real past
  // would fire at once.
  it.each([
    ['at midday', '12:00', false],
    ['less than two hours before midnight', '23:00', true],
  ] as const)('a planima walk stopped at the long-pass limit %s goes on from its stored progress, and lands', async (_when, at, waits) => {
    vi.useFakeTimers({ toFake: ['Date'], now: Date.parse(`${new Date(Date.now() + 24 * 60 * MIN).toISOString().slice(0, 10)}T${at}:00Z`) });
    const began = Date.now();
    const slug = `plan-${ulid().toLowerCase()}`;
    const t = tenantId.parse(ulid());
    const sc = scopeId.parse(ulid());
    const id = connectionId.parse(ulid());
    const version = ulid();
    const h = host();
    await h.admin.registerVertical(staff, { slug, name: 'Plan', source: 'cli' });
    await h.admin.publishVersion(staff, { id: version, verticalSlug: slug, version: `1.0.${version.toLowerCase()}`, manifestDigest: 'm', permissionDigest: 'p', migrationDigest: 'g', deploymentRef: `${slug}-v`, manifestJson: '{}' });
    await h.admin.setVerticalServing(staff, slug, { versionId: version, ref: `${slug}-serving`, doClasses: [], migrationTag: 'v1' });
    await h.admin.createTenant(staff, { id: t, slug: `t-${t.toLowerCase()}`, name: 'T' });
    await h.provisionScope(staff, { tenantId: t, scopeId: sc, vertical: slug, kind: 'served' } as never);
    await h.admin.activateScope(staff, t, sc);
    await h.admin.createConnection(staff, { id, tenantId: t, vertical: slug, provider: 'planima', label: 'Planima', secret: { token: 'planima-test-token' } });
    const row = (await h.admin.listConnections(staff, { tenantId: t }))[0]!;
    const door = { admin: h.admin, connectionGrantsInScope: async () => [{ connectionId: id, permission: permissionKey.parse('plan:record') }] } as unknown as ScopeHost;
    await connectionInspectorsFor({})['planima']!.bindScope!(door, row, {
      tenantId: t, scopeId: sc, vertical: slug, operation: 'maintenance/record-plan', permission: 'plan:record',
      organizationId: null, currency: 'SEK', horizonYears: 50,
      // A fixed window: the default one moves with the year, and a moved window starts a walk over.
      window: { fromYear: 2026, toYear: 2030 },
    });

    // Three facilities keep each day under the provider's rate window, so nothing sleeps.
    const planima = new PlanimaMock({
      facilities: [1, 2, 3].map((n) => ({ id: n, name: `Block ${n}`, organizationId: 1 })),
      actions: [1, 2, 3].map((n) => ({ id: 1000 + n, name: `Action ${n}`, facility_id: n, year: 2028, status: 'planned', total_price: 1000 })),
    });
    let refusing = true;
    const asked: string[] = [];
    const landed: unknown[] = [];
    const bindings = {
      ...env,
      DIRECTORY_BACKUPS: undefined,
      CONNECTOR_SWEEP_OWNER: 'connection',
      CONNECTOR_SWEEP_CHECK: undefined,
      PLANIMA_API_BASE: planima.apiBase,
      WIRE_PLATFORM_KEY: env.TEST_PLATFORM_KEY,
      DISPATCH: {
        get: () => ({
          fetch: async (input: string | Request, init?: RequestInit) => {
            const req = new Request(input as string, init);
            if (new URL(req.url).pathname !== '/internal/connector-invoke') return new Response('not here', { status: 404 });
            landed.push(await req.json());
            return Response.json({ result: null });
          },
        }),
      },
    };
    const fetched = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = String(input);
      asked.push(new URL(url).pathname);
      vi.setSystemTime(Date.now() + 1);
      if (refusing && url.includes('/facilities/3/')) return new Response('no', { status: 404 });
      return (await planima.fetch(url, init as never)) as unknown as Response;
    });
    const alarm = () => runInDurableObject(stubOf(id), async (_i, state) => new ConnectionSweepDO(state, bindings as never).alarm!());
    const used = (value?: { day: string; runs: number; activeMs: number }) =>
      runInDurableObject(stubOf(id), async (_i, state) => (value ? state.storage.put('day', value) : undefined));
    const stored = () => h.admin.listConnectorState(id, '', { tenantId: t });
    const progress = async () => (await stored()).filter((e) => !e.key.startsWith('platform:'));
    const spies = quiet();
    try {
      await runInDurableObject(stubOf(id), async (_i, state) =>
        new ConnectionSweepDO(state, bindings as never).ensure(connectionSweepRefOf(row)));
      // Just short of planima's 160 minutes, far past the 80 another connector has: it still runs.
      await used({ day: new Date().toISOString().slice(0, 10), runs: 0, activeMs: CONNECTION_SWEEP_DAILY_LIMITS.longPassActiveMs - 1 });
      await alarm();
      const stopped = Date.now();
      const resumes = (await alarmOf(row))!;
      expect(resumes).toBeGreaterThan(stopped);
      expect(JSON.stringify(await progress())).toContain('"read":{"1":');
      expect(landed).toEqual([]);
      const kept = await progress();
      const requests = asked.length;
      await alarm();
      expect(asked).toHaveLength(requests);
      expect(await progress()).toEqual(kept);

      vi.setSystemTime(resumes + 1);
      refusing = false;
      asked.length = 0;
      await alarm();
      if (waits) {
        // Woken by the new day before its two hours are over: nothing is asked or lost, and it is armed for their end.
        expect(asked).toEqual([]);
        expect(await progress()).toEqual(kept);
        const next = (await alarmOf(row))!;
        expect(next).toBeGreaterThanOrEqual(began + 120 * MIN);
        expect(next).toBeLessThanOrEqual(stopped + 120 * MIN);
        vi.setSystemTime(next);
        await alarm();
      }
      // The facility it had not read comes first; the two it had are read again only to be landed.
      expect(asked.filter((p) => p.endsWith('/buildings'))[0]).toContain('/facilities/3/');
      expect(landed.length).toBeGreaterThan(0);
      expect(JSON.stringify(await progress())).toContain('lastSync');
    } finally {
      vi.useRealTimers();
      fetched.mockRestore();
      spies.forEach((x) => x.mockRestore());
    }
  });
});

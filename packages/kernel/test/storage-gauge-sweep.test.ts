import { describe, expect, it } from 'vitest';
import { platformActorId, scopeId, tenantId, type ScopeId } from '@substrat-run/contracts';
import { manualClock } from '../src/clock.js';
import {
  runPlatformSweep,
  STORAGE_SAMPLE_BATCH,
  ScopeNotHeld,
  StorageReadUnsupported,
  takeScopeStorageReading,
  type PlatformSweepOptions,
  type StorageGaugeSweepOptions,
} from '../src/platform-sweep.js';
import { STORAGE_GAUGE_PRUNE_BATCH, ScopeVisitFailed, scopeVisitFailureOf, type ScopeStorageAttempt, type ScopeStorageReadingInput } from '../src/storage-gauge.js';
import type { FetchLike } from '../src/connector-transport.js';
import type { ScopeHost } from '../src/scope-host.js';

/**
 * The storage-gauge phase (#1524), with fakes. What makes it safe to run on every pass is that
 * it never wakes a scope of its own accord: it reads only scopes an earlier phase of the same
 * pass reached, at most `batch` of them, stalest first, and only once a day each. These hold it
 * to each of those, and to the positive twin of each: a scope that qualifies IS read.
 */

const ACTOR = platformActorId.parse('01JZ00000000000000000000SV');
const FETCH = (() => Promise.reject(new Error('unused'))) as unknown as FetchLike;
const T = tenantId.parse('01J00000000000000000000T01');
let n = 0;
const sid = () => scopeId.parse('01J' + String(++n).padStart(23, '0'));
const NOW = Date.now();
const ago = (ms: number) => new Date(NOW - ms).toISOString();
const DAY = 86_400_000;

function gaugeHost(opts: {
  scopes: ScopeId[];
  /** Scopes in another status than active. */
  statusOf?: Record<string, string>;
  /** What an archived scope was archived from; absent = a legacy row (null). */
  archivedFrom?: Record<string, string>;
  /** When the phase last tried each scope. */
  tried?: Record<string, string>;
  /** Each scope's tenant, when not `T`. */
  tenantOf?: Record<string, string>;
  drainDue?: (s: string) => Promise<void>;
  gauge?: boolean;
}) {
  const recorded: ScopeStorageReadingInput[] = [];
  const pruned: number[] = [];
  const admin: Record<string, unknown> = {
    listScopes: async (_a: unknown, filter?: { status?: string | string[] }) => {
      const wanted = filter?.status === undefined ? undefined : [filter.status].flat();
      return opts.scopes
        .map((id) => ({
          id,
          tenantId: opts.tenantOf?.[id] ?? T,
          status: opts.statusOf?.[id] ?? 'active',
          archivedFromStatus: opts.archivedFrom?.[id] ?? null,
          vertical: 'todo',
        }))
        .filter((s) => wanted === undefined || wanted.includes(s.status));
    },
    listConnections: async () => [],
  };
  if (opts.gauge !== false) {
    admin.listScopeStorageAttempts = async (): Promise<ScopeStorageAttempt[]> =>
      Object.entries(opts.tried ?? {}).map(([scope, attemptedAt]) => ({
        tenantId: T,
        scopeId: scope as ScopeId,
        attemptedAt,
        error: null, code: null,
      }));
    admin.recordScopeStorage = async (_a: unknown, readings: ScopeStorageReadingInput[]) => {
      recorded.push(...readings);
      return { recorded: readings.filter((r) => r.bytes !== null).length };
    };
    admin.pruneScopeStorage = async (_a: unknown, limit: number) => {
      pruned.push(limit);
      return 0;
    };
  }
  const host = {
    admin,
    drainDue: async (_t: string, s: string) => {
      await opts.drainDue?.(s);
      return { attempted: 0, delivered: 0, retrying: 0, deadLettered: 0 };
    },
  } as unknown as ScopeHost;
  return { host, recorded, pruned };
}

const sweep = (host: ScopeHost, extra: Partial<PlatformSweepOptions> = {}) =>
  runPlatformSweep(host, { actor: ACTOR, fetch: FETCH, sweepers: {}, ...extra });

/** A reader that counts who it was asked about. */
function reader(answer: (s: ScopeId) => number | null | Error = () => 4096) {
  const asked: string[] = [];
  return {
    asked,
    read: async (s: { id: ScopeId }) => {
      asked.push(s.id);
      const a = answer(s.id);
      if (a instanceof Error) throw a;
      return a;
    },
  };
}

const drained = { drained: 0, done: 0, failed: 0, pending: 0, attempted: [] };

describe('runPlatformSweep · storage gauge (#1524)', () => {
  it('reads only the scopes the platform-intent drain reached this pass', async () => {
    const [reached, unreachable, threw] = [sid(), sid(), sid()];
    const { host, recorded } = gaugeHost({ scopes: [reached, unreachable, threw] });
    const r = reader();
    const report = await sweep(host, {
      drainRetries: false,
      drainPlatformRequestsFn: async (_t, s) => {
        if (s === threw) throw new Error('vertical down');
        return s === unreachable ? { ...drained, unreachable: true } : drained;
      },
      storageGauge: { read: r.read },
    });
    expect(r.asked).toEqual([reached]);
    expect(recorded.map((x) => [x.scopeId, x.bytes])).toEqual([[reached, 4096]]);
    expect(report.storage).toMatchObject({ reached: 1, due: 1, read: 1, failed: 0, recorded: 1 });
  });

  describe('the intent drain net’s daily canary (K-69, #3540)', () => {
    /** One pass with every scope but `drainedHere` named by the net's filter; who was drained, and the report. */
    const netPass = async (host: ScopeHost, gauge: Partial<StorageGaugeSweepOptions> | undefined, drainedHere?: ScopeId) => {
      const asked: string[] = [];
      const r = reader();
      const report = await sweep(host, {
        drainRetries: false,
        drainPlatformRequestsFn: async (_t, s) => {
          asked.push(s);
          return drained;
        },
        platformRequestsLeftToNet: (s) => s.id !== drainedHere,
        ...(gauge ? { storageGauge: { read: r.read, ...gauge } } : {}),
      });
      return { asked: asked.sort(), read: r.asked.sort(), report };
    };

    it('drains a left scope due for the gauge, which then reads it; one read half a day ago stays left; attempts read once', async () => {
      const [drainedHere, due, fresh] = [sid(), sid(), sid()];
      const { host } = gaugeHost({ scopes: [drainedHere, due, fresh], tried: { [fresh]: ago(DAY / 2) } });
      let reads = 0;
      const list = (host.admin as unknown as Record<string, () => Promise<unknown>>).listScopeStorageAttempts!;
      (host.admin as unknown as Record<string, unknown>).listScopeStorageAttempts = async () => ((reads += 1), list());
      const pass = await netPass(host, {}, drainedHere);
      expect(pass.asked).toEqual([drainedHere, due].sort());
      expect(pass.read).toEqual([drainedHere, due].sort());
      expect(pass.report).toMatchObject({ platformRequestNetLeft: 1, platformRequestNetCanary: 1 });
      expect(reads).toBe(1);
    });

    it('drains at most the gauge’s batch of them a pass, never tried first, then the stalest', async () => {
      const [never, stale, staler] = [sid(), sid(), sid()];
      const { host } = gaugeHost({ scopes: [never, stale, staler], tried: { [stale]: ago(DAY + 1), [staler]: ago(2 * DAY) } });
      expect((await netPass(host, { batch: 2 })).asked).toEqual([never, staler].sort());
    });

    it('a left scope is drained once a day: at its gauge time, and not on the passes after it that day', async () => {
      const left = sid();
      const tried: Record<string, string> = {};
      const { host, recorded } = gaugeHost({ scopes: [left], tried });
      const at = (ms: number) => ({ now: () => new Date(NOW + ms).toISOString() });
      const passes: number[] = [];
      for (const ms of [0, DAY / 96, DAY / 2, DAY + 1]) {
        passes.push((await netPass(host, at(ms))).asked.length);
        for (const r of recorded.splice(0)) tried[r.scopeId] = r.readAt;
      }
      expect(passes).toEqual([1, 0, 0, 1]);
    });

    it.each(['unreachable', 'threw', 'not held'] as const)(
      'a canary scope whose drain %s gets a declined attempt, so the next pass canaries the scope behind it',
      async (outcome) => {
        const [stalest, behind] = [sid(), sid()];
        const tried: Record<string, string> = { [stalest]: ago(3 * DAY), [behind]: ago(2 * DAY) };
        const { host, recorded } = gaugeHost({ scopes: [stalest, behind], tried });
        const pass = async () => {
          const seen: string[] = [];
          const r = reader();
          const report = await sweep(host, {
            drainRetries: false,
            drainPlatformRequestsFn: async (_t, s) => {
              seen.push(s);
              if (s !== stalest) return drained;
              if (outcome === 'threw') throw new Error('deployment away');
              if (outcome === 'not held') throw new ScopeNotHeld('not held here');
              return { ...drained, unreachable: true };
            },
            platformRequestsLeftToNet: () => true,
            storageGauge: { read: r.read, batch: 1 },
          });
          const written = recorded.splice(0);
          for (const x of written) tried[x.scopeId] = x.readAt;
          return { seen, read: r.asked, written, report };
        };
        const first = await pass();
        expect(first.seen).toEqual([stalest]);
        expect(first.read).toEqual([]);
        const code = { unreachable: 'no-deployment', threw: 'threw', 'not held': 'refused' }[outcome];
        expect(first.written.map((x) => [x.scopeId, x.bytes, x.code])).toEqual([[stalest, null, code]]);
        expect(first.report).toMatchObject({ platformRequestNetCanaryUnreached: 1, storage: { skipped: 1, recorded: 0 } });
        expect(first.report.errors.filter((e) => e.kind === 'storage')).toEqual([]);
        const second = await pass();
        expect(second.seen).toEqual([behind]);
        expect(second.read).toEqual([behind]);
      },
    );

    it('a window scope is due an hour early in its window, any other at the full day, and one outside its window not at all', async () => {
      // The control plane names a scope's own prune hour where the lake's net visits only then. `atEdge` was read at :59 of
      // its hour yesterday and this pass is at :00 (23h01m ago): due. `anyEarly`, read 23.5h ago with no window, is not
      // (the lake's net unset for its app, as before); `anyDue`, 24h ago, is. `outside` was never read but is not in its window.
      const [atEdge, anyEarly, anyDue, outside] = [sid(), sid(), sid(), sid()];
      const { host } = gaugeHost({
        scopes: [atEdge, anyEarly, anyDue, outside],
        tried: { [atEdge]: ago(DAY - 59 * 60_000), [anyEarly]: ago(DAY - DAY / 48), [anyDue]: ago(DAY + 1) },
      });
      const asked: string[] = [];
      const r = reader();
      const when = (s: { id: string }) => (s.id === atEdge ? 'window' : s.id === outside ? false : 'any') as 'window' | 'any' | false;
      const report = await sweep(host, {
        drainRetries: false,
        drainPlatformRequestsFn: async (_t, s) => (asked.push(s), drained),
        platformRequestsLeftToNet: () => true,
        platformRequestsCanaryWhen: when,
        storageGauge: { read: r.read, now: () => new Date(NOW).toISOString() },
      });
      expect(asked.sort()).toEqual([atEdge, anyDue].sort());
      expect(r.asked.sort()).toEqual([atEdge, anyDue].sort());
      expect(report).toMatchObject({ platformRequestNetLeft: 2, platformRequestNetCanary: 2, storage: { read: 2, recorded: 2 } });
    });

    it('counts the window scopes due in their window that a full batch left for tomorrow', async () => {
      const [a, b, c] = [sid(), sid(), sid()];
      const { host } = gaugeHost({ scopes: [a, b, c], tried: { [a]: ago(2 * DAY), [b]: ago(DAY - 60_000), [c]: ago(DAY / 2) } });
      const r = reader();
      const report = await sweep(host, {
        drainRetries: false,
        drainPlatformRequestsFn: async () => drained,
        platformRequestsLeftToNet: () => true,
        platformRequestsCanaryWhen: () => 'window',
        storageGauge: { read: r.read, batch: 1, now: () => new Date(NOW).toISOString() },
      });
      // `a` is taken; `b` was due too and waits a day; `c` was read half a day ago, so it was not due.
      expect(report).toMatchObject({ platformRequestNetCanary: 1, platformRequestNetCanaryWindowLeft: 1 });
    });

    it('walks every scope, and says why, when the attempts cannot be read or there is no gauge to time it', async () => {
      const [a, b] = [sid(), sid()];
      const { host } = gaugeHost({ scopes: [a, b] });
      (host.admin as unknown as Record<string, unknown>).listScopeStorageAttempts = async () => {
        throw new Error('directory away');
      };
      const unread = await netPass(host, {});
      expect(unread.asked).toEqual([a, b].sort());
      expect(unread.report.platformRequestNetFellBack).toBe('attempts-unread');
      expect(unread.report.platformRequestNetLeft).toBeUndefined();
      for (const gauge of [undefined, { batch: 0 }]) {
        const none = await netPass(gaugeHost({ scopes: [a, b] }).host, gauge);
        expect(none.asked).toEqual([a, b].sort());
        expect(none.report.platformRequestNetFellBack).toBe('no-canary');
      }
    });
  });

  it('with no platform drain, reads what the executor drain reached, and nothing when neither ran', async () => {
    const [ok, failed] = [sid(), sid()];
    const a = gaugeHost({ scopes: [ok, failed] });
    const failing = gaugeHost({
      scopes: [ok, failed],
      drainDue: async (s) => {
        if (s === failed) throw new Error('DO unreachable');
      },
    });
    const r = reader();
    await sweep(failing.host, { storageGauge: { read: r.read } });
    expect(r.asked).toEqual([ok]);

    // Neither drain runs: no scope was woken, so the phase reads nothing at all.
    const idle = reader();
    const report = await sweep(a.host, { drainRetries: false, storageGauge: { read: idle.read } });
    expect(idle.asked).toEqual([]);
    expect(report.storage).toMatchObject({ reached: 0, read: 0 });
  });

  it('reads at most the batch per pass, never-tried first, then the longest since a try, and skips a recent one', async () => {
    const scopes = Array.from({ length: STORAGE_SAMPLE_BATCH + 150 }, sid);
    const fresh = scopes[0]!;
    const oldest = scopes[1]!;
    const older = scopes[2]!;
    // Every scope was tried: most two days ago, two longer ago still, one recently.
    const tried: Record<string, string> = Object.fromEntries(scopes.map((s) => [s, ago(2 * DAY)]));
    tried[fresh] = ago(DAY / 2);
    tried[oldest] = ago(30 * DAY);
    tried[older] = ago(10 * DAY);
    const neverRead = sid();
    const { host, recorded } = gaugeHost({ scopes: [...scopes, neverRead], tried });
    const r = reader();
    const report = await sweep(host, { drainPlatformRequestsFn: async () => drained, storageGauge: { read: r.read } });

    expect(r.asked).toHaveLength(STORAGE_SAMPLE_BATCH);
    expect(r.asked).not.toContain(fresh);
    // Order of reads is concurrency's; what was CHOSEN is the stalest set.
    expect(r.asked).toEqual(expect.arrayContaining([neverRead, oldest, older]));
    expect(recorded).toHaveLength(STORAGE_SAMPLE_BATCH);
    expect(report.storage).toMatchObject({
      reached: scopes.length + 1,
      due: scopes.length, // every one but the fresh, plus the never-read
      deferred: scopes.length - STORAGE_SAMPLE_BATCH,
      read: STORAGE_SAMPLE_BATCH,
    });
  });

  it('a scope tried maxAge ago is due again; one tried a moment later is not', async () => {
    const [due, notYet] = [sid(), sid()];
    const { host } = gaugeHost({ scopes: [due, notYet], tried: { [due]: ago(DAY + 1000), [notYet]: ago(DAY - 60_000) } });
    const r = reader();
    await sweep(host, { drainPlatformRequestsFn: async () => drained, storageGauge: { read: r.read } });
    expect(r.asked).toEqual([due]);
  });

  it('a batch of 0 pauses sampling but still prunes; a malformed batch refuses the pass', async () => {
    const { host, pruned } = gaugeHost({ scopes: [sid()] });
    const r = reader();
    const report = await sweep(host, { drainPlatformRequestsFn: async () => drained, storageGauge: { read: r.read, batch: 0 } });
    expect(r.asked).toEqual([]);
    expect(pruned).toEqual([STORAGE_GAUGE_PRUNE_BATCH]);
    expect(report.storage).toMatchObject({ read: 0, pruned: 0 });

    for (const bad of [-1, 1.5, Number.NaN]) {
      await expect(sweep(host, { storageGauge: { read: r.read, batch: bad } })).rejects.toThrow(/storageGauge\.batch/);
    }
    await expect(sweep(host, { storageGauge: { read: r.read, pruneBatch: 0 } })).rejects.toThrow(/pruneBatch/);
  });

  it('records a failed read and a declined one as attempts with no size; only the failure is an error', async () => {
    const [ok, broken, none] = [sid(), sid(), sid()];
    const { host, recorded } = gaugeHost({ scopes: [ok, broken, none] });
    const r = reader((s) => (s === broken ? new Error('boom') : s === none ? null : 10));
    const report = await sweep(host, { drainPlatformRequestsFn: async () => drained, storageGauge: { read: r.read } });
    const by = new Map(recorded.map((x) => [x.scopeId, x]));
    expect(by.get(ok)).toMatchObject({ bytes: 10 });
    expect(by.get(broken)).toMatchObject({ bytes: null, error: 'boom' });
    expect(by.get(none)).toMatchObject({ bytes: null });
    expect(by.get(none)).not.toHaveProperty('error');
    expect(report.storage).toMatchObject({ read: 1, failed: 1, skipped: 1, recorded: 1 });
    expect(report.errors).toEqual([{ kind: 'storage', id: broken, error: 'boom' }]);
  });

  it("records a deployment that cannot read a size as the scope's error, but keeps that standing condition out of the digest", async () => {
    const [old, broken] = [sid(), sid()];
    const { host, recorded } = gaugeHost({ scopes: [old, broken] });
    const r = reader((s) => (s === old ? new StorageReadUnsupported('cannot read a database size (501); redeploy it') : new Error('boom')));
    const report = await sweep(host, { drainPlatformRequestsFn: async () => drained, storageGauge: { read: r.read } });
    // Both are recorded as failing attempts, so /meters names them…
    expect(recorded.find((x) => x.scopeId === old)).toMatchObject({ bytes: null, error: expect.stringMatching(/501/), code: 'unsupported' });
    expect(recorded.find((x) => x.scopeId === broken)).toMatchObject({ bytes: null, error: 'boom', code: 'threw' });
    // …but only the ordinary failure reaches `errors`, which the failure digest mails.
    expect(report.errors).toEqual([{ kind: 'storage', id: broken, error: 'boom' }]);
    expect(report.storage).toMatchObject({ failed: 2, unsupported: 1 });
  });

  it('a store read that fails still records the database sample and does not replace store rows', async () => {
    const [old, broken] = [sid(), sid()];
    const { host, recorded } = gaugeHost({ scopes: [old, broken] });
    const r = reader();
    const report = await sweep(host, {
      drainPlatformRequestsFn: async () => drained,
      storageGauge: {
        read: r.read,
        readStores: async (s) => {
          if (s.id === old) throw new StorageReadUnsupported('cannot read scope store sizes (501); redeploy it');
          throw new Error('store down');
        },
      },
    });
    // Unsupported is not failing and not 0 (RFC L13): the database sample, no error, no stores.
    expect(recorded.find((x) => x.scopeId === old)).toEqual({ tenantId: T, scopeId: old, bytes: 4096, readAt: expect.any(String) });
    expect(recorded.find((x) => x.scopeId === broken)).toMatchObject({ bytes: 4096, error: 'store down' });
    expect(recorded.find((x) => x.scopeId === broken)).not.toHaveProperty('stores');
    expect(report.errors).toEqual([{ kind: 'storage', id: broken, error: 'store down' }]);
    // Each scope counts once: read + failed + skipped is the scopes tried.
    expect(report.storage).toMatchObject({ read: 1, failed: 1, skipped: 0, unsupported: 1 });
  });

  it.each([
    ['no-deployment', new ScopeVisitFailed('no-deployment', 'no deployment resolves')],
    ['script-gone', { status: 502, message: 'app unreachable during database-size: Worker not found.' }],
    ['unreachable', { status: 502, message: 'app unreachable during database-size: reset' }],
    ['timed-out', { status: 504, message: 'no answer' }],
    ['refused', { status: 404, message: 'the app does not hold it' }],
    ['refused', new ScopeNotHeld('not held')],
    ['unsupported', { status: 501, message: 'not served' }],
    ['threw', { status: 500, message: 'broke' }],
    ['threw', 'a string'],
  ])('a visit that failed is %s by what its error carries', (code, err) => {
    expect(scopeVisitFailureOf(err)).toBe(code);
  });

  it('a store read that hangs past its deadline fails that scope only, and the batch is recorded (#2212)', async () => {
    const [hung, fine] = [sid(), sid()];
    const { host, recorded } = gaugeHost({ scopes: [hung, fine] });
    const report = await sweep(host, {
      drainPlatformRequestsFn: async () => drained,
      storageGauge: {
        read: reader().read,
        readStores: (s) => (s.id === hung ? new Promise(() => undefined) : Promise.resolve([{ binding: 'GRAPH', bytes: 3 }])),
        storeReadTimeoutMs: 20,
      },
    });
    expect(recorded.find((x) => x.scopeId === hung)).toMatchObject({ bytes: 4096, error: expect.stringMatching(/longer than 20 ms/) });
    expect(recorded.find((x) => x.scopeId === hung)).not.toHaveProperty('stores');
    expect(recorded.find((x) => x.scopeId === fine)).toMatchObject({ bytes: 4096, stores: [{ binding: 'GRAPH', bytes: 3 }] });
    expect(report.storage).toMatchObject({ read: 1, failed: 1, recorded: 2 });
  }, 5_000);

  it('does not retry a scope that failed recently: it waits a day, behind nothing', async () => {
    // A batch-full of scopes that failed an hour ago, and one never tried. Without the attempt
    // record the failures would stay due and take every slot on every pass.
    const failing = Array.from({ length: STORAGE_SAMPLE_BATCH }, sid);
    const fresh = sid();
    const { host } = gaugeHost({
      scopes: [...failing, fresh],
      tried: Object.fromEntries(failing.map((s) => [s, ago(3_600_000)])),
    });
    const r = reader();
    const report = await sweep(host, { drainPlatformRequestsFn: async () => drained, storageGauge: { read: r.read } });
    expect(r.asked).toEqual([fresh]);
    expect(report.storage).toMatchObject({ due: 1, read: 1 });
  });

  it('a size that is not a non-negative integer is a failed read, not a stored one', async () => {
    const [neg, frac] = [sid(), sid()];
    const { host, recorded } = gaugeHost({ scopes: [neg, frac] });
    const r = reader((s) => (s === neg ? -1 : 1.5));
    const report = await sweep(host, { drainPlatformRequestsFn: async () => drained, storageGauge: { read: r.read } });
    expect(recorded.map((x) => x.bytes)).toEqual([null, null]);
    expect(report.storage).toMatchObject({ failed: 2, recorded: 0 });
  });

  it('also reads every non-serving scope that holds a store, which no drain reaches, and never a provisioning one', async () => {
    const [active, suspended, archiving, archived, provisioning, reaped] = [sid(), sid(), sid(), sid(), sid(), sid()];
    const { host, recorded } = gaugeHost({
      scopes: [active, suspended, archiving, archived, provisioning, reaped],
      statusOf: {
        [suspended]: 'suspended',
        [archiving]: 'archiving',
        [archived]: 'archived',
        [provisioning]: 'provisioning',
        [reaped]: 'reaped',
      },
    });
    const r = reader();
    // The drains walk active scopes only; here the platform drain reaches none of them.
    const report = await sweep(host, {
      drainRetries: false,
      drainPlatformRequestsFn: async () => ({ ...drained, unreachable: true }),
      storageGauge: { read: r.read },
    });
    expect([...r.asked].sort()).toEqual([suspended, archiving, archived].sort());
    expect(recorded.map((x) => x.scopeId).sort()).toEqual([suspended, archiving, archived].sort());
    expect(report.storage).toMatchObject({ reached: 0, resting: 3, due: 3, read: 3 });
  });

  it('never reads a scope archived straight from provisioning; archived from active, or a legacy row, still is', async () => {
    const [neverStored, wasActive, legacy] = [sid(), sid(), sid()];
    const { host } = gaugeHost({
      scopes: [neverStored, wasActive, legacy],
      statusOf: { [neverStored]: 'archived', [wasActive]: 'archived', [legacy]: 'archived' },
      archivedFrom: { [neverStored]: 'provisioning', [wasActive]: 'active' }, // legacy: null
    });
    const r = reader();
    const report = await sweep(host, { drainRetries: false, storageGauge: { read: r.read } });
    expect([...r.asked].sort()).toEqual([wasActive, legacy].sort());
    expect(report.storage).toMatchObject({ resting: 2, read: 2 });
  });

  it('reads a non-serving scope once a day, like any other, so its sample never goes stale', async () => {
    const [archived, yesterday] = [sid(), sid()];
    const { host } = gaugeHost({
      scopes: [archived, yesterday],
      statusOf: { [archived]: 'archived', [yesterday]: 'archived' },
      tried: { [archived]: ago(3 * DAY), [yesterday]: ago(DAY / 2) },
    });
    const r = reader();
    await sweep(host, { drainRetries: false, storageGauge: { read: r.read } });
    expect(r.asked).toEqual([archived]);
  });

  it('samples scope stores with the database, and a second pass the same day does not (#2212)', async () => {
    const clock = manualClock('2026-06-01T12:00:00.000Z');
    const scope = sid();
    const tried: Record<string, string> = {};
    const { host, recorded } = gaugeHost({ scopes: [scope], tried });
    const record = host.admin.recordScopeStorage!;
    host.admin.recordScopeStorage = async (actor, readings) => {
      for (const reading of readings) tried[reading.scopeId] = reading.readAt;
      return record(actor, readings);
    };
    const storesAsked: string[] = [];
    const r = reader();
    const gauge = {
      read: r.read,
      readStores: async (s: { id: string }) => {
        storesAsked.push(s.id);
        return [{ binding: 'GRAPH', bytes: 12 }];
      },
      now: () => clock.now(),
    };
    await sweep(host, { drainPlatformRequestsFn: async () => drained, storageGauge: gauge });
    expect(r.asked).toEqual([scope]);
    expect(storesAsked).toEqual([scope]);
    expect(recorded[0]?.stores).toEqual([{ binding: 'GRAPH', bytes: 12 }]);

    recorded.length = 0;
    r.asked.length = 0;
    storesAsked.length = 0;
    await sweep(host, { drainPlatformRequestsFn: async () => drained, storageGauge: gauge });
    expect(r.asked).toEqual([]);
    expect(storesAsked).toEqual([]);

    clock.advance(DAY);
    await sweep(host, { drainPlatformRequestsFn: async () => drained, storageGauge: gauge });
    expect(r.asked).toEqual([scope]);
    expect(storesAsked).toEqual([scope]);
  });

  it('samples attachment bytes with the database, for a due scope only, and a second pass the same day does not (#2501)', async () => {
    const clock = manualClock('2026-06-01T12:00:00.000Z');
    const scope = sid();
    const tried: Record<string, string> = {};
    const { host, recorded } = gaugeHost({ scopes: [scope], tried });
    const record = host.admin.recordScopeStorage!;
    host.admin.recordScopeStorage = async (actor, readings) => {
      for (const reading of readings) tried[reading.scopeId] = reading.readAt;
      return record(actor, readings);
    };
    const asked: string[] = [];
    const gauge = {
      read: reader().read,
      readAttachments: async (s: { id: string }) => (asked.push(s.id), 2_048),
      now: () => clock.now(),
    };
    await sweep(host, { drainPlatformRequestsFn: async () => drained, storageGauge: gauge });
    expect(asked).toEqual([scope]);
    expect(recorded).toEqual([{ tenantId: T, scopeId: scope, bytes: 4096, attachments: 2_048, readAt: expect.any(String) }]);

    await sweep(host, { drainPlatformRequestsFn: async () => drained, storageGauge: gauge });
    expect(asked).toEqual([scope]);
    clock.advance(DAY);
    await sweep(host, { drainPlatformRequestsFn: async () => drained, storageGauge: gauge });
    expect(asked).toEqual([scope, scope]);
  });

  it('an attachment read the deployment cannot make is neither a failure nor 0; a declined one is no reading (#2501)', async () => {
    const [old, declined] = [sid(), sid()];
    const { host, recorded } = gaugeHost({ scopes: [old, declined] });
    const report = await sweep(host, {
      drainPlatformRequestsFn: async () => drained,
      storageGauge: {
        read: reader().read,
        readAttachments: async (s) => {
          if (s.id === old) throw new StorageReadUnsupported('cannot read attachment bytes (501); redeploy it');
          return null;
        },
      },
    });
    // The database sample, no error and no attachment figure: the day's attachment sample stays as it was.
    expect(recorded.find((x) => x.scopeId === old)).toEqual({ tenantId: T, scopeId: old, bytes: 4096, readAt: expect.any(String) });
    expect(recorded.find((x) => x.scopeId === declined)).toEqual({ tenantId: T, scopeId: declined, bytes: 4096, readAt: expect.any(String) });
    expect(report.errors).toEqual([]);
    expect(report.storage).toMatchObject({ read: 2, failed: 0, unsupported: 1 });
  });

  it('each read beside the database is its own: one failing keeps the database sample and the other reading (#2501)', async () => {
    const [attachmentsDown, storesDown, bothDown, bothOld] = [sid(), sid(), sid(), sid()];
    const { host, recorded } = gaugeHost({ scopes: [attachmentsDown, storesDown, bothDown, bothOld] });
    const old = (what: string) => new StorageReadUnsupported(`cannot read ${what} (501); redeploy it`);
    const report = await sweep(host, {
      drainPlatformRequestsFn: async () => drained,
      storageGauge: {
        read: reader().read,
        readStores: async (s) => {
          if (s.id === bothOld) throw old('scope store sizes');
          if (s.id === storesDown || s.id === bothDown) throw new Error('store down');
          return [{ binding: 'GRAPH', bytes: 3 }];
        },
        readAttachments: async (s) => {
          if (s.id === bothOld) throw old('attachment bytes');
          if (s.id === attachmentsDown || s.id === bothDown) throw new Error('attachments down');
          return 7;
        },
      },
    });
    const by = new Map(recorded.map((x) => [x.scopeId, x]));
    expect(by.get(attachmentsDown)).toEqual({
      tenantId: T, scopeId: attachmentsDown, bytes: 4096, stores: [{ binding: 'GRAPH', bytes: 3 }], error: 'attachments down', code: 'threw', readAt: expect.any(String),
    });
    expect(by.get(storesDown)).toEqual({ tenantId: T, scopeId: storesDown, bytes: 4096, attachments: 7, error: 'store down', code: 'threw', readAt: expect.any(String) });
    expect(by.get(bothDown)).toEqual({ tenantId: T, scopeId: bothDown, bytes: 4096, error: 'store down; attachments down', code: 'threw', readAt: expect.any(String) });
    expect(by.get(bothOld)).toEqual({ tenantId: T, scopeId: bothOld, bytes: 4096, readAt: expect.any(String) });
    // One digest entry per failing scope, and each scope counts once; unsupported counts each read.
    expect(report.errors.map((e) => e.id).sort()).toEqual([attachmentsDown, storesDown, bothDown].sort());
    expect(report.storage).toMatchObject({ read: 1, failed: 3, unsupported: 2 });
  });

  it('attachment bytes that are not a non-negative integer, or that hang past the deadline, are a failed read (#2501)', async () => {
    const [negative, hung, fine] = [sid(), sid(), sid()];
    const { host, recorded } = gaugeHost({ scopes: [negative, hung, fine] });
    const report = await sweep(host, {
      drainPlatformRequestsFn: async () => drained,
      storageGauge: {
        read: reader().read,
        readAttachments: (s) => (s.id === negative ? Promise.resolve(-1) : s.id === hung ? new Promise(() => undefined) : Promise.resolve(0)),
        storeReadTimeoutMs: 20,
      },
    });
    expect(recorded.find((x) => x.scopeId === negative)).toMatchObject({ bytes: 4096, error: 'not a size: -1' });
    expect(recorded.find((x) => x.scopeId === negative)).not.toHaveProperty('attachments');
    expect(recorded.find((x) => x.scopeId === hung)).toMatchObject({ bytes: 4096, error: expect.stringMatching(/attachment read of .* took longer than 20 ms/) });
    // Its positive twin: a scope with no attachment holds 0 bytes of them, a reading like any other.
    expect(recorded.find((x) => x.scopeId === fine)).toMatchObject({ bytes: 4096, attachments: 0 });
    expect(recorded.find((x) => x.scopeId === fine)).not.toHaveProperty('error');
    expect(report.storage).toMatchObject({ read: 1, failed: 2, recorded: 3 });
  }, 5_000);

  it('is off when the option is unset, or the host keeps no gauge', async () => {
    const a = gaugeHost({ scopes: [sid()] });
    expect((await sweep(a.host, { drainPlatformRequestsFn: async () => drained })).storage).toBeNull();

    const b = gaugeHost({ scopes: [sid()], gauge: false });
    const r = reader();
    const report = await sweep(b.host, { drainPlatformRequestsFn: async () => drained, storageGauge: { read: r.read } });
    expect(report.storage).toBeNull();
    expect(r.asked).toEqual([]);
  });
});

describe('runPlatformSweep · storage gauge with an owner (K-69, #3540)', () => {
  it('hands over exactly the scopes it would read, reads and records none; the owner records the same reading', async () => {
    const [reached, fresh, unreached] = [sid(), sid(), sid()];
    const { host, recorded, pruned } = gaugeHost({ scopes: [reached, fresh, unreached], tried: { [fresh]: ago(DAY / 2) } });
    const r = reader();
    const handed: ScopeId[][] = [];
    const report = await sweep(host, {
      drainRetries: false,
      drainPlatformRequestsFn: async (_t, s) => (s === unreached ? { ...drained, unreachable: true } : drained),
      storageGauge: {
        read: r.read,
        owner: {
          handOver: async (scopes) => {
            handed.push(scopes.map((s) => s.id));
            return { failedTenants: [] };
          },
        },
      },
    });
    expect(handed).toEqual([[reached]]);
    expect(r.asked).toEqual([]);
    expect(recorded).toEqual([]);
    expect(report.storage).toMatchObject({ reached: 2, due: 1, read: 0, recorded: 0, handedOver: 1 });
    // The prune stays the pass's.
    expect(pruned).toHaveLength(1);

    // The alarm's reading, as the pass would have taken it.
    const scope = { id: reached, tenantId: T, status: 'active', vertical: 'todo' } as never;
    const taken = await takeScopeStorageReading(host.admin, ACTOR, { read: r.read }, scope);
    expect(taken).toMatchObject({ outcome: 'read', recorded: 1 });
    expect(recorded.map((x) => [x.scopeId, x.bytes])).toEqual([[reached, 4096]]);
    // Reaped before its alarm ran: not read, nothing recorded.
    const reaped = { id: reached, tenantId: T, status: 'reaped', vertical: 'todo' } as never;
    expect(await takeScopeStorageReading(host.admin, ACTOR, { read: r.read }, reaped)).toBeNull();
    expect(r.asked).toEqual([reached]);
  });

  it('a handoff that throws counts nothing and records nothing, so the next pass hands the scope over again', async () => {
    const s = sid();
    const { host, recorded } = gaugeHost({ scopes: [s] });
    const options = (handOver: () => Promise<{ failedTenants: readonly string[] }>) => ({
      drainRetries: false as const,
      drainPlatformRequestsFn: async () => drained,
      storageGauge: { read: reader().read, owner: { handOver } },
    });
    const lost = await sweep(host, options(async () => Promise.reject(new Error('tenant object unreachable'))));
    expect(lost.storage).toMatchObject({ due: 1, handedOver: 0 });
    expect(lost.errors.filter((e) => e.kind === 'storage')).toEqual([]);
    expect(recorded).toEqual([]);
    const again = await sweep(host, options(async () => ({ failedTenants: [] })));
    expect(again.storage).toMatchObject({ due: 1, handedOver: 1 });
  });

  it("a tenant whose owner keeps failing cannot hold the batch: its slots go to the next tenant's scopes in the same pass", async () => {
    const A = tenantId.parse('01J00000000000000000000TA1');
    const B = tenantId.parse('01J00000000000000000000TB1');
    // Never tried, so stalest first is by id: A's two scopes fill a batch of two ahead of B's.
    const [a1, a2, b1] = [sid(), sid(), sid()];
    const { host, recorded } = gaugeHost({ scopes: [a1, a2, b1], tenantOf: { [a1]: A, [a2]: A, [b1]: B } });
    const calls: ScopeId[][] = [];
    const report = await sweep(host, {
      drainRetries: false,
      drainPlatformRequestsFn: async () => drained,
      storageGauge: {
        read: reader().read,
        batch: 2,
        owner: {
          handOver: async (scopes) => {
            calls.push(scopes.map((s) => s.id));
            return { failedTenants: [...new Set(scopes.map((s) => s.tenantId).filter((t) => t === A))] };
          },
        },
      },
    });
    expect(calls).toEqual([[a1, a2], [b1]]);
    expect(report.storage).toMatchObject({ due: 3, handedOver: 1 });
    expect(recorded).toEqual([]);
  });
});

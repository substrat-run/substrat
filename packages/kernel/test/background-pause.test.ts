import { describe, expect, it, vi } from 'vitest';
import { connectionId, platformActorId, scopeId, tenantId, type TenantId } from '@substrat-run/contracts';
import { backgroundPauseReader } from '../src/background-pause.js';
import { CONNECTOR_SWEEP_ALLOWANCE_PAUSED, runConnectorSweep, runPlatformSweep } from '../src/platform-sweep.js';
import type { FetchLike } from '../src/connector-transport.js';
import type { ScopeHost, SweepRunInput } from '../src/scope-host.js';

/**
 * D-88's hard cap at the allowance (2026-12-21): the control plane's background work skips a paused
 * tenant, reads each tenant's own pause once a pass, and leaves the work due, so it runs on the first
 * pass after the pause lapses or is lifted.
 */

const ACTOR = platformActorId.parse('01JZ00000000000000000000SV');
const PAUSED = tenantId.parse('01JZ00000000000000000000PA');
const RUNNING = tenantId.parse('01JZ00000000000000000000RN');
const UNTIL = '2027-01-01T00:00:00.000Z';
const BEFORE = Date.parse('2026-12-21T10:00:00Z');
const AFTER = Date.parse('2027-01-01T00:00:01Z');
const FETCH = (() => Promise.reject(new Error('unused'))) as unknown as FetchLike;

/** A pause store over the tenants' own rows, counting each read. */
function pauses(rows: Partial<Record<TenantId, string>>) {
  const reads: TenantId[] = [];
  return {
    reads,
    backgroundPauseOf: async (_actor: unknown, t: TenantId) => {
      reads.push(t);
      return rows[t] ?? null;
    },
  };
}

describe('the connector sweep skips a paused tenant (D-88)', () => {
  it("records each of its connections skipped, reads its pause once, and sweeps them once it lapses", async () => {
    const [a, b, c] = ['01K00000000000000000000001', '01K00000000000000000000002', '01K00000000000000000000003'].map((id) => connectionId.parse(id));
    const store = pauses({ [PAUSED]: UNTIL });
    const host = {
      admin: {
        ...store,
        listConnections: async () => [
          { id: a, provider: 'acme', tenantId: PAUSED, vertical: 'v', revokedAt: null },
          { id: b, provider: 'acme', tenantId: PAUSED, vertical: 'v', revokedAt: null },
          { id: c, provider: 'acme', tenantId: RUNNING, vertical: 'v', revokedAt: null },
        ],
        listSweepRuns: async () => [],
      },
    } as unknown as ScopeHost;
    const pass = async (now: number) => {
      const swept: string[] = [];
      const recorded: SweepRunInput[] = [];
      const log = vi.spyOn(console, 'log').mockImplementation(() => undefined);
      try {
        const report = await runConnectorSweep(host, {
          actor: ACTOR, fetch: FETCH, clock: () => now, concurrency: 1,
          sweepers: { acme: async (_h, id) => { swept.push(id); } },
          recordSweepRun: async (e) => void recorded.push(e),
        });
        return { swept, recorded, report, logged: log.mock.calls.map(([l]) => String(l)).filter((l) => l.includes('background-pause.skipped')) };
      } finally {
        log.mockRestore();
      }
    };
    const paused = await pass(BEFORE);
    expect(paused.swept).toEqual([c]);
    expect(paused.report).toMatchObject({ connectionsSwept: 1, connectionsSkipped: 2, connectionsPaused: 0 });
    expect(paused.recorded.filter((r) => r.tenantId === PAUSED).map((r) => [r.unit, r.outcome, r.error]))
      .toEqual([[a, 'skipped', CONNECTOR_SWEEP_ALLOWANCE_PAUSED], [b, 'skipped', CONNECTOR_SWEEP_ALLOWANCE_PAUSED]]);
    expect(store.reads.sort()).toEqual([PAUSED, RUNNING].sort());
    expect(paused.logged.map((l) => JSON.parse(l))).toEqual([{ event: 'background-pause.skipped', tenantId: PAUSED, pausedUntil: UNTIL, work: 'connector-sweep' }]);
    expect((await pass(AFTER)).swept).toEqual([a, b, c]);
  });
});

describe("the scheduled pass skips a paused tenant's scopes (D-88)", () => {
  it('runs nothing on them and leaves their schedules due for the pass after the pause', async () => {
    const [ps, rs] = [scopeId.parse('01JZ000000000000000000SC01'), scopeId.parse('01JZ000000000000000000SC02')];
    const rows: Partial<Record<TenantId, string>> = { [PAUSED]: '2999-01-01T00:00:00.000Z' };
    const ran: string[] = [];
    const host = {
      admin: {
        backgroundPauseOf: async (_a: unknown, t: TenantId) => rows[t] ?? null,
        listScopes: async () => [
          { id: ps, tenantId: PAUSED, status: 'active', forkedFrom: null },
          { id: rs, tenantId: RUNNING, status: 'active', forkedFrom: null },
        ],
        listConnections: async () => [],
      },
      drainDue: async () => ({ attempted: 0, delivered: 0, retrying: 0, deadLettered: 0 }),
      registeredSchedules: () => [{ moduleId: '@test/sched', schedules: [{ operation: 'sched/tick' }] }],
      runDueSchedules: async (_m: string, _t: TenantId, s: string) => {
        ran.push(s);
        return { fired: 1, skipped: 0, failed: 0, errors: [] };
      },
    } as unknown as ScopeHost;
    const pass = () => runPlatformSweep(host, { actor: ACTOR, fetch: FETCH, sweepers: {}, drainRetries: false, gcSnapshots: false, reconcileMigrations: false });
    const log = vi.spyOn(console, 'log').mockImplementation(() => undefined);
    try {
      expect((await pass()).schedules).toEqual({ scopes: 1, fired: 1, skipped: 0, failed: 0, paused: 1 });
      expect(ran).toEqual([rs]);
      delete rows[PAUSED];
      expect((await pass()).schedules).toEqual({ scopes: 2, fired: 2, skipped: 0, failed: 0 });
      expect(ran).toEqual([rs, ps, rs]);
    } finally {
      log.mockRestore();
    }
  });
});

describe('backgroundPauseReader (D-88)', () => {
  it('pauses nobody on a read that fails or on a host without the pause', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    try {
      const failing = backgroundPauseReader({ backgroundPauseOf: async () => { throw new Error('directory down'); } }, ACTOR, 'schedules');
      expect(await failing(PAUSED)).toBeNull();
      expect(JSON.parse(String(warn.mock.calls[0]![0]))).toMatchObject({ event: 'background-pause.read-failed', tenantId: PAUSED, work: 'schedules' });
      expect(await backgroundPauseReader({}, ACTOR, 'schedules')(PAUSED)).toBeNull();
    } finally {
      warn.mockRestore();
    }
  });
});

describe("a team held at the serving ceiling waits as a paused one does (D-88, #4280)", () => {
  // The hold sits on the tenant's own row beside the pause; the host's one read answers the later of
  // the two (`backgroundHoldOf`), so a held team costs no read more than a paused one.
  const HELD = tenantId.parse('01JZ00000000000000000000HD');

  it("skips a held tenant's scopes and connections, one read each, and runs them on the pass after the hold", async () => {
    const [hs, rs] = [scopeId.parse('01JZ000000000000000000SC03'), scopeId.parse('01JZ000000000000000000SC04')];
    const [hc, rc] = ['01K00000000000000000000004', '01K00000000000000000000005'].map((id) => connectionId.parse(id));
    const holds: Partial<Record<TenantId, string>> = { [HELD]: UNTIL };
    const reads: TenantId[] = [];
    const ran: string[] = [];
    const swept: string[] = [];
    const host = {
      admin: {
        backgroundHoldOf: async (_a: unknown, t: TenantId) => (reads.push(t), holds[t] ?? null),
        backgroundPauseOf: async () => { throw new Error('the hold read answers for the pause'); },
        listScopes: async () => [
          { id: hs, tenantId: HELD, status: 'active', forkedFrom: null },
          { id: rs, tenantId: RUNNING, status: 'active', forkedFrom: null },
        ],
        listConnections: async () => [
          { id: hc, provider: 'acme', tenantId: HELD, vertical: 'v', revokedAt: null },
          { id: rc, provider: 'acme', tenantId: RUNNING, vertical: 'v', revokedAt: null },
        ],
        listSweepRuns: async () => [],
      },
      drainDue: async () => ({ attempted: 0, delivered: 0, retrying: 0, deadLettered: 0 }),
      registeredSchedules: () => [{ moduleId: '@test/sched', schedules: [{ operation: 'sched/tick' }] }],
      runDueSchedules: async (_m: string, _t: TenantId, s: string) => (ran.push(s), { fired: 1, skipped: 0, failed: 0, errors: [] }),
    } as unknown as ScopeHost;
    const log = vi.spyOn(console, 'log').mockImplementation(() => undefined);
    // The platform pass's schedules phase judges the hold against the wall clock (it takes no clock), so the wall clock reads
    // BEFORE here: the hold's lapse at the month's turn is the test's fixed UNTIL, never the real date.
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(BEFORE);
    try {
      const sweep = (now: number) => runConnectorSweep(host, {
        actor: ACTOR, fetch: FETCH, clock: () => now, concurrency: 1, sweepers: { acme: async (_h, id) => { swept.push(id); } }, recordSweepRun: async () => undefined,
      });
      const schedules = () => runPlatformSweep(host, { actor: ACTOR, fetch: FETCH, sweepers: {}, drainRetries: false, gcSnapshots: false, reconcileMigrations: false });
      expect((await schedules()).schedules).toMatchObject({ scopes: 1, paused: 1 });
      expect(ran).toEqual([rs]);
      await sweep(BEFORE);
      expect(swept).toEqual([rc]);
      // Once a reader: the platform pass's schedules and its own connector sweep, then the sweep alone.
      expect(reads.filter((t) => t === HELD)).toHaveLength(3);
      // The hold lapses at the month's turn: the next sweep reaches the held connection. Cleared, the next pass runs its scope.
      await sweep(AFTER);
      expect(swept).toEqual([rc, hc, rc]);
      delete holds[HELD];
      expect((await schedules()).schedules).toEqual({ scopes: 2, fired: 2, skipped: 0, failed: 0 });
    } finally {
      vi.useRealTimers();
      log.mockRestore();
    }
  });

  it('with no hold and no pause, reads the one row and changes nothing', async () => {
    const reader = backgroundPauseReader({ backgroundHoldOf: async () => null, backgroundPauseOf: async () => UNTIL }, ACTOR, 'schedules');
    expect(await reader(RUNNING)).toBeNull();
  });
});

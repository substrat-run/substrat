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
          recordSweepRun: (e) => void recorded.push(e),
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

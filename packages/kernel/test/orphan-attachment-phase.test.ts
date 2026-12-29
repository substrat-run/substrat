import { describe, it, expect, vi } from 'vitest';
import { platformActorId, scopeId, tenantId } from '@substrat-run/contracts';
import type { AdminLogEntry, OrphanSweepAudit, Scope, ScopeId, TenantId } from '@substrat-run/contracts';
import { runPlatformSweep, ORPHAN_ATTACHMENT_PASS_EVERY_MS, ORPHAN_ATTACHMENT_SWEEP_BATCH, ORPHAN_ATTACHMENT_SWEEP_EVERY_MS, ORPHAN_SWEEP_DRY_RUN_WINDOW_MS } from '../src/platform-sweep.js';
import type { OrphanAttachmentOutcome, OrphanAttachmentSweepOptions, PlatformSweepOptions } from '../src/platform-sweep.js';
import type { OrphanSweepReport } from '../src/attachment-sweep.js';
import type { FetchLike } from '../src/connector-transport.js';
import type { ScopeHost } from '../src/scope-host.js';

/**
 * The orphan-attachment phase (#2314), with fakes: which scopes it visits, what it asks of each,
 * what it counts, and when it writes the admin-log row a later delete needs. The reach itself (the
 * directory checks, the serving script) is held in control-plane-api; the pass in the kernel suite.
 */

const ACTOR = platformActorId.parse('01JZ00000000000000000000SW');
const FETCH = (() => Promise.reject(new Error('unused'))) as unknown as FetchLike;
const T = tenantId.parse('01J00000000000000000000T01');
const NOW = '2026-10-17T12:00:00.000Z';
const DAY = 86_400_000;

const sid = (n: number) => scopeId.parse('01J' + String(n).padStart(23, '0'));

interface FakeScope {
  id: ScopeId;
  tenantId: TenantId;
  status?: string;
  forkedFrom?: string | null;
  kind?: string;
}

function fakeHost(scopes: FakeScope[], log: AdminLogEntry[] = []) {
  let n = 0;
  const admin = {
    listScopes: async (_a: unknown, filter?: { status?: string | string[] }) => {
      const wanted = filter?.status === undefined ? null : ([] as string[]).concat(filter.status);
      return scopes
        .map((s) => ({ forkedFrom: null, kind: 'primary', status: 'active', ...s }))
        .filter((s) => wanted === null || wanted.includes(s.status));
    },
    listConnections: async () => [],
    auditLog: async (_a: unknown, f: { tenantId?: string; scopeId?: string; action?: string; since?: string }) =>
      log.filter(
        (r) =>
          (f.tenantId === undefined || r.tenantId === f.tenantId) &&
          (f.scopeId === undefined || r.scopeId === f.scopeId) &&
          (f.action === undefined || r.action === f.action) &&
          (f.since === undefined || r.at >= f.since),
      ),
    recordOrphanSweep: async (actor: string, entry: OrphanSweepAudit) => {
      const { tenantId: t, scopeId: s, ...after } = entry;
      log.push({ id: `row-${++n}`, actor, action: 'sweepOrphanAttachments', tenantId: t, scopeId: s, before: null, after, at: NOW } as unknown as AdminLogEntry);
    },
  };
  return { host: { admin } as unknown as ScopeHost, log };
}

const report = (over: Partial<OrphanSweepReport> = {}): OrphanSweepReport => ({
  listed: 0, candidates: 0, orphans: 0, deleted: 0, keys: [], dryRun: true, ...over,
});

/** Only the phase under test: every other phase is off or finds nothing. `everyMs: 0`, so each pass visits. */
function opts(phase: Partial<OrphanAttachmentSweepOptions> & Pick<OrphanAttachmentSweepOptions, 'sweepScopeFn'>): PlatformSweepOptions {
  return {
    actor: ACTOR,
    fetch: FETCH,
    sweepers: {},
    drainRetries: false,
    gcSnapshots: false,
    reconcileMigrations: false,
    runSchedules: false,
    orphanAttachments: { mode: 'dry-run', now: () => NOW, everyMs: 0, ...phase },
  };
}

describe('runPlatformSweep · orphan attachments (#2314)', () => {
  it('is off by default: no option, no call and a null report', async () => {
    const { host } = fakeHost([{ id: sid(1), tenantId: T }]);
    const r = await runPlatformSweep(host, { actor: ACTOR, fetch: FETCH, sweepers: {}, drainRetries: false, gcSnapshots: false, reconcileMigrations: false, runSchedules: false });
    expect(r.orphanAttachments).toBeNull();
  });

  it('visits active primary scopes only, and asks each for a dry run in dry-run mode', async () => {
    const live = sid(1);
    const { host } = fakeHost([
      { id: live, tenantId: T },
      { id: sid(2), tenantId: T, forkedFrom: sid(1) },
      { id: sid(3), tenantId: T, kind: 'preview' },
      { id: sid(4), tenantId: T, status: 'archived' },
    ]);
    const calls: [string, boolean][] = [];
    const r = await runPlatformSweep(host, opts({
      sweepScopeFn: async (_t, s, o) => (calls.push([s, o.dryRun]), { swept: report() }),
    }));
    expect(calls).toEqual([[live, true]]);
    expect(r.orphanAttachments).toMatchObject({ mode: 'dry-run', eligible: 1, visited: 1, deferred: 0, dryRuns: 1, deletes: 0 });
  });

  it('writes the admin-log row when a pass found orphans, and none when it found nothing', async () => {
    const found = sid(1);
    const clean = sid(2);
    const { host, log } = fakeHost([{ id: found, tenantId: T }, { id: clean, tenantId: T }]);
    const keys = [`scope/${found}/att/01H00000000000000000000001`];
    const r = await runPlatformSweep(host, opts({
      sweepScopeFn: async (_t, s) => ({ swept: s === found ? report({ listed: 3, candidates: 2, orphans: 1, keys }) : report({ listed: 4 }) }),
    }));
    expect(log).toHaveLength(1);
    expect(log[0]).toMatchObject({ action: 'sweepOrphanAttachments', tenantId: T, scopeId: found, actor: ACTOR, after: { dryRun: true, listed: 3, candidates: 2, orphans: 1, deleted: 0, keys } });
    expect(r.orphanAttachments).toMatchObject({ orphans: 1, deleted: 0 });
  });

  describe('delete mode needs a recent dry-run row for the scope', () => {
    const S = sid(7);
    const dryRow = (at: string, dryRun = true) =>
      ({ id: `old-${at}`, actor: ACTOR, action: 'sweepOrphanAttachments', tenantId: T, scopeId: S, before: null, after: { dryRun, orphans: 1 }, at }) as unknown as AdminLogEntry;

    it('gives a scope with no dry-run row a dry run, whose row then licenses the next pass to delete', async () => {
      const { host, log } = fakeHost([{ id: S, tenantId: T }]);
      const asked: boolean[] = [];
      const fn = async (_t: TenantId, _s: ScopeId, o: { dryRun: boolean }): Promise<OrphanAttachmentOutcome> => {
        asked.push(o.dryRun);
        return { swept: report({ dryRun: o.dryRun, orphans: 2, deleted: o.dryRun ? 0 : 2, keys: ['k1', 'k2'] }) };
      };
      const first = await runPlatformSweep(host, opts({ mode: 'delete', sweepScopeFn: fn }));
      expect(first.orphanAttachments).toMatchObject({ mode: 'delete', awaitingDryRun: 1, dryRuns: 1, deletes: 0, deleted: 0 });
      const second = await runPlatformSweep(host, opts({ mode: 'delete', sweepScopeFn: fn }));
      expect(asked).toEqual([true, false]);
      expect(second.orphanAttachments).toMatchObject({ awaitingDryRun: 0, dryRuns: 0, deletes: 1, deleted: 2 });
      expect(log.map((r) => (r.after as { dryRun: boolean }).dryRun)).toEqual([true, false]);
    });

    it('a dry-run row older than the window does not license a delete, and one inside it does', async () => {
      const just = new Date(Date.parse(NOW) - ORPHAN_SWEEP_DRY_RUN_WINDOW_MS + 1000).toISOString();
      const stale = new Date(Date.parse(NOW) - ORPHAN_SWEEP_DRY_RUN_WINDOW_MS - 1000).toISOString();
      for (const [at, expected] of [[stale, true], [just, false]] as const) {
        const { host } = fakeHost([{ id: S, tenantId: T }], [dryRow(at)]);
        const asked: boolean[] = [];
        await runPlatformSweep(host, opts({ mode: 'delete', sweepScopeFn: async (_t, _s, o) => (asked.push(o.dryRun), { swept: report({ dryRun: o.dryRun }) }) }));
        expect(asked).toEqual([expected]);
      }
    });

    it("a delete row is not a dry run, and another scope's dry run licenses nothing here", async () => {
      const recent = new Date(Date.parse(NOW) - DAY).toISOString();
      const other = { ...(dryRow(recent) as unknown as Record<string, unknown>), id: 'other', scopeId: sid(8) } as unknown as AdminLogEntry;
      const { host } = fakeHost([{ id: S, tenantId: T }], [dryRow(recent, false), other]);
      const asked: boolean[] = [];
      await runPlatformSweep(host, opts({ mode: 'delete', sweepScopeFn: async (_t, _s, o) => (asked.push(o.dryRun), { swept: report() }) }));
      expect(asked).toEqual([true]);
    });

    it("a scope whose own storage holds no licence (#2350) is dry-run in the same visit, counted as awaiting one", async () => {
      const { host, log } = fakeHost([{ id: S, tenantId: T }], [dryRow(new Date(Date.parse(NOW) - DAY).toISOString())]);
      const asked: boolean[] = [];
      const r = await runPlatformSweep(host, opts({
        mode: 'delete',
        sweepScopeFn: async (_t, _s, o) => {
          asked.push(o.dryRun);
          return o.dryRun ? { swept: report({ orphans: 1, keys: ['k1'] }) } : { unlicensed: 'no dry run here' };
        },
      }));
      expect(asked).toEqual([false, true]);
      expect(r.errors).toEqual([]);
      expect(r.orphanAttachments).toMatchObject({ awaitingDryRun: 1, dryRuns: 1, deletes: 0, refused: { count: 0 } });
      // The dry run writes its admin-log row, the operator's record of what the scope now licenses.
      expect((log[log.length - 1]!.after as { dryRun: boolean }).dryRun).toBe(true);
    });

    it("a pass whose consume failed after its deletes is counted, and its row still names the keys (#2350)", async () => {
      const { host, log } = fakeHost([{ id: S, tenantId: T }], [dryRow(new Date(Date.parse(NOW) - DAY).toISOString())]);
      const r = await runPlatformSweep(host, opts({
        mode: 'delete',
        sweepScopeFn: async () => ({ swept: report({ dryRun: false, orphans: 1, deleted: 1, keys: ['k1'], consumeFailed: true }) }),
      }));
      expect(r.errors).toEqual([]);
      expect(r.orphanAttachments).toMatchObject({ deletes: 1, deleted: 1, consumeFailed: 1 });
      expect(log[log.length - 1]!.after).toMatchObject({ dryRun: false, deleted: 1, keys: ['k1'] });
    });

    it('an unlicensed answer to a dry run, or a second one, is a refusal and never a loop', async () => {
      const { host } = fakeHost([{ id: S, tenantId: T }], [dryRow(new Date(Date.parse(NOW) - DAY).toISOString())]);
      const asked: boolean[] = [];
      const r = await runPlatformSweep(host, opts({
        mode: 'delete',
        sweepScopeFn: async (_t, _s, o) => (asked.push(o.dryRun), { unlicensed: 'no dry run here' }),
      }));
      expect(asked).toEqual([false, true]);
      expect(r.orphanAttachments).toMatchObject({ awaitingDryRun: 1, refused: { count: 1, scopeIds: [S] } });
    });

    it('dry-run mode never asks for a delete, whatever the log holds', async () => {
      const { host } = fakeHost([{ id: S, tenantId: T }], [dryRow(new Date(Date.parse(NOW) - DAY).toISOString())]);
      const asked: boolean[] = [];
      await runPlatformSweep(host, opts({ mode: 'dry-run', sweepScopeFn: async (_t, _s, o) => (asked.push(o.dryRun), { swept: report() }) }));
      expect(asked).toEqual([true]);
    });
  });

  it('counts refusals, old deployments and missing stores apart, and none of them is an error', async () => {
    const [a, b, c, d] = [sid(1), sid(2), sid(3), sid(4)];
    const { host } = fakeHost([a, b, c, d].map((id) => ({ id, tenantId: T })));
    const outcomes = new Map<string, OrphanAttachmentOutcome>([
      [a, { refused: 'copy pending' }],
      [b, { unsupported: 'redeploy' }],
      [c, { swept: report({ bucket: 'none' }) }],
      [d, { swept: report({ listed: 0 }) }],
    ]);
    const r = await runPlatformSweep(host, opts({ sweepScopeFn: async (_t, s) => outcomes.get(s)! }));
    expect(r.errors).toEqual([]);
    expect(r.orphanAttachments).toMatchObject({
      refused: { count: 1, scopeIds: [a] },
      unsupported: { count: 1, scopeIds: [b] },
      noStore: { count: 1, scopeIds: [c] },
      dryRuns: 2,
    });
  });

  it('a refusal (a promote mid-pass answering a version that is not the one routed to) writes no licence row', async () => {
    const s = sid(1);
    const { host, log } = fakeHost([{ id: s, tenantId: T }]);
    const r = await runPlatformSweep(host, opts({ sweepScopeFn: async () => ({ refused: 'refused: this script runs version B, not A' }) }));
    expect(r.errors).toEqual([]);
    expect(r.orphanAttachments).toMatchObject({ refused: { count: 1, scopeIds: [s] }, dryRuns: 0 });
    expect(log).toEqual([]);
  });

  it('a throw is an attachment-sweep error, and the rest of the window carries on', async () => {
    const [a, b] = [sid(1), sid(2)];
    const { host } = fakeHost([{ id: a, tenantId: T }, { id: b, tenantId: T }]);
    const r = await runPlatformSweep(host, opts({
      sweepScopeFn: async (_t, s) => {
        if (s === a) throw new Error('transport');
        return { swept: report({ orphans: 1, keys: ['k'] }) };
      },
    }));
    expect(r.errors).toEqual([{ kind: 'attachment-sweep', id: a, error: 'transport' }]);
    expect(r.orphanAttachments).toMatchObject({ dryRuns: 1, orphans: 1 });
  });

  it('a row that cannot be written after a real delete leaves the deleted keys in the log, and an error', async () => {
    const s = sid(1);
    const { host } = fakeHost([{ id: s, tenantId: T }]);
    (host.admin as unknown as { recordOrphanSweep: () => Promise<void> }).recordOrphanSweep = async () => {
      throw new Error('plane down');
    };
    const keys = [`scope/${s}/att/01H00000000000000000000001`, `scope/${s}/att/01H00000000000000000000002`];
    const logged = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    try {
      const r = await runPlatformSweep(host, opts({ sweepScopeFn: async () => ({ swept: report({ dryRun: false, orphans: 2, deleted: 2, keys }) }) }));
      expect(r.errors).toEqual([{ kind: 'attachment-sweep', id: s, error: expect.stringMatching(/plane down.*2 object\(s\) were deleted/) }]);
      expect(logged).toHaveBeenCalledTimes(1);
      const line = String(logged.mock.calls[0]![0]);
      for (const key of keys) expect(line).toContain(key);
      expect(line).toContain(s);
      // A dry run deleted nothing: the error, and no line.
      logged.mockClear();
      await runPlatformSweep(host, opts({ sweepScopeFn: async () => ({ swept: report({ orphans: 2, keys }) }) }));
      expect(logged).not.toHaveBeenCalled();
    } finally {
      logged.mockRestore();
    }
  });

  it("reports the deployment's word on what it did, not the mode it was asked for", async () => {
    const { host, log } = fakeHost([{ id: sid(1), tenantId: T }]);
    const r = await runPlatformSweep(host, opts({ sweepScopeFn: async () => ({ swept: report({ dryRun: false, deleted: 1, keys: ['k'] }) }) }));
    expect(r.orphanAttachments).toMatchObject({ dryRuns: 0, deletes: 1, deleted: 1 });
    // The row too: its `dryRun` is the licence for later deletes, so a deployment that deleted when it
    // was asked for a dry run must never write a row that reads as one.
    expect(log.map((row) => (row.after as { dryRun: boolean }).dryRun)).toEqual([false]);
  });

  it('a fenced pass is counted', async () => {
    const { host } = fakeHost([{ id: sid(1), tenantId: T }]);
    const r = await runPlatformSweep(host, opts({ sweepScopeFn: async () => ({ swept: report({ fencedUntil: NOW }) }) }));
    expect(r.orphanAttachments?.fenced).toBe(1);
  });

  describe('the window', () => {
    const ids = [1, 2, 3, 4, 5, 6, 7].map(sid);
    const scopes = ids.map((id) => ({ id, tenantId: T }));

    /** The scopes each of `count` passes visits, a slot apart from `from` on. */
    async function passes(fleet: FakeScope[], from: number, count: number, over: Partial<OrphanAttachmentSweepOptions> = {}) {
      const slot = over.passEveryMs ?? ORPHAN_ATTACHMENT_PASS_EVERY_MS;
      const { host } = fakeHost(fleet);
      const visits: { at: number; ids: string[] }[] = [];
      for (let n = 0; n < count; n++) {
        const at = from + n * slot;
        const ids: string[] = [];
        await runPlatformSweep(host, opts({ now: () => new Date(at).toISOString(), sweepScopeFn: async (_t, s) => (ids.push(s), { swept: report() }), ...over }));
        visits.push({ at, ids: ids.sort() });
      }
      return visits;
    }
    /** The times each scope was visited at. */
    const timesOf = (visits: { at: number; ids: string[] }[]) => {
      const times = new Map<string, number[]>();
      for (const v of visits) for (const id of v.ids) times.set(id, [...(times.get(id) ?? []), v.at]);
      return times;
    };
    const START = Date.parse(NOW);

    it('visits each scope once a day by default, on whichever pass its slot falls', async () => {
      expect([ORPHAN_ATTACHMENT_SWEEP_EVERY_MS, ORPHAN_ATTACHMENT_PASS_EVERY_MS]).toEqual([DAY, 900_000]);
      // Three rounds of 97 quarter hours.
      const times = timesOf(await passes(scopes, START, 3 * 97, { everyMs: undefined }));
      expect([...times.keys()].sort()).toEqual([...ids].sort());
      for (const at of times.values()) expect(at.slice(1).map((t, i) => t - at[i]!)).toEqual([DAY + 900_000, DAY + 900_000]);
    });

    it('keeps two visits an interval apart when scopes join and leave between them', async () => {
      const over = { everyMs: 4_000, passEveryMs: 1_000, batch: 3 };
      const first = await passes(scopes, START, 5, over);
      const later = await passes([...scopes.slice(3), { id: sid(10), tenantId: T }], START + 5_000, 15, over);
      const times = timesOf([...first, ...later]);
      expect(Math.min(...[...times.values()].flatMap((at) => at.slice(1).map((t, i) => t - at[i]!)))).toBeGreaterThanOrEqual(4_000);
    });

    it('a slot holding more than `batch` takes the next ones each round, wrapping in id order', async () => {
      const [round] = await passes([...scopes].reverse(), 0, 1, { batch: 3 });
      expect(round!.ids).toEqual([ids[0], ids[1], ids[2]]);
      const next = await passes(scopes, ORPHAN_ATTACHMENT_PASS_EVERY_MS, 2, { batch: 3 });
      expect(next.map((v) => v.ids)).toEqual([[ids[3], ids[4], ids[5]], [ids[0], ids[1], ids[6]]]);
    });

    it('gets round some 50 scopes a slot, as 5,000 are at the defaults, in three rounds and never past `batch` in a pass', async () => {
      const fleet = Array.from({ length: 1_000 }, (_, i) => ({ id: sid(i + 1), tenantId: T }));
      const visits = await passes(fleet, START, 3 * 20, { everyMs: 19 * ORPHAN_ATTACHMENT_PASS_EVERY_MS });
      expect(timesOf(visits).size).toBe(1_000);
      expect(Math.max(...visits.map((v) => v.ids.length))).toBe(ORPHAN_ATTACHMENT_SWEEP_BATCH);
    });

    it('`0` pauses: nothing is visited, and every scope is deferred', async () => {
      const { host } = fakeHost(scopes);
      let called = 0;
      const r = await runPlatformSweep(host, opts({ batch: 0, sweepScopeFn: async () => (called++, { swept: report() }) }));
      expect(called).toBe(0);
      expect(r.orphanAttachments).toMatchObject({ visited: 0, deferred: 7 });
    });
  });

  it('K-69: with an owner, hands the window to it and visits nothing; an unreachable tenant\'s scopes are errors', async () => {
    const T2 = tenantId.parse('01J00000000000000000000T02');
    const { host, log } = fakeHost([{ id: sid(1), tenantId: T }, { id: sid(2), tenantId: T2 }, { id: sid(3), tenantId: T }]);
    let called = 0;
    const handed: Scope[][] = [];
    const r = await runPlatformSweep(host, opts({
      batch: 3,
      sweepScopeFn: async () => (called++, { swept: report() }),
      owner: { handOver: async (scopes) => (handed.push([...scopes]), { failedTenants: [T2] }) },
    }));
    expect(called).toBe(0);
    expect(log).toEqual([]);
    expect(handed.map((w) => w.map((s) => s.id).sort())).toEqual([[sid(1), sid(2), sid(3)]]);
    expect(r.orphanAttachments).toMatchObject({ eligible: 3, visited: 3, handedOver: 2, dryRuns: 0 });
    expect(r.errors).toEqual([{ kind: 'attachment-sweep', id: sid(2), error: expect.stringMatching(/alarm could not be armed/), own: true }]);
  });

  it('refuses a garbled batch or mode before any phase runs', async () => {
    const { host } = fakeHost([{ id: sid(1), tenantId: T }]);
    const fn = async () => ({ swept: report() });
    await expect(runPlatformSweep(host, opts({ batch: 1.5, sweepScopeFn: fn }))).rejects.toThrow(/orphanAttachments.batch/);
    await expect(runPlatformSweep(host, opts({ everyMs: -1, sweepScopeFn: fn }))).rejects.toThrow(/orphanAttachments.everyMs/);
    await expect(runPlatformSweep(host, opts({ passEveryMs: 0, sweepScopeFn: fn }))).rejects.toThrow(/orphanAttachments.passEveryMs/);
    await expect(runPlatformSweep(host, opts({ mode: 'yes' as never, sweepScopeFn: fn }))).rejects.toThrow(/orphanAttachments.mode/);
  });
});

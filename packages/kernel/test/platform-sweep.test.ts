import { describe, it, expect, vi } from 'vitest';
import { platformActorId, connectionId, importsOfManifestJson, instant, scopeId, substratError, tenantId } from '@substrat-run/contracts';
import type { MigrationFailure, MigrationStraggler, Scope, Tenant } from '@substrat-run/contracts';
import {
  installReconciled,
  boundEverOf,
  boundShapesColumn,
  boundShapesOfColumn,
  provisionedVersionsParams,
  strandJudgmentsOf,
  installsReconciledNote,
  installsReconciledOf,
  type InstallsReconciled,
} from '../src/install-receipts.js';
import { UNDRAINED_SCAN_FACTOR } from '../src/outbox-event.js';
import { outboxPruneDue, outboxPruneHour } from '../src/outbox-prune.js';
import { isPrimaryScope, runningVersionOf } from '../src/scope-identity.js';
import { SHIPPED_ACCESS_IDS_MAX } from '../src/scope-host.js';
import { exportBreakRefusal, exportBreaksOf, isExportBreakRefusal, isExportBreakUnjudged } from '../src/export-break.js';
import {
  PROVISION_RECONCILE_BATCH,
  PROVISION_RECONCILE_REPORTED_IDS,
  registryImportCandidates,
  ScopeNotHeld,
  runCrossVerticalFrom,
  runPlatformSweep,
  startPlatformSweeper,
} from '../src/platform-sweep.js';
import type { ConnectorSweeper, CrossVerticalReach, PlatformRequestDrain, PlatformSweepOptions } from '../src/platform-sweep.js';
import type { FetchLike } from '../src/connector-transport.js';
import type { MigrateScopeOutcome, ScheduleRunReport, ScopeHost, SweepRunInput } from '../src/scope-host.js';

/**
 * The orchestration, with fakes — that the pass enumerates, drains, dispatches by
 * provider, isolates failures, and bounds concurrency. The REAL chain (a sweep
 * that actually completes a signature) is proven end-to-end against the SQLite
 * adapter in the connector package; here we hold the driver itself to its
 * contract without a provider or a database in the way.
 */

const ACTOR = platformActorId.parse('01JZ00000000000000000000SV');
const FETCH = (() => Promise.reject(new Error('fetch is not used by these fakes'))) as unknown as FetchLike;

// ULID-shaped ids from a counter — digits are all valid Crockford base32, so no
// risk of the I/L/O/U the alphabet excludes. Unique and deterministic.
let idCounter = 0;
const genId = () => '01J' + String(++idCounter).padStart(23, '0');
const sid = () => scopeId.parse(genId());
const cid = () => connectionId.parse(genId());
const T = tenantId.parse(genId());

/** A ScopeHost with only the three methods the driver touches; the rest throws if reached. */
function fakeHost(opts: {
  scopes?: { id: ReturnType<typeof sid>; tenantId: typeof T; vertical?: string }[];
  connections?: { id: ReturnType<typeof cid>; provider: string; revokedAt: string | null }[];
  drainDue?: ScopeHost['drainDue'];
  sweepRuns?: (outcome?: 'ok' | 'failed' | 'skipped') => Promise<{ at: string; outcome: 'ok' | 'failed' | 'skipped' }[]>;
}): ScopeHost {
  const admin = {
    listScopes: async () => (opts.scopes ?? []).map((s) => ({ ...s, status: 'active' })),
    listConnections: async () => opts.connections ?? [],
    listSweepRuns: async (_actor: unknown, filter: { outcome?: 'ok' | 'failed' | 'skipped' }) => opts.sweepRuns?.(filter.outcome) ?? [],
  };
  return {
    admin,
    drainDue:
      opts.drainDue ??
      (async () => ({ attempted: 0, delivered: 0, retrying: 0, deadLettered: 0 })),
  } as unknown as ScopeHost;
}

/**
 * The #1172 phase, with fakes.
 *
 * A vertical's `onProvision` runs once per scope, at install — so a scope serving code
 * whose provision hook never ran against it is missing whatever that hook mints, and no
 * other path delivers it. The phase compares the two versions and re-runs the provision;
 * these hold it to the four things that make it a backstop rather than a nuisance: it
 * acts only on scopes that are behind, it records a receipt, a failure stays unmarked so
 * the next pass retries, and it leaves forks alone.
 */
/** The #1172 report with the #1653 fields at their quiet defaults, unless given. */
function tally(r: {
  behind: number;
  reconciled: number;
  failed: number;
  deferred?: number;
  unsupported?: { count: number; scopeIds: string[] };
}) {
  return { deferred: 0, unsupported: { count: 0, scopeIds: [] }, ...r };
}


/**
 * K-69 (#3540): `host` with a storage gauge that tried every scope a moment ago, so none is due for the intent
 * drain net's daily canary and the filter leaves what it names.
 */
function withFreshGauge(host: ScopeHost) {
  const admin = host.admin as unknown as Record<string, unknown> & { listScopes: (a: unknown) => Promise<{ id: string; tenantId: string }[]> };
  return {
    host: {
      ...host,
      admin: {
        ...admin,
        listScopeStorageAttempts: async (a: unknown) =>
          (await admin.listScopes(a)).map((x) => ({ tenantId: x.tenantId, scopeId: x.id, attemptedAt: new Date().toISOString(), error: null })),
        recordScopeStorage: async () => ({ recorded: 0 }),
        pruneScopeStorage: async () => 0,
      },
    } as unknown as ScopeHost,
    storageGauge: { read: async () => 0 },
  };
}

describe('runPlatformSweep · provision reconcile (#1172)', () => {
  type FakeScope = {
    id: ReturnType<typeof sid>;
    tenantId: typeof T;
    verticalVersionId: string | null;
    provisionedVersionId: string | null;
    /**
     * #2185: absent means "finished for the receipt's version", as every fixture before the field
     * describes; the cases about it set it, `null` included.
     */
    retirementsFinishedVersionId?: string | null;
    /** #2184: absent means "reported for the receipt's version, nothing bound", likewise. */
    boundShapes?: { versionId: string; types: string[] } | null;
    forkedFrom?: string | null;
    kind?: string;
    vertical?: string | null;
    servingRef?: string | null;
  };

  function hostWithScopes(
    scopes: FakeScope[],
    verticals: { slug: string; servingRef?: string; servingVersionId?: string }[] = [],
  ) {
    const marked: { id: string; versionId: string }[] = [];
    const outcomes: { id: string; outcome: unknown }[] = [];
    const admin = {
      listScopes: async () =>
        scopes.map((s) => ({
          ...s,
          retirementsFinishedVersionId: s.retirementsFinishedVersionId === undefined ? s.provisionedVersionId : s.retirementsFinishedVersionId,
          boundShapes:
            s.boundShapes === undefined ? (s.provisionedVersionId === null ? null : { versionId: s.provisionedVersionId, types: [] }) : s.boundShapes,
          status: 'active',
        })),
      listVerticals: async () => verticals,
      listConnections: async () => [],
      markScopeProvisioned: async (
        _a: unknown,
        _t: unknown,
        scope: string,
        versionId: string,
        outcome?: { retirementsFinished?: boolean; boundShapes?: string[] },
      ) => {
        marked.push({ id: scope, versionId });
        outcomes.push({ id: scope, outcome });
        const row = scopes.find((s) => s.id === scope);
        if (row) {
          row.provisionedVersionId = versionId;
          // As both adapters write it (#2185): this receipt's version, or none.
          row.retirementsFinishedVersionId = outcome?.retirementsFinished === true ? versionId : null;
          // #2184: and the bound types, paired with it, or none.
          row.boundShapes = outcome?.boundShapes ? { versionId, types: outcome.boundShapes } : null;
        }
      },
    };
    const host = {
      admin,
      drainDue: async () => ({ attempted: 0, delivered: 0, retrying: 0, deadLettered: 0 }),
    } as unknown as ScopeHost;
    return { host, marked, outcomes };
  }

  type Answer = void | 'unsupported' | { retirementsFinished?: boolean; boundShapes?: string[] };
  /** A reconcile that reports everything: its retirements finished, and nothing bound (#2185, #2184). */
  const DONE = { retirementsFinished: true, boundShapes: [] as string[] };
  /**
   * The #1172 cases are about the receipt, so a fn that says nothing about retirements answers
   * them finished here, as a deployment whose version retires nothing does. The #2185 cases use
   * {@link sweepAs}, which hands the fn's answer through as it is.
   */
  const sweep = (
    host: ScopeHost,
    fn: (t: unknown, s: unknown, expected?: unknown) => Promise<Answer>,
    extra: Pick<PlatformSweepOptions, 'provisionReconcileBatch' | 'provisionReconcileRng' | 'provisionReconcileWakeOnly' | 'provisionReconcileOwner' | 'concurrency'> = {},
  ) => sweepAs(host, async (t, s, e) => (await fn(t, s, e)) ?? DONE, extra);

  const sweepAs = (
    host: ScopeHost,
    fn: (t: unknown, s: unknown, expected?: unknown) => Promise<Answer>,
    extra: Pick<PlatformSweepOptions, 'provisionReconcileBatch' | 'provisionReconcileRng' | 'provisionReconcileWakeOnly' | 'provisionReconcileOwner' | 'concurrency'> = {},
  ) =>
    runPlatformSweep(host, {
      actor: ACTOR,
      fetch: FETCH,
      sweepers: {},
      reconcileScopeFn: fn as never,
      ...extra,
    });

  it('reconciles a scope whose bound version is ahead of its provisioned one, then marks it', async () => {
    const behind: FakeScope = {
      id: sid(),
      tenantId: T,
      verticalVersionId: 'v2',
      provisionedVersionId: 'v1',
    };
    const { host, marked } = hostWithScopes([behind]);
    const seen: string[] = [];

    const report = await sweep(host, async (_t, s) => {
      seen.push(s as string);
    });

    expect(seen).toEqual([behind.id]);
    expect(report.provisionReconcile).toEqual(tally({ behind: 1, reconciled: 1, failed: 0 }));
    // The receipt names the version it reconciled AGAINST, which is what makes the next
    // pass a no-op rather than a second attempt.
    expect(marked).toEqual([{ id: behind.id, versionId: 'v2' }]);

    // And the second pass does nothing, which is the whole difference between a backstop
    // and a scope re-provisioned every quarter of an hour forever.
    const again = await sweep(host, async () => {
      throw new Error('a scope already provisioned against its version must not be touched');
    });
    expect(again.provisionReconcile).toEqual(tally({ behind: 0, reconciled: 0, failed: 0 }));
  });

  /**
   * A null receipt is "unknown", not "up to date". Every scope that existed before the
   * platform recorded this has one, including the broken installs the phase exists to
   * heal — assuming the optimistic answer would skip exactly them.
   */
  it('treats a scope with no receipt at all as behind', async () => {
    const { host, marked } = hostWithScopes([
      { id: sid(), tenantId: T, verticalVersionId: 'v1', provisionedVersionId: null },
    ]);
    const report = await sweep(host, async () => {});
    expect(report.provisionReconcile?.reconciled).toBe(1);
    expect(marked).toHaveLength(1);
  });

  it('leaves a scope alone when its provision already ran against the version it serves', async () => {
    const { host, marked } = hostWithScopes([
      { id: sid(), tenantId: T, verticalVersionId: 'v3', provisionedVersionId: 'v3' },
    ]);
    const report = await sweep(host, async () => {
      throw new Error('must not reconcile a scope that is up to date');
    });
    expect(report.provisionReconcile).toEqual(tally({ behind: 0, reconciled: 0, failed: 0 }));
    expect(marked).toEqual([]);
  });

  it('does not reconcile a scope bound to no version — there is nothing to reconcile against', async () => {
    const { host } = hostWithScopes([
      { id: sid(), tenantId: T, verticalVersionId: null, provisionedVersionId: null },
    ]);
    const report = await sweep(host, async () => {
      throw new Error('must not reconcile a scope with no bound version');
    });
    expect(report.provisionReconcile).toEqual(tally({ behind: 0, reconciled: 0, failed: 0 }));
  });

  /**
   * A fork is a preview or an archive of somebody else's data. Re-provisioning one runs
   * the vertical's hook against a COPY — minting a second set of whatever it mints.
   */
  it('skips forks', async () => {
    const { host } = hostWithScopes([
      {
        id: sid(),
        tenantId: T,
        verticalVersionId: 'v2',
        provisionedVersionId: 'v1',
        forkedFrom: sid(),
      },
    ]);
    const report = await sweep(host, async () => {
      throw new Error('must not reconcile a fork');
    });
    expect(report.provisionReconcile).toEqual(tally({ behind: 0, reconciled: 0, failed: 0 }));
  });

  /**
   * A CLEAN-ROOM preview (#509) is an empty scope with no source to copy, so it has
   * `kind: 'preview'` and NO `forkedFrom` — the reap sweep keys on `kind` for the same
   * reason. Filtering on lineage alone would let precisely these through, and a preview
   * is the one place a vertical's install-side hook is least wanted.
   */
  it('skips a clean-room preview, which has no lineage to filter on', async () => {
    const { host } = hostWithScopes([
      {
        id: sid(),
        tenantId: T,
        verticalVersionId: 'v2',
        provisionedVersionId: 'v1',
        kind: 'preview',
      },
    ]);
    const report = await sweep(host, async () => {
      throw new Error('must not reconcile a clean-room preview');
    });
    expect(report.provisionReconcile).toEqual(tally({ behind: 0, reconciled: 0, failed: 0 }));
  });

  /**
   * The case that separates a backstop from a one-shot: a reconcile that threw leaves the
   * scope UNMARKED, so the next pass tries again rather than recording a repair that
   * never happened.
   */
  it('leaves a failed reconcile unmarked, and reports it', async () => {
    const stubborn: FakeScope = {
      id: sid(),
      tenantId: T,
      verticalVersionId: 'v2',
      provisionedVersionId: 'v1',
    };
    const { host, marked } = hostWithScopes([stubborn]);

    const report = await sweep(host, async () => {
      throw new Error('the vertical refused');
    });

    expect(report.provisionReconcile).toEqual(tally({ behind: 1, reconciled: 0, failed: 1 }));
    expect(marked).toEqual([]);
    expect(report.errors).toContainEqual({
      kind: 'provision-reconcile',
      id: stubborn.id,
      error: 'the vertical refused',
    });

    // Still behind on the next pass.
    let retried = 0;
    const after = await sweep(host, async () => {
      retried += 1;
    });
    expect(retried).toBe(1);
    expect(after.provisionReconcile?.reconciled).toBe(1);
  });

  it('reports null when no reconcile fn is supplied — nobody looked is not nothing to do', async () => {
    const { host } = hostWithScopes([
      { id: sid(), tenantId: T, verticalVersionId: 'v2', provisionedVersionId: 'v1' },
    ]);
    const report = await runPlatformSweep(host, { actor: ACTOR, fetch: FETCH, sweepers: {} });
    expect(report.provisionReconcile).toBeNull();
  });

  /**
   * #3540: one vertical's installs left to the on-wake reconcile. Only an install behind on a receipt
   * that names a version is the wake's; a first receipt, a follow-up and every other vertical stay in
   * the window, and unsetting it puts the left install back in the next pass.
   */
  it('leaves only the named vertical\'s receipt-behind installs to the wake, and gives them back when unset', async () => {
    const left: FakeScope = { id: sid(), tenantId: T, vertical: 'acme', verticalVersionId: 'v2', provisionedVersionId: 'v1' };
    const firstReceipt: FakeScope = { id: sid(), tenantId: T, vertical: 'acme', verticalVersionId: 'v2', provisionedVersionId: null };
    const followUp: FakeScope = {
      id: sid(), tenantId: T, vertical: 'acme', verticalVersionId: 'v2', provisionedVersionId: 'v2', retirementsFinishedVersionId: null,
    };
    const other: FakeScope = { id: sid(), tenantId: T, vertical: 'other', verticalVersionId: 'v2', provisionedVersionId: 'v1' };
    const { host, marked } = hostWithScopes([left, firstReceipt, followUp, other]);

    const skipped = await sweep(host, async () => undefined, { provisionReconcileWakeOnly: 'acme' });
    expect(marked.map((m) => m.id).sort()).toEqual([firstReceipt.id, followUp.id, other.id].sort());
    expect(skipped.provisionReconcile).toEqual({ ...tally({ behind: 4, reconciled: 3, failed: 0 }), leftToWake: 1 });

    // Restored: the option unset, the install nobody woke is the pass's again.
    const restored = await sweep(host, async () => undefined);
    expect(marked.slice(3)).toEqual([{ id: left.id, versionId: 'v2' }]);
    expect(restored.provisionReconcile).toEqual(tally({ behind: 1, reconciled: 1, failed: 0 }));
  });

  it('hands its window to the owner when one is set, reconciling nothing, and reports a handoff that failed', async () => {
    const behind: FakeScope[] = [1, 2, 3].map(() => ({ id: sid(), tenantId: T, vertical: 'acme', verticalVersionId: 'v2', provisionedVersionId: 'v1' }));
    const { host, marked } = hostWithScopes(behind);
    const never = async () => {
      throw new Error('the pass must not reconcile what it handed over');
    };
    const handed: string[] = [];
    const report = await sweep(host, never, {
      provisionReconcileBatch: 2,
      provisionReconcileOwner: { handOver: async (installs) => (handed.push(...installs.map((i) => i.scopeId)), 0) },
    });
    expect(handed).toHaveLength(2);
    expect(report.provisionReconcile).toEqual({ ...tally({ behind: 3, reconciled: 0, failed: 0 }), deferred: 1, handedOver: 2 });

    const failed = await sweep(host, never, { provisionReconcileOwner: { handOver: async () => { throw new Error('unreachable'); } } });
    expect(failed.errors).toEqual([expect.objectContaining({ kind: 'provision-reconcile', error: 'unreachable' })]);
    expect(failed.provisionReconcile).toMatchObject({ handedOver: 0, failed: 3 });
    // One tenant's object out of reach: the rest still count as handed over.
    const partly = await sweep(host, never, { provisionReconcileOwner: { handOver: async () => 1 } });
    expect(partly.provisionReconcile).toEqual({ ...tally({ behind: 3, reconciled: 0, failed: 1 }), handedOver: 2 });
    expect(partly.errors).toHaveLength(1);
    expect(marked).toEqual([]);
  });

  /**
   * #2185: a receipt is only half the answer. A reconcile that left a retirement open still
   * writes it, so the sweep also counts as behind an install whose receipt's version did not
   * finish its retirements, and reconciles it again until it does: the next run of the
   * retirement the kernel's reconcile leaves open for exactly that.
   */
  describe('retirements finished (#2185)', () => {
    it('reconciles once more an install from before the record (receipt current, retirements null), then leaves it', async () => {
      const legacy: FakeScope = { id: sid(), tenantId: T, verticalVersionId: 'v3', provisionedVersionId: 'v3', retirementsFinishedVersionId: null };
      const { host, marked, outcomes } = hostWithScopes([legacy]);
      const report = await sweepAs(host, async () => DONE);
      expect(report.provisionReconcile).toEqual(tally({ behind: 1, reconciled: 1, failed: 0 }));
      expect(marked).toEqual([{ id: legacy.id, versionId: 'v3' }]);
      expect(outcomes).toEqual([{ id: legacy.id, outcome: { ...DONE, routedBy: { ref: null } } }]);
      expect(legacy.retirementsFinishedVersionId).toBe('v3');
      const again = await sweepAs(host, async () => {
        throw new Error('an install whose retirements finished must not be touched');
      });
      expect(again.provisionReconcile).toEqual(tally({ behind: 0, reconciled: 0, failed: 0 }));
    });

    it('writes the receipt of a reconcile that left a retirement open, and reconciles it again next pass until it finishes', async () => {
      const open: FakeScope = { id: sid(), tenantId: T, verticalVersionId: 'v2', provisionedVersionId: 'v1' };
      const { host, marked } = hostWithScopes([open]);
      await sweepAs(host, async () => ({ retirementsFinished: false }));
      expect(open.provisionedVersionId).toBe('v2');
      expect(open.retirementsFinishedVersionId).toBeNull();
      const second = await sweepAs(host, async () => DONE);
      expect(second.provisionReconcile).toEqual(tally({ behind: 1, reconciled: 1, failed: 0 }));
      expect(open.retirementsFinishedVersionId).toBe('v2');
      expect(marked).toHaveLength(2);
      const third = await sweepAs(host, async () => {
        throw new Error('finished: nothing left to run');
      });
      expect(third.provisionReconcile).toEqual(tally({ behind: 0, reconciled: 0, failed: 0 }));
    });

    it('records an answer that says nothing (a host that predates the report) as not finished, so it is asked again each pass', async () => {
      const old: FakeScope = { id: sid(), tenantId: T, verticalVersionId: 'v2', provisionedVersionId: 'v1' };
      const { host, outcomes } = hostWithScopes([old]);
      for (let pass = 0; pass < 2; pass++) {
        const report = await sweepAs(host, async () => undefined);
        expect(report.provisionReconcile).toEqual(tally({ behind: 1, reconciled: 1, failed: 0 }));
      }
      expect(outcomes).toEqual([
        { id: old.id, outcome: { routedBy: { ref: null } } },
        { id: old.id, outcome: { routedBy: { ref: null } } },
      ]);
      expect(old.retirementsFinishedVersionId).toBeNull();
    });

    it('gives a small window to installs whose receipt is behind, beyond the one slot retirements alone are owed', async () => {
      const retirementsOnly = [0, 1, 2].map((): FakeScope => ({ id: sid(), tenantId: T, verticalVersionId: 'v2', provisionedVersionId: 'v2', retirementsFinishedVersionId: null }));
      const receipt = [0, 1].map((): FakeScope => ({ id: sid(), tenantId: T, verticalVersionId: 'v2', provisionedVersionId: 'v1' }));
      const { host } = hostWithScopes([...retirementsOnly, ...receipt]);
      const seen: string[] = [];
      const report = await sweepAs(
        host,
        async (_t, s) => {
          seen.push(s as string);
          return { retirementsFinished: false };
        },
        { provisionReconcileBatch: 3, provisionReconcileRng: () => 0.99 },
      );
      expect(report.provisionReconcile).toMatchObject({ behind: 5, reconciled: 3, deferred: 2 });
      // Both receipt-behind installs, whatever the window's random start, and one slot left over.
      expect(seen.filter((id) => receipt.some((r) => r.id === id))).toHaveLength(2);
      expect(seen.filter((id) => retirementsOnly.some((r) => r.id === id))).toHaveLength(1);
    });

    /**
     * Review of #2218, round 2: receipt-behind installs that never leave that class (a reconcile
     * that answers 'unsupported' or keeps throwing writes no receipt) used to fill the whole window
     * once there were a batch of them, fleet-wide, and the retirement-only installs (every migrated
     * row, every retirement left open) were never reconciled again. Neither class may starve.
     */
    it('starves neither class: past a batch of forever-stuck receipt-behind installs, retirement-only ones still converge', async () => {
      const stuck = Array.from({ length: 60 }, (): FakeScope => ({ id: sid(), tenantId: T, verticalVersionId: 'v2', provisionedVersionId: 'v1' }));
      const retirementsOnly = [0, 1, 2].map((): FakeScope => ({ id: sid(), tenantId: T, verticalVersionId: 'v2', provisionedVersionId: 'v2', retirementsFinishedVersionId: null }));
      const { host } = hostWithScopes([...stuck, ...retirementsOnly]);
      const answer = async (_t: unknown, s: unknown) => (stuck.some((x) => x.id === s) ? ('unsupported' as const) : DONE);
      for (let pass = 0; pass < 3 && retirementsOnly.some((r) => r.retirementsFinishedVersionId !== 'v2'); pass++) {
        await sweepAs(host, answer, { provisionReconcileRng: () => 0.5 });
      }
      expect(retirementsOnly.map((r) => r.retirementsFinishedVersionId)).toEqual(['v2', 'v2', 'v2']);
    });

    it('and the twin: past a batch of retirement-only installs that never finish, receipt-behind ones still get most of the window', async () => {
      const neverFinish = Array.from({ length: 60 }, (): FakeScope => ({ id: sid(), tenantId: T, verticalVersionId: 'v2', provisionedVersionId: 'v2', retirementsFinishedVersionId: null }));
      const receipt = Array.from({ length: 40 }, (): FakeScope => ({ id: sid(), tenantId: T, verticalVersionId: 'v2', provisionedVersionId: 'v1' }));
      const { host } = hostWithScopes([...neverFinish, ...receipt]);
      const seen: string[] = [];
      const report = await sweepAs(
        host,
        async (_t, s) => {
          seen.push(s as string);
          return { retirementsFinished: false };
        },
        { provisionReconcileRng: () => 0.5 },
      );
      // 50 slots: the retirement-only class is owed a quarter (12) and takes no more while the other
      // class can use the rest, so 38 of the 40 receipt-behind installs are reconciled this pass.
      expect(report.provisionReconcile).toMatchObject({ behind: 100, reconciled: 50 });
      expect(seen.filter((id) => receipt.some((r) => r.id === id)).length).toBe(50 - Math.floor(50 / 4));
      expect(seen.filter((id) => neverFinish.some((r) => r.id === id)).length).toBe(Math.floor(50 / 4));
    });

    /**
     * #2184: the same for the binding shapes a reconcile reports bound. Unreported is unknown, which
     * the gate judges strictly, so it must not last: the install shares the retirement-only class's
     * window and is reconciled again until a reconcile reports them.
     */
    describe('bound shapes reported (#2184)', () => {
      it('reconciles once more an install from before the column (receipt and retirements current, bound shapes null), then leaves it', async () => {
        const legacy: FakeScope = { id: sid(), tenantId: T, verticalVersionId: 'v3', provisionedVersionId: 'v3', boundShapes: null };
        const { host, outcomes } = hostWithScopes([legacy]);
        const report = await sweepAs(host, async () => ({ retirementsFinished: true, boundShapes: ['contact'] }));
        expect(report.provisionReconcile).toEqual(tally({ behind: 1, reconciled: 1, failed: 0 }));
        expect(outcomes).toEqual([{ id: legacy.id, outcome: { retirementsFinished: true, boundShapes: ['contact'], routedBy: { ref: null } } }]);
        expect(legacy.boundShapes).toEqual({ versionId: 'v3', types: ['contact'] });
        const again = await sweepAs(host, async () => {
          throw new Error('an install that reported its bound shapes must not be touched');
        });
        expect(again.provisionReconcile).toEqual(tally({ behind: 0, reconciled: 0, failed: 0 }));
      });

      it('counts bound shapes reported for an older version as unreported (a receipt rewritten without them)', async () => {
        const rolled: FakeScope = { id: sid(), tenantId: T, verticalVersionId: 'v3', provisionedVersionId: 'v3', boundShapes: { versionId: 'v2', types: [] } };
        const { host } = hostWithScopes([rolled]);
        const report = await sweepAs(host, async () => DONE);
        expect(report.provisionReconcile).toEqual(tally({ behind: 1, reconciled: 1, failed: 0 }));
        expect(rolled.boundShapes).toEqual({ versionId: 'v3', types: [] });
      });

      it('asks again each pass an install whose reconcile reports its retirements but not its bound shapes (packages that predate it)', async () => {
        const old: FakeScope = { id: sid(), tenantId: T, verticalVersionId: 'v2', provisionedVersionId: 'v1' };
        const { host } = hostWithScopes([old]);
        for (let pass = 0; pass < 2; pass++) {
          const report = await sweepAs(host, async () => ({ retirementsFinished: true }));
          expect(report.provisionReconcile).toEqual(tally({ behind: 1, reconciled: 1, failed: 0 }));
        }
        expect(old).toMatchObject({ provisionedVersionId: 'v2', retirementsFinishedVersionId: 'v2', boundShapes: null });
      });

      it('shares the retirement-only window: past a batch of forever-stuck receipt-behind installs, unreported ones still converge', async () => {
        const stuck = Array.from({ length: 60 }, (): FakeScope => ({ id: sid(), tenantId: T, verticalVersionId: 'v2', provisionedVersionId: 'v1' }));
        const unreported = [0, 1, 2].map((): FakeScope => ({ id: sid(), tenantId: T, verticalVersionId: 'v2', provisionedVersionId: 'v2', boundShapes: null }));
        const { host } = hostWithScopes([...stuck, ...unreported]);
        const answer = async (_t: unknown, s: unknown) => (stuck.some((x) => x.id === s) ? ('unsupported' as const) : DONE);
        await sweepAs(host, answer, { provisionReconcileRng: () => 0.5 });
        expect(unreported.map((r) => r.boundShapes)).toEqual([0, 1, 2].map(() => ({ versionId: 'v2', types: [] })));
      });
    });

    it("writes neither half for an 'unsupported' reconcile, so the install stays as it was (limitation c)", async () => {
      const unsupported: FakeScope = { id: sid(), tenantId: T, verticalVersionId: 'v2', provisionedVersionId: 'v1', retirementsFinishedVersionId: 'v1' };
      const { host, marked } = hostWithScopes([unsupported]);
      const report = await sweepAs(host, async () => 'unsupported');
      expect(report.provisionReconcile?.unsupported.count).toBe(1);
      expect(marked).toEqual([]);
      expect(unsupported).toMatchObject({ provisionedVersionId: 'v1', retirementsFinishedVersionId: 'v1' });
    });
  });

  /**
   * #1653. A LISTED vertical's promote re-uploads its serving script in place, so every
   * install of it runs the new code at once — but it moves none of their version pointers
   * (those are each tenant's, and move on their Update). Compared against the pointer, the
   * phase never saw those installs, and whatever the new version's `onProvision` sets up
   * never reached them. The phase now compares against the version that RUNS.
   */
  describe("a listed vertical's promote (#1653)", () => {
    const SLUG = 'acme/listed';
    const REF = 'acme-listed';
    /** The vertical after its promote: the serving script now runs v2. */
    const PROMOTED = [{ slug: SLUG, servingRef: REF, servingVersionId: 'v2' }];
    /** Another tenant's install, born on the serving script at v1 and never updated. */
    const install = (over: Partial<FakeScope> = {}): FakeScope => ({
      id: sid(),
      tenantId: tenantId.parse(genId()),
      vertical: SLUG,
      servingRef: REF,
      verticalVersionId: 'v1',
      provisionedVersionId: 'v1',
      ...over,
    });

    it('reconciles an install whose serving script moved on though its pointer did not, and marks what it runs', async () => {
      const a = install();
      const { host, marked } = hostWithScopes([a], PROMOTED);
      const seen: string[] = [];

      const report = await sweep(host, async (_t, s) => {
        seen.push(s as string);
      });

      expect(seen).toEqual([a.id]);
      expect(report.provisionReconcile).toEqual(tally({ behind: 1, reconciled: 1, failed: 0 }));
      // The receipt is the version the hook ran as — the served one — and the tenant's
      // pointer is left exactly where the tenant left it: Update is still theirs to press.
      expect(marked).toEqual([{ id: a.id, versionId: 'v2' }]);
      expect(a.verticalVersionId).toBe('v1');

      // Idempotent: the receipt now matches what runs, so the next pass does nothing.
      const again = await sweep(host, async () => {
        throw new Error('an install already provisioned against what it runs must not be touched');
      });
      expect(again.provisionReconcile).toEqual(tally({ behind: 0, reconciled: 0, failed: 0 }));
    });

    /**
     * The constraint that matters most. A PR preview is a restored copy of production
     * data, and since #1656 a reconcile puts a scope on its deployment's sweeper — reap,
     * round-robin and escalation, run against a copy. The directory is the only oracle,
     * so both shapes sit here beside the install they copy, on the same serving script
     * and the same versions: the ONLY thing that tells them apart is the predicate.
     */
    it('never reconciles a fork or a clean-room preview of that install, and does reconcile the install', async () => {
      const real = install();
      const fork = install({ forkedFrom: real.id });
      const cleanRoom = install({ kind: 'preview' });
      const { host, marked } = hostWithScopes([real, fork, cleanRoom], PROMOTED);
      const seen: string[] = [];

      const report = await sweep(host, async (_t, s) => {
        seen.push(s as string);
      });

      expect(seen).toEqual([real.id]);
      expect(marked).toEqual([{ id: real.id, versionId: 'v2' }]);
      expect(report.provisionReconcile).toEqual(tally({ behind: 1, reconciled: 1, failed: 0 }));
    });

    /**
     * The fn is told which version will be recorded, so a caller whose deployment for the
     * scope runs something else can refuse rather than let a receipt name a hook that never
     * ran (#1661 review). For a listed install that is the SERVED version; for a scope on
     * per-version dispatch it is the bound one.
     */
    it('tells the fn the version it will record — the one that runs', async () => {
      const listed = install();
      const legacy = install({ servingRef: null, verticalVersionId: 'v3', provisionedVersionId: 'v1' });
      const { host } = hostWithScopes([listed, legacy], PROMOTED);
      const told = new Map<string, unknown>();

      await sweep(host, async (_t, s, expected?: unknown) => {
        told.set(s as string, expected);
      });

      expect(told.get(listed.id)).toBe('v2');
      expect(told.get(legacy.id)).toBe('v3');
    });

    it('shares its fork test with every caller, and it takes both halves', () => {
      expect(isPrimaryScope({ forkedFrom: null, kind: 'app' })).toBe(true);
      expect(isPrimaryScope({ forkedFrom: sid(), kind: 'app' })).toBe(false);
      expect(isPrimaryScope({ forkedFrom: null, kind: 'preview' })).toBe(false);
    });

    /**
     * A private vertical's promote already moves its scopes' pointers to the served
     * version (`adoptAndRebindOwnedScopes`), so bound and running agree and nothing about
     * those scopes changes here — which is the point of this case.
     */
    it("leaves a private vertical's scopes as #1172 left them", async () => {
      const PRIV = [{ slug: 'own/app', servingRef: 'own-app', servingVersionId: 'p5' }];
      const current = install({ vertical: 'own/app', servingRef: 'own-app', verticalVersionId: 'p5', provisionedVersionId: 'p5' });
      const pushed = install({ vertical: 'own/app', servingRef: 'own-app', verticalVersionId: 'p5', provisionedVersionId: 'p4' });
      const { host, marked } = hostWithScopes([current, pushed], PRIV);

      const report = await sweep(host, async () => {});

      expect(report.provisionReconcile).toEqual(tally({ behind: 1, reconciled: 1, failed: 0 }));
      expect(marked).toEqual([{ id: pushed.id, versionId: 'p5' }]);
    });

    /**
     * An unknown never manufactures a reconcile: wherever the serving script cannot be
     * named, the phase answers exactly what it answered before #1653.
     */
    it('falls back to the bound version wherever the serving script cannot be named', async () => {
      // Legacy per-version dispatch: its own version's script is what runs.
      const legacy = install({ servingRef: null });
      // A serving ref that is not the vertical's current one.
      const stale = install({ servingRef: 'some-older-script' });
      // A vertical with nothing served in place yet.
      const unserved = install({ vertical: 'never/served' });
      const { host } = hostWithScopes([legacy, stale, unserved], [...PROMOTED, { slug: 'never/served' }]);

      const report = await sweep(host, async () => {
        throw new Error('bound = provisioned on all three: nothing to reconcile');
      });

      expect(report.provisionReconcile).toEqual(tally({ behind: 0, reconciled: 0, failed: 0 }));
      expect(runningVersionOf({ verticalVersionId: 'v1', servingRef: REF }, null)).toBe('v1');
      expect(runningVersionOf({ verticalVersionId: 'v1', servingRef: REF }, { ref: REF, versionId: 'v2' })).toBe('v2');
      // K-65 (#3539 part 2): a scope on an earlier major's script runs that major's version.
      const majors = { ref: 'm2-script', versionId: 'v9', earlier: [{ ref: REF, versionId: 'v3' }] };
      expect(runningVersionOf({ verticalVersionId: 'v1', servingRef: REF }, majors)).toBe('v3');
      expect(runningVersionOf({ verticalVersionId: 'v1', servingRef: 'some-older-script' }, majors)).toBe('v1');
    });

    it('reads the serving pointers once per pass, and not at all when nothing is served in place', async () => {
      const { host } = hostWithScopes([install(), install(), install()], PROMOTED);
      const admin = (host as unknown as { admin: { listVerticals: () => Promise<unknown[]> } }).admin;
      const read = admin.listVerticals;
      let reads = 0;
      admin.listVerticals = async () => {
        reads += 1;
        return read();
      };
      await sweep(host, async () => {});
      expect(reads).toBe(1);

      const legacyOnly = hostWithScopes([install({ servingRef: null, provisionedVersionId: null })]).host;
      (legacyOnly as unknown as { admin: { listVerticals: () => never } }).admin.listVerticals = () => {
        throw new Error('no scope is on a serving script — there is nothing to look up');
      };
      const report = await sweep(legacyOnly, async () => {});
      expect(report.provisionReconcile?.reconciled).toBe(1);
    });

    /**
     * A popular listed vertical has thousands of installs, all behind at once. The pass
     * takes a bounded window and the rest wait — never one unbounded fan-out.
     */
    it('reconciles at most the batch per pass, the rest on the passes after, and each install once', async () => {
      const installs = Array.from({ length: 120 }, () => install());
      const { host, marked } = hostWithScopes(installs, PROMOTED);
      const calls = new Map<string, number>();
      const fn = async (_t: unknown, s: unknown) => {
        calls.set(s as string, (calls.get(s as string) ?? 0) + 1);
      };

      const first = await sweep(host, fn); // the default batch
      expect(first.provisionReconcile).toEqual(tally({ behind: 120, reconciled: 50, failed: 0, deferred: 70 }));
      expect(calls.size).toBe(PROVISION_RECONCILE_BATCH);

      const second = await sweep(host, fn);
      expect(second.provisionReconcile).toEqual(tally({ behind: 70, reconciled: 50, failed: 0, deferred: 20 }));
      const third = await sweep(host, fn);
      expect(third.provisionReconcile).toEqual(tally({ behind: 20, reconciled: 20, failed: 0, deferred: 0 }));
      const fourth = await sweep(host, fn);
      expect(fourth.provisionReconcile).toEqual(tally({ behind: 0, reconciled: 0, failed: 0 }));

      // Every install reached, none twice: ceil(120 / 50) = 3 passes, then silence.
      expect(calls.size).toBe(120);
      expect([...calls.values()].every((n) => n === 1)).toBe(true);
      expect(new Set(marked.map((m) => m.id)).size).toBe(120);
    });

    it('a batch of 0 reconciles nothing and still says who is behind', async () => {
      const { host, marked } = hostWithScopes([install(), install()], PROMOTED);
      const report = await sweep(
        host,
        async () => {
          throw new Error('paused: nothing may be reconciled');
        },
        { provisionReconcileBatch: 0 },
      );
      expect(report.provisionReconcile).toEqual(tally({ behind: 2, reconciled: 0, failed: 0, deferred: 2 }));
      expect(marked).toEqual([]);
    });

    it('one install failing does not stop the rest of its window', async () => {
      const installs = Array.from({ length: 5 }, () => install());
      const broken = installs[2]!;
      const { host, marked } = hostWithScopes(installs, PROMOTED);

      const report = await sweep(host, async (_t, s) => {
        if (s === broken.id) throw new Error('this one refused');
      });

      expect(report.provisionReconcile).toEqual(tally({ behind: 5, reconciled: 4, failed: 1 }));
      expect(marked.map((m) => m.id).sort()).toEqual(installs.filter((i) => i !== broken).map((i) => i.id).sort());
      expect(report.errors).toEqual([{ kind: 'provision-reconcile', id: broken.id, error: 'this one refused' }]);
    });

    /**
     * Installs that fail on every pass must not hold the window forever. 60 of them sort
     * ahead of one healthy install; the batch is 10.
     */
    it('a random window start keeps persistently failing installs from starving a healthy one', async () => {
      const failing = Array.from({ length: 60 }, () => install());
      const healthy = install(); // generated last, so it sorts last
      const run = async (rng: () => number, passes: number) => {
        const { host, marked } = hostWithScopes([...failing.map((f) => ({ ...f })), { ...healthy }], PROMOTED);
        for (let i = 0; i < passes; i++) {
          await sweep(
            host,
            async (_t, s) => {
              if (s !== healthy.id) throw new Error('fails every pass');
            },
            { provisionReconcileBatch: 10, provisionReconcileRng: rng },
          );
        }
        return marked.some((m) => m.id === healthy.id);
      };

      // The negative twin: a FIXED start is what starvation looks like. However many
      // passes run, the same ten failures take the same ten slots.
      expect(await run(() => 0, 20)).toBe(false);

      // Over every possible start, the healthy install is inside the window for exactly
      // `batch` of them — a chance of batch/behind (10/61) on each pass, whatever the
      // other sixty do.
      let reached = 0;
      for (let k = 0; k < 61; k++) if (await run(() => k / 61, 1)) reached += 1;
      expect(reached).toBe(10);
    });

    /**
     * A vertical with no `/internal/reconcile` (it answers 501) is not failing — it
     * answered exactly. Counted apart, no receipt (nothing ran), and not an error, so it
     * cannot bury the refusals somebody has to read.
     */
    it('counts a vertical with no reconcile as unsupported, not failed, and leaves it unmarked', async () => {
      const a = install();
      const { host, marked } = hostWithScopes([a], PROMOTED);

      const report = await sweep(host, async () => 'unsupported');

      expect(report.provisionReconcile).toEqual(
        tally({ behind: 1, reconciled: 0, failed: 0, unsupported: { count: 1, scopeIds: [a.id] } }),
      );
      expect(report.errors).toEqual([]);
      expect(marked).toEqual([]);

      // Still behind, and asked again: a later version that adds the route is reconciled.
      const later = await sweep(host, async () => {});
      expect(later.provisionReconcile).toEqual(tally({ behind: 1, reconciled: 1, failed: 0 }));
    });

    it('caps the unsupported ids it reports and keeps the count exact', async () => {
      const installs = Array.from({ length: 60 }, () => install());
      const { host } = hostWithScopes(installs, PROMOTED);
      const report = await sweep(host, async () => 'unsupported', { provisionReconcileBatch: 100 });
      expect(report.provisionReconcile?.unsupported.count).toBe(60);
      expect(report.provisionReconcile?.unsupported.scopeIds).toHaveLength(PROVISION_RECONCILE_REPORTED_IDS);
    });
  });
});

describe('runPlatformSweep', () => {
  it('drains active scopes and sweeps live connections, summing drain totals', async () => {
    const scopes = [{ id: sid(), tenantId: T }, { id: sid(), tenantId: T }];
    const conns = [
      { id: cid(), tenantId: T, provider: 'scrive', revokedAt: null },
      { id: cid(), tenantId: T, provider: 'scrive', revokedAt: null },
    ];
    const drained: string[] = [];
    const swept: string[] = [];
    const host = fakeHost({
      scopes,
      connections: conns,
      drainDue: async (_t, s) => {
        drained.push(s);
        return { attempted: 2, delivered: 1, retrying: 1, deadLettered: 0 };
      },
    });
    const sweeper: ConnectorSweeper = async (_h, id, opts) => {
      // K-68: the sweeper is told whose connection it is, off the row the pass read.
      expect(opts.of).toEqual({ tenantId: T });
      swept.push(id);
    };

    const report = await runPlatformSweep(host, { actor: ACTOR, fetch: FETCH, sweepers: { scrive: sweeper } });

    expect(drained.sort()).toEqual(scopes.map((s) => s.id).sort());
    expect(swept.sort()).toEqual(conns.map((c) => c.id).sort());
    expect(report.scopesDrained).toBe(2);
    expect(report.connectionsSwept).toBe(2);
    expect(report.drainTotals).toEqual({ attempted: 4, delivered: 2, retrying: 2, deadLettered: 0 });
    expect(report.errors).toEqual([]);
  });

  it('drains platform intents for active scopes when a drain fn is supplied, summing totals', async () => {
    const scopes = [{ id: sid(), tenantId: T }, { id: sid(), tenantId: T }];
    const drained: string[] = [];
    const report = await runPlatformSweep(fakeHost({ scopes }), {
      actor: ACTOR,
      fetch: FETCH,
      sweepers: {},
      drainPlatformRequestsFn: async (_t, s) => {
        drained.push(s);
        return { drained: 2, done: 1, failed: 0, pending: 1, attempted: [] };
      },
    });
    expect(drained.sort()).toEqual(scopes.map((s) => s.id).sort());
    expect(report.platformRequestTotals).toEqual({ scopes: 2, drained: 4, done: 2, failed: 0, pending: 2, skipped: 0, unreachable: 0, unsettleable: 0 });
  });

  it('#1343: a scope of a vertical served elsewhere is met by no phase', async () => {
    const app = { id: sid(), tenantId: T, vertical: 'acme-app' };
    const dashboard = { id: sid(), tenantId: T, vertical: 'dashboard' };
    const reached: string[] = [];
    const report = await runPlatformSweep(
      fakeHost({ scopes: [app, dashboard], drainDue: async (_t, s) => (reached.push(`due:${s}`), { attempted: 0, delivered: 0, retrying: 0, deadLettered: 0 }) }),
      {
        actor: ACTOR,
        fetch: FETCH,
        sweepers: {},
        servedElsewhere: ['dashboard'],
        drainPlatformRequestsFn: async (_t, s) => (reached.push(`intents:${s}`), { drained: 0, done: 0, failed: 0, pending: 0, attempted: [] }),
      },
    );
    expect(reached.sort()).toEqual([`due:${app.id}`, `intents:${app.id}`]);
    expect(report.scopesDrained).toBe(1);
  });

  it('skips the platform-intent phase entirely when no drain fn is supplied', async () => {
    const report = await runPlatformSweep(fakeHost({ scopes: [{ id: sid(), tenantId: T }] }), {
      actor: ACTOR,
      fetch: FETCH,
      sweepers: {},
    });
    expect(report.platformRequestTotals).toEqual({ scopes: 0, drained: 0, done: 0, failed: 0, pending: 0, skipped: 0, unreachable: 0, unsettleable: 0 });
  });

  it('records a platform-intent drain failure per-scope and steps over it', async () => {
    const scopes = [{ id: sid(), tenantId: T }, { id: sid(), tenantId: T }];
    let calls = 0;
    const report = await runPlatformSweep(fakeHost({ scopes }), {
      actor: ACTOR,
      fetch: FETCH,
      sweepers: {},
      drainPlatformRequestsFn: async () => {
        calls++;
        if (calls === 1) throw Object.assign(new Error('vertical down'), { status: 502 });
        return { drained: 1, done: 1, failed: 0, pending: 0, attempted: [] };
      },
    });
    expect(report.errors).toEqual([{ kind: 'platform-request', id: scopes[0]!.id, error: 'vertical down', status: 502 }]);
    expect(report.platformRequestTotals.done).toBe(1); // the other scope still drained
  });

  it('a drain that throws ScopeNotHeld is standing: named apart from the errors, never a storage read (#4140)', async () => {
    const scopes = [{ id: sid(), tenantId: T }, { id: sid(), tenantId: T }];
    const report = await runPlatformSweep(fakeHost({ scopes }), {
      actor: ACTOR,
      fetch: FETCH,
      sweepers: {},
      drainPlatformRequestsFn: async (_t, s) => {
        if (s === scopes[0]!.id) throw new ScopeNotHeld('the scope is not held here');
        return { drained: 1, done: 1, failed: 0, pending: 0, attempted: [] };
      },
    });
    expect(report.platformRequestNotHeld).toEqual([{ tenantId: T, scopeId: scopes[0]!.id }]);
    expect(report.errors).toEqual([]);
    expect(report.platformRequestTotals).toMatchObject({ done: 1, unreachable: 0 });
  });

  it('counts a scope whose drain reached no deployment as unreachable (#1840)', async () => {
    const scopes = [{ id: sid(), tenantId: T }, { id: sid(), tenantId: T }];
    const report = await runPlatformSweep(fakeHost({ scopes }), {
      actor: ACTOR,
      fetch: FETCH,
      sweepers: {},
      drainPlatformRequestsFn: async (_t, s) =>
        s === scopes[0]!.id
          ? { drained: 0, done: 0, failed: 0, pending: 0, attempted: [], unreachable: true }
          : { drained: 1, done: 0, failed: 0, pending: 1, attempted: [] },
    });
    expect(report.platformRequestTotals).toMatchObject({ unreachable: 1, pending: 1, skipped: 0 });
  });

  it('a drain that reached every scope counts none unreachable — the twin (#1840)', async () => {
    const report = await runPlatformSweep(fakeHost({ scopes: [{ id: sid(), tenantId: T }] }), {
      actor: ACTOR,
      fetch: FETCH,
      sweepers: {},
      drainPlatformRequestsFn: async () => ({ drained: 0, done: 0, failed: 0, pending: 0, attempted: [] }),
    });
    expect(report.platformRequestTotals.unreachable).toBe(0);
  });

  it('sums the intents no drain could settle across scopes (#1637)', async () => {
    const scopes = [{ id: sid(), tenantId: T }, { id: sid(), tenantId: T }, { id: sid(), tenantId: T }];
    const report = await runPlatformSweep(fakeHost({ scopes }), {
      actor: ACTOR,
      fetch: FETCH,
      sweepers: {},
      drainPlatformRequestsFn: async (_t, s) =>
        s === scopes[2]!.id
          ? { drained: 1, done: 1, failed: 0, pending: 0, attempted: [] }
          : { drained: 0, done: 0, failed: 0, pending: 0, attempted: [], unsettleable: s === scopes[0]!.id ? { count: 2, ids: ['x', null] } : { count: 1, ids: ['y'] } },
    });
    expect(report.platformRequestTotals).toMatchObject({ unsettleable: 3, drained: 1, done: 1 });
    // …and WHERE, per scope, so the operator knows which journal to open.
    expect(report.platformRequestUnsettleable?.sort((a, b) => a.count - b.count)).toEqual([
      { tenantId: T, scopeId: scopes[1]!.id, count: 1, ids: ['y'] },
      { tenantId: T, scopeId: scopes[0]!.id, count: 2, ids: ['x', null] },
    ]);
    // Not an error: a standing condition would be mailed on every tick.
    expect(report.errors).toEqual([]);
  });

  it('a pass with nothing unsettleable carries no per-scope list at all (the twin)', async () => {
    const report = await runPlatformSweep(fakeHost({ scopes: [{ id: sid(), tenantId: T }] }), {
      actor: ACTOR,
      fetch: FETCH,
      sweepers: {},
      drainPlatformRequestsFn: async () => ({ drained: 1, done: 1, failed: 0, pending: 0, attempted: [] }),
    });
    expect(report).not.toHaveProperty('platformRequestUnsettleable');
  });

  it('skips revoked connections and providers with no sweeper', async () => {
    const live = cid();
    const conns = [
      { id: live, provider: 'scrive', revokedAt: null },
      { id: cid(), provider: 'scrive', revokedAt: '2026-01-01T00:00:00.000Z' }, // revoked
      { id: cid(), provider: 'fortnox', revokedAt: null }, // no sweeper registered
    ];
    const swept: string[] = [];
    const host = fakeHost({ connections: conns });
    const report = await runPlatformSweep(host, {
      actor: ACTOR,
      fetch: FETCH,
      sweepers: { scrive: async (_h, id) => void swept.push(id) },
    });
    expect(swept).toEqual([live]);
    expect(report.connectionsSwept).toBe(1);
    expect(report.connectionsSkipped).toBe(2);
  });

  it('asks sweeperFor and binderFor only for a provider the records lack, and reads that sweeper’s answer', async () => {
    const vertical = cid();
    const firstParty = cid();
    const conns = [
      { id: vertical, provider: 'acme.box', revokedAt: null, tenantId: T, vertical: 'acme/crm' },
      { id: firstParty, provider: 'scrive', revokedAt: null, tenantId: T, vertical: 'acme/crm' },
    ];
    const asked: string[] = [];
    const swept: string[] = [];
    const recorded: SweepRunInput[] = [];
    const answer = { found: 2, failed: [{ scopeId: 's1', error: 'the vertical answered 500' }] };
    const options = {
      actor: ACTOR,
      fetch: FETCH,
      sweepers: { scrive: (async (_h, id) => void swept.push(`record ${id}`)) as ConnectorSweeper },
      sweeperFor: (c: { id: string; provider: string }) => {
        asked.push(c.provider);
        return (async (_h, id) => {
          swept.push(`fallback ${id}`);
          return answer;
        }) as ConnectorSweeper;
      },
      recordSweepRun: async (e: SweepRunInput) => void recorded.push(e),
    };
    await runPlatformSweep(fakeHost({ connections: conns }), {
      ...options,
      connectionLandings: { read: async () => ({ kind: 'none' }), binders: {}, binderFor: (c) => (c.provider === 'acme.box' ? { list: async () => [], bind: async () => undefined } : undefined) },
    });
    expect(asked).toEqual(['acme.box']);
    expect(swept.sort()).toEqual([`fallback ${vertical}`, `record ${firstParty}`].sort());
    // The fallback binder makes the pass read the sweeper's answer, so the failed scope fails the row.
    expect(recorded.find((r) => r.unit === vertical)).toMatchObject({ outcome: 'failed' });

    // Without binderFor the same answer is not read (a dispatch connector's), and without sweeperFor
    // the provider is skipped, as before the hooks.
    recorded.length = 0;
    await runPlatformSweep(fakeHost({ connections: conns }), { ...options, connectionLandings: { read: async () => ({ kind: 'none' }), binders: {} } });
    expect(recorded.find((r) => r.unit === vertical)).toMatchObject({ outcome: 'ok' });
    recorded.length = 0;
    const { sweeperFor: _, ...withoutHook } = options;
    const bare = await runPlatformSweep(fakeHost({ connections: conns }), withoutHook);
    expect(bare.connectionsSkipped).toBe(1);
    expect(recorded.find((r) => r.unit === vertical)).toMatchObject({ outcome: 'skipped' });
  });

  it('polls a new connection, waits for its provider interval, then polls when due', async () => {
    const id = cid();
    let rows: { at: string; outcome: 'ok' | 'failed' | 'skipped' }[] = [];
    const host = fakeHost({ connections: [{ id, provider: 'planima', revokedAt: null }], sweepRuns: async (outcome) => rows.filter((r) => r.outcome === outcome) });
    const recorded: SweepRunInput[] = [];
    let polls = 0;
    const pass = () => runPlatformSweep(host, {
      actor: ACTOR,
      fetch: FETCH,
      sweepers: { planima: async () => { polls += 1; } },
      sweepEveryMinutes: { planima: 120 },
      recordSweepRun: async (row) => void recorded.push(row),
    });

    await pass();
    expect(polls).toBe(1);
    rows = [
      { at: new Date().toISOString(), outcome: 'skipped' },
      { at: new Date(Date.now() - 15 * 60_000).toISOString(), outcome: 'ok' },
    ];
    const waiting = await pass();
    expect(waiting.connectionsSkipped).toBe(1);
    expect(polls).toBe(1);
    expect(recorded).toHaveLength(1);

    rows = [{ at: new Date(Date.now() - 121 * 60_000).toISOString(), outcome: 'ok' }];
    await pass();
    expect(polls).toBe(2);
    expect(recorded).toHaveLength(2);
    rows = [{ at: new Date(Date.now() + 121 * 60_000).toISOString(), outcome: 'ok' }];
    await pass();
    expect(polls).toBe(3);
  });

  it('waits the provider interval after a failed poll too', async () => {
    const id = cid();
    let rows: { at: string; outcome: 'ok' | 'failed' | 'skipped' }[] = [];
    const host = fakeHost({ connections: [{ id, provider: 'planima', revokedAt: null }], sweepRuns: async (outcome) => rows.filter((r) => r.outcome === outcome) });
    const recorded: SweepRunInput[] = [];
    let polls = 0;
    const pass = () => runPlatformSweep(host, {
      actor: ACTOR,
      fetch: FETCH,
      sweepers: { planima: async () => { polls += 1; throw new Error('provider unavailable'); } },
      sweepEveryMinutes: { planima: 120 },
      recordSweepRun: async (row) => void recorded.push(row),
    });
    await pass();
    expect(recorded[0]?.outcome).toBe('failed');
    rows = [{ at: new Date().toISOString(), outcome: 'failed' }];
    const report = await pass();
    expect(report.connectionsSkipped).toBe(1);
    expect(polls).toBe(1);
    expect(recorded).toHaveLength(1);
  });

  it('does not poll when the cadence ledger cannot be read', async () => {
    const id = cid();
    const host = fakeHost({
      connections: [{ id, provider: 'planima', revokedAt: null }],
      sweepRuns: async () => { throw new Error('directory unavailable'); },
    });
    let polls = 0;
    const report = await runPlatformSweep(host, {
      actor: ACTOR,
      fetch: FETCH,
      sweepers: { planima: async () => { polls += 1; } },
      sweepEveryMinutes: { planima: 120 },
    });
    expect(polls).toBe(0);
    expect(report.errors).toContainEqual({ kind: 'sweep', id, error: 'cannot read connector cadence: directory unavailable' });
  });

  it("hands a sweeper a fetch that converts a sized body before the injected fetch sees it (#2498)", async () => {
    const seen: unknown[] = [];
    const injected = (async (_url: string, init?: { body?: unknown }) => {
      seen.push(init?.body);
      return { ok: true, status: 200 };
    }) as unknown as FetchLike;
    const host = fakeHost({ connections: [{ id: cid(), provider: 'scrive', revokedAt: null }] });
    await runPlatformSweep(host, {
      actor: ACTOR,
      fetch: injected,
      sweepers: {
        scrive: async (_h, _id, opts) => {
          await opts.fetch('https://provider.invalid/upload', {
            method: 'PUT',
            body: { stream: new ReadableStream<Uint8Array>({ pull: (c) => c.close() }), length: 0 },
          });
        },
      },
    });
    expect(seen).toHaveLength(1);
    // The runtime-ready stream, never the `{ stream, length }` value a runtime would stringify.
    expect(seen[0]).toBeInstanceOf(ReadableStream);
  });

  it('records each unit outcome through the sweep-run seam - and an unset seam changes nothing (#1232)', async () => {
    const live = cid();
    const broken = cid();
    const orphan = cid();
    const conns = [
      { id: live, provider: 'scrive', revokedAt: null, tenantId: T, vertical: 'acme/crm' },
      { id: broken, provider: 'scrive', revokedAt: null, tenantId: T, vertical: 'acme/crm' },
      // No sweeper registered: recorded as 'skipped' - "bound but never swept" is
      // the declared-vs-observed finding, not noise.
      { id: orphan, provider: 'fortnox', revokedAt: null, tenantId: T, vertical: 'acme/books' },
      // Revoked: deliberately NOT recorded - not waiting to be swept.
      { id: cid(), provider: 'scrive', revokedAt: '2026-01-01T00:00:00.000Z', tenantId: T, vertical: 'acme/crm' },
    ];
    const recorded: import('../src/scope-host.js').SweepRunInput[] = [];
    const sweeper: ConnectorSweeper = async (_h, id) => {
      if (id === broken) throw new Error('provider 500');
    };
    await runPlatformSweep(fakeHost({ connections: conns }), {
      actor: ACTOR,
      fetch: FETCH,
      sweepers: { scrive: sweeper },
      recordSweepRun: async (e) => void recorded.push(e),
    });
    const byUnit = new Map(recorded.map((e) => [e.unit, e]));
    expect(byUnit.get(live)).toMatchObject({
      kind: 'connector',
      outcome: 'ok',
      tenantId: T,
      vertical: 'acme/crm',
      operation: 'sweep.connector:scrive',
      connectionId: live,
    });
    expect(byUnit.get(live)!.elapsedMs).toBeGreaterThanOrEqual(0);
    // #2316: the row is the tenant's to read: the platform's sentence, never the provider's text.
    expect(byUnit.get(broken)).toMatchObject({ outcome: 'failed', error: expect.stringMatching(/^the sweep did not complete \(reference [0-9A-Z]{26}\)$/) });
    expect(byUnit.get(orphan)).toMatchObject({ outcome: 'skipped', operation: 'sweep.connector:fortnox' });
    expect(recorded.length).toBe(3); // the revoked connection wrote no row

    // The null-vs-zero discipline: an unset seam records nothing and changes nothing.
    const bare = await runPlatformSweep(fakeHost({ connections: conns }), {
      actor: ACTOR,
      fetch: FETCH,
      sweepers: { scrive: sweeper },
    });
    expect(bare.connectionsSwept).toBe(1);
  });

  it('records a failure on one unit and steps over it — the batch is not sunk', async () => {
    const bad = cid();
    const good = cid();
    const host = fakeHost({
      scopes: [{ id: sid(), tenantId: T }],
      connections: [
        { id: bad, provider: 'scrive', revokedAt: null },
        { id: good, provider: 'scrive', revokedAt: null },
      ],
      drainDue: async () => {
        throw new Error('scope DO unreachable');
      },
    });
    const swept: string[] = [];
    const sweeper: ConnectorSweeper = async (_h, id) => {
      if (id === bad) throw new Error('provider 500');
      swept.push(id);
    };
    const report = await runPlatformSweep(host, { actor: ACTOR, fetch: FETCH, sweepers: { scrive: sweeper } });

    expect(swept).toEqual([good]); // the good one still ran
    expect(report.connectionsSwept).toBe(1);
    expect(report.errors).toContainEqual({ kind: 'sweep', id: bad, error: 'provider 500' });
    expect(report.errors.some((e) => e.kind === 'drain' && e.error === 'scope DO unreachable')).toBe(true);
  });

  it('bounds concurrency', async () => {
    const conns = Array.from({ length: 20 }, () => ({ id: cid(), provider: 'scrive', revokedAt: null }));
    let inFlight = 0;
    let peak = 0;
    const sweeper: ConnectorSweeper = async () => {
      inFlight += 1;
      peak = Math.max(peak, inFlight);
      await Promise.resolve();
      await Promise.resolve();
      inFlight -= 1;
    };
    const report = await runPlatformSweep(fakeHost({ connections: conns }), {
      actor: ACTOR,
      fetch: FETCH,
      sweepers: { scrive: sweeper },
      concurrency: 4,
      drainRetries: false,
    });
    expect(report.connectionsSwept).toBe(20);
    expect(peak).toBeLessThanOrEqual(4);
    expect(peak).toBeGreaterThan(1); // it did run in parallel, not serially
  });

  it('drainRetries: false sweeps only connectors', async () => {
    let drainCalled = false;
    const host = fakeHost({
      scopes: [{ id: sid(), tenantId: T }],
      connections: [{ id: cid(), provider: 'scrive', revokedAt: null }],
      drainDue: async () => {
        drainCalled = true;
        return { attempted: 0, delivered: 0, retrying: 0, deadLettered: 0 };
      },
    });
    const report = await runPlatformSweep(host, {
      actor: ACTOR,
      fetch: FETCH,
      sweepers: { scrive: async () => {} },
      drainRetries: false,
    });
    expect(drainCalled).toBe(false);
    expect(report.scopesDrained).toBe(0);
    expect(report.connectionsSwept).toBe(1);
  });
});

describe('runPlatformSweep — migration reconciliation (§5.3, #49)', () => {
  /** A directory row with just the fields the phase reads, ULID-shaped ids. */
  function row(over: Partial<Scope>): Scope {
    const id = scopeId.parse(genId());
    return {
      id,
      tenantId: T,
      slug: `s-${id.toLowerCase()}`,
      status: 'active',
      vertical: null,
      schemaVersion: '0',
      migrationFailure: null,
      forkedFrom: null,
      ...over,
    } as Scope;
  }

  const failed = (attempts: number, lastAttemptAt: string): MigrationFailure =>
    ({ version: '@v/m@0002-broken', error: 'boom', attempts, lastAttemptAt }) as MigrationFailure;

  const LONG_AGO = '2020-01-01T00:00:00.000Z';

  /** A host with the migration affordances; drain/connection surfaces are inert unless given. */
  function migHost(opts: {
    frontier: number;
    scopes: Scope[];
    migrateScope?: (t: string, s: string) => Promise<MigrateScopeOutcome>;
    drainDue?: (t: string, s: string) => Promise<{ attempted: number; delivered: number; retrying: number; deadLettered: number }>;
  }): ScopeHost {
    return {
      admin: {
        listScopes: async () => opts.scopes,
        listConnections: async () => [],
      },
      migrationFrontier: () => ({ total: opts.frontier }),
      migrateScope: opts.migrateScope ?? (async () => ({ status: 'noop' }) as const),
      drainDue:
        opts.drainDue ??
        (async () => ({ attempted: 0, delivered: 0, retrying: 0, deadLettered: 0 })),
    } as unknown as ScopeHost;
  }

  const run = (host: ScopeHost, extra: object = {}) =>
    runPlatformSweep(host, {
      actor: ACTOR,
      fetch: FETCH,
      sweepers: {},
      migrationBackoff: { baseDelayMs: 0 }, // deterministic: every failed scope is due
      ...extra,
    });

  it('walks the directory and wakes exactly the stragglers, reporting §5.3 numbers', async () => {
    const current = [row({ schemaVersion: '3' }), row({ schemaVersion: '4' })];
    const pending = row({ schemaVersion: '1' }); // behind, never failed — never woken
    const broken = row({ schemaVersion: '2', migrationFailure: failed(1, LONG_AGO) });
    const attempted: string[] = [];
    const host = migHost({
      frontier: 3,
      scopes: [...current, pending, broken],
      migrateScope: async (_t, s) => {
        attempted.push(s);
        if (s === broken.id) return { status: 'failed', failure: { version: '@v/m@0002-broken', error: 'still boom' } };
        return { status: 'migrated', schemaVersion: '3' };
      },
    });

    const report = await run(host);

    expect(attempted.sort()).toEqual([pending.id, broken.id].sort()); // up-to-date scopes untouched
    expect(report.migrations).toMatchObject({
      release: '3',
      total: 4,
      migrated: 3, // 2 already there + the repaired straggler
      pending: 0,
      failed: 1,
      complete: false,
      attempted: 2,
      repaired: 1,
      deferred: 0,
      noops: 0,
    });
    expect(report.migrations?.summary).toBe('release 3: 3/4 migrated, 0 pending, 1 failed');
    expect(report.errors).toEqual([]);
  });

  // A frontier of 0 is the hosted control plane, or a host whose modules declare only derived
  // migrations: the figures would call every scope migrated, and the retry is still owed.
  it('a host with no frontier reports no figures, and still retries a recorded failure', async () => {
    const attempted: string[] = [];
    const failed = row({
      schemaVersion: '0',
      migrationFailure: { version: 'search/1', error: 'boom', attempts: 1, lastAttemptAt: instant.parse('2020-01-01T00:00:00.000Z') },
    });
    const host = migHost({
      frontier: 0,
      scopes: [row({ schemaVersion: '0' }), failed],
      migrateScope: async (_t, s) => {
        attempted.push(s);
        return { status: 'noop' };
      },
    });

    const report = await run(host);

    expect(report.migrations).toBeNull();
    expect(attempted).toEqual([failed.id]);
  });

  it('failure is per-scope: one refusing scope neither sinks the pass nor blocks the rest', async () => {
    const unreachable = row({ schemaVersion: '0' });
    const fine = row({ schemaVersion: '0' });
    const host = migHost({
      frontier: 1,
      scopes: [unreachable, fine],
      migrateScope: async (_t, s) => {
        if (s === unreachable.id) throw new Error('scope DO unreachable');
        return { status: 'migrated', schemaVersion: '1' };
      },
    });
    const report = await run(host);
    expect(report.errors).toContainEqual({
      kind: 'migrate',
      id: unreachable.id,
      error: 'scope DO unreachable',
    });
    expect(report.migrations?.repaired).toBe(1);
    // The scope that threw keeps its directory classification — pending, not failed.
    expect(report.migrations?.pending).toBe(1);
  });

  it('a scope this pass left failed is skipped by the drain phase — it fails closed anyway', async () => {
    const broken = row({ schemaVersion: '0', migrationFailure: failed(1, LONG_AGO) });
    const healthy = row({ schemaVersion: '1' });
    const drained: string[] = [];
    const host = migHost({
      frontier: 1,
      scopes: [broken, healthy],
      migrateScope: async () => ({
        status: 'failed',
        failure: { version: '@v/m@0002-broken', error: 'boom' },
      }),
      drainDue: async (_t, s) => {
        drained.push(s);
        return { attempted: 0, delivered: 0, retrying: 0, deadLettered: 0 };
      },
    });
    await run(host);
    expect(drained).toEqual([healthy.id]);
  });

  /**
   * #1840: the platform-intent drain says how many ACTIVE scopes it stepped over, so the
   * fleet pending count can say it is a floor. Counted where it steps over them — not from
   * `migrations.failed`, whose fleet also holds `provisioning` scopes the drain never visits.
   */
  describe('the platform-intent drain counts what it stepped over (#1840)', () => {
    const hostOf = (scopes: Scope[]): ScopeHost => {
      const base = migHost({
        frontier: 1,
        scopes,
        migrateScope: async () => ({ status: 'failed', failure: { version: '@v/m@0002-broken', error: 'boom' } }),
      });
      // The drain lists `status: 'active'` — honour the filter, as a real directory does.
      return {
        ...base,
        admin: {
          ...base.admin,
          listScopes: async (_a: unknown, f?: { status?: string | string[] }) =>
            f?.status ? scopes.filter((s) => [f.status].flat().includes(s.status)) : scopes,
        },
      } as unknown as ScopeHost;
    };
    const drain = async () => ({ drained: 0, done: 0, failed: 0, pending: 0, attempted: [] });

    it('an active scope whose migration failed is counted as skipped', async () => {
      const broken = row({ schemaVersion: '0', migrationFailure: failed(1, LONG_AGO) });
      const report = await run(hostOf([broken, row({ schemaVersion: '1' })]), { drainPlatformRequestsFn: drain });
      expect(report.platformRequestTotals.skipped).toBe(1);
    });

    it('a failed PROVISIONING scope is not — the drain never visits it, so nothing is missing', async () => {
      const provisioning = row({ status: 'provisioning', schemaVersion: '0', migrationFailure: failed(1, LONG_AGO) });
      const report = await run(hostOf([provisioning, row({ schemaVersion: '1' })]), { drainPlatformRequestsFn: drain });
      expect(report.migrations?.failed).toBe(1); // the old signal would have read this as a gap
      expect(report.platformRequestTotals.skipped).toBe(0);
    });
  });

  it('backs off: a freshly-failed scope is deferred until its window elapses', async () => {
    const justFailed = row({
      schemaVersion: '0',
      migrationFailure: failed(1, new Date().toISOString()),
    });
    let calls = 0;
    const host = migHost({
      frontier: 1,
      scopes: [justFailed],
      migrateScope: async () => {
        calls += 1;
        return { status: 'migrated', schemaVersion: '1' };
      },
    });
    const report = await run(host, { migrationBackoff: { baseDelayMs: 60_000 } });
    expect(calls).toBe(0);
    expect(report.migrations).toMatchObject({ attempted: 0, deferred: 1, failed: 1 });
    // The same scope with its window long past IS retried.
    const again = await run(
      migHost({
        frontier: 1,
        scopes: [row({ schemaVersion: '0', migrationFailure: failed(1, LONG_AGO) })],
        migrateScope: async () => {
          return { status: 'migrated', schemaVersion: '1' };
        },
      }),
      { migrationBackoff: { baseDelayMs: 60_000 } },
    );
    expect(again.migrations).toMatchObject({ attempted: 1, repaired: 1, deferred: 0 });
  });

  it('flags past the threshold and pages through onMigrationsFlagged', async () => {
    // Two prior failures; this pass's third crosses the default threshold (3).
    const chronic = row({ schemaVersion: '0', migrationFailure: failed(2, LONG_AGO) });
    const fresh = row({ schemaVersion: '0' }); // fails for the first time — not flagged
    const paged: MigrationStraggler[][] = [];
    const host = migHost({
      frontier: 1,
      scopes: [chronic, fresh],
      migrateScope: async () => ({
        status: 'failed',
        failure: { version: '@v/m@0002-broken', error: 'boom' },
      }),
    });
    const report = await run(host, { onMigrationsFlagged: (f: MigrationStraggler[]) => void paged.push(f) });
    expect(paged).toHaveLength(1);
    expect(paged[0]!.map((s) => s.scopeId)).toEqual([chronic.id]);
    const flaggedRow = report.migrations?.stragglers.find((s) => s.scopeId === chronic.id);
    expect(flaggedRow).toMatchObject({ state: 'failed', flagged: true });
    expect(flaggedRow?.failure?.attempts).toBe(3);
    expect(report.migrations?.stragglers.find((s) => s.scopeId === fresh.id)?.flagged).toBe(false);
  });

  it('a throwing pager is recorded, never sinks the pass', async () => {
    const chronic = row({ schemaVersion: '0', migrationFailure: failed(5, LONG_AGO) });
    const host = migHost({
      frontier: 1,
      scopes: [chronic],
      migrateScope: async () => ({
        status: 'failed',
        failure: { version: '@v/m@0002-broken', error: 'boom' },
      }),
    });
    const report = await run(host, {
      onMigrationsFlagged: () => {
        throw new Error('pager down');
      },
    });
    expect(report.migrations?.failed).toBe(1);
    expect(report.errors).toContainEqual({
      kind: 'migrate',
      id: 'onMigrationsFlagged',
      error: 'pager down',
    });
  });

  it('a noop outcome leaves the classification alone — a foreign host repairs nothing', async () => {
    // The control plane sweeping a fleet whose modules run in vertical
    // deployments: everything is "behind" its OWN frontier, nothing is this
    // host's to migrate, and above all nothing gets cleared.
    const foreign = row({ schemaVersion: '0', migrationFailure: failed(1, LONG_AGO) });
    const host = migHost({ frontier: 1, scopes: [foreign] }); // default migrateScope → noop
    const report = await run(host);
    expect(report.migrations).toMatchObject({ attempted: 1, noops: 1, repaired: 0, failed: 1 });
  });

  it('forks and non-live scopes are not fleet: never woken, never counted', async () => {
    const primary = row({ schemaVersion: '2' });
    const fork = row({ schemaVersion: '0', forkedFrom: primary.id });
    const suspended = row({ schemaVersion: '0', status: 'suspended' });
    const attempted: string[] = [];
    const host = migHost({
      frontier: 2,
      scopes: [primary, fork, suspended],
      migrateScope: async (_t, s) => {
        attempted.push(s);
        return { status: 'migrated', schemaVersion: '2' };
      },
    });
    const report = await run(host);
    expect(attempted).toEqual([]);
    expect(report.migrations).toMatchObject({ total: 1, migrated: 1, complete: true });
    expect(report.migrations?.summary).toBe('release 2: 1/1 migrated, 0 pending, 0 failed');
  });

  it('reconcileMigrations: false and a pre-#49 host both yield migrations: null', async () => {
    const off = await run(migHost({ frontier: 1, scopes: [row({})] }), {
      reconcileMigrations: false,
    });
    expect(off.migrations).toBeNull();
    // The original fake host has no migrateScope — the phase steps aside.
    const legacy = await runPlatformSweep(fakeHost({}), { actor: ACTOR, fetch: FETCH, sweepers: {} });
    expect(legacy.migrations).toBeNull();
  });
});

describe('runPlatformSweep — recurring schedules (#383)', () => {
  const SCHED_MOD = '@test/sched';
  type SchedScope = { id: ReturnType<typeof sid>; forkedFrom: string | null; kind?: string };
  function schedHost(opts: {
    scopes: SchedScope[];
    run: ScopeHost['runDueSchedules'];
    schedules?: { moduleId: string; schedules: { operation: string }[] }[];
    freshness?: (moduleId: string, tenantId: string, scopeId: string) => Promise<{ checks: [] }>;
  }): ScopeHost {
    return {
      ...(opts.freshness
        ? {
            registeredFreshness: () => [{ moduleId: SCHED_MOD, freshness: [{ eventType: 'x', withinMinutes: 60 }] }],
            checkFreshness: opts.freshness,
          }
        : {}),
      admin: {
        listScopes: async () =>
          opts.scopes.map((s) => ({ ...s, tenantId: T, status: 'active' })),
        listConnections: async () => [],
      },
      drainDue: async () => ({ attempted: 0, delivered: 0, retrying: 0, deadLettered: 0 }),
      registeredSchedules: () =>
        opts.schedules ?? [{ moduleId: SCHED_MOD, schedules: [{ operation: 'sched/tick' }] }],
      runDueSchedules: opts.run,
    } as unknown as ScopeHost;
  }
  const opts = (o?: Partial<Parameters<typeof runPlatformSweep>[1]>) => ({
    actor: ACTOR,
    fetch: FETCH,
    sweepers: {},
    drainRetries: false as const,
    gcSnapshots: false as const,
    reconcileMigrations: false as const,
    ...o,
  });

  it('runs due schedules per live scope and aggregates the report', async () => {
    const host = schedHost({
      scopes: [{ id: sid(), forkedFrom: null }, { id: sid(), forkedFrom: null }],
      run: async () => ({ fired: 1, skipped: 0, failed: 0, errors: [] }),
    });
    const report = await runPlatformSweep(host, opts());
    expect(report.schedules).toEqual({ scopes: 2, fired: 2, skipped: 0, failed: 0 });
    expect(report.errors).toEqual([]);
  });

  it('records one row per schedule that ran; a schedule not due has none outside the scope\'s pulse (#1232)', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(Date.UTC(2026, 0, 1, 10, 5, 0)); // 5 minutes into a pulse period: outside the window
    const scope = sid();
    const recorded: import('../src/scope-host.js').SweepRunInput[] = [];
    const host = schedHost({
      scopes: [{ id: scope, forkedFrom: null }],
      run: async () => ({
        fired: 1,
        skipped: 1,
        failed: 1,
        errors: [{ operation: 'sched/broken', error: 'operation threw' }],
        runs: [
          { operation: 'sched/tick', outcome: 'ok' },
          { operation: 'sched/rest', outcome: 'skipped' },
          { operation: 'sched/broken', outcome: 'failed' },
        ],
      }),
    });
    await runPlatformSweep(host, opts({ recordSweepRun: async (e) => void recorded.push(e) }));
    const byOp = new Map(recorded.map((e) => [e.operation, e]));
    expect(byOp.get('sched/tick')).toMatchObject({
      kind: 'schedule',
      unit: `${scope}:sched/tick`,
      outcome: 'ok',
      tenantId: T,
      scopeId: scope,
    });
    expect(byOp.get('sched/broken')).toMatchObject({ outcome: 'failed', error: 'operation threw' });
    // A report from a pre-widening host (no `runs`) records nothing - additive, never a crash.
    recorded.length = 0;
    await runPlatformSweep(
      schedHost({ scopes: [{ id: sid(), forkedFrom: null }], run: async () => ({ fired: 1, skipped: 0, failed: 0, errors: [] }) }),
      opts({ recordSweepRun: async (e) => void recorded.push(e) }),
    );
    expect(recorded).toEqual([]);
    // A host that reports a not-due schedule leaves one pulse row inside the window — and a switched-off scope all of its rows.
    const idle = { fired: 0, skipped: 2, failed: 0, errors: [], runs: [{ operation: 'a/x', outcome: 'skipped' as const }, { operation: 'a/y', outcome: 'skipped' as const }] };
    await runPlatformSweep(schedHost({ scopes: [{ id: sid(), forkedFrom: null }], run: async () => idle }), opts({ recordSweepRun: async (e) => void recorded.push(e) }));
    expect(recorded).toEqual([]);
    vi.setSystemTime(Date.UTC(2026, 0, 1, 10, 10, 30));
    await runPlatformSweep(schedHost({ scopes: [{ id: sid(), forkedFrom: null }], run: async () => idle }), opts({ recordSweepRun: async (e) => void recorded.push(e) }));
    expect(recorded).toHaveLength(1);
    recorded.length = 0;
    await runPlatformSweep(
      schedHost({ scopes: [{ id: sid(), forkedFrom: null }], run: async () => ({ ...idle, switchedOff: true as const }) }),
      opts({ recordSweepRun: async (e) => void recorded.push(e) }),
    );
    expect(recorded.map((e) => e.outcome)).toEqual(['skipped', 'skipped']);
    // A current host reports no not-due run, only the count: the pulse still lands, once, from the declared schedule.
    const counted = { fired: 0, skipped: 2, failed: 0, errors: [], runs: [] };
    recorded.length = 0;
    await runPlatformSweep(schedHost({ scopes: [{ id: sid(), forkedFrom: null }], run: async () => counted }), opts({ recordSweepRun: async (e) => void recorded.push(e) }));
    expect(recorded).toHaveLength(1);
    expect(recorded[0]).toMatchObject({ kind: 'schedule', outcome: 'skipped' });
    vi.setSystemTime(Date.UTC(2026, 0, 1, 10, 15, 0)); // outside the window: nothing
    recorded.length = 0;
    await runPlatformSweep(schedHost({ scopes: [{ id: sid(), forkedFrom: null }], run: async () => counted }), opts({ recordSweepRun: async (e) => void recorded.push(e) }));
    expect(recorded).toEqual([]);
    vi.useRealTimers();
  });

  it('labels each skipped run by its own reason, and names the queue only for a deferred purge', async () => {
    const recorded: import('../src/scope-host.js').SweepRunInput[] = [];
    const host = schedHost({
      scopes: [{ id: sid(), forkedFrom: null }],
      // A mixed pass: the lifecycle refused one fire mid-pass, so the report's own flag says held.
      run: async () => ({
        fired: 0, skipped: 2, failed: 0, errors: [], lifecycleHeld: true as const, deferred: 1,
        runs: [{ operation: 'p/purge', outcome: 'skipped' as const, reason: 'deferred' as const }, { operation: 'p/tick', outcome: 'skipped' as const, reason: 'lifecycle' as const }],
      }),
    });
    await runPlatformSweep(host, opts({ recordSweepRun: async (e) => void recorded.push(e) }));
    expect(Object.fromEntries(recorded.map((e) => [e.operation, e.error]))).toEqual({
      'p/purge': 'deferred: the platform-request queue is full',
      'p/tick': "held by the scope's lifecycle",
    });
  });

  it('never fires a schedule on a fork/snapshot (forkedFrom set)', async () => {
    const calls: string[] = [];
    const host = schedHost({
      scopes: [{ id: sid(), forkedFrom: null }, { id: sid(), forkedFrom: 'origin' }],
      run: async (_m, _t, s) => {
        calls.push(s);
        return { fired: 1, skipped: 0, failed: 0, errors: [] };
      },
    });
    const report = await runPlatformSweep(host, opts());
    expect(calls).toHaveLength(1); // the primary only
    expect(report.schedules).toEqual({ scopes: 1, fired: 1, skipped: 0, failed: 0 });
  });

  // #2005: lineage alone let a clean-room preview through — `kind: 'preview'` with no source.
  it('never fires a schedule, or checks freshness, on a clean-room preview (no forkedFrom)', async () => {
    const primary = sid();
    const calls: string[] = [];
    const checked: string[] = [];
    const host = schedHost({
      scopes: [
        { id: primary, forkedFrom: null, kind: 'app' },
        { id: sid(), forkedFrom: null, kind: 'preview' },
      ],
      run: async (_m, _t, s) => {
        calls.push(s);
        return { fired: 1, skipped: 0, failed: 0, errors: [] };
      },
      freshness: async (_m, _t, s) => {
        checked.push(s);
        return { checks: [] };
      },
    });
    const report = await runPlatformSweep(host, opts());
    // Twin: the primary beside it fires and is checked, so the filter is not simply empty.
    expect(calls).toEqual([primary]);
    expect(checked).toEqual([primary]);
    expect(report.schedules).toEqual({ scopes: 1, fired: 1, skipped: 0, failed: 0 });
  });

  it('records a per-schedule failure and steps over it, never sinking the pass', async () => {
    const host = schedHost({
      scopes: [{ id: sid(), forkedFrom: null }],
      run: async () => ({
        fired: 0,
        skipped: 0,
        failed: 2,
        errors: [{ operation: 'sched/tick', error: 'boom' }, { operation: 'sched/purge (note:n-1)', error: 'in use' }],
      }),
    });
    const report = await runPlatformSweep(host, opts());
    expect(report.schedules).toEqual({ scopes: 1, fired: 0, skipped: 0, failed: 2 });
    // The name is the declared operation, without the entity a purge failed on.
    expect(report.errors).toEqual([
      { kind: 'schedule', id: expect.stringContaining(':sched/tick'), name: 'sched/tick', error: 'boom' },
      { kind: 'schedule', id: expect.stringContaining(':sched/purge (note:n-1)'), name: 'sched/purge', error: 'in use' },
    ]);
  });

  it('a throw from runDueSchedules is caught, recorded, and does not abort', async () => {
    const host = schedHost({
      scopes: [{ id: sid(), forkedFrom: null }],
      run: async () => {
        throw new Error('DO unreachable');
      },
    });
    const report = await runPlatformSweep(host, opts());
    expect(report.errors).toEqual([
      { kind: 'schedule', id: expect.stringContaining(`:${SCHED_MOD}`), name: SCHED_MOD, error: 'DO unreachable' },
    ]);
  });

  // #2517: nothing drains between two modules' schedules on a scope, so each call is told what the
  // purge runs of the calls before it on THAT scope enqueued; and only purge runs count.
  it('carries the purge requests of a scope\'s earlier modules into each later call, and reports deferred runs', async () => {
    const a = sid();
    const b = sid();
    const seen: { scope: string; module: string; earlier: number | undefined }[] = [];
    const answers: Record<string, ScheduleRunReport> = {
      // Ordinary requests only: they defer nothing, so they are not carried.
      '@test/first': { fired: 1, skipped: 0, failed: 0, errors: [], platformRequests: 5 },
      '@test/second': { fired: 1, skipped: 0, failed: 0, errors: [], platformRequests: 7, purgeRequests: 3 },
      '@test/third': { fired: 0, skipped: 1, failed: 0, errors: [], purgeRequests: 2, deferred: 1 },
      '@test/fourth': { fired: 0, skipped: 1, failed: 0, errors: [], deferred: 1 },
    };
    const host = schedHost({
      scopes: [{ id: a, forkedFrom: null }, { id: b, forkedFrom: null }],
      schedules: Object.keys(answers).map((moduleId) => ({ moduleId, schedules: [{ operation: `${moduleId}/x` }] })),
      run: async (m, _t, s, tick) => {
        seen.push({ scope: s, module: m, earlier: tick?.earlierPurgeRequests });
        return answers[m]!;
      },
    });
    const report = await runPlatformSweep(host, opts());
    for (const scope of [a, b]) {
      // Each scope starts at zero: one scope's purges never defer another's.
      expect(seen.filter((e) => e.scope === scope).map((e) => [e.module, e.earlier])).toEqual([
        ['@test/first', 0],
        ['@test/second', 0],
        ['@test/third', 3],
        ['@test/fourth', 5],
      ]);
    }
    expect(report.schedules).toMatchObject({ fired: 4, skipped: 4, failed: 0, deferred: 4 });
  });

  it('twin: a pass that defers nothing reports no deferred count', async () => {
    const host = schedHost({
      scopes: [{ id: sid(), forkedFrom: null }],
      run: async () => ({ fired: 1, skipped: 0, failed: 0, errors: [] }),
    });
    const report = await runPlatformSweep(host, opts());
    expect(report.schedules).toEqual({ scopes: 1, fired: 1, skipped: 0, failed: 0 });
  });

  describe('a scope whose schedules enqueued platform requests is drained again (#2431)', () => {
    const quiet: PlatformRequestDrain = { drained: 0, done: 0, failed: 0, pending: 0, attempted: [] };

    /**
     * Two primaries: `sending`'s schedules enqueue `sendingRequests`, `idle`'s none. `drains` answers
     * each scope's drains in order, then `quiet`; `timeline` records the order of every drain and
     * schedule pass.
     */
    function redrainCase(drains: Partial<Record<'sending' | 'idle', (PlatformRequestDrain | Error)[]>> = {}, sendingRequests = 2) {
      const sending = sid();
      const idle = sid();
      const name = (s: string) => (s === sending ? 'sending' : 'idle');
      const timeline: string[] = [];
      const drainOpts: { skip?: readonly string[] }[] = [];
      const host = schedHost({
        scopes: [{ id: sending, forkedFrom: null }, { id: idle, forkedFrom: null }],
        run: async (_m, _t, s) => {
          timeline.push(`run:${name(s)}`);
          return s === sending && sendingRequests > 0
            ? { fired: 1, skipped: 0, failed: 0, errors: [], platformRequests: sendingRequests }
            : { fired: 1, skipped: 0, failed: 0, errors: [] };
        },
      });
      const drainPlatformRequestsFn = async (
        _t: string,
        s: string,
        o?: { skip?: readonly string[] },
      ): Promise<PlatformRequestDrain> => {
        timeline.push(`drain:${name(s)}`);
        if (s === sending) drainOpts.push(o ?? {});
        const answer = drains[name(s)]?.shift() ?? quiet;
        if (answer instanceof Error) throw answer;
        return answer;
      };
      return { sending, idle, host, timeline, drainOpts, drainPlatformRequestsFn };
    }

    it('drains it once more right after its schedules, and drains nothing else again', async () => {
      const c = redrainCase();
      const report = await runPlatformSweep(c.host, opts({ drainPlatformRequestsFn: c.drainPlatformRequestsFn }));
      expect(report.schedules).toEqual({ scopes: 2, fired: 2, skipped: 0, failed: 0, platformRequests: 2 });
      // The drain phase reaches both, then each scope's schedules run once; only `sending` is
      // drained again, after its own schedules, and nothing runs after that drain.
      expect(c.timeline.filter((e) => e.startsWith('drain:')).sort()).toEqual(['drain:idle', 'drain:sending', 'drain:sending']);
      expect(c.timeline.filter((e) => e.startsWith('run:')).sort()).toEqual(['run:idle', 'run:sending']);
      expect(c.timeline.indexOf('run:sending')).toBeGreaterThan(c.timeline.indexOf('drain:sending'));
      expect(c.timeline.at(-1)).toBe('drain:sending');
      expect(report.errors).toEqual([]);
    });

    it('drains a scope left to the net once, after its schedules enqueued requests; one that enqueued none is not drained', async () => {
      const c = redrainCase();
      const g = withFreshGauge(c.host);
      const report = await runPlatformSweep(g.host, opts({
        drainPlatformRequestsFn: c.drainPlatformRequestsFn, platformRequestsLeftToNet: () => true, storageGauge: g.storageGauge,
      }));
      expect(report.platformRequestNetLeft).toBe(2);
      // The intent phase drains neither; the schedule phase drains `sending` once, with nothing to skip.
      expect(c.timeline.filter((e) => e.startsWith('drain:'))).toEqual(['drain:sending']);
      expect(c.timeline.indexOf('drain:sending')).toBeGreaterThan(c.timeline.indexOf('run:sending'));
      expect(c.drainOpts).toEqual([{}]);
      expect(report.platformRequestNetDrainedAfterSchedules).toBe(1);
      expect(report.errors).toEqual([]);

      // Its deployment does not hold it: named as the intent phase's first drain would name it, never an error.
      const held = redrainCase({ sending: [new ScopeNotHeld('the scope is not held here')] });
      const gh = withFreshGauge(held.host);
      const notHeld = await runPlatformSweep(gh.host, opts({
        drainPlatformRequestsFn: held.drainPlatformRequestsFn, platformRequestsLeftToNet: () => true, storageGauge: gh.storageGauge,
      }));
      expect(notHeld.platformRequestNotHeld).toEqual([{ tenantId: T, scopeId: held.sending }]);
      expect(notHeld.errors.filter((e) => e.kind === 'platform-request')).toEqual([]);
    });

    it('a pass whose schedules enqueue nothing drains each scope once, and reports no count (the twin)', async () => {
      const c = redrainCase({}, 0);
      const report = await runPlatformSweep(c.host, opts({ drainPlatformRequestsFn: c.drainPlatformRequestsFn }));
      expect(c.timeline.filter((e) => e.startsWith('drain:')).sort()).toEqual(['drain:idle', 'drain:sending']);
      expect(report.schedules).toEqual({ scopes: 2, fired: 2, skipped: 0, failed: 0 });
    });

    it('tells the second drain to skip every intent the first one tried, so none spends two attempts in a pass', async () => {
      const c = redrainCase({
        sending: [{ drained: 2, done: 1, failed: 0, pending: 1, attempted: ['a', 'b'] }, { drained: 2, done: 2, failed: 0, pending: 0, attempted: [] }],
      });
      await runPlatformSweep(c.host, opts({ drainPlatformRequestsFn: c.drainPlatformRequestsFn }));
      expect(c.drainOpts).toEqual([{}, { skip: ['a', 'b'] }]);
    });

    it("adds the second drain's new intents to the first's, and stands on its unsettleable", async () => {
      const c = redrainCase({
        // First: one intent left pending and one row nothing can settle. Second: it skipped that
        // pending intent, so it ran only the schedules' two; the unsettleable row is still listed.
        sending: [
          { drained: 1, done: 0, failed: 0, pending: 1, attempted: ['a'], unsettleable: { count: 1, ids: ['x'] } },
          { drained: 2, done: 2, failed: 0, pending: 0, attempted: [], unsettleable: { count: 1, ids: ['x'] } },
        ],
      });
      const report = await runPlatformSweep(c.host, opts({ drainPlatformRequestsFn: c.drainPlatformRequestsFn }));
      expect(report.platformRequestTotals).toEqual({
        scopes: 1, // once, though drained twice
        drained: 3, // three distinct intents, none counted twice
        done: 2,
        failed: 0,
        pending: 1, // the one the first drain left, untouched by the second
        skipped: 0,
        unreachable: 0,
        unsettleable: 1,
      });
      expect(report.platformRequestUnsettleable).toEqual([{ tenantId: T, scopeId: c.sending, count: 1, ids: ['x'] }]);
    });

    it('a second drain that settles the unsettleable row leaves no per-scope list behind', async () => {
      const c = redrainCase({
        sending: [{ ...quiet, unsettleable: { count: 2, ids: ['x', null] } }, { drained: 2, done: 2, failed: 0, pending: 0, attempted: [] }],
      });
      const report = await runPlatformSweep(c.host, opts({ drainPlatformRequestsFn: c.drainPlatformRequestsFn }));
      expect(report.platformRequestTotals).toMatchObject({ scopes: 1, drained: 2, done: 2, pending: 0, unsettleable: 0 });
      expect('platformRequestUnsettleable' in report).toBe(false);
    });

    it('leaves a scope the drain phase could not reach, or whose drain threw, for the next pass', async () => {
      for (const first of [{ ...quiet, unreachable: true }, new Error('vertical down')]) {
        const c = redrainCase({ sending: [first, { drained: 2, done: 2, failed: 0, pending: 0, attempted: [] }] });
        const report = await runPlatformSweep(c.host, opts({ drainPlatformRequestsFn: c.drainPlatformRequestsFn }));
        expect(c.timeline.filter((e) => e === 'drain:sending')).toHaveLength(1);
        // Its schedules still ran, and still say what waits.
        expect(report.schedules?.platformRequests).toBe(2);
        expect(report.platformRequestTotals.done).toBe(0);
      }
    });

    it('a second drain that reaches no deployment leaves the first drain’s figures standing, and is an error, not unreachable', async () => {
      const c = redrainCase({
        sending: [
          { drained: 0, done: 0, failed: 0, pending: 5, attempted: [], unsettleable: { count: 1, ids: ['x'] } },
          { ...quiet, unreachable: true },
        ],
      });
      const report = await runPlatformSweep(c.host, opts({ drainPlatformRequestsFn: c.drainPlatformRequestsFn }));
      expect(c.timeline.filter((e) => e === 'drain:sending')).toHaveLength(2);
      // It saw no queue, so it says nothing about one: the first drain's queue is the pass's. The
      // first drain reached the scope, so `unreachable` stays a count of scopes no drain reached;
      // what the schedules enqueued is missing from the totals, and `errors` says so.
      expect(report.platformRequestTotals).toMatchObject({ pending: 5, unsettleable: 1, unreachable: 0 });
      expect(report.platformRequestUnsettleable).toEqual([{ tenantId: T, scopeId: c.sending, count: 1, ids: ['x'] }]);
      expect(report.errors).toEqual([
        { kind: 'platform-request', id: c.sending, error: expect.stringContaining('second drain of this pass reached no deployment'), own: true },
      ]);
    });

    it('a second drain that reaches its deployment counts nothing unreachable (the twin)', async () => {
      const c = redrainCase({ sending: [{ ...quiet, pending: 1 }, { drained: 2, done: 2, failed: 0, pending: 0, attempted: [] }] });
      const report = await runPlatformSweep(c.host, opts({ drainPlatformRequestsFn: c.drainPlatformRequestsFn }));
      expect(report.platformRequestTotals).toMatchObject({ pending: 1, done: 2, unreachable: 0 });
      expect(report.errors).toEqual([]);
    });

    it('records a second drain that throws, and the pass goes on', async () => {
      const c = redrainCase({ sending: [{ drained: 1, done: 1, failed: 0, pending: 0, attempted: [] }, Object.assign(new Error('vertical down'), { status: 502 })] });
      const report = await runPlatformSweep(c.host, opts({ drainPlatformRequestsFn: c.drainPlatformRequestsFn }));
      expect(report.errors).toEqual([{ kind: 'platform-request', id: c.sending, error: 'vertical down', status: 502 }]);
      // The first drain's figures stand.
      expect(report.platformRequestTotals).toMatchObject({ scopes: 1, drained: 1, done: 1 });
    });

    it('without a drain fn, the schedules still report what waits and nothing is drained', async () => {
      const c = redrainCase();
      const report = await runPlatformSweep(c.host, opts());
      expect(report.schedules?.platformRequests).toBe(2);
      expect(c.timeline.some((e) => e.startsWith('drain:'))).toBe(false);
    });
  });

  it('runSchedules: false and a pre-#383 host both yield schedules: null', async () => {
    const host = schedHost({
      scopes: [{ id: sid(), forkedFrom: null }],
      run: async () => ({ fired: 1, skipped: 0, failed: 0, errors: [] }),
    });
    expect((await runPlatformSweep(host, opts({ runSchedules: false }))).schedules).toBeNull();
    // The original fake host has no registeredSchedules — the phase steps aside.
    const legacy = await runPlatformSweep(fakeHost({}), { actor: ACTOR, fetch: FETCH, sweepers: {} });
    expect(legacy.schedules).toBeNull();
  });
});

describe('startPlatformSweeper', () => {
  /** A hand-driven clock: startPlatformSweeper reschedules via these, so a test owns the cadence. */
  function fakeClock() {
    let seq = 0;
    const pending = new Map<number, () => void>();
    return {
      setTimer: (cb: () => void) => {
        const id = ++seq;
        pending.set(id, cb);
        return id;
      },
      clearTimer: (h: unknown) => pending.delete(h as number),
      /** Fire the one scheduled callback and let its async body fully settle. */
      async fire() {
        const [id, cb] = [...pending.entries()][0]!;
        pending.delete(id);
        cb();
        // A real macrotask boundary drains the pass's entire microtask chain
        // (all awaits resolve via microtasks) before returning.
        await new Promise((r) => setTimeout(r, 0));
      },
      count: () => pending.size,
    };
  }

  it('runs a pass per tick, reschedules only after it settles, and stops cleanly', async () => {
    const clock = fakeClock();
    const host = fakeHost({ connections: [{ id: cid(), provider: 'scrive', revokedAt: null }] });
    const passes: number[] = [];
    const handle = startPlatformSweeper(host, {
      actor: ACTOR,
      fetch: FETCH,
      sweepers: { scrive: async () => {} },
      intervalMs: 1000,
      onPass: (o) => passes.push('error' in o ? -1 : o.connectionsSwept),
      setTimer: clock.setTimer,
      clearTimer: clock.clearTimer,
    });

    // One timer is armed, nothing has run yet.
    expect(clock.count()).toBe(1);
    expect(passes).toEqual([]);

    await clock.fire(); // first pass
    expect(passes).toEqual([1]);
    expect(clock.count()).toBe(1); // rescheduled exactly one, no overlap

    await clock.fire(); // second pass
    expect(passes).toEqual([1, 1]);

    handle.stop();
    expect(clock.count()).toBe(0); // pending timer cancelled
  });

  it('a throwing pass is reported, not fatal, and the loop keeps going', async () => {
    const clock = fakeClock();
    // Make the enumeration itself throw — that is NOT caught inside a pass, so it
    // rejects `runPlatformSweep` and exercises the sweeper's own catch.
    const host = fakeHost({});
    (host.admin as unknown as { listScopes: () => Promise<never> }).listScopes = () => {
      throw new Error('directory unreachable');
    };
    const outcomes: (string | number)[] = [];
    startPlatformSweeper(host, {
      actor: ACTOR,
      fetch: FETCH,
      sweepers: {},
      intervalMs: 1000,
      onPass: (o) => outcomes.push('error' in o ? o.error : o.connectionsSwept),
      setTimer: clock.setTimer,
      clearTimer: clock.clearTimer,
    });
    await clock.fire();
    expect(outcomes).toEqual(['directory unreachable']); // reported, not thrown
    expect(clock.count()).toBe(1); // rescheduled despite the failure
  });
});

describe('runPlatformSweep — reap long-archived scopes (§4.4)', () => {
  /** A directory row carrying the two fields the reap phase reads: status + archivedAt. */
  const archivedRow = (archivedAt: string | null): Scope =>
    ({
      id: scopeId.parse(genId()),
      tenantId: T,
      slug: 's',
      status: 'archived',
      vertical: null,
      schemaVersion: '0',
      migrationFailure: null,
      forkedFrom: null,
      archivedAt,
    }) as Scope;

  /** A host exposing listScopes + admin.reapScope; the reaped ids are captured. */
  function reapHost(scopes: Scope[], reaped: string[]): ScopeHost {
    return {
      admin: {
        listScopes: async () => scopes,
        listConnections: async () => [],
        reapScope: async (_a: unknown, _t: unknown, s: string) => {
          reaped.push(s);
        },
      },
      drainDue: async () => ({ attempted: 0, delivered: 0, retrying: 0, deadLettered: 0 }),
    } as unknown as ScopeHost;
  }

  const OLD = '2020-01-01T00:00:00.000Z';
  const base = { actor: ACTOR, fetch: FETCH, sweepers: {}, drainRetries: false } as const;

  it('is opt-in: no retention window ⇒ the phase never runs', async () => {
    const reaped: string[] = [];
    const report = await runPlatformSweep(reapHost([archivedRow(OLD)], reaped), { ...base });
    expect(reaped).toEqual([]);
    expect(report.archivedScopesReaped).toBe(0);
  });

  it('reaps scopes archived past the window, skips recent ones and null archivedAt', async () => {
    const old = archivedRow(OLD);
    const recent = archivedRow(new Date().toISOString());
    const unknownAge = archivedRow(null); // archived before the column shipped — never auto-reaped
    const reaped: string[] = [];
    const report = await runPlatformSweep(reapHost([old, recent, unknownAge], reaped), {
      ...base,
      reapArchivedAfterDays: 30,
    });
    expect(reaped).toEqual([old.id]);
    expect(report.archivedScopesReaped).toBe(1);
  });

  it('a per-scope reap failure is recorded and stepped over, never fatal', async () => {
    const a = archivedRow(OLD);
    const b = archivedRow(OLD);
    const reaped: string[] = [];
    const host = reapHost([a, b], reaped);
    (host.admin as unknown as { reapScope: unknown }).reapScope = async (
      _actor: unknown,
      _t: unknown,
      s: string,
    ) => {
      if (s === a.id) throw new Error('DO unreachable');
      reaped.push(s);
    };
    const report = await runPlatformSweep(host, { ...base, reapArchivedAfterDays: 0 });
    expect(reaped).toEqual([b.id]); // b still reaped despite a failing
    expect(report.archivedScopesReaped).toBe(1);
    expect(report.errors).toEqual([{ kind: 'reap', id: a.id, error: 'DO unreachable' }]);
  });

  it('reapScopeFn overrides the default (the control-plane orchestrated reap)', async () => {
    const old = archivedRow(OLD);
    const viaFn: string[] = [];
    const report = await runPlatformSweep(reapHost([old], []), {
      ...base,
      reapArchivedAfterDays: 30,
      reapScopeFn: async (_t, s) => {
        viaFn.push(s);
      },
    });
    expect(viaFn).toEqual([old.id]);
    expect(report.archivedScopesReaped).toBe(1);
  });
});

describe('runPlatformSweep — reap deleting tenants (§4.8)', () => {
  const OLD = '2020-01-01T00:00:00.000Z';
  const base = { actor: ACTOR, fetch: FETCH, sweepers: {}, drainRetries: false } as const;

  const tenantRow = (id: string, deletingAt: string | null, status = 'deleting'): Tenant =>
    ({ id, slug: 's', name: 'n', status, createdAt: OLD, deletingAt }) as Tenant;

  /**
   * A host exposing the reads/writes the tenant-reap phase and its default reaper touch:
   * listTenants, listScopes (by tenant), archiveScope, reapScope, reapTenant. Calls are
   * captured so the test can assert the archive-then-reap-then-reapTenant orchestration.
   */
  function reapHost(
    tenants: Tenant[],
    scopesByTenant: Record<string, Scope[]>,
    calls: string[],
  ): ScopeHost {
    return {
      admin: {
        // No tenant here manages another.
        listTenants: async (_a: unknown, filter?: { provisionedByTenant?: string }) =>
          filter?.provisionedByTenant ? [] : tenants,
        listScopes: async (_a: unknown, filter?: { tenantId?: string }) =>
          filter?.tenantId ? (scopesByTenant[filter.tenantId] ?? []) : [],
        scopePlugins: async () => [],
        listConnections: async () => [],
        listScopeScriptCopies: async () => [],
        archiveScope: async (_a: unknown, _t: unknown, s: string) => {
          calls.push(`archive:${s}`);
        },
        reapScope: async (_a: unknown, _t: unknown, s: string) => {
          calls.push(`reapScope:${s}`);
        },
        reapTenant: async (_a: unknown, t: string) => {
          calls.push(`reapTenant:${t}`);
        },
      },
      drainDue: async () => ({ attempted: 0, delivered: 0, retrying: 0, deadLettered: 0 }),
    } as unknown as ScopeHost;
  }

  const scopeRow = (id: string, tid: string, status: string): Scope =>
    ({
      id,
      tenantId: tid,
      slug: 's',
      status,
      vertical: null,
      schemaVersion: '0',
      migrationFailure: null,
      forkedFrom: null,
      archivedAt: null,
    }) as Scope;

  it('is opt-in: no retention window ⇒ the phase never runs', async () => {
    const calls: string[] = [];
    const report = await runPlatformSweep(reapHost([tenantRow(T, OLD)], {}, calls), { ...base });
    expect(calls).toEqual([]);
    expect(report.tenantsReaped).toBe(0);
  });

  it('reaps deleting tenants past the window; skips recent, null-age, and non-deleting', async () => {
    const due = tenantRow(genId(), OLD);
    const recent = tenantRow(genId(), new Date().toISOString());
    const unknownAge = tenantRow(genId(), null); // deleting before the column shipped
    const active = tenantRow(genId(), null, 'active');
    const calls: string[] = [];
    const report = await runPlatformSweep(
      reapHost([due, recent, unknownAge, active], { [due.id]: [] }, calls),
      { ...base, reapDeletingAfterDays: 30 },
    );
    expect(calls).toEqual([`reapTenant:${due.id}`]);
    expect(report.tenantsReaped).toBe(1);
  });

  it('the default reaper archives-then-reaps each scope, then clears the directory', async () => {
    const due = tenantRow(genId(), OLD);
    const s1 = scopeRow(sid(), due.id, 'active'); // needs archiving first
    const s2 = scopeRow(sid(), due.id, 'archived'); // reap directly
    const s3 = scopeRow(sid(), due.id, 'reaped'); // already done — skipped
    const calls: string[] = [];
    const report = await runPlatformSweep(
      reapHost([due], { [due.id]: [s1, s2, s3] }, calls),
      { ...base, reapDeletingAfterDays: 0 },
    );
    expect(calls).toEqual([
      `archive:${s1.id}`,
      `reapScope:${s1.id}`,
      `reapScope:${s2.id}`, // already archived — no archive call
      `reapTenant:${due.id}`, // directory cleared only after every scope is reaped
    ]);
    expect(report.tenantsReaped).toBe(1);
  });

  it('the default reaper routes per-scope reaps through reapScopeFn (CP orchestration)', async () => {
    const due = tenantRow(genId(), OLD);
    const s1 = scopeRow(sid(), due.id, 'archived');
    const calls: string[] = [];
    const viaFn: string[] = [];
    await runPlatformSweep(reapHost([due], { [due.id]: [s1] }, calls), {
      ...base,
      reapDeletingAfterDays: 0,
      reapScopeFn: async (_t, s) => {
        viaFn.push(s);
      },
    });
    expect(viaFn).toEqual([s1.id]); // the vertical-orchestrated wipe, not host.admin.reapScope
    expect(calls).toEqual([`reapTenant:${due.id}`]); // reapScope did NOT go through the host
  });

  it('the default reaper prefers reapTenantScopeFn over reapScopeFn for a tenant it tears down (D-71)', async () => {
    const due = tenantRow(genId(), OLD);
    const s1 = scopeRow(sid(), due.id, 'archived');
    const calls: string[] = [];
    const via: string[] = [];
    await runPlatformSweep(reapHost([due], { [due.id]: [s1] }, calls), {
      ...base,
      reapDeletingAfterDays: 0,
      reapScopeFn: async (_t, s) => {
        via.push(`scope:${s}`);
      },
      reapTenantScopeFn: async (_t, s) => {
        via.push(`tenant:${s}`);
      },
    });
    expect(via).toEqual([`tenant:${s1.id}`]);
    expect(calls).toEqual([`reapTenant:${due.id}`]);
  });

  it('reapTenantFn fully overrides the default tenant reaper', async () => {
    const due = tenantRow(genId(), OLD);
    const viaFn: string[] = [];
    const report = await runPlatformSweep(reapHost([due], { [due.id]: [] }, []), {
      ...base,
      reapDeletingAfterDays: 30,
      reapTenantFn: async (t) => {
        viaFn.push(t);
      },
    });
    expect(viaFn).toEqual([due.id]);
    expect(report.tenantsReaped).toBe(1);
  });

  it('a per-tenant reap failure is recorded under reap-tenant and stepped over', async () => {
    const a = tenantRow(genId(), OLD);
    const b = tenantRow(genId(), OLD);
    const done: string[] = [];
    const report = await runPlatformSweep(reapHost([a, b], { [a.id]: [], [b.id]: [] }, []), {
      ...base,
      reapDeletingAfterDays: 0,
      reapTenantFn: async (t) => {
        if (t === a.id) throw new Error('directory offline');
        done.push(t);
      },
    });
    expect(done).toEqual([b.id]); // b still reaped despite a failing
    expect(report.tenantsReaped).toBe(1);
    expect(report.errors).toEqual([{ kind: 'reap-tenant', id: a.id, error: 'directory offline' }]);
  });
  // -- the access-log drain (K-24, control-plane.md §4.4) ---------------------
  // What matters here is the ORDER: ship, confirm, delete what shipped, prune what an earlier
  // release stamped. Anything that deletes before a confirmed shipment turns one failed upload
  // into permanently deleted evidence, so these hold the driver to that sequence.

  /** A host whose access log is a list, with the admin calls the drain uses. */
  function drainHost(rows: { id: string; drained: boolean }[], deleteFails = 0) {
    const calls: string[] = [];
    const shipments: ({ ref: string; rows: number } | undefined)[] = [];
    let failing = deleteFails;
    const admin = {
      listScopes: async () => [],
      listConnections: async () => [],
      accessLog: async (_a: unknown, filter?: { drained?: boolean; limit?: number }) => {
        calls.push('read');
        const match = rows.filter((r) => filter?.drained === undefined || r.drained === filter.drained);
        return match.slice(0, filter?.limit ?? match.length).map((r) => ({ id: r.id, at: r.id }));
      },
      markAccessLogDrained: async (_a: unknown, upToId: string) => {
        calls.push('stamp');
        const hit = rows.filter((r) => !r.drained && r.id <= upToId);
        for (const r of hit) r.drained = true;
        return hit.length;
      },
      deleteShippedAccessLog: async (_a: unknown, ids: readonly string[], _at: string, shipment?: { ref: string; rows: number }) => {
        calls.push('delete');
        shipments.push(shipment);
        // The pass dies between the confirmed shipment and the delete.
        if (failing-- > 0) throw new Error('directory gone');
        // What both adapters refuse, before anything is deleted.
        if (ids.length > SHIPPED_ACCESS_IDS_MAX) throw new Error(`ids must be 1 to ${SHIPPED_ACCESS_IDS_MAX} access-log ids`);
        const doomed = rows.filter((r) => !r.drained && ids.includes(r.id));
        for (const d of doomed) rows.splice(rows.indexOf(d), 1);
        return doomed.length;
      },
      pruneAccessLog: async (_a: unknown, limit: number) => {
        calls.push('prune');
        const doomed = rows.filter((r) => r.drained).slice(0, limit);
        for (const d of doomed) rows.splice(rows.indexOf(d), 1);
        return doomed.length;
      },
    };
    return { host: { admin, drainDue: async () => ({ attempted: 0, delivered: 0, retrying: 0, deadLettered: 0 }) } as unknown as ScopeHost, calls, shipments };
  }

  it('skips the phase entirely when no sink is configured', async () => {
    const { host, calls } = drainHost([{ id: genId(), drained: false }]);
    const report = await runPlatformSweep(host, { actor: ACTOR, fetch: FETCH, sweepers: {} });
    // Null, not zeros: "this deployment ships nothing and its log grows by design"
    // is a different fact from "shipped, nothing was waiting".
    expect(report.accessLog).toBeNull();
    expect(calls).toEqual([]); // nothing read, and above all nothing pruned
  });

  it('ships, then deletes what shipped, then prunes — in that order', async () => {
    const rows = [
      { id: genId(), drained: false },
      { id: genId(), drained: false },
    ];
    const { host, calls } = drainHost(rows);
    const shipped: unknown[][] = [];
    const report = await runPlatformSweep(host, {
      actor: ACTOR,
      fetch: FETCH,
      sweepers: {},
      accessLogSink: {
        ship: async (entries) => {
          // The delete must not have happened yet — the sink is what makes it legal.
          expect(calls).toEqual(['read']);
          shipped.push(entries);
          return { ref: 'access-log/batch.ndjson' };
        },
      },
    });

    expect(calls).toEqual(['read', 'delete', 'prune']);
    expect(shipped[0]).toHaveLength(2);
    expect(report.accessLog).toEqual({ shipped: 2, marked: 2, pruned: 2, ref: 'access-log/batch.ndjson' });
    expect(rows).toHaveLength(0);
  });

  it('deletes and prunes NOTHING when the sink fails', async () => {
    const rows = [{ id: genId(), drained: false }];
    const { host, calls } = drainHost(rows);
    const report = await runPlatformSweep(host, {
      actor: ACTOR,
      fetch: FETCH,
      sweepers: {},
      accessLogSink: {
        ship: async () => {
          throw new Error('R2 unreachable');
        },
      },
    });

    // A failed upload leaves the rows exactly where they were. The window does not
    // close this pass — which is the correct outcome, and it is visible.
    expect(calls).toEqual(['read']);
    expect(rows).toEqual([{ id: rows[0]!.id, drained: false }]);
    expect(report.accessLog).toEqual({ shipped: 0, marked: 0, pruned: 0, ref: null });
    expect(report.errors).toEqual([
      { kind: 'access-log', id: 'access-log', error: 'R2 unreachable' },
    ]);
  });

  it('keeps draining while batches come back full, up to the per-pass bound (#3326)', async () => {
    // Seven rows, batches of two, at most three batches: a full batch asks for another, and the
    // bound stops the pass with one row left for the next.
    const rows = Array.from({ length: 7 }, () => ({ id: genId(), drained: false }));
    const { host, calls } = drainHost(rows);
    const report = await runPlatformSweep(host, {
      actor: ACTOR,
      fetch: FETCH,
      sweepers: {},
      accessLogBatch: 2,
      accessLogBatchesPerPass: 3,
      accessLogSink: { ship: async () => ({ ref: 'access-log/batch.ndjson' }) },
    });

    expect(calls).toEqual(['read', 'delete', 'prune', 'read', 'delete', 'prune', 'read', 'delete', 'prune']);
    expect(report.accessLog).toEqual({ shipped: 6, marked: 6, pruned: 6, ref: 'access-log/batch.ndjson' });
    expect(rows).toHaveLength(1);
  });

  it('a batch set above what one delete takes deletes its shipment in slices', async () => {
    // A self-host may set the batch higher; one delete call takes at most SHIPPED_ACCESS_IDS_MAX ids, so
    // a single call would be refused every pass and the same rows would ship for ever.
    const rows = Array.from({ length: SHIPPED_ACCESS_IDS_MAX + 1 }, () => ({ id: genId(), drained: false }));
    const { host, calls, shipments } = drainHost(rows);
    const report = await runPlatformSweep(host, {
      actor: ACTOR,
      fetch: FETCH,
      sweepers: {},
      accessLogBatch: SHIPPED_ACCESS_IDS_MAX + 2,
      accessLogSink: { ship: async () => ({ ref: 'access-log/batch.ndjson' }) },
    });

    expect(report.errors).toEqual([]);
    expect(calls).toEqual(['read', 'delete', 'delete', 'prune']);
    // Each slice's drain entry names the one object the sink confirmed, and the rows put in it.
    const shipment = { ref: 'access-log/batch.ndjson', rows: SHIPPED_ACCESS_IDS_MAX + 1 };
    expect(shipments).toEqual([shipment, shipment]);
    expect(report.accessLog).toEqual({ shipped: SHIPPED_ACCESS_IDS_MAX + 1, marked: SHIPPED_ACCESS_IDS_MAX + 1, pruned: SHIPPED_ACCESS_IDS_MAX + 1, ref: 'access-log/batch.ndjson' });
    expect(rows).toHaveLength(0);
  });

  it('a sink that names no object still drains, and its rows ship once', async () => {
    const rows = [
      { id: genId(), drained: false },
      { id: genId(), drained: false },
    ];
    const { host, shipments } = drainHost(rows);
    let shipped = 0;
    const options = {
      actor: ACTOR,
      fetch: FETCH,
      sweepers: {},
      accessLogSink: { ship: async (entries: readonly { id: string }[]) => ((shipped += entries.length), { ref: '' }) },
    };
    const first = await runPlatformSweep(host, options);
    await runPlatformSweep(host, options);
    expect(first.errors).toEqual([]);
    expect(rows).toHaveLength(0);
    expect(shipped).toBe(2);
    // No receipt is handed over for an object the sink did not name.
    expect(shipments).toEqual([undefined]);
  });

  it('a pass that dies between the confirmed shipment and the delete leaves the rows, and the next ships them again', async () => {
    const rows = [
      { id: genId(), drained: false },
      { id: genId(), drained: false },
    ];
    const ids = rows.map((r) => r.id);
    const { host, calls } = drainHost(rows, 1);
    const shipped: string[][] = [];
    const options = {
      actor: ACTOR,
      fetch: FETCH,
      sweepers: {},
      accessLogSink: {
        ship: async (entries: readonly { id: string }[]) => {
          shipped.push(entries.map((e) => e.id));
          return { ref: 'access-log/batch.ndjson' };
        },
      },
    };
    const first = await runPlatformSweep(host, options);
    // Shipped and confirmed, then the delete failed: every row is still there, undrained.
    expect(calls).toEqual(['read', 'delete']);
    expect(rows.every((r) => !r.drained)).toBe(true);
    expect(rows).toHaveLength(2);
    expect(first.accessLog).toEqual({ shipped: 2, marked: 0, pruned: 0, ref: 'access-log/batch.ndjson' });
    expect(first.errors).toEqual([{ kind: 'access-log', id: 'access-log', error: 'directory gone' }]);

    const second = await runPlatformSweep(host, options);
    // The same batch again, as a pass that died before the stamp ships it again today.
    expect(shipped).toEqual([ids, ids]);
    expect(second.accessLog).toEqual({ shipped: 2, marked: 2, pruned: 2, ref: 'access-log/batch.ndjson' });
    expect(rows).toHaveLength(0);
  });

  it('a row not in the shipment is not deleted, and ships with the next pass', async () => {
    // A row is removed only once its own shipment is confirmed, whatever its id: this one lands during
    // the shipment with an id below the batch's last.
    const [early, a, b] = [genId(), genId(), genId()];
    const rows = [
      { id: a, drained: false },
      { id: b, drained: false },
    ];
    const { host } = drainHost(rows);
    const shipped: string[][] = [];
    const options = {
      actor: ACTOR,
      fetch: FETCH,
      sweepers: {},
      accessLogSink: {
        ship: async (entries: readonly { id: string }[]) => {
          shipped.push(entries.map((e) => e.id));
          if (shipped.length === 1) rows.unshift({ id: early, drained: false });
          return { ref: 'access-log/batch.ndjson' };
        },
      },
    };
    await runPlatformSweep(host, options);
    expect(early < b).toBe(true);
    expect(rows).toEqual([{ id: early, drained: false }]);
    await runPlatformSweep(host, options);
    expect(shipped).toEqual([[a, b], [early]]);
    expect(rows).toEqual([]);
  });

  it('prunes rows a previous pass stamped, even when nothing new ships', async () => {
    // Self-healing: a tick that shipped and stamped but died before pruning leaves
    // drained rows behind, and they are exactly as eligible on the next pass.
    const rows = [{ id: genId(), drained: true }];
    const { host, calls } = drainHost(rows);
    const report = await runPlatformSweep(host, {
      actor: ACTOR,
      fetch: FETCH,
      sweepers: {},
      accessLogSink: { ship: async () => ({ ref: 'unused' }) },
    });

    expect(calls).toEqual(['read', 'prune']); // nothing undrained to ship
    expect(report.accessLog).toMatchObject({ shipped: 0, marked: 0, pruned: 1, ref: null });
    expect(rows).toHaveLength(0);
  });
});

/**
 * The event drain's report of what a scope's read stepped over (#1636), and the parse it
 * runs itself before anything reaches the lake (#1641).
 *
 * The read skips an outbox row that will not decode — never shipped, never stamped — so the
 * rows behind it still reach the lake. What keeps that from being a SILENT gap is the report:
 * a skip the read declared lands in `eventDrain.skipped`, and a clean read leaves the key
 * absent. And because a hosted scope's events come from whatever adapter version its vertical
 * was pushed with, the sweep parses every event with the published `drainedEvent` itself: an
 * event an old vertical served unvalidated is refused here, never shipped, and counted.
 */
describe('runPlatformSweep · event drain skips (#1636, #1641)', () => {
  type Skipped = { count: number; eventIds: string[] };
  type Read = unknown[] & { skipped?: Skipped };

  /** A DrainedEvent the published schema accepts — what a healthy read returns. */
  const drained = (scope: string, over: Record<string, unknown> = {}) => ({
    id: genId(),
    type: 'test.happened',
    schemaVersion: 1,
    occurredAt: '2026-09-01T00:00:00.000Z',
    tenantId: T,
    scopeId: scope,
    actor: genId(),
    entity: { entityType: 'thing', entityId: 'x1' },
    piiClass: 'none',
    payload: { ok: true },
    operation: null,
    version: null,
    causedBy: null,
    invocationId: null,
    ...over,
  });

  function eventHost(scope: ReturnType<typeof sid>, read: () => Read, record: object = {}) {
    const shipped: unknown[][] = [];
    const marked: string[][] = [];
    const admin = {
      listScopes: async () => [{ id: scope, tenantId: T, status: 'active', ...record }],
      listConnections: async () => [],
      readUndrainedEvents: async () => read(),
      markEventsDrained: async (_a: unknown, _t: unknown, _s: unknown, ids: string[]) => {
        marked.push(ids);
        return ids.length;
      },
    };
    const host = {
      admin,
      drainDue: async () => ({ attempted: 0, delivered: 0, retrying: 0, deadLettered: 0 }),
    } as unknown as ScopeHost;
    const eventSink = {
      ship: async (_scope: unknown, events: unknown[]) => {
        shipped.push(events);
        return { ref: 'lake' };
      },
    };
    return { host, eventSink, shipped, marked };
  }
  const sweep = (h: ReturnType<typeof eventHost>) =>
    runPlatformSweep(h.host, { actor: ACTOR, fetch: FETCH, sweepers: {}, eventSink: h.eventSink as never });

  it('ships and stamps only what the read returned, and reports what it skipped', async () => {
    const scope = sid();
    const good = drained(scope);
    const bad = genId();
    const h = eventHost(scope, () => Object.assign([good], { skipped: { count: 1, eventIds: [bad] } }));
    const report = await sweep(h);

    expect(report.eventDrain).toEqual({
      scopes: 1,
      shipped: 1,
      incomplete: 0,
      skipped: [{ tenantId: T, scopeId: scope, count: 1, eventIds: [bad] }],
    });
    // The skipped row reaches neither the sink nor the stamp — it never left.
    expect(h.shipped).toEqual([[good]]);
    expect(h.marked).toEqual([[good.id]]);
    // …and the sink is handed a plain array: the skip is the report's, not the lake's.
    expect(Object.keys(h.shipped[0]!)).toEqual(['0']);
    // Not an error: nothing about the pass failed, and the digest mails every error.
    expect(report.errors).toEqual([]);
  });

  it('stamps every event but the one the sink refused, and counts it as skipped', async () => {
    const scope = sid();
    const [first, unfit, behind] = [drained(scope), drained(scope), drained(scope)];
    const h = eventHost(scope, () => [first, unfit, behind]);
    const sinkRefusing = (refused: string[]) => ({ ...h, eventSink: { ship: async () => ({ ref: 'lake', refused }) } });
    const skipped = (...eventIds: string[]) => [{ tenantId: T, scopeId: scope, count: eventIds.length, eventIds }];

    expect((await sweep(sinkRefusing([unfit!.id]))).eventDrain).toMatchObject({ shipped: 2, skipped: skipped(unfit!.id) });
    expect(h.marked).toEqual([[first!.id, behind!.id]]);

    const all = [first!.id, unfit!.id, behind!.id];
    expect((await sweep(sinkRefusing(all))).eventDrain).toMatchObject({ shipped: 0, skipped: skipped(...all) });
    expect(h.marked).toHaveLength(1);
  });

  it('K-69 check mode: leaves a young batch to its scope, ships one its wake missed', async () => {
    const scope = sid();
    const graceMs = 60 * 60_000;
    const young = drained(scope, { occurredAt: new Date(Date.now() - 60_000).toISOString() });
    const old = drained(scope, { occurredAt: new Date(Date.now() - 2 * graceMs).toISOString() });
    let batch = [young];
    const h = eventHost(scope, () => Object.assign([...batch], {}));
    const check = (hh: typeof h) =>
      runPlatformSweep(hh.host, { actor: ACTOR, fetch: FETCH, sweepers: {}, eventSink: hh.eventSink as never, eventDrainCheck: { graceMs } });

    expect((await check(h)).eventDrain).toEqual({ scopes: 0, shipped: 0, incomplete: 0, check: { held: 1, heldEvents: 1, rescued: 0 } });
    expect(h.shipped).toEqual([]);
    expect(h.marked).toEqual([]);

    // The old one need not be first: an id keeps rising when the clock steps back.
    batch = [young, old];
    expect((await check(h)).eventDrain).toEqual({ scopes: 1, shipped: 2, incomplete: 0, check: { held: 0, heldEvents: 0, rescued: 1 } });
    expect(h.shipped).toEqual([[young, old]]);
  });

  it('#4364: hands over the rest of a full batch once it is stamped, and leaves a scope alone while it is', async () => {
    const scope = sid();
    const at = (n: number) => `2026-09-01T00:0${n}:00.000Z`;
    const batch = [drained(scope, { occurredAt: at(1) }), drained(scope, { occurredAt: at(2) })];
    let reads = batch;
    const h = eventHost(scope, () => [...reads]);
    const calls: string[] = [];
    let running = false;
    const run = (eventDrainBatch: number, events = batch) => {
      calls.length = 0;
      reads = events;
      return runPlatformSweep(h.host, {
        actor: ACTOR, fetch: FETCH, sweepers: {}, eventSink: h.eventSink as never, eventDrainBatch,
        eventDrainBacklog: {
          handOver: async (s) => void calls.push(`handOver ${s.id === scope} stamped=${h.marked.length}`),
          resume: async (s) => (calls.push(`resume ${s.id === scope}`), running),
        },
      }).then((report) => report.eventDrain);
    };

    expect(await run(2)).toEqual({ scopes: 1, shipped: 2, incomplete: 1, behindSince: at(2) });
    expect(calls).toEqual(['resume true', 'handOver true stamped=1']);
    // Caught up: asked, shipped, and nothing to hand over.
    expect(await run(3)).toEqual({ scopes: 1, shipped: 2, incomplete: 0 });
    expect(calls).toEqual(['resume true']);

    // Still a full batch when the sink refuses one event of it: the rest behind it is handed over.
    const ship = h.eventSink.ship;
    h.eventSink.ship = (async (...args: Parameters<typeof ship>) => ({ ...(await ship(...args)), refused: [batch[0]!.id] })) as never;
    expect(await run(2)).toMatchObject({ scopes: 1, shipped: 1, incomplete: 1, behindSince: at(2), skipped: [{ count: 1 }] });
    expect(calls).toEqual(['resume true', 'handOver true stamped=3']);
    h.eventSink.ship = ship;

    running = true;
    expect(await run(2)).toEqual({ scopes: 0, shipped: 0, incomplete: 0, backlogRunning: 1, behindSince: at(1) });
    expect(calls).toEqual(['resume true']);
    expect([h.shipped.length, h.marked.length]).toEqual([3, 3]);
    // A scope with no events is never asked about.
    expect(await run(2, [])).toEqual({ scopes: 0, shipped: 0, incomplete: 0 });
    expect(calls).toEqual([]);
  });

  describe('#4479: a full batch the lake refused is stepped past, not stood on', () => {
    /** An outbox the read pages by offset, echoing it unless `echo` is off (a host that predates it). */
    function outboxHost(scope: ReturnType<typeof sid>, outbox: Record<string, unknown>[], unfit: Set<unknown>, echo = true) {
      const h = eventHost(scope, () => []);
      const offsets: number[] = [];
      const admin = (h.host as unknown as { admin: Record<string, unknown> }).admin;
      admin.readUndrainedEvents = async (_a: unknown, _t: unknown, _s: unknown, limit: number, options?: { offset?: number }) => {
        const from = echo ? (options?.offset ?? 0) : 0;
        offsets.push(options?.offset ?? 0);
        return Object.assign(outbox.slice(from, from + limit), echo && from > 0 ? { offset: from } : {});
      };
      h.eventSink.ship = (async (_scope: unknown, events: { id: string }[]) => {
        h.shipped.push(events);
        const refused = events.filter((e) => unfit.has(e.id)).map((e) => e.id);
        return { ref: 'lake', ...(refused.length > 0 ? { refused } : {}) };
      }) as never;
      return { ...h, offsets };
    }
    const run = (h: ReturnType<typeof outboxHost>) =>
      runPlatformSweep(h.host, { actor: ACTOR, fetch: FETCH, sweepers: {}, eventSink: h.eventSink as never, eventDrainBatch: 2 }).then(
        (r) => ({ drain: r.eventDrain, errors: r.errors }),
      );

    it('ships and stamps the event behind a batch the schema and the sink refused, and counts both', async () => {
      const scope = sid();
      const [schemaRefused, sinkRefused, behind] = [drained(scope, { version: '' }), drained(scope), drained(scope)];
      const h = outboxHost(scope, [schemaRefused, sinkRefused, behind], new Set([sinkRefused.id]));

      const { drain, errors } = await run(h);
      expect(drain).toEqual({
        scopes: 1, shipped: 1, incomplete: 0,
        skipped: [{ tenantId: T, scopeId: scope, count: 2, eventIds: [schemaRefused.id, sinkRefused.id] }],
      });
      expect(h.offsets).toEqual([0, 2]);
      expect(h.marked).toEqual([[behind.id]]);
      expect(errors).toEqual([]);
    });

    it('stops at the read depth when every batch is refused, and reports the count', async () => {
      const scope = sid();
      const outbox = Array.from({ length: 2 * UNDRAINED_SCAN_FACTOR + 2 }, () => drained(scope));
      const h = outboxHost(scope, outbox, new Set(outbox.map((e) => e.id)));

      const { drain, errors } = await run(h);
      expect(drain).toMatchObject({ scopes: 0, shipped: 0, skipped: [{ count: 2 * UNDRAINED_SCAN_FACTOR }] });
      expect(h.offsets).toHaveLength(UNDRAINED_SCAN_FACTOR);
      expect(h.marked).toEqual([]);
      expect(errors).toEqual([]);
    });

    it('a host that does not take the offset is read once more and never counted twice', async () => {
      const scope = sid();
      const outbox = [drained(scope), drained(scope), drained(scope)];
      const h = outboxHost(scope, outbox, new Set(outbox.slice(0, 2).map((e) => e.id)), false);

      expect((await run(h)).drain).toMatchObject({ shipped: 0, skipped: [{ count: 2 }] });
      expect(h.offsets).toEqual([0, 2]);
      expect(h.marked).toEqual([]);
    });
  });

  it('A6: ships nothing for a scope its broker owns the lake of, and ships the rest as before', async () => {
    const scope = sid();
    const event = drained(scope);
    const h = eventHost(scope, () => [event]);
    const asked: string[] = [];
    const delegate = (owned: boolean) => async (s: { id: string }) => (asked.push(s.id), owned);
    const run = (owned: boolean) =>
      runPlatformSweep(h.host, { actor: ACTOR, fetch: FETCH, sweepers: {}, eventSink: h.eventSink as never, eventDrainDelegate: delegate(owned) });

    expect((await run(true)).eventDrain).toEqual({ scopes: 0, shipped: 0, incomplete: 0, delegated: 1 });
    expect(h.shipped).toEqual([]);
    expect(h.marked).toEqual([]);
    // Not the broker's: the pass's own, as it always was.
    expect((await run(false)).eventDrain).toEqual({ scopes: 1, shipped: 1, incomplete: 0 });
    expect(h.shipped).toEqual([[event]]);
    expect(asked).toEqual([scope, scope]);
  });

  it("#3540: hands the delegate the prune's own `due`, judged once by `sweptAt`, though the hour turns before it is called", async () => {
    const scope = sid();
    const h = eventHost(scope, () => []);
    const hour = outboxPruneHour(scope);
    const before = Date.UTC(2026, 11, 26, hour, 59, 59, 999);
    let t = before;
    const clock = vi.spyOn(Date, 'now').mockImplementation(() => t);
    // Every listing starts in the last millisecond of the scope's prune hour, and one of active scopes turns
    // the hour as it answers: the drain phase reads `sweptAt` before its listing, and calls the delegate after.
    const list = h.host.admin.listScopes.bind(h.host.admin);
    h.host.admin.listScopes = (async (actor, filter) => {
      t = before;
      const scopes = await list(actor, filter);
      if (filter?.status === 'active') t = before + 60_000;
      return scopes;
    }) as typeof h.host.admin.listScopes;
    const seen: { due: boolean; hourNow: number }[] = [];
    const pruned: { due?: boolean; drainedBefore: string }[] = [];
    h.host.admin.pruneDrainedEvents = async (_a, _t, _s, input) => (pruned.push(input), 0);
    try {
      await runPlatformSweep(h.host, {
        actor: ACTOR, fetch: FETCH, sweepers: {}, eventSink: h.eventSink as never,
        eventDrainDelegate: async (_s, at) => (seen.push({ due: at.due, hourNow: new Date(Date.now()).getUTCHours() }), true),
      });
    } finally {
      clock.mockRestore();
    }
    // The setting holds: the phase's instant is in the scope's hour, and the clock has left it by the delegate.
    expect(new Date(pruned[0]!.drainedBefore).getUTCHours()).toBe(hour);
    expect(seen).toEqual([{ due: true, hourNow: (hour + 1) % 24 }]);
    expect(pruned.map((p) => p.due)).toEqual([true]);
  });

  it('reports a skip even when nothing behind it could ship', async () => {
    const scope = sid();
    const bad = genId();
    const h = eventHost(scope, () => Object.assign([], { skipped: { count: 10, eventIds: [bad] } }));
    const report = await sweep(h);
    expect(report.eventDrain).toEqual({
      scopes: 0,
      shipped: 0,
      incomplete: 0,
      skipped: [{ tenantId: T, scopeId: scope, count: 10, eventIds: [bad] }],
    });
    expect(h.shipped).toEqual([]);
    expect(h.marked).toEqual([]);
  });

  it('refuses an event the published schema rejects — an old vertical’s — ships its clean twin, counts it', async () => {
    // A vertical older than #1636 answers with the bare array (no `skipped`) and copies its
    // lifted columns unvalidated: `version: ''` and a `caused_by` that is not an event id both
    // reach this side typed as DrainedEvents. Neither may reach the lake, whatever its version.
    const scope = sid();
    const clean = drained(scope);
    const emptyVersion = drained(scope, { version: '' });
    const badCause = drained(scope, { causedBy: 'not-an-event-id' });
    const h = eventHost(scope, () => [emptyVersion, clean, badCause]);
    const report = await sweep(h);

    expect(h.shipped).toEqual([[clean]]);
    expect(h.marked).toEqual([[clean.id]]);
    expect(report.eventDrain!.skipped).toEqual([
      { tenantId: T, scopeId: scope, count: 2, eventIds: [emptyVersion.id, badCause.id] },
    ]);
  });

  it('folds what it refuses into what the read already skipped — one count', async () => {
    const scope = sid();
    const [a, b] = [genId(), genId()];
    const refused = drained(scope, { operation: '' });
    const h = eventHost(scope, () =>
      Object.assign([drained(scope), refused], { skipped: { count: 2, eventIds: [a, b] } }),
    );
    const report = await sweep(h);
    expect(report.eventDrain!.skipped).toEqual([
      { tenantId: T, scopeId: scope, count: 3, eventIds: [a, b, refused.id] },
    ]);
  });

  it('a clean read leaves `skipped` ABSENT — the positive twin', async () => {
    const scope = sid();
    const h = eventHost(scope, () => [drained(scope)]);
    const report = await sweep(h);
    expect(report.eventDrain).toEqual({ scopes: 1, shipped: 1, incomplete: 0 });
    expect(report.eventDrain).not.toHaveProperty('skipped');
  });

  it('prunes after the stamp at the retention horizon, and skips a deployment that cannot (#1334)', async () => {
    const scope = sid();
    const h = eventHost(scope, () => [drained(scope)]);
    const admin = h.host.admin as unknown as Record<string, unknown>;
    const calls: string[] = [];
    const mark = admin.markEventsDrained as (...a: unknown[]) => Promise<number>;
    admin.markEventsDrained = async (...a: unknown[]) => {
      calls.push('mark');
      return mark(...a);
    };
    const answers: (number | null)[] = [3, null];
    let input = { drainedBefore: '', limit: 0, due: undefined as boolean | undefined };
    admin.pruneDrainedEvents = async (_a: unknown, _t: unknown, _s: unknown, i: typeof input) => {
      calls.push(`prune ${i.limit}`);
      input = i;
      return answers.shift()!;
    };
    const started = Date.now();
    expect((await sweep(h)).eventDrain).toEqual({ scopes: 1, shipped: 1, incomplete: 0, pruned: 3 });
    expect(calls).toEqual(['mark', 'prune 500']);
    // A new lap starts only in the scope's hour; the scope continues a capped one regardless.
    expect(input.due).toBe(outboxPruneDue(scope, started));
    const age = started - Date.parse(input.drainedBefore);
    expect(age).toBeGreaterThanOrEqual(90 * 86_400_000 - 1000);
    expect(age).toBeLessThanOrEqual(90 * 86_400_000 + 1000);
    // A deployment older than the verb answers null: counted, never an error, nothing pruned. A
    // window that is not a positive number falls back to the default rather than pruning now.
    const report = await runPlatformSweep(h.host, {
      actor: ACTOR,
      fetch: FETCH,
      sweepers: {},
      eventSink: h.eventSink as never,
      outboxRetentionDays: Number.NaN,
    });
    expect(started - Date.parse(input.drainedBefore)).toBeGreaterThanOrEqual(90 * 86_400_000 - 1000);
    expect(report.eventDrain).toEqual({ scopes: 1, shipped: 1, incomplete: 0, pruneUnsupported: 1 });
    expect(report.errors).toEqual([]);
  });

  it('counts an active scope its deployment does not hold, on every tick, and never as an error (#2544)', async () => {
    const scope = sid();
    const h = eventHost(scope, () => {
      throw new ScopeNotHeld('the scope is not held here');
    });
    for (let tick = 0; tick < 3; tick += 1) {
      const report = await sweep(h);
      expect(report.eventDrain).toEqual({ scopes: 0, shipped: 0, incomplete: 0, notHeld: [{ tenantId: T, scopeId: scope }] });
      // The digest mails every error, so a standing condition must not be one.
      expect(report.errors).toEqual([]);
    }
    expect(h.shipped).toEqual([]);
    expect(h.marked).toEqual([]);
  });

  it('marks a not-held fork that carries an expiry, and neither a kept fork nor an expiring preview (#4136)', async () => {
    const scope = sid();
    const expiresAt = '2027-01-01T00:00:00.000Z';
    const marked = async (record: object) => {
      const h = eventHost(scope, () => { throw new ScopeNotHeld('the scope is not held here'); }, record);
      return (await sweep(h)).eventDrain!.notHeld;
    };
    expect(await marked({ forkedFrom: sid(), expiresAt })).toEqual([{ tenantId: T, scopeId: scope, expiringFork: true }]);
    expect(await marked({ forkedFrom: sid(), expiresAt: null })).toEqual([{ tenantId: T, scopeId: scope }]);
    expect(await marked({ forkedFrom: null, expiresAt })).toEqual([{ tenantId: T, scopeId: scope }]);
  });

  it('a scope left to the intent net that its deployment does not hold is still named, by the lake phase (#4140)', async () => {
    const scope = sid();
    const expiresAt = '2027-01-01T00:00:00.000Z';
    const h = eventHost(scope, () => { throw new ScopeNotHeld('the scope is not held here'); }, { forkedFrom: sid(), expiresAt });
    let asked = 0;
    const g = withFreshGauge(h.host);
    const report = await runPlatformSweep(g.host, {
      actor: ACTOR, fetch: FETCH, sweepers: {}, eventSink: h.eventSink as never, storageGauge: g.storageGauge,
      drainPlatformRequestsFn: async () => {
        asked += 1;
        throw new ScopeNotHeld('the scope is not held here');
      },
      platformRequestsLeftToNet: () => true,
    });
    // The intent phase never asked it, so it names nothing; the lake phase, which visits every scope, does.
    expect(asked).toBe(0);
    expect(report.platformRequestNotHeld).toBeUndefined();
    expect(report.eventDrain!.notHeld).toEqual([{ tenantId: T, scopeId: scope, expiringFork: true }]);
  });

  it('a held scope that fails for another reason is still an error (#2544)', async () => {
    const scope = sid();
    const h = eventHost(scope, () => {
      throw new Error('the deployment answered 500');
    });
    const report = await sweep(h);
    expect(report.eventDrain).not.toHaveProperty('notHeld');
    expect(report.errors).toEqual([{ kind: 'event-drain', id: scope, error: 'the deployment answered 500' }]);
  });

  it('a failure carries the status and code it was thrown with beside its text, and is never marked as written here', async () => {
    const scope = sid();
    const h = eventHost(scope, () => {
      throw Object.assign(substratError('not_found', 'the app says so'), { status: 404 });
    });
    const report = await sweep(h);
    expect(report.errors).toEqual([{ kind: 'event-drain', id: scope, error: 'the app says so', status: 404, code: 'not_found' }]);

    const foreign = eventHost(scope, () => {
      throw Object.assign(new Error('refused'), { code: 'Ada Example' });
    });
    expect((await sweep(foreign)).errors).toEqual([{ kind: 'event-drain', id: scope, error: 'refused', code: 'unknown' }]);
  });
});

/**
 * #1705: what the cross-vertical phase COSTS a fleet-wide cron. Every per-scope call is a Durable
 * Object wake (an `/internal` hop too, when hosted), so the phase must call no scope when nothing
 * imports, must call only candidates, and must cap what one pass visits.
 */
/** Only the cross-vertical phase: every other phase off, so the fakes need nothing else. */
const quiet: Omit<PlatformSweepOptions, 'crossVertical'> = {
  actor: ACTOR,
  fetch: FETCH,
  sweepers: {},
  drainRetries: false,
  gcSnapshots: false,
  reconcileMigrations: false,
  runSchedules: false,
};

describe('runPlatformSweep · cross-vertical cost (#1705)', () => {
  const scopesOf = (n: number, vertical = 'acme/board') =>
    Array.from({ length: n }, () => ({
      id: sid(),
      tenantId: T,
      status: 'active',
      vertical,
      kind: 'app',
      forkedFrom: null,
    }));
  const hostWith = (scopes: object[], imports?: () => { from: string; type: string; schemaVersion: number }[]) => {
    const calls: string[] = [];
    const host = {
      admin: {
        listScopes: async () => scopes,
        listConnections: async () => [],
        importState: async (_a: unknown, _t: unknown, s: string) => {
          calls.push(s);
          return { consumes: [], cursors: [] };
        },
      },
      ...(imports ? { registeredImports: imports } : {}),
    } as unknown as ScopeHost;
    return { host, calls };
  };

  it('a host that imports nothing calls no scope at all, however large the fleet', async () => {
    const { host, calls } = hostWith(scopesOf(500), () => []);
    const report = await runPlatformSweep(host, { ...quiet, crossVertical: {} });
    expect(calls).toEqual([]);
    expect(report.crossVertical).toMatchObject({ candidates: 0, deferred: 0, edges: [] });
  });

  it('a host that predates registeredImports is read as importing nothing', async () => {
    const { host, calls } = hostWith(scopesOf(50));
    await runPlatformSweep(host, { ...quiet, crossVertical: {} });
    expect(calls).toEqual([]);
  });

  it('only the candidates a reach names are ever called', async () => {
    const scopes = scopesOf(10);
    const { host, calls } = hostWith(scopes, () => [{ from: 'acme/crm', type: 'crm.a', schemaVersion: 1 }]);
    const chosen = new Set([scopes[2]!.id, scopes[7]!.id]);
    await runPlatformSweep(host, {
      ...quiet,
      crossVertical: {
        reach: {
          candidates: (all) => all.filter((s) => chosen.has(s.id)),
          importState: (t, s) => host.admin.importState(ACTOR, t, s),
          readExports: async () => {
            throw new Error('no edge here');
          },
          deliver: async () => {
            throw new Error('no edge here');
          },
        },
      },
    });
    expect(new Set(calls)).toEqual(chosen);
  });

  it('caps the consumers one pass visits, defers the rest, and rotates where it starts', async () => {
    const { host, calls } = hostWith(scopesOf(5), () => [{ from: 'acme/crm', type: 'crm.a', schemaVersion: 1 }]);
    const first = await runPlatformSweep(host, { ...quiet, crossVertical: { maxConsumers: 2, rng: () => 0 } });
    expect(calls).toHaveLength(2);
    expect(first.crossVertical).toMatchObject({ candidates: 5, deferred: 3 });
    const firstWindow = [...calls];

    calls.length = 0;
    await runPlatformSweep(host, { ...quiet, crossVertical: { maxConsumers: 2, rng: () => 0.6 } });
    expect(calls).toHaveLength(2);
    expect(calls).not.toEqual(firstWindow); // a different start: a stuck consumer holds no slot forever

    calls.length = 0;
    const paused = await runPlatformSweep(host, { ...quiet, crossVertical: { maxConsumers: 0 } });
    expect(calls).toEqual([]); // 0 is the pause switch
    expect(paused.crossVertical).toMatchObject({ candidates: 5, deferred: 5 });
  });
});

/**
 * #1705 PR 2 — the control plane's narrowing. On the hosted path every scope call is a Durable
 * Object wake plus an `/internal` hop, so which scopes the phase calls is decided from the
 * version registry, one read per distinct running version, and never by asking a scope. Only a
 * version that says it imports nothing is dropped; one the registry cannot answer for is kept.
 */
describe('registryImportCandidates (#1705 PR 2)', () => {
  const V1 = '01JZ0000000000000000000V01';
  const V2 = '01JZ0000000000000000000V02';
  const BAD = '01JZ0000000000000000000BAD';
  const manifestImporting = (from: string[]) =>
    JSON.stringify({
      registry: {
        permissions: [],
        roles: [],
        imports: from.map((f) => ({ from: f, type: 'crm.a', schemaVersion: 1, declaredBy: ['@x/board'] })),
      },
    });
  const manifestWithoutImports = JSON.stringify({ registry: { permissions: [], roles: [] } });
  const scopesOn = (n: number, versionId: string | null, extra: object = {}) =>
    Array.from({ length: n }, () => ({
      id: sid(),
      tenantId: T,
      status: 'active',
      vertical: 'acme/board',
      verticalVersionId: versionId,
      kind: 'app',
      forkedFrom: null,
      ...extra,
    })) as unknown as Scope[];
  /**
   * A registry whose versions carry the given manifests (`BAD` throws, as an unknown version
   * does), counting its reads and the most reads ever in flight at once.
   */
  const registry = (manifests: Record<string, string | null>, verticals: object[] = []) => {
    const reads: string[] = [];
    let inFlight = 0;
    let peak = 0;
    const admin = {
      listVerticals: async () => {
        reads.push('listVerticals');
        return verticals;
      },
    };
    const readImports = async (_slug: string, versionId: string) => {
      reads.push(`read:${versionId}`);
      inFlight += 1;
      peak = Math.max(peak, inFlight);
      await new Promise((r) => setTimeout(r, 1));
      inFlight -= 1;
      if (versionId === BAD) throw new Error(`unknown version ${versionId} for vertical 'acme/board'`);
      return importsOfManifestJson(manifests[versionId] ?? null);
    };
    return { admin: admin as never, readImports, reads, peak: () => peak };
  };
  const hostWith = (scopes: Scope[], consumes: (scopeId: string) => { from: string; type: string; schemaVersion: number }[] = () => []) => {
    const called: string[] = [];
    const host = { admin: { listScopes: async () => scopes, listConnections: async () => [] } } as unknown as ScopeHost;
    const reachOver = (candidates: CrossVerticalReach['candidates']): CrossVerticalReach => ({
      candidates,
      importState: async (_t, s) => {
        called.push(s);
        return { consumes: consumes(s) as never, cursors: [] };
      },
      readExports: async () => ({ events: [], withheld: [], unexported: [], paused: null, next: null, more: false }),
      deliver: async () => {
        throw new Error('nothing is new, so nothing is delivered');
      },
    });
    return { host, called, reachOver };
  };
  const sweep = async (host: ScopeHost, reach: CrossVerticalReach) => {
    const runs: SweepRunInput[] = [];
    const report = await runPlatformSweep(host, { ...quiet, recordSweepRun: async (e) => runs.push(e), crossVertical: { reach } });
    return { report, runs };
  };

  it('a fleet whose running versions import nothing makes zero scope calls, and one registry read per version', async () => {
    const scopes = [...scopesOn(250, V1), ...scopesOn(250, V2)];
    const { admin, readImports, reads } = registry({ [V1]: manifestWithoutImports, [V2]: null });
    const { host, called, reachOver } = hostWith(scopes);
    const { report, runs } = await sweep(host, reachOver(registryImportCandidates({ admin, actor: ACTOR, readImports })));
    expect(called).toEqual([]);
    expect(runs).toEqual([]);
    expect(report.crossVertical).toMatchObject({ candidates: 0, edges: [] });
    // 500 scopes, two versions, two reads. No serving script, so no listVerticals.
    expect(reads.sort()).toEqual([`read:${V1}`, `read:${V2}`]);
  });

  it('only the scopes whose running version imports are called', async () => {
    const importing = scopesOn(3, V1);
    const { admin, readImports } = registry({ [V1]: manifestImporting(['acme/crm']), [V2]: manifestWithoutImports });
    const { host, called, reachOver } = hostWith([...importing, ...scopesOn(40, V2)]);
    await sweep(host, reachOver(registryImportCandidates({ admin, actor: ACTOR, readImports })));
    expect(new Set(called)).toEqual(new Set(importing.map((s) => s.id)));
  });

  it('follows the version a scope RUNS: a serving script that serves an importing version counts', async () => {
    // Bound to V2 (imports nothing), but on the serving script, which now serves V1 (imports).
    const scopes = scopesOn(2, V2, { servingRef: 'serving-board' });
    const { admin, readImports, reads } = registry(
      { [V1]: manifestImporting(['acme/crm']), [V2]: manifestWithoutImports },
      [{ slug: 'acme/board', servingRef: 'serving-board', servingVersionId: V1 }],
    );
    const narrow = registryImportCandidates({ admin, actor: ACTOR, readImports });
    expect(await narrow(scopes)).toHaveLength(2);
    expect(reads).toEqual(['listVerticals', `read:${V1}`]);
  });

  it('with a `from` hint, a scope that imports only from someone else is dropped', async () => {
    const fromCrm = scopesOn(1, V1);
    const fromOther = scopesOn(1, V2);
    const { admin, readImports } = registry({ [V1]: manifestImporting(['acme/crm']), [V2]: manifestImporting(['acme/other']) });
    const narrow = registryImportCandidates({ admin, actor: ACTOR, readImports });
    expect((await narrow([...fromCrm, ...fromOther], { from: 'acme/crm' })).map((s) => s.id)).toEqual([fromCrm[0]!.id]);
    expect(await narrow([...fromCrm, ...fromOther])).toHaveLength(2);
  });

  it('a version the registry cannot read keeps its scopes, is reported once, and never stops a good one', async () => {
    const good = scopesOn(1, V1);
    const bad = scopesOn(2, BAD);
    const garbled = scopesOn(1, V2);
    const { admin, readImports } = registry({ [V1]: manifestImporting(['acme/crm']), [V2]: '{not json' });
    const { host, called, reachOver } = hostWith([...good, ...bad, ...garbled], () => [
      { from: 'acme/crm', type: 'crm.a', schemaVersion: 1 },
    ]);
    const { report, runs } = await sweep(host, reachOver(registryImportCandidates({ admin, actor: ACTOR, readImports })));
    // Every scope is asked: the good one because it imports, the others because nobody could say.
    expect(new Set(called)).toEqual(new Set([...good, ...bad, ...garbled].map((s) => s.id)));
    // The good edge ran; the phase did not stop on the bad version.
    expect(report.crossVertical?.edges.map((e) => e.consumer.scopeId)).toContain(good[0]!.id);
    expect(report.errors.filter((e) => e.id === 'candidates')).toEqual([]);
    // One row per unreadable version (not per scope), naming it and why.
    const doubts = runs.filter((r) => r.unit.startsWith('version:'));
    expect(doubts.map((r) => [r.unit, r.outcome])).toEqual([
      [`version:acme/board@${BAD}`, 'failed'],
      [`version:acme/board@${V2}`, 'failed'],
    ]);
    expect(doubts[0]!.error).toMatch(/unknown version/);
    expect(doubts[1]!.error).toMatch(/not JSON/);
  });

  it('a malformed imports row is doubt, not "imports nothing"', async () => {
    const scopes = scopesOn(1, V1);
    const { admin, readImports } = registry({
      [V1]: JSON.stringify({ registry: { imports: [{ from: 'acme/crm' }] } }),
    });
    expect(await registryImportCandidates({ admin, actor: ACTOR, readImports })(scopes)).toHaveLength(1);
  });

  it('bounds the registry reads in flight', async () => {
    const versions = Array.from({ length: 20 }, (_, i) => `01JZ00000000000000000V${String(i).padStart(4, '0')}`);
    const scopes = versions.flatMap((v) => scopesOn(1, v));
    const { admin, readImports, peak } = registry(Object.fromEntries(versions.map((v) => [v, manifestWithoutImports])));
    await registryImportCandidates({ admin, actor: ACTOR, readImports, concurrency: 3 })(scopes);
    expect(peak()).toBe(3);
  });

  it("a consumer whose imports cannot be read is a failed edge to '*', recorded", async () => {
    const [only] = scopesOn(1, V1);
    const { admin, readImports } = registry({ [V1]: manifestImporting(['acme/crm']) });
    const { host, reachOver } = hostWith([only!]);
    const reach = reachOver(registryImportCandidates({ admin, actor: ACTOR, readImports }));
    reach.importState = async () => {
      throw new Error('the deployment serving scope predates cross-vertical events (#1705) — redeploy the vertical');
    };
    const { report, runs } = await sweep(host, reach);
    expect(runs).toEqual([
      expect.objectContaining({ kind: 'vertical-events', unit: `${only!.id}:*`, outcome: 'failed', error: expect.stringMatching(/redeploy/) }),
    ]);
    expect(report.errors).toEqual([expect.objectContaining({ kind: 'vertical-events', id: `${only!.id}:*` })]);
    expect(report.errors[0]).not.toHaveProperty('name');
  });

  it('a superset narrowing (a plain filter, which the contract allows) never turns "imports nothing" into a failure', async () => {
    const scopes = scopesOn(3, V1);
    const { host, called, reachOver } = hostWith(scopes);
    const { report, runs } = await sweep(host, reachOver((all) => all.filter((s) => s.tenantId === T)));
    expect(called).toHaveLength(3);
    expect(runs).toEqual([]);
    expect(report.errors).toEqual([]);
  });

  it('a registry that says "imports" against a deployment that says "nothing" is a failed edge; a doubted scope is not', async () => {
    const definite = scopesOn(1, V1);
    const doubted = scopesOn(1, V2);
    const { admin, readImports } = registry({ [V1]: manifestImporting(['acme/crm']), [V2]: '{not json' });
    const { host, reachOver } = hostWith([...definite, ...doubted]);
    const { runs } = await sweep(host, reachOver(registryImportCandidates({ admin, actor: ACTOR, readImports })));
    const edgeRows = runs.filter((r) => !r.unit.startsWith('version:'));
    expect(edgeRows).toEqual([
      expect.objectContaining({ unit: `${definite[0]!.id}:*`, outcome: 'failed', error: expect.stringMatching(/not running the version the registry names/) }),
    ]);
  });
});

/**
 * #1705 PR 2 — the router kick's half: ONE producer's outgoing edges, now. Narrowed to the
 * producer's tenant, to edges whose producer resolves to the named scope, and to consumers that
 * import from it, under the same cap as the sweep.
 */
describe('runCrossVerticalFrom (#1705 PR 2)', () => {
  const U = tenantId.parse(genId());
  const scope = (vertical: string, extra: object = {}) =>
    ({ id: sid(), tenantId: T, status: 'active', vertical, kind: 'app', forkedFrom: null, ...extra }) as unknown as Scope;
  const crm = scope('acme/crm');
  const other = scope('acme/other');
  const board = scope('acme/board');
  const all = [crm, other, board];
  const setup = (scopes: Scope[]) => {
    const listed: unknown[] = [];
    const reads: string[] = [];
    const host = {
      admin: {
        listScopes: async (_a: unknown, filter: { tenantId?: string }) => {
          listed.push(filter);
          return scopes.filter((s) => !filter.tenantId || s.tenantId === filter.tenantId);
        },
      },
    } as unknown as ScopeHost;
    const reach: CrossVerticalReach = {
      candidates: (s, hint) => {
        reads.push(`candidates:${hint?.from ?? '-'}`);
        return s.filter((x) => x.vertical === 'acme/board');
      },
      importState: async () => ({
        consumes: [
          { from: 'acme/crm', type: 'crm.a', schemaVersion: 1 },
          { from: 'acme/other', type: 'other.a', schemaVersion: 1 },
        ] as never,
        cursors: [],
      }),
      readExports: async (_t, s) => {
        reads.push(`read:${s}`);
        return { events: [], withheld: [], unexported: [], paused: null, next: null, more: false };
      },
      deliver: async () => {
        throw new Error('nothing is new, so nothing is delivered');
      },
    };
    return { host, reach, listed, reads };
  };

  it('runs only the named producer\'s edges, reading only its tenant', async () => {
    const { host, reach, listed, reads } = setup(all);
    const out = await runCrossVerticalFrom(host, { actor: ACTOR, crossVertical: { reach } }, { tenantId: T, scopeId: crm.id });
    // Every live status: a suspended home scope keeps its role, so the pass has to see it (K-64).
    expect(listed).toEqual([{ status: ['provisioning', 'active', 'suspended', 'archiving'], tenantId: T }]);
    // Asked for consumers of acme/crm, and read crm, never acme/other.
    expect(reads).toEqual(['candidates:acme/crm', `read:${crm.id}`]);
    expect(out.crossVertical.edges).toEqual([
      expect.objectContaining({ state: 'idle', producer: { vertical: 'acme/crm', scopeId: crm.id } }),
    ]);
    expect(out.errors).toEqual([]);
  });

  it('an edge that failed is named by its installed producer', async () => {
    const { host, reach } = setup(all);
    reach.readExports = async () => {
      throw new Error('down');
    };
    const out = await runCrossVerticalFrom(host, { actor: ACTOR, crossVertical: { reach } }, { tenantId: T, scopeId: crm.id });
    expect(out.errors).toEqual([expect.objectContaining({ kind: 'vertical-events', name: 'acme/crm', error: 'down' })]);
  });

  it('a kick naming a scope that is not the producer\'s resolved install runs nothing', async () => {
    const fork = scope('acme/crm', { forkedFrom: crm.id });
    const second = scope('acme/crm');
    const foreign = { ...crm, tenantId: U } as Scope;
    for (const [scopes, named] of [
      [[...all, fork], fork], // a fork is never a producer
      [[...all, second], crm], // two primary installs: ambiguous, refused rather than guessed
      [all, scope('acme/crm')], // not listed (not active, or not in the directory)
      [all, foreign], // the right id under another tenant
    ] as [Scope[], Scope][]) {
      const { host, reach, reads } = setup(scopes);
      const out = await runCrossVerticalFrom(
        host,
        { actor: ACTOR, crossVertical: { reach } },
        { tenantId: named.tenantId, scopeId: named.id },
      );
      expect(reads).toEqual([]);
      expect(out.crossVertical.edges).toEqual([]);
    }
  });

  it('keeps the per-pass consumer cap', async () => {
    const boards = [scope('acme/board'), scope('acme/board'), scope('acme/board')];
    const { host, reach } = setup([crm, ...boards]);
    // Two primary boards would be ambiguous as CONSUMERS, which is the edge's business, not the
    // cap's. The cap is what is asserted: two of three visited, one deferred.
    const out = await runCrossVerticalFrom(
      host,
      { actor: ACTOR, crossVertical: { reach, maxConsumers: 2, rng: () => 0 } },
      { tenantId: T, scopeId: crm.id },
    );
    expect(out.crossVertical).toMatchObject({ candidates: 3, deferred: 1 });
  });
});

/**
 * Re-review item 1 (#1705 PR 2): a kick pass can run every few seconds for a busy producer, so it
 * records only edges that moved or paused, and it does not ask a scope the registry could not
 * judge. Standing failures and doubt are the scheduled sweep's to record, once per tick. Otherwise
 * one broken consumer beside a busy producer would file a row per flagged response.
 */
describe('a kick pass leaves doubt and standing failures to the sweep (#1705 PR 2)', () => {
  const V_IMPORTS = '01JZ0000000000000000000V11';
  const V_BAD = '01JZ0000000000000000000V12';
  const scope = (vertical: string, versionId: string | null) =>
    ({ id: sid(), tenantId: T, status: 'active', vertical, verticalVersionId: versionId, kind: 'app', forkedFrom: null }) as unknown as Scope;
  const crm = scope('acme/crm', null);
  const definite = scope('acme/board', V_IMPORTS);
  const doubtfulScope = scope('acme/doubt', V_BAD);
  const broken = scope('acme/broken', V_IMPORTS);
  const all = [crm, definite, doubtfulScope, broken];
  const setup = () => {
    const called: string[] = [];
    const runs: SweepRunInput[] = [];
    const host = {
      admin: {
        listScopes: async (_a: unknown, f: { tenantId?: string }) => all.filter((s) => !f.tenantId || s.tenantId === f.tenantId),
        listConnections: async () => [],
      },
    } as unknown as ScopeHost;
    const readImports = async (_slug: string, versionId: string) => {
      if (versionId === V_BAD) throw new Error(`unknown version ${versionId}`);
      return { kind: 'imports' as const, rows: [{ from: 'acme/crm', type: 'crm.a', schemaVersion: 1 }] };
    };
    const reach: CrossVerticalReach = {
      candidates: registryImportCandidates({ admin: { listVerticals: async () => [] } as never, actor: ACTOR, readImports }),
      importState: async (_t, s) => {
        called.push(s);
        if (s === broken.id) throw new Error('the deployment serving it predates cross-vertical events — redeploy it');
        return { consumes: [{ from: 'acme/crm', type: 'crm.a', schemaVersion: 1 }] as never, cursors: [] };
      },
      readExports: async () => ({ events: [], withheld: [], unexported: [], paused: null, next: null, more: false }),
      deliver: async () => {
        throw new Error('nothing is new');
      },
    };
    return { host, reach, called, runs };
  };

  it('a kick pass does not ask a doubtful scope, and writes no failure row', async () => {
    const { host, reach, called, runs } = setup();
    await runCrossVerticalFrom(host, { actor: ACTOR, recordSweepRun: async (e) => runs.push(e), crossVertical: { reach } }, { tenantId: T, scopeId: crm.id });
    expect(called).not.toContain(doubtfulScope.id);
    expect(new Set(called)).toEqual(new Set([definite.id, broken.id]));
    expect(runs).toEqual([]);
  });

  it('the scheduled sweep does both: asks the doubtful scope, and records the doubt and the failure', async () => {
    const { host, reach, called, runs } = setup();
    await runPlatformSweep(host, { ...quiet, recordSweepRun: async (e) => runs.push(e), crossVertical: { reach } });
    expect(called).toContain(doubtfulScope.id);
    expect(runs.map((r) => [r.unit, r.outcome])).toEqual(
      expect.arrayContaining([
        [`version:acme/doubt@${V_BAD}`, 'failed'],
        [`${broken.id}:*`, 'failed'],
      ]),
    );
  });
});

describe('exportBreaksOf: the promote gate fails closed (#1705 PR 3)', () => {
  const PRODUCER = 'acme/crm';
  const CONSUMER_V = '01JZ0000000000000000000C01';
  const scope = (vertical: string, versionId: string | null) =>
    ({ id: sid(), tenantId: T, status: 'active', vertical, verticalVersionId: versionId, kind: 'app', forkedFrom: null }) as unknown as Scope;
  const outgoing = { kind: 'exports' as const, rows: [{ type: 'crm.a', schemaVersion: 1 }] };
  const incoming = { kind: 'exports' as const, rows: [] };
  const imports = { kind: 'imports' as const, rows: [{ from: PRODUCER, type: 'crm.a', schemaVersion: 1 }] };
  const admin = (scopes: Scope[] | Error) =>
    ({
      listScopes: async () => {
        if (scopes instanceof Error) throw scopes;
        return scopes;
      },
      listVerticals: async () => [],
    }) as unknown as Parameters<typeof exportBreaksOf>[0]['admin'];
  const fleet = () => [scope(PRODUCER, null), scope('acme/board', CONSUMER_V)];

  it('names the consumer whose running version imports the dropped export', async () => {
    const breaks = await exportBreaksOf({
      admin: admin(fleet()),
      actor: ACTOR,
      producer: PRODUCER,
      outgoing,
      incoming,
      readImports: async () => imports,
    });
    expect(breaks).toEqual([expect.objectContaining({ type: 'crm.a', schemaVersion: 1, incoming: null })]);
  });

  it('a registry read that throws refuses, rather than judging the consumer unbroken', async () => {
    await expect(
      exportBreaksOf({
        admin: admin(fleet()),
        actor: ACTOR,
        producer: PRODUCER,
        outgoing,
        incoming,
        readImports: async () => {
          throw new Error('registry down');
        },
      }),
    ).rejects.toThrow(/cannot say whom this promotion breaks.*registry down/);
  });

  it('#2540: the refusal to judge is recognisable, and the refusal for a break is not it', async () => {
    const unjudged = await exportBreaksOf({
      admin: admin(fleet()),
      actor: ACTOR,
      producer: PRODUCER,
      outgoing,
      incoming,
      readImports: async () => {
        throw new Error('registry down');
      },
    }).catch((e: unknown) => e);
    expect(isExportBreakUnjudged(unjudged)).toBe(true);
    expect(isExportBreakRefusal(unjudged)).toBe(false);
    expect(isExportBreakUnjudged(substratError('precondition_failed', exportBreakRefusal([])))).toBe(false);
    expect(isExportBreakUnjudged(substratError('unavailable', 'something else entirely'))).toBe(false);
    // As it arrives across a Durable Object hop: the code's name folded into the message.
    const hopped = Object.assign(new Error(`Substrat.unavailable: ${(unjudged as Error).message}`), { name: 'Substrat.unavailable' });
    expect(isExportBreakUnjudged(hopped)).toBe(true);
  });

  it('a manifest that does not parse is not judged (the twin: no refusal, no break)', async () => {
    await expect(
      exportBreaksOf({
        admin: admin(fleet()),
        actor: ACTOR,
        producer: PRODUCER,
        outgoing,
        incoming,
        readImports: async () => ({ kind: 'unreadable', reason: 'the stored manifest is not JSON' }),
      }),
    ).resolves.toEqual([]);
  });

  it('an outgoing manifest that does not parse refuses; one with no exports promised nothing', async () => {
    const ask = (out: Parameters<typeof exportBreaksOf>[0]['outgoing']) =>
      exportBreaksOf({ admin: admin(fleet()), actor: ACTOR, producer: PRODUCER, outgoing: out, incoming, readImports: async () => imports });
    await expect(ask({ kind: 'unreadable', reason: 'the stored manifest is not JSON' })).rejects.toThrow(
      /outgoing version's exports could not be read/,
    );
    // The twin: a version that states no exports promised nothing, so nothing breaks.
    await expect(ask({ kind: 'none' })).resolves.toEqual([]);
  });

  it('a directory read that throws refuses too', async () => {
    await expect(
      exportBreaksOf({
        admin: admin(new Error('directory down')),
        actor: ACTOR,
        producer: PRODUCER,
        outgoing,
        incoming,
        readImports: async () => imports,
      }),
    ).rejects.toThrow(/directory down/);
  });
});

/**
 * #2185: the rows `PROVISIONED_VERSIONS_SQL` groups installs into, and what a refusal says of each.
 * The SQL itself runs against both adapters' directories in contract-tests.
 */
describe('installs judged from their receipt and retirements (#2185)', () => {
  it('reads the finished column as either driver returns it', () => {
    expect(
      installsReconciledOf([
        { version_id: 'v1', finished: 1, installs: 2, example: 's1' },
        { version_id: 'v1', finished: 0, installs: 1, example: 's2' },
        { version_id: null, finished: 0, installs: 3, example: 's3' },
      ]),
    ).toEqual([
      { versionId: 'v1', runningVersionId: null, retirementsFinished: true, boundShapes: null, installs: 2, example: 's1' },
      { versionId: 'v1', runningVersionId: null, retirementsFinished: false, boundShapes: null, installs: 1, example: 's2' },
      { versionId: null, runningVersionId: null, retirementsFinished: false, boundShapes: null, installs: 3, example: 's3' },
    ]);
  });

  it("counts one install's retirements finished only for the version its receipt names", () => {
    const one = (provisionedVersionId: string | null, retirementsFinishedVersionId: string | null | undefined) =>
      installReconciled({ id: 's1' as Scope['id'], provisionedVersionId, retirementsFinishedVersionId }, provisionedVersionId).retirementsFinished;
    expect(one('v2', 'v2')).toBe(true);
    // An older version's answer (a receipt rewritten by a control plane that predates the column).
    expect(one('v2', 'v1')).toBe(false);
    expect(one('v2', null)).toBe(false);
    expect(one('v2', undefined)).toBe(false);
    expect(one(null, null)).toBe(false);
  });

  it('names what an unfinished group waits for, and what a vertical built on packages that cannot report must do', () => {
    expect(installsReconciledNote({ versionId: 'v3', runningVersionId: null, retirementsFinished: false, boundShapes: [], installs: 2, example: 's1' })).toBe(
      '2 install(s) that reconciled v3 with its retirements not finished (one is s1); the drop waits for their retirements to finish: ' +
        "the sweep reconciles them again each pass. An install whose app's @substrat-run/adapter-cloudflare or " +
        '@substrat-run/vertical-host predates the retirement report (#2185) stays here: push a version built on current ' +
        'releases of both packages',
    );
    expect(installsReconciledNote({ versionId: 'v3', runningVersionId: null, retirementsFinished: true, boundShapes: [], installs: 1, example: 's1' })).toMatch(
      /^1 install\(s\) that last reconciled v3 \(one is s1\); the drop waits for their reconcile/,
    );
    expect(installsReconciledNote({ versionId: null, runningVersionId: null, retirementsFinished: false, boundShapes: null, installs: 1, example: 's1' })).toMatch(/with no reconcile receipt \(a switch, a rewind or a restore cleared it, or none was written yet\)/);
  });
});

/**
 * #2184: which binding shapes the installs' reconcile reported links have bound in them, read from
 * the paired `bound_shapes` column, what the gate counts as bound for each group, and what a refusal
 * says of it.
 */
describe('installs judged from the binding shapes they reported bound (#2184)', () => {
  const group = (over: Partial<InstallsReconciled>): InstallsReconciled => ({
    versionId: 'v3',
    runningVersionId: 'v3',
    retirementsFinished: true,
    boundShapes: [],
    installs: 2,
    example: 's1',
    ...over,
  });

  it('reads the bound types as either driver returns them: JSON text, or null when unknown', () => {
    expect(
      installsReconciledOf([
        { version_id: 'v1', finished: 1, bound_types: '["contact","ticket"]', installs: 2, example: 's1' },
        { version_id: 'v1', finished: 1, bound_types: '[]', installs: 1, example: 's2' },
        { version_id: 'v1', finished: 1, bound_types: null, installs: 1, example: 's3' },
      ]).map((g) => g.boundShapes),
    ).toEqual([['contact', 'ticket'], [], null]);
  });

  it("counts one install's bound types only for the version its receipt names", () => {
    const one = (provisionedVersionId: string | null, boundShapes: Scope['boundShapes']) =>
      installReconciled({ id: 's1' as Scope['id'], provisionedVersionId, retirementsFinishedVersionId: provisionedVersionId, boundShapes }, provisionedVersionId).boundShapes;
    expect(one('v2', { versionId: 'v2', types: ['contact'] })).toEqual(['contact']);
    expect(one('v2', { versionId: 'v2', types: [] })).toEqual([]);
    // Written for an older receipt (a control plane that predates the column rewrote the receipt alone).
    expect(one('v2', { versionId: 'v1', types: ['contact'] })).toBeNull();
    expect(one('v2', null)).toBeNull();
    expect(one('v2', undefined)).toBeNull();
    expect(one(null, { versionId: 'v1', types: [] })).toBeNull();
  });

  it('counts as bound what the group reported, and every table-held shape where it did not or has no receipt', () => {
    expect(boundEverOf(group({ boundShapes: ['contact'] }))).toEqual(['contact']);
    expect(boundEverOf(group({ boundShapes: [] }))).toEqual([]);
    expect(boundEverOf(group({ boundShapes: null }))).toBe('unknown');
    expect(boundEverOf(group({ versionId: null, boundShapes: null }))).toBe('unknown');
  });

  it('writes the column paired with its version, sorted and once each, and reads back only what it wrote', () => {
    expect(boundShapesColumn('v2', ['ticket', 'contact', 'ticket'])).toBe('{"version":"v2","types":["contact","ticket"]}');
    expect(boundShapesColumn('v2', [])).toBe('{"version":"v2","types":[]}');
    expect(boundShapesColumn(null, ['contact'])).toBeNull();
    expect(boundShapesColumn('v2', undefined)).toBeNull();
    // App contracts step 5b: the delivered bindings ride the same value, and none is nothing.
    expect(boundShapesColumn('v2', [], [])).toBe('{"version":"v2","types":[]}');
    expect(boundShapesOfColumn(boundShapesColumn('v2', [], ['notes S a']))).toEqual({ versionId: 'v2', types: [], contracts: ['notes S a'] });
    expect(boundShapesOfColumn(boundShapesColumn('v2', ['contact']))).toEqual({ versionId: 'v2', types: ['contact'] });
    for (const bad of [null, undefined, '', 'not json', '{"types":[]}', '{"version":"v2","types":[7]}']) expect(boundShapesOfColumn(bad)).toBeNull();
  });

  it('names the types a group bound, ids only', () => {
    expect(installsReconciledNote(group({ boundShapes: ['contact', 'ticket'] }))).toBe(
      '2 install(s) that last reconciled v3, where links have bound people to contact, ticket (one is s1); the drop waits for their reconcile. ' +
        "If that install's reconcile keeps failing or answers 'unsupported' (an app built on a vertical-host that cannot reconcile), " +
        'no sweep writes its receipt: fix the reconcile or push a version built on a current vertical-host, so the retirement reaches it',
    );
  });

  it('names what an unreported group waits for, and what a vertical built on packages that cannot report must do', () => {
    expect(installsReconciledNote(group({ boundShapes: null }))).toBe(
      '2 install(s) that reconciled v3 without reporting which binding shapes links have bound (one is s1), so every bootstrap ' +
        'shape of v3 with a table holder counts as bound; the drop waits for their report: the sweep reconciles them again each ' +
        "pass. An install whose app's @substrat-run/adapter-cloudflare or @substrat-run/vertical-host predates the binding " +
        'report (#2184) stays here: push a version built on current releases of both packages',
    );
    expect(installsReconciledNote(group({ boundShapes: null, retirementsFinished: false }))).toBe(
      '2 install(s) that reconciled v3 with its retirements not finished and without reporting which binding shapes links have ' +
        'bound (one is s1), so every bootstrap shape of v3 with a table holder counts as bound; the drop waits for their ' +
        'retirements to finish and their report: the sweep reconciles them again each pass. An install whose app\'s ' +
        '@substrat-run/adapter-cloudflare or @substrat-run/vertical-host predates the retirement and binding reports (#2185, ' +
        '#2184) stays here: push a version built on current releases of both packages',
    );
    expect(installsReconciledNote(group({ boundShapes: ['contact'], retirementsFinished: false }))).toMatch(
      /^2 install\(s\) that reconciled v3 with its retirements not finished, where links have bound people to contact \(one is s1\); the drop waits for their retirements to finish:/,
    );
  });

  /**
   * Review of #2220: a receipt behind what the installs run speaks for neither the bindings nor the
   * retirements of what they run: a version that added `bind` may have reconciled and been claimed
   * through without its receipt landing. So the running version is judged as unreported too.
   */
  describe('a receipt behind the version its installs run (review of #2220)', () => {
    it('reads the running version as either driver returns it', () => {
      expect(installsReconciledOf([{ version_id: 'v1', running_version_id: 'v3', finished: 1, bound_types: '[]', installs: 1, example: 's1' }])[0]).toMatchObject({
        versionId: 'v1',
        runningVersionId: 'v3',
      });
    });

    it('binds the parameters in the order the SQL names them: the serving script twice, the vertical, the owner', () => {
      expect(provisionedVersionsParams('acme/v', { ref: 'acme-v', versionId: 'v3' }, 'tenant-a')).toEqual(['acme-v', 'v3', 'acme/v', 'acme-v', 'tenant-a']);
      expect(provisionedVersionsParams('acme/v', null, null)).toEqual([null, null, 'acme/v', null, null]);
    });

    it('judges a lagging group from what it runs as unreported, and from its receipt as reported', () => {
      expect(strandJudgmentsOf(group({ versionId: 'v1', runningVersionId: 'v3', boundShapes: [] }), ['v3'], 'v4').map((j) => [j.from, j.opts.boundEver, j.opts.retiredStillHeld])).toEqual([
        ['v3', 'unknown', true],
        ['v1', [], false],
      ]);
    });

    it('trusts a receipt that is what the installs run (the twin), and one whose running version is not known', () => {
      for (const runningVersionId of ['v3', null]) {
        expect(strandJudgmentsOf(group({ runningVersionId, boundShapes: ['contact'] }), ['v3'], 'v4').map((j) => [j.from, j.opts.boundEver])).toEqual([['v3', ['contact']]]);
      }
    });

    it('judges every version the move leaves for a group with no receipt, and nothing from the version moved onto', () => {
      expect(strandJudgmentsOf(group({ versionId: null, boundShapes: null }), ['v2', 'v3'], 'v4').map((j) => [j.from, j.opts.boundEver])).toEqual([
        ['v2', 'unknown'],
        ['v3', 'unknown'],
      ]);
      expect(strandJudgmentsOf(group({ versionId: 'v1', runningVersionId: 'v4' }), [], 'v4').map((j) => j.from)).toEqual(['v1']);
    });

    it('names the version they run in the refusal, ids only', () => {
      expect(installsReconciledNote(group({ versionId: 'v1', runningVersionId: 'v3', boundShapes: [] }))).toBe(
        '2 install(s) that last reconciled v1 (one is s1), and run v3, which that receipt does not speak for: every bootstrap shape ' +
          'of v3 with a table holder counts as bound and its retirements as not run; the drop waits for their reconcile. ' +
          "If that install's reconcile keeps failing or answers 'unsupported' (an app built on a vertical-host that cannot reconcile), " +
          'no sweep writes its receipt: fix the reconcile or push a version built on a current vertical-host, so the retirement reaches it',
      );
    });
  });
});

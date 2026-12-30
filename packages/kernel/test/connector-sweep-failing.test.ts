import { describe, expect, it } from 'vitest';
import { connectionId, instant, platformActorId, SOURCE_CREDENTIAL_GENERATION_KEY, tenantId } from '@substrat-run/contracts';
import type { SweepRunEntry } from '@substrat-run/contracts';
import { runConnectorSweep, type ConnectorSweeper, type ConnectorSweepOptions } from '../src/platform-sweep.js';
import type { FetchLike } from '../src/connector-transport.js';
import type { ScopeHost, SweepRunFilter, SweepRunInput } from '../src/scope-host.js';
import { setSweepFailing, SWEEP_MARKER_KEY, type SweepMarker } from '../src/connector-sweep-marker.js';

/**
 * A connection whose sweeps achieve nothing was swept at its usual cadence for as long as it kept
 * failing, writing a failed row and filing a failure every time. These hold the sweep to: one retry at
 * the usual cadence, then growing waits with a ceiling; every sweep that does run still filed; the wait
 * ended by a success, a changed binding or a re-stored credential; and nothing that achieves something
 * ever waited out.
 */

const ACTOR = platformActorId.parse('01JZ00000000000000000000SV');
const T = tenantId.parse('01JZ00000000000000000000TN');
const ID = connectionId.parse('01K00000000000000000000001');
const MIN = 60_000;
const PASS = 15 * MIN;
/** Before the real now, so a provider's own interval (judged on the real clock) is always due. */
const START = Date.parse('2026-01-05T00:00:00Z');

function world() {
  const clock = { now: START };
  const ledger: SweepRunEntry[] = [];
  const state = new Map<string, string>();
  const bindings = [{ scopeId: 's1', operation: 'op', permission: 'p', boundAt: '2026-01-01T00:00:00.000Z' }];
  const grants: unknown[] = [];
  /** The tenant's scopes, the one of them that owns the connection, and how often the unfiltered list was read. */
  const scopes = { rows: [] as Record<string, unknown>[], owner: null as string | null, reads: 0 };
  /** The connection's own health line, which a stored credential or a use that works clears. */
  const health: { status: string; lastError: string | null } = { status: 'active', lastError: null };
  const rotate = (generation: number) =>
    void state.set(SOURCE_CREDENTIAL_GENERATION_KEY, JSON.stringify({ generation, rotatedAt: '2026-01-05T00:00:00.000Z' }));
  let seq = 0;
  const write = async (e: SweepRunInput) => {
    ledger.push({
      id: '01Z' + String(++seq).padStart(23, '0'),
      kind: e.kind, unit: e.unit, outcome: e.outcome, tenantId: e.tenantId ?? null, scopeId: null,
      vertical: e.vertical ?? null, version: null, operation: e.operation ?? null, eventType: null, observedAt: null,
      connectionId: e.connectionId ?? null, error: e.error ?? null, elapsedMs: e.elapsedMs ?? null,
      at: instant.parse(e.at ?? new Date(clock.now).toISOString()),
    });
  };
  const host = {
    // The door a sweeper lands through; an operation named `refused` commits nothing.
    getConnectorScope: async () => ({
      invoke: async (operation: string) => {
        if (operation === 'refused') throw new Error('the app refuses this record');
      },
    }),
    admin: {
      listScopes: async (_a: unknown, f: { status?: unknown }) => (f.status ? [] : ((scopes.reads += 1), scopes.rows)),
      listVerticals: async () => [],
      connectionReach: async () => 'own',
      listConnectionGrants: async () => grants,
      listConnections: async () => [{ id: ID, provider: 'acme', tenantId: T, vertical: 'v', revokedAt: null, ownerScopeId: scopes.owner, ...health }],
      recordConnectionUse: async (_id: string, use: { ok: boolean; error?: string }) =>
        void Object.assign(health, use.ok ? { status: 'active', lastError: null } : { status: 'error', lastError: use.error }),
      getConnectorState: async (_id: string, key: string) => {
        const v = state.get(key);
        return v === undefined ? undefined : JSON.parse(v);
      },
      swapConnectorState: async (_id: string, key: string, expected: unknown, value: unknown) => {
        if ((expected === undefined ? undefined : JSON.stringify(expected)) !== state.get(key)) return false;
        state.set(key, JSON.stringify(value));
        return true;
      },
      listSweepRuns: async (_a: unknown, f: SweepRunFilter) =>
        ledger
          .filter((r) => (!f.kind || r.kind === f.kind) && (!f.unit || r.unit === f.unit) && (!f.outcome || r.outcome === f.outcome))
          .reverse()
          .slice(0, f.limit ?? 100),
    },
  } as unknown as ScopeHost;
  const marker = (): SweepMarker | undefined => {
    const v = state.get(SWEEP_MARKER_KEY);
    return v === undefined ? undefined : JSON.parse(v);
  };

  /** Minutes after `START` at which the sweeper was called. */
  const calls: number[] = [];
  const filed: string[] = [];
  const promised: number[] = [];
  /** A binding connector's answer, or a throw. */
  let answer: (door: ScopeHost) => unknown = () => { throw new Error('provider says no'); };
  const sweeper: ConnectorSweeper = async (door) => {
    calls.push((clock.now - START) / MIN);
    return answer(door);
  };
  const run = (extra: Partial<ConnectorSweepOptions> = {}) =>
    runConnectorSweep(host, {
      actor: ACTOR,
      fetch: (() => Promise.reject(new Error('unused'))) as unknown as FetchLike,
      sweepers: { acme: sweeper },
      clock: () => clock.now,
      recordSweepRun: write,
      recordSweepAttempt: write,
      recordFailure: (f) => void filed.push(f.message),
      onNextAttempt: (_id, at) => void promised.push(at),
      connectionLandings: {
        read: async () => ({ kind: 'none' }),
        binders: { acme: { list: async () => bindings, bind: async () => undefined } },
      },
      ...extra,
    });
  /** A pass every quarter hour until `untilMinutes` after `START`. */
  const passes = async (untilMinutes: number, extra?: Partial<ConnectorSweepOptions>) => {
    for (; (clock.now - START) / MIN <= untilMinutes; clock.now += PASS) await run(extra);
  };
  return {
    host, clock, ledger, bindings, grants, scopes, health, rotate, calls, filed, promised, marker, run, passes, write,
    answers: (next: (door: ScopeHost) => unknown) => void (answer = next),
  };
}

describe('a sweep that achieves nothing is waited out in growing steps', () => {
  it('retries once at the usual cadence, then doubles up to six hours, filing every sweep that runs', async () => {
    const w = world();
    await w.passes(24 * 60);
    expect(w.calls).toEqual([0, 15, 45, 105, 225, 465, 825, 1185]);
    // Each sweep that ran has its row and its filed failure; a wait writes neither.
    expect(w.ledger.filter((r) => r.kind === 'connector').map((r) => r.outcome)).toEqual(w.calls.map(() => 'failed'));
    expect(w.filed).toHaveLength(w.calls.length);
    expect(w.ledger.at(-1)?.error).toMatch(/8 sweeps in a row have landed nothing, so the next is not before 2026-01-06T01:45:00\.000Z/);
    expect(w.ledger[0]?.error).not.toMatch(/in a row/);
    // No time is promised to the connection's own alarm: it keeps waking, and sees a change at once.
    expect(w.promised).toEqual([]);
  });

  it('counts a waited-out pass as backing off, and adds nothing to the pass errors the digest mails', async () => {
    const w = world();
    await w.passes(15);
    const report = await w.run();
    expect(report).toMatchObject({ connectionsBackingOff: 1, connectionsSkipped: 1, connectionsSwept: 0, errors: [] });
  });

  it("waits from the provider's own interval", async () => {
    const w = world();
    await w.passes(11 * 60, { sweepEveryMinutes: { acme: 120 } });
    expect(w.calls).toEqual([0, 15, 255, 615]);
  });

  it.each([
    ['the binding is made again', (w: ReturnType<typeof world>): void => { w.bindings[0]!.boundAt = '2026-01-05T00:20:00.000Z'; }],
    ['a binding is added', (w: ReturnType<typeof world>): void => { w.bindings.push({ ...w.bindings[0]!, scopeId: 's2' }); }],
    ['its credential is stored again', (w: ReturnType<typeof world>) => setSweepFailing(w.host, { id: ID, tenantId: T }, null)],
    ['a poll of it succeeds some other way', (w: ReturnType<typeof world>) => w.write({ kind: 'connector', unit: ID, outcome: 'ok', tenantId: T })],
    ['its credential is rotated', (w: ReturnType<typeof world>): void => w.rotate(2)],
    ['it is granted a key', (w: ReturnType<typeof world>): void => void w.grants.push({ connectionId: ID, revokedAt: null, scopeId: 's1', permission: 'p', expiresAt: null })],
  ] as const)('ends the wait when %s, and starts counting again', async (_name, change) => {
    const w = world();
    await w.passes(45);
    expect(w.calls).toEqual([0, 15, 45]);
    w.clock.now = START + 59 * MIN;
    await change(w);
    w.clock.now = START + 60 * MIN;
    await w.passes(75);
    // Swept at once though the wait ran to 105, and once more at the usual cadence.
    expect(w.calls).toEqual([0, 15, 45, 60, 75]);
  });

  it('ends the run at a sweep that succeeds', async () => {
    const w = world();
    await w.passes(15);
    w.answers(() => ({ found: 1, failed: [] }));
    await w.passes(45);
    expect(w.marker()?.failing).toBeUndefined();
    expect(w.calls).toEqual([0, 15, 45]);
  });

  const REFUSED = { scopeId: 's1', error: 'refused', whole: true };

  it.each([
    ['one binding of two still lands', () => ({ found: 2, failed: [REFUSED] })],
    ['the failed sweep landed something', () => ({ found: 1, failed: [REFUSED], landed: 3 })],
    ['the sweeper says nothing about its bindings', () => ({})],
    // One checkout of a binding's several, or one year of two: the rest of that binding may have landed.
    ['a failure does not say its binding failed whole', () => ({ found: 1, landed: 0, failed: [{ scopeId: 's1', error: 'checkout cs_1: refused' }] })],
    ['one scope fails twice and another binding does not', () => ({ found: 2, failed: [REFUSED, REFUSED] })],
  ])('never waits out a connection where %s', async (_name, answer) => {
    const w = world();
    w.answers(answer);
    await w.passes(75);
    expect(w.calls).toEqual([0, 15, 30, 45, 60, 75]);
  });

  it('waits out a connection every binding of which fails whole', async () => {
    const w = world();
    w.answers(() => ({ found: 1, failed: [REFUSED] }));
    await w.passes(75);
    expect(w.calls).toEqual([0, 15, 45]);
  });

  it.each([
    ['the sweep throws', (): unknown => { throw new Error('provider says no'); }],
    ['the connection does not open', (): unknown => { throw new Error('the connection has no readable credential'); }],
    ['a call fails for a whole binding', (): unknown => ({ found: 1, failed: [REFUSED] })],
  ])('keeps the usual cadence for a provider declared never waited out, and writes no wait, where %s', async (_said, answer) => {
    const w = world();
    w.answers(answer);
    await w.passes(75, { sweepNeverWaitedOut: new Set(['acme']) });
    expect(w.calls).toEqual([0, 15, 30, 45, 60, 75]);
    expect(w.marker()?.failing).toBeUndefined();
    expect(w.filed).toHaveLength(w.calls.length);
    expect(w.ledger.some((r) => /in a row/.test(r.error ?? ''))).toBe(false);
  });

  it('does not honour a wait already stored for a provider declared never waited out', async () => {
    const w = world();
    await w.passes(45);
    expect(w.marker()?.failing?.count).toBe(3);
    await w.passes(75, { sweepNeverWaitedOut: new Set(['acme']) });
    expect(w.calls).toEqual([0, 15, 45, 60, 75]);
    expect(w.marker()?.failing).toBeUndefined();
  });

  // A connector that takes payments lands each install through one connection (`exclusive`).
  it('waits at most an hour for a provider that takes payments', async () => {
    const w = world();
    await w.passes(4 * 60, {
      connectionLandings: {
        read: async () => ({ kind: 'none' }),
        binders: { acme: { exclusive: true, list: async () => w.bindings, bind: async () => undefined } },
      },
    });
    expect(w.calls).toEqual([0, 15, 45, 105, 165, 225]);
  });

  it.each([
    ['the hook alone', (w: ReturnType<typeof world>) => setSweepFailing(w.host, { id: ID, tenantId: T }, null)],
    ['the rotation alone, its hook lost', async (w: ReturnType<typeof world>) => w.rotate(2)],
  ])('does not wait after a credential stored while a sweep ran on the old one: %s', async (_name, store) => {
    const w = world();
    await w.passes(30);
    w.clock.now = START + 45 * MIN;
    let first = true;
    w.answers(async () => {
      if (!first) return { found: 1, failed: [] };
      first = false;
      await store(w);
      throw new Error('old key');
    });
    await w.run();
    w.clock.now = START + 60 * MIN;
    await w.passes(75);
    expect(w.calls).toEqual([0, 15, 45, 60, 75]);
  });

  it('never holds a sweep back over a state it cannot read', async () => {
    const w = world();
    await w.passes(45, {
      connectionLandings: {
        read: async () => ({ kind: 'none' }),
        binders: { acme: { list: async () => { throw new Error('unreadable'); }, bind: async () => undefined } },
      },
    });
    expect(w.calls).toEqual([0, 15, 30, 45]);
  });

  const allFailed = { found: 1, failed: [{ scopeId: 's1', error: 'record 3 is refused', whole: true }] };
  const invoke = async (door: ScopeHost, operation: string) => (await door.getConnectorScope(ID, 's1' as never)).invoke(operation);

  it.each([
    ['answers that all of it failed', (): unknown => allFailed],
    ['then throws', (): unknown => { throw new Error('rate limited on page 2'); }],
  ])('is never waited out once something committed through its door, though the sweeper %s', async (_said, ends) => {
    const w = world();
    w.answers(async (door) => {
      await invoke(door, 'land');
      return ends();
    });
    await w.passes(75);
    expect(w.calls).toEqual([0, 15, 30, 45, 60, 75]);
    expect(w.ledger.at(-1)?.error).not.toMatch(/in a row/);
  });

  it('is waited out when everything it tried through its door was refused', async () => {
    const w = world();
    w.answers(async (door) => {
      await invoke(door, 'refused').catch(() => undefined);
      return allFailed;
    });
    await w.passes(75);
    expect(w.calls).toEqual([0, 15, 45]);
  });

  it.each([
    ['one checkout of three fails', { found: 1, checked: 3, landed: 0, failed: [{ scopeId: 's1', error: 'checkout cs_1: refused' }] }],
    ['two years of one binding fail and others were synced', { found: 1, synced: [{ changed: true }], failed: [{ scopeId: 's1', error: 'year 1' }, { scopeId: 's1', error: 'year 2' }] }],
  ])('is not waited out where %s', async (_said, result) => {
    const w = world();
    w.answers(() => result);
    await w.passes(75);
    expect(w.calls).toEqual([0, 15, 30, 45, 60, 75]);
  });
});

describe('a connection that waits for a person', () => {
  const WAITS = { scopeId: 's1', error: 'sign in again', whole: true, waitsForPerson: 'sign-in-ended' };
  const LINE = 'waits for a person to sign in again at the provider, since 2026-01-05T00:00:00.000Z';
  const waiting = () => {
    const w = world();
    w.answers(() => ({ found: 1, failed: [WAITS] }));
    return w;
  };

  it('is swept once more and then once a day, says what it waits for and since when, and files no failure', async () => {
    const w = waiting();
    await w.passes(49 * 60);
    expect(w.calls).toEqual([0, 15, 15 + 24 * 60, 15 + 48 * 60]);
    expect(w.health).toEqual({ status: 'error', lastError: LINE });
    // Written once, however often it is looked at.
    expect(w.ledger.filter((r) => r.kind === 'connector').map((r) => [r.outcome, r.error])).toEqual([['skipped', LINE]]);
    expect(w.filed).toEqual([]);
  });

  it.each([
    ['a new credential is stored', (w: ReturnType<typeof world>): void => { Object.assign(w.health, { status: 'active', lastError: null }); w.rotate(2); }],
    ['a connection test or any other use works', (w: ReturnType<typeof world>): void => void Object.assign(w.health, { status: 'active', lastError: null })],
    ['a poll of it succeeds', (w: ReturnType<typeof world>) => w.write({ kind: 'connector', unit: ID, outcome: 'ok', tenantId: T })],
  ] as const)('is swept at the next pass once %s', async (_name, change) => {
    const w = waiting();
    await w.passes(45);
    expect(w.calls).toEqual([0, 15]);
    w.clock.now = START + 59 * MIN;
    await change(w);
    w.clock.now = START + 60 * MIN;
    await w.passes(90);
    expect(w.calls).toEqual([0, 15, 60, 75]);
  });

  it('goes back to its usual cadence once the daily look finds it working, with nothing left on it', async () => {
    const w = waiting();
    await w.passes(24 * 60);
    w.answers(() => ({ found: 1, failed: [] }));
    await w.passes(24 * 60 + 45);
    expect(w.calls).toEqual([0, 15, 1455, 1470, 1485]);
    expect(w.health).toEqual({ status: 'active', lastError: null });
    expect(w.marker()?.failing).toBeUndefined();
  });

  it.each([
    ['another binding landed', 2, [WAITS], [0, 15, 30, 45, 60, 75]],
    ['another binding failed for its own reason', 2, [WAITS, { scopeId: 's2', error: 'refused', whole: true }], [0, 15, 45]],
    ['the binding that waits also failed for another reason', 1, [WAITS, { scopeId: 's1', error: 'refused', whole: true }], [0, 15, 45]],
  ])('is recorded and paced as any failed sweep where %s', async (_name, found, failed, calls) => {
    const w = world();
    w.answers(() => ({ found, failed }));
    await w.passes(75);
    expect(w.calls).toEqual(calls);
    expect(w.filed).toHaveLength(calls.length);
    expect(w.ledger.filter((r) => r.kind === 'connector').map((r) => r.outcome)).toEqual(calls.map(() => 'failed'));
    expect(w.health.lastError).toBeNull();
  });

  it('is filed as a failure, at the usual cadence, for a provider declared never waited out', async () => {
    const w = waiting();
    await w.passes(45, { sweepNeverWaitedOut: new Set(['acme']) });
    expect(w.calls).toEqual([0, 15, 30, 45]);
    expect(w.filed).toHaveLength(4);
    expect(w.health.lastError).toBeNull();
  });

  it('is looked at every hour for a provider that takes payments', async () => {
    const w = waiting();
    await w.passes(2 * 60 + 15, {
      connectionLandings: {
        read: async () => ({ kind: 'none' }),
        binders: { acme: { exclusive: true, list: async () => w.bindings, bind: async () => undefined } },
      },
    });
    expect(w.calls).toEqual([0, 15, 75, 135]);
  });

  it('starts counting where a run of failures turns into a wait, so its second answer is still asked for', async () => {
    const w = world();
    await w.passes(30);
    w.answers(() => ({ found: 1, failed: [WAITS] }));
    await w.passes(24 * 60);
    expect(w.calls).toEqual([0, 15, 45, 60]);
  });
});

describe("the interval an app's own connector asks for", () => {
  const OK = { found: 1, failed: [], landed: 0, sweepEveryMinutes: 60 };
  const hourly = () => {
    const w = world();
    w.answers(() => OK);
    return w;
  };

  it('holds from the second good sweep on, writes nothing while it holds, and promises the alarm no time', async () => {
    const w = hourly();
    await w.passes(45);
    expect(await w.run()).toMatchObject({ connectionsSkipped: 1, connectionsSwept: 0, connectionsBackingOff: 0, errors: [] });
    w.clock.now += PASS;
    // The first sweep learns the interval; the second ran against a state read before it, which can be compared.
    expect(w.calls).toEqual([0, 15]);
    expect(w.ledger.filter((r) => r.kind === 'connector')).toHaveLength(2);
    expect(await w.run()).toMatchObject({ connectionsSwept: 1 });
    w.clock.now += PASS;
    await w.passes(3 * 60);
    expect(w.calls).toEqual([0, 15, 75, 135]);
    expect(w.promised).toEqual([]);
  });

  it('sweeps at a pass that starts a little early, not a whole pass later', async () => {
    const w = hourly();
    await w.passes(60);
    w.clock.now = START + 75 * MIN - 20_000;
    await w.run();
    expect(w.calls).toHaveLength(3);
  });

  it.each([
    ['a binding is added', (w: ReturnType<typeof world>): void => { w.bindings.push({ ...w.bindings[0]!, scopeId: 's2' }); }, [60]],
    ['it is granted a key', (w: ReturnType<typeof world>): void => void w.grants.push({ connectionId: ID, revokedAt: null, scopeId: 's1', permission: 'p', expiresAt: null }), [60]],
    ['its credential is rotated', (w: ReturnType<typeof world>): void => w.rotate(2), [60]],
    // The hook forgets the interval too, so it is learned again.
    ['its credential is stored again', (w: ReturnType<typeof world>) => setSweepFailing(w.host, { id: ID, tenantId: T }, null), [60, 75]],
  ] as const)('is swept at the next pass once %s', async (_name, change, then) => {
    const w = hourly();
    await w.passes(45);
    w.clock.now = START + 59 * MIN;
    await change(w);
    w.clock.now = START + 60 * MIN;
    await w.passes(105);
    expect(w.calls).toEqual([0, 15, ...then]);
  });

  it('is swept at the next pass once the environment that owns it serves another version, for no read of its own', async () => {
    const w = hourly();
    const environment = { id: 's9', tenantId: T, vertical: 'v', status: 'active', kind: 'preview', forkedFrom: null, verticalVersionId: 'v1', servingRef: 'slot' };
    w.scopes.owner = environment.id;
    w.scopes.rows = [environment];
    await w.passes(45);
    expect(w.calls).toEqual([0, 15]);
    w.scopes.reads = 0;
    environment.verticalVersionId = 'v2';
    await w.passes(60);
    expect(w.calls).toEqual([0, 15, 60]);
    expect(w.scopes.reads).toBe(1);
  });

  it('does not hold after a credential stored while the sweep ran on the old one', async () => {
    const w = hourly();
    await w.passes(0);
    w.answers(async () => {
      await setSweepFailing(w.host, { id: ID, tenantId: T }, null);
      return OK;
    });
    await w.run();
    w.answers(() => OK);
    w.clock.now += PASS;
    await w.passes(60);
    expect(w.calls).toEqual([0, 15, 30]);
  });

  it.each([
    ['a binding failed', { found: 2, failed: [{ scopeId: 's1', error: 'refused' }], landed: 0, sweepEveryMinutes: 60 }],
    // No interval in the answer: a binding has more to read, or its version names none.
    ['the answer names no interval', { found: 1, failed: [], landed: 0 }],
  ])('keeps the usual cadence where %s, though the sweep before it was held', async (_name, answer) => {
    const w = hourly();
    await w.passes(60);
    w.answers(() => answer);
    await w.passes(120);
    expect(w.calls).toEqual([0, 15, 75, 90, 105, 120]);
  });

  it('does not hold a retry after a sweep that never finished', async () => {
    const w = hourly();
    await w.passes(30);
    const m = w.marker()!;
    const died = new Date(START + 30 * MIN).toISOString();
    await w.host.admin.swapConnectorState(ID, SWEEP_MARKER_KEY, m, { ...m, every: { ...m.every!, minutes: 1440 }, open: true, startedAt: died, until: died }, { tenantId: T });
    await w.passes(4 * 60);
    expect(w.calls.filter((c) => c > 15)).not.toEqual([]);
  });

  it("is not read for a provider with an interval of the platform's own", async () => {
    const w = hourly();
    await w.passes(45);
    await w.passes(90, { sweepEveryMinutes: { acme: 15 } });
    expect(w.calls).toEqual([0, 15, 60, 75, 90]);
  });

  it('never holds a sweep back over a state it cannot read', async () => {
    const w = hourly();
    await w.passes(45, {
      connectionLandings: {
        read: async () => ({ kind: 'none' }),
        binders: { acme: { list: async () => { throw new Error('unreadable'); }, bind: async () => undefined } },
      },
    });
    expect(w.calls).toEqual([0, 15, 30, 45]);
  });
});

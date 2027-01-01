import { describe, expect, it } from 'vitest';
import { connectionId, instant, platformActorId, scopeId, tenantId } from '@substrat-run/contracts';
import type { SweepRunEntry } from '@substrat-run/contracts';
import { CONNECTOR_SWEEP_PAUSED, runConnectorSweep, runPlatformSweep, type ConnectorSweepOptions } from '../src/platform-sweep.js';
import type { FetchLike } from '../src/connector-transport.js';
import type { ScopeHost, SweepRunFilter, SweepRunInput } from '../src/scope-host.js';
import { SWEEP_MARKER_KEY, type SweepMarker } from '../src/connector-sweep-marker.js';

/**
 * #3324: one connection's sweep killed the control plane's scheduled pass on every run for three
 * days. A sweep the isolate dies in records nothing, so the next pass ran it again; and it ran
 * before the drains, the digest and the backup, so they never ran at all. These hold the sweep to:
 * an attempt noted before the work, a crashed attempt waited out (doubling, capped), an operator's
 * pause, a per-connection share of the pass, and a pass that can leave the sweep out to run last.
 */

const ACTOR = platformActorId.parse('01JZ00000000000000000000SV');
const T = tenantId.parse('01JZ00000000000000000000TN');
let n = 0;
const cid = () => connectionId.parse('01K' + String(++n).padStart(23, '0'));

/** A host whose sweep ledger is a list: both recorders write to it and `listSweepRuns` reads it. */
function world(providers: Record<string, string>, clock: { now: number }) {
  const ledger: SweepRunEntry[] = [];
  const requests = new Set<string>();
  let seq = 0;
  const write = (e: SweepRunInput) => {
    // The adapters' unique (requestId, kind, unit): a row written under one request id is written once.
    if (e.requestId) {
      const key = `${e.requestId}|${e.kind}|${e.unit}`;
      if (requests.has(key)) return;
      requests.add(key);
    }
    const at = instant.parse(e.at ?? new Date(clock.now).toISOString());
    ledger.push({
      id: '01Z' + String(++seq).padStart(23, '0'),
      kind: e.kind,
      unit: e.unit,
      outcome: e.outcome,
      tenantId: e.tenantId ?? null,
      scopeId: null,
      vertical: e.vertical ?? null,
      version: null,
      operation: e.operation ?? null,
      eventType: null,
      observedAt: null,
      connectionId: e.connectionId ?? null,
      error: e.error ?? null,
      elapsedMs: e.elapsedMs ?? null,
      at,
    });
  };
  const connections = Object.entries(providers).map(([id, provider]) => ({ id, provider, tenantId: T, vertical: 'v', revokedAt: null }));
  // Connector state as the adapters keep it: a stored string per key, compared as one by the swap.
  const state = new Map<string, string>();
  const host = {
    admin: {
      listScopes: async () => [],
      listConnections: async () => connections,
      getConnectorState: async (id: string, key: string) => {
        const v = state.get(`${id}|${key}`);
        return v === undefined ? undefined : JSON.parse(v);
      },
      swapConnectorState: async (id: string, key: string, expected: unknown, value: unknown) => {
        const k = `${id}|${key}`;
        if ((expected === undefined ? undefined : JSON.stringify(expected)) !== state.get(k)) return false;
        state.set(k, JSON.stringify(value));
        return true;
      },
      listSweepRuns: async (_a: unknown, f: SweepRunFilter) =>
        ledger
          .filter((r) => (!f.kind || r.kind === f.kind) && (!f.unit || r.unit === f.unit) && (!f.outcome || r.outcome === f.outcome))
          .reverse()
          .slice(0, f.limit ?? 100),
    },
  } as unknown as ScopeHost;
  const marker = (id: string): SweepMarker | undefined => {
    const v = state.get(`${id}|${SWEEP_MARKER_KEY}`);
    return v === undefined ? undefined : JSON.parse(v);
  };
  const setMarker = (id: string, m: SweepMarker) => void state.set(`${id}|${SWEEP_MARKER_KEY}`, JSON.stringify(m));
  return { host, ledger, write, marker, setMarker };
}

const FETCH = (() => Promise.reject(new Error('unused'))) as unknown as FetchLike;
const MIN = 60_000;

function options(w: ReturnType<typeof world>, clock: { now: number }, sweepers: ConnectorSweepOptions['sweepers'], extra: Partial<ConnectorSweepOptions> = {}): ConnectorSweepOptions {
  return {
    actor: ACTOR,
    fetch: FETCH,
    sweepers,
    clock: () => clock.now,
    recordSweepRun: async (e) => w.write(e),
    recordSweepAttempt: async (e) => w.write(e),
    ...extra,
  };
}

/**
 * An attempt row with no outcome after it: what an older control plane left when its pass died inside a
 * sweep, and what this one writes for an open marker it finds past its time.
 */
const diedIn = (w: ReturnType<typeof world>, id: string) =>
  w.write({ kind: 'connector-attempt', unit: id, outcome: 'started', tenantId: null, connectionId: id });

/** What a pass that died inside a sweep leaves now: the attempt's marker, open, and no outcome after it. */
const openMarker = (w: ReturnType<typeof world>, id: string, startedAt: number, untilAfterMs = 20 * MIN): SweepMarker => {
  const m = { holder: `holder-${id}-${startedAt}`, startedAt: new Date(startedAt).toISOString(), until: new Date(startedAt + untilAfterMs).toISOString(), open: true };
  w.setMarker(id, m);
  return m;
};
const attempts = (w: ReturnType<typeof world>, id: string) => w.ledger.filter((r) => r.kind === 'connector-attempt' && r.unit === id);

describe('the connector sweep notes each attempt before the work (#3324)', () => {
  it('opens the attempt marker before the sweeper runs, closes it after, and writes only the outcome row', async () => {
    const clock = { now: Date.parse('2026-11-22T10:00:00Z') };
    const id = cid();
    const w = world({ [id]: 'acme' }, clock);
    let atCall: { marker?: SweepMarker; rows: string[] } = { rows: [] };
    await runConnectorSweep(w.host, options(w, clock, { acme: async () => { atCall = { marker: w.marker(id), rows: w.ledger.map((r) => `${r.kind}:${r.outcome}`) }; } }));
    expect(atCall).toEqual({ marker: expect.objectContaining({ open: true, startedAt: new Date(clock.now).toISOString() }), rows: [] });
    expect(w.ledger.map((r) => `${r.kind}:${r.outcome}`)).toEqual(['connector:ok']);
    expect(w.marker(id)).toMatchObject({ open: false, holder: atCall.marker!.holder, startedAt: atCall.marker!.startedAt, endedAt: expect.any(String) });
  });

  it('does not sweep a connection whose attempt could not be noted', async () => {
    const clock = { now: Date.parse('2026-11-22T10:00:00Z') };
    const id = cid();
    const w = world({ [id]: 'acme' }, clock);
    let polls = 0;
    const host = { admin: { ...w.host.admin, swapConnectorState: async () => { throw new Error('directory down'); } } } as unknown as ScopeHost;
    const report = await runConnectorSweep(host, options(w, clock, { acme: async () => { polls += 1; } }));
    expect(polls).toBe(0);
    expect(report.errors[0]?.error).toMatch(/cannot note the sweep's attempt/);
  });
});

describe('a sweep the pass died in is waited out, not run again on the next pass (#3324)', () => {
  it('waits out one unfinished attempt, then retries it once and files a staff failure', async () => {
    const clock = { now: Date.parse('2026-11-22T10:00:00Z') };
    const bad = cid();
    const good = cid();
    const w = world({ [bad]: 'acme', [good]: 'acme' }, clock);
    diedIn(w, bad);
    const swept: string[] = [];
    const failures: string[] = [];
    const opts = options(w, clock, { acme: async (_h, id) => { swept.push(id); } }, { recordFailure: (f) => void failures.push(f.message) });

    // 10 minutes on: well inside 30 minutes ±20%. The other connection is swept as usual.
    clock.now += 10 * MIN;
    const waiting = await runConnectorSweep(w.host, opts);
    expect(swept).toEqual([good]);
    expect(waiting.connectionsBackingOff).toBe(1);
    expect(waiting.errors).toEqual([expect.objectContaining({ id: bad, error: expect.stringMatching(/did not finish.*next attempt after/) })]);
    expect(failures).toEqual([]);

    // 40 minutes on: past it. Retried, and the digest gets one row saying why.
    clock.now += 30 * MIN;
    swept.length = 0;
    await runConnectorSweep(w.host, opts);
    expect(swept.sort()).toEqual([bad, good].sort());
    expect(failures).toEqual([expect.stringMatching(/the last 1 sweep of connection .* did not finish.*trying again/)]);

    // That retry finished, so nothing is waited out on the pass after.
    clock.now += 1 * MIN;
    swept.length = 0;
    expect((await runConnectorSweep(w.host, opts)).connectionsBackingOff).toBe(0);
    expect(swept).toHaveLength(2);
  });

  it('doubles the wait with each unfinished attempt in a row, up to the cap', async () => {
    const clock = { now: Date.parse('2026-11-22T10:00:00Z') };
    const id = cid();
    const w = world({ [id]: 'acme' }, clock);
    let polls = 0;
    const opts = options(w, clock, { acme: async () => { polls += 1; } }, { connectorCrashBackoff: { baseDelayMs: 10 * MIN, maxDelayMs: 30 * MIN } });
    const passAt = async (minutesAfterLastAttempt: number) => {
      const at = Date.parse(w.ledger.at(-1)!.at);
      clock.now = at + minutesAfterLastAttempt * MIN;
      return runConnectorSweep(w.host, opts);
    };

    diedIn(w, id);
    diedIn(w, id); // two in a row: 20 minutes ±20%
    expect((await passAt(15)).connectionsBackingOff).toBe(1);
    diedIn(w, id);
    diedIn(w, id); // four in a row: 80 minutes, capped at 30 ±20%
    expect((await passAt(23)).connectionsBackingOff).toBe(1);
    expect((await passAt(37)).connectionsBackingOff).toBe(0);
    expect(polls).toBe(1);
  });
});

describe("an operator's pause (#3324)", () => {
  it('skips a paused connection without an attempt or a poll, and says so on its row', async () => {
    const clock = { now: Date.parse('2026-11-22T10:00:00Z') };
    const paused = cid();
    const other = cid();
    const w = world({ [paused]: 'acme', [other]: 'acme' }, clock);
    const swept: string[] = [];
    const report = await runConnectorSweep(w.host, options(w, clock, { acme: async (_h, id) => { swept.push(id); } }, { pausedConnections: new Set([paused]) }));
    expect(swept).toEqual([other]);
    expect(report).toMatchObject({ connectionsPaused: 1, connectionsSkipped: 1, connectionsSwept: 1 });
    expect(w.ledger.filter((r) => r.unit === paused)).toEqual([expect.objectContaining({ kind: 'connector', outcome: 'skipped', error: CONNECTOR_SWEEP_PAUSED })]);
  });
});

describe("each connection's share of the pass (#3324)", () => {
  it('fails the connection that reads past its share and still sweeps the others', async () => {
    const clock = { now: Date.parse('2026-11-22T10:00:00Z') };
    const big = cid();
    const small = cid();
    const w = world({ [big]: 'big', [small]: 'small' }, clock);
    const fetch = (async (url: string) => new Response('x'.repeat(url.endsWith('/big') ? 2_000 : 10))) as unknown as FetchLike;
    const report = await runConnectorSweep(w.host, {
      ...options(w, clock, {
        big: async (_h, _id, deps) => (await deps.fetch('https://p.example/big')).text(),
        small: async (_h, _id, deps) => (await deps.fetch('https://p.example/small')).text(),
      }),
      fetch,
      connectorBudget: { maxBytes: 1_000 },
    });
    expect(report.connectionsSwept).toBe(1);
    const outcome = (id: string) => w.ledger.find((r) => r.kind === 'connector' && r.unit === id);
    expect(outcome(big)).toMatchObject({ outcome: 'failed' });
    expect(outcome(small)).toMatchObject({ outcome: 'ok' });
    expect(report.errors).toEqual([expect.objectContaining({ id: big, error: expect.stringMatching(/1000 bytes of response bodies/) })]);
  });

  it('says a limit ran out, not that nothing landed, for a binding the pass had no time left for, beside one that was refused', async () => {
    const clock = { now: Date.parse('2026-11-22T10:00:00Z') };
    const id = cid();
    const [late, refused] = [scopeId.parse('01JZ00000000000000000000SA'), scopeId.parse('01JZ00000000000000000000SB')];
    const w = world({ [id]: 'acme' }, clock);
    const filed: { scopeId?: string | null; message: string }[] = [];
    await runConnectorSweep(w.host, {
      ...options(w, clock, {
        acme: async (_h, _id, deps) => {
          clock.now += 10 * MIN;
          const spent = await deps.fetch('https://p.example').then(() => '', (e: Error) => e.message);
          return { found: 3, failed: [{ scopeId: late, error: spent }, { scopeId: refused, error: 'closed for the year' }] };
        },
      }),
      recordFailure: (f) => void filed.push(f as never),
      connectionLandings: { read: async () => ({ kind: 'none' }), binders: { acme: { list: async () => [], bind: async () => undefined } } },
    });
    expect(w.ledger.find((r) => r.kind === 'connector')?.error).toMatch(
      /^1 of 3 bindings did not land; this connection's time limit for one pass ran out before 1 of 3 bindings finished; what was landed is kept \(reference/,
    );
    const said = (scope: string) => filed.filter((f) => f.scopeId === scope).map((f) => f.message);
    expect(said(late)).toEqual([expect.stringMatching(/time limit for one pass ran out before the acme sweep finished in this app/)]);
    expect(said(refused)).toEqual([expect.stringMatching(/^the acme sweep did not land in this app/)]);
  });
});

describe('a pass that leaves the connector sweep to its caller (#3324)', () => {
  it('reads no connection when sweepConnectors is false', async () => {
    let listed = 0;
    const host = { admin: { listScopes: async () => [], listConnections: async () => { listed += 1; return []; } } } as unknown as ScopeHost;
    const report = await runPlatformSweep(host, { actor: ACTOR, fetch: FETCH, sweepers: {}, sweepConnectors: false, drainRetries: false, reconcileMigrations: false });
    expect(listed).toBe(0);
    expect(report.connectionsSwept).toBe(0);
  });
});

describe('a sweep of the connections it is handed (K-69, step 4.2)', () => {
  it('lists nothing, and says when a waited-out connection is worth trying again', async () => {
    // The poll interval is judged against the real clock, so this world starts at it.
    const clock = { now: Date.now() };
    const crashed = cid();
    const polled = cid();
    const w = world({ [crashed]: 'acme', [polled]: 'hourly' }, clock);
    let listed = 0;
    const host = { admin: { ...w.host.admin, listConnections: async () => { listed += 1; return []; } } } as unknown as ScopeHost;
    const connection = (id: string, provider: string) => ({ id, provider, tenantId: T, vertical: 'v', revokedAt: null }) as never;
    const swept: string[] = [];
    const next = new Map<string, number>();
    const opts = options(w, clock, { acme: async (_h, id) => void swept.push(id), hourly: async (_h, id) => void swept.push(id) }, {
      sweepEveryMinutes: { hourly: 60 },
      connections: [connection(crashed, 'acme'), connection(polled, 'hourly')],
      onNextAttempt: (id, at) => void next.set(id, at),
    });
    diedIn(w, crashed);
    await runConnectorSweep(host, opts);
    expect(listed).toBe(0);
    // Swept: not reported. Backing off: reported at the back-off's end, 30 minutes ±20% on.
    expect(swept).toEqual([polled]);
    expect(next.get(crashed)! - clock.now).toBeGreaterThanOrEqual(24 * MIN);
    expect(next.get(crashed)! - clock.now).toBeLessThanOrEqual(36 * MIN);
    expect(next.has(polled)).toBe(false);
    // At once again, the hourly provider is inside its interval: reported at its end.
    const polledAt = Date.parse(w.ledger.find((r) => r.kind === 'connector' && r.unit === polled)!.at);
    await runConnectorSweep(host, opts);
    expect(next.get(polled)).toBe(polledAt + 60 * MIN);
    expect(swept).toEqual([polled]);
  });
});

describe('the attempt marker in place of an attempt row per sweep', () => {
  const T0 = Date.parse('2026-11-22T10:00:00Z');
  /** An older control plane's back-off rule (#3324): attempts newer than the newest outcome, as it reads rows. */
  const olderStreak = (w: ReturnType<typeof world>, id: string) => {
    const outcome = w.ledger.filter((r) => r.kind === 'connector' && r.unit === id).at(-1);
    return attempts(w, id).filter((a) => !outcome || a.at > outcome.at).length;
  };
  const outcomes = (w: ReturnType<typeof world>, id: string) => w.ledger.filter((r) => r.kind === 'connector' && r.unit === id).map((r) => r.outcome);

  it('writes the attempt row of a sweep that ended without closing its marker, once, at its start, and waits it out', async () => {
    const clock = { now: T0 };
    const id = cid();
    const w = world({ [id]: 'acme' }, clock);
    let polls = 0;
    const opts = options(w, clock, { acme: async () => { polls += 1; } });
    const died = openMarker(w, id, T0);
    clock.now = T0 + 21 * MIN; // past its `until`
    expect((await runConnectorSweep(w.host, opts)).connectionsBackingOff).toBe(1);
    expect(attempts(w, id)).toEqual([expect.objectContaining({ at: died.startedAt, tenantId: null, error: expect.stringMatching(/ended before it finished/) })]);
    expect(w.marker(id)).toMatchObject({ holder: died.holder, open: false, streak: 1, crashedAt: died.startedAt });
    clock.now += 2 * MIN; // still inside the back-off: nothing read from rows, nothing written twice
    await runConnectorSweep(w.host, opts);
    expect(attempts(w, id)).toHaveLength(1);
    expect(polls).toBe(0);
    clock.now = T0 + 60 * MIN; // past it: retried, and the finished retry ends the streak
    await runConnectorSweep(w.host, opts);
    expect(polls).toBe(1);
    expect(w.marker(id)).toMatchObject({ open: false });
    expect(w.marker(id)?.streak).toBeUndefined();
  });

  it('a pass that dies mid-sweep leaves the connection to be swept at the next ordinary pass', async () => {
    const clock = { now: T0 };
    const id = cid();
    const w = world({ [id]: 'acme' }, clock);
    let polls = 0;
    const opts = options(w, clock, { acme: async () => { polls += 1; } });
    const died = openMarker(w, id, T0); // the pass died inside the sweep: open, inside its `until`
    clock.now = T0 + 15 * MIN; // the next pass, at its ordinary time
    const report = await runConnectorSweep(w.host, opts);
    expect(report).toMatchObject({ connectionsSwept: 1, connectionsBackingOff: 0 });
    expect(polls).toBe(1);
    // The dead attempt is kept beside the finished one, and told once its time is past, as a row.
    expect(w.marker(id)).toMatchObject({ open: false, pending: [expect.objectContaining({ holder: died.holder })] });
    clock.now = T0 + 30 * MIN;
    await runConnectorSweep(w.host, opts);
    expect(attempts(w, id)).toEqual([expect.objectContaining({ at: died.startedAt })]);
    expect(polls).toBe(2); // and no back-off: a later sweep finished after it, as its row said before
    expect(w.marker(id)?.pending).toBeUndefined();
  });

  it('two owners overlapping both sweep, and neither close closes the other one\'s attempt', async () => {
    const clock = { now: T0 };
    const id = cid();
    const w = world({ [id]: 'acme' }, clock);
    const releases: (() => void)[] = [];
    let polls = 0;
    const blocking = options(w, clock, { acme: async () => { polls += 1; await new Promise<void>((r) => releases.push(r)); } });
    const pass = runConnectorSweep(w.host, blocking);
    await new Promise((r) => setTimeout(r, 0));
    clock.now += 5 * MIN;
    const alarm = runConnectorSweep(w.host, blocking); // the connection's own object, while the pass still runs
    await new Promise((r) => setTimeout(r, 0));
    expect(polls).toBe(2);
    const later = w.marker(id)!;
    expect(later).toMatchObject({ open: true, pending: [expect.anything()] });
    releases[0]!(); // the earlier one ends first: the later one's attempt stays open
    await pass;
    expect(w.marker(id)).toMatchObject({ holder: later.holder, open: true });
    expect(w.marker(id)?.pending).toBeUndefined();
    releases[1]!();
    await alarm;
    expect(w.marker(id)).toMatchObject({ holder: later.holder, open: false });
    clock.now += 60 * MIN;
    await runConnectorSweep(w.host, options(w, clock, { acme: async () => undefined }));
    expect(attempts(w, id)).toEqual([]);
    expect(outcomes(w, id)).toEqual(['ok', 'ok', 'ok']);
  });

  it('an earlier owner closing late takes its attempt out of the later one\'s marker', async () => {
    const clock = { now: T0 };
    const id = cid();
    const w = world({ [id]: 'acme' }, clock);
    let release: () => void = () => undefined;
    const pass = runConnectorSweep(w.host, options(w, clock, { acme: () => new Promise<void>((r) => { release = r; }) }));
    await new Promise((r) => setTimeout(r, 0));
    clock.now += 5 * MIN;
    await runConnectorSweep(w.host, options(w, clock, { acme: async () => undefined })); // the later one finishes first
    expect(w.marker(id)).toMatchObject({ open: false, pending: [expect.anything()] });
    release();
    await pass;
    expect(w.marker(id)).toMatchObject({ open: false });
    expect(w.marker(id)?.pending).toBeUndefined();
    clock.now += 60 * MIN;
    await runConnectorSweep(w.host, options(w, clock, { acme: async () => undefined }));
    expect(attempts(w, id)).toEqual([]);
  });

  it('keeps at most three earlier attempts open beside its own, and writes the oldest beyond that as an attempt row', async () => {
    const clock = { now: T0 };
    const id = cid();
    const w = world({ [id]: 'acme' }, clock);
    const at = (m: number) => new Date(T0 + m * MIN).toISOString();
    const entry = (m: number) => ({ holder: `h${m}`, startedAt: at(m), until: at(m + 20) });
    w.setMarker(id, { ...entry(3), open: true, pending: [entry(0), entry(1), entry(2)] });
    clock.now = T0 + 4 * MIN;
    await runConnectorSweep(w.host, options(w, clock, { acme: async () => undefined }));
    // Written as an attempt row of the kind noted before every sweep: no reason, at its start, once.
    expect(attempts(w, id)).toEqual([expect.objectContaining({ at: at(0), error: null })]);
    expect(w.marker(id)?.pending?.map((p) => p.holder)).toEqual(['h1', 'h2', 'h3']);
  });

  it('closes each kind of row only after its write has landed, however late it lands', async () => {
    const clock = { now: T0 };
    const id = cid();
    const w = world({ [id]: 'acme' }, clock);
    const landedWhile: string[] = [];
    // The write lands a few ticks after the recorder is called, as the directory's does; what counts is
    // whether the attempt is still open when it lands.
    const late = (sweeper: ConnectorSweepOptions['sweepers'][string]) =>
      options(w, clock, { acme: sweeper }, {
        recordSweepRun: async (e) => {
          const holder = w.marker(id)?.holder;
          await new Promise((r) => setTimeout(r, 5));
          // Still this sweep's attempt, and still open: not closed, and not a later sweep's.
          const m = w.marker(id);
          landedWhile.push(`${e.outcome}:${m?.open && m.holder === holder ? 'open' : 'closed'}`);
          w.write(e);
        },
        connectionLandings: { read: async () => ({ kind: 'none' }), binders: {}, binderFor: () => ({ list: async () => [], bind: async () => undefined }) },
      });
    const results: ConnectorSweepOptions['sweepers'][string][] = [
      async () => { throw new Error('provider down'); },
      async () => ({ found: 0, failed: [] }),
      async () => ({ found: 1, failed: [], unsupported: [{ scopeId: 's1', reason: 'not this kind' }] }),
      async () => ({ found: 1, failed: [], landed: 0 }),
    ];
    for (const sweeper of results) {
      await runConnectorSweep(w.host, late(sweeper));
      clock.now += 15 * MIN;
    }
    expect(landedWhile).toEqual(['failed:open', 'skipped:open', 'unsupported:open', 'ok:open']);
  });

  it("an ok row carries the sweeper's notes, each once, and a failed one leaves them out", async () => {
    const clock = { now: T0 };
    const id = cid();
    const w = world({ [id]: 'acme' }, clock);
    const notes = ['s1', 's2'].map((scopeId) => ({ scopeId, said: 'the account is closed for the day' }));
    const written: [string, string | null | undefined][] = [];
    const results: ConnectorSweepOptions['sweepers'][string][] = [
      async () => ({ found: 2, failed: [], notes }),
      async () => ({ found: 2, failed: [] }),
      async () => ({ found: 2, failed: [{ scopeId: 's1', error: 'refused' }], notes }),
    ];
    for (const sweeper of results) {
      await runConnectorSweep(w.host, options(w, clock, { acme: sweeper }, {
        recordSweepRun: async (e) => { written.push([e.outcome, e.error]); },
        connectionLandings: { read: async () => ({ kind: 'none' }), binders: {}, binderFor: () => ({ list: async () => [], bind: async () => undefined }) },
      }));
      clock.now += 15 * MIN;
    }
    expect(written).toEqual([['ok', 'the account is closed for the day'], ['ok', undefined], ['failed', expect.not.stringContaining('closed for the day')]]);
  });

  it('a failed row that never lands keeps the attempt open, so a pass ending there is told as a died sweep', async () => {
    const clock = { now: T0 };
    const id = cid();
    const w = world({ [id]: 'acme' }, clock);
    // A recorder whose write is still in flight when the pass ends: it never settles, and never lands.
    const stuck = options(w, clock, { acme: async () => { throw new Error('provider down'); } }, { recordSweepRun: () => new Promise<never>(() => undefined) });
    void runConnectorSweep(w.host, stuck);
    await new Promise((r) => setTimeout(r, 10));
    expect(w.marker(id)?.open).toBe(true);
    clock.now += 21 * MIN;
    expect((await runConnectorSweep(w.host, options(w, clock, { acme: async () => undefined }))).connectionsBackingOff).toBe(1);
    expect(attempts(w, id)).toHaveLength(1);
  });

  it("does not overwrite another owner's marker when its writes keep losing, and waits a pass instead", async () => {
    const clock = { now: T0 };
    const id = cid();
    const w = world({ [id]: 'acme' }, clock);
    const theirs = openMarker(w, id, T0);
    const admin = (w.host as unknown as { admin: { swapConnectorState: unknown; putConnectorState?: unknown } }).admin;
    admin.swapConnectorState = async () => false;
    // A put that would succeed, so a fallback to it shows: it would replace their open attempt.
    let puts = 0;
    admin.putConnectorState = async (cid: string, key: string, value: unknown) => {
      puts += 1;
      w.setMarker(cid, value as SweepMarker);
      void key;
    };
    let polls = 0;
    clock.now += MIN;
    const report = await runConnectorSweep(w.host, options(w, clock, { acme: async () => { polls += 1; } }));
    expect(polls).toBe(0);
    expect(report.connectionsSkipped).toBe(1);
    expect(puts).toBe(0);
    expect(w.marker(id)).toEqual(theirs);
  });

  it.each([
    ['fails', (release: { fn: () => void }) => new Promise<unknown>((_r, reject) => { release.fn = () => reject(new Error('provider down')); })],
    ['lands nothing (an OK that may repeat)', (release: { fn: () => void }) => new Promise<unknown>((resolve) => { release.fn = () => resolve({ landed: 0 }); })],
  ] as const)("another owner's sweep that %s does not make this attempt's death read as finished", async (_name, sweep) => {
    const clock = { now: T0 };
    const id = cid();
    const w = world({ [id]: 'acme' }, clock);
    const release = { fn: () => undefined as void };
    // The earlier owner, still sweeping when the later one starts. Its row is stamped a moment after the
    // recorder is called, as a real write is.
    const earlier = runConnectorSweep(w.host, options(w, clock, { acme: () => sweep(release) }, {
      recordSweepRun: async (e) => { clock.now += 1; w.write(e); },
    }));
    await new Promise((r) => setTimeout(r, 0));
    clock.now += 2 * MIN;
    // The later owner dies inside its sweep: its marker stays open.
    void runConnectorSweep(w.host, options(w, clock, { acme: () => new Promise<void>(() => undefined) }));
    await new Promise((r) => setTimeout(r, 0));
    clock.now += MIN;
    release.fn(); // the earlier one ends, writing its row after the later one started, and closes
    await earlier;
    expect(w.marker(id)).toMatchObject({ open: true, othersClosedAt: expect.any(String) });
    clock.now += 21 * MIN;
    await runConnectorSweep(w.host, options(w, clock, { acme: async () => undefined }));
    expect(attempts(w, id)).toHaveLength(1); // the later one's death is told
  });

  it('two owners finding one crashed marker write its attempt row once', async () => {
    const clock = { now: T0 };
    const id = cid();
    const w = world({ [id]: 'acme' }, clock);
    openMarker(w, id, T0);
    clock.now = T0 + 21 * MIN;
    const opts = options(w, clock, { acme: async () => undefined });
    await Promise.all([runConnectorSweep(w.host, opts), runConnectorSweep(w.host, opts)]);
    expect(attempts(w, id)).toHaveLength(1);
  });

  it('every row is written before the close, and an outcome after an open marker is no crash', async () => {
    const clock = { now: T0 };
    const id = cid();
    const w = world({ [id]: 'acme' }, clock);
    const seen: string[] = [];
    const watching = (sweeper: ConnectorSweepOptions['sweepers'][string]) =>
      options(w, clock, { acme: sweeper }, { recordSweepRun: async (e) => { seen.push(`${e.outcome}${e.mayRepeat ? '~' : ''}:${w.marker(id)?.open ? 'open' : 'closed'}`); w.write(e); } });
    await runConnectorSweep(w.host, watching(async () => ({ landed: 0 })));
    clock.now += 15 * MIN;
    await runConnectorSweep(w.host, watching(async () => undefined)); // a sweeper that counts nothing always writes
    clock.now += 15 * MIN;
    await runConnectorSweep(w.host, watching(async () => { throw new Error('provider down'); }));
    expect(seen).toEqual(['ok~:open', 'ok:open', 'failed:open']);
    expect(w.marker(id)?.open).toBe(false);
    // A failed sweep whose pass ended after its row and before its close: open past its time, with an
    // outcome since it started. A finished sweep, so no attempt row and no back-off.
    const lost = openMarker(w, id, clock.now - MIN);
    clock.now += 21 * MIN;
    const report = await runConnectorSweep(w.host, options(w, clock, { acme: async () => undefined }));
    expect(report).toMatchObject({ connectionsSwept: 1, connectionsBackingOff: 0 });
    expect(attempts(w, id)).toEqual([]);
    expect(w.marker(id)?.holder).not.toBe(lost.holder);
  });

  it('gives an older control plane, which reads attempt rows, no crash streak it did not have', async () => {
    const clock = { now: T0 };
    const id = cid();
    const w = world({ [id]: 'acme' }, clock);
    const opts = options(w, clock, { acme: async () => undefined });
    for (let i = 0; i < 3; i++) { await runConnectorSweep(w.host, opts); clock.now += 15 * MIN; }
    expect(olderStreak(w, id)).toBe(0);
    // A sweep this one left open (its pass died, or a rollback came first): no row, so no streak.
    openMarker(w, id, clock.now);
    expect(olderStreak(w, id)).toBe(0);
    // Found later, its row is written; the first outcome after it ends the streak for both readers.
    clock.now += 21 * MIN;
    await runConnectorSweep(w.host, opts);
    expect(olderStreak(w, id)).toBe(1);
    clock.now += 40 * MIN;
    await runConnectorSweep(w.host, opts);
    expect(olderStreak(w, id)).toBe(0);
  });

  it('a connection with no marker yet is told from the attempt rows before it, as before', async () => {
    const clock = { now: T0 };
    const id = cid();
    const w = world({ [id]: 'acme' }, clock);
    diedIn(w, id);
    clock.now += 10 * MIN;
    expect((await runConnectorSweep(w.host, options(w, clock, { acme: async () => undefined }))).connectionsBackingOff).toBe(1);
    expect(w.marker(id)).toBeUndefined();
  });
});

import type { Connection, ConnectorPersonWait } from '@substrat-run/contracts';
import type { ConnectionOfTenant, ScopeHost } from './scope-host.js';
import { ulid } from './ulid.js';

/**
 * A connection's sweep attempt, kept as one value in the connection's own connector state rather than
 * as a sweep-run row per attempt (#3324's `connector-attempt`). Opened before the sweeper runs and
 * closed after it: each a one-row update where the attempt row was an insert of the row and its index
 * entries. A sweep the pass died in leaves it open; a later sweep of that connection, by the pass or by
 * the connection's own object, writes the `connector-attempt` row then, at the attempt's own start and
 * under its id, so every reader of attempt rows (the failing-syncs view, the console) reads what it read
 * before, and two owners finding it write it once.
 *
 * It decides nothing about WHEN a connection is swept: both owners sweep exactly as before. `until` only
 * tells a sweep still running from one that died. Two sweeps of one connection can overlap (the pass and
 * the connection's own object): the later start takes the marker and keeps the earlier one in `pending`,
 * which the earlier one's close takes out again, so a close never closes another holder's attempt and
 * an earlier sweep that dies is still told.
 *
 * `streak` is the crash back-off's count (#3324): sweeps in a row that died, reset by one that finished.
 * Kept here, a sweep in the steady state reads no attempt rows to decide it.
 */
export const SWEEP_MARKER_KEY = 'platform:sweep-attempt';

/** One attempt: its id (also the `requestId` its crash row is written under), its start and its time. */
export interface SweepAttempt {
  holder: string;
  startedAt: string;
  /** Past this, an attempt still open is a sweep that ended without closing it. */
  until: string;
}

/** A run of sweeps that achieved nothing, waited out in growing steps. */
export interface SweepFailing {
  /** Runs in a row that achieved nothing. */
  count: number;
  /** When the newest of them ended. */
  at: string;
  /** No sweep before this, while what it ran against is unchanged. */
  notBefore: string;
  /** The releases and bindings the newest of them ran against. */
  against: string;
  /** Set where every one of them said it waits for a person: held for a day at a time, and no failure filed. */
  person?: ConnectorPersonWait;
}

/** The interval an app's own connector declares (`sweepEveryMinutes`), and what holds it. */
export interface SweepEvery {
  minutes: number;
  /**
   * What the newest sweep ran against, read before it started. Set only where that sweep went well and had
   * nothing left to read: without it the next sweep is not held.
   */
  against?: string;
}

export interface SweepMarker extends SweepAttempt {
  open: boolean;
  /** Set while sweeps in a row achieve nothing; dropped by one that does not. */
  failing?: SweepFailing;
  /** How often the app's own connector asks to be swept, where its last finished sweep said. */
  every?: SweepEvery;
  endedAt?: string;
  /** Sweeps in a row that died; absent is none. */
  streak?: number;
  /** When the newest of them started. */
  crashedAt?: string;
  /** Earlier attempts still open when this one started: another owner's sweep, running or dead. */
  pending?: SweepAttempt[];
  /** When the last sweep that read its provider started (an `ok`, `failed` or `unsupported` outcome): the poll interval's clock. */
  lastPolledAt?: string;
  /** When the last `ok` sweep ended: a binding's "last ok", while its row may be held back. */
  lastOkAt?: string;
  /** The last sweep that landed something, and how much, where the sweeper said. */
  lastLandedAt?: string;
  lastLanded?: number;
  /**
   * When an earlier attempt in `pending` closed while this one was open. That sweep's outcome row is as
   * new as this one's would be, so this attempt counts as finished only on an outcome newer than this.
   */
  othersClosedAt?: string;
}

/** What a finished sweep's close notes beside it. */
export interface SweepCloseNote {
  outcome: 'ok' | 'failed' | 'skipped' | 'unsupported';
  /** What the sweeper said it landed; null or absent when it says nothing. */
  landed?: number | null;
  /** This sweep achieved nothing: how long the next is waited out. Absent ends a run of them. */
  failing?: SweepFailing;
  /** The interval this sweep's connector declares, `null` for none. Absent keeps what was said before and holds nothing. */
  every?: SweepEvery | null;
}

/** What a sweep read: the marker as it was stored (for the swap) and parsed, or neither. */
export interface SweepMarkerRead {
  raw: unknown;
  marker: SweepMarker | null;
}

const isAttempt = (v: unknown): v is SweepAttempt =>
  typeof v === 'object' && v !== null &&
  typeof (v as SweepAttempt).holder === 'string' && typeof (v as SweepAttempt).startedAt === 'string' && typeof (v as SweepAttempt).until === 'string';
const isMarker = (v: unknown): v is SweepMarker => isAttempt(v) && typeof (v as SweepMarker).open === 'boolean';

type Conn = Pick<Connection, 'id' | 'tenantId'>;
const ofTenant = (c: Conn): ConnectionOfTenant => ({ tenantId: c.tenantId });
const attemptOf = (m: SweepAttempt): SweepAttempt => ({ holder: m.holder, startedAt: m.startedAt, until: m.until });
const withPending = (m: SweepMarker, pending: SweepAttempt[]): SweepMarker => {
  const { pending: _drop, ...rest } = m;
  return pending.length > 0 ? { ...rest, pending } : rest;
};
/** How many times a write races another owner's before it gives up the compare. */
const SWAP_TRIES = 3;

/**
 * The most earlier attempts a marker keeps in `pending`. Two owners overlap now and then; more than this
 * open at once is not a state a deployment reaches, and past it the oldest is written at once as an
 * attempt row of the kind noted before every sweep (no reason on it), which its readers judge as before.
 */
export const SWEEP_PENDING_MAX = 3;

export async function readSweepMarker(host: ScopeHost, c: Conn): Promise<SweepMarkerRead> {
  const raw = await host.admin.getConnectorState(c.id, SWEEP_MARKER_KEY, ofTenant(c));
  return { raw, marker: isMarker(raw) ? raw : null };
}

const swap = (host: ScopeHost, c: Conn, from: unknown, to: SweepMarker): Promise<boolean> =>
  host.admin.swapConnectorState(c.id, SWEEP_MARKER_KEY, from, to, ofTenant(c));

/** What the marker says about the connection's sweeps before this one. */
export interface SweepCrashes {
  /** The marker after the dead attempts were taken out, for the open's swap. */
  read: SweepMarkerRead;
  /** The crash back-off's count and the newest crash's start (#3324). */
  streak: number;
  crashedAt: string | null;
}

/**
 * Tells the attempts that died, writes each one's `connector-attempt` row (`write`, under its id), and
 * stores the marker without them. The open attempt past its `until` is a crash unless an outcome was
 * recorded since it started (`newestOutcomeAt`, read only then): a sweep that recorded its outcome and
 * died before closing finished. It counts in the streak. A `pending` attempt past its `until` is an
 * overlapping sweep that died; its row is written, and it does not count in the streak, as its row did
 * not before (a later sweep's outcome came after it).
 */
export async function settleCrashes(
  host: ScopeHost,
  c: Conn,
  read: SweepMarkerRead,
  now: number,
  newestOutcomeAt: () => Promise<string | null>,
  write: (attempt: SweepAttempt) => Promise<unknown>,
): Promise<SweepCrashes> {
  const m = read.marker;
  if (!m) return { read, streak: 0, crashedAt: null };
  let streak = m.streak ?? 0;
  let crashedAt = m.crashedAt ?? null;
  let open = m.open;
  const dead: SweepAttempt[] = [];
  if (m.open && now >= Date.parse(m.until)) {
    open = false;
    const newest = await newestOutcomeAt();
    // Finished only on an outcome since it started, and since any other owner's close: that owner's row
    // could otherwise stand for this one's, and a death would go untold.
    const finished = newest !== null && newest >= m.startedAt && (m.othersClosedAt === undefined || newest > m.othersClosedAt);
    if (!finished) {
      dead.push(attemptOf(m));
      streak += 1;
      crashedAt = m.startedAt;
    }
  }
  const live: SweepAttempt[] = [];
  for (const p of m.pending ?? []) (now >= Date.parse(p.until) ? dead : live).push(p);
  if (open === m.open && live.length === (m.pending?.length ?? 0)) return { read, streak, crashedAt };
  for (const d of dead) await write(d);
  const next = withPending({ ...m, open, streak, ...(crashedAt ? { crashedAt } : {}) }, live);
  // Lost to another owner's write: the rows are written either way, and that owner's marker stands.
  const stored = await swap(host, c, read.raw, next);
  return { read: stored ? { raw: next, marker: next } : read, streak, crashedAt };
}

/**
 * Opens this sweep's attempt: never refused, since it decides nothing about whether the sweep runs. An
 * attempt still open inside its time (another owner's sweep) goes into `pending`; the streak is carried,
 * so a retry that dies again counts on. A write that keeps losing to another owner's throws, and the
 * sweep waits a pass rather than overwrite an attempt it has not read.
 */
export async function openSweepMarker(
  host: ScopeHost,
  c: Conn,
  read: SweepMarkerRead,
  now: number,
  spanMs: number,
  overflow: (attempt: SweepAttempt) => Promise<unknown>,
): Promise<SweepMarker> {
  let current = read;
  let opening: SweepMarker | null = null;
  for (let i = 0; i < SWAP_TRIES; i++) {
    const m = current.marker;
    const pending = [...(m?.pending ?? [])];
    if (m?.open && now < Date.parse(m.until)) pending.push(attemptOf(m));
    while (pending.length > SWEEP_PENDING_MAX) await overflow(pending.shift()!);
    const { holder: _h, startedAt: _s, until: _u, open: _o, endedAt: _e, pending: _p, othersClosedAt: _oc, ...carried } = m ?? ({} as Partial<SweepMarker>);
    opening = withPending(
      { ...carried, holder: ulid(), startedAt: new Date(now).toISOString(), until: new Date(now + spanMs).toISOString(), open: true },
      pending,
    );
    if (await swap(host, c, current.raw, opening)) return opening;
    current = await readSweepMarker(host, c);
  }
  // A put here could drop another owner's open attempt, whose death would then go untold. Refused
  // instead: the sweep waits a pass, as for any attempt that cannot be noted.
  throw new Error(`the attempt marker kept changing under ${SWAP_TRIES} tries`);
}

/**
 * Closes this sweep's attempt, and only this one's: the marker it holds is closed (the streak reset,
 * what was landed noted); a marker a later start took, with this attempt in `pending`, loses it from
 * there; anything else is left. Never throws: a close that cannot be written is answered on a later
 * sweep (`settleCrashes`).
 */
export async function closeSweepMarker(host: ScopeHost, c: Conn, mine: SweepMarker, endedAt: string, note: SweepCloseNote): Promise<void> {
  const later = (a: string | undefined, b: string): string => (a !== undefined && a > b ? a : b);
  const notesOn = (m: SweepMarker): Partial<SweepMarker> => ({
    ...(note.outcome !== 'skipped' ? { lastPolledAt: later(m.lastPolledAt, mine.startedAt) } : {}),
    ...(note.outcome === 'ok' ? { lastOkAt: later(m.lastOkAt, endedAt) } : {}),
    ...(note.landed && later(m.lastLandedAt, endedAt) === endedAt ? { lastLandedAt: endedAt, lastLanded: note.landed } : {}),
  });
  const closeOf = (m: SweepMarker): SweepMarker => {
    const { streak: _s, crashedAt: _c, othersClosedAt: _oc, failing: _f, every: before, ...rest } = m;
    // A run that goes on needs its marker still to carry it: one ended while this sweep ran (a
    // credential stored, a test that passed) is not written again.
    const failing = note.failing && (note.failing.count === 1 || m.failing) ? note.failing : undefined;
    // Nor is a hold ended while this sweep ran: the interval alone is kept, and the next sweep runs.
    const said = note.every === undefined ? before && { minutes: before.minutes } : note.every;
    const every = said && !before ? { minutes: said.minutes } : said;
    return { ...rest, open: false, endedAt, ...notesOn(m), ...(failing ? { failing } : {}), ...(every ? { every } : {}) };
  };
  // Out of a later start's `pending`: that attempt stays open, told that a row as new as its own exists.
  const leave = (m: SweepMarker): SweepMarker =>
    withPending({ ...m, ...notesOn(m), othersClosedAt: later(m.othersClosedAt, endedAt) }, (m.pending ?? []).filter((p) => p.holder !== mine.holder));
  try {
    if (await swap(host, c, mine, closeOf(mine))) return;
    for (let i = 0; i < SWAP_TRIES; i++) {
      const current = await readSweepMarker(host, c);
      const m = current.marker;
      if (!m) return;
      let next: SweepMarker;
      if (m.holder === mine.holder) next = closeOf(m);
      else if (m.pending?.some((p) => p.holder === mine.holder)) next = leave(m);
      else return;
      if (await swap(host, c, current.raw, next)) return;
    }
  } catch {
    // Answered on a later sweep, as above.
  }
}

/**
 * Sets or ends a connection's run of sweeps that achieved nothing, outside a sweep's close: for a run
 * that filed a failure without reading its provider, and to end the wait when a person stores the
 * connection's credential again, which ends a hold for the connector's own interval too. A write that keeps
 * losing to another owner's is given up: the sweep that owner runs says for itself.
 */
export async function setSweepFailing(host: ScopeHost, c: Conn, failing: SweepFailing | null): Promise<void> {
  for (let i = 0; i < SWAP_TRIES; i++) {
    const { raw, marker } = await readSweepMarker(host, c);
    let next: SweepMarker;
    if (marker) {
      if (!failing && !marker.failing && !marker.every) return;
      const { failing: _f, every: _e, ...rest } = marker;
      next = { ...rest, ...(failing ? { failing } : {}) };
    } else if (failing) {
      // No sweep has noted an attempt yet: a closed marker that carries the run alone.
      next = { holder: ulid(), startedAt: failing.at, until: failing.at, open: false, failing };
    } else return;
    if (await swap(host, c, raw, next)) return;
  }
}

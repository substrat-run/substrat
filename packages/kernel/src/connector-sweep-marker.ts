import type { Connection } from '@substrat-run/contracts';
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

export interface SweepMarker extends SweepAttempt {
  open: boolean;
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
}

/** What a finished sweep's close notes beside it. */
export interface SweepCloseNote {
  outcome: 'ok' | 'failed' | 'skipped' | 'unsupported';
  /** What the sweeper said it landed; null or absent when it says nothing. */
  landed?: number | null;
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
    if (newest === null || newest < m.startedAt) {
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
 * so a retry that dies again counts on. A write that keeps losing to another owner's falls back to a put.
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
    const { holder: _h, startedAt: _s, until: _u, open: _o, endedAt: _e, pending: _p, ...carried } = m ?? ({} as Partial<SweepMarker>);
    opening = withPending(
      { ...carried, holder: ulid(), startedAt: new Date(now).toISOString(), until: new Date(now + spanMs).toISOString(), open: true },
      pending,
    );
    if (await swap(host, c, current.raw, opening)) return opening;
    current = await readSweepMarker(host, c);
  }
  await host.admin.putConnectorState(c.id, SWEEP_MARKER_KEY, opening, ofTenant(c));
  return opening!;
}

/**
 * Closes this sweep's attempt, and only this one's: the marker it holds is closed (the streak reset,
 * what was landed noted); a marker a later start took, with this attempt in `pending`, loses it from
 * there; anything else is left. Never throws: a close that cannot be written is answered on a later
 * sweep (`settleCrashes`).
 */
export async function closeSweepMarker(host: ScopeHost, c: Conn, mine: SweepMarker, endedAt: string, note: SweepCloseNote): Promise<void> {
  const closeOf = (m: SweepMarker): SweepMarker => {
    const { streak: _s, crashedAt: _c, ...rest } = m;
    return {
      ...rest,
      open: false,
      endedAt,
      ...(note.outcome !== 'skipped' ? { lastPolledAt: mine.startedAt } : {}),
      ...(note.outcome === 'ok' ? { lastOkAt: endedAt } : {}),
      ...(note.landed ? { lastLandedAt: endedAt, lastLanded: note.landed } : {}),
    };
  };
  try {
    if (await swap(host, c, mine, closeOf(mine))) return;
    for (let i = 0; i < SWAP_TRIES; i++) {
      const current = await readSweepMarker(host, c);
      const m = current.marker;
      if (!m) return;
      let next: SweepMarker;
      if (m.holder === mine.holder) next = closeOf(m);
      else if (m.pending?.some((p) => p.holder === mine.holder)) next = withPending(m, m.pending.filter((p) => p.holder !== mine.holder));
      else return;
      if (await swap(host, c, current.raw, next)) return;
    }
  } catch {
    // Answered on a later sweep, as above.
  }
}

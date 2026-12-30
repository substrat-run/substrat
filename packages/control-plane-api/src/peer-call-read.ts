/**
 * D-90: which deployed apps make a synchronous call into another app, as themselves, that is not a
 * query. The query-only switch (`PEER_CALLS_QUERY_ONLY`) refuses such a call, so before it is on in
 * production this read must find none, or each one found must have moved to a queued call.
 *
 * Read only, from the lines the target's door writes on every call it receives
 * (`/internal/vertical-invoke`, `principalKind: 'vertical'`): since `peerCaller` and `peerQuery`,
 * the calling app and whether the target declares the operation a query (`GET`, or `query: true`),
 * judged whatever the switch says. A queued call (K-81) is marked `peerQueued` instead: it may
 * write, the switch never refuses it, and it is counted apart, by operation and calling app only:
 * the control plane delivers it, and its line names no target. Nothing is woken and no row is
 * fetched: every number is a count the log store answers.
 */

import { OBSERVABILITY_RETENTION_DAYS } from '@substrat-run/contracts';

/** One (target, operation, calling app) over the window: synchronous calls only. */
export interface PeerCallCountRow {
  /** The app the call reached, as the router named it. */
  readonly target: string;
  readonly operation: string;
  /** The app that made the call. */
  readonly caller: string;
  /** Synchronous calls: the ones the switch judges. */
  readonly calls: number;
  /** Calls the target declares a query. */
  readonly query: number;
  /** Calls the target declares no query: the switch would refuse each one. */
  readonly notQuery: number;
  /** Synchronous calls that emitted an event, whatever the declaration says. */
  readonly emitted: number;
}

/** Calls whose line names no calling app: a target built before the field. */
export interface PeerCallUnnamedRow {
  readonly target: string;
  readonly operation: string;
  readonly calls: number;
}

/**
 * Queued calls (K-81) by (operation, calling app): the remedy for a command, never refused by the
 * switch. No target: the control plane's delivery names none on the line.
 */
export interface PeerCallQueuedRow {
  readonly operation: string;
  readonly caller: string;
  readonly calls: number;
}

export interface PeerCallCounts {
  readonly since: string;
  readonly until: string;
  readonly rows: readonly PeerCallCountRow[];
  readonly queued: readonly PeerCallQueuedRow[];
  readonly unnamed: readonly PeerCallUnnamedRow[];
  /** Synchronous lines that named no target at all. */
  readonly untargeted: number;
  /** Lines in none of the counts above: they name no dispatch namespace, so nothing says which environment's they are. */
  readonly unplaced: number;
  /** The log store counted from a sample, at ingestion or at query: the numbers are estimates. */
  readonly sampled: boolean;
  /** False when a group page filled, or the rows hold fewer lines than the environment is counted to have written. */
  readonly complete: boolean;
}

export type PeerCallCountsReader = (window: { readonly since: string; readonly until: string }) => Promise<PeerCallCounts>;

/**
 * `command`: the switch would refuse some of these calls, or one wrote. `query`: every call is a
 * declared query and none wrote. `unknown`: the target could not say for some of them (a host
 * older than its declarations).
 */
export type PeerCallVerdict = 'command' | 'query' | 'unknown';

export function peerCallVerdict(row: PeerCallCountRow): PeerCallVerdict {
  if (row.notQuery > 0 || row.emitted > 0) return 'command';
  return row.query >= row.calls ? 'query' : 'unknown';
}

export interface PeerCallReport extends PeerCallCounts {
  readonly rows: readonly (PeerCallCountRow & { readonly verdict: PeerCallVerdict })[];
  /** Rows by verdict; the queued calls, and the synchronous calls the read could not attribute. */
  readonly summary: { readonly command: number; readonly query: number; readonly unknown: number; readonly queued: number; readonly unnamed: number; readonly untargeted: number; readonly unplaced: number };
  /**
   * Over THIS window only: every synchronous call read was a query, every call was attributed, no
   * line was left out for naming no namespace, and the read is whole and exact (no sample); queued
   * calls do not count against it. The switch's own criterion spans longer than the log store keeps, so it is this read repeated.
   */
  readonly clear: boolean;
}

/** Commands first, then unknowns, then the most-called. */
export function peerCallReport(counts: PeerCallCounts): PeerCallReport {
  const order: Record<PeerCallVerdict, number> = { command: 0, unknown: 1, query: 2 };
  const rows = counts.rows
    .map((row) => ({ ...row, verdict: peerCallVerdict(row) }))
    .sort((a, b) => order[a.verdict] - order[b.verdict] || b.calls - a.calls || a.target.localeCompare(b.target) || a.operation.localeCompare(b.operation) || a.caller.localeCompare(b.caller));
  const count = (v: PeerCallVerdict) => rows.filter((r) => r.verdict === v).length;
  const summary = {
    command: count('command'),
    query: count('query'),
    unknown: count('unknown'),
    queued: counts.queued.reduce((n, r) => n + r.calls, 0),
    unnamed: counts.unnamed.reduce((n, r) => n + r.calls, 0),
    untargeted: counts.untargeted,
    unplaced: counts.unplaced,
  };
  const clear = summary.command === 0 && summary.unknown === 0 && summary.unnamed === 0 && summary.untargeted === 0 && summary.unplaced === 0 && counts.complete && !counts.sampled;
  return { ...counts, rows, summary, clear };
}

/** The most a read may span: what the log store keeps. */
export const PEER_CALL_READ_HOURS_MAX = OBSERVABILITY_RETENTION_DAYS * 24;

/**
 * A window wider than this is read in parts of this width, one after another, and the parts' counts
 * added into one answer. One part is one reader call, whose queries all span that part alone, so a
 * long window never asks the log store for its whole width at once.
 */
export const PEER_CALL_PART_HOURS = 24;
/** The most parts one request reads: enough for the longest window the read admits. */
export const PEER_CALL_PARTS_PER_REQUEST = Math.ceil(PEER_CALL_READ_HOURS_MAX / PEER_CALL_PART_HOURS);
/** No new part is started past this much time spent in one request; the answer then names where to continue. */
export const PEER_CALL_READ_BUDGET_MS = 45_000;

/**
 * Why the log store did not answer a part, as far as its answer says: `timeout` (it took too long),
 * `busy` (it answered 429), `refused` (any other refusal, its own words kept), `error` (anything else,
 * such as an unreachable store). Only what the store's status and text say; nothing here is inferred.
 */
export type PeerCallFailureCause = 'timeout' | 'busy' | 'refused' | 'error';

export interface PeerCallPartFailure {
  readonly cause: PeerCallFailureCause;
  /** The log store's own HTTP status, when it answered one. */
  readonly status: number | null;
  /** The log store's own words, or the error's, cut short. */
  readonly detail: string;
}

/** One part of a window: its edges, and whether it was read. */
export interface PeerCallPart {
  readonly since: string;
  readonly until: string;
  readonly status: 'read' | 'failed';
  /** For a read part: whether its counts are estimates, and whether every group fitted. */
  readonly sampled?: boolean;
  readonly complete?: boolean;
  readonly failure?: PeerCallPartFailure;
}

/** A window read in parts: the counts of every part read, added, and each part's state. */
export interface PeerCallPartsRead {
  /** The parts' counts added, over the parts read. `complete` is false unless every part was read whole. */
  readonly counts: PeerCallCounts;
  readonly parts: readonly PeerCallPart[];
  /**
   * Where the window was left unread, when it was: from the first part not read (a failed one
   * included) to the window's end. The caller continues by asking for exactly that window, and the
   * whole window is clear only when every answer of that chain is.
   */
  readonly next: { readonly since: string; readonly until: string } | null;
}

/**
 * The window cut into consecutive parts of `partMs`, the last one shorter. Each part's end is the next
 * one's start, the same edge the reader's own span split shares, so no instant falls in two parts and
 * none in neither, as long as the log store reads a timeframe as half-open.
 */
export function peerCallParts(since: number, until: number, partMs: number): { since: number; until: number }[] {
  const parts: { since: number; until: number }[] = [];
  for (let from = since; from < until; from += partMs) parts.push({ since: from, until: Math.min(from + partMs, until) });
  return parts;
}

/** Several parts' counts as one: every count added per its key, `sampled` if any part was, `complete` only if all were. */
export function addPeerCallCounts(window: { readonly since: string; readonly until: string }, parts: readonly PeerCallCounts[]): PeerCallCounts {
  const rows = new Map<string, { target: string; operation: string; caller: string; calls: number; query: number; notQuery: number; emitted: number }>();
  const queued = new Map<string, { operation: string; caller: string; calls: number }>();
  const unnamed = new Map<string, { target: string; operation: string; calls: number }>();
  let untargeted = 0;
  let unplaced = 0;
  for (const part of parts) {
    for (const r of part.rows) {
      const key = `${r.target}\u0000${r.operation}\u0000${r.caller}`;
      const at = rows.get(key) ?? { target: r.target, operation: r.operation, caller: r.caller, calls: 0, query: 0, notQuery: 0, emitted: 0 };
      rows.set(key, { ...at, calls: at.calls + r.calls, query: at.query + r.query, notQuery: at.notQuery + r.notQuery, emitted: at.emitted + r.emitted });
    }
    for (const r of part.queued) {
      const key = `${r.operation}\u0000${r.caller}`;
      queued.set(key, { operation: r.operation, caller: r.caller, calls: (queued.get(key)?.calls ?? 0) + r.calls });
    }
    for (const r of part.unnamed) {
      const key = `${r.target}\u0000${r.operation}`;
      unnamed.set(key, { target: r.target, operation: r.operation, calls: (unnamed.get(key)?.calls ?? 0) + r.calls });
    }
    untargeted += part.untargeted;
    unplaced += part.unplaced;
  }
  return {
    since: window.since,
    until: window.until,
    rows: [...rows.values()],
    queued: [...queued.values()],
    unnamed: [...unnamed.values()],
    untargeted,
    unplaced,
    sampled: parts.some((p) => p.sampled),
    complete: parts.every((p) => p.complete),
  };
}

/**
 * What a failed part's error says of the cause. A log store failure carries the store's own status
 * and words (`logStore`, set by the reader); any other error is `error` with its message.
 */
export function peerCallFailureOf(err: unknown): PeerCallPartFailure {
  const store = (err as { logStore?: { cause?: unknown; status?: unknown; detail?: unknown } } | null)?.logStore;
  if (store && (store.cause === 'timeout' || store.cause === 'busy' || store.cause === 'refused')) {
    return { cause: store.cause, status: typeof store.status === 'number' ? store.status : null, detail: String(store.detail ?? '').slice(0, 200) };
  }
  return { cause: 'error', status: null, detail: (err instanceof Error ? err.message : String(err)).slice(0, 200) };
}

/**
 * The window read in parts (`peerCallParts`), one part after another, never two at once. Stops at the
 * first part that fails, which is named with its cause, and before starting a part past
 * `maxParts` or `budgetMs`: what is left is `next`. A failed or unread part is never counted as an
 * empty one, so the answer is not whole (`complete: false`) whenever `next` is set.
 */
export async function readPeerCallsInParts(
  read: (window: { readonly since: string; readonly until: string }) => Promise<PeerCallCounts>,
  window: { readonly since: string; readonly until: string },
  opts: { partMs: number; maxParts: number; budgetMs: number; now?: () => number },
): Promise<PeerCallPartsRead> {
  const now = opts.now ?? Date.now;
  const started = now();
  const iso = (ms: number) => new Date(ms).toISOString();
  const cut = peerCallParts(Date.parse(window.since), Date.parse(window.until), opts.partMs);
  const read_: PeerCallCounts[] = [];
  const parts: PeerCallPart[] = [];
  let next: { since: string; until: string } | null = null;
  for (const [i, part] of cut.entries()) {
    const edges = { since: iso(part.since), until: iso(part.until) };
    if (i > 0 && (i >= opts.maxParts || now() - started >= opts.budgetMs)) {
      next = { since: edges.since, until: window.until };
      break;
    }
    try {
      const counts = await read(edges);
      read_.push(counts);
      parts.push({ ...edges, status: 'read', sampled: counts.sampled, complete: counts.complete });
    } catch (err) {
      parts.push({ ...edges, status: 'failed', failure: peerCallFailureOf(err) });
      next = { since: edges.since, until: window.until };
      break;
    }
  }
  const counts = addPeerCallCounts(window, read_);
  return { counts: next === null ? counts : { ...counts, complete: false }, parts, next };
}

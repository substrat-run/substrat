/**
 * D-90: which deployed apps make a synchronous call into another app, as themselves, that is not a
 * query. The query-only switch (`PEER_CALLS_QUERY_ONLY`) refuses such a call, so before it is on in
 * production this read must find none, or each one found must have moved to a queued call.
 *
 * Read only, from the lines the target's door writes on every call it takes
 * (`/internal/vertical-invoke`, `principalKind: 'vertical'`): since `peerCaller` and `peerQuery`,
 * the calling app and whether the target declares the operation a query (`GET`, or `query: true`),
 * judged whatever the switch says. A queued call (K-81) is marked `peerQueued` instead: it may
 * write, the switch never refuses it, and it is counted apart. Nothing is woken and no row is fetched: every number is a count
 * the log store answers.
 */

import { OBSERVABILITY_RETENTION_DAYS } from '@substrat-run/contracts';

/** One (target, operation, calling app) over the window. */
export interface PeerCallCountRow {
  /** The app the call reached, as the router named it. */
  readonly target: string;
  readonly operation: string;
  /** The app that made the call. */
  readonly caller: string;
  /** Synchronous calls: the ones the switch judges. */
  readonly calls: number;
  /** Queued calls (K-81): the remedy for a command, never refused by the switch. */
  readonly queued: number;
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

export interface PeerCallCounts {
  readonly since: string;
  readonly until: string;
  readonly rows: readonly PeerCallCountRow[];
  readonly unnamed: readonly PeerCallUnnamedRow[];
  /** Lines that named no target at all. */
  readonly untargeted: number;
  /** The log store counted from a sample: the numbers are estimates. */
  readonly sampled: boolean;
  /** False when a group page filled, so a row may be missing. */
  readonly complete: boolean;
}

export type PeerCallCountsReader = (window: { readonly since: string; readonly until: string }) => Promise<PeerCallCounts>;

/**
 * `command`: the switch would refuse some of these calls, or one wrote. `query`: every call is a
 * declared query and none wrote. `unknown`: the target could not say for some of them (a host
 * older than its declarations). `queued`: every call came queued, which the switch leaves alone.
 */
export type PeerCallVerdict = 'command' | 'query' | 'unknown' | 'queued';

export function peerCallVerdict(row: PeerCallCountRow): PeerCallVerdict {
  if (row.notQuery > 0 || row.emitted > 0) return 'command';
  if (row.calls === 0) return 'queued';
  return row.query >= row.calls ? 'query' : 'unknown';
}

export interface PeerCallReport extends PeerCallCounts {
  readonly rows: readonly (PeerCallCountRow & { readonly verdict: PeerCallVerdict })[];
  /** Rows by verdict, and the calls the read could not attribute. */
  readonly summary: { readonly command: number; readonly query: number; readonly unknown: number; readonly queued: number; readonly unnamed: number; readonly untargeted: number };
  /**
   * Over THIS window only: every synchronous call read was a query, every call was attributed, and
   * the read is whole; queued calls do not count against it. The
   * switch's own criterion spans longer than the log store keeps, so it is this read repeated.
   */
  readonly clear: boolean;
}

/** Commands first, then unknowns, then the most-called. */
export function peerCallReport(counts: PeerCallCounts): PeerCallReport {
  const order: Record<PeerCallVerdict, number> = { command: 0, unknown: 1, query: 2, queued: 3 };
  const rows = counts.rows
    .map((row) => ({ ...row, verdict: peerCallVerdict(row) }))
    .sort((a, b) => order[a.verdict] - order[b.verdict] || b.calls - a.calls || b.queued - a.queued || a.target.localeCompare(b.target) || a.operation.localeCompare(b.operation) || a.caller.localeCompare(b.caller));
  const count = (v: PeerCallVerdict) => rows.filter((r) => r.verdict === v).length;
  const summary = {
    command: count('command'),
    query: count('query'),
    unknown: count('unknown'),
    queued: count('queued'),
    unnamed: counts.unnamed.reduce((n, r) => n + r.calls, 0),
    untargeted: counts.untargeted,
  };
  const clear = summary.command === 0 && summary.unknown === 0 && summary.unnamed === 0 && summary.untargeted === 0 && counts.complete;
  return { ...counts, rows, summary, clear };
}

/** The most a read may span: what the log store keeps. */
export const PEER_CALL_READ_HOURS_MAX = OBSERVABILITY_RETENTION_DAYS * 24;

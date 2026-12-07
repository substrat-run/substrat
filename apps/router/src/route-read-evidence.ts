/**
 * #3707: what the router's own datapoints say about the route read model, judged over a bounded
 * window. How much of the router's traffic the edge answers is established from `routeMode` and
 * `routeSource` (`ROUTER_REQUEST_POINT`, #3744) and from nothing else. The router now reads the read
 * model wherever `ROUTES` is bound (K-72), so it writes `on`, or `off` where the namespace is unbound;
 * `compare` is still judged, since a window from before the modes were removed carries it.
 *
 * Two halves, both pure and both read-only:
 *
 * - `routeReadEvidenceQuery` is the Analytics Engine SQL a person runs with their own credential:
 *   one window bounded at both ends and at most `ROUTE_READ_EVIDENCE_MAX_WINDOW_S` long, grouped by
 *   the two fields, with a row cap. Nothing here sends it.
 * - `routeReadEvidence` judges the rows that query answers. It says which mode the recorded
 *   traffic ran, how the `on` traffic split between isolate memory, KV and the directory, and every
 *   reason the window cannot establish the mode: no traffic, datapoints that carry no resolution,
 *   values the router never writes, or an answer cut at the cap. `established` is `on` with none
 *   of them.
 *
 * Counts are `sum(_sample_interval)`: Analytics Engine samples under load, so a datapoint can stand
 * for more than one request, and `estimated` says when one did. A hostname that resolves to nothing
 * is answered 404 and writes no datapoint, so every count is of routed requests. Under `on`, a
 * `directory` answer is a KV miss or a KV failure; the datapoint does not tell them apart.
 */
import { ROUTER_REQUEST_POINT } from '@substrat-run/contracts';
import type { RouteResolution } from '@substrat-run/adapter-cloudflare/routing';

export type RouteMode = RouteResolution['mode'];
export type RouteSource = RouteResolution['source'];

const MODES: readonly RouteMode[] = ['off', 'compare', 'on'];
const SOURCES: readonly RouteSource[] = ['memory', 'kv', 'directory'];

/** The longest window the query accepts: the question is what *current* traffic runs. */
export const ROUTE_READ_EVIDENCE_MAX_WINDOW_S = 86_400;

/**
 * The most (mode, source) groups the judge reads. The router writes at most seven pairs plus the
 * empty pair of a router built before #3744, so an answer past this holds values it never writes.
 * The query asks for one more, so a cut answer is told from a whole one.
 */
export const ROUTE_READ_EVIDENCE_GROUPS = 32;

export interface RouteReadEvidenceWindow {
  /** The router's dataset: `substrat_router` in production, `substrat_router_test` on TEST. Never defaulted. */
  dataset: string;
  /** Inclusive start, whole seconds. */
  from: Date;
  /** Exclusive end, whole seconds. */
  to: Date;
}

/** The SQL for one bounded window. Throws on a window or dataset it will not write. */
export function routeReadEvidenceQuery(w: RouteReadEvidenceWindow): string {
  if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(w.dataset)) {
    throw new Error(`route read evidence: refusing a dataset name: ${JSON.stringify(w.dataset)}`);
  }
  const from = w.from.getTime() / 1000;
  const to = w.to.getTime() / 1000;
  if (!Number.isInteger(from) || !Number.isInteger(to)) {
    throw new Error('route read evidence: the window must be whole seconds at both ends');
  }
  if (to <= from) throw new Error('route read evidence: the window must end after it starts');
  if (to - from > ROUTE_READ_EVIDENCE_MAX_WINDOW_S) {
    throw new Error(`route read evidence: the window is longer than ${ROUTE_READ_EVIDENCE_MAX_WINDOW_S} s`);
  }
  const p = ROUTER_REQUEST_POINT;
  return `
SELECT
  ${p.routeMode} AS mode,
  ${p.routeSource} AS source,
  sum(_sample_interval) AS requests,
  max(_sample_interval) AS maxInterval
FROM ${w.dataset}
WHERE timestamp >= toDateTime(${from})
  AND timestamp < toDateTime(${to})
GROUP BY mode, source
ORDER BY mode, source
LIMIT ${ROUTE_READ_EVIDENCE_GROUPS + 1}
FORMAT JSON`.trim();
}

/** One row of the query's answer, as Analytics Engine sends it (counts may arrive as strings). */
export interface RouteReadEvidenceRow {
  mode: unknown;
  source: unknown;
  requests: unknown;
  maxInterval: unknown;
}

/** Why a window does not establish the mode. */
export type RouteReadGap =
  /** No routed request in the window. */
  | 'no-traffic'
  /** Datapoints with neither field: written by a router built before #3744. */
  | 'unrecorded'
  /** A value, or a pairing, the router never writes. */
  | 'unrecognised'
  /** The answer held more groups than the judge reads: every count is partial. */
  | 'saturated';

export interface RouteReadEvidence {
  /** Every routed request in the groups read, recorded or not. */
  requests: number;
  /** Some datapoint stood for more than one request, so every count is an estimate. */
  estimated: boolean;
  /** Requests whose datapoint carried a mode and source the router writes, per mode. */
  byMode: Record<RouteMode, number>;
  /** Requests without a resolution (`unrecorded`) and with one the router never writes (`unrecognised`). */
  unrecorded: number;
  unrecognised: number;
  /** The share of `requests` the recorded traffic covers; `null` with no traffic. */
  recordedShare: number | null;
  /** The mode every recorded request ran, `mixed` when they disagree, `null` when none was recorded. */
  mode: RouteMode | 'mixed' | null;
  /** How the `on` requests were answered, and each source's share of them (`null` with none). */
  on: Record<RouteSource, number> & {
    edgeShare: number | null;
    directoryShare: number | null;
  };
  gaps: RouteReadGap[];
  /** `mode` is `on` and the window has no gap: the evidence the issue's first step asks for. */
  established: boolean;
}

const count = (value: unknown): number => {
  const n = typeof value === 'number' ? value : typeof value === 'string' && value.trim() !== '' ? Number(value) : NaN;
  if (!Number.isFinite(n) || n < 0) {
    throw new Error(`route read evidence: not a count: ${JSON.stringify(value)}`);
  }
  return n;
};

/** A pair the router writes: `off` and `compare` are always answered by the directory. */
const written = (mode: unknown, source: unknown): { mode: RouteMode; source: RouteSource } | undefined => {
  if (!MODES.includes(mode as RouteMode) || !SOURCES.includes(source as RouteSource)) return undefined;
  if (mode !== 'on' && source !== 'directory') return undefined;
  return { mode: mode as RouteMode, source: source as RouteSource };
};

/** Judge the query's rows. Throws on a row whose counts are not counts: a malformed answer proves nothing. */
export function routeReadEvidence(rows: readonly RouteReadEvidenceRow[]): RouteReadEvidence {
  const saturated = rows.length > ROUTE_READ_EVIDENCE_GROUPS;
  const read = rows.slice(0, ROUTE_READ_EVIDENCE_GROUPS);
  const byMode: Record<RouteMode, number> = { off: 0, compare: 0, on: 0 };
  const on: Record<RouteSource, number> = { memory: 0, kv: 0, directory: 0 };
  let requests = 0;
  let unrecorded = 0;
  let unrecognised = 0;
  let estimated = false;
  for (const row of read) {
    const n = count(row.requests);
    if (count(row.maxInterval) > 1) estimated = true;
    requests += n;
    const pair = written(row.mode, row.source);
    if (pair) {
      byMode[pair.mode] += n;
      if (pair.mode === 'on') on[pair.source] += n;
    } else if (row.mode === '' && row.source === '') {
      unrecorded += n;
    } else {
      unrecognised += n;
    }
  }
  const present = MODES.filter((m) => byMode[m] > 0);
  const mode = present.length === 0 ? null : present.length === 1 ? present[0]! : 'mixed';
  const recorded = byMode.off + byMode.compare + byMode.on;
  const gaps: RouteReadGap[] = [];
  if (requests === 0) gaps.push('no-traffic');
  if (unrecorded > 0) gaps.push('unrecorded');
  if (unrecognised > 0) gaps.push('unrecognised');
  if (saturated) gaps.push('saturated');
  const share = (part: number, whole: number) => (whole > 0 ? part / whole : null);
  return {
    requests,
    estimated,
    byMode,
    unrecorded,
    unrecognised,
    recordedShare: share(recorded, requests),
    mode,
    on: {
      ...on,
      edgeShare: share(on.memory + on.kv, byMode.on),
      directoryShare: share(on.directory, byMode.on),
    },
    gaps,
    established: mode === 'on' && gaps.length === 0,
  };
}

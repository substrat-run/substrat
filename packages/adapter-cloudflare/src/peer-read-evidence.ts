/**
 * K-72 follow-up (#3395, #3707): does `PEER_READ_MODEL` answer peer calls the way the directory
 * does? Judged over the comparisons `PEER_READ_MODEL=compare` reports, one per peer call
 * (`PeerReadModelComparison`, logged as `router: 'peer-read-model'`). Pure and read-only: it reads
 * lines a person exported and decides nothing else.
 *
 * The same judge reads both kinds of evidence. The workerd parity check
 * (`test/peer-read-model.test.ts`, `K-72 peer parity`) drives the real directory, KV and the router's resolver
 * through every case it can stage: a warm and a cold cache, a policy and a route change, and access
 * revoked. Production's lines say what live traffic did in one window. A window cannot be told to
 * contain a revocation, so it holds warm and cold parity, and a change or a revocation only if one
 * happened. The workerd check holds those.
 *
 * What makes a window **parity**:
 *
 * - it compared something, and the read model answered from a warm isolate's memory at least once
 *   and from KV at least once (`answered`), so both paths were exercised;
 * - no comparison failed to read the read model (`error`);
 * - the read model never refused a call the directory dispatched (`model-refused`): only a dispatch
 *   is ever published, so a read-model refusal is wrong whatever its age;
 * - no key stayed wrong longer than `PEER_READ_EVIDENCE_BOUND_MS` after the directory's answer for
 *   it changed. A mismatch after a change is the staleness K-72 accepts (memory 180 s + KV's edge
 *   cache 60 s), held to D-77's five minutes. Lines do not say which isolate wrote them, and one
 *   isolate agreeing says nothing about another still holding the old answer, so a run is measured
 *   from the directory's side: per key, from the first comparison that saw the directory's current
 *   answer to the last mismatch while it held. That is a lower bound on how long the read model was
 *   wrong (the change came before the first call that saw it), so a run over the bound is a defect.
 *
 * Each revocation is also read out (`revocations`, `PeerRevocation`), measured from the first
 * comparison that saw the refusal, never from the change itself: how long its key was still seen
 * wrong (a lower bound), and when a cold read first agreed (KV was right by then), against K-72's
 * 240 s estimate and D-77's bound. It informs a window; parity is the runs'.
 *
 * `miss` (the directory dispatches, the read model has no entry yet) is not a gap. `on` would ask
 * the directory, which is correct and slower. Every key's first call is one.
 */
import { ROUTE_KV_CACHE_TTL_S, ROUTE_MEMORY_TTL_MS } from './route-read-model.js';
import type { PeerCallDecision, PeerReadModelComparison } from './route-resolver.js';

type Outcome = PeerReadModelComparison['outcome'];
type Path = PeerReadModelComparison['path'];

const OUTCOMES: readonly Outcome[] = ['agree', 'miss', 'mismatch', 'error'];
const PATHS: readonly Path[] = ['memory', 'kv'];

/** D-77's five minutes: the longest a published peer answer may stay wrong after a change. */
export const PEER_READ_EVIDENCE_BOUND_MS = 300_000;

/**
 * K-72's estimate of how long a revocation takes to reach a router that read the answer: an
 * isolate's memory (`ROUTE_MEMORY_TTL_MS`) plus KV's edge cache (`ROUTE_KV_CACHE_TTL_S`), 240 s.
 */
export const PEER_REVOCATION_ESTIMATE_MS = ROUTE_MEMORY_TTL_MS + ROUTE_KV_CACHE_TTL_S * 1000;

/**
 * One revocation (the directory's answer for a key moved from a dispatch to a refusal), read out
 * against K-72's estimate and D-77's bound. Both times are measured from `at`, the first comparison
 * that saw the refusal, since a line cannot say when the directory changed:
 *
 * - `staleMs`: to the last mismatch while the refusal held (0 when none). The read model was wrong
 *   at least this long, so it is a LOWER bound.
 * - `coldAgreeMs`: to the first comparison read from KV (a cold isolate) that agreed: KV was right
 *   by then. It bounds nothing about how long KV was wrong after the change, which came at an
 *   unknown time before `at`. `null` when no cold read agreed while the refusal held.
 *
 * `verdict`: `over-bound` when the lower bound passes D-77's bound (the runs fail parity for the
 * same reason); `not-established` when no comparison saw the key wrong (the first call after the
 * change already agreed, so nothing shows the delay), or when KV was not seen right within the
 * bound and nothing proves it wrong past it (too little cold traffic); `within-bound` when either
 * time passes the estimate; `within-estimate` otherwise.
 */
export interface PeerRevocation {
  key: string;
  at: string;
  staleMs: number;
  coldAgreeMs: number | null;
  verdict: 'within-estimate' | 'within-bound' | 'not-established' | 'over-bound';
}

/**
 * One key's mismatches while the directory gave one answer: `first` is the first comparison that saw
 * that answer, `last` the last mismatch, `comparisons` the mismatches between them.
 */
export interface PeerMismatchRun {
  key: string;
  first: string;
  last: string;
  spanMs: number;
  comparisons: number;
  /**
   * `revocation`: the directory refuses and the read model still dispatches (a suspension, a moved
   * binding, a second instance). `change`: both dispatch, to different places or under a different
   * policy (a promote, a rebind). `model-refused`: the read model refuses what the directory
   * dispatches, which no staleness explains.
   */
  kind: 'revocation' | 'change' | 'model-refused';
  /** The last comparison while the directory held that answer was not a mismatch. */
  converged: boolean;
}

export type PeerReadGap =
  /** No comparison in the window. */
  | 'no-comparisons'
  /** The read model never answered from a warm isolate's memory. */
  | 'no-warm'
  /** The read model never answered from KV. */
  | 'no-cold'
  /** The read model could not be read at least once. */
  | 'error'
  /** The read model refused a call the directory dispatched. */
  | 'model-refused'
  /** A run of mismatches outlasted the bound. */
  | 'persistent-mismatch'
  /** A `peer-read-model` line without `path` or `at`: a router built before this judge. */
  | 'unrecorded'
  /** A `peer-read-model` line this judge cannot read. */
  | 'unrecognised';

export interface PeerReadEvidence {
  comparisons: number;
  keys: number;
  /** The first and last comparison read, or null with none. */
  from: string | null;
  to: string | null;
  byPath: Record<Path, Record<Outcome, number>>;
  /** Comparisons where the read model held an answer, by the path it came from. */
  answered: Record<Path, number>;
  /** How the directory's own answer moved for a key within the window (informational). */
  seen: { revocations: number; changes: number; grants: number };
  runs: PeerMismatchRun[];
  /** Every revocation in the window, read out (informational: parity is decided by `runs`). */
  revocations: PeerRevocation[];
  unrecorded: number;
  unrecognised: number;
  gaps: PeerReadGap[];
  parity: boolean;
}

const isString = (v: unknown): v is string => typeof v === 'string';
const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const isDecision = (v: unknown): v is PeerCallDecision =>
  isObject(v) && (v['outcome'] === 'dispatch' || v['outcome'] === 'refused');

/**
 * The directory's answer for a key, as segments compare it: the decision without `depth`. Depth is
 * the caller's own place in a call chain (`caller.depth + 1`), which the key does not carry, so one
 * vertical calling the same target from its own request and from a peer call alternates it. Kept,
 * every flip would open a segment and cut a long stale run into short ones.
 */
const answerOf = (d: PeerCallDecision | undefined): string =>
  JSON.stringify(d?.outcome === 'dispatch' ? { ...d, depth: undefined } : d);

const keyOf = (k: PeerReadModelComparison['key']): string =>
  `${k.tenantId}/${k.callerScopeId}/${k.callerVertical}/${k.vertical}`;

/** A line `compare` wrote, read strictly. `undefined` when it is not one; `'old'` for the pre-judge shape. */
function comparisonOf(line: Record<string, unknown>): PeerReadModelComparison | 'old' | undefined {
  const { key, outcome, path, at, directory, readModel } = line;
  if (!isObject(key) || !['tenantId', 'callerScopeId', 'callerVertical', 'vertical'].every((f) => isString(key[f]))) return undefined;
  if (!OUTCOMES.includes(outcome as Outcome) || !isDecision(directory)) return undefined;
  if (readModel !== undefined && !isDecision(readModel)) return undefined;
  if (path === undefined && at === undefined && outcome !== 'agree') return 'old';
  if (!PATHS.includes(path as Path) || !isString(at) || Number.isNaN(Date.parse(at))) return undefined;
  return line as unknown as PeerReadModelComparison;
}

/**
 * Every `router: 'peer-read-model'` line in an export, whatever wraps it: the lines themselves, a
 * `wrangler tail --format json` event (its `logs[].message[]` strings), or a Workers Logs query's
 * answer (an event's parsed `source`, or a message string). One line reached twice through the same
 * export (an event carrying it parsed and as text) is counted once. A line carries no id, so the
 * test is its whole content: two comparisons alike in every field, the millisecond included (one
 * key, one outcome, one path, the same two decisions), are also counted once. That can only lower a
 * count; it never hides a mismatch, since one of them is kept.
 */
export function peerComparisonsIn(values: unknown): {
  comparisons: PeerReadModelComparison[];
  unrecorded: number;
  unrecognised: number;
} {
  const seen = new Set<string>();
  const comparisons: PeerReadModelComparison[] = [];
  let unrecorded = 0;
  let unrecognised = 0;
  const visit = (v: unknown, depth: number): void => {
    if (depth > 12) return;
    if (isString(v)) {
      if (!v.includes('peer-read-model')) return;
      try {
        visit(JSON.parse(v) as unknown, depth + 1);
      } catch {
        // A log message that only mentions the name, not a line.
      }
      return;
    }
    if (Array.isArray(v)) {
      for (const item of v) visit(item, depth + 1);
      return;
    }
    if (!isObject(v)) return;
    if (v['router'] === 'peer-read-model') {
      const id = JSON.stringify(v);
      if (seen.has(id)) return;
      seen.add(id);
      const c = comparisonOf(v);
      if (c === 'old') unrecorded += 1;
      else if (c === undefined) unrecognised += 1;
      else comparisons.push(c);
      return;
    }
    for (const child of Object.values(v)) visit(child, depth + 1);
  };
  visit(values, 0);
  return { comparisons, unrecorded, unrecognised };
}

/** Judge a window's comparisons. */
export function peerReadEvidence(input: {
  comparisons: readonly PeerReadModelComparison[];
  unrecorded?: number;
  unrecognised?: number;
}): PeerReadEvidence {
  const zero = (): Record<Outcome, number> => ({ agree: 0, miss: 0, mismatch: 0, error: 0 });
  const byPath: Record<Path, Record<Outcome, number>> = { memory: zero(), kv: zero() };
  const answered: Record<Path, number> = { memory: 0, kv: 0 };
  const sorted = [...input.comparisons].sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
  const perKey = new Map<string, PeerReadModelComparison[]>();
  for (const c of sorted) {
    byPath[c.path][c.outcome] += 1;
    if (c.readModel !== undefined) answered[c.path] += 1;
    const k = keyOf(c.key);
    const list = perKey.get(k);
    if (list) list.push(c);
    else perKey.set(k, [c]);
  }

  const runs: PeerMismatchRun[] = [];
  const revocations: PeerRevocation[] = [];
  const seen = { revocations: 0, changes: 0, grants: 0 };
  for (const [key, list] of perKey) {
    // Split where the directory's answer changes: each segment is one answer, and its stale run (if
    // any) is measured from the segment's first comparison.
    const segments: PeerReadModelComparison[][] = [];
    for (const c of list) {
      const last = segments[segments.length - 1];
      const previous = last?.[last.length - 1]?.directory;
      if (!last || answerOf(previous) !== answerOf(c.directory)) {
        if (previous) {
          const d = c.directory;
          if (previous.outcome === 'dispatch' && d.outcome === 'refused') seen.revocations += 1;
          else if (previous.outcome === 'refused' && d.outcome === 'dispatch') seen.grants += 1;
          else if (previous.outcome === 'dispatch') seen.changes += 1;
        }
        segments.push([c]);
      } else {
        last.push(c);
      }
    }
    segments.forEach((segment, i) => {
      const before = segments[i - 1];
      const first = segment[0]!;
      if (!before || before[before.length - 1]!.directory.outcome !== 'dispatch' || first.directory.outcome !== 'refused') return;
      const since = (c: PeerReadModelComparison) => Date.parse(c.at) - Date.parse(first.at);
      const stale = segment.filter((c) => c.outcome === 'mismatch');
      const coldAgree = segment.find((c) => c.path === 'kv' && c.outcome === 'agree');
      const staleMs = stale.length ? since(stale[stale.length - 1]!) : 0;
      const coldAgreeMs = coldAgree ? since(coldAgree) : null;
      revocations.push({
        key,
        at: first.at,
        staleMs,
        coldAgreeMs,
        verdict:
          staleMs > PEER_READ_EVIDENCE_BOUND_MS
            ? 'over-bound'
            : stale.length === 0 || coldAgreeMs === null || coldAgreeMs > PEER_READ_EVIDENCE_BOUND_MS
              ? 'not-established'
              : Math.max(staleMs, coldAgreeMs) > PEER_REVOCATION_ESTIMATE_MS
                ? 'within-bound'
                : 'within-estimate',
      });
    });
    for (const segment of segments) {
      const mismatches = segment.filter((c) => c.outcome === 'mismatch');
      const lastMismatch = mismatches[mismatches.length - 1];
      if (!lastMismatch) continue;
      const kindOf = (c: PeerReadModelComparison): PeerMismatchRun['kind'] =>
        c.readModel?.outcome !== 'dispatch' ? 'model-refused' : c.directory.outcome === 'refused' ? 'revocation' : 'change';
      const answered = segment.filter((c) => c.outcome !== 'error');
      runs.push({
        key,
        first: segment[0]!.at,
        last: lastMismatch.at,
        spanMs: Date.parse(lastMismatch.at) - Date.parse(segment[0]!.at),
        comparisons: mismatches.length,
        kind: mismatches.some((c) => kindOf(c) === 'model-refused') ? 'model-refused' : kindOf(lastMismatch),
        converged: answered[answered.length - 1]?.outcome !== 'mismatch',
      });
    }
  }

  const unrecorded = input.unrecorded ?? 0;
  const unrecognised = input.unrecognised ?? 0;
  const gaps: PeerReadGap[] = [];
  if (sorted.length === 0) gaps.push('no-comparisons');
  if (answered.memory === 0) gaps.push('no-warm');
  if (answered.kv === 0) gaps.push('no-cold');
  if (byPath.memory.error + byPath.kv.error > 0) gaps.push('error');
  if (runs.some((r) => r.kind === 'model-refused')) gaps.push('model-refused');
  if (runs.some((r) => r.kind !== 'model-refused' && r.spanMs > PEER_READ_EVIDENCE_BOUND_MS)) gaps.push('persistent-mismatch');
  if (unrecorded > 0) gaps.push('unrecorded');
  if (unrecognised > 0) gaps.push('unrecognised');
  return {
    comparisons: sorted.length,
    keys: perKey.size,
    from: sorted[0]?.at ?? null,
    to: sorted[sorted.length - 1]?.at ?? null,
    byPath,
    answered,
    seen,
    runs,
    revocations: revocations.sort((a, b) => Date.parse(a.at) - Date.parse(b.at)),
    unrecorded,
    unrecognised,
    gaps,
    parity: gaps.length === 0,
  };
}

const GAP_TEXT: Record<PeerReadGap, string> = {
  'no-comparisons': 'nothing was compared (is PEER_READ_MODEL `compare`, and were peer calls made?)',
  'no-warm': 'the read model never answered from a warm isolate (memory)',
  'no-cold': 'the read model never answered from KV (a cold isolate)',
  error: 'the read model could not be read at least once',
  'model-refused': 'the read model refused a call the directory dispatched',
  'persistent-mismatch': `a key stayed wrong longer than ${PEER_READ_EVIDENCE_BOUND_MS / 1000} s`,
  unrecorded: 'lines from a router that predates this judge (no path or time)',
  unrecognised: 'lines this judge cannot read',
};

/** The evidence as a person reads it. */
export function renderPeerReadEvidence(e: PeerReadEvidence, labels?: ReadonlyMap<string, string>): string {
  const pad = (s: string | number, n: number) => String(s).padStart(n);
  const row = (name: string, p: Path) =>
    `  ${name.padEnd(14)}${pad(e.byPath[p].agree, 7)}${pad(e.byPath[p].miss, 7)}${pad(e.byPath[p].mismatch, 10)}${pad(e.byPath[p].error, 7)}`;
  const lines = [
    `PEER_READ_MODEL parity: ${e.parity ? 'PARITY' : 'NOT ESTABLISHED'}`,
    `window: ${e.from ?? '-'} .. ${e.to ?? '-'}`,
    `comparisons: ${e.comparisons} over ${e.keys} key(s); read model answered warm ${e.answered.memory}, cold ${e.answered.kv}`,
    '',
    `  ${'path'.padEnd(14)}${pad('agree', 7)}${pad('miss', 7)}${pad('mismatch', 10)}${pad('error', 7)}`,
    row('warm (memory)', 'memory'),
    row('cold (KV)', 'kv'),
    '',
    `directory moved: ${e.seen.revocations} revocation(s), ${e.seen.changes} change(s), ${e.seen.grants} grant(s)`,
  ];
  if (e.runs.length === 0) {
    lines.push('mismatch runs: none');
  } else {
    lines.push(`mismatch runs (bound ${PEER_READ_EVIDENCE_BOUND_MS / 1000} s):`);
    for (const r of e.runs) {
      const over = r.kind === 'model-refused' || r.spanMs > PEER_READ_EVIDENCE_BOUND_MS;
      lines.push(
        `  ${over ? 'FAIL' : 'ok  '} ${r.kind.padEnd(13)} ${(r.spanMs / 1000).toFixed(1).padStart(7)} s over ${r.comparisons} call(s), ` +
          `${r.converged ? 'converged' : 'not seen converging'}  ${labels?.get(r.key) ?? r.key}`,
      );
    }
  }
  if (e.revocations.length > 0) {
    lines.push(`revocations (estimate ${PEER_REVOCATION_ESTIMATE_MS / 1000} s, bound ${PEER_READ_EVIDENCE_BOUND_MS / 1000} s):`);
    for (const r of e.revocations) {
      const cold = r.coldAgreeMs === null ? '     -  ' : `${(r.coldAgreeMs / 1000).toFixed(1).padStart(6)} s`;
      lines.push(
        `  ${r.verdict.padEnd(16)} stale ≥ ${(r.staleMs / 1000).toFixed(1).padStart(6)} s, KV right by ${cold}  ${labels?.get(r.key) ?? r.key}`,
      );
    }
  }
  if (e.unrecorded + e.unrecognised > 0) lines.push(`unread lines: ${e.unrecorded} pre-judge, ${e.unrecognised} unrecognised`);
  lines.push('');
  lines.push(e.gaps.length === 0 ? 'gaps: none' : `gaps:\n${e.gaps.map((g) => `  - ${g}: ${GAP_TEXT[g]}`).join('\n')}`);
  return lines.join('\n');
}

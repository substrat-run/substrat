/**
 * One staff read of counts from the log store, so that nobody has to run a raw query against it.
 *
 * The list of counts is FIXED in code (`LOG_COUNT_NAMES`, and the queries behind each in
 * `cf-observability.ts`): a caller names a window and nothing else, never a filter, a field or a
 * message. Counts only: no line is fetched, so no message body, tenant, address or person leaves the
 * log store. A line that names a team is counted, never listed.
 *
 * A count that could not be read is `null` with its cause and the parts it failed in, never `0`:
 * a zero means "read, and no line". A window is read in parts of at most a day, and a part that
 * fails is named and does not stop the parts after it (unlike the peer-call read, which stops at the
 * first failure): the counts of the parts read are added, `complete` says the rest is missing, and
 * `unread` says which parts.
 */

import { OBSERVABILITY_RETENTION_DAYS } from '@substrat-run/contracts';
import { peerCallFailureOf, peerCallParts, type PeerCallPartFailure } from './peer-call-read.js';

/** The fixed list of counts, in the order they are answered. */
export const LOG_COUNT_NAMES = [
  /** K-78: the read-signals pass lines, by the script that wrote them. */
  'readSignalsPass',
  'readSignalsMissed',
  'readSignalsDefect',
  /** Requests to the live feed's path, by the script that served them. */
  'liveRequests',
  /** D-66: the build lines by outcome, whether the client asked not to wait, and which client. */
  'deployBuild',
  /** The same lines that name a team: the group-by drops a line naming none. Read for the split below. */
  'deployBuildWithTeam',
  /** Derived: `deployBuild` less `deployBuildWithTeam`, the builds no team asked for. */
  'deployBuildNoTeam',
  /** K-58/K-66: the calls up to the platform, by family and by whose value admitted them. */
  'upCall',
  /** The same lines by admission alone: the group-by drops a line whose path is in no family. */
  'upCallAll',
  /** Derived: `upCallAll` less `upCall`, by admission: the calls to a path no family lists. */
  'upCallUnlisted',
  /**
   * The lines of the four app counts at the top that name no dispatch namespace and are no platform worker's,
   * by kind (`log`, `invocation`): nothing says which environment's they are, so no count holds them, and
   * with any of its kind here an app count is not `complete`.
   */
  'unplaced',
] as const;
export type LogCountName = (typeof LOG_COUNT_NAMES)[number];

/** The counts a derived count is made of, per part. */
export const LOG_COUNT_DERIVED: Readonly<Partial<Record<LogCountName, { from: LogCountName; less: LogCountName }>>> = {
  deployBuildNoTeam: { from: 'deployBuild', less: 'deployBuildWithTeam' },
  upCallUnlisted: { from: 'upCallAll', less: 'upCall' },
};

/** One group of one count: the values it is grouped by, named, and how many lines. */
export interface LogCountRow {
  readonly labels: Readonly<Record<string, string>>;
  readonly count: number;
}

/** One count over one part, as the reader answers it: read, or the way it failed. */
export type LogCountRead =
  | { readonly ok: true; readonly rows: readonly LogCountRow[]; readonly sampled: boolean; readonly complete: boolean }
  | { readonly ok: false; readonly failure: PeerCallPartFailure };

/** What the reader answers for one part: every count in the fixed list, each read or failed on its own. */
export type LogCountsPart = Readonly<Record<LogCountName, LogCountRead>>;

/** One part a count was not read in. */
export interface LogCountUnread {
  readonly since: string;
  readonly until: string;
  readonly cause: PeerCallPartFailure['cause'];
  readonly status: number | null;
}

/** One count over the window: `rows` is `null` when no part of it could be read, and `cause` says why. */
export interface LogCount {
  readonly rows: readonly LogCountRow[] | null;
  readonly cause: PeerCallPartFailure['cause'] | null;
  /** True only when every part was read whole: `false` means the rows are a lower bound, or absent. */
  readonly complete: boolean;
  readonly sampled: boolean;
  readonly unread: readonly LogCountUnread[];
}

export interface LogCountsRead {
  readonly since: string;
  readonly until: string;
  readonly counts: Readonly<Record<LogCountName, LogCount>>;
  readonly parts: readonly { readonly since: string; readonly until: string; readonly read: boolean }[];
  /** Where the window was left unstarted (the part limit or the time budget), or `null`. */
  readonly next: { readonly since: string; readonly until: string } | null;
}

/** The most a read may span: what the log store keeps. */
export const LOG_COUNTS_HOURS_MAX = OBSERVABILITY_RETENTION_DAYS * 24;
/** A window is read in parts of at most this many hours. */
export const LOG_COUNTS_PART_HOURS = 24;
export const LOG_COUNTS_PARTS_PER_REQUEST = Math.ceil(LOG_COUNTS_HOURS_MAX / LOG_COUNTS_PART_HOURS);
/** No new part is started past this much time spent in one request; the answer then names where to continue. */
export const LOG_COUNTS_READ_BUDGET_MS = 45_000;

const keyOf = (labels: Readonly<Record<string, string>>) => JSON.stringify(Object.entries(labels).sort(([a], [b]) => a.localeCompare(b)));

/**
 * `from` less `less`, group by group. `less` may be grouped by more than `from` (the calls by family
 * against the same calls by admission alone): its groups are folded onto `from`'s labels first. A
 * group left with nothing, or less than nothing, is dropped.
 */
function lessRows(from: readonly LogCountRow[], less: readonly LogCountRow[]): LogCountRow[] {
  const keys = new Set(from.flatMap((r) => Object.keys(r.labels)));
  const take = new Map<string, number>();
  for (const r of less) {
    const folded = keyOf(Object.fromEntries(Object.entries(r.labels).filter(([k]) => keys.has(k))));
    take.set(folded, (take.get(folded) ?? 0) + r.count);
  }
  return from.map((r) => ({ labels: r.labels, count: Math.max(0, r.count - (take.get(keyOf(r.labels)) ?? 0)) })).filter((r) => r.count > 0);
}

/** `from` less each of `less`, or the failure of the first of them that failed. */
export function lessCounts(from: LogCountRead, ...less: readonly LogCountRead[]): LogCountRead {
  return less.reduce<LogCountRead>(
    (a, b) => (!a.ok ? a : !b.ok ? b : { ok: true, rows: lessRows(a.rows, b.rows), sampled: a.sampled || b.sampled, complete: a.complete && b.complete }),
    from,
  );
}

/** The derived counts of one part: read when both sources were, failed with the cause of the first that failed. */
export function withDerivedCounts(part: Readonly<Record<Exclude<LogCountName, keyof typeof LOG_COUNT_DERIVED>, LogCountRead>>): LogCountsPart {
  const out: Record<string, LogCountRead> = { ...part };
  for (const [name, { from, less }] of Object.entries(LOG_COUNT_DERIVED) as [LogCountName, { from: LogCountName; less: LogCountName }][]) {
    out[name] = lessCounts(out[from]!, out[less]!);
  }
  return out as LogCountsPart;
}

/** Every count failed in a part whose read threw as a whole. */
function allFailed(err: unknown): LogCountsPart {
  const failure = peerCallFailureOf(err);
  return Object.fromEntries(LOG_COUNT_NAMES.map((n) => [n, { ok: false, failure } satisfies LogCountRead])) as unknown as LogCountsPart;
}

/**
 * The window read in parts of `partMs`, one after another. A part that fails is named and the next is
 * still read. Before a part past `maxParts` or `budgetMs` is started the read stops, and `next` is the
 * window left. A count none of whose parts was read is `null` with the cause of its first failure.
 */
export async function readLogCountsInParts(
  read: (window: { readonly since: string; readonly until: string }) => Promise<LogCountsPart>,
  window: { readonly since: string; readonly until: string },
  opts: { partMs: number; maxParts: number; budgetMs: number; now?: () => number },
): Promise<LogCountsRead> {
  const now = opts.now ?? Date.now;
  const started = now();
  const iso = (ms: number) => new Date(ms).toISOString();
  const cut = peerCallParts(Date.parse(window.since), Date.parse(window.until), opts.partMs);
  const done: { edges: { since: string; until: string }; part: LogCountsPart }[] = [];
  let next: { since: string; until: string } | null = null;
  for (const [i, c] of cut.entries()) {
    const edges = { since: iso(c.since), until: iso(c.until) };
    if (i > 0 && (i >= opts.maxParts || now() - started >= opts.budgetMs)) {
      next = { since: edges.since, until: window.until };
      break;
    }
    let part: LogCountsPart;
    try {
      part = await read(edges);
    } catch (err) {
      part = allFailed(err);
    }
    done.push({ edges, part });
  }
  const counts = {} as Record<LogCountName, LogCount>;
  for (const name of LOG_COUNT_NAMES) {
    const rows = new Map<string, LogCountRow>();
    const unread: LogCountUnread[] = [];
    let readParts = 0;
    let sampled = false;
    let complete = next === null;
    let cause: PeerCallPartFailure['cause'] | null = null;
    for (const { edges, part } of done) {
      const one = part[name];
      if (!one.ok) {
        unread.push({ ...edges, cause: one.failure.cause, status: one.failure.status });
        cause ??= one.failure.cause;
        complete = false;
        continue;
      }
      readParts += 1;
      sampled ||= one.sampled;
      complete &&= one.complete;
      for (const r of one.rows) {
        const key = keyOf(r.labels);
        rows.set(key, { labels: r.labels, count: (rows.get(key)?.count ?? 0) + r.count });
      }
    }
    counts[name] = {
      rows: readParts === 0 ? null : [...rows.values()].sort((a, b) => keyOf(a.labels).localeCompare(keyOf(b.labels))),
      cause: readParts === 0 ? (cause ?? 'error') : null,
      complete,
      sampled,
      unread,
    };
  }
  return {
    since: window.since,
    until: window.until,
    counts,
    parts: done.map(({ edges, part }) => ({ ...edges, read: LOG_COUNT_NAMES.every((n) => part[n].ok) })),
    next,
  };
}

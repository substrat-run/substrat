/**
 * The `wire` faults by script and kind (RFC wire-signing §8), beside the readiness report. The cutover
 * counts say how many calls an entry could not verify, never why or whose: this says which script and
 * version wrote them, which kind each was, whether the call was still served, and when.
 *
 * **One query, never split or repeated.** The log store answers a long window from a sample and a short
 * one exactly, and the cutover counts buy exactness with a query an hour. This read does not: it asks
 * once over at most a day, and says when the answer is an estimate or was cut short. A person who needs
 * an exact number asks for a shorter window.
 *
 * **Only this fleet's scripts are counted.** The log store groups by script over the whole account, so a
 * line may come from a script that is not one of this environment's own. Those are counted apart, under
 * their own name (`notThisFleet`), and never in the rows or the totals; a line naming no script is among
 * them. This fleet is the scripts the wire walk reaches (`wireInventory`), listed when the report is read
 * and kept a few minutes with the counts: a script created since, or one retired inside the window, is counted
 * apart too. When the fleet cannot be listed, or has more scripts than the listing is bounded to, the faults
 * are unread, not counted.
 *
 * **Unread is never zero.** A window that was not read, whatever the reason, answers `unread` and no
 * number at all. Read-only, and advisory: no gate reads it.
 */
import { instant, OBSERVABILITY_RETENTION_DAYS } from '@substrat-run/contracts';
import { wireUnreadReason } from './wire-down-channel.js';

/** The longest window one read covers, and the one the report's first page reads at most. */
export const WIRE_FAULT_WINDOW_HOURS_MAX = 24;
/** The most groups an answer lists, the largest first. The totals still count the ones left out. */
export const WIRE_FAULT_ROWS_MAX = 200;

/** The fleet's list stopped at its bound: the fleet is larger than one request lists, which is not a failed read. */
export class WireFleetTooLarge extends Error {
  constructor(readonly bound: string) {
    super(`the fleet is larger than one request lists (${bound})`);
    this.name = 'WireFleetTooLarge';
  }
}

/** Why the faults were not read: fixed sentences. */
export const WIRE_FAULT_REASONS = {
  noReader: 'this control plane reads no wire faults',
  unread: 'the wire faults could not be read',
  fleetTooLarge: 'the wire faults were not counted: the fleet is larger than one request lists',
  fleetUnread: 'the wire faults could not be read: this fleet\'s scripts could not be listed to tell its lines from others\'',
} as const;

/** What every answer says about what it cannot count. */
export const WIRE_FAULT_NOTE =
  'the platform may send a call that got a 503 once more, so a 503 is not always a failed call; a line naming no version may not be counted';

/**
 * What a fault did to its call: `handed-on` to the app, or `503`, answered by the entry before the app
 * ran. `unknown` for a kind or a state this control plane does not know. A call handed on goes as it
 * came, for the app's own checks to judge, except a `no-nonce-store` or `unscoped` one beside no valid
 * legacy credential: its envelope proved everything but its nonce, so it goes as a proven call.
 */
export type WireFaultAnswer = 'handed-on' | '503' | 'unknown';

/**
 * How the entry answers a fault (`platform-entry/wire-gate.ts`). In `signed-only` every fault is a 503:
 * no legacy path is left to hand the call to. In `dual`, a fact about the version or its settings
 * (`keys`, `no-nonce-store`, `unscoped`) refuses nothing new; a nonce store that failed is served only on
 * a valid legacy credential; and a verifier that threw is answered.
 */
export function wireFaultAnswerOf(line: { readonly state: string | null; readonly fault: string | null; readonly legacy: string | null }): WireFaultAnswer {
  if (line.state === 'signed-only') return '503';
  if (line.state !== 'dual') return 'unknown';
  switch (line.fault) {
    case 'keys':
    case 'no-nonce-store':
    case 'unscoped':
      return 'handed-on';
    case 'nonce-store':
      return line.legacy === 'valid' ? 'handed-on' : '503';
    case 'verifier':
      return '503';
    default:
      return 'unknown';
  }
}

/** One group's count at one time, as the log store dated it. */
export interface WireFaultPoint {
  /** The log store's own time, finer than the buckets asked for, or `null` when it gave none that can be read. */
  readonly at: string | null;
  readonly deploymentRef: string | null;
  readonly versionId: string | null;
  readonly state: string | null;
  readonly fault: string | null;
  readonly legacy: string | null;
  readonly count: number;
}

export interface WireFaultPoints {
  readonly points: readonly WireFaultPoint[];
  /** Whether any count is an estimate from sampled lines. */
  readonly sampled: boolean;
  /** Whether the answer holds every group, rather than the first page of them. */
  readonly complete: boolean;
}

/** Reads the `wire` fault lines of every deployment over a window cut into `buckets`, in one query. */
export type WireFaultReader = (window: { readonly since: string; readonly until: string; readonly buckets: number }) => Promise<WireFaultPoints>;

export interface WireFaultRow {
  readonly deploymentRef: string | null;
  readonly versionId: string | null;
  readonly state: string | null;
  readonly fault: string | null;
  readonly legacy: string | null;
  readonly answer: WireFaultAnswer;
  readonly count: number;
  /** The buckets that hold any, by when each starts, oldest first. A bucket not listed held none that was read. */
  readonly series: readonly { readonly at: string | null; readonly count: number }[];
}

export interface WireFaultReport {
  readonly since: string;
  readonly until: string;
  /** The width of every bucket, counted from `since`. */
  readonly bucketMinutes: number;
  readonly note: string;
  /** `true`: every number here is an estimate, a missing group or bucket included. */
  readonly sampled: boolean;
  /** `false`: the log store cut the answer short, so a group may be missing and the totals low. Says nothing of `unlisted`. */
  readonly complete: boolean;
  /** How many groups were read and are not listed, past {@link WIRE_FAULT_ROWS_MAX}. The totals count them. */
  readonly unlisted: number;
  /** The fault lines of scripts that are not this fleet's own, or name none: read from the account's log, counted here and nowhere else. */
  readonly notThisFleet: number;
  readonly totals: { readonly handedOn: number; readonly answered503: number; readonly unknown: number };
  /** The largest first. */
  readonly rows: readonly WireFaultRow[];
}

/** The window a person asked for, ended at `now` unless it names another end, or why it is refused. */
export function wireFaultWindowOf(asked: { readonly hours?: number; readonly until?: unknown }, now: Date): { readonly hours: number; readonly until: Date } | { readonly refused: string } {
  const hours = asked.hours ?? WIRE_FAULT_WINDOW_HOURS_MAX;
  if (asked.until === undefined) return { hours, until: now };
  const parsed = instant.safeParse(asked.until);
  if (!parsed.success) return { refused: 'until is an ISO 8601 instant' };
  const until = new Date(parsed.data);
  if (until.getTime() > now.getTime()) return { refused: 'until is not in the future' };
  if (until.getTime() - hours * 3_600_000 < now.getTime() - OBSERVABILITY_RETENTION_DAYS * 86_400_000) {
    return { refused: `the window starts before the ${OBSERVABILITY_RETENTION_DAYS} days of lines the log store keeps` };
  }
  return { hours, until };
}

/** The names of the scripts that are this environment's own, listed from its directory. */
export type WireFleetScripts = () => Promise<ReadonlySet<string>>;

/**
 * The faults over the `hours` ending at `until`, or why they could not be read. One query; never throws.
 * `fleet` lists this environment's own scripts: a line of any other script is counted in `notThisFleet`.
 */
export async function readWireFaults(
  reader: WireFaultReader | undefined,
  until: Date,
  hours: number,
  fleet: WireFleetScripts,
): Promise<WireFaultReport | { readonly unread: string }> {
  if (!reader) return { unread: WIRE_FAULT_REASONS.noReader };
  // At most 24 buckets: a quarter of an hour each up to six hours, an hour each above.
  const bucketMinutes = hours <= 6 ? 15 : 60;
  const from = until.getTime() - hours * 3_600_000;
  const window = { since: new Date(from).toISOString(), until: until.toISOString() };
  let read: WireFaultPoints;
  try {
    read = await reader({ ...window, buckets: (hours * 60) / bucketMinutes });
  } catch (error) {
    // The log store's own text is not echoed: it is not ours to vouch for.
    return { unread: wireUnreadReason(WIRE_FAULT_REASONS.unread, error) };
  }
  let own: ReadonlySet<string>;
  try {
    own = await fleet();
  } catch (error) {
    return { unread: error instanceof WireFleetTooLarge ? WIRE_FAULT_REASONS.fleetTooLarge : WIRE_FAULT_REASONS.fleetUnread };
  }
  // The log store answers finer times than the buckets it was asked for, so each is put in its bucket
  // here. One it dated just before the window is in the window's first.
  const bucketMs = bucketMinutes * 60_000;
  const bucketOf = (at: string) => new Date(from + Math.max(0, Math.floor((Date.parse(at) - from) / bucketMs)) * bucketMs).toISOString();
  const groups = new Map<string, Omit<WireFaultRow, 'count' | 'series'> & { count: number; readonly at: Map<string | null, number> }>();
  const totals = { handedOn: 0, answered503: 0, unknown: 0 };
  let notThisFleet = 0;
  for (const { at, count, deploymentRef, versionId, state, fault, legacy } of read.points) {
    if (deploymentRef === null || !own.has(deploymentRef)) {
      notThisFleet += count;
      continue;
    }
    const line = { deploymentRef, versionId, state, fault, legacy };
    const key = JSON.stringify(line);
    const group = groups.get(key) ?? { ...line, answer: wireFaultAnswerOf(line), count: 0, at: new Map() };
    groups.set(key, group);
    group.count += count;
    const bucket = at === null ? null : bucketOf(at);
    group.at.set(bucket, (group.at.get(bucket) ?? 0) + count);
    totals[group.answer === 'handed-on' ? 'handedOn' : group.answer === '503' ? 'answered503' : 'unknown'] += count;
  }
  const rows = [...groups.values()]
    .sort((a, b) => b.count - a.count)
    .map(({ at, ...row }) => ({ ...row, series: [...at].map(([t, count]) => ({ at: t, count })).sort((a, b) => (a.at ?? '').localeCompare(b.at ?? '')) }));
  return {
    ...window,
    bucketMinutes,
    note: WIRE_FAULT_NOTE,
    sampled: read.sampled,
    complete: read.complete,
    unlisted: Math.max(0, rows.length - WIRE_FAULT_ROWS_MAX),
    notThisFleet,
    totals,
    rows: rows.slice(0, WIRE_FAULT_ROWS_MAX),
  };
}

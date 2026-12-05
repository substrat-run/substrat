import { OBSERVABILITY_RETENTION_DAYS } from '@substrat-run/contracts';
import type { TraceHop, TraceSource, TraceView } from './api';

/**
 * #3628: one trace, laid out for the panel. Pure, so the axis and the wording are tested without
 * a page.
 *
 * Hops sit on one time axis from the first hop's start. A broker's retry can come minutes after
 * the request that set it off, so a hop's bar is never thinner than a visible sliver, and the
 * offset is written beside it: a long gap reads as a number, not as a squashed picture.
 */

export interface TraceRow {
  hop: TraceHop;
  /** Milliseconds from the trace's first hop. */
  offsetMs: number;
  /** Where the bar starts and how wide it is, as a share of the axis (0–100). */
  leftPct: number;
  widthPct: number;
  /** Indented under the call that made it: a request's own calls, a peer call under its caller. */
  depth: number;
  /**
   * For an event the lake says was emitted because of another (a consumer's emission): what the
   * cause is called — its type when it is in this trace, or that it is not.
   */
  causedBy: string | null;
}

export interface TraceLayout {
  rows: TraceRow[];
  /** From the first hop's start to the last hop's end. */
  spanMs: number;
  /** The distinct apps the trace touched, in the order it reached them. */
  apps: string[];
}

const MIN_BAR_PCT = 0.6;

/** The hop kinds this panel knows; the plane may name one it does not, which is drawn by its own name. */
type KnownKind = 'request' | 'operation' | 'peer' | 'consumer' | 'schedule' | 'connector' | 'outbound' | 'store' | 'event' | 'handoff' | 'delivery';

const DEPTH: Record<KnownKind, number> = {
  request: 0,
  operation: 1,
  peer: 2,
  store: 2,
  outbound: 2,
  event: 2,
  handoff: 2,
  delivery: 3,
  consumer: 2,
  schedule: 1,
  connector: 1,
};

export function traceLayout(view: TraceView): TraceLayout {
  if (view.hops.length === 0) return { rows: [], spanMs: 0, apps: [] };
  const starts = view.hops.map((h) => Date.parse(h.at));
  const first = Math.min(...starts);
  const last = Math.max(...view.hops.map((h, i) => starts[i]! + (h.durationMs ?? 0)));
  const spanMs = Math.max(1, last - first);
  const apps: string[] = [];
  for (const h of view.hops) if (h.app && !apps.includes(h.app)) apps.push(h.app);
  const eventName = new Map<string, string>();
  for (const h of view.hops) if (h.eventId) eventName.set(h.eventId, h.name ?? 'an event');
  return {
    spanMs,
    apps,
    rows: view.hops.map((hop, i) => {
      const offsetMs = starts[i]! - first;
      const leftPct = Math.min(100 - MIN_BAR_PCT, (offsetMs / spanMs) * 100);
      const widthPct = Math.min(100 - leftPct, Math.max(MIN_BAR_PCT, ((hop.durationMs ?? 0) / spanMs) * 100));
      const caused = hop.causedBy ? (eventName.get(hop.causedBy) ?? 'an event outside this trace') : null;
      // A caused event sits under the event that caused it, a level below the events a call emitted.
      return { hop, offsetMs, leftPct, widthPct, depth: (DEPTH[hop.kind as KnownKind] ?? 1) + (caused ? 1 : 0), causedBy: caused };
    }),
  };
}

/** What a hop's kind is called on the panel (`hopLabel` for one it may not know). */
const HOP_LABEL: Record<KnownKind, string> = {
  request: 'Request',
  operation: 'Operation',
  peer: 'Call from another app',
  consumer: 'Consumer',
  schedule: 'Schedule',
  connector: 'Connector',
  outbound: 'Outbound call',
  store: 'Store call',
  event: 'Event',
  handoff: 'To the broker',
  delivery: 'Delivery',
};

export const hopLabel = (kind: string): string => HOP_LABEL[kind as KnownKind] ?? kind;

type SourceKey = keyof TraceView['sources'];

const SOURCE_NAME: Record<SourceKey, string> = {
  logs: 'Request and app lines',
  lake: 'Events from the lake',
  broker: 'Broker deliveries',
  deliveries: 'Delivery events from the lake',
};

/** What each source puts on the list, so a source that was not read says what the list lacks. */
const SOURCE_GIVES: Record<SourceKey, string> = {
  logs: 'the request, each app’s call and the calls it made',
  lake: 'the events',
  broker: 'the broker’s hand-offs and deliveries',
  deliveries: 'the broker’s retries, dead letters and pauses kept in the lake',
};

const DAYS = `${OBSERVABILITY_RETENTION_DAYS} days`;

/** One source as the panel says it: what it is, and whether this trace has it. */
export function sourceLine(key: SourceKey, s: TraceSource): { name: string; text: string; tone: 'ok' | 'quiet' | 'danger' } {
  const name = SOURCE_NAME[key];
  switch (s.state) {
    case 'read':
      return { name, text: 'read', tone: 'ok' };
    case 'not-configured':
      return {
        name,
        text:
          key === 'lake'
            ? 'the lake is not set up on this platform'
            : key === 'broker' || key === 'deliveries'
              ? 'not recorded on this platform yet'
              : 'not available on this platform',
        tone: 'quiet',
      };
    case 'not-permitted':
      return { name, text: 'not shown: reading the team’s lake events needs the owner or admin role', tone: 'quiet' };
    case 'failed':
      return { name, text: `could not be read${s.detail ? ` (${s.detail})` : ''}`, tone: 'danger' };
    case 'expired':
      return {
        name,
        text:
          key === 'logs'
            ? `no longer kept: request and app lines are kept for ${DAYS}`
            : key === 'deliveries'
              ? 'no longer kept in the lake'
              : 'not read: the lake finds a trace’s events through its lines, and those are gone',
        tone: 'quiet',
      };
    default:
      return { name, text: s.detail ?? s.state, tone: 'quiet' };
  }
}

export interface SourceCoverage {
  key: SourceKey;
  name: string;
  read: boolean;
  text: string;
  tone: 'ok' | 'quiet' | 'danger';
  /** What the list holds from it when read, or lacks because it was not. */
  gives: string;
  /**
   * The plane's own reason, where it says more than `text`: why a store is not set up (a refused
   * broker dataset setting names what was refused). A failure's detail is already in `text`.
   */
  detail: string | null;
}

export interface TraceCoverage {
  sources: SourceCoverage[];
  /** One sentence: how many sources were read, and what is not on the list because of the rest. */
  summary: string;
  /** What an empty hop list means — never "nothing happened" when a source was not read. */
  emptyText: string;
  /** Why the list may be partial, or null when it is whole. */
  incompleteText: string | null;
}

const COUNT: Record<number, string> = { 3: 'three', 4: 'four' };
const joinAnd = (xs: readonly string[]) => (xs.length <= 1 ? (xs[0] ?? '') : `${xs.slice(0, -1).join(', ')} and ${xs[xs.length - 1]}`);
const capital = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);
/** The plane's reason as a sentence: capitalised, ending once. */
const sentence = (s: string) => capital(s.trim()).replace(/[.:;,\s]*$/, '.');
const utc = (iso: string) => `${iso.slice(0, 10)} ${iso.slice(11, 19)}`;

/**
 * #3628: which stores this trace was read from, and what the list is missing because of the rest.
 * Pure; `nowMs` is the reader's clock, which decides whether part of the window is past retention.
 */
export function traceCoverage(view: TraceView, nowMs: number): TraceCoverage {
  // The lake's delivery events (#3472) are listed only when the plane answered for them: an answer
  // without the source is one from before it, and the panel reads exactly as it did then.
  const keys: SourceKey[] = ['logs', 'lake', 'broker', ...(view.sources.deliveries ? (['deliveries'] as const) : [])];
  // Every row that source returns becomes a delivery hop, so a whole trace with none means it found
  // none. With some, they may be the broker's sampled points instead, and a cut list (`incomplete`)
  // may have dropped one past the cut, so in both cases nothing is claimed either way.
  const noDeliveryHop = !view.incomplete && !view.hops.some((h) => h.kind === 'delivery');
  const sources = keys.map((key): SourceCoverage => {
    const s = view.sources[key]!;
    const line =
      key === 'deliveries' && s.state === 'read' && noDeliveryHop
        ? {
            name: SOURCE_NAME[key],
            text: 'read: no retry, dead letter or pause recorded. A delivery that succeeded first time leaves none, so this is no evidence that its messages arrived',
            tone: 'ok' as const,
          }
        : sourceLine(key, s);
    return { key, ...line, read: s.state === 'read', gives: SOURCE_GIVES[key], detail: s.state === 'not-configured' && s.detail ? sentence(s.detail) : null };
  });
  const unread = sources.filter((s) => !s.read);
  const readNames = sources.filter((s) => s.read).map((s) => s.name.toLowerCase());
  const summary =
    unread.length === 0
      ? `Read from all ${COUNT[sources.length] ?? sources.length} sources.`
      : unread.length === sources.length
        ? 'No source could be read, so nothing below is evidence that a hop did not happen.'
        : `Read from ${sources.length - unread.length} of ${sources.length} sources: ${joinAnd(unread.map((s) => s.gives))} are not on this list.`;

  const logsExpired = view.sources.logs.state === 'expired';
  const window = `between ${utc(view.since)} and ${utc(view.until)} UTC`;
  const emptyText = logsExpired
    ? `This trace is older than the ${DAYS} request and app lines are kept, so its hops can no longer be followed.`
    : unread.length === sources.length
      ? `Nothing could be read ${window}; that is not the same as the trace having no hops.`
      : unread.length > 0
        ? `No hop of this trace was found ${window} in ${joinAnd(readNames)}. ${capital(joinAnd(unread.map((s) => s.gives)))} could not be looked for.`
        : `No hop of this trace was found ${window}.`;

  // A window that opens before the lines' retention: its earliest part may be gone, the request among it.
  const keptSince = nowMs - OBSERVABILITY_RETENTION_DAYS * 86_400_000;
  const partlyExpired = view.sources.logs.state === 'read' && Date.parse(view.since) < keptSince;
  const incompleteText = partlyExpired
    ? `Part of this trace’s window is older than the ${DAYS} request and app lines are kept: its earliest hops, the request among them, may be missing.`
    : view.incomplete
      ? 'More was recorded under this trace than one read takes; the list is its first part.'
      : null;

  return { sources, summary, emptyText, incompleteText };
}

/** A short offset: `+0 ms`, `+182 ms`, `+1.2 s`, `+2 min 3 s`. */
export function offsetLabel(ms: number): string {
  if (ms < 1000) return `+${Math.round(ms)} ms`;
  if (ms < 60_000) return `+${(ms / 1000).toFixed(1)} s`;
  const m = Math.floor(ms / 60_000);
  return `+${m} min ${Math.round((ms % 60_000) / 1000)} s`;
}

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

const SOURCE_NAME = { logs: 'Request and app lines', lake: 'Events from the lake', broker: 'Broker deliveries' } as const;

/** One source as the panel says it: what it is, and whether this trace has it. */
export function sourceLine(key: keyof TraceView['sources'], s: TraceSource): { name: string; text: string; tone: 'ok' | 'quiet' | 'danger' } {
  const name = SOURCE_NAME[key];
  switch (s.state) {
    case 'read':
      return { name, text: 'read', tone: 'ok' };
    case 'not-configured':
      return {
        name,
        text: key === 'lake' ? 'the lake is not set up on this platform' : key === 'broker' ? 'not recorded on this platform yet' : 'not available on this platform',
        tone: 'quiet',
      };
    case 'not-permitted':
      return { name, text: 'not shown: reading the team’s lake events needs the owner or admin role', tone: 'quiet' };
    case 'failed':
      return { name, text: `could not be read${s.detail ? ` (${s.detail})` : ''}`, tone: 'danger' };
    case 'expired':
      return {
        name,
        text: key === 'logs' ? 'no longer kept: request and app lines are kept for 7 days' : 'not read: the lake finds a trace’s events through its lines, and those are gone',
        tone: 'quiet',
      };
    default:
      return { name, text: s.detail ?? s.state, tone: 'quiet' };
  }
}

/** A short offset: `+0 ms`, `+182 ms`, `+1.2 s`, `+2 min 3 s`. */
export function offsetLabel(ms: number): string {
  if (ms < 1000) return `+${Math.round(ms)} ms`;
  if (ms < 60_000) return `+${(ms / 1000).toFixed(1)} s`;
  const m = Math.floor(ms / 60_000);
  return `+${m} min ${Math.round((ms % 60_000) / 1000)} s`;
}

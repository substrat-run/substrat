import {
  TRACE_HOPS_MAX,
  TRACE_WINDOW_AFTER_MS,
  TRACE_WINDOW_BEFORE_MS,
  traceView,
  type LakeEvent,
  type TraceAwaiting,
  type TraceHop as ContractHop,
  type TraceHopKind,
  type TraceSource,
  type TraceView,
} from '@substrat-run/contracts';

import type { LakeTraceDelivery } from './lake-gateway.js';

/** A hop as it is built here: its instant a plain ISO string until the view is parsed. */
export type TraceHop = Omit<ContractHop, 'at'> & { at: string };

/**
 * #3628: one trace, followed through every hop it has (target §11) — assembled from the three
 * places a hop is recorded with its trace id today. Pure: the reads are the caller's, so each
 * mapping is tested without a backend.
 *
 * - **Workers Logs** hold the router's line for the request it dispatched and every app's
 *   invocation line (#1746, #3368): the operation, a peer call's callee, async work, and the
 *   outbound and store calls the line names. Kept for days, a few seconds behind.
 * - **The lake** holds the events those invocations emitted (`kernel.events`, joined by
 *   `invocation_id`), and the events those caused, round by round (`caused_by`): a consumer's
 *   emission in its own scope or another app's, which no log line may name. Minutes behind: the
 *   drain's cadence plus the sink's file roll. The lake keeps them for good; the lines that name
 *   the invocations are kept `OBSERVABILITY_RETENTION_DAYS`, and a trace older than that says so.
 * - **The broker's Analytics Engine points** (#3474) hold its handoff, receipt and each delivery
 *   attempt, with the trace the message was committed under. Read only where the control plane
 *   is told the dataset.
 *
 * - **The broker's delivery events in the lake** (#3472, optional and off by default: the API's
 *   `traceDeliveries: 'lake'`): each retry, dead letter and pause, kept as a record rather than a
 *   sample. Found by the trace id each row carries, not through the log lines, so it is not bound
 *   to their retention. A delivery that succeeded on its first attempt leaves no row there, so it
 *   owes nothing and proves no absence.
 *
 * Every hop is ids, names, outcomes and times; nothing here reads a payload. A source not read
 * is said in `sources`, and a hop owed but not arrived is listed in `awaiting` with its counts —
 * the view never shows a gap as nothing.
 */

/** The window a trace is read over: around the request's time, ending no later than now. */
export function traceWindow(atMs: number, nowMs: number): { since: string; until: string } {
  const since = atMs - TRACE_WINDOW_BEFORE_MS;
  const until = Math.min(atMs + TRACE_WINDOW_AFTER_MS, nowMs);
  return { since: new Date(since).toISOString(), until: new Date(Math.max(until, since + 1)).toISOString() };
}

/** One broker point as the trace read takes it from Analytics Engine (`BROKER_DATA_POINT_LAYOUT`). */
export interface BrokerTracePoint {
  at: string;
  app: string | null;
  step: string;
  outcome: string;
  scopeId: string | null;
  receiver: string | null;
  channel: string | null;
  messageId: string | null;
  messages: number;
  durationMs: number;
  attempts: number;
}

/** What the caller read, source by source. `null` rows: the source was not read (`sources` says why). */
export interface TraceReads {
  traceId: string;
  since: string;
  until: string;
  /** Raw Workers Logs events (`{ timestamp, source, $metadata }`). */
  lines: readonly unknown[] | null;
  linesIncomplete: boolean;
  lakeEvents: readonly LakeEvent[] | null;
  brokerPoints: readonly BrokerTracePoint[] | null;
  /** The broker's delivery events from the lake, where that optional source is on and was read. */
  deliveries?: readonly LakeTraceDelivery[] | null;
  /** `deliveries` only where the optional source is on: absent, the answer is the one before it. */
  sources: { logs: TraceSource; lake: TraceSource; broker: TraceSource; deliveries?: TraceSource };
  /**
   * The tenant's own apps by scope, where the caller listed them: the app of an event the lake
   * reached through `caused_by`, in a scope no line of this trace named.
   */
  scopeApps?: ReadonlyMap<string, string>;
}

/** The order hops of one instant run in: the router before the app, the app before what it emitted. */
const KIND_RANK: Record<TraceHopKind, number> = {
  request: 0,
  operation: 1,
  peer: 2,
  store: 3,
  outbound: 4,
  event: 5,
  handoff: 6,
  connector: 7,
  consumer: 8,
  schedule: 9,
  delivery: 10,
};

const str = (v: unknown): string | null => (typeof v === 'string' && v !== '' ? v : null);
const num = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null);
const iso = (ms: number): string => new Date(ms).toISOString();

const resultOfStatus = (status: number | null, threw: boolean): TraceHop['result'] =>
  threw || (status !== null && status >= 500) ? 'error' : status !== null && status >= 400 ? 'warn' : 'ok';

const resultOfLevel = (level: string | null, fallback: TraceHop['result']): TraceHop['result'] =>
  level === 'error' ? 'error' : level === 'warn' ? 'warn' : level === null ? fallback : 'ok';

/** A raw event's record (`source`) and its time, or null for anything that is not a JSON line. */
function recordOf(e: unknown): { source: Record<string, unknown>; timestamp: number } | null {
  if (e === null || typeof e !== 'object') return null;
  const raw = e as Record<string, unknown>;
  const source = raw['source'];
  const timestamp = num(raw['timestamp']);
  if (source === null || typeof source !== 'object' || timestamp === null) return null;
  return { source: source as Record<string, unknown>, timestamp };
}

/** An invocation line's own hop kind: async work by its `kind`, a call with a parent is a peer call. */
function lineKind(source: Record<string, unknown>): TraceHopKind {
  const kind = source['kind'];
  if (kind === 'consumer' || kind === 'schedule' || kind === 'connector') return kind;
  return str(source['parentInvocationId']) ? 'peer' : 'operation';
}

/** What one invocation line says it owed the lake: the events it emitted. */
interface Owed {
  invocationId: string;
  app: string | null;
  scopeId: string | null;
  events: number;
}

/**
 * The hops a page of Workers Logs events carries: the router's request lines and the apps'
 * invocation lines, each line's outbound and store calls beside it. A line is written when its
 * call ends, so a hop's start is its time less its duration.
 */
export function hopsFromLines(events: readonly unknown[]): { hops: TraceHop[]; owed: Owed[]; routedScopes: Map<string, string | null> } {
  const hops: TraceHop[] = [];
  const owed: Owed[] = [];
  const routedScopes = new Map<string, string | null>();
  const seen = new Set<string>();
  for (const e of events) {
    const rec = recordOf(e);
    if (!rec) continue;
    const { source, timestamp } = rec;
    const durationMs = num(source['durationMs']);
    const start = timestamp - (durationMs ?? 0);
    if (source['router'] === 'request') {
      const status = num(source['status']);
      const scopeId = str(source['scopeId']);
      const key = `request|${scopeId}|${timestamp}`;
      if (seen.has(key)) continue;
      seen.add(key);
      if (scopeId) routedScopes.set(scopeId, str(source['vertical']));
      hops.push({
        kind: 'request',
        at: iso(start),
        app: str(source['vertical']),
        scopeId,
        name: str(source['hostname']),
        result: resultOfStatus(status, false),
        outcome: status === null ? null : String(status),
        status,
        durationMs,
        invocationId: null,
        parentInvocationId: null,
        causedBy: null,
      });
      continue;
    }
    if (source['substrat'] !== 'invocation') continue;
    const invocationId = str(source['invocationId']);
    const kind = lineKind(source);
    // A consumer shares its request's id, so the key is the line, not the id alone.
    const key = `${kind}|${invocationId}|${str(source['eventId']) ?? ''}|${timestamp}`;
    if (seen.has(key)) continue;
    seen.add(key);
    const status = num(source['status']);
    const threw = source['threw'] === true;
    const app = str(source['vertical']);
    const scopeId = str(source['scopeId']);
    const method = str(source['method']);
    const path = str(source['path']);
    const outcome = str(source['outcome']);
    hops.push({
      kind,
      at: iso(start),
      app,
      scopeId,
      name: str(source['operation']) ?? str(source['eventType']) ?? str(source['route']) ?? (method && path ? `${method} ${path}` : null),
      result: resultOfLevel(str(source['level']), resultOfStatus(status, threw)),
      outcome: outcome ?? (threw ? 'threw' : status === null ? null : String(status)),
      status,
      durationMs,
      invocationId,
      parentInvocationId: str(source['parentInvocationId']),
      causedBy: null,
    });
    const eventCount = num(source['eventCount']);
    // An async line's emitted count is its own handler's; only a call's line owes the lake its events.
    if (invocationId && eventCount !== null && eventCount > 0 && (kind === 'operation' || kind === 'peer')) {
      owed.push({ invocationId, app, scopeId, events: eventCount });
    }
    for (const call of Array.isArray(source['outboundCalls']) ? source['outboundCalls'] : []) {
      const c = (call ?? {}) as Record<string, unknown>;
      const host = str(c['host']);
      if (!host) continue;
      const callStatus = num(c['status']);
      const callOutcome = str(c['outcome']);
      hops.push({
        kind: 'outbound',
        at: iso(start + (num(c['atMs']) ?? 0)),
        app,
        scopeId,
        name: `${str(c['method']) ?? 'GET'} ${host}${str(c['path']) ?? ''}`,
        result: callOutcome === 'ok' ? 'ok' : callOutcome === 'failed' || (callStatus !== null && callStatus >= 500) ? 'error' : 'warn',
        outcome: callStatus === null ? callOutcome : String(callStatus),
        status: callStatus,
        durationMs: num(c['durationMs']),
        invocationId,
        parentInvocationId: null,
        causedBy: null,
      });
    }
    for (const call of Array.isArray(source['storeCalls']) ? source['storeCalls'] : []) {
      const c = (call ?? {}) as Record<string, unknown>;
      const binding = str(c['binding']);
      if (!binding) continue;
      hops.push({
        kind: 'store',
        // The line names no offset for a store call: it is placed at its request's start.
        at: iso(start),
        app,
        scopeId,
        name: `${binding}.${str(c['operation']) ?? '?'}`,
        result: c['outcome'] === 'ok' ? 'ok' : 'error',
        outcome: str(c['outcome']),
        status: null,
        durationMs: num(c['durationMs']),
        invocationId,
        parentInvocationId: null,
        causedBy: null,
      });
    }
  }
  return { hops, owed, routedScopes };
}

/** The invocation ids a page of lines names: what the lake is asked about, newest-first order kept. */
export function invocationIdsOf(events: readonly unknown[]): string[] {
  const ids = new Set<string>();
  for (const e of events) {
    const rec = recordOf(e);
    if (rec?.source['substrat'] !== 'invocation') continue;
    const id = str(rec.source['invocationId']);
    // A ULID, as the line's writer mints it: anything else is refused by the lake's alphabet anyway.
    if (id && /^[0-7][0-9A-HJKMNP-TV-Z]{25}$/.test(id)) ids.add(id);
  }
  return [...ids];
}

/**
 * The lake's events as hops: the envelope only, named by type. An event reached through
 * `caused_by` names the event it was emitted because of.
 */
export function hopsFromLakeEvents(events: readonly LakeEvent[], appOf: (scopeId: string) => string | null): TraceHop[] {
  const seen = new Set<string>();
  return events.flatMap((e) => {
    if (seen.has(e.id)) return [];
    seen.add(e.id);
    return [
      {
        kind: 'event' as const,
        at: e.occurredAt,
        app: appOf(e.scopeId),
        scopeId: e.scopeId,
        name: e.type,
        result: 'ok' as const,
        outcome: e.entityType,
        status: null,
        durationMs: null,
        invocationId: e.invocationId,
        parentInvocationId: null,
        eventId: e.id,
        causedBy: e.causedBy,
      },
    ];
  });
}

const DELIVERY_RESULT: Record<string, TraceHop['result']> = { delivered: 'ok', scheduled: 'warn', slowed: 'warn', dead: 'error' };

/** The broker's points as hops. A state report is not a step of any message, so it is no hop. */
export function hopsFromBrokerPoints(points: readonly BrokerTracePoint[]): TraceHop[] {
  return points.flatMap((p): TraceHop[] => {
    const base = { at: p.at, app: p.app, scopeId: p.scopeId, status: null, invocationId: null, parentInvocationId: null, causedBy: null };
    if (p.step === 'handoff' || p.step === 'receipt') {
      return [{
        ...base,
        kind: 'handoff',
        name: p.step === 'handoff' ? `${p.messages} ${p.channel ?? 'message'}${p.messages === 1 ? '' : 's'} to the broker` : 'broker received',
        result: p.outcome === 'failed' ? 'error' : p.outcome === 'partial' ? 'warn' : 'ok',
        outcome: p.outcome,
        durationMs: p.durationMs,
      }];
    }
    if (p.step === 'delivery' || p.step === 'retry' || p.step === 'dead-letter') {
      return [{
        ...base,
        kind: 'delivery',
        name: p.receiver ?? p.channel,
        result: DELIVERY_RESULT[p.outcome] ?? 'warn',
        outcome: p.attempts > 1 ? `${p.outcome} (attempt ${p.attempts})` : p.outcome,
        durationMs: p.durationMs,
      }];
    }
    return [];
  });
}

const LAKE_DELIVERY_RESULT: Record<string, TraceHop['result']> = {
  scheduled: 'warn',
  slowed: 'warn',
  dead: 'error',
  expired: 'error',
  discarded: 'warn',
  resent: 'ok',
  paused: 'warn',
  resumed: 'ok',
};

/** The key one delivery step has in both broker sources, so the lake's record replaces the sampled point. */
const deliveryStepKey = (d: { app: string | null; messageId: string | null; receiver: string | null; step: string; outcome: string; attempts: number }) =>
  `${d.app}|${d.messageId}|${d.receiver}|${d.step}|${d.outcome}|${d.attempts}`;

/** The broker's delivery events from the lake as hops: a retry, a dead letter, a receiver's pause. */
export function hopsFromLakeDeliveries(deliveries: readonly LakeTraceDelivery[]): TraceHop[] {
  return deliveries.map((d) => ({
    kind: 'delivery',
    at: d.at,
    app: d.app,
    scopeId: d.scopeId,
    name: d.receiver,
    result: LAKE_DELIVERY_RESULT[d.outcome] ?? 'warn',
    outcome: d.attempts > 1 && (d.step === 'retry' || d.step === 'dead-letter') ? `${d.outcome} (attempt ${d.attempts})` : d.outcome,
    status: d.status,
    durationMs: null,
    invocationId: null,
    parentInvocationId: null,
    causedBy: null,
  }));
}

/**
 * The hops owed and not arrived. Each is judged only where its source was read: a lake that was
 * not read owes nothing here, and `sources` says why instead.
 */
export function awaitingOf(input: {
  hops: readonly TraceHop[];
  owed: readonly Owed[];
  routedScopes: ReadonlyMap<string, string | null>;
  lakeRead: boolean;
  logsRead: boolean;
  brokerPoints: readonly BrokerTracePoint[] | null;
}): TraceAwaiting[] {
  const awaiting: TraceAwaiting[] = [];
  if (input.logsRead) {
    // The router dispatched to a scope whose app wrote no line under this trace (yet).
    const answered = new Set(input.hops.filter((h) => h.kind !== 'request' && h.scopeId).map((h) => h.scopeId!));
    for (const [scopeId, app] of input.routedScopes) {
      if (answered.has(scopeId)) continue;
      awaiting.push({
        kind: 'operation', app, scopeId, invocationId: null, expected: 1, received: 0,
        reason: 'No line from the app carries this trace yet. Logs arrive seconds late, and an app built on a vertical-host older than trace ids writes none.',
      });
    }
  }
  if (input.lakeRead) {
    for (const o of input.owed) {
      // The call's own events: one a consumer emitted under the same invocation names its cause,
      // and is not one of the events the line counted.
      const received = input.hops.filter((h) => h.kind === 'event' && h.invocationId === o.invocationId && !h.causedBy).length;
      if (received >= o.events) continue;
      awaiting.push({
        kind: 'event', app: o.app, scopeId: o.scopeId, invocationId: o.invocationId, expected: o.events, received,
        reason: `The lake has received ${received} of the ${o.events} event${o.events === 1 ? '' : 's'} this call emitted. Events reach it minutes after they commit.`,
      });
    }
  }
  if (input.brokerPoints) {
    // By (app, scope): a handoff's acknowledged messages against the distinct messages the broker
    // has finished with — delivered, or given up on.
    const groups = new Map<string, { app: string | null; scopeId: string | null; handed: number; done: Set<string> }>();
    const groupOf = (p: BrokerTracePoint) => {
      const key = `${p.app}|${p.scopeId}`;
      const g = groups.get(key) ?? { app: p.app, scopeId: p.scopeId, handed: 0, done: new Set<string>() };
      groups.set(key, g);
      return g;
    };
    for (const p of input.brokerPoints) {
      if (p.step === 'handoff' && (p.outcome === 'acked' || p.outcome === 'partial')) groupOf(p).handed += p.messages;
      if ((p.step === 'delivery' && p.outcome === 'delivered') || p.step === 'dead-letter') {
        if (p.messageId) groupOf(p).done.add(p.messageId);
      }
    }
    for (const g of groups.values()) {
      if (g.done.size >= g.handed) continue;
      awaiting.push({
        kind: 'delivery', app: g.app, scopeId: g.scopeId, invocationId: null, expected: g.handed, received: g.done.size,
        reason: `The broker has finished with ${g.done.size} of the ${g.handed} message${g.handed === 1 ? '' : 's'} handed to it: the rest are waiting or being retried.`,
      });
    }
  }
  return awaiting;
}

/**
 * The broker's sampled points less the steps the lake recorded, so one retry is one hop. Only a
 * retry or dead letter is in both; a handoff, a receipt and a first-attempt delivery stay. A point
 * whose key the lake's row does not share stays too: the worst case is a step shown twice, never one
 * lost.
 */
function brokerPointsBeside(points: readonly BrokerTracePoint[], deliveries: readonly LakeTraceDelivery[] | null): readonly BrokerTracePoint[] {
  if (!deliveries || deliveries.length === 0) return points;
  const recorded = new Set(deliveries.map(deliveryStepKey));
  return points.filter((p) => !((p.step === 'retry' || p.step === 'dead-letter') && recorded.has(deliveryStepKey(p))));
}

/** The trace, in order, from whatever was read. */
export function assembleTrace(reads: TraceReads): TraceView {
  const fromLines = reads.lines ? hopsFromLines(reads.lines) : { hops: [], owed: [], routedScopes: new Map<string, string | null>() };
  const appByScope = new Map<string, string>();
  for (const h of fromLines.hops) if (h.scopeId && h.app && !appByScope.has(h.scopeId)) appByScope.set(h.scopeId, h.app);
  const hops = [
    ...fromLines.hops,
    ...(reads.lakeEvents ? hopsFromLakeEvents(reads.lakeEvents, (s) => appByScope.get(s) ?? reads.scopeApps?.get(s) ?? null) : []),
    ...(reads.brokerPoints ? hopsFromBrokerPoints(brokerPointsBeside(reads.brokerPoints, reads.deliveries ?? null)) : []),
    ...(reads.deliveries ? hopsFromLakeDeliveries(reads.deliveries) : []),
  ].sort((a, b) => Date.parse(a.at) - Date.parse(b.at) || KIND_RANK[a.kind] - KIND_RANK[b.kind]);
  const awaiting = awaitingOf({
    hops,
    owed: fromLines.owed,
    routedScopes: fromLines.routedScopes,
    lakeRead: reads.sources.lake.state === 'read',
    logsRead: reads.sources.logs.state === 'read',
    brokerPoints: reads.sources.broker.state === 'read' ? reads.brokerPoints : null,
  });
  // Parsed on the way out: the answer is the contract's shape or the read fails, never a near miss.
  return traceView.parse({
    traceId: reads.traceId,
    since: reads.since,
    until: reads.until,
    hops: hops.slice(0, TRACE_HOPS_MAX),
    awaiting,
    sources: reads.sources,
    incomplete: reads.linesIncomplete || hops.length > TRACE_HOPS_MAX,
  });
}

/**
 * D-92 Q3: a trace as a support grant lets an app's developer read it. Only the hops and the awaited
 * hops placed in `scopes`, the granted app's scopes in the granting tenant, are kept: a hop in
 * another of the tenant's apps, or one whose record names no scope, is left out, and nothing says how
 * many were. A source keeps its state, and a source that was read loses its detail, which may count
 * what the whole tenant's read held. An allowlist on the answer, so whatever a source read, the
 * developer is shown the app's own hops and nothing else.
 */
export function narrowTraceToScopes(view: TraceView, scopes: ReadonlySet<string>): TraceView {
  const inside = (h: { scopeId: string | null }) => h.scopeId !== null && scopes.has(h.scopeId);
  const quiet = (s: TraceSource): TraceSource => (s.state === 'read' ? { ...s, detail: null } : s);
  return traceView.parse({
    ...view,
    hops: view.hops.filter(inside),
    awaiting: view.awaiting.filter(inside),
    sources: {
      logs: quiet(view.sources.logs),
      lake: quiet(view.sources.lake),
      broker: quiet(view.sources.broker),
      ...(view.sources.deliveries ? { deliveries: quiet(view.sources.deliveries) } : {}),
    },
  });
}

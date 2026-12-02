import type { TraceView } from './api';
import { mockRequestById } from './mock-requests';

/**
 * The trace panel's preview (#3628): the trace a mock request ran under, told as the plane's read
 * would tell it — the router, the app's operation and its calls, a call into another app, the
 * events the lake holds, and the broker handing a mail off and delivering it. Preview-only.
 *
 * Shapes, chosen by the trace id's last hex digit, so each state of every source can be seen (open
 * `?trace=<31 hex><digit>&traceAt=<epoch ms>` to pick one):
 *
 * - `0 4 8 c`: every hop has arrived, from all three sources.
 * - `1 5 9 d`: still arriving: an event the lake has not received yet, a mail the broker is retrying.
 * - `3 7 b f`: a platform with no lake engine and no broker dataset; only the lines are read.
 * - `2`: older than the lines are kept: the lines and the lake say `expired`, and nothing is listed.
 * - `6`: the lake's read failed, and the broker's dataset setting was refused, with its reason.
 * - `a`: a team member who may not read the lake's events.
 * - `e`: a window that opens before the lines' retention, so its first hops may be gone.
 */

const invocationByTrace = new Map<string, string>();

/** A stable trace id for a mock request: 32 hex, from its invocation id. */
export function mockTraceIdFor(invocationId: string): string {
  let h = [0x811c9dc5, 0x01000193, 0x9e3779b9, 0x85ebca6b];
  for (let i = 0; i < invocationId.length; i++) {
    const c = invocationId.charCodeAt(i);
    h = h.map((x, k) => Math.imul(x ^ (c + k), 0x01000193) >>> 0);
  }
  const id = h.map((x) => x.toString(16).padStart(8, '0')).join('');
  invocationByTrace.set(id, invocationId);
  return id;
}

export function mockTrace(traceId: string, atMs: number): TraceView {
  const invocationId = invocationByTrace.get(traceId) ?? '01JBX0000000000000000REQ01';
  const record = mockRequestById(invocationId);
  const app = record?.vertical ?? 'ticket0';
  const scopeId = record?.scopeId ?? '01J2Q8Z3V9K4W7X2M5N6P7APP1';
  const operation = record?.operation ?? 'ticket0/reply';
  const end = record?.timestamp ?? atMs;
  const t0 = end - (record?.durationMs ?? 182) - 9;
  const n = parseInt(traceId.slice(-1), 16);
  const bare = n % 4 === 3;
  const pending = n % 4 === 1;
  const iso = (ms: number) => new Date(ms).toISOString();
  const peerScope = '01J2Q8Z3V9K4W7X2M5N6P7NOTE';
  const peerCall = '01JBX0000000000000000PEER1';
  const base = { status: null, durationMs: null, invocationId: null, parentInvocationId: null, outcome: null };
  const hops: TraceView['hops'] = [
    { ...base, kind: 'request', at: iso(t0), app, scopeId, name: `help.${app}.example`, result: 'ok', outcome: '201', status: 201, durationMs: 196 },
    { ...base, kind: 'operation', at: iso(t0 + 9), app, scopeId, name: operation, result: 'ok', outcome: '201', status: 201, durationMs: 182, invocationId },
    { ...base, kind: 'store', at: iso(t0 + 9), app, scopeId, name: 'ATTACHMENTS.put', result: 'ok', outcome: 'ok', durationMs: 14, invocationId },
    { ...base, kind: 'outbound', at: iso(t0 + 61), app, scopeId, name: 'POST peer.substrat.internal/notes/add', result: 'ok', outcome: '200', status: 200, durationMs: 48, invocationId },
    { ...base, kind: 'peer', at: iso(t0 + 66), app: 'notes', scopeId: peerScope, name: 'notes/add', result: 'ok', outcome: '200', status: 200, durationMs: 38, invocationId: peerCall, parentInvocationId: invocationId },
    { ...base, kind: 'event', at: iso(t0 + 150), app, scopeId, name: 'ticket0.reply-added', result: 'ok', outcome: 'ticket', invocationId, eventId: '01JBX0000000000000000EVT01', causedBy: null },
    ...(pending ? [] : [{ ...base, kind: 'event' as const, at: iso(t0 + 152), app, scopeId, name: 'ticket0.ticket-answered', result: 'ok' as const, outcome: 'ticket', invocationId, eventId: '01JBX0000000000000000EVT02', causedBy: null }]),
    // A consumer in another of the team's apps, reached in the lake through `caused_by`.
    ...(pending ? [] : [{ ...base, kind: 'event' as const, at: iso(t0 + 2_400), app: 'notes', scopeId: peerScope, name: 'notes.reply-noted', result: 'ok' as const, outcome: 'note', invocationId: '01JBX0000000000000000CONS1', eventId: '01JBX0000000000000000EVT03', causedBy: '01JBX0000000000000000EVT01' }]),
    { ...base, kind: 'handoff', at: iso(t0 + 205), app, scopeId, name: '1 intent to the broker', result: 'ok', outcome: 'acked', durationMs: 6 },
    { ...base, kind: 'handoff', at: iso(t0 + 211), app, scopeId, name: 'broker received', result: 'ok', outcome: 'stored', durationMs: 2 },
    { ...base, kind: 'delivery', at: iso(t0 + 1_240), app, scopeId, name: 'mail', result: 'warn', outcome: 'scheduled', durationMs: 412 },
    ...(pending ? [] : [{ ...base, kind: 'delivery' as const, at: iso(t0 + 31_500), app, scopeId, name: 'mail', result: 'ok' as const, outcome: 'delivered (attempt 2)', durationMs: 236 }]),
  ];
  const read = { state: 'read' as const, detail: null };
  const window = { traceId, since: iso(atMs - 5 * 60_000), until: iso(atMs + 60 * 60_000) };
  const lines = hops.filter((h) => h.kind !== 'event' && h.kind !== 'handoff' && h.kind !== 'delivery');
  const notConfigured = {
    lake: { state: 'not-configured' as const, detail: 'the lake is not queryable on this control plane' },
    broker: { state: 'not-configured' as const, detail: 'the delivery broker\'s points are not read by this control plane' },
  };
  if (bare) return { ...window, hops: lines, awaiting: [], sources: { logs: read, ...notConfigured }, incomplete: false };
  if (n === 2) {
    return {
      ...window,
      hops: [],
      awaiting: [],
      sources: {
        logs: { state: 'expired', detail: 'Workers Logs keep lines for 7 days, and this trace is older' },
        lake: { state: 'expired', detail: 'the lake keeps the events, but finds them through the invocations the log lines name, and those lines are gone' },
        broker: notConfigured.broker,
      },
      incomplete: false,
    };
  }
  if (n === 6) {
    return {
      ...window,
      hops: lines,
      awaiting: [],
      sources: {
        logs: read,
        lake: { state: 'failed', detail: 'the lake query timed out' },
        broker: { state: 'not-configured', detail: 'the delivery broker\'s dataset setting is refused on this control plane: the dataset is already written by the router' },
      },
      incomplete: false,
    };
  }
  if (n === 10) {
    return {
      ...window,
      hops: hops.filter((h) => h.kind !== 'event'),
      awaiting: [],
      sources: { logs: read, lake: { state: 'not-permitted', detail: 'the lake\'s events were not asked for, or this credential may not read them' }, broker: read },
      incomplete: false,
    };
  }
  if (n === 14) {
    // The plane opens the window a little before the request; here that reaches past the lines' retention.
    return { ...window, since: iso(Date.now() - 7 * 86_400_000 - 60_000), hops: hops.filter((h) => h.kind !== 'request'), awaiting: [], sources: { logs: read, lake: read, broker: read }, incomplete: true };
  }
  return {
    ...window,
    hops,
    awaiting: pending
      ? [
          { kind: 'event', app, scopeId, invocationId, expected: 2, received: 1, reason: 'The lake has received 1 of the 2 events this call emitted. Events reach it minutes after they commit.' },
          { kind: 'delivery', app, scopeId, invocationId: null, expected: 1, received: 0, reason: 'The broker has finished with 0 of the 1 message handed to it: the rest are waiting or being retried.' },
        ]
      : [],
    sources: { logs: read, lake: read, broker: read },
    incomplete: false,
  };
}

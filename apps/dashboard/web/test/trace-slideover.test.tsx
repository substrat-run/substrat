import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { TraceSlideOver } from '../src/views/TraceSlideOver';
import { RequestSlideOver } from '../src/views/RequestSlideOver';
import { api, type InvocationEvents, type TraceView } from '../src/lib/api';
import { traceInUrl } from '../src/lib/request-url';
import { recordFromLogs } from '../src/lib/request-detail';
import { sourceLine, traceCoverage, traceLayout } from '../src/lib/trace';

/**
 * #3628: a request's trace, followed through every hop it has — opened from the request panel,
 * every source said, and a hop not received yet listed rather than drawn as nothing.
 */
const TRACE = '4bf92f3577b34da6a3ce929d0e0e4736';
const T0 = Date.parse('2026-11-30T09:00:00.000Z');
const iso = (ms: number) => new Date(T0 + ms).toISOString();
const hop = (over: Partial<TraceView['hops'][number]>): TraceView['hops'][number] => ({
  kind: 'operation', at: iso(0), app: 'ticket0', scopeId: 'APP1', name: null, result: 'ok', outcome: null, status: null,
  durationMs: null, invocationId: null, parentInvocationId: null, ...over,
});
const read = { state: 'read' as const, detail: null };
const VIEW: TraceView = {
  traceId: TRACE,
  since: iso(-300_000),
  until: iso(3_600_000),
  hops: [
    hop({ kind: 'request', name: 'help.example.test', outcome: '201', durationMs: 200 }),
    hop({ kind: 'operation', at: iso(10), name: 'ticket0/reply', outcome: '201', durationMs: 180, invocationId: 'CALL1' }),
    hop({ kind: 'event', at: iso(150), name: 'ticket0.reply-added', invocationId: 'CALL1' }),
    hop({ kind: 'delivery', at: iso(30_000), name: 'mail', result: 'warn', outcome: 'scheduled', durationMs: 400 }),
  ],
  awaiting: [{ kind: 'delivery', app: 'ticket0', scopeId: 'APP1', invocationId: null, expected: 1, received: 0, reason: 'The broker has finished with 0 of the 1 message handed to it.' }],
  sources: { logs: read, lake: { state: 'not-permitted', detail: null }, broker: read },
  incomplete: false,
};

describe('TraceSlideOver', () => {
  let container: HTMLDivElement, root: Root;
  beforeEach(() => {
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    container = document.createElement('div');
    document.body.append(container);
    root = createRoot(container);
  });
  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    window.history.replaceState(null, '', '/');
    vi.restoreAllMocks();
  });

  it('lists the hops in order, says each source, and lists what has not arrived', async () => {
    const read = vi.spyOn(api, 'trace').mockResolvedValue(VIEW);
    await act(async () => root.render(<TraceSlideOver teamId="team-a" traceId={TRACE} atMs={T0} onClose={vi.fn()} teamApps={['APP1']} />));
    await act(async () => new Promise((r) => setTimeout(r, 0)));
    expect(read).toHaveBeenCalledWith('team-a', TRACE, T0);
    const text = container.textContent ?? '';
    const order = ['help.example.test', 'ticket0/reply', 'ticket0.reply-added', 'mail'].map((n) => text.indexOf(n));
    expect(order.every((i, k) => i >= 0 && (k === 0 || i > order[k - 1]!))).toBe(true);
    expect(text).toContain('Not received yet');
    expect(text).toContain('0 of 1');
    expect(text).toContain('reading the team’s lake events needs the owner or admin role');
    // The app's own call opens as its request, in its app.
    const link = [...container.querySelectorAll('a')].find((a) => a.textContent === 'ticket0/reply')!;
    act(() => link.click());
    expect(new URLSearchParams(window.location.search).get('req')).toBe('CALL1');
    expect(new URLSearchParams(window.location.search).get('reqScope')).toBe('APP1');
  });

  it('says an expired trace cannot be followed, and what each unread source leaves off, rather than "no hop"', async () => {
    vi.spyOn(api, 'trace').mockResolvedValue({
      ...VIEW,
      hops: [],
      awaiting: [],
      sources: {
        logs: { state: 'expired', detail: null },
        lake: { state: 'expired', detail: null },
        broker: { state: 'not-configured', detail: 'the delivery broker\'s dataset setting is refused on this control plane: the dataset is already written by the router' },
      },
    });
    await act(async () => root.render(<TraceSlideOver teamId="team-a" traceId={TRACE} atMs={T0} onClose={vi.fn()} />));
    await act(async () => new Promise((r) => setTimeout(r, 0)));
    const text = container.textContent ?? '';
    expect(text).toContain('older than the 7 days request and app lines are kept, so its hops can no longer be followed');
    expect(text).not.toContain('No hop of this trace was found');
    expect(text).toContain('No source could be read');
    expect([...container.querySelectorAll('[data-source]')].map((e) => [e.getAttribute('data-source'), e.getAttribute('data-state')])).toEqual([
      ['logs', 'unread'], ['lake', 'unread'], ['broker', 'unread'],
    ]);
    expect(text).toContain('Not on the list: the broker’s hand-offs and deliveries.');
    expect(text).toContain('The delivery broker\'s dataset setting is refused on this control plane: the dataset is already written by the router.');
  });

  it('lists the lake’s delivery events as a source only when the plane answered for them', async () => {
    vi.spyOn(api, 'trace').mockResolvedValue({ ...VIEW, sources: { ...VIEW.sources, deliveries: read } });
    await act(async () => root.render(<TraceSlideOver teamId="team-a" traceId={TRACE} atMs={T0} onClose={vi.fn()} />));
    await act(async () => new Promise((r) => setTimeout(r, 0)));
    expect([...container.querySelectorAll('[data-source]')].map((e) => [e.getAttribute('data-source'), e.getAttribute('data-state')])).toEqual([
      ['logs', 'read'], ['lake', 'unread'], ['broker', 'read'], ['deliveries', 'read'],
    ]);
    expect(container.textContent).toContain('mail');
  });

  it('offers "Follow its trace" on a request whose line carries a trace id', async () => {
    const END = Date.now();
    vi.spyOn(api, 'appTenantLogs').mockResolvedValue([{
      timestamp: END, level: 'log', message: null, service: 'acme', outcome: 'ok', trigger: null, invocation: 'fetch', entrypoint: null, requestId: null,
      invocationId: 'CALL1', cpuTimeMs: null, wallTimeMs: null,
      raw: { timestamp: END, source: { substrat: 'invocation', invocationId: 'CALL1', status: 200, durationMs: 50, entities: [], eventTypes: [], traceId: TRACE } },
    }]);
    vi.spyOn(api, 'appInvocationEvents').mockResolvedValue({ events: [], truncated: false } as InvocationEvents);
    await act(async () => root.render(<RequestSlideOver teamId="team-a" scopeId="APP1" invocationId="CALL1" atMs={END} onClose={vi.fn()} />));
    await act(async () => new Promise((r) => setTimeout(r, 0)));
    const button = [...container.querySelectorAll('wa-button, button')].find((b) => b.textContent?.includes('Follow its trace')) as HTMLElement;
    expect(button).toBeTruthy();
    act(() => button.click());
    expect(traceInUrl(window.location.search)).toEqual({ traceId: TRACE, atMs: END });
  });

  it('says a request whose line carries no trace id is not traced', async () => {
    const END = Date.now();
    vi.spyOn(api, 'appTenantLogs').mockResolvedValue([{
      timestamp: END, level: 'log', message: null, service: 'acme', outcome: 'ok', trigger: null, invocation: 'fetch', entrypoint: null, requestId: null,
      invocationId: 'CALL1', cpuTimeMs: null, wallTimeMs: null,
      raw: { timestamp: END, source: { substrat: 'invocation', invocationId: 'CALL1', status: 200, durationMs: 50, entities: [], eventTypes: [] } },
    }]);
    vi.spyOn(api, 'appInvocationEvents').mockResolvedValue({ events: [], truncated: false } as InvocationEvents);
    await act(async () => root.render(<RequestSlideOver teamId="team-a" scopeId="APP1" invocationId="CALL1" atMs={END} onClose={vi.fn()} />));
    await act(async () => new Promise((r) => setTimeout(r, 0)));
    expect(container.querySelector('[data-testid="no-trace"]')?.textContent).toBe('Not traced');
    expect(container.textContent).not.toContain('Follow its trace');
  });
});

describe('trace helpers', () => {
  it('reads a trace id off a line and an address only as 32 hex', () => {
    const line = (traceId: unknown) => ({ timestamp: 1, level: null, message: null, raw: { timestamp: 1, source: { substrat: 'invocation', invocationId: 'C', traceId } } });
    expect(recordFromLogs([line(TRACE)])?.traceId).toBe(TRACE);
    expect(recordFromLogs([line('0'.repeat(32))])?.traceId).toBeNull();
    expect(traceInUrl(`?trace=${TRACE.toUpperCase()}&traceAt=1`)).toBeNull();
  });

  it('places a minutes-late delivery on the axis without letting a short hop vanish', () => {
    const { rows, spanMs, apps } = traceLayout(VIEW);
    expect(spanMs).toBe(30_400);
    expect(apps).toEqual(['ticket0']);
    expect(rows.map((r) => r.offsetMs)).toEqual([0, 10, 150, 30_000]);
    expect(Math.min(...rows.map((r) => r.widthPct))).toBeGreaterThan(0);
    expect(rows[3]!.leftPct + rows[3]!.widthPct).toBeLessThanOrEqual(100);
  });

  it("puts an event the lake reached through caused_by under its cause, by the cause's name, and says an expired source", () => {
    const view: TraceView = {
      ...VIEW,
      hops: [
        hop({ kind: 'event', at: iso(150), name: 'ticket0.reply-added', invocationId: 'CALL1', eventId: 'E1', causedBy: null }),
        hop({ kind: 'event', at: iso(2_000), app: 'notes', scopeId: 'NOTE1', name: 'notes.reply-noted', eventId: 'E2', causedBy: 'E1' }),
        hop({ kind: 'event', at: iso(3_000), app: 'notes', scopeId: 'NOTE1', name: 'notes.archived', eventId: 'E3', causedBy: 'GONE' }),
      ],
    };
    const { rows } = traceLayout(view);
    expect(rows.map((r) => [r.depth, r.causedBy])).toEqual([[2, null], [3, 'ticket0.reply-added'], [3, 'an event outside this trace']]);
    expect(sourceLine('logs', { state: 'expired', detail: null })).toMatchObject({ tone: 'quiet', text: expect.stringContaining('7 days') });
  });

  it('says which sources were read, what the rest leave off the list, and why a list may be partial', () => {
    const NOW = T0 + 60_000;
    const mixed = traceCoverage(VIEW, NOW);
    expect(mixed.summary).toBe('Read from 2 of 3 sources: the events are not on this list.');
    expect(mixed.sources.map((s) => [s.key, s.read])).toEqual([['logs', true], ['lake', false], ['broker', true]]);
    expect(mixed.incompleteText).toBeNull();
    expect(traceCoverage({ ...VIEW, hops: [] }, NOW).emptyText).toBe(
      'No hop of this trace was found between 2026-11-30 08:55:00 and 2026-11-30 10:00:00 UTC in request and app lines and broker deliveries. The events could not be looked for.',
    );
    // A not-configured source carries the plane's reason as a sentence; a failure's is in its text.
    const refused = traceCoverage({ ...VIEW, sources: { ...VIEW.sources, broker: { state: 'not-configured', detail: 'the dataset is already written by the router' }, lake: { state: 'failed', detail: 'timed out' } } }, NOW);
    expect(refused.sources.map((s) => [s.text, s.detail])).toEqual([
      ['read', null],
      ['could not be read (timed out)', null],
      ['not recorded on this platform yet', 'The dataset is already written by the router.'],
    ]);
    // A window opening past the lines' retention says its first hops may be gone, over the generic cut.
    const old = traceCoverage({ ...VIEW, incomplete: true }, Date.parse(VIEW.since) + 7 * 86_400_000 + 1);
    expect(old.incompleteText).toContain('older than the 7 days request and app lines are kept');
    expect(traceCoverage({ ...VIEW, incomplete: true }, NOW).incompleteText).toContain('than one read takes; the list is its first part');
  });

  it('says the lake’s delivery events apart: listed only when present, an empty read unlike an unread one', () => {
    const NOW = T0 + 60_000;
    const line = (view: TraceView) => traceCoverage(view, NOW).sources.find((s) => s.key === 'deliveries');
    const noDelivery = VIEW.hops.filter((h) => h.kind !== 'delivery');
    // An answer from before the source: nothing listed for it, the panel as it was.
    expect(traceCoverage(VIEW, NOW).sources.map((s) => s.key)).toEqual(['logs', 'lake', 'broker']);
    // Read, with a delivery hop on the list: read, and nothing claimed about what it found.
    expect(line({ ...VIEW, sources: { ...VIEW.sources, deliveries: read } })).toMatchObject({ read: true, text: 'read' });
    // Read, and no delivery hop at all: it found none, which is said not to prove arrival.
    expect(line({ ...VIEW, hops: noDelivery, sources: { ...VIEW.sources, deliveries: read } })).toMatchObject({
      read: true,
      text: expect.stringContaining('no retry, dead letter or pause recorded'),
    });
    expect(line({ ...VIEW, hops: noDelivery, sources: { ...VIEW.sources, deliveries: read } })!.text).toContain('no evidence that its messages arrived');
    // A cut list may have dropped a delivery hop past the cut, so it claims nothing either.
    expect(line({ ...VIEW, hops: noDelivery, incomplete: true, sources: { ...VIEW.sources, deliveries: read } })).toMatchObject({ read: true, text: 'read' });
    // Not read: what the list lacks, never the empty-read sentence.
    for (const [state, text] of [['failed', 'could not be read (the lake timed out)'], ['not-configured', 'not recorded on this platform yet']] as const) {
      const unread = line({ ...VIEW, hops: noDelivery, sources: { ...VIEW.sources, deliveries: { state, detail: state === 'failed' ? 'the lake timed out' : null } } })!;
      expect(unread).toMatchObject({ read: false, text, gives: 'the broker’s retries, dead letters and pauses kept in the lake' });
    }
    const all = { ...VIEW, sources: { logs: read, lake: read, broker: read, deliveries: read } };
    expect(traceCoverage(all, NOW).summary).toBe('Read from all four sources.');
  });
});

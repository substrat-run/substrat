import { afterEach, describe, expect, it, vi } from 'vitest';
import { createCfObservabilityReader } from '../src/cf-observability.js';
import { readFieldCoverage } from '../src/field-coverage-read.js';
import { wireCutoverTally } from '../src/wire-down-channel.js';

// The real read, watched: what the field-coverage read hands its tally.
vi.mock('../src/field-coverage-read.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/field-coverage-read.js')>();
  return { ...actual, readFieldCoverage: vi.fn(actual.readFieldCoverage) };
});

/**
 * RFC wire-signing §8: the platform entry writes one `{ substrat: 'wire' }` line per request it
 * judged, with the refusal's reason on it, sharing the request's id. It is the platform's counter,
 * so no reader may return it: not the tenant-grain view, not the service-grain view a confined
 * principal reads for its own services, not the request list. Every `events` query the faked
 * Cloudflare answers here carries one beside the lines the reader is for.
 */

/** Only the wire line carries this outcome, so finding it anywhere in an answer means the line leaked. */
const LEAKED = 'legacy-accepted';

const wireLine = (requestId: string) => ({
  timestamp: 1003,
  source: {
    substrat: 'wire',
    state: 'dual',
    issuer: 'router',
    kind: 'route',
    outcome: LEAKED,
    reason: 'signature',
    fault: null,
    legacy: 'valid',
    tenantId: '01TENANT',
    scopeId: '01SCOPE',
    versionId: null,
  },
  $metadata: { id: `01WIRE${requestId}`, requestId, service: 'acme-widgets' },
});

const invocation = {
  timestamp: 1000,
  source: {
    substrat: 'invocation',
    tenantId: '01TENANT',
    scopeId: '01SCOPE',
    vertical: 'acme/widgets',
    method: 'POST',
    path: '/api/orders',
    status: 200,
    threw: false,
    durationMs: 42,
    level: 'info',
    invocationId: '01JZ0000000000000000INV001',
  },
  $metadata: { id: '01EV', requestId: 'req-01EV', service: 'acme-widgets' },
};

const ownLine = {
  timestamp: 1001,
  source: { level: 'error', message: 'the vertical’s own line' },
  $metadata: { id: '01OWN', requestId: 'req-01EV', level: 'error', message: 'the vertical’s own line', service: 'acme-widgets' },
};

/** The request's other error lines, older than its stamped line: more than its share of a page holds. */
const chatter = Array.from({ length: 25 }, (_, i) => ({
  timestamp: 900 - i,
  source: { level: 'error', message: `error ${i}` },
  $metadata: { id: `01CHAT${i}`, requestId: 'req-01EV', level: 'error', message: `the vertical’s error ${i}`, service: 'acme-widgets' },
}));

/**
 * Cloudflare as it answers: newest first and at most `limit` lines. A query for one request id is
 * answered with every line of that request; every other `events` query with the wire line, the
 * stamped line and one line of the vertical's own.
 */
function fakedCloudflare() {
  vi.stubGlobal(
    'fetch',
    vi.fn(async (_url: string, init: { body: string }) => {
      const body = JSON.parse(init.body) as { view?: string; limit: number; parameters?: { filters?: Array<{ key: string }> } };
      const perRequest = body.parameters?.filters?.some((f) => f.key === '$metadata.requestId');
      const events = (perRequest ? [wireLine('req-01EV'), invocation, ...chatter] : [wireLine('req-01EV'), invocation, ownLine])
        .sort((a, b) => b.timestamp - a.timestamp)
        .slice(0, body.limit);
      const result = body.view === 'events' ? { events: { events } } : { calculations: [] };
      return new Response(JSON.stringify({ success: true, result }), { status: 200 });
    }),
  );
  return createCfObservabilityReader({ accountId: 'acct', apiToken: 't', routerDataset: 'substrat_router_test' });
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.mocked(readFieldCoverage).mockClear();
});

describe('no reader returns the platform’s wire line', () => {
  const lines: Array<[string, (reader: ReturnType<typeof fakedCloudflare>) => Promise<unknown[]>]> = [
    ['the fleet view', async (r) => (await r.recentLogs({ hours: 24, limit: 50 })).events],
    ['the service-grain view of one service', async (r) => (await r.recentLogs({ services: ['acme-widgets'], hours: 24, limit: 50 })).events],
    ['the service-grain view of several', async (r) => (await r.recentLogs({ services: ['acme-widgets', 'acme-widgets-v2'], hours: 24, limit: 50 })).events],
    ['the tenant view', async (r) => (await r.tenantLogs!({ tenantId: '01TENANT', hours: 24, limit: 50 })).events],
    ['the tenant view of one invocation', async (r) => (await r.tenantLogs!({ tenantId: '01TENANT', invocationId: '01JZ0000000000000000INV001', hours: 24, limit: 50 })).events],
    ['the tenant request list', (r) => r.tenantRequests!({ tenantId: '01TENANT', services: ['acme-widgets'], from: 0, to: 2000, limit: 50 })],
  ];

  it.each(lines)('%s: the lines it is for, and not the wire line', async (_, read) => {
    const answer = await read(fakedCloudflare());
    expect(answer.length).toBeGreaterThan(0);
    expect(JSON.stringify(answer)).not.toContain(LEAKED);
    expect(JSON.stringify(answer)).not.toContain('"wire"');
  });

  // The level filter alone would drop the wire line here (it has no level), so this holds what the
  // line would cost before it: the slot it takes in the request's share of the page.
  it('the tenant view’s error read: every error line the page holds, and none of the wire line', async () => {
    const { events: answer } = await fakedCloudflare().tenantLogs!({ tenantId: '01TENANT', level: 'error', hours: 24, limit: 50 });
    // The line phase one found, then the request's own errors that fit beside its stamped line in
    // its 20-line share: 19 of them, as if the wire line had never been written.
    expect(answer.map((e) => e.message)).toEqual(['the vertical’s own line', ...chatter.slice(0, 19).map((l) => l.$metadata.message)]);
    expect(JSON.stringify(answer)).not.toContain(LEAKED);
  });

  // The tally admits only a stamped line, so its report could not show the wire line either way:
  // what is held here is that the tally is never handed one.
  it('the field-coverage read hands the tally it counts with none of it', async () => {
    const report = await fakedCloudflare().fieldCoverage!({
      tenantId: '01TENANT',
      vertical: 'acme/widgets',
      scopeId: '01SCOPE',
      services: ['acme-widgets'],
      hours: 24,
    });
    expect(JSON.stringify(report)).not.toContain(LEAKED);
    const [reports, routerLines] = vi.mocked(readFieldCoverage).mock.calls[0]!;
    // Its twin: the lines it was handed are the reads' own, the stamped line among them.
    expect(JSON.stringify([...reports])).toContain('01JZ0000000000000000INV001');
    expect(JSON.stringify([...reports, ...routerLines])).not.toContain(LEAKED);
  });
});

/**
 * The line is left out after the backend has spent its `limit` on it, so the readers ask again
 * for what it took. This Cloudflare answers as the real one does: newest first, at most `limit`
 * lines, from the window asked for.
 */
describe('a page is as full as it would be without the wire line', () => {
  type Line = { timestamp: number; source: Record<string, unknown>; $metadata: Record<string, unknown> };
  type Query = { view?: string; limit: number; timeframe: { from: number; to: number }; parameters?: { filters?: Array<{ key: string; value: unknown }> } };

  function backend(linesFor: (query: Query) => Line[]) {
    const queries: Query[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (_url: string, init: { body: string }) => {
        const query = JSON.parse(init.body) as Query;
        queries.push(query);
        const service = query.parameters?.filters?.find((f) => f.key === '$metadata.service')?.value;
        const events = linesFor(query)
          .filter((l) => service === undefined || l.$metadata['service'] === service)
          .filter((l) => l.timestamp >= query.timeframe.from && l.timestamp <= query.timeframe.to)
          .sort((a, b) => b.timestamp - a.timestamp)
          .slice(0, query.limit);
        const result = query.view === 'events' ? { events: { events } } : { calculations: [] };
        return new Response(JSON.stringify({ success: true, result }), { status: 200 });
      }),
    );
    return { reader: createCfObservabilityReader({ accountId: 'acct', apiToken: 't' }), queries };
  }

  const line = (timestamp: number, requestId: string, i: number): Line => ({
    timestamp,
    source: { message: `line ${i}` },
    $metadata: { id: `01LINE${requestId}${i}`, requestId, message: `the vertical’s line ${i}`, service: 'acme-widgets' },
  });
  const stamped = (timestamp: number, requestId: string): Line => ({
    ...invocation,
    timestamp,
    source: { ...invocation.source, invocationId: `01JZ00000000000000${requestId.slice(-8)}` },
    $metadata: { ...invocation.$metadata, id: `01STAMP${requestId}`, requestId },
  });
  const wire = (timestamp: number, requestId: string): Line => ({ ...wireLine(requestId), timestamp });
  const asks = (query: Query, key: string) => query.parameters?.filters?.find((f) => f.key === key)?.value;

  describe('the tenant view, one query per request id', () => {
    /** A chatty request: its stamped line first, then 30 lines of its own, then the wire line, newest. */
    const now = Date.now();
    const chatty = (wires: number): Line[] => [
      stamped(now - 100_000, 'req-chatty'),
      ...Array.from({ length: 30 }, (_, i) => line(now - 50_000 + i * 100, 'req-chatty', i)),
      ...Array.from({ length: wires }, (_, w) => wire(now - 1_000 - w, 'req-chatty')),
    ];
    const readAll = (wires: number) => {
      const { reader } = backend((query) =>
        asks(query, '$metadata.requestId') === 'req-chatty' ? chatty(wires)
        : asks(query, 'substrat') === 'invocation' ? [stamped(now - 100_000, 'req-chatty')]
        : [],
      );
      return reader.tenantLogs!({ tenantId: '01TENANT', hours: 24, limit: 100 });
    };
    const read = async (withWire: boolean) => (await readAll(withWire ? 1 : 0)).events;

    it('shows a request its whole line budget, the wire line’s slot given back', async () => {
      const answer = await read(true);
      // The stamped line, and the 20 newest of the request's own: the per-request budget.
      const own = answer.filter((e) => (e.message ?? '').startsWith('the vertical’s line'));
      expect(own.map((e) => e.message)).toEqual(Array.from({ length: 20 }, (_, i) => `the vertical’s line ${29 - i}`));
      expect(answer).toHaveLength(21);
      expect(JSON.stringify(answer)).not.toContain(LEAKED);
    });

    it('its twin: a request with no wire line shows exactly the same page, and not a line more', async () => {
      expect(await read(false)).toEqual(await read(true));
    });

    // #2521: the slot over-fetched gives ONE filtered line back. A full page that lost more than
    // that is short of its share, and says so, as the service grain's does.
    it('a request page the filter took more than the over-fetched slot from says it may be incomplete', async () => {
      const short = await readAll(2);
      expect(short.incomplete).toBe(true);
      // 19 of its own lines fit, one fewer than the budget: the page is short, not the window.
      expect(short.events.filter((e) => (e.message ?? '').startsWith('the vertical’s line'))).toHaveLength(19);
      expect(JSON.stringify(short.events)).not.toContain(LEAKED);
    });

    it('its twins: one wire line, or none, is a complete page', async () => {
      expect((await readAll(1)).incomplete).toBe(false);
      expect((await readAll(0)).incomplete).toBe(false);
    });

    it('another tenant’s request earns nothing: its filtered line is not this tenant’s to report', async () => {
      const { reader } = backend((query) =>
        asks(query, '$metadata.requestId') === 'req-theirs'
          // Theirs: no stamped line of this tenant on it, and a page the filter took two lines from.
          ? [...Array.from({ length: 19 }, (_, i) => line(now - 50_000 + i * 100, 'req-theirs', i)), wire(now - 1, 'req-theirs'), wire(now - 2, 'req-theirs')]
          : asks(query, '$metadata.level') === 'error' ? [line(now - 50_000, 'req-theirs', 0)]
          : [],
      );
      const answer = await reader.tenantLogs!({ tenantId: '01TENANT', level: 'error', hours: 24, limit: 100 });
      expect(answer).toEqual({ events: [], incomplete: false });
    });
  });

  // The pages of the tenant's own lines: a backend whose filter kept a wire line in one (the page is
  // full when it returns, and the line is taken out after).
  describe('the tenant view, its first page', () => {
    const now = Date.now();
    const readFirst = (page: Line[], limit: number) => {
      const { reader } = backend((query) =>
        asks(query, 'substrat') === 'invocation' || asks(query, 'substrat') === 'log' ? page : [],
      );
      return reader.tenantLogs!({ tenantId: '01TENANT', hours: 24, limit });
    };

    it('says so when a full page lost a line to the filter, and not when nothing was taken', async () => {
      // `limit: 1` reads 2 lines of the stamped query and of the `ctx.log` query: a full page.
      const full = await readFirst([stamped(now - 2_000, 'req-a'), wire(now - 1_000, 'req-a')], 1);
      expect(full.incomplete).toBe(true);
      expect(JSON.stringify(full.events)).not.toContain(LEAKED);
      const whole = await readFirst([stamped(now - 2_000, 'req-a'), stamped(now - 1_000, 'req-b')], 1);
      expect(whole.incomplete).toBe(false);
    });

    it('a page the backend did not fill is complete, whatever the filter took', async () => {
      const room = await readFirst([stamped(now - 2_000, 'req-a'), wire(now - 1_000, 'req-a')], 50);
      expect(room.incomplete).toBe(false);
    });
  });

  describe('the service-grain view, filled from the window before', () => {
    const now = Date.now();
    /** Three lines a request, as `dual` writes them: its own, its stamp and the wire line, 300 requests. */
    const busy = (): Line[] =>
      Array.from({ length: 300 }, (_, r) => {
        const at = now - 10_000_000 + r * 10_000;
        return [line(at, `req-${r}`, r), stamped(at + 1, `req-${r}`), wire(at + 2, `req-${r}`)];
      }).flat();

    it.each([
      ['the fleet view', undefined],
      ['one service', ['acme-widgets']],
    ] as const)('%s: a full page comes back full, newest first, and none of it the wire line', async (_, services) => {
      const lines = busy();
      const { reader, queries } = backend(() => lines);
      const { events: answer, incomplete } = await reader.recentLogs({ services: services ? [...services] : undefined, hours: 24, limit: 100 });
      const expected = lines
        .filter((l) => l.source['substrat'] !== 'wire')
        .sort((a, b) => b.timestamp - a.timestamp)
        .slice(0, 100)
        .map((l) => l.timestamp);
      expect(answer.map((e) => e.timestamp)).toEqual(expected);
      expect(incomplete).toBe(false);
      expect(JSON.stringify(answer)).not.toContain(LEAKED);
      // One page lost a third of itself to the wire line; the second filled it.
      expect(queries).toHaveLength(2);
    });

    describe('with no wire line, as every deployment in legacy-only reads', () => {
      /** One busy service's own lines, each a millisecond apart, none of them a wire line. */
      const plain = (service: string, n: number, offset = 0): Line[] =>
        Array.from({ length: n }, (_, i): Line => ({
          timestamp: now - 1_000_000 + i * 10 + offset,
          source: { message: `line ${i}` },
          $metadata: { id: `01P${service}x${i}`, requestId: `req-${service}-${i}`, service, message: `${service} line ${i}` },
        }));

      it.each([
        ['the fleet view', undefined, 1],
        ['one service', ['acme-widgets'], 1],
        ['20 services, one of them busy', Array.from({ length: 20 }, (_, s) => `acme-widgets-v${s}`), 20],
      ] as const)('%s: a full page costs one query a service, and nothing more', async (_, services, cost) => {
        const busyService = services?.[0] ?? 'acme-widgets';
        const lines = [...plain(busyService, 300), ...(services ?? []).slice(1).flatMap((s, n) => plain(s, 5, n + 1))];
        const { reader, queries } = backend(() => lines);
        const { events, incomplete } = await reader.recentLogs({ services: services ? [...services] : undefined, hours: 24, limit: 100 });
        expect(events.map((e) => e.timestamp)).toEqual(lines.map((l) => l.timestamp).sort((a, b) => b - a).slice(0, 100));
        expect(incomplete).toBe(false);
        expect(queries).toHaveLength(cost);
      });
    });

    it('a window with less than a page in it is answered whole, in one query', async () => {
      const lines = busy().slice(0, 30);
      const { reader, queries } = backend(() => lines);
      const { events, incomplete } = await reader.recentLogs({ services: ['acme-widgets'], hours: 24, limit: 100 });
      expect(events).toHaveLength(20);
      expect(incomplete).toBe(false);
      expect(queries).toHaveLength(1);
    });

    it('a window of nothing but wire lines costs a bounded number of queries, and says it stopped short', async () => {
      const lines = Array.from({ length: 1000 }, (_, r) => wire(now - 10_000_000 + r * 1_000, `req-${r}`));
      const { reader, queries } = backend(() => lines);
      expect(await reader.recentLogs({ services: ['acme-widgets'], hours: 24, limit: 50 })).toEqual({ events: [], incomplete: true });
      expect(queries).toHaveLength(4);
    });

    describe('one service whose newest lines are all wire lines', () => {
      const NINE = Array.from({ length: 9 }, (_, s) => `acme-widgets-v${s}`);
      /** `v0` holds `wires` wire lines, all newer than the 30 real lines each of the other eight holds. */
      const flooded = (wires: number): Line[] => [
        ...Array.from({ length: wires }, (_, r): Line => ({ ...wire(now - 1_000_000 + r, `req-w${r}`), $metadata: { id: `01W${r}`, requestId: `req-w${r}`, service: NINE[0] } })),
        ...NINE.slice(1).flatMap((service, s) =>
          Array.from({ length: 30 }, (_, i): Line => ({
            timestamp: now - 5_000_000 + i * 100 + s,
            source: { message: `line ${i}` },
            $metadata: { id: `01R${s}x${i}`, requestId: `req-${s}-${i}`, service, message: `${service} line ${i}` },
          })),
        ),
      ];
      const newest = (lines: Line[]) =>
        lines.filter((l) => l.source['substrat'] !== 'wire').sort((a, b) => b.timestamp - a.timestamp).slice(0, 100).map((l) => l.timestamp);

      it('never blanks the others: the newest 100 of theirs, and the read says it stopped short', async () => {
        const lines = flooded(600);
        const { reader, queries } = backend(() => lines);
        const { events, incomplete } = await reader.recentLogs({ services: NINE, hours: 24, limit: 100 });
        expect(events.map((e) => e.timestamp)).toEqual(newest(lines));
        // v0 ran out of rounds with lines still behind it: they could have been newer than the answer's last.
        expect(incomplete).toBe(true);
        expect(queries).toHaveLength(NINE.length + 3);
      });

      it('its twin: once v0 is read to its end, the same answer is whole', async () => {
        const lines = flooded(250);
        const { reader, queries } = backend(() => lines);
        const { events, incomplete } = await reader.recentLogs({ services: NINE, hours: 24, limit: 100 });
        expect(events.map((e) => e.timestamp)).toEqual(newest(lines));
        expect(incomplete).toBe(false);
        expect(queries).toHaveLength(NINE.length + 2);
      });
    });

    describe('across many services', () => {
      const SERVICES = Array.from({ length: 20 }, (_, s) => `acme-widgets-v${s}`);
      /** 200 lines a service, interleaved in time across services, the `i`th of service `s` a wire line when `wire(i, s)`. */
      const fleet = (wire: (i: number, s: number) => boolean): Line[] =>
        SERVICES.flatMap((service, s) =>
          Array.from({ length: 200 }, (_, i): Line => {
            const at = now - 10_000_000 + i * 100 + s;
            const own = !wire(i, s);
            return {
              timestamp: at,
              source: own ? { message: `line ${i}` } : wireLine(`req-${s}-${i}`).source,
              $metadata: { id: `01L${s}x${i}`, requestId: `req-${s}-${i}`, service, message: own ? `${service} line ${i}` : undefined },
            };
          }),
        );
      const truth = (lines: Line[]) =>
        lines
          .filter((l) => l.source['substrat'] !== 'wire')
          .sort((a, b) => b.timestamp - a.timestamp)
          .map((l) => l.timestamp);

      it('a page the services’ first queries already fill costs one query a service, and is the true newest page', async () => {
        // In dual: a third of every page is the wire line.
        const lines = fleet((i) => i % 3 === 2);
        const { reader, queries } = backend(() => lines);
        const { events: answer, incomplete } = await reader.recentLogs({ services: SERVICES, hours: 24, limit: 100 });
        expect(answer.map((e) => e.timestamp)).toEqual(truth(lines).slice(0, 100));
        expect(incomplete).toBe(false);
        expect(queries).toHaveLength(SERVICES.length);
      });

      it('fills a short merged page with at most MAX_FILL_QUERIES more queries, and answers a true prefix of the newest page', async () => {
        // Almost every line a wire line, so the first round leaves the merged page short and every
        // service wants more. The 8 read again first (the newest oldest lines, s 19 to 12) reach back
        // to a very old line of their own (i = 1), past the newer ones the 12 left unread still hold
        // (i = 75, 25): an answer that took it would not be the newest page's prefix.
        const lines = fleet((i, s) => (s >= 12 ? i !== 100 && i !== 1 : i % 50 !== 25));
        const { reader, queries } = backend(() => lines);
        const { events: answer, incomplete } = await reader.recentLogs({ services: SERVICES, hours: 24, limit: 100 });
        expect(queries.length).toBe(SERVICES.length + 8);
        // The walks whose oldest lines are newest are read first, so the cap lands as late as it can:
        // at s 11's oldest line, keeping the 24 lines of s 0 to 11 above it and the 8 of s 12 to 19
        // at i = 100. Read oldest first, the cap would land at s 19's and keep 25.
        expect(queries.slice(SERVICES.length).map((q) => q.parameters?.filters?.[0]?.value)).toEqual(SERVICES.slice(12).reverse());
        expect(answer).toHaveLength(32);
        // Whatever was left unread cut the answer short, and the read says so; nothing in it is out of place.
        expect(incomplete).toBe(true);
        expect(answer.map((e) => e.timestamp)).toEqual(truth(lines).slice(0, answer.length));
      });
    });

    it('stops once a page is all one instant, which no earlier window can cut, and says it stopped short', async () => {
      const lines = Array.from({ length: 60 }, (_, r) => (r % 2 ? wire(now - 5_000, `req-${r}`) : line(now - 5_000, `req-${r}`, r)));
      const { reader, queries } = backend(() => lines);
      const { events, incomplete } = await reader.recentLogs({ services: ['acme-widgets'], hours: 24, limit: 50 });
      // 30 of the window's lines are its own and only 25 were reached: the page is short, and says so.
      expect(events).toHaveLength(25);
      expect(incomplete).toBe(true);
      // The second window ends just after that instant and returns the same page; nothing is asked after it.
      expect(queries).toHaveLength(2);
      expect(queries[1]!.timeframe.to).toBe(now - 5_000 + 1);
    });
  });
});

describe('the per-deployment counts (K-58, #3373): the entry’s wire lines by script beside the router’s dispatches to it', () => {
  type Leaf = { key: string; operation: string; value: unknown };
  type Filter = Leaf | { kind: 'group'; filterCombination: string; filters: Filter[] };
  const leaves = (filters: Filter[]): Leaf[] => filters.flatMap((f) => ('kind' in f ? leaves(f.filters) : [f]));

  it('asks for the scripts named alone, trusts only the router’s own lines, and answers a row per script', async () => {
    const bodies: Array<{ parameters: { filters: Filter[]; groupBys: Array<{ value: string }> } }> = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (_url: string, init: { body: string }) => {
        const body = JSON.parse(init.body) as (typeof bodies)[number];
        bodies.push(body);
        const isWire = leaves(body.parameters.filters).some((l) => l.key === 'substrat' && l.value === 'wire');
        const by = body.parameters.groupBys[0]!.value;
        const data = (isWire ? [['acme-a', 7]] : [['acme-a', 7], ['acme-b', 3]]).map(([value, n]) => ({ value: n, groups: [{ key: by, value }] }));
        return new Response(JSON.stringify({ success: true, result: { calculations: [{ series: [{ time: '2026-10-01T00:00:00.000Z', data }] }] } }), { status: 200 });
      }),
    );
    const reader = createCfObservabilityReader({ accountId: 'acct', apiToken: 't' });
    const answer = await reader.wireDeploymentCounts!({ since: '2026-10-01T00:00:00.000Z', until: '2026-10-08T00:00:00.000Z', deploymentRefs: ['acme-a', 'acme-b', 'acme-c'] });
    expect(answer).toEqual({
      since: '2026-10-01T00:00:00.000Z',
      until: '2026-10-08T00:00:00.000Z',
      rows: [
        { deploymentRef: 'acme-a', routed: 7, judged: 7 },
        { deploymentRef: 'acme-b', routed: 3, judged: 0 },
        { deploymentRef: 'acme-c', routed: 0, judged: 0 },
      ],
      sampled: false,
      complete: true,
    });
    expect(bodies).toHaveLength(2);
    const isWire = (b: (typeof bodies)[number]) => leaves(b.parameters.filters).some((l) => l.key === 'substrat' && l.value === 'wire');
    const [wire, router] = [bodies.find(isWire), bodies.find((b) => !isWire(b))];
    // The entry's lines, by the script that wrote them, for the scripts named.
    expect(wire!.parameters.groupBys).toEqual([{ type: 'string', value: '$metadata.service' }]);
    expect(leaves(wire!.parameters.filters).filter((l) => l.key === '$metadata.service').map((l) => l.value)).toEqual(['acme-a', 'acme-b', 'acme-c']);
    // The router's request lines, from its own scripts only, by the deployment they name.
    expect(router!.parameters.groupBys).toEqual([{ type: 'string', value: 'deploymentRef' }]);
    const r = leaves(router!.parameters.filters);
    expect(r.filter((l) => l.key === '$metadata.service').map((l) => l.value)).toEqual(['substrat-router', 'substrat-router-test']);
    expect(r.filter((l) => l.key === 'deploymentRef').map((l) => l.value)).toEqual(['acme-a', 'acme-b', 'acme-c']);
    expect(r).toContainEqual(expect.objectContaining({ key: 'router', value: 'request' }));
  });
});

describe('the cutover counts (RFC wire-signing §8): every line is counted, whatever its null fields', () => {
  /**
   * A week of `wire` lines as two scripts' entries write them: an accepted line carries no reason and no fault,
   * and every line its endpoint class (`kind`), never its path.
   */
  const LINES = [
    ...Array.from({ length: 5 }, () => ({ outcome: 'signed-accepted', reason: null, fault: null, legacy: 'valid', kind: 'route' })),
    ...Array.from({ length: 2 }, () => ({ outcome: 'legacy-accepted', reason: 'missing', fault: null, legacy: 'valid', kind: 'route' })),
    { outcome: 'legacy-accepted', reason: 'missing', fault: null, legacy: 'valid', kind: 'call' },
    ...Array.from({ length: 2 }, () => ({ outcome: 'refused', reason: 'missing', fault: null, legacy: 'absent', kind: 'route' })),
    { outcome: 'refused', reason: 'signature', fault: null, legacy: 'invalid', kind: 'call' },
    { outcome: 'fault', reason: null, fault: 'no-nonce-store', legacy: 'valid', kind: 'call' },
  ].map((line) => ({ '$metadata.service': 'acme-a', versionId: 'v1', ...line }));
  LINES.push(...Array.from({ length: 4 }, () => ({ '$metadata.service': 'acme-b', versionId: 'v2', outcome: 'signed-accepted', reason: null, fault: null, legacy: 'valid', kind: 'route' })));

  // Production read no line of any kind in a week its entries wrote thousands, grouped by all four
  // fields: a group-by over a field that is null on a line leaves the line out. Both behaviours a
  // backend may have are held, so the count does not rest on which one Cloudflare's is.
  it.each([
    ['leaves out a line whose group-by field is null', true],
    ['answers a null field as a group of its own', false],
  ])('a backend that %s: the same tally', async (_, dropsNull) => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async (_url: string, init: { body: string }) => {
        const keys = (JSON.parse(init.body) as { parameters: { groupBys: Array<{ value: string }> } }).parameters.groupBys.map((g) => g.value);
        const groups = new Map<string, { groups: Array<{ key: string; value: string | null }>; value: number }>();
        for (const line of LINES) {
          const values = keys.map((key) => ({ key, value: (line as Record<string, string | null>)[key] ?? null }));
          if (dropsNull && values.some((v) => v.value === null)) continue;
          const id = JSON.stringify(values);
          groups.set(id, { groups: values, value: (groups.get(id)?.value ?? 0) + 1 });
        }
        const series = [{ time: '2026-12-02T00:00:00.000Z', data: [...groups.values()] }];
        return new Response(JSON.stringify({ success: true, result: { calculations: [{ series }] } }), { status: 200 });
      }),
    );
    const counts = await createCfObservabilityReader({ accountId: 'acct', apiToken: 't' }).wireCounts!({
      since: '2026-12-02T00:00:00.000Z',
      until: '2026-12-09T00:00:00.000Z',
    });
    expect(wireCutoverTally(counts.rows.filter((r) => r.deploymentRef === 'acme-b' && r.versionId === 'v2'))).toMatchObject({ signedAccepted: 4, refused: 0, fault: 0 });
    expect(wireCutoverTally(counts.rows.filter((r) => r.deploymentRef === 'acme-a' && r.versionId === 'v1'))).toEqual({
      signedAccepted: 5, legacyAccepted: 3, dualMismatch: 0, fault: 1, refused: 4, noise: 2, unknown: 0,
      // What a legacy call was, by endpoint class: the path is on no line, so no outside caller's text is counted.
      legacyAcceptedByKind: { route: 2, call: 1, unknown: 0 },
    });
    expect(counts).toMatchObject({ sampled: false, complete: true });
  });
});

type StoreFilter = { key: string; value: unknown } | { kind: 'group'; filterCombination: 'or' | 'and'; filters: StoreFilter[] };
const lineMatches = (line: Record<string, unknown>, f: StoreFilter): boolean =>
  'kind' in f ? (f.filterCombination === 'or' ? f.filters.some((g) => lineMatches(line, g)) : f.filters.every((g) => lineMatches(line, g))) : line[f.key] === f.value;
/** Answers each query from `lines`; a null group-by field drops the line, or is a group of its own. `before` runs ahead of each query, by its number. */
const upCallStore = (lines: readonly Record<string, unknown>[], dropsNull = true, before?: (query: number) => void) => {
  let asked = 0;
  return vi.fn(async (_url: string, init: { body: string }) => {
    before?.(++asked);
    const { groupBys, filters } = (JSON.parse(init.body) as { parameters: { groupBys: Array<{ value: string }>; filters: StoreFilter[] } }).parameters;
    const groups = new Map<string, { groups: Array<{ key: string; value: string | null }>; value: number }>();
    for (const line of lines) {
      if (!filters.every((f) => lineMatches(line, f))) continue;
      const values = groupBys.map(({ value: key }) => ({ key, value: (line as Record<string, string | null>)[key] ?? null }));
      if (dropsNull && values.some((v) => v.value === null)) continue;
      const id = JSON.stringify(values);
      groups.set(id, { groups: values, value: (groups.get(id)?.value ?? 0) + 1 });
    }
    const series = [{ time: '2026-12-02T00:00:00.000Z', data: [...groups.values()] }];
    return new Response(JSON.stringify({ success: true, result: { calculations: [{ series }] } }), { status: 200 });
  });
};

describe('the up-call counts (K-58 step 7, W3): per script and path, and what named no script', () => {
  const service = 'substrat-control-plane';
  const call = (deploymentRef: string | null, path: string, extra: Record<string, string> = {}) => ({
    substrat: 'up-call',
    admitted: 'credential',
    origin: 'public',
    '$metadata.service': service,
    deploymentRef,
    path,
    ...extra,
  });
  const LINES = [
    ...Array.from({ length: 3 }, () => call('dep-a', '/internal/drain-scope')),
    call('dep-a', '/internal/email/send'),
    call('dep-b', '/internal/drain-scope'),
    // Named no serving script: counted fleet-wide, never on a page.
    call(null, '/internal/drain-scope'),
    call(null, '/internal/connections/upsert'),
    // On the script's own value (Q10): a row of its own.
    call('dep-a', '/internal/drain-scope', { admitted: 'per-deployment' }),
    // On the gateway's proof: a row of its own, and a fleet count of its own where it named no script.
    call('dep-a', '/internal/connections/bindings', { admitted: 'proof' }),
    call(null, '/internal/connections/bindings', { admitted: 'proof' }),
    // Not an app's call: the platform's own kick, an app's own log line.
    call(null, '/internal/drain-scope', { origin: 'binding' }),
    call('dep-a', '/internal/drain-scope', { '$metadata.service': 'some-app-script' }),
  ];

  it.each([
    ['leaves out a line whose group-by field is null', true],
    ['answers a null field as a group of its own', false],
  ])('a backend that %s: the same counts', async (_, dropsNull) => {
    vi.stubGlobal('fetch', upCallStore(LINES, dropsNull));
    const counts = await createCfObservabilityReader({ accountId: 'acct', apiToken: 't' }).wireUpCallCounts!({
      since: '2026-12-02T00:00:00.000Z',
      until: '2026-12-09T00:00:00.000Z',
      deploymentRefs: ['dep-a'],
    });
    expect([...counts.rows].sort((x, y) => x.path.localeCompare(y.path) || y.count - x.count)).toEqual([
      { deploymentRef: 'dep-a', path: '/internal/connections/bindings', count: 1, proof: true },
      { deploymentRef: 'dep-a', path: '/internal/drain-scope', count: 3 },
      { deploymentRef: 'dep-a', path: '/internal/drain-scope', count: 1, ownValue: true },
      { deploymentRef: 'dep-a', path: '/internal/email/send', count: 1 },
    ]);
    expect(counts).toMatchObject({ unattributed: 2, unattributedOnProof: 1, sampled: false, complete: true });
  });

  it('counts a line that names no script whenever a line that names one arrives', async () => {
    for (let at = 1; at <= 3; at++) {
      const lines = [call(null, '/internal/drain-scope')];
      vi.stubGlobal('fetch', upCallStore(lines, true, (n) => { if (n === at) lines.push(call('dep-a', '/internal/drain-scope')); }));
      const counts = await createCfObservabilityReader({ accountId: 'acct', apiToken: 't' }).wireUpCallCounts!({
        since: '2026-12-02T00:00:00.000Z',
        until: '2026-12-09T00:00:00.000Z',
        deploymentRefs: ['dep-a'],
      });
      expect(lines).toHaveLength(2);
      expect([at, counts.unattributed >= 1]).toEqual([at, true]);
    }
  });
});

describe('the unproven relay calls: per route and app, every origin, and what named no app', () => {
  const call = (path: string, vertical: string | null, extra: Record<string, unknown> = {}) => ({
    substrat: 'up-call',
    proven: false,
    origin: 'public',
    '$metadata.service': 'substrat-control-plane',
    path,
    vertical,
    deploymentRef: vertical === null ? null : `${vertical}-script`,
    ...extra,
  });
  const LINES = [
    call('/internal/email/send', 'app-a'),
    call('/internal/email/send', 'app-a'),
    call('/internal/email/send', 'app-b'),
    call('/internal/email/send', null),
    // The platform's own call over a binding is unattributed, and still one the switch would refuse.
    call('/internal/drain-scope', null, { origin: 'binding' }),
    // Not counted: a proven call, and an app's own line posing as one.
    call('/internal/email/send', 'app-a', { proven: true }),
    call('/internal/email/send', 'app-a', { '$metadata.service': 'some-app-script' }),
  ];

  it.each([
    ['leaves out a line whose group-by field is null', true],
    ['answers a null field as a group of its own', false],
  ])('a backend that %s: the same rows', async (_, dropsNull) => {
    vi.stubGlobal('fetch', upCallStore(LINES, dropsNull));
    const counts = await createCfObservabilityReader({ accountId: 'acct', apiToken: 't' }).relayUnprovenCounts!({
      since: '2026-12-02T00:00:00.000Z',
      until: '2026-12-09T00:00:00.000Z',
    });
    const order = (r: { path: string; vertical: string | null }) => `${r.path} ${r.vertical ?? ''}`;
    expect([...counts.rows].sort((x, y) => order(x).localeCompare(order(y)))).toEqual([
      { path: '/internal/drain-scope', vertical: null, deploymentRef: null, count: 1 },
      { path: '/internal/email/send', vertical: null, deploymentRef: null, count: 1 },
      { path: '/internal/email/send', vertical: 'app-a', deploymentRef: 'app-a-script', count: 2 },
      { path: '/internal/email/send', vertical: 'app-b', deploymentRef: 'app-b-script', count: 1 },
    ]);
    expect(counts).toMatchObject({ sampled: false, complete: true });
  });

  it('answers a line that names no app whenever a line that names one arrives', async () => {
    for (let at = 1; at <= 2; at++) {
      const lines = [call('/internal/email/send', null)];
      vi.stubGlobal('fetch', upCallStore(lines, true, (n) => { if (n === at) lines.push(call('/internal/email/send', 'app-a')); }));
      const { rows } = await createCfObservabilityReader({ accountId: 'acct', apiToken: 't' }).relayUnprovenCounts!({
        since: '2026-12-02T00:00:00.000Z',
        until: '2026-12-09T00:00:00.000Z',
      });
      expect(lines).toHaveLength(2);
      expect([at, rows.some((r) => r.vertical === null)]).toEqual([at, true]);
    }
  });
});

describe('given the environment’s namespaces, the up-call counts read the control plane of its kind', () => {
  it.each([
    ['apps', 'substrat-control-plane'],
    ['apps-test', 'substrat-control-plane-test'],
  ])('%s: %s alone', async (namespace, service) => {
    const fetch = vi.fn(async (_url: string, _init: { body: string }) => new Response(JSON.stringify({ success: true, result: { calculations: [{ series: [] }] } }), { status: 200 }));
    vi.stubGlobal('fetch', fetch);
    const reader = createCfObservabilityReader({ accountId: 'acct', apiToken: 't', namespaces: [namespace] });
    const window = { since: '2026-12-02T00:00:00.000Z', until: '2026-12-09T00:00:00.000Z' };
    await reader.wireUpCallCounts!({ ...window, deploymentRefs: ['dep-a'] });
    await reader.relayUnprovenCounts!(window);
    const named = fetch.mock.calls.map(([, init]) => [...new Set(init.body.match(/substrat-control-plane(-test)?/g))]);
    expect(named).toEqual(Array.from({ length: 5 }, () => [service]));
  });
});

import { describe, it, expect, beforeAll, afterAll, afterEach, vi } from 'vitest';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import { SqliteScopeHost } from '@substrat-run/adapter-sqlite';
import { ulid } from '@substrat-run/kernel';
import { platformActorId, principalId, scopeId, tenantId, traceIdSchema, type TraceView } from '@substrat-run/contracts';
import {
  createControlPlaneApi,
  firstBuilderAuth,
  mintPushToken,
  mintTenantToken,
  pushActorFor,
  pushTokenBuilderAuth,
  tenantTokenAuth,
  DEV_ACTOR_HEADER,
  SERVICE_TOKEN_HEADER,
  UNSAFE_devPlatformActorAuth,
} from '../src/index.js';
import {
  LAKE_TRACE_CAUSED_ROUNDS,
  LAKE_TRACE_DELIVERIES_MAX,
  compileLakeCausedEvents,
  compileLakeTraceDeliveries,
  compileLakeTraceEvents,
  compileLakeTraceIdEvents,
  queryLakeTraceDeliveries,
  queryLakeTraceEvents,
  LakeDeliveryOutsideError,
  LakeTenantMismatchError,
  type LakeQueryEngine,
} from '../src/lake-gateway.js';
import { assembleTrace, traceWindow, type BrokerTracePoint, type TraceReads } from '../src/trace-view.js';
import type { ObservabilityReader } from '../src/observability.js';
import { createCfObservabilityReader } from '../src/cf-observability.js';
import { ROUTER_SCRIPT_NAMES } from '@substrat-run/contracts';

/**
 * #3628: one trace through every hop it has. The mapping is pure (`trace-view.ts`); the lake half
 * runs on a real SQLite table built from the provisioned stream schema; the route is held to the
 * tenant it reads under and to saying which source it did not read.
 */

const A = tenantId.parse(ulid());
const B = tenantId.parse(ulid());
const scopeApp = scopeId.parse(ulid());
const scopePeer = scopeId.parse(ulid());
const TRACE = '4bf92f3577b34da6a3ce929d0e0e4736';
const T0 = Date.UTC(2026, 10, 30, 9, 0, 0);
const call = ulid(T0);
const peerCall = ulid(T0 + 50);

/** A Workers Logs event as the telemetry API returns it: the JSON line under `source`. */
const line = (timestamp: number, source: Record<string, unknown>) => ({ timestamp, source, $metadata: { service: 'svc' } });

/** A ticket0-shaped request: the router, the app's operation (with a store and an outbound call), a peer call. */
const LINES = [
  line(T0 + 400, { router: 'request', tenantId: A, scopeId: scopeApp, vertical: 'ticket0', hostname: 'help.example.test', status: 201, durationMs: 380, traceId: TRACE }),
  line(T0 + 390, {
    substrat: 'invocation', tenantId: A, scopeId: scopeApp, vertical: 'ticket0', invocationId: call, operation: 'ticket0/reply',
    method: 'POST', path: '/api/tickets/x/replies', status: 201, threw: false, durationMs: 360, level: 'info', eventCount: 2, traceId: TRACE,
    storeCalls: [{ binding: 'FILES', operation: 'put', outcome: 'ok', durationMs: 12 }],
    outboundCalls: [{ host: 'peer.substrat.internal', path: '/notes/add', method: 'POST', status: 200, outcome: 'ok', durationMs: 80, atMs: 40 }],
  }),
  line(T0 + 150, {
    substrat: 'invocation', tenantId: A, scopeId: scopePeer, vertical: 'notes', invocationId: peerCall, operation: 'notes/add',
    status: 200, threw: false, durationMs: 70, level: 'info', eventCount: 0, parentInvocationId: call, parentScopeId: scopeApp, traceId: TRACE,
  }),
];

const BROKER: BrokerTracePoint[] = [
  { at: new Date(T0 + 1_000).toISOString(), app: 'ticket0', step: 'handoff', outcome: 'acked', scopeId: scopeApp, receiver: null, channel: 'intent', messageId: null, messages: 1, durationMs: 4, attempts: 0 },
  { at: new Date(T0 + 2_000).toISOString(), app: 'ticket0', step: 'retry', outcome: 'scheduled', scopeId: scopeApp, receiver: 'platform', channel: 'intent', messageId: 'm1', messages: 1, durationMs: 30, attempts: 1 },
  { at: new Date(T0 + 9_000).toISOString(), app: 'ticket0', step: 'delivery', outcome: 'delivered', scopeId: scopeApp, receiver: 'platform', channel: 'intent', messageId: 'm1', messages: 1, durationMs: 22, attempts: 2 },
];

const read = (src: TraceReads['sources']['logs']['state']) => ({ state: src, detail: null });

const reads = (over: Partial<TraceReads> = {}): TraceReads => ({
  traceId: TRACE,
  ...traceWindow(T0, T0 + 3_600_000),
  lines: LINES,
  linesIncomplete: false,
  lakeEvents: null,
  brokerPoints: null,
  sources: { logs: read('read'), lake: read('not-configured'), broker: read('not-configured') },
  ...over,
});

const lakeEvent = (id: string, invocationId: string, i: number) => ({
  id, type: 'ticket0.reply-added', schemaVersion: 1, occurredAt: new Date(T0 + 300 + i).toISOString() as never, scopeId: scopeApp,
  actor: { system: 'x' } as never, entityType: 'ticket', entityId: 't1', piiClass: 'personal', operation: 'ticket0/reply', version: null,
  causedBy: null, invocationId, impersonated: false,
});

describe('assembleTrace (#3628)', () => {
  it('orders the router, the operation, its calls and the peer call, ids and names only', () => {
    const view = assembleTrace(reads());
    expect(view.hops.map((h) => [h.kind, h.name])).toEqual([
      ['request', 'help.example.test'],
      ['operation', 'ticket0/reply'],
      ['store', 'FILES.put'],
      ['outbound', 'POST peer.substrat.internal/notes/add'],
      ['peer', 'notes/add'],
    ]);
    // A line is written at its end, so a hop starts its duration earlier.
    expect(view.hops[0]).toMatchObject({ at: new Date(T0 + 20).toISOString(), status: 201, durationMs: 380, app: 'ticket0', scopeId: scopeApp });
    expect(view.hops[4]).toMatchObject({ app: 'notes', invocationId: peerCall, parentInvocationId: call });
    expect(view.awaiting).toEqual([]);
    expect(view.sources.lake.state).toBe('not-configured');
  });

  it('owes the lake the events a call emitted, and says how many arrived', () => {
    const view = assembleTrace(reads({ lakeEvents: [lakeEvent(ulid(T0 + 300), call, 0)], sources: { logs: read('read'), lake: read('read'), broker: read('not-configured') } }));
    expect(view.hops.filter((h) => h.kind === 'event')).toMatchObject([{ name: 'ticket0.reply-added', app: 'ticket0', invocationId: call }]);
    expect(view.awaiting).toMatchObject([{ kind: 'event', invocationId: call, expected: 2, received: 1 }]);
  });

  it("places an event the lake reached through caused_by under its cause, in its own app, without counting it as the call's", () => {
    const own = ulid(T0 + 300);
    const caused = { ...lakeEvent(ulid(T0 + 900), ulid(T0 + 850), 0), id: ulid(T0 + 900), occurredAt: new Date(T0 + 900).toISOString() as never,
      type: 'notes.reply-noted', scopeId: scopePeer, causedBy: own };
    // Emitted under the call's own invocation by a consumer: not one of the two the line counted.
    const sameCall = { ...caused, id: ulid(T0 + 901), invocationId: call, scopeId: scopeApp };
    const other = scopeId.parse(ulid());
    const view = assembleTrace(reads({
      lakeEvents: [lakeEvent(own, call, 0), caused, sameCall, { ...caused, id: ulid(T0 + 902), scopeId: other }],
      sources: { logs: read('read'), lake: read('read'), broker: read('not-configured') },
      scopeApps: new Map([[other, 'crm']]),
    }));
    expect(view.hops.filter((h) => h.kind === 'event').map((h) => [h.app, h.eventId === own ? 'own' : h.causedBy === own ? 'caused' : '?'])).toEqual([
      ['ticket0', 'own'], ['notes', 'caused'], ['ticket0', 'caused'], ['crm', 'caused'],
    ]);
    expect(view.awaiting).toMatchObject([{ kind: 'event', invocationId: call, expected: 2, received: 1 }]);
  });

  it('says the app has not answered when only the router line is there', () => {
    const view = assembleTrace(reads({ lines: [LINES[0]] }));
    expect(view.awaiting).toMatchObject([{ kind: 'operation', scopeId: scopeApp, app: 'ticket0', received: 0 }]);
  });

  it("follows the broker from the handoff to the delivery, and owes a message it has not finished", () => {
    const sources = { logs: read('read'), lake: read('not-configured'), broker: read('read') };
    const done = assembleTrace(reads({ brokerPoints: BROKER, sources }));
    expect(done.hops.filter((h) => h.kind === 'handoff' || h.kind === 'delivery').map((h) => [h.kind, h.result, h.outcome])).toEqual([
      ['handoff', 'ok', 'acked'],
      ['delivery', 'warn', 'scheduled'],
      ['delivery', 'ok', 'delivered (attempt 2)'],
    ]);
    expect(done.awaiting).toEqual([]);
    const pending = assembleTrace(reads({ brokerPoints: BROKER.slice(0, 2), sources }));
    expect(pending.awaiting).toMatchObject([{ kind: 'delivery', expected: 1, received: 0 }]);
  });
});

describe('the lake half (#3628)', () => {
  const SCHEMA = JSON.parse(readFileSync(new URL('../../../scripts/lake/outbox-stream-schema.generated.json', import.meta.url), 'utf8')) as {
    fields: { name: string }[];
  };
  const db = new Database(':memory:');
  db.exec(`ATTACH DATABASE ':memory:' AS kernel`);
  db.exec(`CREATE TABLE kernel.events (${SCHEMA.fields.map((f) => f.name).join(', ')})`);
  const asked: string[] = [];
  const engine: LakeQueryEngine = { async query(sql) { asked.push(sql); return db.prepare(sql).all() as Record<string, unknown>[]; } };
  const insert = (tenant: string, id: string, invocation: string, causedBy: string | null = null, scope: string = scopeApp) => {
    const row: Record<string, unknown> = {
      id, type: causedBy ? 'notes.reply-noted' : 'ticket0.reply-added', schema_version: 1, occurred_at: new Date(T0 + 300).toISOString(), tenant_id: tenant, scope_id: scope,
      actor: JSON.stringify({ system: 'x' }), entity_type: 'ticket', entity_id: 't1', pii_class: 'personal', payload: '{"secret":"body"}',
      operation: causedBy ? null : 'ticket0/reply', invocation_id: invocation, caused_by: causedBy, bytes: 1,
    };
    const cols = Object.keys(row);
    db.prepare(`INSERT INTO kernel.events (${cols.join(', ')}) VALUES (${cols.map(() => '?').join(', ')})`).run(...cols.map((c) => row[c]));
  };
  const window = traceWindow(T0, T0 + 3_600_000);
  const e1 = ulid(T0 + 300);
  // A consumer in another of A's apps, emitted because of e1, and one more level under it.
  const consumed = ulid(T0 + 310);
  const consumedAgain = ulid(T0 + 320);
  beforeAll(() => {
    insert(A, e1, call);
    insert(A, e1, call); // at-least-once: the same row twice
    insert(B, ulid(T0 + 301), call); // another tenant's row under the same invocation id
    insert(A, consumed, ulid(T0 + 305), e1, scopePeer);
    insert(A, consumedAgain, ulid(T0 + 315), consumed, scopePeer);
    insert(B, ulid(T0 + 311), ulid(T0 + 306), e1); // another tenant's row naming the same cause
  });
  afterAll(() => db.close());

  it("reads the tenant's own events for the trace's invocations and what they caused, once each, no payload", async () => {
    asked.length = 0;
    const { events, more, caused } = await queryLakeTraceEvents(engine, A, [call], window);
    expect(events.map((e) => [e.id, e.causedBy])).toEqual([[e1, null], [consumed, e1], [consumedAgain, consumed]]);
    expect({ more, caused }).toEqual({ more: false, caused: 2 });
    // The invocations, then a round per level of causes, and a last round that finds nothing.
    expect(asked).toHaveLength(4);
    expect(asked[0]).toMatch(new RegExp(`WHERE tenant_id = '${A}' AND invocation_id IN`));
    expect(asked[1]).toMatch(new RegExp(`WHERE tenant_id = '${A}' AND caused_by IN \\('${e1}'\\)`));
    for (const sql of asked) expect(sql).not.toContain('payload');
  });

  it('stops following causes after the last round, and says the lake may hold more', async () => {
    // A chain one longer than the rounds: the invocation's event, then a cause per round, then one more.
    const chain = [ulid(T0 + 400)];
    insert(A, chain[0]!, peerCall);
    for (let i = 0; i <= LAKE_TRACE_CAUSED_ROUNDS; i += 1) {
      chain.push(ulid(T0 + 401 + i));
      insert(A, chain[i + 1]!, ulid(T0 + 450 + i), chain[i]!, scopePeer);
    }
    const { events, more } = await queryLakeTraceEvents(engine, A, [peerCall], window);
    expect(events.map((e) => e.id)).toEqual(chain.slice(0, LAKE_TRACE_CAUSED_ROUNDS + 1));
    expect(more).toBe(true);
  });

  it('refuses a literal outside the lake alphabet, and fails whole when the engine crosses tenants', async () => {
    expect(() => compileLakeTraceEvents(A, ["x' OR '1'='1"], window)).toThrow(/lake alphabet/);
    expect(() => compileLakeCausedEvents(A, ["x' OR '1'='1"], window)).toThrow(/lake alphabet/);
    const leaking: LakeQueryEngine = { async query() { return db.prepare(`SELECT * FROM kernel.events WHERE tenant_id = ?`).all(B) as Record<string, unknown>[]; } };
    await expect(queryLakeTraceEvents(leaking, A, [call], window)).rejects.toBeInstanceOf(LakeTenantMismatchError);
  });

  it("finds a trace's events by the trace id they carry, with no line to seed it, and follows their causes (§11)", async () => {
    const tracedCall = ulid(T0 + 590);
    const traced = ulid(T0 + 600);
    const consumer = ulid(T0 + 610);
    const elsewhere = ulid(T0 + 601);
    insert(A, traced, tracedCall);
    insert(A, consumer, ulid(T0 + 605), traced, scopePeer); // caused by it, in another app, with no trace of its own
    insert(B, elsewhere, ulid(T0 + 591)); // another tenant's event under the same trace id
    const stamp = db.prepare('UPDATE kernel.events SET trace_id = ? WHERE id = ?');
    stamp.run(TRACE, traced);
    stamp.run(TRACE, elsewhere);
    asked.length = 0;
    const read = await queryLakeTraceEvents(engine, A, [], window, { traceId: TRACE });
    expect(read.events.map((e) => e.id)).toEqual([traced, consumer]);
    expect({ more: read.more, caused: read.caused, byTrace: read.byTrace }).toEqual({ more: false, caused: 1, byTrace: 1 });
    expect(asked[0]).toMatch(new RegExp(`WHERE tenant_id = '${A}' AND trace_id = '${TRACE}' AND occurred_at >= `));
    // Seeded by a line's invocation as well, an event both reads find is kept once.
    const both = await queryLakeTraceEvents(engine, A, [tracedCall], window, { traceId: TRACE });
    expect(both.events.map((e) => e.id)).toEqual([traced, consumer]);
    expect(both.byTrace).toBe(0);
    expect(() => compileLakeTraceIdEvents(A, "x' OR '1'='1", window)).toThrow(/lake alphabet/);
  });
});

describe('GET /observability/trace (#3628)', () => {
  const TENANT_SECRET = 'test-tenant-token-secret';
  const PUSH_SECRET = 'test-push-token-secret';
  const staff = platformActorId.parse(ulid());
  const serviceActor = platformActorId.parse('01JZ00000000000000000000SV');
  const asStaff = { [DEV_ACTOR_HEADER]: staff };
  const at = () => new Date(Date.now() - 10 * 60_000).toISOString();
  let dir: string;
  let host: SqliteScopeHost;
  let asTenant: Record<string, string>;
  const lineReads: Array<{ tenantId: string; traceId: string }> = [];
  const lakeAsked: string[] = [];

  const reader = {
    serviceMetrics: async () => [],
    async traceLines(input: { tenantId: string; traceId: string }) {
      lineReads.push(input);
      return { events: input.tenantId === A ? LINES : [], incomplete: false };
    },
  } as unknown as ObservabilityReader;
  const lakeQuery: LakeQueryEngine = { async query(sql) { lakeAsked.push(sql); return []; } };
  const apiWith = (o: { observability?: ObservabilityReader; lakeQuery?: LakeQueryEngine; brokerDatasetRefused?: string }) =>
    createControlPlaneApi({
      host,
      authenticate: UNSAFE_devPlatformActorAuth(),
      authenticateTenantService: tenantTokenAuth(TENANT_SECRET, serviceActor),
      authenticateBuilder: firstBuilderAuth(pushTokenBuilderAuth(PUSH_SECRET)),
      tenantTokenSecret: TENANT_SECRET,
      pushTokenSecret: PUSH_SECRET,
      ...o,
    });
  const get = async (app: ReturnType<typeof apiWith>, query: string, headers: Record<string, string>) => {
    const res = await app.request(`/observability/trace?${query}`, { headers });
    return { status: res.status, body: res.status === 200 ? ((await res.json()) as TraceView) : null };
  };

  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), 'cp-trace-'));
    host = new SqliteScopeHost({ dir });
    for (const [tenant, slug] of [[A, 'acme'], [B, 'tenant-b']] as const) await host.admin.createTenant(staff, { id: tenant, slug, name: slug });
    // Each tenant runs one app: A the one the trace is in, B another a broker point may claim.
    await host.provisionScope(staff, { tenantId: A, scopeId: scopeApp, vertical: 'ticket0' });
    await host.provisionScope(staff, { tenantId: B, scopeId: scopePeer, vertical: 'shop' });
    asTenant = { [SERVICE_TOKEN_HEADER]: await mintTenantToken(TENANT_SECRET, { tenantId: A, principal: principalId.parse(ulid()) }) };
  });
  afterAll(async () => {
    await host.close();
    rmSync(dir, { recursive: true, force: true });
  });

  it("reads under the credential's own tenant, and refuses a query naming another", async () => {
    const app = apiWith({ observability: reader });
    const own = await get(app, `tenantId=${A}&traceId=${TRACE}&at=${at()}`, asTenant);
    expect(own.status).toBe(200);
    expect(lineReads.at(-1)).toMatchObject({ tenantId: A, traceId: TRACE });
    expect(own.body!.hops.length).toBe(5);
    expect((await get(app, `tenantId=${B}&traceId=${TRACE}&at=${at()}`, asTenant)).status).toBe(403);
  });

  it('says which sources it did not read, rather than answering an empty trace', async () => {
    const bare = await get(apiWith({}), `tenantId=${A}&traceId=${TRACE}&at=${at()}`, asStaff);
    expect(bare.body).toMatchObject({ hops: [], sources: { logs: { state: 'not-configured' }, lake: { state: 'not-configured' }, broker: { state: 'not-configured' } } });
    // A setting the host refused is still not configured, and says why rather than reading as never set up.
    const refused = await get(apiWith({ brokerDatasetRefused: 'the dataset is already written by ROUTER_ANALYTICS_DATASET' }), `tenantId=${A}&traceId=${TRACE}&at=${at()}`, asStaff);
    expect(refused.body!.sources.broker).toEqual({ state: 'not-configured', detail: expect.stringContaining('refused on this control plane: the dataset is already written by ROUTER_ANALYTICS_DATASET') });
    // The lake is read only when asked for (the dashboard asks for a caller who may read it).
    const app = apiWith({ observability: reader, lakeQuery });
    const unasked = await get(app, `tenantId=${A}&traceId=${TRACE}&at=${at()}`, asStaff);
    expect(unasked.body!.sources.lake.state).toBe('not-permitted');
    expect(lakeAsked).toEqual([]);
  });

  it("asks the broker for the trace's points from the tenant's own apps only", async () => {
    const asked: Array<{ tenantId: string; apps: readonly string[] }> = [];
    const withBroker = {
      ...reader,
      async brokerTrace(input: { tenantId: string; apps: readonly string[] }) {
        asked.push(input);
        return [];
      },
    } as unknown as ObservabilityReader;
    const res = await get(apiWith({ observability: withBroker }), `tenantId=${A}&traceId=${TRACE}&at=${at()}`, asTenant);
    expect(res.body!.sources.broker.state).toBe('read');
    expect(asked).toEqual([expect.objectContaining({ tenantId: A, apps: ['ticket0'] })]);
  });

  it('reads the lake when asked, and records the read before answering', async () => {
    const before = (await host.admin.accessLog(staff, { method: 'lakeEvents' })).length;
    const res = await get(apiWith({ observability: reader, lakeQuery }), `tenantId=${A}&traceId=${TRACE}&at=${at()}&events=lake`, asTenant);
    expect(res.body!.sources.lake.state).toBe('read');
    expect(lakeAsked.at(-1)).toContain(`tenant_id = '${A}'`);
    // The trace's call emitted two events and the lake holds none yet: owed, not hidden.
    expect(res.body!.awaiting).toMatchObject([{ kind: 'event', expected: 2, received: 0 }]);
    const rows = await host.admin.accessLog(staff, { method: 'lakeEvents' });
    expect(rows.length).toBe(before + 1);
    expect(JSON.parse(rows.at(-1)!.params!)).toMatchObject({ source: 'trace', traceId: TRACE });
  });

  it('says a trace older than the logs keep is expired, for the lines and for the lake they seed, and reads neither', async () => {
    const lineCount = lineReads.length;
    const lakeCount = lakeAsked.length;
    const old = new Date(Date.now() - 8 * 86_400_000).toISOString();
    const res = await get(apiWith({ observability: reader, lakeQuery }), `tenantId=${A}&traceId=${TRACE}&at=${old}&events=lake`, asStaff);
    expect(res.status).toBe(200);
    expect(res.body!.sources).toMatchObject({ logs: { state: 'expired' }, lake: { state: 'expired' } });
    expect(res.body!.hops).toEqual([]);
    expect([lineReads.length, lakeAsked.length]).toEqual([lineCount, lakeCount]);
  });

  it("keeps the lake out of a builder's answer, even when asked", async () => {
    const push = await mintPushToken(PUSH_SECRET, { actor: await pushActorFor(A), tenantId: A, tenantSlug: 'acme' });
    const res = await get(apiWith({ observability: reader, lakeQuery }), `tenantId=${A}&traceId=${TRACE}&at=${at()}&events=lake`, { [SERVICE_TOKEN_HEADER]: push });
    expect(res.status).toBe(200);
    expect(res.body!.sources.lake.state).toBe('not-permitted');
  });

  it('refuses a malformed trace id or a future instant before anything is read', async () => {
    const app = apiWith({ observability: reader });
    const n = lineReads.length;
    for (const q of [`traceId=${'0'.repeat(32)}&at=${at()}`, `traceId=XYZ&at=${at()}`, `traceId=${TRACE}&at=${new Date(Date.now() + 3_600_000).toISOString()}`]) {
      expect((await get(app, `tenantId=${A}&${q}`, asStaff)).status, q).toBe(400);
    }
    expect(lineReads.length).toBe(n);
    expect(traceIdSchema.safeParse(TRACE).success).toBe(true);
  });
});

describe('the Cloudflare reader (#3628)', () => {
  afterEach(() => vi.unstubAllGlobals());
  const window = traceWindow(T0, T0 + 3_600_000);

  it("ANDs the tenant and the trace onto every log read, and believes the router's lines only from its scripts", async () => {
    const bodies: Array<{ parameters: { filters: Array<{ key?: string; value?: unknown; filters?: unknown[] }> } }> = [];
    vi.stubGlobal('fetch', vi.fn(async (_url: unknown, init: { body?: string }) => {
      bodies.push(JSON.parse(init.body ?? '{}'));
      return Response.json({ success: true, result: { events: { events: [] } } });
    }));
    const reader = createCfObservabilityReader({ accountId: 'acct', apiToken: 'tok' });
    await reader.traceLines!({ tenantId: A, traceId: TRACE, services: ['ticket0-abc'], ...window });
    expect(bodies).toHaveLength(1 + ROUTER_SCRIPT_NAMES.length);
    for (const b of bodies) {
      const eq = Object.fromEntries(b.parameters.filters.filter((f) => f.key).map((f) => [f.key, f.value]));
      expect(eq).toMatchObject({ tenantId: A, traceId: TRACE });
    }
    const routerServices = bodies.slice(1).map((b) => b.parameters.filters.find((f) => f.key === '$metadata.service')?.value);
    expect(routerServices).toEqual([...ROUTER_SCRIPT_NAMES]);
  });

  it("reads the broker only when its dataset is named, by the tenant index, the trace blob and the tenant's apps", async () => {
    expect(createCfObservabilityReader({ accountId: 'acct', apiToken: 'tok' }).brokerTrace).toBeUndefined();
    const sqls: string[] = [];
    vi.stubGlobal('fetch', vi.fn(async (_url: unknown, init: { body?: string }) => {
      sqls.push(init.body ?? '');
      return Response.json({ data: [{ timestamp: '2026-11-30 09:00:09', app: 'ticket0', step: 'delivery', outcome: 'delivered', scope_id: scopeApp, receiver: 'platform', channel: 'intent', message_id: 'm1', messages: 1, duration_ms: 22, attempts: 2 }] });
    }));
    const reader = createCfObservabilityReader({ accountId: 'acct', apiToken: 'tok', brokerTelemetryDataset: 'substrat_broker_test' });
    // An app no literal can carry is left out, and the tenant's other apps are still read.
    const points = await reader.brokerTrace!({ tenantId: A, traceId: TRACE, apps: ['ticket0', 'x'.repeat(129), 'notes'], ...window });
    expect(sqls[0]).toContain(`index1 = '${A}' AND blob7 = '${TRACE}'`);
    // A point is believed only from an app the tenant runs; with none, nothing is asked.
    expect(sqls[0]).toContain(`blob1 IN ('ticket0', 'notes')`);
    expect(await reader.brokerTrace!({ tenantId: A, traceId: TRACE, apps: [], ...window })).toEqual([]);
    expect(sqls.length).toBe(1);
    expect(points).toEqual([{ at: '2026-11-30T09:00:09.000Z', app: 'ticket0', step: 'delivery', outcome: 'delivered', scopeId: scopeApp, receiver: 'platform', channel: 'intent', messageId: 'm1', messages: 1, durationMs: 22, attempts: 2 }]);
  });
});

/** A delivery event as the lake holds it (`kernel.broker_deliveries`); each case changes a field or two. */
const deliveryRow = (o: Record<string, unknown> = {}): Record<string, unknown> => ({
  seq: 1, at: T0 + 2_000, tenant_id: A, app: 'ticket0', environment: null, scope_id: scopeApp, channel: 'intent', receiver: 'platform',
  message_id: 'm1', trace_id: TRACE, step: 'retry', outcome: 'scheduled', attempts: 1, status: 503, wait_ms: 30_000, bytes: 1, ...o,
});

describe("the lake's delivery events (#3472, target §11)", () => {
  const SCHEMA = JSON.parse(readFileSync(new URL('../../../scripts/lake/broker-delivery-stream-schema.generated.json', import.meta.url), 'utf8')) as {
    fields: { name: string }[];
  };
  const db = new Database(':memory:');
  db.exec(`ATTACH DATABASE ':memory:' AS kernel`);
  db.exec(`CREATE TABLE kernel.broker_deliveries (${SCHEMA.fields.map((f) => f.name).join(', ')})`);
  const asked: string[] = [];
  const engine: LakeQueryEngine = { async query(sql) { asked.push(sql); return db.prepare(sql).all() as Record<string, unknown>[]; } };
  const window = traceWindow(T0, T0 + 3_600_000);
  beforeAll(() => {
    const rows = [
      deliveryRow(),
      deliveryRow(), // re-shipped: the same (app, environment, seq)
      deliveryRow({ seq: 2, at: T0 + 40_000, step: 'dead-letter', outcome: 'dead', attempts: 5 }),
      deliveryRow({ seq: 3, receiver: '' }), // blank: no receiver
      deliveryRow({ seq: 4, tenant_id: B }), // another tenant, same trace
      deliveryRow({ seq: 5, app: 'shop' }), // an app not the tenant's
      deliveryRow({ seq: 6, trace_id: 'f'.repeat(32) }), // another trace
      deliveryRow({ seq: 7, at: T0 + 7_200_000 }), // outside the window
    ];
    // An ISO `at` beside epoch millis: SQLite compares the literal as text, so plant the column as R2 SQL's literal would read it.
    const insert = db.prepare(`INSERT INTO kernel.broker_deliveries (${SCHEMA.fields.map((f) => f.name).join(', ')}) VALUES (${SCHEMA.fields.map(() => '?').join(', ')})`);
    for (const r of rows) insert.run(...SCHEMA.fields.map((f) => (f.name === 'at' ? new Date(r.at as number).toISOString() : (r[f.name] ?? null))));
  });
  afterAll(() => db.close());

  it("reads one trace's delivery events in the tenant's own apps, once each, leaving out and counting a blank row", async () => {
    asked.length = 0;
    const read = await queryLakeTraceDeliveries(engine, A, TRACE, ['ticket0', 'not a literal'], window);
    expect(read.deliveries.map((d) => [d.step, d.outcome, d.attempts, d.status])).toEqual([['retry', 'scheduled', 1, 503], ['dead-letter', 'dead', 5, 503]]);
    expect({ more: read.more, blank: read.blank, queried: read.queried }).toEqual({ more: false, blank: 1, queried: true });
    expect(asked).toEqual([expect.stringMatching(new RegExp(`WHERE tenant_id = '${A}' AND trace_id = '${TRACE}' AND app IN \\('ticket0'\\) AND at >= `))]);
    // No app a literal can carry: nothing to ask the lake.
    expect(await queryLakeTraceDeliveries(engine, A, TRACE, ['not a literal'], window)).toEqual({ deliveries: [], more: false, blank: 0, queried: false });
    expect(() => compileLakeTraceDeliveries(A, "x' OR '1'='1", ['ticket0'], window)).toThrow(/lake alphabet/);
  });

  it('refuses the whole read when the engine answers outside the tenant, the trace or the apps, and says when it was cut', async () => {
    const answering = (rows: Record<string, unknown>[]): LakeQueryEngine => ({ async query() { return rows; } });
    await expect(queryLakeTraceDeliveries(answering([deliveryRow(), deliveryRow({ tenant_id: B })]), A, TRACE, ['ticket0'], window)).rejects.toBeInstanceOf(LakeTenantMismatchError);
    await expect(queryLakeTraceDeliveries(answering([deliveryRow({ app: 'shop' })]), A, TRACE, ['ticket0'], window)).rejects.toBeInstanceOf(LakeDeliveryOutsideError);
    await expect(queryLakeTraceDeliveries(answering([deliveryRow({ trace_id: 'f'.repeat(32) })]), A, TRACE, ['ticket0'], window)).rejects.toBeInstanceOf(LakeDeliveryOutsideError);
    const many = Array.from({ length: LAKE_TRACE_DELIVERIES_MAX + 1 }, (_, i) => deliveryRow({ seq: i }));
    const cut = await queryLakeTraceDeliveries(answering(many), A, TRACE, ['ticket0'], window);
    expect([cut.deliveries.length, cut.more]).toEqual([LAKE_TRACE_DELIVERIES_MAX, true]);
  });

  it("shows a recorded retry once, where the broker's sampled point and the lake's row are the same step", () => {
    const [handoff, retry, delivered] = BROKER;
    const lakeRetry = { at: retry!.at, app: 'ticket0', scopeId: scopeApp, channel: 'intent', receiver: 'platform', messageId: 'm1', step: 'retry' as const, outcome: 'scheduled', attempts: 1, status: 503, waitMs: 30_000 };
    const pause = { ...lakeRetry, at: new Date(T0 + 3_000).toISOString(), step: 'pause-start' as const, outcome: 'paused', messageId: null, status: null };
    const view = assembleTrace(reads({
      brokerPoints: [handoff!, retry!, delivered!],
      deliveries: [lakeRetry, pause],
      sources: { logs: read('read'), lake: read('not-configured'), broker: read('read'), deliveries: read('read') },
    }));
    expect(view.hops.filter((h) => h.kind === 'handoff' || h.kind === 'delivery').map((h) => [h.kind, h.result, h.outcome, h.status])).toEqual([
      ['handoff', 'ok', 'acked', null],
      ['delivery', 'warn', 'scheduled', 503],
      ['delivery', 'warn', 'paused', null],
      ['delivery', 'ok', 'delivered (attempt 2)', null],
    ]);
    // The lake's rows owe nothing: only the broker's handoff count does, and the delivery settled it.
    expect(view.awaiting).toEqual([]);
    expect(view.sources.deliveries).toEqual(read('read'));
    // Off, the answer carries no deliveries key at all.
    expect(Object.keys(assembleTrace(reads()).sources)).toEqual(['logs', 'lake', 'broker']);
  });
});

describe("GET /observability/trace with the lake's delivery events (#3472, target §11)", () => {
  const TENANT_SECRET = 'test-tenant-token-secret';
  const PUSH_SECRET = 'test-push-token-secret';
  const staff = platformActorId.parse(ulid());
  const serviceActor = platformActorId.parse('01JZ00000000000000000000SV');
  const asStaff = { [DEV_ACTOR_HEADER]: staff };
  const at = () => new Date(Date.now() - 10 * 60_000).toISOString();
  let dir: string;
  let host: SqliteScopeHost;
  let asTenant: Record<string, string>;
  const reader = {
    serviceMetrics: async () => [],
    async traceLines() { return { events: [], incomplete: false }; },
  } as unknown as ObservabilityReader;
  const asked: string[] = [];
  /** The lake: no events, and the delivery rows given for the delivery read. */
  const lakeWith = (rows: Record<string, unknown>[]): LakeQueryEngine => ({
    async query(sql) {
      asked.push(sql);
      return sql.includes('kernel.broker_deliveries') ? rows : [];
    },
  });
  const apiWith = (o: { lakeQuery?: LakeQueryEngine; traceDeliveries?: 'lake'; traceEvents?: 'lake' }) =>
    createControlPlaneApi({
      host,
      authenticate: UNSAFE_devPlatformActorAuth(),
      authenticateTenantService: tenantTokenAuth(TENANT_SECRET, serviceActor),
      authenticateBuilder: firstBuilderAuth(pushTokenBuilderAuth(PUSH_SECRET)),
      tenantTokenSecret: TENANT_SECRET,
      pushTokenSecret: PUSH_SECRET,
      observability: reader,
      ...o,
    });
  const get = async (app: ReturnType<typeof apiWith>, query: string, headers: Record<string, string>) => {
    const res = await app.request(`/observability/trace?${query}`, { headers });
    expect(res.status).toBe(200);
    return (await res.json()) as TraceView;
  };
  const traceRecords = async () =>
    (await host.admin.accessLog(staff, { method: 'lakeEvents' })).filter((r) => JSON.parse(r.params ?? '{}').source === 'trace-deliveries');
  const recent = () => deliveryRow({ at: Date.now() - 9 * 60_000 });

  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), 'cp-trace-deliveries-'));
    host = new SqliteScopeHost({ dir });
    for (const [tenant, slug] of [[A, 'acme'], [B, 'tenant-b']] as const) await host.admin.createTenant(staff, { id: tenant, slug, name: slug });
    await host.provisionScope(staff, { tenantId: A, scopeId: scopeApp, vertical: 'ticket0' });
    await host.provisionScope(staff, { tenantId: B, scopeId: scopePeer, vertical: 'shop' });
    asTenant = { [SERVICE_TOKEN_HEADER]: await mintTenantToken(TENANT_SECRET, { tenantId: A, principal: principalId.parse(ulid()) }) };
  });
  afterAll(async () => {
    await host.close();
    rmSync(dir, { recursive: true, force: true });
  });

  it('is absent unless the host turns it on, and then read only under the lake\'s gate', async () => {
    asked.length = 0;
    const off = await get(apiWith({ lakeQuery: lakeWith([recent()]) }), `tenantId=${A}&traceId=${TRACE}&at=${at()}&events=lake`, asTenant);
    expect(Object.keys(off.sources)).toEqual(['logs', 'lake', 'broker']);
    expect(asked.some((sql) => sql.includes('broker_deliveries'))).toBe(false);
    expect((await get(apiWith({ traceDeliveries: 'lake' }), `tenantId=${A}&traceId=${TRACE}&at=${at()}&events=lake`, asStaff)).sources.deliveries?.state).toBe('not-configured');
    const on = apiWith({ lakeQuery: lakeWith([recent()]), traceDeliveries: 'lake' });
    expect((await get(on, `tenantId=${A}&traceId=${TRACE}&at=${at()}`, asTenant)).sources.deliveries?.state).toBe('not-permitted');
    const push = await mintPushToken(PUSH_SECRET, { actor: await pushActorFor(A), tenantId: A, tenantSlug: 'acme' });
    expect((await get(on, `tenantId=${A}&traceId=${TRACE}&at=${at()}&events=lake`, { [SERVICE_TOKEN_HEADER]: push })).sources.deliveries?.state).toBe('not-permitted');
    expect(asked.some((sql) => sql.includes('broker_deliveries'))).toBe(false);
  });

  it("reads the tenant's own apps by the trace id, past the logs' retention, and records the read", async () => {
    asked.length = 0;
    const before = (await traceRecords()).length;
    const old = new Date(Date.now() - 8 * 86_400_000);
    const view = await get(
      apiWith({ lakeQuery: lakeWith([deliveryRow({ at: old.getTime() + 60_000 })]), traceDeliveries: 'lake' }),
      `tenantId=${A}&traceId=${TRACE}&at=${old.toISOString()}&events=lake`,
      asTenant,
    );
    // The lines are gone and the event lake is found through them, so both say expired; the delivery
    // events carry their own trace id and still answer, saying what they cannot show.
    expect(view.sources).toMatchObject({ logs: { state: 'expired' }, lake: { state: 'expired' }, deliveries: { state: 'read' } });
    expect(view.sources.deliveries!.detail).toMatch(/first attempt leaves no row/);
    expect(view.hops).toMatchObject([{ kind: 'delivery', name: 'platform', app: 'ticket0', result: 'warn', outcome: 'scheduled', status: 503 }]);
    expect(asked.filter((sql) => sql.includes('broker_deliveries'))).toEqual([expect.stringContaining(`tenant_id = '${A}' AND trace_id = '${TRACE}' AND app IN ('ticket0')`)]);
    const records = await traceRecords();
    expect(records.length).toBe(before + 1);
    expect(JSON.parse(records.at(-1)!.params!)).toMatchObject({ source: 'trace-deliveries', traceId: TRACE });
  });

  it('reads the event lake by the trace id when the host turns it on, so an expired trace still asks it (§11)', async () => {
    asked.length = 0;
    const lakeReads = async () =>
      (await host.admin.accessLog(staff, { method: 'lakeEvents' })).filter((r) => JSON.parse(r.params ?? '{}').source === 'trace').length;
    const before = await lakeReads();
    const old = new Date(Date.now() - 8 * 86_400_000);
    const view = await get(apiWith({ lakeQuery: lakeWith([]), traceEvents: 'lake' }), `tenantId=${A}&traceId=${TRACE}&at=${old.toISOString()}&events=lake`, asTenant);
    // Off (the test above), the lake says expired with its lines; on, it is read by the trace id alone,
    // and says which events that cannot find.
    expect(view.sources).toMatchObject({ logs: { state: 'expired' }, lake: { state: 'read' } });
    expect(view.sources.lake.detail).toMatch(/before the lake carried trace ids/);
    expect(asked).toEqual([expect.stringContaining(`tenant_id = '${A}' AND trace_id = '${TRACE}'`)]);
    expect(await lakeReads()).toBe(before + 1);
  });

  it('fails only its own source when the tenant\'s scopes cannot be listed, and records nothing it never asked the lake', async () => {
    const before = (await traceRecords()).length;
    const failing = vi.spyOn(host.admin, 'listScopes').mockRejectedValue(new Error('directory unavailable'));
    try {
      const res = await apiWith({ lakeQuery: lakeWith([recent()]), traceDeliveries: 'lake' }).request(
        `/observability/trace?tenantId=${A}&traceId=${TRACE}&at=${at()}&events=lake`,
        { headers: asStaff },
      );
      expect(res.status).toBe(200);
      const view = (await res.json()) as TraceView;
      expect(view.sources.deliveries).toEqual({ state: 'failed', detail: 'directory unavailable' });
      // The log lines need the same list and fail with it; each source still says its own state.
      expect(Object.keys(view.sources)).toEqual(['logs', 'lake', 'broker', 'deliveries']);
    } finally {
      failing.mockRestore();
    }
    expect((await traceRecords()).length).toBe(before);
  });

  it('fails the whole trace loudly on a row outside the tenant, trace or apps, records that the lake answered, and shows none of it', async () => {
    const outside = [
      deliveryRow({ tenant_id: B, at: Date.now() - 9 * 60_000 }),
      deliveryRow({ app: 'shop', at: Date.now() - 9 * 60_000 }),
      deliveryRow({ trace_id: 'f'.repeat(32), at: Date.now() - 9 * 60_000 }),
    ];
    for (const foreign of outside) {
      const before = (await traceRecords()).length;
      const res = await apiWith({ lakeQuery: lakeWith([recent(), foreign]), traceDeliveries: 'lake' }).request(
        `/observability/trace?tenantId=${A}&traceId=${TRACE}&at=${at()}&events=lake`,
        { headers: asTenant },
      );
      // Not a trace with one source failed: no trace at all, and nothing of either row.
      expect(res.status, JSON.stringify(foreign)).toBe(500);
      const body = await res.text();
      for (const leak of [B, 'shop', 'f'.repeat(32), '"hops"']) expect(body).not.toContain(leak);
      const records = await traceRecords();
      expect(records.length).toBe(before + 1);
      expect(records.at(-1)!.resultCount).toBe(0);
    }
  });

  it('answers a lake that could not be asked as this source failed, unlike a mismatch, and records nothing', async () => {
    const before = (await traceRecords()).length;
    const down: LakeQueryEngine = {
      async query(sql) {
        if (sql.includes('kernel.broker_deliveries')) throw new Error('lake query timed out');
        return [];
      },
    };
    const res = await apiWith({ lakeQuery: down, traceDeliveries: 'lake' }).request(
      `/observability/trace?tenantId=${A}&traceId=${TRACE}&at=${at()}&events=lake`,
      { headers: asTenant },
    );
    expect(res.status).toBe(200);
    const view = (await res.json()) as TraceView;
    expect(view.sources).toMatchObject({ logs: { state: 'read' }, lake: { state: 'read' }, deliveries: { state: 'failed', detail: 'lake query timed out' } });
    expect((await traceRecords()).length).toBe(before);
  });
});

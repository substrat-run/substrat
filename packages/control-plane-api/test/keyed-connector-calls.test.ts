import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { SqliteScopeHost } from '@substrat-run/adapter-sqlite';
import {
  assertAllowed,
  credentialBoundFetch,
  isConnectorRefusal,
  runConnectorSweep,
  ulid,
  undeclaredOperations,
  webCryptoSecretBox,
  type ConnectorContext,
  type FetchLike,
  type HostAdmin,
  type ModuleRegistration,
  type OperationHandler,
} from '@substrat-run/kernel';
import {
  connectionId,
  moduleManifest,
  permissionKey,
  platformActorId,
  scopeId,
  tenantId,
  type CommerceChange,
  type ConnectionId,
  type ConnectorScriptCallRequest,
  type DomainEvent,
  type ScopeId,
  type TenantId,
} from '@substrat-run/contracts';
import {
  WOOCOMMERCE_DISPATCHED_EVENTS,
  WOOCOMMERCE_ORDER_COMPLETE_REQUESTED,
  WooCommerceMock,
  runWooCommerceCall,
  woocommerceCredentialSummary,
  woocommerceRequestedConnection,
} from '@substrat-run/connector-woocommerce';
import {
  attributeFailure,
  isTerminalDispatchFailure,
  keyedBindings,
  keyedDispatch,
  keyedInspection,
  keyedScopeState,
  keyedSweeper,
  type KeyedBinding,
  type KeyedConnectorSpec,
} from '../src/index.js';

/**
 * The platform's half of a keyed first-party connector (#3377), with WooCommerce's real code behind
 * the call contract: which connection a binding, a request or an inspection opens (#3219), a scope's
 * own shop kept in that scope (#3201), the landing key a dispatch waits for, and the state a sweep is
 * handed at the keys the connector used to write itself.
 */
const SLUG = 'shop';
const RECORD = permissionKey.parse('commerce:record');
const OPERATION = 'shop/record-commerce';
const actor = platformActorId.parse(ulid());

const SPEC: KeyedConnectorSpec = {
  provider: 'woocommerce',
  serve: (request, io) => runWooCommerceCall(request, io),
  dispatch: { events: WOOCOMMERCE_DISPATCHED_EVENTS, connectionOf: woocommerceRequestedConnection },
};
const bindings = keyedBindings('woocommerce');

/** A shop at `host` selling one product and holding one processing order whose customer is its own. */
const shop = (host: string, id: number, email: string, over: Pick<ConstructorParameters<typeof WooCommerceMock>[0] & object, 'write' | 'rateLimitFirst'> = {}) => {
  const mock = new WooCommerceMock({ storeUrl: `https://${host}`, consumerKey: `ck_${id}`, consumerSecret: `cs_${id}`, ...over });
  const at = '2026-11-02T10:00:00';
  mock.products.push({ id, name: `Product ${id}`, slug: `p-${id}`, permalink: '', type: 'simple', status: 'publish', sku: '', price: '10.00', regular_price: '10.00', sale_price: '', date_modified_gmt: at, date_modified: at });
  const address = { first_name: 'Ada', last_name: email, company: '', address_1: 'Storgatan 1', address_2: '', city: 'Umeå', state: '', postcode: '903 26', country: 'SE' };
  mock.orders.push({
    id: id * 10, number: String(id * 10), status: 'processing', currency: 'SEK', prices_include_tax: true, discount_total: '0.00', shipping_total: '0.00',
    total: '10.00', total_tax: '2.00', customer_id: 7, customer_note: '', billing: { ...address, email, phone: '' }, shipping: address,
    date_created_gmt: at, date_modified: at, date_modified_gmt: at, date_paid_gmt: at, date_completed_gmt: null, line_items: [],
  });
  return mock;
};

/** The app refuses every product from here on; orders still land. */
let refuseProducts: boolean;
let dir: string;
let host: SqliteScopeHost;
let t: TenantId;
let a: ScopeId;
let b: ScopeId;
let landed: { scopeId: string; change: CommerceChange }[];
let shopA: WooCommerceMock;
let shopB: WooCommerceMock;
let fetch: FetchLike;

const into = (s: ScopeId) => landed.filter((l) => l.scopeId === s).map((l) => l.change);

/** A connection to `mock`, keyed on `store`, owned by `owner` when given, granted the landing key on `grantOn`. */
async function connect(mock: WooCommerceMock, store: string | null, opts: { owner?: ScopeId; grantOn?: ScopeId[] } = {}): Promise<ConnectionId> {
  const id = connectionId.parse(ulid());
  await host.admin.createConnection(actor, {
    id, tenantId: t, vertical: SLUG, provider: 'woocommerce', label: store ?? 'store', secret: mock.secret,
    ...(store ? { externalAccountRef: store } : {}), ...(opts.owner ? { ownerScopeId: opts.owner } : {}),
  });
  for (const s of opts.grantOn ?? []) await host.admin.grantToConnection(actor, { connectionId: id, permission: RECORD, node: { tenantId: t, scopeId: s }, grantedBy: actor });
  return id;
}
const row = (id: ConnectionId, store: string | null, owner: ScopeId | null = null) => ({ id, tenantId: t, vertical: SLUG, externalAccountRef: store, ownerScopeId: owner });
const target = (s: ScopeId) => ({ tenantId: t, scopeId: s, vertical: SLUG, operation: OPERATION, permission: RECORD });
const sweep = (id: ConnectionId) => keyedSweeper(SPEC)(host, id, { fetch }) as ReturnType<ReturnType<typeof keyedSweeper>> as Promise<{ found: number; failed: { scopeId: string; error: string }[] }>;

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), 'keyed-connector-calls-'));
  landed = [];
  refuseProducts = false;
  shopA = shop('a.example.com', 1, 'a-customer@example.com');
  shopB = shop('b.example.com', 2, 'b-customer@example.com');
  fetch = (async (input: string, init?: unknown) => (input.startsWith(shopB.storeUrl) ? shopB.fetch : shopA.fetch)(input, init as never)) as unknown as FetchLike;
  host = new SqliteScopeHost({ dir, secretBox: webCryptoSecretBox('k', new Uint8Array(32).fill(7)), fetch });
  const module: ModuleRegistration = {
    manifest: moduleManifest.parse({
      id: '@test/shop', version: '1.0.0', kernelContract: '^0.0.1', permissions: [{ key: RECORD, description: 'land a store record' }],
      events: { emits: [], consumes: [] }, migrations: { journalDir: './migrations', compatibleFrom: '1.0.0' }, attachmentTargets: [], entitlementKey: SLUG,
    }),
    ...undeclaredOperations('a test fixture standing in for the vertical\'s landing operation', {
      [OPERATION]: (async (ctx, input: CommerceChange) => {
        assertAllowed(await ctx.check(RECORD));
        if (refuseProducts && input.record === 'product') throw new Error('this product is refused');
        landed.push({ scopeId: ctx.scopeId, change: input });
        return { ok: true };
      }) as OperationHandler<never, unknown>,
    }),
  };
  host.registerModule(module);
  t = tenantId.parse(ulid());
  a = scopeId.parse(ulid());
  b = scopeId.parse(ulid());
  await host.admin.createTenant(actor, { id: t, slug: 'acme', name: 'Acme' });
  await host.admin.grantEntitlement(actor, t, SLUG);
  for (const s of [a, b]) {
    await host.provisionScope(actor, { tenantId: t, scopeId: s, jurisdiction: 'eu', vertical: SLUG });
    await host.admin.activateScope(actor, t, s);
  }
});

afterEach(async () => {
  await host.close();
  rmSync(dir, { recursive: true, force: true });
});

describe('keyed connector calls — which connection (#3219)', () => {
  it("opens each store's connection by the store its binding or row names, and refuses a row that names another", async () => {
    const connA = await connect(shopA, 'a.example.com', { grantOn: [a] });
    const connB = await connect(shopB, 'b.example.com', { grantOn: [b] });
    await bindings.bind(host, row(connA, 'a.example.com'), target(a));
    // A binding that names no store cannot tell two live connections apart, and lands nothing.
    await bindings.bind(host, row(connB, null), target(b));
    expect((await sweep(connB)).failed).toEqual([{ scopeId: b, error: expect.stringMatching(/multiple live 'woocommerce' connections/), whole: true }]);
    await bindings.bind(host, row(connB, 'b.example.com'), target(b));

    for (const id of [connA, connB]) expect(await sweep(id)).toMatchObject({ found: 1, failed: [] });
    expect(into(a).map((c) => c.connectionId)).toEqual([connA, connA]);
    expect(into(b).map((c) => c.connectionId)).toEqual([connB, connB]);

    const inspection = keyedInspection(SPEC, { fetch });
    expect(await inspection.probe(host, row(connB, 'b.example.com'))).toMatchObject({ ok: true, accountRef: 'b.example.com' });
    expect(woocommerceCredentialSummary(await inspection.secret(host, row(connA, 'a.example.com'))).fields[0]).toMatchObject({ value: 'https://a.example.com' });
    // The row and the store it names must agree: the credential that reads is the connection asked about.
    await expect(inspection.probe(host, row(connB, 'a.example.com'))).rejects.toThrow(/Re-bind/);
    // Verifying is a use: each probe call was recorded against the connection.
    expect((await host.admin.listConnections(actor, { tenantId: t })).find((c) => c.id === connB)?.lastOkAt).not.toBeNull();
  });
});

describe('keyed connector calls — the credential binding (D-81, #3640)', () => {
  it("holds each call to the opened credential's binding beneath the use recorder: a refusal sends nothing and is a failed use", async () => {
    const store = new WooCommerceMock({ storeUrl: 'https://a.example.com', consumerKey: 'ck_0123456789abcdef', consumerSecret: 'cs_0123456789abcdef' });
    const conn = await connect(store, 'a.example.com');
    const sent: string[] = [];
    const egress = (async (input: string, init?: unknown) => (sent.push(input), store.fetch(input, init as never))) as unknown as FetchLike;
    const seen: (string | null)[] = [];
    // A binding naming another store than the one the key reads: every call carrying the key is refused.
    const misbound: KeyedConnectorSpec = {
      ...SPEC,
      guard: (inner, at) => {
        seen.push(at.connectionId);
        const secret = Object.fromEntries(Object.entries(at.secret).filter((e): e is [string, string] => typeof e[1] === 'string'));
        return credentialBoundFetch(inner, { provider: at.provider, secret, bindings: { consumerSecret: { hosts: ['b.example.com'] } } });
      },
    };
    const inspection = keyedInspection(misbound, { fetch: egress });
    // The connector answers a call that failed as an inconclusive verdict, in the refusal's words.
    const refusal = { ok: false, error: expect.stringMatching(/'consumerSecret' may be sent only to b\.example\.com; a GET request to a\.example\.com .*refused before it was sent/) };
    expect(await inspection.probe(host, row(conn, 'a.example.com'))).toMatchObject(refusal);
    expect(await inspection.probeCandidate(store.secret)).toMatchObject(refusal);
    // Each probe's first call, the store's REST index, carries no key and is sent as it always was.
    expect(sent).toEqual(['https://a.example.com/wp-json/wc/v3', 'https://a.example.com/wp-json/wc/v3']);
    expect(seen).toEqual([conn, null]);
    expect((await host.admin.listConnections(actor, { tenantId: t })).find((c) => c.id === conn)).toMatchObject({ lastError: expect.stringMatching(/D-81/) });
  });
});

describe('keyed connector calls — what a probe writes (#3377)', () => {
  it("writes a probe's answered state under the prefix its spec declares, and refuses one outside it, writing nothing", async () => {
    const conn = await connect(shopA, 'a.example.com');
    const answering = (key: string): KeyedConnectorSpec => ({
      ...SPEC,
      probeWrites: 'woocommerce:probe:',
      serve: async (request, io) => {
        const response = await SPEC.serve(request, io);
        return response.ok ? { ...response, state: [{ key, value: { checked: true } }] } : response;
      },
    });

    await keyedInspection(answering('woocommerce:probe:last'), { fetch }).probe(host, row(conn, 'a.example.com'));
    expect(await host.admin.getConnectorState(conn, 'woocommerce:probe:last')).toEqual({ checked: true });

    await expect(keyedInspection(answering('woocommerce:binding:x'), { fetch }).probe(host, row(conn, 'a.example.com'))).rejects.toThrow(/may not write/);
    expect(await host.admin.getConnectorState(conn, 'woocommerce:binding:x')).toBeUndefined();
  });
});

describe('keyed connector calls — a bind over the contract (#3377)', () => {
  /** A connector that answers every bind with `options`, and keeps each call it was made. */
  const binding = (options: Record<string, unknown>) => {
    const calls: ConnectorScriptCallRequest[] = [];
    const spec: KeyedConnectorSpec = {
      provider: 'woocommerce',
      serve: async (request) => (calls.push(request), { ok: true, result: { options }, state: [], uses: [] }),
    };
    return { calls, inspection: keyedInspection(spec, { fetch }) };
  };

  it('refuses a missing key before the connector is called, then binds through it at the provider key, opened by the account', async () => {
    const conn = await connect(shopA, 'a.example.com');
    const { calls, inspection } = binding({});
    await expect(inspection.bind(host, row(conn, 'a.example.com'), target(a))).rejects.toThrow(/does not hold 'commerce:record'/);
    expect(calls).toEqual([]);

    await host.admin.grantToConnection(actor, { connectionId: conn, permission: RECORD, node: { tenantId: t, scopeId: a }, grantedBy: actor });
    const bound = await inspection.bind(host, row(conn, 'a.example.com'), target(a));
    expect(calls).toEqual([
      expect.objectContaining({ role: 'bind', scopeId: a, options: {}, connection: expect.objectContaining({ id: conn, externalAccountRef: 'a.example.com', secret: shopA.secret }) }),
    ]);
    expect(bound).toMatchObject({ ...target(a), externalAccountRef: 'a.example.com' });
    expect(await bindings.read(host.admin, conn, a)).toEqual(bound);
  });

  it('refuses a connector that answers options a keyed binding does not keep, keeping nothing', async () => {
    const conn = await connect(shopA, 'a.example.com', { grantOn: [a] });
    await expect(binding({ folder: 'x' }).inspection.bind(host, row(conn, 'a.example.com'), target(a))).rejects.toThrow(/does not keep/);
    expect(await bindings.read(host.admin, conn, a)).toBeNull();
  });
});

describe("keyed connector calls — a scope's own shop (#3201)", () => {
  it("lands each shop in the scope that owns its connection, and refuses one bound into another scope, reading nothing", async () => {
    const connA = await connect(shopA, 'a.example.com', { owner: a, grantOn: [a] });
    const connB = await connect(shopB, 'b.example.com', { owner: b, grantOn: [b] });
    await bindings.bind(host, row(connA, 'a.example.com', a), target(a));
    await bindings.bind(host, row(connB, 'b.example.com', b), target(b));
    await expect(bindings.bind(host, row(connB, 'b.example.com', b), { ...target(a), grantPreflighted: true })).rejects.toThrow(/own, and lands in that scope alone/);

    for (const id of [connA, connB]) expect(await sweep(id)).toMatchObject({ found: 1, failed: [] });
    expect(JSON.stringify(into(a))).toContain('a-customer@example.com');
    expect(JSON.stringify(into(a))).not.toContain('b-customer@example.com');
    expect(JSON.stringify(into(b))).not.toContain('a-customer@example.com');

    // A binding that got there some other way is refused at the sweep, before the store is asked.
    const stray: KeyedBinding = { ...target(a), externalAccountRef: 'b.example.com', ownerScopeId: b, boundAt: '2026-11-16T00:00:00.000Z' };
    await host.admin.putConnectorState(connB, `woocommerce:binding:${a}`, stray);
    const before = landed.length;
    const swept = await sweep(connB);
    expect(swept.failed).toEqual([{ scopeId: a, error: expect.stringMatching(/is scope .*'s own, and is bound to/), whole: true }]);
    expect(landed.slice(before).every((l) => l.scopeId === b)).toBe(true);
  });
});

describe("keyed connector calls — several bindings of one connection take turns", () => {
  it("starts each pass at the next binding, so one that spends whole passes does not keep the other from being read", async () => {
    // One shop call costs a minute, so a pass holds ten of them; each variable product costs one more.
    let now = Date.parse('2026-11-03T10:00:00Z');
    const products = Array.from({ length: 12 }, (_, i) => 100 + i);
    for (const id of products) {
      const at = `2026-11-02T11:00:${String(id - 100).padStart(2, '0')}`;
      shopA.products.push({ ...shopA.products[0]!, id, name: `Product ${id}`, slug: `p-${id}`, type: 'variable', date_modified_gmt: at, date_modified: at });
      shopA.variations[id] = [];
    }
    const conn = await connect(shopA, 'a.example.com', { grantOn: [a, b] });
    for (const s of [a, b]) await bindings.bind(host, row(conn, 'a.example.com'), target(s));
    const pass = () =>
      runConnectorSweep(host, {
        actor,
        sweepers: { woocommerce: keyedSweeper(SPEC) },
        clock: () => now,
        fetch: (async (input: string, init?: unknown) => {
          now += 60_000;
          return shopA.fetch(input, init as never);
        }) as unknown as FetchLike,
      });

    await pass();
    const started = into(a).length > 0 ? a : b;
    const other = started === a ? b : a;
    const spent = into(started).length;
    expect(into(other)).toEqual([]); // the pass ran out inside the first
    await pass();
    expect(into(other).length).toBeGreaterThan(0);
    expect(into(started)).toHaveLength(spent);

    for (let i = 0; i < 6; i += 1) await pass();
    for (const s of [a, b]) {
      const records = into(s).map((c) => (c.record === 'product' ? `product:${c.productId}` : c.record === 'order' ? `order:${c.orderId}` : c.record));
      // Everything, once: a cut pass resumes after what it landed, so it neither skips nor repeats.
      expect(records.sort()).toEqual([...[1, ...products].map((id) => `product:${id}`), 'order:10'].sort());
    }
  });
});

describe('keyed connector calls — a write-back dispatch', () => {
  const event = (s: ScopeId, connection: string): DomainEvent =>
    ({
      id: ulid(), type: WOOCOMMERCE_ORDER_COMPLETE_REQUESTED, schemaVersion: 1, occurredAt: new Date().toISOString(), tenantId: t, scopeId: s,
      actor: ulid(), entity: { entityType: 'order', entityId: '10' }, piiClass: 'none', payload: { requestId: 'req-1', connectionId: connection, orderId: '10' },
    }) as unknown as DomainEvent;
  const ctx = (s: ScopeId) =>
    ({ admin: host.admin, tenantId: t, scopeId: s, vertical: SLUG, connection: async () => { throw new Error('a keyed dispatch opens by the binding, never by ctx.connection'); } }) as unknown as ConnectorContext;
  const run = (s: ScopeId, connection: string) => keyedDispatch(SPEC, { host, fetch })(ctx(s), event(s, connection));

  it('writes only through a connection bound to the asking scope and holding its key, then lands the record', async () => {
    const conn = await connect(shopA, 'a.example.com');
    // Not bound, or another connection's id: refused for good, before the store is asked anything.
    for (const id of [conn, connectionId.parse(ulid())]) expect(isConnectorRefusal(await run(a, id).catch((e: unknown) => e))).toBe(true);
    expect(shopA.requests).toEqual([]);
    // Bound as the landing pass binds, before the grant: waits, writing nothing.
    await bindings.bind(host, row(conn, 'a.example.com'), { ...target(a), grantPreflighted: true });
    const waiting = await run(a, conn).catch((e: unknown) => e);
    expect(isConnectorRefusal(waiting)).toBe(false);
    expect((waiting as Error).message).toMatch(/does not hold 'commerce:record'/);
    expect(shopA.writes).toEqual([]);

    await host.admin.grantToConnection(actor, { connectionId: conn, permission: RECORD, node: { tenantId: t, scopeId: a }, grantedBy: actor });
    await run(a, conn);
    expect(shopA.writes).toEqual([{ path: '/wp-json/wc/v3/orders/10', body: { status: 'completed' } }]);
    expect(into(a)).toEqual([expect.objectContaining({ record: 'order', orderId: '10', providerStatus: 'completed', connectionId: conn })]);
    // Another event is not the connector's.
    await expect(keyedDispatch(SPEC, { host, fetch })(ctx(a), { ...event(a, conn), type: 'shop.order-placed' })).resolves.toBeUndefined();
  });

  // #3377: WooCommerce answers a failure rather than throwing it, and the platform rethrows the answer as
  // the error the drain reads. The drain asks it two questions (platform-drain's connector handler): is
  // it over (`isTerminalDispatchFailure`, the status) and who refused (`attributeFailure`, #841).
  it("hands the drain the store's refusal and its rate limit from the call's answer, settled as the throw was", async () => {
    shopA = shop('a.example.com', 1, 'a-customer@example.com', { write: false });
    const conn = await connect(shopA, 'a.example.com', { grantOn: [a] });
    await bindings.bind(host, row(conn, 'a.example.com'), { ...target(a), grantPreflighted: true });
    const refused = await run(a, conn).catch((e: unknown) => e);
    expect(refused).toMatchObject({ name: 'ConnectorCallFailed', status: 401, message: expect.stringMatching(/401 woocommerce_rest_cannot_edit/) });
    expect(isTerminalDispatchFailure(refused)).toBe(true);
    expect(attributeFailure(refused)).toEqual({ origin: 'provider', code: null, permission: null });
    expect(isConnectorRefusal(refused)).toBe(true);

    shopA = shop('a.example.com', 1, 'a-customer@example.com', { rateLimitFirst: 1 });
    const limited = await run(a, conn).catch((e: unknown) => e);
    expect(limited).toMatchObject({ name: 'ConnectorCallFailed', status: 429 });
    expect(isTerminalDispatchFailure(limited)).toBe(false);
    expect(attributeFailure(limited)).toEqual({ origin: 'provider', code: null, permission: null });
    expect(isConnectorRefusal(limited)).toBe(false);
    expect(into(a)).toEqual([]);
  });

  it("refuses a scope's own connection bound into another scope", async () => {
    const conn = await connect(shopA, 'a.example.com', { owner: b, grantOn: [a] });
    await host.admin.putConnectorState(conn, `woocommerce:binding:${a}`, { ...target(a), ownerScopeId: b, boundAt: '2026-11-16T00:00:00.000Z' });
    const err = await run(a, conn).catch((e: unknown) => e);
    expect(isConnectorRefusal(err)).toBe(true);
    expect((err as Error).message).toMatch(/own, and writes for that scope alone/);
  });

  // K-68: the request names the connection, so the binding read names the asking scope's tenant, and a
  // hosted directory's refusal of another tenant's connection is the terminal "not bound", not a retry.
  it("reads the binding naming the asking scope's tenant, and refuses another tenant's connection for good", async () => {
    const conn = await connect(shopA, 'a.example.com', { grantOn: [a] });
    await bindings.bind(host, row(conn, 'a.example.com'), { ...target(a), grantPreflighted: true });
    const named: unknown[] = [];
    // Stands in for the hosted directory, which holds a connection to the tenant a call names.
    const admin = (tenant: TenantId) =>
      new Proxy(host.admin, {
        get: (target, key, receiver) =>
          key === 'getConnectorState'
            ? async (id: ConnectionId, k: string, of?: { tenantId: TenantId }) => {
                named.push(of);
                if (of?.tenantId !== t) throw new Error(`connection ${id} does not belong to tenant ${of?.tenantId}`);
                return target.getConnectorState(id, k, of);
              }
            : Reflect.get(target, key, receiver),
      }) as HostAdmin;
    const other = tenantId.parse(ulid());
    const refused = await keyedDispatch(SPEC, { host, fetch })({ ...ctx(a), admin: admin(other), tenantId: other } as ConnectorContext, event(a, conn)).catch((e: unknown) => e);
    expect(isConnectorRefusal(refused)).toBe(true);
    expect((refused as Error).message).toMatch(/is not bound to scope/);
    expect(shopA.writes).toEqual([]);

    await keyedDispatch(SPEC, { host, fetch })({ ...ctx(a), admin: admin(t) } as ConnectorContext, event(a, conn));
    expect(named).toEqual([{ tenantId: other }, { tenantId: t }]);
    expect(shopA.writes).toHaveLength(1);
  });
});

describe('keyed connector calls — the state a sweep is handed', () => {
  /** An admin holding connector state in a map, for the keys alone. */
  const memory = () => {
    const rows = new Map<string, unknown>();
    const admin = {
      getConnectorState: async (_: unknown, key: string) => rows.get(key),
      putConnectorState: async (_: unknown, key: string, value: unknown) => void rows.set(key, value),
      listConnectorState: async (_: unknown, prefix: string) => [...rows].filter(([k]) => k.startsWith(prefix)).map(([key, value]) => ({ key, value })),
      swapConnectorState: async (_: unknown, key: string, expected: unknown, value: unknown) => {
        if (JSON.stringify(rows.get(key)) !== JSON.stringify(expected)) return false;
        rows.set(key, value);
        return true;
      },
    } as unknown as HostAdmin;
    return { rows, admin };
  };
  const C = connectionId.parse(ulid());
  const S = scopeId.parse(ulid());
  const binding: KeyedBinding = { scopeId: S, tenantId: ulid(), vertical: SLUG, operation: OPERATION, permission: RECORD, boundAt: '2026-11-16T00:00:00.000Z' };

  it("keeps a sweep's record on its binding and its other state at the keys the connector wrote, and refuses the platform's namespace", async () => {
    const { rows, admin } = memory();
    rows.set(`woocommerce:binding:${S}`, binding);
    const state = keyedScopeState(admin, 'woocommerce', C, binding);
    await state.put('sync', { caughtUp: true });
    await state.put('seen:products:0', { live: [1], trashed: [] });
    await state.put('seen:products:1', null);
    expect(rows.get(`woocommerce:binding:${S}`)).toEqual({ ...binding, lastSync: { caughtUp: true } });
    expect(rows.get(`woocommerce:seen:${S}:products:0`)).toEqual({ live: [1], trashed: [] });
    expect(await state.get('sync')).toEqual({ caughtUp: true });
    // A deleted key is not listed, and a key is read back without its storage prefix.
    expect(await state.list('seen:products:')).toEqual([{ key: 'seen:products:0', value: { live: [1], trashed: [] } }]);
    await expect(state.put('binding:x', {})).rejects.toThrow(/the platform's/);
    await expect(state.get('cursor')).rejects.toThrow(/<namespace>:<key>/);
  });

  it('writes a record back only over the binding the sweep read, when the provider asks for a compare-and-set', async () => {
    const { rows, admin } = memory();
    rows.set(`shopify:binding:${S}`, binding);
    const state = keyedScopeState(admin, 'shopify', C, binding, 'swap');
    await state.put('sync', { n: 1 });
    await state.put('sync', { n: 2 });
    expect(rows.get(`shopify:binding:${S}`)).toEqual({ ...binding, lastSync: { n: 2 } });
    // Unbound while the pass ran: the tombstone stays, and the pass does not fail for it.
    rows.set(`shopify:binding:${S}`, null);
    await state.put('sync', { n: 3 });
    expect(rows.get(`shopify:binding:${S}`)).toBeNull();
  });
});

describe('keyed connector calls — a sweep that fails partway (the failure back-off)', () => {
  it('is never waited out while orders land, though the app refuses a product every pass', async () => {
    refuseProducts = true;
    const conn = await connect(shopA, 'a.example.com', { grantOn: [a] });
    await bindings.bind(host, row(conn, 'a.example.com'), target(a));
    const sweeper = keyedSweeper(SPEC);
    const answers: unknown[] = [];
    let now = Date.parse('2026-01-05T00:00:00Z');
    for (let pass = 0; pass < 4; pass += 1, now += 15 * 60_000) {
      await runConnectorSweep(host, {
        actor,
        fetch,
        clock: () => now,
        drainRetries: false,
        sweepers: { woocommerce: async (...args) => (answers.push(await sweeper(...args)), answers.at(-1)) },
        recordSweepAttempt: (entry) => host.admin.recordSweepRun(actor, entry),
        connectionLandings: {
          read: async () => ({ kind: 'none' }),
          binders: { woocommerce: { list: (h, c) => bindings.list(h, c.id), bind: async () => undefined } },
        },
      });
    }
    expect(into(a).map((c) => c.record)).toContain('order');
    expect(answers).toHaveLength(4);
    // The sweeper still reads its binding as failed whole: what the pass goes on is its own door.
    expect(answers[1]).toMatchObject({ failed: [{ scopeId: a, whole: true }] });
  });
});

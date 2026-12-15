import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { SqliteScopeHost, devConnectorNetwork } from '@substrat-run/adapter-sqlite';
import {
  INERT_SCOPE_REASON,
  assertAllowed,
  isPrimaryScope,
  previewScopeSlug,
  ulid,
  undeclaredOperations,
  webCryptoSecretBox,
  type FetchLike,
  type ModuleRegistration,
  type OperationHandler,
  type PlatformRequestHandler,
} from '@substrat-run/kernel';
import {
  connectionId,
  moduleManifest,
  permissionKey,
  platformActorId,
  platformRequestId,
  principalId,
  connectorRecording,
  scopeId,
  scrubRecording,
  tenantId,
  type CommerceChange,
  type ConnectionId,
  type EnvironmentEffects,
  type PlatformRequest,
  type ScopeId,
  type TenantId,
} from '@substrat-run/contracts';
import {
  WOOCOMMERCE_DISPATCHED_EVENTS,
  WOOCOMMERCE_ORDER_COMPLETE_REQUESTED,
  WooCommerceMock,
  runWooCommerceCall,
  woocommerceRequestedConnection,
} from '@substrat-run/connector-woocommerce';
import {
  ENVIRONMENT_FIRST_PARTY_DISPATCH_REFUSAL,
  connectorDispatchHandler,
  drainScopePlatformRequests,
  keyedBindings,
  keyedDispatch,
  type KeyedConnectorSpec,
  type VerticalClient,
} from '../src/index.js';

/**
 * D-83, #3530 step 6: a first-party connector's routed dispatch through a named environment's OWN
 * connection. WooCommerce's write-back (`connector:woocommerce`) is the one path opened: an install's
 * event goes through the tenant's connection exactly as before, and the scope of an environment given
 * connections of its own writes through a shop its scope owns, never production's. Held against a
 * real directory, whose `connectionReach` decides the reach the drain hands the handler, with the
 * control plane's wiring: the drain admits the kind for `own`, and the handler picks the dispatch.
 */
describe("a first-party connector's routed dispatch through an environment's own connection (#3530 step 6)", () => {
  const SLUG = 'acme-stores';
  const ENV = 'sandbox';
  const KIND = 'connector:woocommerce';
  const RECORD = permissionKey.parse('commerce:record');
  const OPERATION = 'stores/record-commerce';
  const actor = platformActorId.parse(ulid());
  const SPEC: KeyedConnectorSpec = {
    provider: 'woocommerce',
    serve: (request, io) => runWooCommerceCall(request, io),
    dispatch: { events: WOOCOMMERCE_DISPATCHED_EVENTS, connectionOf: woocommerceRequestedConnection },
  };
  const bindings = keyedBindings('woocommerce');

  let dir: string;
  let host: SqliteScopeHost;
  let t: TenantId;
  let install: ScopeId;
  let env: ScopeId;
  let production: WooCommerceMock;
  let sandbox: WooCommerceMock;
  let landed: { scopeId: string; change: CommerceChange }[];

  /** A shop holding one processing order, 10. */
  const shop = (at: string, n: number) => {
    const mock = new WooCommerceMock({ storeUrl: `https://${at}`, consumerKey: `ck_${n}`, consumerSecret: `cs_${n}` });
    const when = '2026-11-02T10:00:00';
    const address = { first_name: 'Ada', last_name: at, company: '', address_1: 'Storgatan 1', address_2: '', city: 'Umeå', state: '', postcode: '903 26', country: 'SE' };
    mock.orders.push({
      id: 10, number: '10', status: 'processing', currency: 'SEK', prices_include_tax: true, discount_total: '0.00', shipping_total: '0.00',
      total: '10.00', total_tax: '2.00', customer_id: 7, customer_note: '', billing: { ...address, email: `ada@${at}`, phone: '' }, shipping: address,
      date_created_gmt: when, date_modified: when, date_modified_gmt: when, date_paid_gmt: when, date_completed_gmt: null, line_items: [],
    });
    return mock;
  };

  /** A connection to `mock`, owned by `owner` when given, granted the landing key and bound on `on`. */
  const connect = async (mock: WooCommerceMock, store: string, on: ScopeId, owner?: ScopeId): Promise<ConnectionId> => {
    const id = connectionId.parse(ulid());
    await host.admin.createConnection(actor, {
      id, tenantId: t, vertical: SLUG, provider: 'woocommerce', label: store, secret: mock.secret, externalAccountRef: store, ...(owner ? { ownerScopeId: owner } : {}),
    });
    await host.admin.grantToConnection(actor, { connectionId: id, permission: RECORD, node: { tenantId: t, scopeId: on }, grantedBy: actor });
    await bindings.bind(host, { id, externalAccountRef: store, ownerScopeId: owner ?? null }, { tenantId: t, scopeId: on, vertical: SLUG, operation: OPERATION, permission: RECORD });
    return id;
  };

  const intent = (s: ScopeId, connection: ConnectionId): PlatformRequest => ({
    id: platformRequestId.parse(ulid()),
    kind: KIND,
    payload: {
      executorId: 'woocommerce',
      event: {
        id: ulid(), type: WOOCOMMERCE_ORDER_COMPLETE_REQUESTED, schemaVersion: 1, occurredAt: new Date().toISOString(), tenantId: t, scopeId: s,
        actor: { system: 'stores' }, entity: { entityType: 'order', entityId: '10' }, piiClass: 'none',
        payload: { requestId: `req-${ulid()}`, connectionId: connection, orderId: '10' },
      },
    },
    requestedBy: principalId.parse(ulid()),
    status: 'pending',
    attempts: 0,
    lastError: null,
    result: null,
    requestedAt: new Date().toISOString() as PlatformRequest['requestedAt'],
    settledAt: null,
  });

  /** The control plane's wiring: production's dispatch, and the one held to a scope's own. */
  const handler = (own = true, fetch: FetchLike = fetchFor()): PlatformRequestHandler =>
    connectorDispatchHandler({
      host,
      connector: keyedDispatch(SPEC, { host, fetch: fetchFor() }),
      ...(own ? { ownConnector: keyedDispatch(SPEC, { host, fetch }, { own: true }) } : {}),
    });
  const fetchFor = (): FetchLike =>
    (async (input: string, init?: unknown) => (input.startsWith(sandbox.storeUrl) ? sandbox.fetch : production.fetch)(input, init as never)) as unknown as FetchLike;

  /** One drain of `s` as the control plane runs it: the reach read from the directory for a non-install. */
  const drain = async (s: ScopeId, pending: PlatformRequest[], opts: { own?: boolean; fetch?: FetchLike } = {}) => {
    const rec = (await host.admin.getScopeRecord(actor, t, s))!;
    const reach = isPrimaryScope(rec) ? undefined : await host.admin.connectionReach(actor, t, s);
    const settled = new Map<string, { status: string; lastError?: string | null }>();
    await drainScopePlatformRequests(
      {
        listPlatformRequests: async () => pending,
        settlePlatformRequest: async (_t: unknown, _s: unknown, id: string, o: { status: string; lastError?: string | null }) => void settled.set(id, o),
      } as unknown as Pick<VerticalClient, 'listPlatformRequests' | 'settlePlatformRequest'>,
      {
        tenantId: t, scopeId: s, vertical: SLUG, scope: { kind: rec.kind, forkedFrom: rec.forkedFrom },
        lifecycle: { scope: 'active', tenant: 'active' }, ...(reach ? { reach } : {}),
      },
      { [KIND]: handler(opts.own ?? true, opts.fetch) },
      { ownConnectionKind: (k) => k === KIND },
    );
    return pending.map((p) => settled.get(p.id));
  };
  const into = (s: ScopeId) => landed.filter((l) => l.scopeId === s).map((l) => l.change);
  const choose = (value: EnvironmentEffects) => host.admin.setEnvironmentEffects(actor, { tenantId: t, vertical: SLUG, name: ENV }, value);

  beforeEach(async () => {
    dir = mkdtempSync(join(tmpdir(), 'environment-first-party-dispatch-'));
    landed = [];
    production = shop('shop.example.com', 1);
    sandbox = shop('sandbox.example.com', 2);
    host = new SqliteScopeHost({ dir, secretBox: webCryptoSecretBox('k', new Uint8Array(32).fill(7)), fetch: fetchFor() });
    host.registerModule({
      manifest: moduleManifest.parse({
        id: '@acme/stores', version: '1.0.0', kernelContract: '^0.0.1', permissions: [{ key: RECORD, description: 'land a store record' }],
        events: { emits: [], consumes: [] }, migrations: { journalDir: './migrations', compatibleFrom: '1.0.0' }, attachmentTargets: [], entitlementKey: SLUG,
      }),
      ...undeclaredOperations("a test fixture standing in for the vertical's landing operation", {
        [OPERATION]: (async (ctx, input: CommerceChange) => {
          assertAllowed(await ctx.check(RECORD));
          landed.push({ scopeId: ctx.scopeId, change: input });
          return { ok: true };
        }) as OperationHandler<never, unknown>,
      }),
    } satisfies ModuleRegistration);
    t = tenantId.parse(ulid());
    install = scopeId.parse(ulid());
    env = scopeId.parse(ulid());
    await host.admin.createTenant(actor, { id: t, slug: `acme-${t.slice(-6).toLowerCase()}`, name: 'Acme' });
    await host.admin.grantEntitlement(actor, t, SLUG);
    await host.admin.registerVertical(actor, { slug: SLUG, name: 'Acme Stores', source: 'builtin' });
    // An install provisioned the way one is today, and a named environment over a pinned preview
    // forked from it, the way `preview create --tag sandbox --ttl none` and `environment add` make one.
    await host.provisionScope(actor, { tenantId: t, scopeId: install, vertical: SLUG });
    await host.provisionScope(actor, {
      tenantId: t, scopeId: env, vertical: SLUG, kind: 'preview', slug: previewScopeSlug(SLUG, ENV), forkedFrom: install, forkedAt: new Date().toISOString(),
    });
    for (const s of [install, env]) await host.admin.activateScope(actor, t, s);
    await host.admin.defineEnvironment(actor, { tenantId: t, vertical: SLUG, name: ENV });
  });

  afterEach(async () => {
    await host.close();
    rmSync(dir, { recursive: true, force: true });
  });

  it("dispatches an install's event through the tenant's connection, as before, whatever an environment beside it was given", async () => {
    const tenants = await connect(production, 'shop.example.com', install);
    expect(await host.admin.connectionReach(actor, t, install)).toBe('all');

    expect(await drain(install, [intent(install, tenants)])).toEqual([expect.objectContaining({ status: 'done' })]);
    await choose('own-connections');
    expect(await drain(install, [intent(install, tenants)])).toEqual([expect.objectContaining({ status: 'done' })]);
    await choose('none');
    // A drain wired without the own-connection dispatch (any provider but WooCommerce) is no different for it.
    expect(await drain(install, [intent(install, tenants)], { own: false })).toEqual([expect.objectContaining({ status: 'done' })]);

    // Completed once (a completed order is not written again), each request landed in the install.
    expect(production.writes).toEqual([{ path: '/wp-json/wc/v3/orders/10', body: { status: 'completed' } }]);
    expect(into(install).length).toBeGreaterThan(0);
    expect(into(install).every((c) => c.connectionId === tenants)).toBe(true);
    expect(sandbox.requests).toEqual([]);
  });

  it("writes an environment's event through its own shop alone once it was given connections of its own, and never production's", async () => {
    // Production's connection, and a binding of it planted on the environment's scope as no door would
    // bind it: a fall-back to it below would be seen.
    const tenants = await connect(production, 'shop.example.com', install);
    await host.admin.grantToConnection(actor, { connectionId: tenants, permission: RECORD, node: { tenantId: t, scopeId: env }, grantedBy: actor });
    await bindings.bind(host, { id: tenants, externalAccountRef: 'shop.example.com', ownerScopeId: null }, { tenantId: t, scopeId: env, vertical: SLUG, operation: OPERATION, permission: RECORD, grantPreflighted: true });
    const own = await connect(sandbox, 'sandbox.example.com', env, env);

    // No choice made: inert, as every preview, through either connection.
    expect(await host.admin.connectionReach(actor, t, env)).toBe('none');
    expect(await drain(env, [intent(env, own), intent(env, tenants)])).toEqual([
      expect.objectContaining({ status: 'failed', lastError: INERT_SCOPE_REASON }),
      expect.objectContaining({ status: 'failed', lastError: INERT_SCOPE_REASON }),
    ]);

    await choose('own-connections');
    expect(await host.admin.connectionReach(actor, t, env)).toBe('own');
    // Its own: written to its own shop, and landed in its own scope.
    expect(await drain(env, [intent(env, own)])).toEqual([expect.objectContaining({ status: 'done' })]);
    expect(sandbox.writes).toEqual([{ path: '/wp-json/wc/v3/orders/10', body: { status: 'completed' } }]);
    expect(into(env)).toEqual([expect.objectContaining({ record: 'order', orderId: '10', providerStatus: 'completed', connectionId: own })]);
    // Production's, though bound and granted on the scope: refused for good, and its shop is never asked.
    expect(await drain(env, [intent(env, tenants)])).toEqual([
      expect.objectContaining({ status: 'failed', lastError: expect.stringContaining("is the tenant's, which is production's") }),
    ]);
    // A binding that claims the scope owns production's connection opens nothing it names.
    await bindings.unbind(host, tenants, env);
    await host.admin.putConnectorState(tenants, `woocommerce:binding:${env}`, {
      tenantId: t, scopeId: env, vertical: SLUG, operation: OPERATION, permission: RECORD, externalAccountRef: 'shop.example.com', ownerScopeId: env, boundAt: new Date().toISOString(),
    });
    expect(await drain(env, [intent(env, tenants)])).toEqual([expect.objectContaining({ status: 'pending' })]);
    expect(production.requests).toEqual([]);

    // A provider wired with no own-connection dispatch is refused, never sent through its production one.
    expect(await drain(env, [intent(env, own)], { own: false })).toEqual([
      expect.objectContaining({ status: 'failed', lastError: ENVIRONMENT_FIRST_PARTY_DISPATCH_REFUSAL }),
    ]);

    // Taken back: inert again at once, its own connection kept and not reached.
    await choose('none');
    expect(await drain(env, [intent(env, own)])).toEqual([expect.objectContaining({ status: 'failed', lastError: INERT_SCOPE_REASON })]);
    expect(sandbox.writes).toHaveLength(1);
    expect(production.requests).toEqual([]);
    expect(into(install)).toEqual([]);
  });

  it("answers an environment's write-back from its recording, landing what the provider once said and asking no shop (D-93 Q4)", async () => {
    const own = await connect(sandbox, 'sandbox.example.com', env, env);
    // Recorded once against the sandbox shop, as `substrat dev --connectors record` records, and scrubbed.
    await choose('own-connections');
    // The recorder reads an answer's bytes, which the mock shop's partial response has none of.
    const shop: FetchLike = async (input, init) => {
      const answer = await fetchFor()(input, init);
      return new Response(await answer.text(), { status: answer.status });
    };
    const network = devConnectorNetwork({ dataDir: dir, mode: 'record', fetch: shop });
    expect(await drain(env, [intent(env, own)], { fetch: network.fetch })).toEqual([expect.objectContaining({ status: 'done' })]);
    const recording = scrubRecording(connectorRecording.parse(JSON.parse(readFileSync(network.file!, 'utf8'))), { secrets: ['ck_2', 'cs_2'] });
    const asked = sandbox.requests.length;
    const first = into(env);
    expect(first).toHaveLength(1);
    landed = [];

    // Chosen with no recording: refused for good, and no shop is asked.
    await choose('recorded-connections');
    expect(await drain(env, [intent(env, own)])).toEqual([
      expect.objectContaining({ status: 'failed', lastError: expect.stringContaining("the environment 'sandbox' holds no recording for woocommerce") }),
    ]);

    await host.admin.setEnvironmentConnectorRecording(actor, { tenantId: t, vertical: SLUG, name: ENV }, 'woocommerce', recording);
    expect(await drain(env, [intent(env, own)])).toEqual([expect.objectContaining({ status: 'done' })]);
    expect(into(env)).toEqual([expect.objectContaining({ record: 'order', orderId: '10', providerStatus: 'completed', connectionId: own })]);
    // An order the recording never saw.
    const other = intent(env, own);
    (other.payload as { event: { payload: { orderId: string } } }).event.payload.orderId = '11';
    expect(await drain(env, [other])).toEqual([expect.objectContaining({ status: 'failed', lastError: expect.stringContaining('has no recorded answer for') })]);
    expect(sandbox.requests).toHaveLength(asked);
    expect(production.requests).toEqual([]);
  });
});

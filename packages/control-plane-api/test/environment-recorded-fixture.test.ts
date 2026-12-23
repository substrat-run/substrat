import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { SqliteScopeHost, devConnectorNetwork } from '@substrat-run/adapter-sqlite';
import {
  assertAllowed,
  ulid,
  previewScopeSlug,
  undeclaredOperations,
  webCryptoSecretBox,
  type FetchLike,
  type ModuleRegistration,
  type OperationHandler,
  type PlatformRequestHandler,
} from '@substrat-run/kernel';
import {
  connectionId,
  connectorRecording,
  moduleManifest,
  permissionKey,
  platformActorId,
  platformRequestId,
  principalId,
  scopeId,
  scrubRecording,
  tenantId,
  type CommerceChange,
  type ConnectionId,
  type PlatformRequest,
  type ScopeId,
  type TenantId,
} from '@substrat-run/contracts';
import {
  WOOCOMMERCE_DISPATCHED_EVENTS,
  WOOCOMMERCE_ORDER_COMPLETE_REQUESTED,
  WooCommerceMock,
  runWooCommerceCall,
  woocommerceOrderCompleteRequested,
  woocommerceRequestedConnection,
} from '@substrat-run/connector-woocommerce';
import { connectorDispatchHandler, drainScopePlatformRequests, keyedBindings, keyedDispatch, type KeyedConnectorSpec, type VerticalClient } from '../src/index.js';

/**
 * `examples/environment-recorded` (D-93 Q4): the proof a person runs on a deployed TEST, run here as far
 * as a local host goes. Two named environments of one app, both given `recorded-connections`; one holds
 * the fixture's checked-in recording of the store connector's calls and the other holds none. The same
 * order-completion request, the one the fixture's `fixture/complete-order` emits, is ANSWERED in the first
 * and REFUSED in the second, and no store is asked in either: the mock store records every request it
 * receives, and the assertions read that it received none.
 *
 * What it does not run, and a deployed push does: the fixture's own module, routes and page (an app built
 * from published packages), the control plane's HTTP doors the routes call, and the router.
 */
const FIXTURE = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..', 'examples', 'environment-recorded');
const STORE = 'shop.invalid';

describe("a recorded connection answers a connector call from its environment's recording, and an environment with none refuses it (D-93 Q4)", () => {
  const SLUG = 'environment-recorded';
  const KIND = 'connector:woocommerce';
  const RECORD = permissionKey.parse('commerce:record');
  const OPERATION = 'fixture/record-commerce';
  const actor = platformActorId.parse(ulid());
  const SPEC: KeyedConnectorSpec = {
    provider: 'woocommerce',
    serve: (request, io) => runWooCommerceCall(request, io),
    dispatch: { events: WOOCOMMERCE_DISPATCHED_EVENTS, connectionOf: woocommerceRequestedConnection },
  };
  const bindings = keyedBindings('woocommerce');
  const recordingFile = join(FIXTURE, 'recordings', 'woocommerce.json');

  let dir: string;
  let host: SqliteScopeHost;
  let t: TenantId;
  let install: ScopeId;
  let landed: { scopeId: string; change: CommerceChange }[];
  /** The store the recording was made against, and the one a call would reach if anything were sent. */
  let store: WooCommerceMock;
  const envs = new Map<string, { scope: ScopeId; connection: ConnectionId }>();

  /** The store: one processing order, 10, as the recording's author's store held it. Invented data. */
  const shop = () => {
    const mock = new WooCommerceMock({ storeUrl: `https://${STORE}`, consumerKey: 'ck_invented', consumerSecret: 'cs_invented' });
    const when = '2026-11-02T10:00:00';
    const address = { first_name: 'Ada', last_name: 'Example', company: '', address_1: 'Storgatan 1', address_2: '', city: 'Umeå', state: '', postcode: '903 26', country: 'SE' };
    mock.orders.push({
      id: 10, number: '10', status: 'processing', currency: 'SEK', prices_include_tax: true, discount_total: '0.00', shipping_total: '0.00',
      total: '10.00', total_tax: '2.00', customer_id: 7, customer_note: '', billing: { ...address, email: 'ada@example.invalid', phone: '' }, shipping: address,
      date_created_gmt: when, date_modified: when, date_modified_gmt: when, date_paid_gmt: when, date_completed_gmt: null, line_items: [],
    });
    return mock;
  };

  const intent = (s: ScopeId, connection: ConnectionId, orderId = '10'): PlatformRequest => ({
    id: platformRequestId.parse(ulid()),
    kind: KIND,
    payload: {
      executorId: 'woocommerce',
      event: {
        id: ulid(), type: WOOCOMMERCE_ORDER_COMPLETE_REQUESTED, schemaVersion: 1, occurredAt: new Date().toISOString(), tenantId: t, scopeId: s,
        actor: { system: SLUG }, entity: { entityType: 'order', entityId: orderId }, piiClass: 'none',
        // What `fixture/complete-order` emits: the request id, the scope's one connection and the order.
        payload: woocommerceOrderCompleteRequested.parse({ requestId: `req-${ulid()}`, connectionId: connection, orderId }),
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

  /** The control plane's wiring: the drain hands a named environment's request to the own-connection dispatch. */
  const handler = (): PlatformRequestHandler =>
    connectorDispatchHandler({
      host,
      connector: keyedDispatch(SPEC, { host, fetch: store.fetch }),
      ownConnector: keyedDispatch(SPEC, { host, fetch: store.fetch }, { own: true }),
    });

  const drain = async (s: ScopeId, pending: PlatformRequest[]) => {
    const rec = (await host.admin.getScopeRecord(actor, t, s))!;
    const reach = await host.admin.connectionReach(actor, t, s);
    const settled = new Map<string, { status: string; lastError?: string | null }>();
    await drainScopePlatformRequests(
      {
        listPlatformRequests: async () => pending,
        settlePlatformRequest: async (_t: unknown, _s: unknown, id: string, o: { status: string; lastError?: string | null }) => void settled.set(id, o),
      } as unknown as Pick<VerticalClient, 'listPlatformRequests' | 'settlePlatformRequest'>,
      {
        tenantId: t, scopeId: s, vertical: SLUG, scope: { kind: rec.kind, forkedFrom: rec.forkedFrom },
        lifecycle: { scope: 'active', tenant: 'active' }, reach,
      },
      { [KIND]: handler() },
      { ownConnectionKind: (k) => k === KIND },
    );
    return pending.map((p) => settled.get(p.id));
  };

  /** What `substrat preview create --tag <name> --ttl none` and `environment add <name>` leave, effects chosen. */
  const environment = async (name: string) => {
    const scope = scopeId.parse(ulid());
    await host.provisionScope(actor, {
      tenantId: t, scopeId: scope, vertical: SLUG, kind: 'preview', slug: previewScopeSlug(SLUG, name), forkedFrom: install, forkedAt: new Date().toISOString(),
    });
    await host.admin.activateScope(actor, t, scope);
    await host.admin.defineEnvironment(actor, { tenantId: t, vertical: SLUG, name });
    await host.admin.setEnvironmentEffects(actor, { tenantId: t, vertical: SLUG, name }, 'recorded-connections');
    // The scope's own connection, stored with the fixture's invented key, granted the landing key and bound on request.
    const id = connectionId.parse(ulid());
    await host.admin.createConnection(actor, {
      id, tenantId: t, vertical: SLUG, provider: 'woocommerce', label: name, secret: store.secret, externalAccountRef: STORE, ownerScopeId: scope,
    });
    await host.admin.grantToConnection(actor, { connectionId: id, permission: RECORD, node: { tenantId: t, scopeId: scope }, grantedBy: actor });
    await bindings.bind(host, { id, externalAccountRef: STORE, ownerScopeId: scope }, { tenantId: t, scopeId: scope, vertical: SLUG, operation: OPERATION, permission: RECORD });
    envs.set(name, { scope, connection: id });
    return envs.get(name)!;
  };

  const into = (s: ScopeId) => landed.filter((l) => l.scopeId === s).map((l) => l.change);

  beforeEach(async () => {
    dir = mkdtempSync(join(tmpdir(), 'environment-recorded-'));
    landed = [];
    envs.clear();
    store = shop();
    host = new SqliteScopeHost({ dir, secretBox: webCryptoSecretBox('k', new Uint8Array(32).fill(7)), fetch: store.fetch });
    host.registerModule({
      manifest: moduleManifest.parse({
        id: '@fixture/environment-recorded', version: '0.0.1', kernelContract: '^0.0.1', permissions: [{ key: RECORD, description: 'land a store record' }],
        events: { emits: [], consumes: [] }, migrations: { journalDir: './migrations', compatibleFrom: '0.0.1' }, attachmentTargets: [], entitlementKey: SLUG,
      }),
      ...undeclaredOperations("a test standing in for the fixture's landing operation", {
        [OPERATION]: (async (ctx, input: CommerceChange) => {
          assertAllowed(await ctx.check(RECORD));
          landed.push({ scopeId: ctx.scopeId, change: input });
          return { ok: true };
        }) as OperationHandler<never, unknown>,
      }),
    } satisfies ModuleRegistration);
    t = tenantId.parse(ulid());
    install = scopeId.parse(ulid());
    await host.admin.createTenant(actor, { id: t, slug: `acme-${t.slice(-6).toLowerCase()}`, name: 'Acme' });
    await host.admin.grantEntitlement(actor, t, SLUG);
    await host.admin.registerVertical(actor, { slug: SLUG, name: 'Environment recorded', source: 'builtin' });
    await host.provisionScope(actor, { tenantId: t, scopeId: install, vertical: SLUG });
    await host.admin.activateScope(actor, t, install);
  });

  afterEach(async () => {
    await host.close();
    rmSync(dir, { recursive: true, force: true });
  });

  it('the checked-in recording is what the store connector makes of a completion, scrubbed (the file a person sets is not hand-edited)', async () => {
    // Recorded as `substrat dev --connectors record` records: against the mock store, then scrubbed.
    const a = await environment('answered');
    await host.admin.setEnvironmentEffects(actor, { tenantId: t, vertical: SLUG, name: 'answered' }, 'own-connections');
    const keep: FetchLike = async (input, init) => {
      const answer = await store.fetch(input, init);
      return new Response(await answer.text(), { status: answer.status });
    };
    const network = devConnectorNetwork({ dataDir: dir, mode: 'record', fetch: keep });
    const recording = new Map<string, FetchLike>([[a.scope, network.fetch]]);
    const recorded = connectorDispatchHandler({
      host,
      connector: keyedDispatch(SPEC, { host, fetch: store.fetch }),
      ownConnector: keyedDispatch(SPEC, { host, fetch: recording.get(a.scope)! }, { own: true }),
    });
    const rec = (await host.admin.getScopeRecord(actor, t, a.scope))!;
    const settled: string[] = [];
    await drainScopePlatformRequests(
      { listPlatformRequests: async () => [intent(a.scope, a.connection)], settlePlatformRequest: async (_t: unknown, _s: unknown, _id: string, o: { status: string }) => void settled.push(o.status) } as unknown as Pick<VerticalClient, 'listPlatformRequests' | 'settlePlatformRequest'>,
      { tenantId: t, scopeId: a.scope, vertical: SLUG, scope: { kind: rec.kind, forkedFrom: rec.forkedFrom }, lifecycle: { scope: 'active', tenant: 'active' }, reach: 'own' },
      { [KIND]: recorded },
      { ownConnectionKind: (k) => k === KIND },
    );
    expect(settled).toEqual(['done']);
    const fresh = scrubRecording(connectorRecording.parse(JSON.parse(readFileSync(network.file!, 'utf8'))), { secrets: ['ck_invented', 'cs_invented'] });
    expect(JSON.parse(readFileSync(recordingFile, 'utf8'))).toEqual(JSON.parse(JSON.stringify(fresh)));
  });

  it('answers the request in the environment that holds the recording, and refuses it in the one that holds none, sending nothing in either', async () => {
    const a = await environment('answered');
    const b = await environment('refused');
    // What `substrat environment connector-recording answered woocommerce recordings/woocommerce.json` stores.
    await host.admin.setEnvironmentConnectorRecording(actor, { tenantId: t, vertical: SLUG, name: 'answered' }, 'woocommerce', connectorRecording.parse(JSON.parse(readFileSync(recordingFile, 'utf8'))));
    expect(await host.admin.connectionReach(actor, t, a.scope)).toBe('own');
    expect(store.requests).toEqual([]);

    // A: answered from the recording, and the order lands as the store once said it stood.
    expect(await drain(a.scope, [intent(a.scope, a.connection)])).toEqual([expect.objectContaining({ status: 'done' })]);
    expect(into(a.scope)).toEqual([expect.objectContaining({ record: 'order', orderId: '10', providerStatus: 'completed', connectionId: a.connection })]);

    // A, an order the recording has no answer for: refused the same way, for good.
    expect(await drain(a.scope, [intent(a.scope, a.connection, '11')])).toEqual([
      expect.objectContaining({ status: 'failed', lastError: expect.stringContaining('has no recorded answer for') }),
    ]);

    // B: the same request, the same credential, no recording: refused in the platform's words, landing nothing.
    expect(await drain(b.scope, [intent(b.scope, b.connection)])).toEqual([
      expect.objectContaining({ status: 'failed', lastError: expect.stringContaining(`the environment 'refused' holds no recording for woocommerce, so a GET to ${STORE} is not sent anywhere`) }),
    ]);
    expect(into(b.scope)).toEqual([]);

    // Nothing was sent to the store, in either: it received no request, and its order was never written.
    expect(store.requests).toEqual([]);
    expect(store.writes).toEqual([]);
    // And the install, which is production, was never reached.
    expect(into(install)).toEqual([]);
  });
});

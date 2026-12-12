import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { devConnectorProfiles, SqliteScopeHost } from '@substrat-run/adapter-sqlite';
import { assertAllowed, ulid, undeclaredOperations, webCryptoSecretBox, type FetchLike, type ModuleRegistration, type OperationHandler } from '@substrat-run/kernel';
import { moduleManifest, permissionKey, platformActorId, principalId, scopeId, tenantId, type ConnectorRecording, type ScopeId } from '@substrat-run/contracts';
import { bindPlanimaScope, PLANIMA_CONNECTION_GRANTS, PlanimaMock, planimaConnectionBindings, runPlanimaCall } from '@substrat-run/connector-planima';
import { runWooCommerceCall, WOOCOMMERCE_DISPATCHED_EVENTS, WOOCOMMERCE_ORDER_COMPLETE_REQUESTED, WooCommerceMock, woocommerceRequestedConnection } from '@substrat-run/connector-woocommerce';
import { devConnectorPlatform, keyedBindings, keyedDispatch, sweepFirstPartyConnection, type DevPlatformConnector, type DevPlatformConnectors, type KeyedConnectorSpec } from '../src/index.js';

/**
 * A platform connector in a local run (D-93 Q2): the real connector under the control plane's own
 * drivers, answered by a mock profile. The live network throws, so a call that left the run is red.
 */
const SLUG = 'acme-docs';
const LAND = permissionKey.parse('docs:land');
const staff = platformActorId.parse(ulid());

const planima: DevPlatformConnector = {
  provider: 'planima',
  label: 'Planima',
  grants: PLANIMA_CONNECTION_GRANTS,
  serve: async (request, { fetch }) => {
    const answer = await runPlanimaCall(request, { fetch });
    if (answer.status !== 200) throw new Error(answer.body.error);
    return answer.body;
  },
  bind: (door, target) => bindPlanimaScope(door, target),
  sweep: ({ host, fetch }, row) =>
    sweepFirstPartyConnection(host, row.id, 'planima', { fetch }, { bindings: planimaConnectionBindings, config: {}, serve: planima.serve }),
};

const wooSpec: KeyedConnectorSpec = {
  provider: 'woocommerce',
  serve: (request, io) => runWooCommerceCall(request, io),
  dispatch: { events: WOOCOMMERCE_DISPATCHED_EVENTS, connectionOf: woocommerceRequestedConnection },
};

let dir: string;
let host: SqliteScopeHost;
let a: ScopeId;
let b: ScopeId;
let landed: { scopeId: string; input: unknown }[];
let live: ReturnType<typeof vi.fn>;
let held: { entered: () => void; until: Promise<void>; left: () => void };
let lines: string[];
const t = tenantId.parse(ulid());

const docs: ModuleRegistration = {
  manifest: moduleManifest.parse({
    id: '@acme/docs',
    version: '1.0.0',
    kernelContract: '^0.0.1',
    permissions: [{ key: LAND, description: 'land a record' }],
    events: { emits: [{ type: WOOCOMMERCE_ORDER_COMPLETE_REQUESTED, schemaVersion: 1 }], consumes: [] },
    migrations: { journalDir: './migrations', compatibleFrom: '1.0.0' },
    attachmentTargets: [],
    entitlementKey: 'docs',
  }),
  ...undeclaredOperations('a test fixture standing in for the app', {
    'docs/land': (async (ctx, input: unknown) => {
      assertAllowed(await ctx.check(LAND));
      landed.push({ scopeId: ctx.scopeId, input });
    }) as OperationHandler<never, unknown>,
    'docs/hold': (async (ctx) => {
      assertAllowed(await ctx.check(LAND));
      held.entered();
      await held.until;
      held.left();
    }) as OperationHandler<never, unknown>,
    'docs/complete': (async (ctx, payload: { orderId: string }) => {
      assertAllowed(await ctx.check(LAND));
      ctx.emit({ type: WOOCOMMERCE_ORDER_COMPLETE_REQUESTED, schemaVersion: 1, entity: { entityType: 'order', entityId: payload.orderId }, piiClass: 'none', payload });
    }) as OperationHandler<never, unknown>,
  }),
};

const platformOf = (platform: DevPlatformConnectors) =>
  devConnectorPlatform({
    host,
    actor: staff,
    vertical: SLUG,
    declarations: [],
    outbound: [],
    call: async () => Promise.reject(new Error('no connector of the app is called')),
    platform,
    log: (line) => lines.push(line),
  });

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), 'dev-platform-connectors-'));
  landed = [];
  lines = [];
  live = vi.fn(async () => {
    throw new Error('the live network was reached');
  });
  vi.stubGlobal('fetch', live);
  a = scopeId.parse(ulid());
  b = scopeId.parse(ulid());
  host = new SqliteScopeHost({ dir, secretBox: webCryptoSecretBox('k', new Uint8Array(32).fill(7)) });
  host.registerModule(docs);
  await host.admin.createTenant(staff, { id: t, slug: 'acme', name: 'Acme' });
  await host.admin.grantEntitlement(staff, t, 'docs');
  await host.admin.registerVertical(staff, { slug: SLUG, name: 'Acme Docs', source: 'builtin' });
  for (const s of [a, b]) {
    await host.provisionScope(staff, { tenantId: t, scopeId: s, jurisdiction: 'eu', vertical: SLUG });
    await host.admin.activateScope(staff, t, s);
  }
});

afterEach(async () => {
  vi.unstubAllGlobals();
  await host.close();
  rmSync(dir, { recursive: true, force: true });
});

/** `paths` as Planima's mock answers them, kept as a scrubbed recording of the real host. */
async function planimaRecording(mock: PlanimaMock, ...paths: string[]): Promise<ConnectorRecording> {
  const calls: ConnectorRecording['calls'] = [];
  for (const path of paths) {
    const url = `https://api.planima.se${path}`;
    const answer = await mock.fetch(url, { headers: { authorization: 'planima-test-token', accept: 'application/vnd.planima.v1+json' } });
    calls.push({
      request: { method: 'GET', url, headers: {}, body: null },
      response: { status: answer.status, headers: { 'content-type': 'application/json' }, body: { encoding: 'utf8', data: await answer.text() } },
    });
  }
  return { version: 1, scrubbed: true, calls };
}

describe('a platform connector in a local run, against a mock profile', () => {
  it('connects, probes, binds and sweeps Planima from its recording, and refuses a request the recording lacks', async () => {
    const mock = new PlanimaMock({ facilities: [{ id: 10, name: 'Kvarteret', organizationId: 1 }], actions: [{ id: 1, name: 'Tak', facility_id: 10, year: 2027, status: 'planned' }] });
    const list = (path: string) => `${path}${path.includes('?') ? '&' : '?'}page%5Blimit%5D=50&page%5Boffset%5D=0`;
    const recording = await planimaRecording(mock, ...['/organizations', '/facilities', '/facilities/10/buildings', '/facilities/10/components', '/actions?facility_id=10&start_year=2026&end_year=2030'].map(list));
    const profiles = devConnectorProfiles({ profiles: [{ tenantId: t, app: SLUG, environment: 'production', scopeId: null, recording }] });
    const platform = platformOf({ connectors: [planima], networkFor: profiles.networkFor });

    const { connectionId, probe } = await platform.connect({ tenantId: t, scopeId: a, provider: 'planima', secret: { token: 'planima-test-token' } });
    expect(probe).toMatchObject({ ok: true });
    expect(await platform.probe(connectionId)).toMatchObject({ ok: true });
    await platform.bind(connectionId, { scopeId: a, operation: 'docs/land', permission: LAND, window: { fromYear: 2026, toYear: 2030 } });
    // b asks for years the recording does not hold.
    await platform.bind(connectionId, { scopeId: b, operation: 'docs/land', permission: LAND, window: { fromYear: 2031, toYear: 2032 } });

    const [swept] = await platform.sweep(connectionId);
    expect(swept).toMatchObject({ provider: 'planima', result: { found: 2, landed: [a] } });
    expect(JSON.stringify(swept!.result)).toContain(`has no recorded answer for GET https://api.planima.se${list('/actions?facility_id=10&start_year=2031&end_year=2032')}`);
    expect(landed).toEqual([{ scopeId: a, input: expect.objectContaining({ connectionId, final: true, facility: expect.objectContaining({ name: 'Kvarteret' }), actions: [expect.objectContaining({ name: 'Tak' })] }) }]);
    expect(live).not.toHaveBeenCalled();
  });

  it("dispatches a routed event through WooCommerce's write-back to the network of the asking scope, and lands what it answered", async () => {
    const at = '2026-11-02T10:00:00';
    const shop = new WooCommerceMock({ storeUrl: 'https://shop.example.com', consumerKey: 'ck_1', consumerSecret: 'cs_1' });
    const address = { first_name: 'Ada', last_name: 'L', company: '', address_1: 'Storgatan 1', address_2: '', city: 'Umeå', state: '', postcode: '903 26', country: 'SE' };
    shop.orders.push({
      id: 10, number: '10', status: 'processing', currency: 'SEK', prices_include_tax: true, discount_total: '0.00', shipping_total: '0.00',
      total: '10.00', total_tax: '2.00', customer_id: 7, customer_note: '', billing: { ...address, email: 'ada@example.com', phone: '' }, shipping: address,
      date_created_gmt: at, date_modified: at, date_modified_gmt: at, date_paid_gmt: at, date_completed_gmt: null, line_items: [],
    });
    const asked: (string | null)[] = [];
    const bindings = keyedBindings('woocommerce');
    const woocommerce: DevPlatformConnector = {
      provider: 'woocommerce',
      label: 'WooCommerce',
      grants: [],
      serve: wooSpec.serve,
      bind: (_door, target, row) => bindings.bind(host, row, target),
      dispatch: { events: WOOCOMMERCE_DISPATCHED_EVENTS, handler: (io) => keyedDispatch(wooSpec, io) },
    };
    const platform = platformOf({
      connectors: [woocommerce],
      networkFor: ({ scopeId: s }) => {
        asked.push(s);
        return shop.fetch as FetchLike;
      },
    });
    const { connectionId } = await platform.connect({ tenantId: t, scopeId: a, provider: 'woocommerce', secret: shop.secret, externalAccountRef: 'shop.example.com' });
    await platform.bind(connectionId, { scopeId: a, operation: 'docs/land', permission: LAND });
    asked.length = 0;

    const clerk = principalId.parse(ulid());
    await host.admin.defineRole(staff, t, { key: 'clerk', permissions: [LAND], source: 'vertical' });
    await host.admin.assignRole(staff, { principalId: clerk, roleKey: 'clerk', node: { tenantId: t, scopeId: a } });
    const door = await host.getScope(clerk, t, a);
    await door.invoke('docs/complete', { requestId: 'req-1', connectionId, orderId: '10' });
    await platform.settled();

    expect(lines).toEqual([expect.stringMatching(/^connectors: woocommerce dispatched woocommerce\./)]);
    expect(asked).toEqual([a]);
    expect(shop.writes).toEqual([{ path: '/wp-json/wc/v3/orders/10', body: { status: 'completed' } }]);
    expect(landed).toEqual([{ scopeId: a, input: expect.objectContaining({ record: 'order', orderId: '10', providerStatus: 'completed', connectionId }) }]);
    expect(live).not.toHaveBeenCalled();
  });

  const clerkAt = async (s: ScopeId) => {
    const clerk = principalId.parse(ulid());
    await host.admin.defineRole(staff, t, { key: 'clerk', permissions: [LAND], source: 'vertical' });
    await host.admin.assignRole(staff, { principalId: clerk, roleKey: 'clerk', node: { tenantId: t, scopeId: s } });
    return host.getScope(clerk, t, s);
  };
  const box = (over: Partial<DevPlatformConnector> = {}): DevPlatformConnector => ({
    provider: 'box', label: 'Box', grants: [], serve: async () => ({ ok: true, result: { ok: true, accountRef: 'acme-box' }, uses: [], state: [] }), ...over,
  });
  const networkFor = () => live as unknown as FetchLike;

  it("reads a deferred delivery's attachment in a turn of its own, after what another call holds open", async () => {
    await host.provisionBlobStore(staff, { tenantId: t, vertical: SLUG, binding: 'ATTACHMENTS' });
    const order: string[] = [];
    let entered!: () => void;
    const otherHolds = new Promise<void>((resolve) => (entered = resolve));
    let reading!: () => void;
    const atRead = new Promise<void>((resolve) => (reading = resolve));
    const platform = platformOf({
      connectors: [box({
        dispatch: {
          events: WOOCOMMERCE_DISPATCHED_EVENTS,
          handler: () => async (ctx) => {
            const conn = await ctx.connection('box');
            await otherHolds;
            const read = conn.openAttachment(ulid()).then(() => order.push('read'));
            reading();
            await read;
          },
        },
      })],
      networkFor,
    });
    await platform.connect({ tenantId: t, scopeId: a, provider: 'box', secret: { token: 'x' } });
    const door = await clerkAt(a);
    let release!: () => void;
    held = { entered, until: new Promise((resolve) => (release = resolve)), left: () => order.push('the other call ended') };
    await door.invoke('docs/complete', { orderId: '10' });
    const other = door.invoke('docs/hold', {});
    await atRead;
    await new Promise((resolve) => setTimeout(resolve, 20));
    release();
    await Promise.all([other, platform.settled()]);
    expect(order).toEqual(['the other call ended', 'read']);
  });

  it("refuses a credential for another account than the one named, and takes back a binding's key when the bind fails", async () => {
    const platform = platformOf({ connectors: [planima, box()], networkFor });
    const connect = (externalAccountRef: string) => platform.connect({ tenantId: t, scopeId: a, provider: 'box', secret: { token: 'x' }, externalAccountRef });
    await expect(connect('other-box')).rejects.toThrow('belongs to box account acme-box, not other-box');
    const { connectionId } = await connect('acme-box');

    const keys = async () => (await host.connectionGrantsInScope(t, a)).filter((g) => g.connectionId === connectionId).map((g) => g.permission);
    const bind = () => platform.bind(connectionId, { scopeId: a, operation: 'docs/land', permission: LAND });
    await expect(bind()).rejects.toThrow(/binds no scope/);
    expect(await keys()).toEqual([]);
    // A key it already held is not this call's to take.
    await host.admin.grantToConnection(staff, { connectionId, permission: LAND, node: { tenantId: t, scopeId: a }, grantedBy: staff });
    await expect(bind()).rejects.toThrow(/binds no scope/);
    expect(await keys()).toEqual([LAND]);
  });

  it('refuses a provider the run does not name, and one the app declares as its own', async () => {
    const platform = platformOf({ connectors: [planima], networkFor: () => Promise.reject as never });
    await expect(platform.connect({ tenantId: t, scopeId: a, provider: 'fortnox', secret: {} })).rejects.toThrow(/does not declare the connector 'fortnox' \(this run has planima\)/);
    expect(() => platformOf({ connectors: [planima, planima], networkFor: () => Promise.reject as never })).toThrow(/two connectors for 'planima'/);
  });
});

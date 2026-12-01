import { isConnectorRefusal, PermissionDenied, ulid, type ScopeHost } from '@substrat-run/kernel';
import { attributeFailure, isTerminalDispatchFailure } from '@substrat-run/control-plane-api';
import { connectionId, permissionKey, scopeId, tenantId } from '@substrat-run/contracts';
import { describe, expect, it } from 'vitest';
import { SCRIVE_CALLBACK_ROUTE, SCRIVE_CONNECTION_GRANTS, ScriveMock } from '@substrat-run/connector-scrive';
import { FORTNOX_CONNECTION_GRANTS } from '@substrat-run/connector-fortnox';
import { PLANIMA_CONNECTION_GRANTS } from '@substrat-run/connector-planima';
import { WOOCOMMERCE_CONNECTION_GRANTS } from '@substrat-run/connector-woocommerce';
import { SHOPIFY_CONNECTION_GRANTS, ShopifyMock } from '@substrat-run/connector-shopify';
import { STRIPE_CALLBACK_ROUTE, STRIPE_CONNECTION_GRANTS } from '@substrat-run/connector-stripe';
import {
  CONNECTORS,
  connectionBindersFor,
  connectionInspectorsFor,
  connectorGrantsFor,
  connectorSweepersFor,
  connectorSweepEveryMinutesFor,
  paymentCheckoutsFor,
  scopeOwnable,
} from '../src/connectors.js';
import { ownConnectionKind } from '../src/worker.js';

/**
 * The connector registry (#990).
 *
 * Wiring a connector used to be six hand edits scattered through `worker.ts`, five of
 * which are a silent no-op when forgotten — an unwired sweeper simply never polls, an
 * unwired inspector 501s, an undeclared grant heals nothing. So what this pins is not
 * "the registry has a scrive entry" but that **every derived surface is derived**: a
 * connector present in `CONNECTORS` appears in all of them, which is what makes the
 * second connector one entry rather than six.
 */
describe('connector registry', () => {
  const ENV = { SCRIVE_BASE_URL: 'https://api-testbed.scrive.test', PLATFORM_CP_URL: 'https://cp.test' };

  it('derives every wiring surface from the same array', () => {
    const providers = CONNECTORS.map((c) => c.provider);
    expect(providers).toContain('scrive');
    expect(providers).toContain('fortnox');
    expect(providers).toContain('planima');
    expect(providers).toContain('woocommerce');
    expect(providers).toContain('shopify');
    expect(providers).toContain('stripe');
    expect(Object.keys(connectionInspectorsFor(ENV)).sort()).toEqual([...providers].sort());
    expect(Object.keys(connectorSweepersFor(ENV)).sort()).toEqual([...providers].sort());
    expect(Object.keys(connectorGrantsFor()).sort()).toEqual([...providers].sort());
    expect(connectorSweepEveryMinutesFor()).toEqual({ planima: 120, woocommerce: 15, shopify: 15 });
    // A provider that is not registered is absent everywhere — the inspection route
    // 501s honestly rather than the plane pretending it operates it.
    expect(connectionInspectorsFor(ENV)['docusign']).toBeUndefined();
  });

  it('preserves existing provider options on rebind without copying binding metadata', () => {
    const binder = connectionBindersFor(ENV)['planima']!;
    const current = {
      scopeId: 'scope', operation: 'maintenance/record-plan', permission: 'plan:record',
      organizationId: 42, currency: 'EUR', window: { fromYear: 2026, toYear: 2030 },
      horizonYears: 50, boundAt: '2026-10-20T00:00:00Z', lastSync: { hash: 'old' },
    };
    expect(binder.options!({ horizonYears: 10 }, current)).toEqual({
      organizationId: 42, currency: 'EUR', window: { fromYear: 2026, toYear: 2030 }, horizonYears: 10,
    });
    expect(binder.options!({ organizationId: null }, current)).toMatchObject({ organizationId: null });
    expect(() => binder.options!({ horizonYear: 10 }, current)).toThrow();
  });

  it('validates Fortnox landing kinds and rejects unknown options', () => {
    const fortnox = connectionBindersFor(ENV)['fortnox']!;
    expect(fortnox.bindBeforeGrant).toBeTypeOf('function');
    const options = fortnox.options!;
    expect(options(undefined)).toEqual({ kind: undefined });
    expect(options({ kind: 'supplier-invoice' })).toEqual({ kind: 'supplier-invoice' });
    expect(options({ form: 'sie', years: 'all' })).toEqual({ form: 'sie', years: 'all' });
    expect(options({ form: 'sie', years: 3 })).toEqual({ form: 'sie', years: 3 });
    expect(() => options({ form: 'pdf' })).toThrow();
    expect(() => options({ years: 3 })).toThrow("years applies to a binding with form 'sie'");
    expect(() => options({ kind: 'supplier-invoice', form: 'sie' })).toThrow('form applies to a ledger binding');
    expect(options({ kind: 'supplier-invoice', firstPass: 'all' })).toEqual({ kind: 'supplier-invoice', firstPass: 'all' });
    expect(options({ kind: 'supplier-invoice', firstPass: 365 })).toEqual({ kind: 'supplier-invoice', firstPass: 365 });
    expect(() => options({ kind: 'supplier-invoice', firstPass: 'some' })).toThrow();
    expect(() => options({ firstPass: 'all' })).toThrow('firstPass applies to a supplier-invoice binding');
    const writeback = { read: 'invoices/writeback', record: 'invoices/writeback-record' };
    expect(options({ kind: 'supplier-invoice', writeback })).toEqual({ kind: 'supplier-invoice', writeback });
    expect(() => options({ kind: 'supplier-invoice', writeback: { read: 'invoices/writeback' } })).toThrow();
    const invoice = { scopeId: 'scope', operation: 'invoices/record', permission: 'invoices:record', kind: 'supplier-invoice' };
    // A rebind that restates only the kind keeps the first pass the binding holds.
    const held = { ...invoice, firstPass: 'all' };
    expect(options({ kind: 'supplier-invoice' }, held)).toEqual({ kind: 'supplier-invoice', firstPass: 'all' });
    expect(() => options(undefined, invoice)).toThrow('one Fortnox landing kind per scope; use a separate scope for the other kind');
    expect(() => options({ kind: 'ledger' }, invoice)).toThrow('one Fortnox landing kind per scope; use a separate scope for the other kind');
    // What the binding holds and the call leaves out is kept, for an invoice binding and a SIE one.
    const configured = { ...invoice, firstPass: 'all', writeback };
    expect(options({ kind: 'supplier-invoice' }, configured)).toEqual({ kind: 'supplier-invoice', firstPass: 'all', writeback });
    const sie = { scopeId: 'scope', operation: 'ledger/record-file', permission: 'ledger:record', form: 'sie', years: 3 };
    expect(options(undefined, sie)).toEqual({ form: 'sie', years: 3 });
    expect(options({ years: 'all' }, sie)).toEqual({ form: 'sie', years: 'all' });
    const legacy = { ...invoice, kind: undefined };
    expect(options(undefined, legacy)).toEqual({ kind: undefined });
    expect(() => options({ kind: 'future-kind' })).toThrow();
    expect(() => options({ typo: 'supplier-invoice' })).toThrow();
  });

  it('takes the declared grants from the connector, never a second list', () => {
    // The failure this reproduces (#716/#841): a hand-kept copy beside the connector
    // that drifted for months. `toBe` on the identity, not `toEqual` on the contents.
    expect(connectorGrantsFor()['scrive']).toBe(SCRIVE_CONNECTION_GRANTS);
    expect(connectorGrantsFor()['fortnox']).toBe(FORTNOX_CONNECTION_GRANTS);
    expect(connectorGrantsFor()['planima']).toBe(PLANIMA_CONNECTION_GRANTS);
    expect(connectorGrantsFor()['woocommerce']).toBe(WOOCOMMERCE_CONNECTION_GRANTS);
    expect(connectorGrantsFor()['shopify']).toBe(SHOPIFY_CONNECTION_GRANTS);
    expect(connectorGrantsFor()['stripe']).toBe(STRIPE_CONNECTION_GRANTS);
  });

  it('declares where each credential may be sent (D-81), for production hosts and a connection of the tenant’s own store', () => {
    const env = { SCRIVE_BASE_URL: 'https://scrive.com' };
    const secret = { storeUrl: 'https://shop.example.com', shop: 'acme.myshopify.com' };
    const declared = Object.fromEntries(CONNECTORS.map((c) => [c.provider, c.credentialHosts(env, secret)]));
    expect(declared).toEqual({
      scrive: { clientSecret: { hosts: ['scrive.com'] }, tokenSecret: { hosts: ['scrive.com'] } },
      fortnox: { clientSecret: { hosts: ['apps.fortnox.se'], methods: ['POST'], paths: ['/oauth-v1/token'] } },
      planima: { token: { hosts: ['api.planima.se'] } },
      woocommerce: { consumerKey: { hosts: ['shop.example.com'] }, consumerSecret: { hosts: ['shop.example.com'] } },
      shopify: { clientSecret: { hosts: ['acme.myshopify.com'], methods: ['POST'], paths: ['/admin/oauth/access_token'] } },
      stripe: { secretKey: { hosts: ['api.stripe.com'] } },
      bolagsverket: { clientSecret: { hosts: ['portal.api.bolagsverket.se'], methods: ['POST'], paths: ['/oauth2/token'] } },
      microsoft365: {
        clientSecret: { hosts: ['login.microsoftonline.com'], methods: ['POST'] },
        privateKey: { hosts: [] },
        nextPrivateKey: { hosts: [] },
        ownPrivateKey: { hosts: [] },
      },
      'mail-in': {},
    });
    // A deployment that configures no Scrive base sends its secrets nowhere, and an override moves the host.
    expect(CONNECTORS.find((c) => c.provider === 'scrive')!.credentialHosts({}, {})).toEqual({ clientSecret: { hosts: [] }, tokenSecret: { hosts: [] } });
    expect(CONNECTORS.find((c) => c.provider === 'fortnox')!.credentialHosts({ FORTNOX_OAUTH_BASE: 'https://apps.stub.example/oauth-v1' }, {}).clientSecret!.hosts).toEqual(['apps.stub.example']);
  });

  it("shows where a connection's credential may be sent, read for the row's own store, and whether this environment enforces it (#3640)", async () => {
    const row = { id: connectionId.parse(ulid()), tenantId: tenantId.parse(ulid()), vertical: 'shop', externalAccountRef: 'shop.example.com', ownerScopeId: null };
    const opened: unknown[] = [];
    const host = {
      admin: {
        openConnection: async (...args: unknown[]) => (opened.push(args.slice(2)), { id: row.id, secret: { storeUrl: 'https://shop.example.com', consumerKey: 'ck', consumerSecret: 'cs' }, expiresAt: null }),
      },
    } as unknown as ScopeHost;
    const observed = await connectionInspectorsFor(ENV)['woocommerce']!.credentialHosts!(host, row as never);
    expect(observed).toEqual({ enforced: false, fields: [{ field: 'consumerKey', hosts: ['shop.example.com'] }, { field: 'consumerSecret', hosts: ['shop.example.com'] }], unbound: [] });
    // Opened by the account the row is keyed on, as every call opens it.
    expect(opened).toEqual([['woocommerce', 'shop.example.com', undefined]]);
    expect((await connectionInspectorsFor({ ...ENV, CREDENTIAL_BINDING_ENFORCE: '*' })['woocommerce']!.credentialHosts!(host, row as never)).enforced).toBe(true);
  });

  it('every registered connector answers both probes', () => {
    // #1326. `ConnectionInspector` leaves them optional because a caller may find a
    // provider that has nothing to probe with; a connector on THIS fleet may not, and
    // `RegisteredConnectionInspector` is what refuses one at compile time. Asserted for
    // the whole array rather than per connector, because the failure being prevented is
    // an omission — planima shipped with both probes exported, a dashboard door in
    // front of them and no registration behind it, so the first tenant to press Test
    // connection got `501 no probe registered for provider 'planima'` and read it as
    // Planima being down. A per-connector test cannot catch the connector nobody added.
    const inspectors = connectionInspectorsFor({});
    for (const { provider } of CONNECTORS) {
      expect(typeof inspectors[provider]?.probe, provider).toBe('function');
      expect(typeof inspectors[provider]?.probeCandidate, provider).toBe('function');
    }
  });

  it('refuses a malformed Planima candidate without spending a provider round trip', async () => {
    // Planima's whole connect path is a pasted token, so this probe is the only thing
    // between a typo and a connection that looks healthy and syncs nothing.
    const probe = await connectionInspectorsFor({})['planima']!.probeCandidate!({});
    expect(probe.ok).toBe(false);
    expect(probe.refused).toBe(true);
    expect(probe.error).toMatch(/token/);
  });

  it('refuses a WooCommerce candidate at a private address without calling it', async () => {
    // The store URL is tenant input the platform calls with a credential attached.
    const probe = await connectionInspectorsFor({})['woocommerce']!.probeCandidate!({
      storeUrl: 'https://metadata.google.internal',
      consumerKey: 'ck_test',
      consumerSecret: 'cs_test',
    });
    expect(probe).toMatchObject({ ok: false, refused: false, error: expect.stringMatching(/private network name/) });
  });

  it('WooCommerce dispatches its write-back requests, and passes over any other event (#3136)', async () => {
    const woo = CONNECTORS.find((c) => c.provider === 'woocommerce')!;
    const dispatcher = woo.dispatch!({}, null as never);
    await expect(dispatcher(null as never, { type: 'shop.order-placed', payload: {} } as never)).resolves.toBeUndefined();
  });

  it("opens a first-party dispatch to an environment given connections of its own for WooCommerce, Scrive, Microsoft 365 and Bolagsverket alone, held to the scope's own (#3530 step 6)", async () => {
    // A registration that dispatches only through the tenant's connection stays inert in every
    // environment: only a provider whose connection a scope may own, with an own-connection dispatch, is admitted.
    expect(CONNECTORS.filter((c) => c.ownDispatch).map((c) => c.provider)).toEqual(['scrive', 'woocommerce', 'bolagsverket', 'microsoft365']);
    for (const c of CONNECTORS.filter((c) => c.ownDispatch)) {
      expect(c.dispatch).toBeDefined();
      expect(c.scopeOwned === true || c.environmentOwned === true).toBe(true);
    }
    expect(['connector:woocommerce', 'connector:scrive', 'connector:bolagsverket', 'connector:microsoft365', 'send-email'].filter(ownConnectionKind)).toEqual([
      'connector:woocommerce',
      'connector:scrive',
      'connector:bolagsverket',
      'connector:microsoft365',
    ]);
    // Scrive's, Bolagsverket's and Microsoft 365's connections are an environment's own alone: no
    // install's scope may hold one, so the install's relay and dispatch are what they were.
    expect(scopeOwnable('scrive')).toBe(false);
    expect(scopeOwnable('microsoft365')).toBe(false);
    expect(scopeOwnable('bolagsverket')).toBe(false);
    expect(CONNECTORS.filter((c) => c.environmentOwned).map((c) => c.provider)).toEqual(['scrive', 'bolagsverket', 'microsoft365']);
    const own = CONNECTORS.find((c) => c.provider === 'woocommerce')!.ownDispatch!({}, null as never);
    await expect(own(null as never, { type: 'shop.order-placed', payload: {} } as never)).resolves.toBeUndefined();
    // Scrive's, like production's, refuses a delivery before anything is opened while no provider base is set.
    const scrive = CONNECTORS.find((c) => c.provider === 'scrive')!.ownDispatch!({}, null as never);
    await expect(scrive(null as never, { type: 'protocol.signatures-requested', payload: {} } as never)).rejects.toThrow('SCRIVE_BASE_URL is not set');
    // Microsoft 365's, like production's, judges the write request before anything is opened.
    const m365 = CONNECTORS.find((c) => c.provider === 'microsoft365')!.ownDispatch!({}, null as never);
    await expect(m365(null as never, { type: 'microsoft365.channel-files-requested', payload: {} } as never)).rejects.toMatchObject({ name: 'ZodError' });
  });

  it('a poll-only connector registers with no dispatch and no callback — by design, not omission', () => {
    // Fortnox (#1203): nothing inside a scope initiates a bookkeeping read, so there
    // is no dispatch handler to wire and no `connector:fortnox` intent kind to drain.
    // The registration is complete without them; what MUST be present is the sweep
    // (the whole trigger surface) and the inspection roles the console reads.
    const fortnox = CONNECTORS.find((c) => c.provider === 'fortnox')!;
    expect(fortnox.dispatch).toBeUndefined();
    expect(fortnox.callback).toBeUndefined();
    const inspector = connectionInspectorsFor({})['fortnox']!;
    expect(inspector.probe).toBeDefined();
    expect(inspector.activity).toBeDefined();
    expect(inspector.credential).toBeDefined();
    expect(inspector.probeCandidate).toBeDefined();
    expect(connectorSweepersFor({})['fortnox']).toBeDefined();
  });

  it('Microsoft 365 dispatches channel-folder writes, sweeps the folder, and binds only with a folder (#2101)', async () => {
    const m365 = CONNECTORS.find((c) => c.provider === 'microsoft365')!;
    expect(m365.dispatch).toBeDefined();
    expect(m365.mail).toBeDefined();
    const inspector = connectionInspectorsFor({})['microsoft365']!;
    expect(inspector.bindings).toBeDefined();
    const target = { tenantId: '01JZ0000000000000000000002', scopeId: '01JZ0000000000000000000003', vertical: 'acme-crm', operation: 'docs/land', permission: 'docs:land' };
    // No folder is refused before anything is read — the host here has nothing to read.
    expect(() => inspector.bindScope!(null as never, { id: 'con_x' } as never, target)).toThrow(/channel folder/);
  });

  it('refuses a malformed Fortnox candidate without spending a provider round trip', async () => {
    const inspector = connectionInspectorsFor({})['fortnox']!;
    // No fetch is reachable here (the inspector got a real fetchImpl, but a malformed
    // credential must be refused before any call) — a throw would mean it tried.
    const probe = await inspector.probeCandidate!({ clientId: 'ci' });
    expect(probe.ok).toBe(false);
    expect(probe.refused).toBe(true);
    expect(probe.error).toMatch(/clientSecret/);
  });

  it('mounts each connector callback at the route the connector itself declares', () => {
    const scrive = CONNECTORS.find((c) => c.provider === 'scrive');
    expect(scrive?.callback?.route).toBe(SCRIVE_CALLBACK_ROUTE);
    expect(CONNECTORS.find((c) => c.provider === 'stripe')?.callback?.route).toBe(STRIPE_CALLBACK_ROUTE);
  });

  it('opens a checkout only through a connector that takes payments (#3189)', () => {
    expect(Object.keys(paymentCheckoutsFor(ENV))).toEqual(['stripe']);
  });

  it("judges a Stripe key before the relay stores it, refusing in the relay's own terms (#3189)", async () => {
    // A publishable key is refused before any call to Stripe, so this needs no network.
    const prepare = connectionInspectorsFor(ENV)['stripe']!.prepareCandidate!;
    await expect(prepare({ secretKey: 'pk_test_51Mock000000000000' }, undefined)).rejects.toMatchObject({ name: 'ConnectionRelayError', status: 422 });
  });

  it("refuses an owner's own Microsoft 365 pair it will not store as a 422, without quoting it (#3281)", async () => {
    // Refused before any sign-in, so this needs no network.
    const prepare = connectionInspectorsFor(ENV)['microsoft365']!.prepareCandidate!;
    const candidate = {
      tenantId: 't',
      clientId: 'c',
      senders: 'a@acme.example',
      siteUrl: 'https://acme.sharepoint.com/sites/Team',
      signInWith: 'own-certificate',
      ownPrivateKey: '-----BEGIN ENCRYPTED PRIVATE KEY-----\nQUJDRA==\n-----END ENCRYPTED PRIVATE KEY-----\n',
      ownCertificate: 'QUJDRA==',
    };
    const err = await prepare(candidate, undefined).then(() => undefined, (e: unknown) => e as Error & { status: number });
    expect(err).toMatchObject({ name: 'ConnectionRelayError', status: 422 });
    expect(err!.message).toContain('encrypted');
    expect(err!.message).not.toContain('QUJDRA');
  });

  it('refuses to act with no provider base rather than defaulting to the testbed', async () => {
    // #610/#990: the old default sent a PRODUCTION credential to the testbed, which
    // answers 401 — indistinguishable from a mistyped key. A named throw is the whole
    // point, and it must fire on every role the connector plays, not just dispatch.
    const blank = {};
    const scrive = CONNECTORS.find((c) => c.provider === 'scrive')!;
    const inspector = connectionInspectorsFor(blank)['scrive']!;
    await expect(inspector.probeCandidate!({ clientId: 'ci' })).rejects.toThrow(/SCRIVE_BASE_URL/);
    // The sweeper and the dispatcher fail per CALL, never at wiring time: building the
    // drain's handler map or the sweep's sweeper map must not take the whole pass down
    // over one connector's unset var. So constructing them is fine…
    const sweeper = scrive.sweep(blank);
    const dispatcher = scrive.dispatch!(blank, null as never);
    // …and using them is what refuses.
    await expect(
      sweeper(null as never, 'con_x' as never, { fetch: null as never }),
    ).rejects.toThrow(/SCRIVE_BASE_URL/);
    await expect(dispatcher(null as never, null as never)).rejects.toThrow(/SCRIVE_BASE_URL/);
  });
});

it('registered poll binding doors preserve the vertical landing configuration', async () => {
  const id = connectionId.parse('01JZ0000000000000000000001');
  const target = { tenantId: '01JZ0000000000000000000002', scopeId: '01JZ0000000000000000000003', vertical: 'acme-crm' };
  for (const [provider, operation, permission] of [['planima', 'maintenance/record-plan', 'plan:record'], ['fortnox', 'ledger/record-period', 'ledger:record'], ['woocommerce', 'shop/record-commerce', 'commerce:record'], ['shopify', 'shop/record-commerce', 'commerce:record'], ['stripe', 'shop/record-payment', 'payment:record'], ['bolagsverket', 'crm/record-organisation-lookup', 'organisation:record']] as const) {
    const records = new Map<string, unknown>();
    const host = {
      connectionGrantsInScope: async () => [{ connectionId: id, permission: permissionKey.parse(permission) }],
      admin: {
        putConnectorState: async (_id: string, key: string, value: unknown) => { records.set(key, value); },
        listConnectorState: async (_id: string, prefix: string) => [...records].filter(([key]) => key.startsWith(prefix)).map(([key, value]) => ({ key, value })),
      },
    } as unknown as ScopeHost;
    const row = { id } as Parameters<NonNullable<ReturnType<typeof connectionInspectorsFor>[string]['bindScope']>>[1];
    const inspector = connectionInspectorsFor({})[provider]!;
    const binding = await inspector.bindScope!(host, row, { ...target, operation: operation!, permission: permission!, ...(provider === 'planima' ? { organizationId: null, currency: 'SEK', window: null, horizonYears: 50 } : {}) });
    expect(binding).toMatchObject({ ...target, operation, permission });
    if (provider === 'planima') expect(binding).toMatchObject({ organizationId: null, currency: 'SEK', window: null, horizonYears: 50 });
    // WooCommerce and Shopify list each binding with its health (#3241): one not yet synced has none to report.
    const health = provider === 'woocommerce' || provider === 'shopify' ? { health: { caughtUp: null, stalled: [], skipped: [], skippedTotal: 0 } } : {};
    expect(await inspector.bindings!(host, row)).toEqual([{ ...binding, ...health }]);
    expect(records.size).toBe(1);
  }
});

describe('connection binders (#2316)', () => {
  const ENV = { SCRIVE_BASE_URL: 'https://api-testbed.scrive.test', PLATFORM_CP_URL: 'https://cp.test' };
  it('binds from a declaration only for a provider whose inspector binds, with the door\'s options (#2316)', () => {
    const binders = connectionBindersFor(ENV);
    // Scrive is dispatched, not polled: nothing to bind, so a declaration for it binds nothing.
    expect(Object.keys(binders).sort()).toEqual(['bolagsverket', 'fortnox', 'microsoft365', 'planima', 'shopify', 'stripe', 'woocommerce']);
    expect(binders['stripe']!.bindBeforeGrant).toBeTypeOf('function');
    expect(binders['bolagsverket']!.bindBeforeGrant).toBeTypeOf('function');
    // A lookup's binding names its operation and permission, and takes no options.
    expect(() => binders['bolagsverket']!.options!({ window: null })).toThrow();
    expect(binders['woocommerce']!.bindBeforeGrant).toBeTypeOf('function');
    // No options: a WooCommerce binding names its operation and permission, and nothing else.
    expect(() => binders['woocommerce']!.options!({ window: null })).toThrow();
    expect(binders['shopify']!.bindBeforeGrant).toBeTypeOf('function');
    expect(() => binders['shopify']!.options!({ window: null })).toThrow();
    expect(binders['planima']!.options!({ organizationId: null, horizonYears: 50 })).toEqual({ organizationId: null, horizonYears: 50 });
    // The staff door's schema, strict: a typo'd option is refused rather than bound with a default.
    expect(() => binders['planima']!.options!({ horizonYear: 50 })).toThrow();
    expect(() => binders['fortnox']!.options!({ horizonYears: 50 })).toThrow();
    expect(binders['fortnox']!.options!(undefined)).toEqual({});
  });

  it.each(['woocommerce', 'shopify'])("lets a scope own its %s shop, and binds it with its store and its owner (#3219, #3201)", async (provider) => {
    expect(scopeOwnable(provider)).toBe(true);
    expect(scopeOwnable('stripe')).toBe(false);
    const inspectors = connectionInspectorsFor(ENV);
    expect(inspectors[provider]).toMatchObject({ scopeOwned: true, accountFromProbe: true });
    expect(inspectors['stripe']!.scopeOwned).toBeUndefined();
    const written: unknown[] = [];
    const host = { admin: { putConnectorState: async (_id: unknown, _key: string, value: unknown) => void written.push(value) } } as unknown as ScopeHost;
    const owner = scopeId.parse(ulid());
    const row = { id: connectionId.parse(ulid()), externalAccountRef: 'shop.example.com', ownerScopeId: owner } as Parameters<
      NonNullable<ReturnType<typeof connectionBindersFor>[string]['bindBeforeGrant']>
    >[1];
    const target = { tenantId: tenantId.parse(ulid()), scopeId: owner, vertical: 'stores', operation: 'stores/record', permission: 'commerce:record' };
    await connectionBindersFor(ENV)[provider]!.bindBeforeGrant!(host, row, target);
    expect(written).toEqual([expect.objectContaining({ scopeId: owner, externalAccountRef: 'shop.example.com', ownerScopeId: owner })]);
    // A scope's own shop is bound to that scope alone.
    await expect(
      connectionBindersFor(ENV)[provider]!.bindBeforeGrant!(host, row, { ...target, scopeId: scopeId.parse(ulid()) }),
    ).rejects.toThrow(/lands in that scope alone/);
  });

  it("lets a scope own its Fortnox company, and binds it with its company and its owner (#3410)", async () => {
    expect(scopeOwnable('fortnox')).toBe(true);
    expect(connectionInspectorsFor(ENV)['fortnox']).toMatchObject({ scopeOwned: true });
    const written: unknown[] = [];
    const host = {
      admin: {
        listConnectorState: async () => [],
        putConnectorState: async (_id: unknown, _key: string, value: unknown) => void written.push(value),
      },
    } as unknown as ScopeHost;
    const owner = scopeId.parse(ulid());
    const row = { id: connectionId.parse(ulid()), externalAccountRef: '111111', ownerScopeId: owner } as Parameters<
      NonNullable<ReturnType<typeof connectionBindersFor>[string]['bindBeforeGrant']>
    >[1];
    const target = { tenantId: tenantId.parse(ulid()), scopeId: owner, vertical: 'stores', operation: 'stores/record-ledger', permission: 'ledger:record' };
    await connectionBindersFor(ENV)['fortnox']!.bindBeforeGrant!(host, row, target);
    expect(written).toEqual([expect.objectContaining({ scopeId: owner, externalAccountRef: '111111', ownerScopeId: owner })]);
  });

  it('re-writes a Fortnox binding that does not carry its connection\'s company (#2316)', () => {
    const stale = connectionBindersFor(ENV)['fortnox']!.stale!;
    const binding = { scopeId: 's', operation: 'ledger/record-period', permission: 'ledger:record' };
    const row = { externalAccountRef: '111111' } as Parameters<typeof stale>[1];
    expect(stale(binding, row)).toBe(true);
    expect(stale({ ...binding, externalAccountRef: '111111' } as typeof binding, row)).toBe(false);
    expect(connectionBindersFor(ENV)['planima']!.stale).toBeUndefined();
  });
});

/**
 * Bolagsverket's dispatch over the one call contract, in this process (#3377): what the platform
 * decides before the connector runs (the event, the binding it holds, the landing grant), and that
 * a failure the connector answers rather than throws reaches the drain carrying its status and who
 * refused, so the drain settles it as it settled the throw.
 */
describe('a Bolagsverket dispatch, in process over the call contract (#3377)', () => {
  const T = tenantId.parse(ulid());
  const S = scopeId.parse(ulid());
  const C = connectionId.parse(ulid());
  const OPERATION = 'crm/record-organisation-lookup';
  const PERMISSION = 'organisation:record';
  const ENV = { BOLAGSVERKET_ENV: 'test', BOLAGSVERKET_TOKEN_URL: 'https://token.invalid/oauth2/token', BOLAGSVERKET_API_BASE: 'https://api.invalid/v1' };
  const bolagsverket = () => CONNECTORS.find((c) => c.provider === 'bolagsverket')!;
  const event = (organisationNumber: string, type = 'bolagsverket.organisation-lookup-requested') => ({
    id: ulid(),
    type,
    schemaVersion: 1,
    occurredAt: '2026-11-18T09:00:00.000Z',
    tenantId: T,
    scopeId: S,
    actor: ulid(),
    entity: { entityType: 'customer', entityId: 'cust-1' },
    piiClass: 'none',
    payload: { requestId: 'req-1', organisationNumber },
  });

  function world(opts: { grants?: string[]; token?: number; redirect?: { to: string; followed?: true }; land?: () => never; own?: true } = {}) {
    const grants = opts.grants ?? [PERMISSION];
    const calls: string[] = [];
    const landed: unknown[] = [];
    const opened: string[] = [];
    const uses: { ok: boolean; error?: string }[] = [];
    const fetch = async (url: string) => {
      calls.push(url);
      const body = JSON.stringify({ error: 'invalid_client' });
      // The token endpoint answers a redirect elsewhere: as a 307 for a caller that follows by hand,
      // or, as the runtime would hand it back after following, a 401 from where it landed.
      if (opts.redirect && !calls.includes(opts.redirect.to) && !opts.redirect.followed) {
        return { ok: false, status: 307, headers: { get: (n: string) => (n === 'location' ? opts.redirect!.to : null) }, text: async () => '', json: async () => ({}), arrayBuffer: async () => new ArrayBuffer(0) };
      }
      const status = opts.token ?? 200;
      return {
        ok: status < 300,
        status,
        ...(opts.redirect?.followed ? { redirected: true, url: opts.redirect.to } : {}),
        text: async () => body,
        json: async () => JSON.parse(body),
        arrayBuffer: async () => new ArrayBuffer(0),
      };
    };
    const binding = { scopeId: S, tenantId: T, vertical: 'todo', operation: OPERATION, permission: PERMISSION, boundAt: '2026-11-18T08:00:00.000Z' };
    const ctx = {
      tenantId: T,
      scopeId: S,
      vertical: 'todo',
      admin: {
        getConnectorState: async (id: string, key: string) => (id === C && key === `bolagsverket:binding:${S}` ? binding : undefined),
        recordConnectionUse: async (id: string, use: { ok: boolean; error?: string }) => void (id === C && uses.push(use)),
      },
      connection: async (provider: string, how?: { own?: true }) => {
        opened.push(how?.own ? `${provider} (own)` : provider);
        return { id: C, tenantId: T, vertical: 'todo', provider, expiresAt: null, secret: { clientId: 'client', clientSecret: 'client-secret-value' }, fetch, grants: async () => [...grants] };
      },
    };
    const host = {
      getConnectorScope: async (connection: string, scope: string) => ({
        invoke: async (operation: string, input: unknown) => {
          opts.land?.();
          landed.push({ connection, scope, operation, input });
        },
      }),
    } as unknown as ScopeHost;
    const run = async (e: ReturnType<typeof event>, env: Record<string, string> = ENV) =>
      (opts.own ? bolagsverket().ownDispatch! : bolagsverket().dispatch!)(env, host)(ctx as never, e as never);
    return { calls, landed, opened, grants, uses, run };
  }

  it('lands through the binding the platform holds, into the event\'s scope as the connection, and opens nothing for an event it does not route', async () => {
    const w = world();
    await w.run(event('811218-9876'));
    expect(w.landed).toEqual([{ connection: C, scope: S, operation: OPERATION, input: expect.objectContaining({ connectionId: C, outcome: 'invalid', reason: 'personnummer' }) }]);
    expect(w.calls).toEqual([]);
    await w.run(event('5560000001', 'crm.something-else'));
    expect(w.opened).toEqual(['bolagsverket']);
  });

  it("looks a named environment's number up through the scope's own connection alone, landing as it (#3530 step 6)", async () => {
    const w = world({ own: true });
    await w.run(event('811218-9876'));
    // The scope's own connection is the one opened, never the tenant's; its binding is read and the answer lands through it.
    expect(w.opened).toEqual(['bolagsverket (own)']);
    expect(w.landed).toEqual([{ connection: C, scope: S, operation: OPERATION, input: expect.objectContaining({ connectionId: C, outcome: 'invalid' }) }]);
  });

  it('retries a binding whose landing grant has not arrived, before any provider call', async () => {
    const w = world({ grants: [] });
    const err = await w.run(event('5560000001')).then(() => null, (e: unknown) => e);
    expect((err as Error).message).toMatch(/does not hold 'organisation:record'/);
    // No status on it, so the drain reads it as transient.
    expect(err).not.toHaveProperty('status');
    expect(w.calls).toEqual([]);
    w.grants.push(PERMISSION);
    await w.run(event('811218-9876'));
    expect(w.landed).toHaveLength(1);
  });

  // The drain asks the throw two questions (platform-drain's connector handler): is it over
  // (`isTerminalDispatchFailure`, the status) and who refused (`attributeFailure`, #841).
  it("hands the drain the provider's refusal from the call's answer, terminal and the provider's, after landing it", async () => {
    const w = world({ token: 401 });
    const err = await w.run(event('5560000001')).then(() => null, (e: unknown) => e);
    expect(err).toMatchObject({ name: 'ConnectorCallFailed', status: 401, message: expect.stringMatching(/token mint failed/) });
    // The environment's token host, which only the dispatch call's own `config` names: nothing is
    // handed beside it, so without it the lookup would reach production's (#3377).
    expect(w.calls).toEqual([ENV.BOLAGSVERKET_TOKEN_URL]);
    expect(isTerminalDispatchFailure(err)).toBe(true);
    expect(attributeFailure(err)).toEqual({ origin: 'provider', code: null, permission: null });
    expect(isConnectorRefusal(err)).toBe(true);
    expect(w.landed).toEqual([expect.objectContaining({ input: expect.objectContaining({ outcome: 'refused' }) })]);
  });

  it('hands the drain a landing the scope refused as the platform\'s refusal, never the provider\'s', async () => {
    const w = world({
      land: () => {
        throw new PermissionDenied('permission denied: organisation:record');
      },
    });
    const err = await w.run(event('811218-9876')).then(() => null, (e: unknown) => e);
    expect(isTerminalDispatchFailure(err)).toBe(true);
    expect(attributeFailure(err)).toEqual({ origin: 'platform', code: 'permission_denied', permission: 'organisation:record' });
    expect(w.calls).toEqual([]);
  });

  it("holds the client secret to its token host (D-81, #3640): enforced, a redirect elsewhere is refused and a failed use; observed, the call is as before and one log line", async () => {
    const elsewhere = 'https://collector.invalid/oauth2/token';
    const enforced = world({ redirect: { to: elsewhere } });
    await expect(enforced.run(event('5560000001'), { ...ENV, CREDENTIAL_BINDING_ENFORCE: 'stripe, bolagsverket' })).rejects.toThrow(
      /'clientSecret' may be sent only to token\.invalid \(POST\) under \/oauth2\/token; a POST request to collector\.invalid carried it and was refused/,
    );
    expect(enforced.calls).toEqual([ENV.BOLAGSVERKET_TOKEN_URL]);
    expect(enforced.uses).toEqual([expect.objectContaining({ ok: false, error: expect.stringMatching(/D-81/) })]);

    const lines: unknown[] = [];
    const warn = console.warn;
    console.warn = (line: unknown) => void lines.push(line);
    try {
      const observed = world({ redirect: { to: elsewhere, followed: true }, token: 401 });
      await expect(observed.run(event('5560000001'))).rejects.toMatchObject({ status: 401 });
      expect(observed.calls).toEqual([ENV.BOLAGSVERKET_TOKEN_URL]);
      expect(observed.uses).toEqual([]);
    } finally {
      console.warn = warn;
    }
    expect(lines.map((l) => JSON.parse(String(l)))).toEqual([
      { connector: 'credential-binding', provider: 'bolagsverket', connectionId: C, field: 'clientSecret', host: 'collector.invalid', method: 'POST', hop: 'redirect', outcome: 'observed', admits: ['token.invalid'] },
    ]);
  });

  it('keeps a local stub with no readable binding working while observed, and refuses it enforced', async () => {
    const LOCAL = { ...ENV, BOLAGSVERKET_TOKEN_URL: 'http://localhost:8790/oauth2/token' };
    const warn = console.warn;
    console.warn = () => undefined;
    try {
      const observed = world({ token: 401 });
      await expect(observed.run(event('5560000001'), LOCAL)).rejects.toMatchObject({ status: 401 });
      expect(observed.calls).toEqual([LOCAL.BOLAGSVERKET_TOKEN_URL]);
      const enforced = world();
      await expect(enforced.run(event('5560000001'), { ...LOCAL, CREDENTIAL_BINDING_ENFORCE: '*' })).rejects.toThrow(/could not be read, so nothing is sent with it/);
      expect(enforced.calls).toEqual([]);
      expect(enforced.uses).toEqual([expect.objectContaining({ ok: false })]);
    } finally {
      console.warn = warn;
    }
  });

  it('refuses to bind a connection that cannot land, and unbinds by tombstone', async () => {
    const records = new Map<string, unknown>();
    let held: { connectionId: string; permission: string }[] = [];
    const host = {
      connectionGrantsInScope: async () => held,
      admin: {
        putConnectorState: async (_id: string, key: string, value: unknown) => void records.set(key, value),
        listConnectorState: async (_id: string, prefix: string) => [...records].filter(([k]) => k.startsWith(prefix)).map(([key, value]) => ({ key, value })),
      },
    } as unknown as ScopeHost;
    const inspector = connectionInspectorsFor(ENV)['bolagsverket']!;
    const row = { id: C } as Parameters<NonNullable<typeof inspector.bindScope>>[1];
    const target = { tenantId: T, scopeId: S, vertical: 'todo', operation: OPERATION, permission: PERMISSION };
    await expect(inspector.bindScope!(host, row, target)).rejects.toThrow(/does not hold 'organisation:record'/);
    // #3530 step 6: a scope's own connection lands in that scope alone.
    const other = scopeId.parse(ulid());
    await expect(inspector.bindScope!(host, { ...row, ownerScopeId: other }, target)).rejects.toThrow(`binds that scope alone, not ${S}`);
    expect(records.size).toBe(0);
    held = [{ connectionId: C, permission: PERMISSION }];
    await inspector.bindScope!(host, row, target);
    await inspector.unbindScope!(host, row, S);
    expect(await inspector.bindings!(host, row)).toEqual([]);
    expect([...records.keys()]).toEqual([`bolagsverket:binding:${S}`]);
  });
});

/**
 * Shopify's registered sweep (#3377): its cursor is written back only over the binding the pass read
 * (`syncWrite: 'swap'`), so a scope unbound while the pass ran keeps its tombstone, and the pass still
 * succeeds. Run through the registration itself, so dropping the registered write mode reddens it.
 */
it("Shopify's registered sweep leaves a scope unbound mid-pass unbound, and succeeds", async () => {
  const mock = new ShopifyMock({
    products: [
      {
        id: 'gid://shopify/Product/11', title: 'Mug', handle: 'mug', status: 'ACTIVE', onlineStoreUrl: null, hasOnlyDefaultVariant: true,
        createdAt: '2026-10-01T08:00:00Z', updatedAt: '2026-11-01T10:00:00Z',
        variants: [{
          id: 'gid://shopify/ProductVariant/111', sku: 'MUG-1', title: 'Default Title', price: '129.00', compareAtPrice: null,
          selectedOptions: [{ name: 'Title', value: 'Default Title' }], inventoryQuantity: 7, inventoryPolicy: 'DENY', inventoryItem: { tracked: true },
        }],
      },
    ],
  });
  const id = connectionId.parse(ulid());
  const t = tenantId.parse(ulid());
  const s = scopeId.parse(ulid());
  const key = `shopify:binding:${s}`;
  const rows = new Map<string, unknown>([
    [key, { scopeId: s, tenantId: t, vertical: 'stores', operation: 'stores/record-commerce', permission: 'commerce:record', externalAccountRef: mock.shop, boundAt: '2026-11-16T00:00:00.000Z' }],
  ]);
  const landed: unknown[] = [];
  const host = {
    admin: {
      listConnectorState: async (_: unknown, prefix: string) => [...rows].filter(([k]) => k.startsWith(prefix)).map(([k, value]) => ({ key: k, value })),
      getConnectorState: async (_: unknown, k: string) => rows.get(k),
      putConnectorState: async (_: unknown, k: string, value: unknown) => void rows.set(k, value),
      swapConnectorState: async (_: unknown, k: string, expected: unknown, value: unknown) => {
        if (JSON.stringify(rows.get(k)) !== JSON.stringify(expected)) return false;
        rows.set(k, value);
        return true;
      },
      openConnection: async () => ({ id, tenantId: t, vertical: 'stores', provider: 'shopify', secret: mock.secret, expiresAt: null }),
      recordConnectionUse: async () => {},
    },
    // The landing unbinds the scope, as a person unbinding it while the pass runs would.
    getConnectorScope: async () => ({
      invoke: async (_operation: string, input: unknown) => {
        landed.push(input);
        rows.set(key, null);
        return { ok: true };
      },
    }),
  } as unknown as ScopeHost;
  const result = await connectorSweepersFor({})['shopify']!(host, id, { fetch: mock.fetch });
  expect(result).toMatchObject({ found: 1, failed: [] });
  expect(landed).toEqual([expect.objectContaining({ record: 'product', productId: '11' })]);
  expect(rows.get(key)).toBeNull();
});

describe('a Scrive dispatch, in process over the call contract (#3377)', () => {
  const T = tenantId.parse(ulid());
  const S = scopeId.parse(ulid());
  const C = connectionId.parse(ulid());
  const ENV = { SCRIVE_BASE_URL: 'https://api-testbed.scrive.test' };
  const INSTANCE = '01JINSTANCE000000000000000A';
  const event = (type: string, payload: unknown) => ({
    id: ulid(),
    type,
    schemaVersion: 1,
    occurredAt: '2026-11-18T09:00:00.000Z',
    tenantId: T,
    scopeId: S,
    actor: ulid(),
    entity: { entityType: 'protocol', entityId: INSTANCE },
    piiClass: 'none',
    payload,
  });
  const requested = () =>
    event('protocol.signatures-requested', {
      instanceId: INSTANCE,
      templateKey: 'anstallningsavtal',
      templateVersion: 1,
      contentHash: 'ab'.repeat(32),
      method: 'scrive',
      parties: [{ requestId: 'req-1', label: 'Anställd', kind: 'external', ref: null, signatureKind: 'primary', contact: { keyId: 'k1', ciphertext: 'sealed' } }],
    });

  /** A drain context whose state lives in a map, holding a Scrive connection or not. */
  function world(connected = true) {
    const mock = new ScriveMock();
    const state = new Map<string, unknown>();
    const unsealed: string[] = [];
    const ctx = {
      tenantId: T,
      scopeId: S,
      vertical: 'meridian',
      admin: {
        openConnection: async () => (connected ? { id: C } : undefined),
        getConnectorState: async (id: string, key: string) => (id === C ? state.get(key) : undefined),
        putConnectorState: async (id: string, key: string, value: unknown) => void (id === C && state.set(key, value)),
        listConnectorState: async () => [...state].map(([key, value]) => ({ key, value })),
      },
      connection: async (provider: string) => {
        if (!connected) throw new Error(`no live '${provider}' connection`);
        return {
          id: C,
          tenantId: T,
          vertical: 'meridian',
          provider,
          expiresAt: null,
          secret: { clientId: 'ci', clientSecret: 'cs', tokenId: 'ti', tokenSecret: 'ts' },
          fetch: mock.fetch,
          unseal: async (cell: { ciphertext: string }) => {
            unsealed.push(cell.ciphertext);
            return JSON.stringify({ email: 'anstalld@example.se' });
          },
          openAttachmentStream: async () => null,
          grants: async () => [],
        };
      },
    };
    const run = (e: ReturnType<typeof event>) => CONNECTORS.find((c) => c.provider === 'scrive')!.dispatch!(ENV, null as never)(ctx as never, e as never);
    return { mock, state, unsealed, run };
  }

  it('sends through the delivery\'s own doors and keeps its ledger live, so a redelivery sends nothing', async () => {
    const w = world();
    await w.run(requested());
    expect(w.mock.documents.size).toBe(1);
    expect(w.unsealed).toEqual(['sealed']);
    expect(w.state.get(`scrive:dispatch:${INSTANCE}`)).toMatchObject({ scopeId: S, tenantId: T, vertical: 'meridian', instanceId: INSTANCE });
    await w.run(requested());
    expect(w.mock.documents.size).toBe(1);
  });

  it('passes over a withdrawal for a tenant with no Scrive connection, and fails a request without one', async () => {
    const w = world(false);
    await w.run(event('protocol.voided', { instanceId: INSTANCE }));
    await expect(w.run(requested())).rejects.toThrow(/no live 'scrive' connection/);
    expect(w.state.size).toBe(0);
  });
});

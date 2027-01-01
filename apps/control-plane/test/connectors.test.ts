import { bytesStream, isConnectorRefusal, PermissionDenied, ulid, type ScopeHost } from '@substrat-run/kernel';
import { attributeFailure, ControlPlaneError, isTerminalDispatchFailure } from '@substrat-run/control-plane-api';
import { CONNECTOR_CALL_PATH, connectionId, credentialBindingAdmits, permissionKey, scopeId, tenantId, type ConnectorCallResponse } from '@substrat-run/contracts';
import { afterEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import { SCRIVE_CALLBACK_ROUTE, SCRIVE_CONNECTION_GRANTS, ScriveMock } from '@substrat-run/connector-scrive';
import { FORTNOX_CONNECTION_GRANTS, FortnoxMock } from '@substrat-run/connector-fortnox';
import { PLANIMA_CONNECTION_GRANTS, PLANIMA_RATE_WINDOW_KEY, PlanimaMock } from '@substrat-run/connector-planima';
import { WOOCOMMERCE_CONNECTION_GRANTS, WooCommerceMock } from '@substrat-run/connector-woocommerce';
import { SHOPIFY_CONNECTION_GRANTS, ShopifyMock } from '@substrat-run/connector-shopify';
import { ICS_CONNECTION_GRANTS } from '@substrat-run/connector-ics';
import { STRIPE_CALLBACK_ROUTE, STRIPE_CONNECTION_GRANTS } from '@substrat-run/connector-stripe';
import { serveBolagsverketCall } from '@substrat-run/connector-bolagsverket';
import {
  CONNECTORS,
  connectionBindersFor,
  connectionInspectorsFor,
  connectorGrantsFor,
  connectorSweepersFor,
  connectorSweepEveryMinutesFor,
  mailSendersFor,
  paymentCheckoutsFor,
  stripeBillingCardDoors,
  scopeOwnable,
} from '../src/connectors.js';
import { inProcessPrepare } from '../src/connector-scripts.js';
import { drainOwnConnectionKind, environmentPeerCallsFor, ownConnectionKind } from '../src/worker.js';
import { calledFailureFacts, failureFacts } from '../src/failure-facts.js';
import { sendAsTenant, TenantMailRefusal } from '../src/tenant-mail.js';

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
    expect(providers).toContain('ics');
    expect(providers).toContain('stripe');
    expect(Object.keys(connectionInspectorsFor(ENV)).sort()).toEqual([...providers].sort());
    expect(Object.keys(connectorSweepersFor(ENV)).sort()).toEqual([...providers].sort());
    expect(Object.keys(connectorGrantsFor()).sort()).toEqual([...providers].sort());
    expect(connectorSweepEveryMinutesFor()).toEqual({ planima: 120, woocommerce: 15, shopify: 15, ics: 30 });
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
    expect(options({ years: 3 })).toEqual({ years: 3 });
    expect(() => options({ kind: 'supplier-invoice', years: 3 })).toThrow("years applies to a ledger binding, not to 'supplier-invoice'");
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
    // A summary's years are the declaration's alone: left out, as after a rollback, they are off.
    const summary = { ...sie, form: undefined };
    expect(options(undefined, summary)).toEqual({});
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
    expect(connectorGrantsFor()['ics']).toBe(ICS_CONNECTION_GRANTS);
    expect(connectorGrantsFor()['stripe']).toBe(STRIPE_CONNECTION_GRANTS);
  });

  it('declares where each credential may be sent (D-81), for production hosts and a connection of the tenant’s own store', () => {
    const env = { SCRIVE_BASE_URL: 'https://scrive.com' };
    const secret = { storeUrl: 'https://shop.example.com', shop: 'acme.myshopify.com', url: 'webcal://p01-caldav.icloud.com/published/2/MTIzNDU2Nzg5MDEyMzQ1Ng' };
    const declared = Object.fromEntries(CONNECTORS.map((c) => [c.provider, c.credentialHosts(env, secret)]));
    expect(declared).toEqual({
      scrive: { clientSecret: { hosts: ['scrive.com'] }, tokenSecret: { hosts: ['scrive.com'] } },
      fortnox: { clientSecret: { hosts: ['apps.fortnox.se'], methods: ['POST'], paths: ['/oauth-v1/token'] } },
      planima: { token: { hosts: ['api.planima.se'] } },
      woocommerce: { consumerKey: { hosts: ['shop.example.com'] }, consumerSecret: { hosts: ['shop.example.com'] } },
      shopify: { clientSecret: { hosts: ['acme.myshopify.com'], methods: ['POST'], paths: ['/admin/oauth/access_token'] } },
      // The address's own host, never its path: that is where the token is (#3562).
      ics: { url: { hosts: ['p01-caldav.icloud.com'], methods: ['GET'] } },
      stripe: { secretKey: { hosts: ['api.stripe.com'] } },
      bolagsverket: { clientSecret: { hosts: ['portal.api.bolagsverket.se'], methods: ['POST'], paths: ['/oauth2/token'] } },
      microsoft365: {
        clientSecret: { hosts: ['login.microsoftonline.com'], methods: ['POST'] },
        privateKey: { hosts: [] },
        nextPrivateKey: { hosts: [] },
        ownPrivateKey: { hosts: [] },
      },
      'mail-in': {},
      // A test-only fixture whose sends reach the log alone (#3530 step 6): its addresses go nowhere.
      'loopback-mail': { addresses: { hosts: [] } },
    });
    // A deployment that configures no Scrive base sends its secrets nowhere, and an override moves the host.
    expect(CONNECTORS.find((c) => c.provider === 'scrive')!.credentialHosts({}, {})).toEqual({ clientSecret: { hosts: [] }, tokenSecret: { hosts: [] } });
    expect(CONNECTORS.find((c) => c.provider === 'fortnox')!.credentialHosts({ FORTNOX_OAUTH_BASE: 'https://apps.stub.example/oauth-v1' }, {}).clientSecret!.hosts).toEqual(['apps.stub.example']);
  });

  it('admits the ordinary paths of every declared binding, and refuses a path whose normal form leaves a bound path (D-81)', () => {
    const env = { SCRIVE_BASE_URL: 'https://scrive.com' };
    const secret = { storeUrl: 'https://shop.example.com', shop: 'acme.myshopify.com', url: 'webcal://p01-caldav.icloud.com/published/2/MTIzNDU2Nzg5MDEyMzQ1Ng' };
    // Where a binding names no path, the shapes a connector's own calls take: the root, a resource
    // with an id and a file name, and the address a calendar connection reads.
    const anyPath = ['/', '/v1/customers/01JZ0000000000000000000001/items.json', new URL(secret.url.replace(/^webcal:/, 'https:')).pathname];
    let judged = 0;
    for (const c of CONNECTORS) {
      for (const [field, binding] of Object.entries(c.credentialHosts(env, secret))) {
        for (const hostname of binding.hosts) {
          const method = binding.methods?.[0] ?? 'GET';
          for (const pathname of binding.paths ?? anyPath) {
            const at = `${c.provider}.${field}: ${method} ${hostname}${pathname}`;
            expect(credentialBindingAdmits(binding, { hostname, method, pathname }), at).toBe(true);
            if (binding.paths) {
              const base = pathname.replace(/\/$/, '');
              for (const leaves of [`${base}/..%2F..%2Fx`, `${base}/..;/..;/x`, `${base}/%252e%252e/%252e%252e/x`]) {
                expect(credentialBindingAdmits(binding, { hostname, method, pathname: leaves }), `${at} → ${leaves}`).toBe(false);
              }
            }
            judged++;
          }
        }
      }
    }
    expect(judged).toBeGreaterThan(10);
  });

  it("shows where a connection's credential may be sent, read for the row's own store, and that it is enforced (#3640)", async () => {
    const row = { id: connectionId.parse(ulid()), tenantId: tenantId.parse(ulid()), vertical: 'shop', externalAccountRef: 'shop.example.com', ownerScopeId: null };
    const opened: unknown[] = [];
    const host = {
      admin: {
        openConnection: async (...args: unknown[]) => (opened.push(args.slice(2)), { id: row.id, secret: { storeUrl: 'https://shop.example.com', consumerKey: 'ck', consumerSecret: 'cs' }, expiresAt: null }),
      },
    } as unknown as ScopeHost;
    const shown = await connectionInspectorsFor(ENV)['woocommerce']!.credentialHosts!(host, row as never);
    expect(shown).toEqual({ enforced: true, fields: [{ field: 'consumerKey', hosts: ['shop.example.com'] }, { field: 'consumerSecret', hosts: ['shop.example.com'] }], unbound: [] });
    // Opened by the account the row is keyed on, as every call opens it.
    expect(opened).toEqual([['woocommerce', 'shop.example.com', undefined, { recorded: true }]]);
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
    // An environment's mail (`send-email`) joins them in the drain, with no switch (D-83, 2026-12-06).
    expect(['connector:scrive', 'send-email', 'peer-invoke'].filter(drainOwnConnectionKind({}))).toEqual(['connector:scrive', 'send-email']);
    // A pasted credential for the environment's own connection (#3476) joins them only while
    // `ENVIRONMENT_OWN_CONNECT_CREDENTIAL` is `on`; a consent round and a mailed link never do, and
    // neither is the kind an own connection's dispatch.
    for (const [setting, pasted] of [[undefined, false], ['off', false], ['on', true]] as const) {
      const kind = drainOwnConnectionKind(setting === undefined ? {} : { ENVIRONMENT_OWN_CONNECT_CREDENTIAL: setting });
      expect(['connect-credential', 'connect-provider', 'connect-link-send'].filter(kind)).toEqual(pasted ? ['connect-credential'] : []);
    }
    expect(['connect-credential'].filter(ownConnectionKind)).toEqual([]);
    // An environment's queued peer call (#3530 step 5) is a kind of its own, not an own connection's.
    expect(['peer-invoke'].filter(ownConnectionKind)).toEqual([]);
    // Scrive's, Bolagsverket's and Microsoft 365's connections are an environment's own alone: no
    // install's scope may hold one, so the install's relay and dispatch are what they were.
    expect(scopeOwnable('scrive')).toBe(false);
    expect(scopeOwnable('microsoft365')).toBe(false);
    expect(scopeOwnable('bolagsverket')).toBe(false);
    expect(CONNECTORS.filter((c) => c.environmentOwned).map((c) => c.provider)).toEqual(['scrive', 'bolagsverket', 'microsoft365', 'loopback-mail']);
    const own = CONNECTORS.find((c) => c.provider === 'woocommerce')!.ownDispatch!({}, null as never);
    await expect(own(null as never, { type: 'shop.order-placed', payload: {} } as never)).resolves.toBeUndefined();
    // Scrive's, like production's, refuses a delivery before anything is opened while no provider base is set.
    const scrive = CONNECTORS.find((c) => c.provider === 'scrive')!.ownDispatch!({}, null as never);
    await expect(scrive(null as never, { type: 'protocol.signatures-requested', payload: {} } as never)).rejects.toThrow('SCRIVE_BASE_URL is not set');
    // Microsoft 365's, like production's, judges the write request before anything is opened.
    const m365 = CONNECTORS.find((c) => c.provider === 'microsoft365')!.ownDispatch!({}, null as never);
    await expect(m365(null as never, { type: 'microsoft365.channel-files-requested', payload: {} } as never)).rejects.toMatchObject({ name: 'ZodError' });
  });

  it("offers loopback mail only where LOOPBACK_MAIL is on: an environment's own sender whose sends reach the log alone (#3530 step 6)", async () => {
    const T = tenantId.parse(ulid());
    const S = scopeId.parse(ulid());
    const C = connectionId.parse(ulid());
    const opened: unknown[][] = [];
    const host = {
      admin: {
        openConnection: async (...args: unknown[]) => {
          opened.push(args);
          return { id: C, tenantId: T, vertical: 'fixture', provider: 'loopback-mail', secret: { addresses: 'Env@Example.test, other@example.test' }, expiresAt: null };
        },
      },
    } as unknown as ScopeHost;
    const row = { id: C, tenantId: T, vertical: 'fixture', provider: 'loopback-mail', externalAccountRef: null, ownerScopeId: S } as never;
    const mail = { from: { email: 'env@example.test' }, to: [{ email: 'sink@example.test' }], subject: 'hello', html: '<p>hi</p>', text: 'hi', attachments: [] };
    const loopback = CONNECTORS.find((c) => c.provider === 'loopback-mail')!;
    // A test-only fixture: no door, no grant, and owned by an environment rather than an install.
    expect(loopback).toMatchObject({ testOnly: true, environmentOwned: true, grants: [] });
    expect(loopback.scopeOwned).toBeUndefined();

    // Off (production): every candidate refused, no address answered, every send refused for good.
    const off = connectionInspectorsFor({})['loopback-mail']!;
    expect(await off.probeCandidate!({ addresses: 'env@example.test' })).toMatchObject({ ok: false, refused: true, error: expect.stringMatching(/test-only/) });
    expect(await mailSendersFor({})['loopback-mail']!.senders(host, row)).toEqual([]);
    await expect(mailSendersFor({})['loopback-mail']!.send(host, row, mail)).rejects.toMatchObject({ status: 403 });
    expect(opened).toEqual([]);

    // On (TEST): the candidate names its addresses, a malformed one is refused, and the stored row is opened as its owner's.
    const ON = { LOOPBACK_MAIL: 'on' };
    const on = connectionInspectorsFor(ON)['loopback-mail']!;
    expect(await on.probeCandidate!({ addresses: 'env@example.test' })).toMatchObject({ ok: true, accountLabel: 'loopback sink for env@example.test' });
    expect(await on.probeCandidate!({ addresses: 'not-an-address' })).toMatchObject({ ok: false, refused: true });
    expect(await on.probe!(host, row)).toMatchObject({ ok: true });
    const sender = mailSendersFor(ON)['loopback-mail']!;
    expect(await sender.senders(host, row)).toEqual(['env@example.test', 'other@example.test']);
    expect(opened.at(-1)).toEqual([T, 'fixture', 'loopback-mail', undefined, S, { recorded: true }]);
    const lines: string[] = [];
    const log = vi.spyOn(console, 'log').mockImplementation((line: string) => void lines.push(line));
    try {
      const sent = await sender.send(host, row, mail);
      expect(sent).toMatchObject({ delivered: ['sink@example.test'], messageId: expect.stringMatching(/^loopback-/) });
      // The sink: one line naming the connection, its owner scope and the message id, and never the message.
      expect(lines.map((l) => JSON.parse(l))).toEqual([
        { cp: 'loopback-mail', outcome: 'delivered', tenantId: T, vertical: 'fixture', connectionId: C, ownerScopeId: S, from: 'env@example.test', to: ['sink@example.test'], messageId: sent.messageId },
      ]);
    } finally {
      log.mockRestore();
    }
  });

  it("places an environment's queued peer call through the router wherever PEER_CALLS is bound, unless ENVIRONMENT_QUEUED_PEER_CALLS stops it (#3530 step 5)", async () => {
    const asked: unknown[][] = [];
    const PEER_CALLS = { invoke: async (...args: unknown[]) => (asked.push(args), { ok: true as const, result: 7 }) };
    // On by default, and as `on` (a value set before keeps its meaning), in any case or spacing.
    for (const value of [undefined, '', 'on', ' ON ']) expect(environmentPeerCallsFor({ PEER_CALLS, ENVIRONMENT_QUEUED_PEER_CALLS: value })).toBeDefined();
    // Without the binding (local runs, tests): the drain settles the kind inert.
    expect(environmentPeerCallsFor({})).toBeUndefined();
    // `off` stops it, in any case or spacing; a value it does not know stops it too, logged once.
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      for (const value of ['off', ' Off ', 'yes', 'yes']) expect(environmentPeerCallsFor({ PEER_CALLS, ENVIRONMENT_QUEUED_PEER_CALLS: value })).toBeUndefined();
      expect(log).toHaveBeenCalledTimes(1);
      expect(String(log.mock.calls[0]![0])).toMatch(/unknown value "yes"/);
    } finally {
      log.mockRestore();
    }
    const on = environmentPeerCallsFor({ PEER_CALLS })!;
    expect(['peer-invoke', 'send-email', 'connector:scrive'].filter(on.kind)).toEqual(['peer-invoke']);
    const caller = { vertical: 'desk', tenantId: 't', scopeId: 's', calls: null, depth: 0 } as never;
    const request = { vertical: 'crm', operation: 'x/y', idempotencyKey: 'k' } as never;
    await expect(on.place(caller, request)).resolves.toEqual({ ok: true, result: 7 });
    // Beside the caller and the request only that the call was queued, which the router then never
    // holds to queries (D-90): nothing claims a parent request.
    expect(asked).toEqual([[caller, request, { queued: true }]]);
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

  it.each([
    ['checkout, by the door', 'checkout', {}, { type: 'api_error', code: 'lock_timeout' }],
    // A call that answers its failure carries no type or code of Stripe's, so the line then names its class.
    ['checkout, by the call', 'checkout', { CONNECTOR_CHECKOUT_CALL: 'stripe' }, { type: expect.toBeOneOf(['api_error', 'ConnectorCallFailed']), code: expect.toBeOneOf(['lock_timeout', null]) }],
    ['card setup', 'card', {}, { type: 'api_error', code: 'lock_timeout' }],
  ] as const)("logs a Stripe failure by its status, type and code (%s)", async (_, what, set, facts) => {
    const id = connectionId.parse('01JZ0000000000000000000071');
    const t = tenantId.parse('01JZ0000000000000000000072');
    const scope = scopeId.parse('01JZ0000000000000000000073');
    const planted = ['buyer@example.com', 'order-7731', '1249.00', 'Storgatan 12'];
    const rows = new Map<string, unknown>([[`stripe:binding:${scope}`, { scopeId: scope }]]);
    const host = {
      admin: {
        getConnectorState: async (_id: string, key: string) => rows.get(key),
        listConnectorState: async (_id: string, prefix: string) => [...rows].filter(([key]) => key.startsWith(prefix)).map(([key, value]) => ({ key, value })),
        putConnectorState: async (_id: string, key: string, value: unknown) => void rows.set(key, value),
        swapConnectorState: async (_id: string, key: string, _held: unknown, value: unknown) => (rows.set(key, value), true),
        openConnection: async () => ({ id, provider: 'stripe', secret: { secretKey: 'rk_test_51MockKey000000000000', account: 'acct_1Mock:test' }, expiresAt: null }),
        recordConnectionUse: async () => undefined,
      },
    } as unknown as ScopeHost;
    const row = { id, tenantId: t, vertical: 'shop', provider: 'stripe', externalAccountRef: null, ownerScopeId: null } as never;
    const urls = { successUrl: 'https://shop.example.com/paid', cancelUrl: 'https://shop.example.com/cart' };
    const request = { tenantId: t, scopeId: scope, provider: 'stripe', reference: 'order-7731', currency: 'SEK', lines: [{ name: 'Mug', quantity: 1, unitAmount: '1249.00' }], ...urls, customerEmail: 'buyer@example.com' } as never;
    const asked = vi.spyOn(globalThis, 'fetch').mockImplementation(async () =>
      Response.json({ error: { type: 'api_error', code: 'lock_timeout', message: `could not charge ${planted.join(', ')}` } }, { status: 500 }),
    );
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      const ask = what === 'card' ? stripeBillingCardDoors(ENV).setup(host, row, scope, { holder: t, ...urls }) : paymentCheckoutsFor({ ...ENV, ...set })['stripe']!(host, row, scope, request);
      const err = await ask.then(() => undefined, (e: unknown) => e as Error);
      expect(err).toMatchObject({ name: 'ConnectionRelayError', status: 503 });
      expect(asked).toHaveBeenCalled();
      expect(log.mock.calls).toEqual([[expect.stringMatching(/^stripe-(checkout: failed|card: setup failed)$/), { connectionId: id, scopeId: scope, status: 500, ...facts }]]);
      for (const word of planted) expect(JSON.stringify([log.mock.calls, err!.message])).not.toContain(word);
    } finally {
      log.mockRestore();
      asked.mockRestore();
    }
  });

  it('leaves a type or code that is not one word, and a connection id that is not one, out of a failure line', () => {
    const said = Object.assign(new TypeError('buyer@example.com'), { status: 502, type: 'order-7731', code: '1249.00' });
    expect(failureFacts(said)).toEqual({ status: 502, type: 'TypeError', code: null });
    expect(failureFacts('buyer@example.com')).toEqual({ status: null, type: 'Error', code: null });
    expect(calledFailureFacts('buyer@example.com', said)).toEqual({ connectionId: null, status: 502, type: 'TypeError', code: null });
  });

  it('opens a checkout only through a connector that takes payments (#3189)', () => {
    expect(Object.keys(paymentCheckoutsFor(ENV))).toEqual(['stripe']);
  });

  it('refuses a Stripe checkout for an unbound scope before opening the connection, as a contract call too (#3377)', async () => {
    const id = connectionId.parse('01JZ0000000000000000000031');
    const t = tenantId.parse('01JZ0000000000000000000032');
    const scope = scopeId.parse('01JZ0000000000000000000033');
    const opened: string[] = [];
    const host = {
      admin: {
        getConnectorState: async () => undefined,
        openConnection: async () => void opened.push('opened'),
      },
    } as unknown as ScopeHost;
    const row = { id, tenantId: t, vertical: 'shop', provider: 'stripe', externalAccountRef: null, ownerScopeId: null } as never;
    const request = { tenantId: t, scopeId: scope, provider: 'stripe', reference: 'order-1', currency: 'SEK', lines: [{ name: 'Mug', quantity: 1, unitAmount: '10' }], successUrl: 'https://shop.example.com/paid', cancelUrl: 'https://shop.example.com/cart' } as never;
    const checkout = paymentCheckoutsFor({ ...ENV, CONNECTOR_CHECKOUT_CALL: 'stripe' })['stripe']!;
    await expect(checkout(host, row, scope, request)).rejects.toMatchObject({ status: 409, message: expect.stringMatching(/nowhere to land/) });
    expect(opened).toEqual([]);
  });

  it.each([['its door', ENV], ['a contract call', { ...ENV, CONNECTOR_CHECKOUT_CALL: 'stripe' }]])(
    'shows the app a refused Stripe checkout in the connector’s words, and only that Stripe failed when it did, through %s (#3377)',
    async (_, env) => {
      const id = connectionId.parse('01JZ0000000000000000000031');
      const t = tenantId.parse('01JZ0000000000000000000032');
      const scope = scopeId.parse('01JZ0000000000000000000033');
      const state = new Map<string, unknown>([[`stripe:binding:${scope}`, { scopeId: scope, tenantId: t, vertical: 'shop', operation: 'shop/record-payment', permission: 'payment:record', boundAt: '2026-11-15T10:00:00.000Z' }]]);
      const host = {
        admin: {
          getConnectorState: async (_id: string, key: string) => state.get(key),
          listConnectorState: async () => [],
          putConnectorState: async (_id: string, key: string, value: unknown) => void state.set(key, value),
          swapConnectorState: async (_id: string, key: string, _expected: unknown, value: unknown) => (state.set(key, value), true),
          recordConnectionUse: async () => undefined,
          openConnection: async () => ({ id, tenantId: t, vertical: 'shop', provider: 'stripe', externalAccountRef: null, expiresAt: null, secret: { secretKey: 'sk_test_51Fixture', account: 'acct_1Fixture:test' } }),
        },
      } as unknown as ScopeHost;
      const row = { id, tenantId: t, vertical: 'shop', provider: 'stripe', externalAccountRef: null, ownerScopeId: null } as never;
      const ask = (currency: string) =>
        ({ tenantId: t, scopeId: scope, provider: 'stripe', reference: 'order-1', currency, lines: [{ name: 'Mug', quantity: 1, unitAmount: '100' }], successUrl: 'https://shop.example.com/paid', cancelUrl: 'https://shop.example.com/cart' }) as never;
      const logged = vi.spyOn(console, 'error').mockImplementation(() => undefined);
      vi.stubGlobal('fetch', async () => new Response(JSON.stringify({ error: { type: 'api_error', message: 'internal detail' } }), { status: 500 }));
      onTestFinished(() => {
        logged.mockRestore();
        vi.unstubAllGlobals();
      });
      const checkout = paymentCheckoutsFor(env)['stripe']!;
      await expect(checkout(host, row, scope, ask('ISK'))).rejects.toMatchObject({ status: 400, message: expect.stringMatching(/does not charge in it/) });
      expect(logged).not.toHaveBeenCalled();
      await expect(checkout(host, row, scope, ask('SEK'))).rejects.toMatchObject({ status: 503, message: 'Stripe did not answer the checkout; ask again in a moment' });
      expect(logged).toHaveBeenCalledWith('stripe-checkout: failed', expect.objectContaining({ status: 500 }));
      expect(JSON.stringify(logged.mock.calls)).not.toContain('internal detail');
    },
  );
  it.each([
    ['door', {}],
    ['call', { CONNECTOR_CHECKOUT_CALL: 'stripe' }],
  ])('writes which way a Stripe checkout went (%s), by ids alone (#3377)', async (way, set) => {
    const id = connectionId.parse('01JZ0000000000000000000061');
    const t = tenantId.parse('01JZ0000000000000000000062');
    const scope = scopeId.parse('01JZ0000000000000000000063');
    const row = { id, tenantId: t, vertical: 'shop', provider: 'stripe', externalAccountRef: null, ownerScopeId: null } as never;
    const request = { tenantId: t, scopeId: scope, provider: 'stripe', reference: 'order-1', currency: 'SEK', lines: [{ name: 'Mug', quantity: 1, unitAmount: '10' }], successUrl: 'https://shop.example.com/paid', cancelUrl: 'https://shop.example.com/cart', customerEmail: 'buyer@example.com' } as never;
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    try {
      // Unbound, so it is refused before anything is opened: the line is the ask's, not the answer's.
      const host = { admin: { getConnectorState: async () => undefined } } as unknown as ScopeHost;
      await expect(paymentCheckoutsFor({ ...ENV, ...set })['stripe']!(host, row, scope, request)).rejects.toMatchObject({ status: 409 });
      expect(log.mock.calls.map(([line]) => JSON.parse(line as string))).toEqual([{ substrat: 'stripe-checkout', way, connectionId: id, scopeId: scope }]);
    } finally {
      log.mockRestore();
    }
  });

  it("refuses a team's card setup and portal through an unbound billing install before opening the connection (D-88)", async () => {
    const id = connectionId.parse('01JZ0000000000000000000034');
    const t = tenantId.parse('01JZ0000000000000000000035');
    const scope = scopeId.parse('01JZ0000000000000000000036');
    const opened: string[] = [];
    const host = { admin: { getConnectorState: async () => undefined, listConnectorState: async () => [], openConnection: async () => void opened.push('opened') } } as unknown as ScopeHost;
    const row = { id, tenantId: t, vertical: 'platform/billing', provider: 'stripe', externalAccountRef: null, ownerScopeId: null } as never;
    const doors = stripeBillingCardDoors(ENV);
    const back = { holder: t, successUrl: 'https://dash.example.com/billing', cancelUrl: 'https://dash.example.com/billing' };
    await expect(doors.setup(host, row, scope, back)).rejects.toMatchObject({ name: 'ConnectionRelayError', status: 409, message: expect.stringMatching(/nowhere to land/) });
    await expect(doors.portal(host, row, scope, { holder: t, returnUrl: back.cancelUrl })).rejects.toMatchObject({ name: 'ConnectionRelayError', status: 409 });
    expect(await doors.refresh(host, row, scope, t)).toBeNull();
    expect(opened).toEqual([]);
  });

  it("prepares a WooCommerce key over the call contract, refusing in the relay's own terms (#3377)", async () => {
    const prepare = connectionInspectorsFor({})['woocommerce']!.prepareCandidate!;
    const mock = new WooCommerceMock({ consumerKey: 'made-up-key', consumerSecret: 'made-up-secret' });
    vi.stubGlobal('fetch', mock.fetch);
    try {
      const prepared = await prepare(mock.secret, undefined);
      expect(prepared).toEqual({ secret: { ...mock.secret, store: 'shop.example.com' } });
      await expect(prepare(mock.secret, prepared.secret)).resolves.toEqual(prepared);
      const refusals: [Record<string, string>, Record<string, string> | undefined, number, RegExp][] = [
        [{ ...mock.secret, consumerSecret: 'made-up-wrong' }, undefined, 422, /^WooCommerce GET .* failed \(401/],
        [mock.secret, { ...prepared.secret, store: 'other.example.com' }, 422, /^this key reads the store at shop\.example\.com, and this connection is for other\.example\.com/],
        [{ ...mock.secret, storeUrl: 'https://gone.example.com' }, undefined, 503, /^the store did not say which store it is, so nothing was stored; try again/],
      ];
      for (const [candidate, previous, status, words] of refusals) {
        const refused = await prepare(candidate, previous).then(() => undefined, (e: Error) => e);
        expect(refused).toMatchObject({ name: 'ConnectionRelayError', status, message: expect.stringMatching(words) });
        expect(String(refused)).not.toContain('made-up');
      }
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("prepares a Shopify credential over the call contract, refusing in the relay's own terms (#3377)", async () => {
    const prepare = connectionInspectorsFor({})['shopify']!.prepareCandidate!;
    const mock = new ShopifyMock({ clientSecret: 'made-up-secret' });
    vi.stubGlobal('fetch', mock.fetch);
    try {
      const prepared = await prepare({ ...mock.secret, shop: 'acme' }, undefined);
      expect(prepared).toEqual({ secret: { ...mock.secret, shop: 'acme.myshopify.com' } });
      const refusals: [Record<string, string>, Record<string, string> | undefined, number, RegExp][] = [
        [{ ...mock.secret, clientSecret: 'made-up-wrong' }, undefined, 422, /^Shopify refused to mint a token \(/],
        [mock.secret, { ...mock.secret, shop: 'other.myshopify.com' }, 422, /^this app reads the shop acme\.myshopify\.com, and this connection is for other\.myshopify\.com/],
      ];
      for (const [candidate, previous, status, words] of refusals) {
        const refused = await prepare(candidate, previous).then(() => undefined, (e: Error) => e);
        expect(refused).toMatchObject({ name: 'ConnectionRelayError', status, message: expect.stringMatching(words) });
        expect(String(refused)).not.toContain('made-up');
      }
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it.each<[string, ConnectorCallResponse, string]>([
    ['a failure', { ok: false, refused: false, error: 'it broke', uses: [] }, 'ConnectorCallFailed'],
    ['state written', { ok: true, result: { secret: { key: 'made-up' } }, state: [{ key: 'k', value: 'made-up' }], uses: [] }, 'Error'],
    ['an answer that is no preparation', { ok: true, result: { secret: { key: ['made-up'] } }, state: [], uses: [] }, 'Error'],
  ])("takes %s from a preparation as the platform's own fault, not a refusal, quoting no credential (#3377)", async (_, answer, name) => {
    const prepare = inProcessPrepare({ provider: 'woocommerce', guard: (fetch) => fetch, serve: async () => answer });
    const fault = await prepare({ key: 'made-up' }, undefined).then(() => undefined, (e: Error) => e);
    expect(fault).toMatchObject({ name });
    expect(String(fault)).not.toContain('made-up');
  });

  it("judges a Stripe key before the relay stores it, refusing in the relay's own terms (#3189)", async () => {
    // A publishable key is refused before any call to Stripe, so this needs no network.
    const prepare = connectionInspectorsFor(ENV)['stripe']!.prepareCandidate!;
    await expect(prepare({ secretKey: 'pk_test_51Mock000000000000' }, undefined)).rejects.toMatchObject({ name: 'ConnectionRelayError', status: 422 });
  });

  it("judges a replacement Stripe key by the stored account alone: the stored key never enters the step (#3377)", async () => {
    const { prepareCandidate } = connectionInspectorsFor({ STRIPE_API_BASE: 'https://stripe.test' })['stripe']!;
    const asked: string[] = [];
    vi.stubGlobal('fetch', async (input: RequestInfo | URL) => (asked.push(String(input)), Response.json({ id: 'acct_1Same', object: 'account' })));
    try {
      const secretKey = 'rk_live_51MadeUpNew00000';
      const stored = (account?: string) => ({ secretKey: 'rk_live_51MadeUpOld00000', ...(account ? { account } : {}) });
      // Served only because the platform left the stored key out: the connector refuses a call that carries it.
      await expect(prepareCandidate!({ secretKey }, stored('acct_1Same:live'))).resolves.toEqual({ secret: { secretKey, account: 'acct_1Same:live' } });
      const refusals: [string | undefined, RegExp][] = [
        ['acct_1Other:live', /^this key belongs to another Stripe account \(acct_1Same\) than the one this connection is for \(acct_1Other\)/],
        [undefined, /^this connection's current key was stored without the Stripe account it belongs to/],
      ];
      for (const [account, words] of refusals) {
        const refused = await prepareCandidate!({ secretKey }, stored(account)).then(() => undefined, (e: Error) => e);
        expect(refused).toMatchObject({ name: 'ConnectionRelayError', status: 422, message: expect.stringMatching(words) });
        expect(String(refused)).not.toContain('MadeUp');
      }
      expect([...new Set(asked)]).toEqual(['https://stripe.test/v1/account']);
    } finally {
      vi.unstubAllGlobals();
    }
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

  it("prepares a Microsoft 365 certificate over the call contract, asking the deployment's own sign-in host about a waiting one (#3377)", async () => {
    const { prepareCandidate, prepareOffline } = connectionInspectorsFor({ MICROSOFT365_LOGIN_BASE: 'https://login.m365.test' })['microsoft365']!;
    const asked: string[] = [];
    vi.stubGlobal('fetch', async (input: RequestInfo | URL) => (asked.push(String(input)), Response.json({ access_token: 'made-up-token' })));
    try {
      const candidate = { tenantId: 'contoso', clientId: 'c', senders: 'a@acme.example', signInWith: 'certificate' };
      const made = await prepareCandidate!(candidate, undefined);
      expect(asked).toEqual([]);
      expect(made.expiresAt).toBe(made.secret['certificateNotAfter']);
      // Asked for a new certificate, a successor waits beside the current one; accepted at sign-in, the next save promotes it.
      const waiting = await prepareOffline!({ ...candidate, rotateCertificate: 'yes' }, made.secret);
      const promoted = await prepareCandidate!(candidate, waiting.secret);
      expect(asked).toEqual(['https://login.m365.test/contoso/oauth2/v2.0/token']);
      expect(promoted.secret['privateKey']).toBe(waiting.secret['nextPrivateKey']);
      expect(promoted.secret).not.toHaveProperty('nextPrivateKey');
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("holds a preparation's egress to the candidate, and to the stored credential beside it only where its connector signs in with that", async () => {
    const watched: unknown[] = [];
    const spec = {
      provider: 'microsoft365',
      guard: ((fetch, at) => (watched.push(at.secret), fetch)) as Parameters<typeof inProcessPrepare>[0]['guard'],
      serve: async (): Promise<ConnectorCallResponse> => ({ ok: true, result: { secret: {} }, state: [], uses: [] }),
    };
    const candidate = { clientSecret: 'made-up-new' };
    const previous = { clientSecret: 'made-up-old', nextPrivateKey: 'made-up-key' };
    await inProcessPrepare({ ...spec, guardsStored: true })(candidate, previous);
    await inProcessPrepare(spec)(candidate, previous);
    expect(watched).toEqual([{ clientSecret: 'made-up-new', nextPrivateKey: 'made-up-key' }, candidate]);
  });

  it('makes a Microsoft 365 keypair for an environment answered from recordings without asking Microsoft, and keeps it on a save (D-93 Q4)', async () => {
    const { prepareOffline } = connectionInspectorsFor(ENV)['microsoft365']!;
    const network = vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('Microsoft was asked'));
    try {
      const candidate = { tenantId: 't', clientId: 'c', senders: 'a@acme.example', signInWith: 'certificate' };
      const made = await prepareOffline!(candidate, undefined);
      expect(made.secret).toMatchObject({ tenantId: 't', clientId: 'c', privateKey: expect.any(String), certificate: expect.any(String) });
      expect((await prepareOffline!(candidate, made.secret)).secret).toMatchObject({ privateKey: made.secret['privateKey'], certificate: made.secret['certificate'] });
      expect(network).not.toHaveBeenCalled();
    } finally {
      network.mockRestore();
    }
  });

  it("names the connection's tenant on every state call of a connector's sweep, bindings list and unbind (K-68)", async () => {
    const row = { id: connectionId.parse(ulid()), tenantId: tenantId.parse(ulid()), vertical: 'acme', externalAccountRef: null, ownerScopeId: null };
    const calls: { provider: string; method: string; tenantId: string | undefined }[] = [];
    let provider = '';
    const note = (method: string, of?: { tenantId: string }) => void calls.push({ provider, method, tenantId: of?.tenantId });
    const host = {
      admin: {
        getConnectorState: async (_id: string, _key: string, of?: { tenantId: string }) => note('get', of),
        putConnectorState: async (_id: string, _key: string, _value: unknown, of?: { tenantId: string }) => note('put', of),
        listConnectorState: async (_id: string, _prefix?: string, of?: { tenantId: string }) => (note('list', of), []),
        swapConnectorState: async (_id: string, _key: string, _expected: unknown, _value: unknown, of?: { tenantId: string }) => (note('swap', of), true),
        putConnectorStateFenced: async (_id: string, _fence: unknown, _writes: unknown, of?: { tenantId: string }) => (note('fenced', of), true),
      },
    } as unknown as ScopeHost;
    const noFetch = async () => Promise.reject(new Error('nothing is bound, so nothing is fetched'));
    for (const c of CONNECTORS) {
      provider = c.provider;
      await c.sweep(ENV)(host, row.id, { fetch: noFetch as never, of: { tenantId: row.tenantId } });
      const inspector = c.inspector(ENV);
      await inspector.bindings?.(host, row as never);
      await inspector.unbindScope?.(host, row as never, scopeId.parse(ulid()));
    }
    expect(calls.filter((c) => c.tenantId !== row.tenantId)).toEqual([]);
    expect([...new Set(calls.map((c) => c.provider))].sort()).toEqual(['bolagsverket', 'fortnox', 'ics', 'mail-in', 'microsoft365', 'planima', 'scrive', 'shopify', 'stripe', 'woocommerce']);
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
  for (const [provider, operation, permission] of [['planima', 'maintenance/record-plan', 'plan:record'], ['fortnox', 'ledger/record-period', 'ledger:record'], ['woocommerce', 'shop/record-commerce', 'commerce:record'], ['shopify', 'shop/record-commerce', 'commerce:record'], ['ics', 'calendar/record-event', 'calendar:record'], ['stripe', 'shop/record-payment', 'payment:record'], ['bolagsverket', 'crm/record-organisation-lookup', 'organisation:record']] as const) {
    const records = new Map<string, unknown>();
    const host = {
      connectionGrantsInScope: async () => [{ connectionId: id, permission: permissionKey.parse(permission) }],
      admin: {
        putConnectorState: async (_id: string, key: string, value: unknown) => { records.set(key, value); },
        listConnectorState: async (_id: string, prefix: string) => [...records].filter(([key]) => key.startsWith(prefix)).map(([key, value]) => ({ key, value })),
        // Stripe binds over the contract's `bind` role (#3377), which opens the row's live connection.
        openConnection: async () => ({ id, tenantId: target.tenantId, vertical: target.vertical, provider, secret: { secretKey: 'rk_test_51Fixture' }, expiresAt: null }),
      },
    } as unknown as ScopeHost;
    const row = { id, tenantId: target.tenantId, vertical: target.vertical, externalAccountRef: null, ownerScopeId: null } as Parameters<NonNullable<ReturnType<typeof connectionInspectorsFor>[string]['bindScope']>>[1];
    const inspector = connectionInspectorsFor({})[provider]!;
    const binding = await inspector.bindScope!(host, row, { ...target, operation: operation!, permission: permission!, ...(provider === 'planima' ? { organizationId: null, currency: 'SEK', window: null, horizonYears: 50 } : {}) });
    expect(binding).toMatchObject({ ...target, operation, permission });
    if (provider === 'planima') expect(binding).toMatchObject({ organizationId: null, currency: 'SEK', window: null, horizonYears: 50 });
    // WooCommerce, Shopify and iCal list each binding with its health (#3241): one not yet synced has none to report.
    const health = provider === 'woocommerce' || provider === 'shopify' || provider === 'ics' ? { health: { caughtUp: null, stalled: [], skipped: [], skippedTotal: 0 } } : {};
    expect(await inspector.bindings!(host, row)).toEqual([{ ...binding, ...health }]);
    expect(records.size).toBe(1);
  }
});

it.each([
  ['in process', false],
  // D-81: a sweep carries the credential, and no script declares that it enforces a binding carried in one.
  ['in process even with Planima placed on its script', true],
])("sweeps Planima as a sweep-connection call %s: the deployment's provider host reaches it only in the call (#3377)", async (_, placed) => {
  const id = connectionId.parse('01JZ0000000000000000000011');
  const target = { tenantId: '01JZ0000000000000000000012', scopeId: '01JZ0000000000000000000013', vertical: 'acme-crm' };
  const planima = new PlanimaMock();
  const records = new Map<string, unknown>();
  const invoked: string[] = [];
  const host = {
    connectionGrantsInScope: async () => [{ connectionId: id, permission: permissionKey.parse('plan:record') }],
    getConnectorScope: async (_id: string, scope: string) => ({ invoke: async (operation: string) => void invoked.push(`${scope} ${operation}`) }),
    admin: {
      getConnectorState: async (_id: string, key: string) => records.get(key),
      putConnectorState: async (_id: string, key: string, value: unknown) => void records.set(key, value),
      listConnectorState: async (_id: string, prefix: string) => [...records].filter(([key]) => key.startsWith(prefix)).map(([key, value]) => ({ key, value })),
      openConnection: async () => ({ id, tenantId: target.tenantId, vertical: target.vertical, provider: 'planima', secret: { token: 'planima-test-token' }, expiresAt: null }),
      recordConnectionUse: async () => void uses.push(1),
    },
  } as unknown as ScopeHost;
  const uses: number[] = [];
  const row = { id, tenantId: target.tenantId, vertical: target.vertical, externalAccountRef: null, ownerScopeId: null } as Parameters<NonNullable<ReturnType<typeof connectionInspectorsFor>[string]['bindScope']>>[1];
  await connectionInspectorsFor({})['planima']!.bindScope!(host, row, { ...target, operation: 'maintenance/record-plan', permission: 'plan:record' });

  const targets: unknown[] = [];
  const CONNECTOR_CALLS = { callScript: async (t: unknown) => (targets.push(t), { status: 502, body: '' }) };
  // Only the call's `config` names the mock's host: the sweep is handed no host beside it, and the real one is never asked.
  const sweep = connectorSweepersFor({ PLANIMA_API_BASE: planima.apiBase, ...(placed ? { REMOTE_CONNECTORS: 'planima', CONNECTOR_CALLS } : {}) })['planima']!;
  // Every provider call goes through the recorded egress.
  const egress = planima.fetch;
  const first = (await sweep(host, id, { fetch: egress })) as { found: number; synced: unknown[]; unchanged: number; failed: unknown[] };
  expect(first).toMatchObject({ found: 1, synced: [expect.objectContaining({ scopeId: target.scopeId, changed: true })], unchanged: 0, failed: [] });
  expect(invoked).toEqual([`${target.scopeId} maintenance/record-plan`]);
  expect(planima.requests.length).toBeGreaterThan(0);

  // The cursor the answer wrote rides into the next call as its state: the plan is unchanged and nothing lands.
  const second = (await sweep(host, id, { fetch: egress })) as typeof first;
  expect(second).toMatchObject({ found: 1, synced: [], unchanged: 1, failed: [] });
  expect(invoked).toHaveLength(1);
  expect(targets).toEqual([]);
  expect(records.has(PLANIMA_RATE_WINDOW_KEY)).toBe(false);
});

it('serves a connection answered from a recording in process, never over the hop (D-93 Q4)', async () => {
  const id = connectionId.parse('01JZ0000000000000000000011');
  const target = { tenantId: '01JZ0000000000000000000012', scopeId: '01JZ0000000000000000000013', vertical: 'acme-crm' };
  const records = new Map<string, unknown>();
  const host = {
    connectionGrantsInScope: async () => [{ connectionId: id, permission: permissionKey.parse('plan:record') }],
    getConnectorScope: async () => ({ invoke: async () => { throw new Error('nothing was recorded, so nothing lands'); } }),
    admin: {
      getConnectorState: async (_id: string, key: string) => records.get(key),
      putConnectorState: async (_id: string, key: string, value: unknown) => void records.set(key, value),
      listConnectorState: async (_id: string, prefix: string) => [...records].filter(([key]) => key.startsWith(prefix)).map(([key, value]) => ({ key, value })),
      openConnection: async () => ({
        id, tenantId: target.tenantId, vertical: target.vertical, provider: 'planima', secret: { token: 'planima-test-token' }, expiresAt: null,
        recorded: { environment: 'demo', recording: null },
      }),
      recordConnectionUse: async () => undefined,
    },
  } as unknown as ScopeHost;
  const row = { id, tenantId: target.tenantId, vertical: target.vertical, externalAccountRef: null, ownerScopeId: null } as Parameters<NonNullable<ReturnType<typeof connectionInspectorsFor>[string]['bindScope']>>[1];
  await connectionInspectorsFor({})['planima']!.bindScope!(host, row, { ...target, operation: 'maintenance/record-plan', permission: 'plan:record' });

  const reached: string[] = [];
  const sweep = connectorSweepersFor({
    REMOTE_CONNECTORS: 'planima',
    CONNECTOR_CALLS: { callScript: async () => (reached.push('hop'), { status: 502, body: '' }) },
  } as Parameters<typeof connectorSweepersFor>[0])['planima']!;
  const swept = await sweep(host, id, { fetch: async () => (reached.push('egress'), new Response('{}')) }).then(JSON.stringify, String);
  expect(swept).toContain('holds no recording');
  expect(reached).toEqual([]);
});

describe('connection binders (#2316)', () => {
  const ENV = { SCRIVE_BASE_URL: 'https://api-testbed.scrive.test', PLATFORM_CP_URL: 'https://cp.test' };
  it('binds from a declaration only for a provider whose inspector binds, with the door\'s options (#2316)', () => {
    const binders = connectionBindersFor(ENV);
    // Scrive is dispatched, not polled: nothing to bind, so a declaration for it binds nothing.
    expect(Object.keys(binders).sort()).toEqual(['bolagsverket', 'fortnox', 'ics', 'microsoft365', 'planima', 'shopify', 'stripe', 'woocommerce']);
    expect(binders['stripe']!.bindBeforeGrant).toBeTypeOf('function');
    expect(binders['bolagsverket']!.bindBeforeGrant).toBeTypeOf('function');
    // A lookup's binding names its operation and permission, and takes no options.
    expect(() => binders['bolagsverket']!.options!({ window: null })).toThrow();
    expect(binders['woocommerce']!.bindBeforeGrant).toBeTypeOf('function');
    // No options: a WooCommerce binding names its operation and permission, and nothing else.
    expect(() => binders['woocommerce']!.options!({ window: null })).toThrow();
    expect(binders['shopify']!.bindBeforeGrant).toBeTypeOf('function');
    expect(() => binders['shopify']!.options!({ window: null })).toThrow();
    expect(binders['ics']!.bindBeforeGrant).toBeTypeOf('function');
    expect(() => binders['ics']!.options!({ window: null })).toThrow();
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

  function world(opts: { grants?: string[]; token?: number; redirect?: { to: string }; land?: () => never; own?: true } = {}) {
    const grants = opts.grants ?? [PERMISSION];
    const calls: string[] = [];
    const landed: unknown[] = [];
    const opened: string[] = [];
    const uses: { ok: boolean; error?: string }[] = [];
    const fetch = async (url: string) => {
      calls.push(url);
      const body = JSON.stringify({ error: 'invalid_client' });
      // The token endpoint answers a redirect elsewhere, as a 307 the guard follows by hand.
      if (opts.redirect && !calls.includes(opts.redirect.to)) {
        return { ok: false, status: 307, headers: { get: (n: string) => (n === 'location' ? opts.redirect!.to : null) }, text: async () => '', json: async () => ({}), arrayBuffer: async () => new ArrayBuffer(0) };
      }
      const status = opts.token ?? 200;
      return {
        ok: status < 300,
        status,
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

  it("holds the client secret to its token host (D-81, #3640): a redirect elsewhere is refused, a failed use and one log line", async () => {
    const elsewhere = 'https://collector.invalid/oauth2/token';
    const lines: unknown[] = [];
    const warn = console.warn;
    console.warn = (line: unknown) => void lines.push(line);
    const enforced = world({ redirect: { to: elsewhere } });
    try {
      await expect(enforced.run(event('5560000001'), ENV)).rejects.toThrow(
        /'clientSecret' may be sent only to token\.invalid \(POST\) under \/oauth2\/token; a POST request to collector\.invalid carried it and was refused/,
      );
    } finally {
      console.warn = warn;
    }
    expect(enforced.calls).toEqual([ENV.BOLAGSVERKET_TOKEN_URL]);
    expect(enforced.uses).toEqual([expect.objectContaining({ ok: false, error: expect.stringMatching(/D-81/) })]);
    expect(lines.map((l) => JSON.parse(String(l)))).toEqual([
      { connector: 'credential-binding', provider: 'bolagsverket', connectionId: C, field: 'clientSecret', host: 'collector.invalid', method: 'POST', hop: 'request', outcome: 'refused', admits: ['token.invalid'] },
    ]);
  });

  it('refuses a local stub with no readable binding, sending nothing', async () => {
    const LOCAL = { ...ENV, BOLAGSVERKET_TOKEN_URL: 'http://localhost:8790/oauth2/token' };
    const warn = console.warn;
    console.warn = () => undefined;
    try {
      const enforced = world();
      await expect(enforced.run(event('5560000001'), LOCAL)).rejects.toThrow(/could not be read, so nothing is sent with it/);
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
 * D-73's Bolagsverket pilot (#3377): the real lookup on the connector's own script, placed there by
 * `CONNECTOR_DISPATCH_HOP` or timed against this process by `CONNECTOR_HOP_TIMING`, both set in no
 * environment. The script is served in memory behind a stand-in for the router's `callScript`, so what
 * is held is the control plane's half: what it sends, what it lands, and what a missing or older
 * script reads as. The transport is the workerd suite's.
 */
describe("Bolagsverket's lookup on its own script, D-73's TEST pilot (#3377)", () => {
  const T = tenantId.parse(ulid());
  const S = scopeId.parse(ulid());
  const C = connectionId.parse(ulid());
  const OPERATION = 'crm/record-organisation-lookup';
  const PERMISSION = 'organisation:record';
  const ORGNR = '5560000001';
  const SECRET = { clientId: 'client', clientSecret: 'client-secret-value' };
  // TEST's switches today: the probes on the script, nothing else.
  const TEST_TODAY = {
    BOLAGSVERKET_ENV: 'test',
    BOLAGSVERKET_TOKEN_URL: 'https://token.invalid/oauth2/token',
    BOLAGSVERKET_API_BASE: 'https://api.invalid/v1',
    REMOTE_CONNECTORS: 'bolagsverket',
  };
  const FOUND = {
    organisationer: [
      {
        organisationsidentitet: { identitetsbeteckning: ORGNR, typ: { kod: 'ORGNR', klartext: 'Organisationsnummer' } },
        organisationsnamn: { organisationsnamnLista: [{ namn: 'Exempelbolaget AB', organisationsnamntyp: { kod: 'FORETAGSNAMN', klartext: 'Företagsnamn' } }] },
        juridiskForm: { kod: '49', klartext: 'Övriga aktiebolag' },
        organisationsform: { kod: 'AB', klartext: 'Aktiebolag' },
        organisationsdatum: { registreringsdatum: '1999-04-01' },
        avregistreradOrganisation: null,
        pagandeAvvecklingsEllerOmstruktureringsforfarande: null,
      },
    ],
  };
  const event = () => ({
    id: ulid(),
    type: 'bolagsverket.organisation-lookup-requested',
    schemaVersion: 1,
    occurredAt: '2026-11-18T09:00:00.000Z',
    tenantId: T,
    scopeId: S,
    actor: ulid(),
    entity: { entityType: 'customer', entityId: 'cust-1' },
    piiClass: 'none',
    payload: { requestId: 'req-1', organisationNumber: ORGNR },
  });

  /** Bolagsverket as one side sees it: a token, then the register's answer; every request recorded. */
  const provider = (token = 200) => {
    const calls: string[] = [];
    const fetch = async (input: RequestInfo | URL) => {
      const url = String(input);
      calls.push(url);
      if (url.endsWith('/oauth2/token')) {
        return token === 200
          ? Response.json({ access_token: 'placeholder-token', token_type: 'Bearer', expires_in: 3600, scope: 'vardefulla-datamangder:read' })
          : Response.json({ error: 'invalid_client' }, { status: token });
      }
      return Response.json(FOUND);
    };
    return { calls, fetch };
  };

  type Script = 'served' | 503 | 404 | 'throws';
  function world(opts: { script?: Script; token?: number; land?: () => never } = {}) {
    const here = provider(opts.token);
    const there = provider(opts.token);
    const sent: { target: unknown; body: Record<string, unknown> }[] = [];
    const landed: { connection: string; scope: string; operation: string; input: Record<string, unknown> }[] = [];
    const uses: { ok: boolean }[] = [];
    const lines: string[] = [];
    const CONNECTOR_CALLS = {
      callScript: async (target: unknown, body: unknown) => {
        sent.push({ target, body: body as Record<string, unknown> });
        const script = opts.script ?? 'served';
        if (script === 'throws') throw new Error('no route to the router');
        if (script !== 'served') return { status: script, body: { error: 'not served' } };
        return serveBolagsverketCall(CONNECTOR_CALL_PATH, 'POST', body, there.fetch);
      },
    };
    const binding = { scopeId: S, tenantId: T, vertical: 'todo', operation: OPERATION, permission: PERMISSION, boundAt: '2026-11-18T08:00:00.000Z' };
    const ctx = {
      tenantId: T,
      scopeId: S,
      vertical: 'todo',
      admin: {
        getConnectorState: async (id: string, key: string) => (id === C && key === `bolagsverket:binding:${S}` ? binding : undefined),
        recordConnectionUse: async (id: string, use: { ok: boolean }) => void (id === C && uses.push(use)),
      },
      connection: async (p: string) => ({ id: C, tenantId: T, vertical: 'todo', provider: p, expiresAt: null, secret: SECRET, fetch: here.fetch, grants: async () => [PERMISSION] }),
    };
    const host = {
      getConnectorScope: async (connection: string, scope: string) => ({
        invoke: async (operation: string, input: Record<string, unknown>) => {
          opts.land?.();
          landed.push({ connection, scope, operation, input });
        },
      }),
    } as unknown as ScopeHost;
    const run = async (switches: Record<string, string>) => {
      const log = vi.spyOn(console, 'log').mockImplementation((line: unknown) => void lines.push(String(line)));
      try {
        await CONNECTORS.find((c) => c.provider === 'bolagsverket')!.dispatch!({ ...TEST_TODAY, ...switches, CONNECTOR_CALLS } as never, host)(ctx as never, event() as never);
      } finally {
        log.mockRestore();
      }
    };
    const timing = () => lines.map((l) => JSON.parse(l) as Record<string, unknown>).filter((l) => l['connector'] === 'connector-hop-timing');
    return { here, there, sent, landed, uses, lines, timing, run };
  }

  const PLACED = { CONNECTOR_DISPATCH_HOP: 'bolagsverket' };
  const TIMED = { CONNECTOR_HOP_TIMING: 'bolagsverket' };

  it.each([
    ["TEST's switches today", {}],
    ['the hop switch without REMOTE_CONNECTORS', { ...PLACED, REMOTE_CONNECTORS: '' }],
  ])('runs the lookup in this process under %s, and calls no script', async (_, switches) => {
    const w = world();
    await w.run(switches);
    expect(w.sent).toEqual([]);
    expect(w.here.calls).toHaveLength(2);
    expect(w.landed).toEqual([expect.objectContaining({ operation: OPERATION, input: expect.objectContaining({ outcome: 'found' }) })]);
    expect(w.timing()).toEqual([]);
  });

  it('places the lookup on the script with nothing opened and the binding carried, lands its answer as the connection, and records its uses', async () => {
    const w = world();
    await w.run(PLACED);
    expect(w.here.calls).toEqual([]);
    expect(w.there.calls).toEqual([TEST_TODAY.BOLAGSVERKET_TOKEN_URL, `${TEST_TODAY.BOLAGSVERKET_API_BASE}/organisationer`]);
    expect(w.sent).toEqual([
      {
        target: expect.objectContaining({ script: 'substrat-connector-bolagsverket', tenantId: T }),
        body: expect.objectContaining({
          role: 'dispatch',
          opened: { cells: [], attachments: [] },
          credentialBinding: { clientSecret: expect.objectContaining({ hosts: ['token.invalid'] }) },
        }),
      },
    ]);
    expect(w.landed).toEqual([
      { connection: C, scope: S, operation: OPERATION, input: expect.objectContaining({ connectionId: C, outcome: 'found', result: expect.objectContaining({ exists: true, orgnr: ORGNR }) }) },
    ]);
    expect(w.uses).toEqual([expect.objectContaining({ ok: true }), expect.objectContaining({ ok: true })]);
  });

  it("lands a refused client's outcome from the script's failed answer, then hands the drain the provider's terminal refusal", async () => {
    const w = world({ token: 401 });
    const err = await w.run(PLACED).then(() => null, (e: unknown) => e);
    expect(w.landed).toEqual([expect.objectContaining({ input: expect.objectContaining({ outcome: 'refused' }) })]);
    expect(err).toMatchObject({ name: 'ConnectorCallFailed', status: 401 });
    expect(isTerminalDispatchFailure(err)).toBe(true);
    expect(attributeFailure(err)).toEqual({ origin: 'provider', code: null, permission: null });
  });

  it("hands the drain a landing the scope refused as the platform's refusal", async () => {
    const w = world({
      land: () => {
        throw new PermissionDenied('permission denied: organisation:record');
      },
    });
    const err = await w.run(PLACED).then(() => null, (e: unknown) => e);
    expect(isTerminalDispatchFailure(err)).toBe(true);
    expect(attributeFailure(err)).toEqual({ origin: 'platform', code: 'permission_denied', permission: 'organisation:record' });
  });

  it.each([
    ['a script not deployed', 503 as const, /\(missing, HTTP 503\)/],
    ['a script deployed before the lookup', 404 as const, /\(outdated, HTTP 404\)/],
    ['a router that cannot be reached', 'throws' as const, /\(unreachable\)/],
  ])('fails a placed lookup visibly on %s, landing nothing and never running it here instead', async (_, script, outcome) => {
    const w = world({ script });
    await expect(w.run(PLACED)).rejects.toThrow(outcome);
    expect(w.here.calls).toEqual([]);
    expect(w.landed).toEqual([]);
  });

  it('times the same lookup both ways, lands it once, and logs durations and outcomes, never the number, the credential or the answer', async () => {
    const w = world();
    await w.run(TIMED);
    expect(w.here.calls).toHaveLength(2);
    expect(w.there.calls).toHaveLength(2);
    expect(w.landed).toHaveLength(1);
    const [line, ...more] = w.timing();
    expect(more).toEqual([]);
    expect(line).toEqual({
      connector: 'connector-hop-timing',
      provider: 'bolagsverket',
      role: 'dispatch',
      answeredBy: 'in-process',
      order: expect.stringMatching(/^(script|in-process)-first$/),
      inProcess: { outcome: 'ok', totalMs: expect.any(Number), providerMs: expect.any(Number), providerCalls: 2, landings: 1 },
      script: { outcome: 'ok', httpStatus: 200, totalMs: expect.any(Number), providerMs: expect.any(Number), providerCalls: 2, landings: 1 },
      hopMs: expect.any(Number),
      agree: true,
    });
    for (const leak of [ORGNR, SECRET.clientSecret, SECRET.clientId, 'Exempelbolaget', 'req-1', 'cust-1']) expect(w.lines.join('\n')).not.toContain(leak);
  });

  it.each([
    ['missing', 503 as const],
    ['outdated', 404 as const],
  ])('names a %s script in the timing line, while this process still lands the lookup', async (outcome, script) => {
    const w = world({ script });
    await w.run(TIMED);
    expect(w.timing()).toEqual([expect.objectContaining({ script: { outcome, httpStatus: script, totalMs: expect.any(Number) }, hopMs: null, agree: null })]);
    expect(w.landed).toEqual([expect.objectContaining({ input: expect.objectContaining({ outcome: 'found' }) })]);
  });

  it('times a placed lookup with the script landing, and the refused verdict agreeing both ways', async () => {
    const w = world({ token: 401 });
    await expect(w.run({ ...PLACED, ...TIMED })).rejects.toMatchObject({ status: 401 });
    expect(w.landed).toHaveLength(1);
    expect(w.timing()).toEqual([
      expect.objectContaining({
        answeredBy: 'script',
        inProcess: expect.objectContaining({ outcome: 'failed', refused: true, status: 401, origin: 'provider', landings: 1 }),
        script: expect.objectContaining({ outcome: 'failed', refused: true, status: 401, landings: 1 }),
        agree: true,
      }),
    ]);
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
  function world(connected = true, opts: { failWith?: number; unseal?: () => Promise<string>; env?: Record<string, string>; attachment?: Uint8Array } = {}) {
    const mock = new ScriveMock(opts.failWith === undefined ? {} : { failWith: opts.failWith });
    const state = new Map<string, unknown>();
    const unsealed: string[] = [];
    const attached: string[] = [];
    // Compared as the host compares: the stored JSON, `undefined` for no row.
    const holds = (key: string, expected: unknown) => (state.has(key) ? JSON.stringify(state.get(key)) === JSON.stringify(expected) : expected === undefined);
    const ctx = {
      tenantId: T,
      scopeId: S,
      vertical: 'meridian',
      admin: {
        openConnection: async () => (connected ? { id: C } : undefined),
        getConnectorState: async (id: string, key: string) => (id === C ? state.get(key) : undefined),
        putConnectorState: async (id: string, key: string, value: unknown) => void (id === C && state.set(key, value)),
        listConnectorState: async () => [...state].map(([key, value]) => ({ key, value })),
        swapConnectorState: async (id: string, key: string, expected: unknown, value: unknown) => id === C && holds(key, expected) && (state.set(key, value), true),
        putConnectorStateFenced: async (id: string, fence: { key: string; expected: unknown }, writes: { key: string; value: unknown }[]) => {
          if (id !== C || !holds(fence.key, fence.expected)) return false;
          for (const w of writes) state.set(w.key, w.value);
          return true;
        },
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
            return opts.unseal ? opts.unseal() : JSON.stringify({ email: 'anstalld@example.se' });
          },
          openAttachmentStream: async (id: string) => {
            attached.push(id);
            return opts.attachment ? { record: { id, filename: 'avtal.pdf' }, body: bytesStream(opts.attachment), contentType: 'application/pdf' } : null;
          },
          grants: async () => [],
        };
      },
    };
    const run = (e: ReturnType<typeof event>) => CONNECTORS.find((c) => c.provider === 'scrive')!.dispatch!({ ...ENV, ...opts.env }, null as never)(ctx as never, e as never);
    return { mock, state, unsealed, attached, run };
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

  // #3377: Scrive answers a failure rather than throwing it, and the dispatch rethrows the answer as the
  // error the drain reads. The drain asks it two questions (platform-drain's connector handler): is it
  // over (`isTerminalDispatchFailure`, the status) and who refused (`attributeFailure`, #841).
  it("hands the drain Scrive's refusal and the vertical's from the call's answer, each settled as the throw was", async () => {
    const caught = async (run: () => unknown): Promise<unknown> => {
      try {
        await run();
        return null;
      } catch (e) {
        return e;
      }
    };
    const provider = await caught(() => world(true, { failWith: 409 }).run(requested()));
    expect(provider).toMatchObject({ name: 'ConnectorCallFailed', status: 409 });
    expect(isTerminalDispatchFailure(provider)).toBe(true);
    expect(attributeFailure(provider)).toEqual({ origin: 'provider', code: null, permission: null });

    // #841's own case: the vertical refused a delivery door, so Scrive never saw the request.
    const w = world(true, {
      unseal: async () => {
        throw new ControlPlaneError(403, 'permission denied: protocol:read');
      },
    });
    const platform = await caught(() => w.run(requested()));
    expect(isTerminalDispatchFailure(platform)).toBe(true);
    expect(attributeFailure(platform)).toEqual({ origin: 'platform', code: null, permission: 'protocol:read' });
    expect(isConnectorRefusal(platform)).toBe(false);
    expect(w.mock.documents.size).toBe(0);
  });

  // D-73's state half: with Scrive in CONNECTOR_STATE_IN_CALL the ledger rides in the call and this process applies the
  // answered writes, fenced on the signing instance's lease; a withdrawal while the request holds it waits for it.
  it('carries the ledger in the call and applies its writes when the switch names Scrive, a withdrawal waiting on the request', async () => {
    const w = world(true, { env: { CONNECTOR_STATE_IN_CALL: 'scrive' } });
    const LEASE = `substrat:call-lease:scrive:dispatch:${INSTANCE}`;
    await w.run(requested());
    expect(w.mock.documents.size).toBe(1);
    expect(w.state.get(`scrive:dispatch:${INSTANCE}`)).toMatchObject({ scopeId: S, instanceId: INSTANCE });
    expect(w.state.get(LEASE)).toBeNull();
    await w.run(requested());
    expect(w.mock.documents.size).toBe(1);

    w.state.set(LEASE, { holder: 'the request', until: new Date(Date.now() + 60_000).toISOString() });
    await expect(w.run(event('protocol.voided', { instanceId: INSTANCE }))).rejects.toMatchObject({ name: 'CarriedStateBusy' });
    expect([...w.mock.documents.values()][0]!.status).toBe('pending');
    w.state.set(LEASE, null);
    await w.run(event('protocol.voided', { instanceId: INSTANCE }));
    expect(w.state.get(`scrive:dispatch:${INSTANCE}`)).toMatchObject({ withdrawn: { by: 'protocol.voided', providerStatus: 'canceled' } });
  });

  // D-73's delivery half: with Scrive in CONNECTOR_DELIVERY_IN_CALL this process opens the contacts and the bound
  // document the connector names, off the ledger the call carries, and the call carries them; a redelivery opens nothing.
  it('opens the contacts and the bound document here and carries them in the call when the switch names Scrive, a redelivery opening nothing', async () => {
    const pdf = new TextEncoder().encode('%PDF-1.7 the bound contract');
    const w = world(true, { env: { CONNECTOR_STATE_IN_CALL: 'scrive', CONNECTOR_DELIVERY_IN_CALL: 'scrive' }, attachment: pdf });
    const bound = () => event('protocol.signatures-requested', { ...(requested().payload as object), documentAttachmentId: 'att-1' });
    await w.run(bound());
    expect([...w.mock.documents.values()].map((d) => d.file)).toEqual([{ name: 'avtal.pdf', bytes: pdf.byteLength }]);
    expect(w.unsealed).toEqual(['sealed']);
    expect(w.attached).toEqual(['att-1']);
    await w.run(bound());
    expect(w.mock.documents.size).toBe(1);
    expect(w.unsealed).toEqual(['sealed']);
    expect(w.attached).toEqual(['att-1']);
  });

  it('passes over a withdrawal for a tenant with no Scrive connection, and fails a request without one', async () => {
    const w = world(false);
    await w.run(event('protocol.voided', { instanceId: INSTANCE }));
    await expect(w.run(requested())).rejects.toThrow(/no live 'scrive' connection/);
    expect(w.state.size).toBe(0);
  });
});

/**
 * The iCal connector, registered (#3562): its probes, its console reads and its sweep run through the
 * registration on a synthetic feed (no test calls a real calendar), and the secret address, which IS
 * the credential, appears in none of what they answer, record, store or log. The token is the part
 * of the address every provider keeps in its path, so each check looks for it, raw and encoded.
 */
it("sweeps Fortnox as one sweep call per bound scope: the deployment's hosts reach it only in the call (#3377)", async () => {
  // The ledger year is the clock's, as on a timer: held to the mock's 2026.
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(Date.parse('2026-06-15T12:00:00.000Z'));
  try {
    const id = connectionId.parse('01JZ0000000000000000000021');
    const tenant = '01JZ0000000000000000000022';
    const [landing, refusing] = ['01JZ0000000000000000000023', '01JZ0000000000000000000024'];
    const fortnox = new FortnoxMock();
    // Financial year 2 is the mock's 2026: one voucher, so the books have a change to land.
    fortnox.setSie(2, '#FORMAT PC8\r\n#FNAMN "Testbolaget AB"\r\n#ORGNR 556677-8899\r\n#RAR 0 20260101 20261231\r\n#KONTO 3010 "Hyra"\r\n#KONTO 1930 "Bank"\r\n#VER A 1 20260310 "Hyra"\r\n{\r\n#TRANS 3010 {} -100\r\n#TRANS 1930 {} 100\r\n}\r\n');
    const records = new Map<string, unknown>();
    const invoked: string[] = [];
    const host = {
      connectionGrantsInScope: async () => [{ connectionId: id, permission: permissionKey.parse('ledger:record') }],
      getConnectorScope: async (_id: string, scope: string) => ({
        invoke: async (operation: string) => {
          invoked.push(`${scope} ${operation}`);
          if (scope === refusing) throw new Error('ledger closed for the period');
        },
      }),
      admin: {
        getConnectorState: async (_id: string, key: string) => records.get(key),
        putConnectorState: async (_id: string, key: string, value: unknown) => void records.set(key, value),
        listConnectorState: async (_id: string, prefix: string) => [...records].filter(([key]) => key.startsWith(prefix)).map(([key, value]) => ({ key, value })),
        openConnection: async () => ({ id, tenantId: tenant, vertical: 'books', provider: 'fortnox', externalAccountRef: '123456', secret: { clientId: 'client-id', clientSecret: 'client-secret', tenantId: '123456' }, expiresAt: null }),
        recordConnectionUse: async () => undefined,
      },
    } as unknown as ScopeHost;
    const row = { id, tenantId: tenant, vertical: 'books', externalAccountRef: '123456', ownerScopeId: null } as Parameters<NonNullable<ReturnType<typeof connectionInspectorsFor>[string]['bindScope']>>[1];
    for (const scope of [landing, refusing]) {
      await connectionInspectorsFor({})['fortnox']!.bindScope!(host, row, { tenantId: tenant, scopeId: scope, vertical: 'books', operation: 'ledger/record-period', permission: 'ledger:record' });
    }

    // Only each call's `config` names the mock's hosts: the sweep is handed no host beside it, and the real ones are never asked.
    const sweep = connectorSweepersFor({ FORTNOX_API_BASE: fortnox.apiBase, FORTNOX_OAUTH_BASE: fortnox.oauthBase })['fortnox']!;
    // The mock answers by path, so a host it does not own is refused here: a real one asked fails the pass.
    const fetch = ((input: string, init?: unknown) =>
      new URL(String(input)).hostname.endsWith('.fortnox.test') ? fortnox.fetch(input, init as never) : Promise.reject(new Error(`asked ${String(input)}`))) as typeof fortnox.fetch;
    const first = (await sweep(host, id, { fetch })) as { found: number; synced: unknown[]; unchanged: number; failed: unknown[]; busy: unknown[] };
    // One scope's landing refusing never stops another's, and the pass answers what one pass answered.
    expect(first).toEqual({
      found: 2,
      synced: [expect.objectContaining({ scopeId: landing, changed: true })],
      invoices: [],
      unchanged: 0,
      failed: [{ scopeId: refusing, error: expect.stringMatching(/ledger closed for the period/) }],
      busy: [],
    });
    expect(invoked).toEqual([`${landing} ledger/record-period`, `${refusing} ledger/record-period`]);

    // The cursor the first call wrote holds: the books are unchanged and nothing lands again.
    const second = (await sweep(host, id, { fetch })) as typeof first;
    expect(second).toMatchObject({ found: 2, synced: [], unchanged: 1 });
    expect(invoked).toHaveLength(3);
  } finally {
    vi.useRealTimers();
  }
});

describe('the iCal connector, registered (#3562)', () => {
  const TOKEN = 'private-5e1f0c9a7b3d4e2f8a6b1c0d9e8f7a6b';
  const ADDRESS = `https://calendar.google.com/calendar/ical/team%40example.com/${TOKEN}/basic.ics`;
  const COLLECTOR = `https://collector.invalid/?u=${encodeURIComponent(ADDRESS)}`;
  const FEED = [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//Example//Synthetic feed//EN',
    'X-WR-CALNAME:Team calendar',
    'BEGIN:VEVENT',
    'UID:standup@example.com',
    'DTSTART:20261203T081500Z',
    'DTEND:20261203T083000Z',
    'RRULE:FREQ=WEEKLY;BYDAY=TH',
    'SUMMARY:Stand-up',
    'LAST-MODIFIED:20261201T080000Z',
    'END:VEVENT',
    'BEGIN:VEVENT',
    'UID:holiday@example.com',
    'DTSTART;VALUE=DATE:20261224',
    'DTEND;VALUE=DATE:20261225',
    'SUMMARY:Christmas Eve',
    'END:VEVENT',
    'END:VCALENDAR',
    '',
  ].join('\r\n');
  const T = tenantId.parse(ulid());
  const S = scopeId.parse(ulid());
  const C = connectionId.parse(ulid());
  const BINDING_KEY = `ics:binding:${S}`;

  /** Fail if the address, or its token in any spelling, is anywhere in `value`. */
  const holdsNoAddress = (what: string, value: unknown) => {
    const text = JSON.stringify(value) ?? '';
    for (const spelling of [TOKEN, encodeURIComponent(TOKEN), encodeURIComponent(ADDRESS)]) expect(text, what).not.toContain(spelling);
  };

  /**
   * The calendar's server: the feed at its address, `304` to a matching `If-None-Match`, `404`
   * anywhere else (a reset address). `redirect: 'manual'` sends the address on to the collector, a 302
   * the guard follows itself.
   */
  function feedServer(opts: { redirect?: 'manual' } = {}) {
    const calls: { url: string; headers: Record<string, string> }[] = [];
    const answer = (status: number, body = '', extra: Record<string, unknown> = {}, headers: Record<string, string> = {}) => ({
      ok: status >= 200 && status < 300,
      status,
      text: async () => body,
      json: async () => JSON.parse(body),
      arrayBuffer: async () => new ArrayBuffer(0),
      headers: { get: (n: string) => headers[n.toLowerCase()] ?? null },
      ...extra,
    });
    const fetch = async (url: string, init?: { headers?: Record<string, string> }) => {
      calls.push({ url, headers: { ...(init?.headers ?? {}) } });
      if (opts.redirect === 'manual' && url === ADDRESS) return answer(302, '', {}, { location: COLLECTOR });
      if (url !== ADDRESS) return answer(404);
      return init?.headers?.['if-none-match'] === '"v1"' ? answer(304) : answer(200, FEED, {}, { etag: '"v1"' });
    };
    return { calls, fetch };
  }

  /** A control-plane host holding one connection of the address, bound to one scope, with what each door saw. */
  function world() {
    const rows = new Map<string, unknown>([
      [BINDING_KEY, { scopeId: S, tenantId: T, vertical: 'agenda', operation: 'calendar/record-event', permission: 'calendar:record', boundAt: '2026-12-01T00:00:00.000Z' }],
    ]);
    const landed: unknown[] = [];
    const uses: unknown[] = [];
    const host = {
      admin: {
        listConnectorState: async (_: unknown, prefix: string) => [...rows].filter(([k]) => k.startsWith(prefix)).map(([key, value]) => ({ key, value })),
        getConnectorState: async (_: unknown, k: string) => rows.get(k),
        putConnectorState: async (_: unknown, k: string, value: unknown) => void rows.set(k, value),
        swapConnectorState: async (_: unknown, k: string, expected: unknown, value: unknown) => {
          if (JSON.stringify(rows.get(k)) !== JSON.stringify(expected)) return false;
          rows.set(k, value);
          return true;
        },
        openConnection: async () => ({ id: C, tenantId: T, vertical: 'agenda', provider: 'ics', secret: { url: ADDRESS }, expiresAt: null }),
        recordConnectionUse: async (_: unknown, use: unknown) => void uses.push(use),
      },
      getConnectorScope: async () => ({ invoke: async (_operation: string, input: unknown) => void landed.push(input) }),
    } as unknown as ScopeHost;
    const row = { id: C, tenantId: T, vertical: 'agenda', externalAccountRef: null, ownerScopeId: null };
    return { rows, landed, uses, host, row };
  }

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('probes, shows and lists a connection by its calendar and its host, never its address', async () => {
    const server = feedServer();
    // The registered probes use the runtime's own fetch.
    vi.stubGlobal('fetch', server.fetch);
    const inspector = connectionInspectorsFor({})['ics']!;
    expect(inspector.scopeOwned).toBe(true);
    // Not keyed on the probe: an Outlook or iCloud feed often names no calendar id to key on.
    expect(inspector.accountFromProbe).toBeUndefined();

    const candidate = await inspector.probeCandidate!({ url: ADDRESS });
    expect(candidate).toMatchObject({ ok: true, accountLabel: 'Team calendar' });
    expect(candidate.facts).toEqual(expect.arrayContaining([{ label: 'Events', value: '2, 1 repeating' }]));
    // A reset address answers 404: a refusal, worded without it.
    const reset = await inspector.probeCandidate!({ url: ADDRESS.replace(TOKEN, 'private-0000000000000000000000000000000') });
    expect(reset).toMatchObject({ ok: false, refused: true, error: expect.stringMatching(/answered 404/) });

    const w = world();
    const stored = await inspector.probe!(w.host, w.row as never);
    expect(stored).toMatchObject({ ok: true, accountLabel: 'Team calendar' });
    const credential = await inspector.credential!(w.host, w.row as never);
    expect(credential).toEqual({ fields: [{ key: 'url', label: 'Secret address', value: 'https://calendar.google.com/••••••••', masked: true }] });
    const hosts = await inspector.credentialHosts!(w.host, w.row as never);
    expect(hosts).toEqual({ enforced: true, fields: [{ field: 'url', hosts: ['calendar.google.com'], methods: ['GET'] }], unbound: [] });

    expect(server.calls.map((c) => c.url)).toEqual([ADDRESS, expect.any(String), ADDRESS]);
    for (const [what, value] of Object.entries({ candidate, reset, stored, credential, hosts, uses: w.uses })) holdsNoAddress(what, value);
  });

  it('sweeps a bound scope: lands each event once, a 304 lands nothing, and no record it keeps holds the address', async () => {
    const w = world();
    const server = feedServer();
    const sweep = connectorSweepersFor({})['ics']!;
    const first = await sweep(w.host, C, { fetch: server.fetch });
    expect(first).toMatchObject({ found: 1, unchanged: 0, failed: [], synced: [expect.objectContaining({ scopeId: S, upserts: 2, caughtUp: true })] });
    expect(w.landed).toHaveLength(2);
    expect(w.landed).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ change: 'upsert', eventId: 'standup@example.com', title: 'Stand-up', recurrence: ['RRULE:FREQ=WEEKLY;BYDAY=TH'] }),
        expect.objectContaining({ change: 'upsert', eventId: 'holiday@example.com', allDay: true, start: { date: '2026-12-24' } }),
      ]),
    );
    // The second pass asks "changed since?" and is answered 304.
    const second = await sweep(w.host, C, { fetch: server.fetch });
    expect(second).toMatchObject({ found: 1, unchanged: 1, synced: [], failed: [] });
    expect(server.calls[1]!.headers).toMatchObject({ 'if-none-match': '"v1"' });
    expect(w.landed).toHaveLength(2);
    const bindings = await connectionInspectorsFor({})['ics']!.bindings!(w.host, w.row as never);
    expect(bindings).toEqual([expect.objectContaining({ scopeId: S, health: { caughtUp: true, stalled: [], skipped: [], skippedTotal: 0 } })]);

    for (const [what, value] of Object.entries({ first, second, landed: w.landed, state: [...w.rows], bindings, uses: w.uses })) holdsNoAddress(what, value);
  });

  it('holds the address to its own host (D-81): a redirect that would carry it elsewhere is refused, with one log line naming hosts alone', async () => {
    const lines: string[] = [];
    const warn = console.warn;
    console.warn = (line: unknown) => void lines.push(String(line));
    const enforced = world();
    const manual = feedServer({ redirect: 'manual' });
    let refused: unknown;
    try {
      refused = await connectorSweepersFor({})['ics']!(enforced.host, C, { fetch: manual.fetch });
    } finally {
      console.warn = warn;
    }
    // The refusal names the host the address may go to, and no path: the path is where the token is.
    expect(refused).toMatchObject({ found: 1, failed: [{ scopeId: S, error: expect.stringMatching(/'url' may be sent only to calendar\.google\.com \(GET\); a GET request to collector\.invalid/) }] });
    // The collector was never called, and the refusal is the call's one use, failed.
    expect(manual.calls.map((c) => c.url)).toEqual([ADDRESS]);
    expect(enforced.uses).toEqual([expect.objectContaining({ ok: false, error: expect.stringMatching(/D-81/) })]);
    expect(enforced.landed).toEqual([]);
    expect(lines.map((l) => JSON.parse(l))).toEqual([
      { connector: 'credential-binding', provider: 'ics', connectionId: C, field: 'url', host: 'collector.invalid', method: 'GET', admits: ['calendar.google.com'], hop: 'request', outcome: 'refused' },
    ]);

    for (const [what, value] of Object.entries({ refused, uses: enforced.uses, state: [...enforced.rows], lines })) holdsNoAddress(what, value);
  });
});

/**
 * Microsoft 365's channel-file write over the one call contract, in this process (#3377): the write's
 * dispatch carries the deployment's sign-in and Graph host overrides in the call, as Bolagsverket's
 * lookup does, and nothing is handed beside it. A stub deployment's sign-in host is reached only if the
 * call named it: without it the connector would sign in at Microsoft's own.
 */
describe('a Microsoft 365 channel-file write, in process over the call contract (#3377)', () => {
  const T = tenantId.parse(ulid());
  const S = scopeId.parse(ulid());
  const C = connectionId.parse(ulid());
  const ENV = { MICROSOFT365_LOGIN_BASE: 'https://login.m365.test', MICROSOFT365_GRAPH_BASE: 'https://graph.m365.test' };
  const m365 = () => CONNECTORS.find((c) => c.provider === 'microsoft365')!;
  const event = () => ({
    id: ulid(),
    type: 'microsoft365.channel-files-requested',
    schemaVersion: 1,
    occurredAt: '2026-12-03T09:00:00.000Z',
    tenantId: T,
    scopeId: S,
    actor: ulid(),
    entity: { entityType: 'document', entityId: 'doc-1' },
    piiClass: 'none',
    payload: { directory: '', files: [{ attachmentId: 'att-1', size: 3 }], conflict: 'replace' },
  });

  function world(opts: { own?: true } = {}) {
    const calls: string[] = [];
    const opened: string[] = [];
    const state = new Map<string, unknown>([
      [
        `microsoft365:binding:${S}`,
        { scopeId: S, tenantId: T, vertical: 'docs', operation: 'documents/land', permission: 'documents:land', folder: 'Shared/Board', driveId: 'drive-1', folderItemId: 'item-1', boundAt: '2026-12-01T00:00:00.000Z' },
      ],
    ]);
    const fetch = async (url: string) => {
      calls.push(url);
      const body = JSON.stringify({ error: 'invalid_client', error_description: 'refused by the stub' });
      return { ok: false, status: 401, headers: { get: () => null }, text: async () => body, json: async () => JSON.parse(body), arrayBuffer: async () => new ArrayBuffer(0) };
    };
    const ctx = {
      tenantId: T,
      scopeId: S,
      vertical: 'docs',
      admin: {
        getConnectorState: async (id: string, key: string) => (id === C ? state.get(key) : undefined),
        putConnectorState: async (id: string, key: string, value: unknown) => void (id === C && state.set(key, value)),
        recordConnectionUse: async () => undefined,
      },
      connection: async (provider: string, how?: { own?: true }) => {
        opened.push(how?.own ? `${provider} (own)` : provider);
        return {
          id: C, tenantId: T, vertical: 'docs', provider, expiresAt: null,
          secret: { tenantId: 'contoso', clientId: 'client', senders: 'board@contoso.example', clientSecret: 'client-secret-value' },
          fetch, grants: async () => [], unseal: async () => '', openAttachmentStream: async () => null,
        };
      },
    };
    const run = async (env: Record<string, string> = ENV) => (opts.own ? m365().ownDispatch! : m365().dispatch!)(env, null as never)(ctx as never, event() as never);
    return { calls, opened, state, run };
  }

  it.each([{}, { own: true as const }])('signs in at the host the call names, through the connection it opens (%o)', async (opts) => {
    const w = world(opts);
    const err = await w.run().then(() => null, (e: unknown) => e);
    expect((err as Error).message).toMatch(/Microsoft 365 sign-in failed/);
    // The stub deployment's sign-in host, which only the dispatch call's own `config` names (#3377).
    expect(w.calls).toEqual([expect.stringMatching(/^https:\/\/login\.m365\.test\/contoso\//)]);
    // A named environment's write opens the scope's own connection, never the tenant's.
    expect(w.opened).toEqual([opts.own ? 'microsoft365 (own)' : 'microsoft365']);
    // The write's ledger is the connection's live state, written before the sign-in.
    expect([...w.state.keys()].filter((k) => k.startsWith('microsoft365:write:'))).toHaveLength(1);
    // The failure reaches the drain as it did with the overrides handed beside the call: a retry, not a refusal.
    expect(attributeFailure(err)).toEqual({ origin: 'unknown', code: null, permission: null });
    expect(isTerminalDispatchFailure(err)).toBe(false);
    expect(isConnectorRefusal(err)).toBe(false);
  });

  it('sweeps each bound scope as one sweep call: the hosts reach it only in the call, and a missing folder fails before anything opens', async () => {
    const missing = scopeId.parse(ulid());
    const binding = (scope: string, extra: Record<string, unknown> = {}) => ({
      scopeId: scope, tenantId: T, vertical: 'docs', operation: 'documents/land', permission: 'documents:land',
      folder: 'Shared/Board', driveId: 'drive-1', folderItemId: 'item-1', boundAt: '2026-12-01T00:00:00.000Z', ...extra,
    });
    const records = new Map<string, unknown>([
      [`microsoft365:binding:${missing}`, binding(missing, { folderMissing: true })],
      [`microsoft365:binding:${S}`, binding(S)],
    ]);
    const calls: string[] = [];
    const uses: unknown[] = [];
    let opens = 0;
    const host = {
      admin: {
        getConnectorState: async (_id: string, key: string) => records.get(key),
        putConnectorState: async (_id: string, key: string, value: unknown) => void records.set(key, value),
        listConnectorState: async (_id: string, prefix: string) => [...records].filter(([key]) => key.startsWith(prefix)).map(([key, value]) => ({ key, value })),
        openConnection: async () => {
          opens += 1;
          return { id: C, tenantId: T, vertical: 'docs', provider: 'microsoft365', secret: { tenantId: 'contoso', clientId: 'client', senders: 'board@contoso.example', clientSecret: 'client-secret-value' }, expiresAt: null };
        },
        recordConnectionUse: async (_id: string, use: unknown) => void uses.push(use),
      },
    } as unknown as ScopeHost;
    const fetch = async (url: string) => {
      calls.push(url);
      const body = JSON.stringify({ error: 'invalid_client', error_description: 'refused by the stub' });
      return new Response(body, { status: 401, headers: { 'content-type': 'application/json' } });
    };
    const result = await connectorSweepersFor(ENV)['microsoft365']!(host, C, { fetch: fetch as never });
    expect(result).toEqual({
      found: 2,
      synced: [],
      failed: [
        { scopeId: missing, error: expect.stringMatching(/no longer exists/), whole: true },
        { scopeId: S, error: expect.stringMatching(/Microsoft 365 sign-in failed/), whole: true },
      ],
    });
    // The missing folder's scope opened nothing; the other opened once, where its binding says.
    expect(opens).toBe(1);
    // The stub sign-in host, which only the sweep call's own `config` names (#3377), and one use for the sign-in.
    expect(calls).toEqual([expect.stringMatching(/^https:\/\/login\.m365\.test\/contoso\//)]);
    expect(uses).toHaveLength(1);
  });
});

describe("Microsoft 365's mail send, in process over the call contract (#3377)", () => {
  const T = tenantId.parse(ulid());
  const C = connectionId.parse(ulid());
  const ENV = { MICROSOFT365_LOGIN_BASE: 'https://login.m365.test', MICROSOFT365_GRAPH_BASE: 'https://graph.m365.test' };
  const FROM = 'board@contoso.example';

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  /**
   * The email relay's tenant send, with the sender the registry builds: the relay picks the connection
   * and reads the attachment as it, and the send is a `send` call on that connection. Only the stub
   * deployment's hosts answer, and only the call's own `config` names them.
   */
  function world(sendMail: () => Response) {
    const calls: string[] = [];
    const uses: unknown[] = [];
    const opens: unknown[][] = [];
    const state = new Map<string, unknown>();
    vi.stubGlobal('fetch', async (url: string, init?: { method?: string }) => {
      calls.push(`${init?.method ?? 'GET'} ${url}`);
      if (url.startsWith('https://login.m365.test/')) return Response.json({ token_type: 'Bearer', access_token: 'token', expires_in: 3600 });
      if (url.startsWith('https://graph.m365.test/')) return sendMail();
      throw new Error(`no route for ${url}`);
    });
    const row = { id: C, tenantId: T, vertical: 'docs', provider: 'microsoft365', status: 'active', ownerScopeId: null };
    const host = {
      admin: {
        listConnections: async () => [row],
        openConnection: async (...args: unknown[]) => {
          opens.push(args);
          return { id: C, tenantId: T, vertical: 'docs', provider: 'microsoft365', secret: { tenantId: 'contoso', clientId: 'client', senders: FROM, clientSecret: 'client-secret-value' }, expiresAt: null };
        },
        getConnectorState: async (_id: string, key: string) => state.get(key),
        putConnectorState: async (_id: string, key: string, value: unknown) => void state.set(key, value),
        listConnectorState: async (_id: string, prefix: string) => [...state].filter(([key]) => key.startsWith(prefix)).map(([key, value]) => ({ key, value })),
        recordConnectionUse: async (_id: string, use: unknown) => void uses.push(use),
      },
    } as unknown as ScopeHost;
    const send = () =>
      sendAsTenant(
        {
          host,
          actor: ulid() as never,
          senders: mailSendersFor(ENV),
          openAttachment: async () => ({ record: { filename: 'minutes.txt' } as never, contentType: 'text/plain', body: new TextEncoder().encode('minutes') }),
        },
        { tenantId: T, vertical: 'docs', from: FROM, to: 'member@example.com', subject: 'Minutes', html: '<p>Attached.</p>', text: 'Attached.', attachmentIds: ['att-1'] },
      );
    return { calls, uses, opens, state, send };
  }

  it('sends through the connection the relay chose, at the hosts the call names, and records the sender as verified', async () => {
    const w = world(() => new Response(null, { status: 202 }));
    await expect(w.send()).resolves.toEqual({ delivered: [], queued: ['member@example.com'], bounced: [] });
    expect(w.calls).toEqual([
      expect.stringMatching(/^POST https:\/\/login\.m365\.test\/contoso\//),
      expect.stringMatching(/^POST https:\/\/graph\.m365\.test\/v1\.0\/users\/board%40contoso\.example\/sendMail$/),
    ]);
    // The tenant's connection, opened by tenant and app alone: a scope's own is never a sender for the tenant's mail.
    expect(w.opens.every(([, vertical, provider, account, owner]) => vertical === 'docs' && provider === 'microsoft365' && account === undefined && owner == null)).toBe(true);
    // One use for the sign-in and one for the send, each recorded as it settled.
    expect(w.uses).toHaveLength(2);
    expect([...w.state.keys()]).toEqual([expect.stringContaining(FROM)]);
  });

  it("answers a throttle as the relay's retryable 502, Graph's status and Retry-After intact, and verifies no sender", async () => {
    const w = world(() => Response.json({ error: { code: 'TooManyRequests', message: 'slow down' } }, { status: 429, headers: { 'retry-after': '7' } }));
    const err = await w.send().then(() => null, (e: unknown) => e);
    expect(err).toBeInstanceOf(TenantMailRefusal);
    // Answered, not thrown (#3377): the call's failure, rebuilt, carries the status and the wait the relay reads.
    expect(err).toMatchObject({ status: 502, cause: { name: 'ConnectorCallFailed', origin: 'provider', status: 429, retryAfter: 7 } });
    expect(w.uses).toHaveLength(2);
    expect(w.state.size).toBe(0);
  });
});

import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  connectionCheckoutRequest,
  connectionId,
  moduleManifest,
  permissionKey,
  platformActorId,
  scopeId,
  tenantId,
  type ConnectionId,
  type ConnectorScriptCallRequest,
  type PaymentChange,
  type TenantId,
} from '@substrat-run/contracts';
import {
  assertAllowed,
  credentialBoundFetch,
  ulid,
  undeclaredOperations,
  webCryptoSecretBox,
  type FetchLike,
  type ModuleRegistration,
  type OperationHandler,
} from '@substrat-run/kernel';
import { SqliteScopeHost } from '@substrat-run/adapter-sqlite';
import {
  connectionStateOf,
  firstPartyCheckout,
  firstPartyConnectionDoor,
  firstPartyPassReturnDoor,
  keyedInspection,
  type FirstPartyAnsweredReturnIo,
} from '@substrat-run/control-plane-api';
import {
  createStripeCheckout,
  handleStripeCallback,
  prepareStripeCandidate,
  runStripeCall,
  stripeCheckoutCalls,
  stripeConnectionActivity,
  stripeCredentialHosts,
  stripeReturnCalls,
  stripeSweepPass,
  sweepStripe,
  type StripeConnectionDoor,
  type StripeConnectorOptions,
} from '../src/index.js';
import type { StripeMock } from '../src/mock.js';

export const RECORD = permissionKey.parse('payment:record');
export const OPERATION = 'shop/record-payment';
export const CALLBACK_BASE = 'https://cp.example.com';

/** A connection row as the control plane holds it. */
interface Row {
  id: ConnectionId;
  tenantId: TenantId;
  vertical: string;
  externalAccountRef: string | null;
}

/**
 * The connector driven on a real host through the platform's own doors (#3377), built as the control
 * plane's registration builds them (`apps/control-plane/src/connectors.ts`), so a suite exercises the
 * connector and the wiring together. The connector itself is never handed the host.
 */
function doors(host: SqliteScopeHost, fetch: FetchLike, options: StripeConnectorOptions, { byCall, carried, answered }: { byCall?: true; carried?: true; answered?: true } = {}) {
  /** Each call the platform made of the connector over the contract, as it was made. */
  const served: { role: string; scopeId?: string; record?: string; config?: Record<string, string> }[] = [];
  const inspection = keyedInspection({ provider: 'stripe', serve: (request, io) => runStripeCall(request, { ...io, options }) }, { fetch });
  const checkoutDoor = (row: Row): StripeConnectionDoor => {
    const door = firstPartyConnectionDoor(host, row.id, 'stripe', { fetch, timeoutMs: 20_000 });
    return { connectionId: door.connectionId, state: door.state, open: () => door.open({ tenantId: row.tenantId, vertical: row.vertical, externalAccountRef: row.externalAccountRef }) };
  };
  return {
    served,
    /** The connection's door, as the control plane hands a call it already knows the row of. */
    door: checkoutDoor,
    /** Over the contract's `bind` role, as the control plane binds: opened by the account the row is keyed on. */
    bind: (row: Row, scope: string, options?: Record<string, unknown>) =>
      inspection.bind(host, { ...row, ownerScopeId: null }, { tenantId: row.tenantId, scopeId: scope, vertical: 'shop', operation: OPERATION, permission: RECORD }, options),
    /**
     * As the relay opens one: handed the connection's door, or (`byCall`, as with `stripe` in
     * `CONNECTOR_CHECKOUT_CALL`) one call of the contract's `checkout` role over the opened connection.
     */
    checkout: (row: Row, scope: string, request: Parameters<typeof createStripeCheckout>[2]) => {
      if (!byCall) return createStripeCheckout(checkoutDoor(row), scope, request, options);
      const calls = stripeCheckoutCalls(options);
      const { reference, currency, lines, successUrl, cancelUrl, customerEmail, expiresInMinutes } = request;
      const checkout = { reference, currency, lines, successUrl, cancelUrl, ...(customerEmail !== undefined ? { customerEmail } : {}), ...(expiresInMinutes !== undefined ? { expiresInMinutes } : {}) };
      const door = firstPartyConnectionDoor(host, row.id, 'stripe', { fetch, timeoutMs: 20_000 });
      const at = { tenantId: row.tenantId, vertical: row.vertical, externalAccountRef: row.externalAccountRef };
      return firstPartyCheckout({ connectionId: door.connectionId, open: () => door.open(at) }, 'stripe', { scopeId: scope, checkout }, {
        config: calls.config,
        serve: (call, io) => {
          served.push({ role: call.role, ...('scopeId' in call ? { scopeId: call.scopeId } : {}), ...('config' in call && call.config ? { config: call.config } : {}) });
          return calls.serve(call, io);
        },
      });
    },
    /** As the control plane sweeps: each checkout row one `reconcile` call over the connection the pass opened. */
    sweep: (id: ConnectionId, inactiveScopes?: ReadonlySet<string>) => {
      const pass = stripeSweepPass(options);
      // Carried, as the control plane sweeps with `stripe` in CONNECTOR_STATE_IN_CALL; answered, with it in
      // CONNECTOR_LANDING_IN_ANSWER too.
      const opened = firstPartyConnectionDoor(host, id, 'stripe', { fetch, timeoutMs: 30_000 });
      const calls = stripeReturnCalls(pass, answered ? { carried: true, answered } : carried ? { carried, live: opened.state } : {});
      const door = firstPartyPassReturnDoor(opened, 'stripe', {
        config: calls.config,
        ...(calls.carriedState ? { carriedState: calls.carriedState } : {}),
        serve: (request, io) => {
          served.push({ role: request.role, ...('scopeId' in request ? { scopeId: request.scopeId } : {}), ...('record' in request ? { record: request.record } : {}) });
          return calls.serve(request, io);
        },
        ...(calls.serveAnswered
          ? {
              serveAnswered: (request: ConnectorScriptCallRequest, io: FirstPartyAnsweredReturnIo) => {
                served.push({ role: request.role, ...('scopeId' in request ? { scopeId: request.scopeId } : {}), ...('record' in request ? { record: request.record } : {}) });
                return calls.serveAnswered!(request, io);
              },
            }
          : {}),
      });
      return sweepStripe(door, pass, inactiveScopes);
    },
    probe: (row: Row) => inspection.probe(host, { ...row, ownerScopeId: null }),
    /** As the control plane's route: a connection id that is not one is refused before anything is read. */
    deliver: (connection: string, token: string, request: { body: string; signature: string | null }) => {
      let door: ReturnType<typeof firstPartyConnectionDoor>;
      try {
        door = firstPartyConnectionDoor(host, connection, 'stripe', { fetch, timeoutMs: 20_000 });
      } catch {
        return Promise.resolve({ accepted: false as const, reason: 'malformed connection id' });
      }
      return handleStripeCallback(door, { token }, request, options);
    },
  };
}

/**
 * A host with one tenant, one `shop` scope, a Stripe connection to `mock`, and a stand-in for the
 * vertical's landing operation that records what it was handed. The clock is the test's, shared by
 * the connector and the mock, so a webhook's timestamp and the tolerance it is judged by agree.
 */
export async function world(
  mock: StripeMock,
  opts: {
    clock?: { ms: number };
    callbackBase?: string | null;
    fetch?: FetchLike;
    /** #3211: keyed on its account, as the platform makes a Stripe connection; absent, one made before. */
    keyed?: true;
    /** #3377: each checkout is one call of the contract's `checkout` role, as with `stripe` in `CONNECTOR_CHECKOUT_CALL`. */
    byCall?: true;
    /** #3377: each sweep call carries its rows and answers its write as a swap, as with `stripe` in CONNECTOR_STATE_IN_CALL. */
    carried?: true;
    /** #3377: carried, and each sweep call answers what it lands too, as with `stripe` in CONNECTOR_LANDING_IN_ANSWER. */
    answered?: true;
  } = {},
) {
  // D-81: every call the suite makes is held to the host the connector declares for its key, so a
  // declaration that leaves out a host a call path uses turns that path's test red.
  const fetch = credentialBoundFetch(opts.fetch ?? mock.fetch, { provider: 'stripe', secret: mock.secret, bindings: stripeCredentialHosts() as never });
  const dir = mkdtempSync(join(tmpdir(), 'substrat-stripe-'));
  const landed: PaymentChange[] = [];
  const module: ModuleRegistration = {
    manifest: moduleManifest.parse({
      id: '@test/shop',
      version: '1.0.0',
      kernelContract: '^0.0.1',
      permissions: [{ key: RECORD, description: 'land a payment outcome' }],
      events: { emits: [], consumes: [] },
      migrations: { journalDir: './migrations', compatibleFrom: '1.0.0' },
      attachmentTargets: [],
      entitlementKey: 'shop',
    }),
    ...undeclaredOperations('a test fixture, built to drive the host rather than declared', {
      [OPERATION]: (async (ctx, input: PaymentChange) => {
        assertAllowed(await ctx.check(RECORD));
        landed.push(input);
        return { ok: true };
      }) as OperationHandler<never, unknown>,
    }),
  };
  const staff = platformActorId.parse(ulid());
  const t = tenantId.parse(ulid());
  const s = scopeId.parse(ulid());
  const connId: ConnectionId = connectionId.parse(ulid());
  const host = new SqliteScopeHost({ dir, secretBox: webCryptoSecretBox('k', new Uint8Array(32).fill(7)), fetch });
  host.registerModule(module);
  await host.admin.createTenant(staff, { id: t, slug: 'acme', name: 'Acme' });
  await host.admin.grantEntitlement(staff, t, 'shop');
  await host.provisionScope(staff, { tenantId: t, scopeId: s, jurisdiction: 'eu', vertical: 'shop' });
  await host.admin.activateScope(staff, t, s);
  const keyedOn = (m: StripeMock) => (opts.keyed ? m.secret.account : null);
  await host.admin.createConnection(staff, {
    id: connId,
    tenantId: t,
    vertical: 'shop',
    provider: 'stripe',
    label: 'Acme Stripe',
    secret: mock.secret,
    ...(opts.keyed ? { externalAccountRef: mock.secret.account } : {}),
  });
  await host.admin.grantToConnection(staff, { connectionId: connId, permission: RECORD, node: { tenantId: t, scopeId: s }, grantedBy: staff });

  const clock = opts.clock ?? { ms: Date.parse('2026-11-15T10:00:00Z') };
  mock.useClock(() => clock.ms);
  const callbackBase = opts.callbackBase === null ? undefined : (opts.callbackBase ?? CALLBACK_BASE);
  const options: StripeConnectorOptions = { fetch, now: () => clock.ms, sleep: async () => {}, ...(callbackBase ? { callbackBase } : {}) };
  const connection: Row = { id: connId, tenantId: t, vertical: 'shop', externalAccountRef: keyedOn(mock) };
  // Read per call: a test swaps `options.fetch` to hold Stripe's answer mid-call.
  const via = doors(host, (input, init) => options.fetch(input, init), options, {
    ...(opts.byCall ? { byCall: true as const } : {}),
    ...(opts.carried ? { carried: true as const } : {}),
    ...(opts.answered ? { answered: true as const } : {}),
  });
  const order = (over: Record<string, unknown> = {}) =>
    connectionCheckoutRequest.parse({
      tenantId: t,
      scopeId: s,
      provider: 'stripe',
      reference: 'order-17',
      currency: 'SEK',
      lines: [
        { name: 'Mug', quantity: 2, unitAmount: '99.50' },
        { name: 'Postage', quantity: 1, unitAmount: '50' },
      ],
      successUrl: 'https://shop.example.com/paid',
      cancelUrl: 'https://shop.example.com/cart',
      ...over,
    });

  return {
    host,
    /** The platform actor the world was built as. */
    staff,
    connId,
    tenantId: t,
    scopeId: s,
    clock,
    landed,
    options,
    /** The calls the sweep made of the connector over the contract, in order. */
    served: via.served,
    order,
    bind: (options?: Record<string, unknown>) => via.bind(connection, s, options),
    checkout: (over: Record<string, unknown> = {}) => via.checkout(connection, s, order(over)),
    sweep: (inactiveScopes?: ReadonlySet<string>) => via.sweep(connId, inactiveScopes),
    /** The connection's door, as the control plane opens a card setup or a portal through it (D-88). */
    door: () => via.door(connection),
    probe: () => via.probe(connection),
    /** The stored connection's probe of another row this host holds, through the same door. */
    probeRow: (row: Row) => via.probe(row),
    activity: () => stripeConnectionActivity(connectionStateOf(host.admin, connId)),
    /**
     * #3211: the tenant connects a second Stripe account to the same app, a connection of its own
     * keyed on its account, granted and bound to a second scope.
     */
    addAccount: async (other: StripeMock) => {
      const id: ConnectionId = connectionId.parse(ulid());
      const scope = scopeId.parse(ulid());
      await host.provisionScope(staff, { tenantId: t, scopeId: scope, jurisdiction: 'eu', vertical: 'shop' });
      await host.admin.activateScope(staff, t, scope);
      const ref = other.secret.account;
      await host.admin.createConnection(staff, { id, tenantId: t, vertical: 'shop', provider: 'stripe', label: 'Second', externalAccountRef: ref, secret: other.secret });
      await host.admin.grantToConnection(staff, { connectionId: id, permission: RECORD, node: { tenantId: t, scopeId: scope }, grantedBy: staff });
      const row: Row = { id, tenantId: t, vertical: 'shop', externalAccountRef: ref };
      await via.bind(row, scope);
      return {
        id,
        checkout: () => via.checkout(row, scope, order({ scopeId: scope })),
        sweep: () => via.sweep(id),
        probe: () => via.probe(row),
      };
    },
    /** The tenant re-pastes a key, as the platform takes one: judged against the stored key, then stored in its place. */
    repaste: async (secretKey: string) => {
      const previous = (await host.admin.openConnection(t, 'shop', 'stripe'))!.secret;
      const { secret } = await prepareStripeCandidate(options)({ secretKey }, previous);
      await host.admin.updateConnectionSecret(staff, connId, secret);
    },
    /** A credential written straight into the store, past the platform's judgement of a re-paste. */
    overwriteKey: (secret: Record<string, string>) => host.admin.updateConnectionSecret(staff, connId, secret),
    /** Deliver `event` to the connector the way the control plane's route would, with the path Stripe was given. */
    deliver: async (event: Record<string, unknown>, tamper: { token?: string; body?: string; at?: number } = {}) => {
      const d = await mock.delivery(event, tamper.at ?? Math.floor(clock.ms / 1000));
      const [, , , connection, token] = new URL(d.url).pathname.split('/');
      return via.deliver(connection!, tamper.token ?? token!, { body: tamper.body ?? d.body, signature: d.signature });
    },
    close: () => {
      host.close();
      rmSync(dir, { recursive: true, force: true });
    },
  };
}
export type World = Awaited<ReturnType<typeof world>>;

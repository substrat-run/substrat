import { env } from 'cloudflare:test';
import { beforeAll, describe, expect, it } from 'vitest';
import { CloudflareScopeHost } from '@substrat-run/adapter-cloudflare';
import {
  connectionId,
  connectorLandingDoorAsk,
  connectorScriptCallRequest,
  mintConnectorCallNonce,
  platformActorId,
  scopeId,
  tenantId,
  type ConnectorCallTransportResult,
  type ConnectorLandingAnswer,
  type ConnectorScriptCallRequest,
} from '@substrat-run/contracts';
import { ulid, webCryptoSecretBox } from '@substrat-run/kernel';
import { connectionStateOf } from '@substrat-run/control-plane-api';
import { landConnectorScriptLanding, placedReconcile, type ConnectorScriptEnv } from '../src/connector-scripts.js';
import { warmControlPlane } from './do-warmup.js';

/**
 * A `reconcile` over a hop (docs/rfc/connector-scripts.md §5.1, owner decision 2026-12-08), driven from the
 * control plane's own placement with a real scope host: the door opened in the connection's own state, its
 * landings judged there and landed once, and the door closed when the call answers. The router and the script
 * are stood in by one function, handing the platform what the router hands it once it has verified the token
 * it signed (its tests hold that half). The scope is stood in too: what a landing reaches as the connection is
 * the kernel's connector door, whose grants are its own suites'. A synthetic connector and record.
 */
const PROVIDER = 'scrive';
const SCRIPT = 'substrat-connector-scrive';
const staff = platformActorId.parse(ulid());
const t = tenantId.parse(ulid());
const other = tenantId.parse(ulid());
const conn = connectionId.parse(ulid());
const otherConn = connectionId.parse(ulid());
const scope = scopeId.parse(ulid());

const host = () =>
  new CloudflareScopeHost({
    scope: env.SCOPE,
    controlPlane: env.CONTROL_PLANE,
    secretBox: webCryptoSecretBox('sb1', Uint8Array.from(atob(env.SECRET_BOX_KEY!), (ch) => ch.charCodeAt(0))),
  });

/** The platform's door, as the control plane's `ConnectorLandingCalls` builds it, with the scope stood in. */
function platform(landed: unknown[][]) {
  return (verified: unknown, landing: unknown, bytes?: Uint8Array): Promise<ConnectorLandingAnswer> => {
    const h = host();
    return landConnectorScriptLanding(
      {
        connection: async (tenant, provider, id) => (await h.admin.listConnections(staff, { tenantId: tenantId.parse(tenant), provider })).find((c) => c.id === id),
        state: (id, tenant) => connectionStateOf(h.admin, connectionId.parse(id), { tenantId: tenantId.parse(tenant) }),
        invoke: async (...args) => (landed.push(['invoke', ...args]), { recorded: true }),
        upload: async (...args) => (landed.push(['upload', ...args.slice(0, 3)]), { id: 'att-1' }),
      },
      verified,
      landing,
      bytes,
    );
  };
}

const request = (): ConnectorScriptCallRequest =>
  connectorScriptCallRequest.parse({
    role: 'reconcile',
    provider: PROVIDER,
    connection: { id: conn, tenantId: t, vertical: 'acme-crm', provider: PROVIDER, externalAccountRef: null, expiresAt: null, secret: { token: 'synthetic' } },
    scopeId: scope,
    record: 'inst-1',
    state: [],
  });

/** Scrive's return calls, stood in: a connector that carries its state, and says so when it is served here. */
function connector() {
  const c = {
    inProcess: 0,
    carriedState: () => ({ keys: ['ledger:inst-1'] }),
    serve: async (_request: ConnectorScriptCallRequest, _io: never) => {
      c.inProcess += 1;
      return { ok: true as const, result: { served: 'here' }, state: [], uses: [] };
    },
  };
  return c;
}

type Hop = (target: unknown, request: unknown) => Promise<ConnectorCallTransportResult>;
/** The credential's binding (D-81), carried in a reconcile placed on the script, for the script to enforce. */
const BINDING = { token: { hosts: ['api.scrive.example'] } };
/** What the deployed script declares (B16): that it enforces a binding carried in the call, or not. */
const describing = (credentialBinding: boolean) => async (): Promise<ConnectorCallTransportResult> => ({ status: 200, body: { provider: PROVIDER, credentialBinding } });
const placed = (callScript: Hop | undefined, over: Partial<ConnectorScriptEnv> = {}, declares = true) => {
  const c = connector();
  const scriptEnv: ConnectorScriptEnv = { REMOTE_CONNECTORS: PROVIDER, ...(callScript ? { CONNECTOR_CALLS: { callScript, describeScript: describing(declares) } } : {}), ...over };
  const wrapped = placedReconcile(c, { provider: PROVIDER, script: { roles: ['reconcile'] }, hosts: () => ['api.scrive.example'], bindings: () => BINDING }, {
    env: scriptEnv,
    state: (id, tenant) => connectionStateOf(host().admin, connectionId.parse(id), { tenantId: tenantId.parse(tenant) }),
    landings: { operations: ['protocol/record-signature'], uploads: 1 },
  });
  return { c, serve: () => wrapped.serve(request(), {} as never) };
};

/** What the router hands the platform once it has verified the door's token: the dispatch's caller, the token's scope. */
const verifiedFor = (target: unknown, over: Record<string, unknown> = {}) => ({
  script: SCRIPT,
  tenantId: t,
  scopeId: scope,
  connectionId: conn,
  record: 'inst-1',
  door: connectorLandingDoorAsk.parse((target as { door: unknown }).door).id,
  ...over,
});
const invoke = (door: string, nonce = mintConnectorCallNonce()) => ({ door, record: 'inst-1', nonce, kind: 'invoke', operation: 'protocol/record-signature', input: { party: 'p1' } });

beforeAll(async () => {
  await warmControlPlane(env.CONTROL_PLANE);
  const h = host();
  await h.admin.createTenant(staff, { id: t, slug: `t-${t.toLowerCase()}`, name: 'T' });
  await h.admin.createTenant(staff, { id: other, slug: `t-${other.toLowerCase()}`, name: 'O' });
  await h.admin.createConnection(staff, { id: conn, tenantId: t, vertical: 'acme-crm', provider: PROVIDER, label: 'Signing', secret: { token: 'synthetic' } });
  await h.admin.createConnection(staff, { id: otherConn, tenantId: other, vertical: 'acme-crm', provider: PROVIDER, label: 'Signing', secret: { token: 'synthetic' } });
});

describe('a reconcile over a hop lands through a door the call opened (§5.1)', () => {
  it('lands a retried landing once, and refuses every landing once the call has answered', async () => {
    const landed: unknown[][] = [];
    const land = platform(landed);
    let ask = '';
    const answers: ConnectorLandingAnswer[] = [];
    const { c, serve } = placed(async (target, raw) => {
      const sent = connectorScriptCallRequest.parse(raw);
      expect(sent).not.toHaveProperty('door'); // the router signs it in, never the platform
      expect(sent).toMatchObject({ credentialBinding: BINDING });
      ask = verifiedFor(target).door;
      const once = invoke(ask);
      answers.push(await land(verifiedFor(target), once), await land(verifiedFor(target), once));
      return { status: 200, body: { ok: true, result: { reconciled: true }, state: [], uses: [] } };
    });
    expect(await serve()).toEqual({ ok: true, result: { reconciled: true }, state: [], uses: [] });
    expect(c.inProcess).toBe(0);
    expect(answers).toEqual([
      { outcome: 'landed', result: { recorded: true } },
      { outcome: 'landed', result: { recorded: true } },
    ]);
    expect(landed).toEqual([['invoke', conn, t, scope, 'protocol/record-signature', { party: 'p1' }]]);
    // The call answered: the door is closed to every landing, a fresh one included.
    const target = { door: { id: ask, seconds: 60 } };
    expect(await land(verifiedFor(target), invoke(ask))).toEqual({ outcome: 'refused', reason: 'closed' });
    expect(landed).toHaveLength(1);
  });

  it('closes the door when the script fails, too', async () => {
    let target: unknown;
    const { serve } = placed(async (t0) => ((target = t0), { status: 503, body: { error: 'the script did not answer' } }));
    await expect(serve()).rejects.toThrow(/answered HTTP 503/);
    const landed: unknown[][] = [];
    expect(await platform(landed)(verifiedFor(target), invoke(verifiedFor(target).door))).toEqual({ outcome: 'refused', reason: 'closed' });
    expect(landed).toHaveLength(0);
  });

  it('refuses a landing for another connection, tenant or script, before the door is read', async () => {
    const landed: unknown[][] = [];
    const land = platform(landed);
    let result: ConnectorLandingAnswer[] = [];
    const { serve } = placed(async (target) => {
      const door = verifiedFor(target).door;
      result = [
        await land(verifiedFor(target, { tenantId: other, connectionId: otherConn }), invoke(door)), // another connection, whose state holds no such door
        await land(verifiedFor(target, { tenantId: other }), invoke(door)), // this connection named under another tenant
        await land(verifiedFor(target, { script: 'substrat-connector-microsoft365' }), invoke(door)), // another provider's script
        await land(verifiedFor(target, { script: 'acme-crm' }), invoke(door)), // a vertical's dispatch
      ];
      return { status: 200, body: { ok: true, result: null, state: [], uses: [] } };
    });
    await serve();
    expect(result).toEqual([
      { outcome: 'refused', reason: 'door' },
      { outcome: 'refused', reason: 'caller' },
      { outcome: 'refused', reason: 'caller' },
      { outcome: 'refused', reason: 'caller' },
    ]);
    expect(landed).toHaveLength(0);
  });

  it('stays in process unless REMOTE_CONNECTORS names the provider and the script declares it enforces a carried binding (D-81)', async () => {
    let scripted = 0;
    const hop: Hop = async () => (scripted++, { status: 500, body: null });
    for (const [over, declares] of [
      [{ REMOTE_CONNECTORS: '' }, true],
      [{}, false],
    ] as const) {
      const { c, serve } = placed(hop, over, declares);
      expect(await serve()).toEqual({ ok: true, result: { served: 'here' }, state: [], uses: [] });
      expect(c.inProcess).toBe(1);
    }
    expect(scripted).toBe(0);
  });
});

import { env } from 'cloudflare:test';
import { beforeAll, describe, expect, it } from 'vitest';
import { CloudflareScopeHost } from '@substrat-run/adapter-cloudflare';
import {
  connectionId,
  connectorScriptCallBody,
  connectorScriptCallRequest,
  connectorSendNonceDigest,
  platformActorId,
  tenantId,
  type ConnectorCallTransportResult,
  type ConnectorSendNonceAnswer,
} from '@substrat-run/contracts';
import { ulid, webCryptoSecretBox, type OutboundMail } from '@substrat-run/kernel';
import { connectionStateOf } from '@substrat-run/control-plane-api';
import { consumeConnectorScriptNonce, placedSend, type ConnectorScriptEnv, type ConnectorScriptSpec } from '../src/connector-scripts.js';
import { warmControlPlane } from './do-warmup.js';

/**
 * A `send` over a hop (docs/rfc/connector-scripts.md §5.2, owner decision 2026-12-08), driven from the
 * control plane's own placement with a real scope host: the nonce claimed in the connection's own state,
 * carried in the call, consumed by the script's door through the platform's door, and closed when the call
 * answers. The router and the script are stood in by one function, which consumes exactly as a script's
 * door would (`ConnectorSendNonceGate` asks the egress line, which hands the platform the dispatch policy).
 * A synthetic connector and credential: nothing here is a provider's.
 */
const PROVIDER = 'microsoft365';
const staff = platformActorId.parse(ulid());
const t = tenantId.parse(ulid());
const other = tenantId.parse(ulid());
const conn = connectionId.parse(ulid());
const otherConn = connectionId.parse(ulid());

const host = () =>
  new CloudflareScopeHost({
    scope: env.SCOPE,
    controlPlane: env.CONTROL_PLANE,
    secretBox: webCryptoSecretBox('sb1', Uint8Array.from(atob(env.SECRET_BOX_KEY!), (ch) => ch.charCodeAt(0))),
  });

/** The platform's door, as the control plane's `ConnectorSendNonceCalls` builds it. */
const door = (caller: unknown, ask: unknown, now?: () => number): Promise<ConnectorSendNonceAnswer> => {
  const h = host();
  return consumeConnectorScriptNonce(
    {
      connection: async (tenant, provider, id) => (await h.admin.listConnections(staff, { tenantId: tenantId.parse(tenant), provider })).find((c) => c.id === id),
      state: (id, tenant) => connectionStateOf(h.admin, connectionId.parse(id), { tenantId: tenantId.parse(tenant) }),
      ...(now ? { now } : {}),
    },
    caller,
    ask,
  );
};

const MAIL: OutboundMail = {
  from: { email: 'office@acme.example' },
  to: [{ email: 'board@acme.example' }],
  subject: 'Minutes',
  html: '<p>minutes</p>',
  text: 'minutes',
  attachments: [{ filename: 'minutes.pdf', contentType: 'application/pdf', content: new TextEncoder().encode('%PDF') }],
};
const SENT = { delivered: ['board@acme.example'], queued: [], bounced: [] };
/** The credential's binding (D-81), carried in a send placed on the script, for the script to enforce. */
const BINDING = { token: { hosts: ['graph.acme.example'] } };
/** A deployed script that declares it enforces a binding carried in the call (B16). */
const DECLARES = async (): Promise<ConnectorCallTransportResult> => ({ status: 200, body: { provider: PROVIDER, credentialBinding: true } });

/** A spec whose registration declares a script serving `send`. Served in process, it says so. */
function spec(): ConnectorScriptSpec & { inProcess: number } {
  const s = {
    inProcess: 0,
    provider: PROVIDER,
    script: { roles: ['send' as const] },
    serve: async () => {
      s.inProcess += 1;
      return { ok: true as const, result: SENT, state: [], uses: [] };
    },
    config: () => ({}),
    hosts: () => ['graph.acme.example'],
    bindings: () => BINDING,
  };
  return s;
}

/**
 * The router and the script, stood in: the script's door consumes the call's nonce for the policy's
 * connection, then a replay of the same call (the same nonce and body) is tried once more.
 */
function hop(seen: { consumed: ConnectorSendNonceAnswer[]; bytes: string[]; nonce?: string; body?: string }) {
  return async (target: unknown, request: unknown, _context?: unknown, attachments: readonly ReadableStream<Uint8Array>[] = []): Promise<ConnectorCallTransportResult> => {
    const call = connectorScriptCallRequest.parse(request);
    if (call.role !== 'send' || call.nonce === undefined) return { status: 400, body: { error: 'no nonce' } };
    expect(call.credentialBinding).toEqual(BINDING);
    const caller = { script: (target as { script: string }).script, tenantId: call.connection.tenantId, connectionId: call.connection.id };
    const body = connectorScriptCallBody(call);
    const ask = { nonce: call.nonce, digest: await connectorSendNonceDigest(body), role: 'send' };
    seen.nonce = call.nonce;
    seen.body = body;
    seen.consumed.push(await door(caller, ask));
    seen.consumed.push(await door(caller, ask)); // a replay of the same call, inside the window
    for (const stream of attachments) seen.bytes.push(await new Response(stream).text());
    return { status: 200, body: { ok: true, result: SENT, state: [], uses: [] } };
  };
}

const placed = (calls: ConnectorScriptEnv['CONNECTOR_CALLS'], over: Partial<ConnectorScriptEnv> = {}) => {
  const s = spec();
  const scriptEnv: ConnectorScriptEnv = { REMOTE_CONNECTORS: PROVIDER, ...(calls ? { CONNECTOR_CALLS: { describeScript: DECLARES, ...calls } } : {}), ...over };
  return { s, send: placedSend(s, { env: scriptEnv }) };
};
const row = { id: conn, tenantId: t, vertical: 'acme-crm' };

beforeAll(async () => {
  await warmControlPlane(env.CONTROL_PLANE);
  const h = host();
  await h.admin.createTenant(staff, { id: t, slug: `t-${t.toLowerCase()}`, name: 'T' });
  await h.admin.createTenant(staff, { id: other, slug: `t-${other.toLowerCase()}`, name: 'O' });
  await h.admin.createConnection(staff, { id: conn, tenantId: t, vertical: 'acme-crm', provider: PROVIDER, label: 'Mail', secret: { token: 'synthetic' } });
  await h.admin.createConnection(staff, { id: otherConn, tenantId: other, vertical: 'acme-crm', provider: PROVIDER, label: 'Mail', secret: { token: 'synthetic' } });
});

describe('a send over a hop carries a nonce the script spends once (§5.2)', () => {
  it('claims it, lets the script consume it once, refuses the replay, and refuses it after the call answered', async () => {
    const seen = { consumed: [] as ConnectorSendNonceAnswer[], bytes: [] as string[] } as Parameters<typeof hop>[0];
    const { s, send } = placed({ callScript: hop(seen) });
    expect(await send(host(), row, MAIL)).toEqual(SENT);
    expect(s.inProcess).toBe(0);
    expect(seen.consumed).toEqual([{ ok: true }, { ok: false, reason: 'spent' }]);
    expect(seen.bytes).toEqual(['%PDF']);
    // After the answer: the nonce is spent whatever asks, and the platform's own row is in the connection's state.
    const caller = { script: 'substrat-connector-microsoft365', tenantId: t, connectionId: conn };
    const ask = { nonce: seen.nonce!, digest: await connectorSendNonceDigest(seen.body!), role: 'send' };
    expect(await door(caller, ask)).toEqual({ ok: false, reason: 'spent' });
  });

  it('closes a nonce the script never consumed once the call has answered', async () => {
    let nonce = '';
    let body = '';
    const { send } = placed({
      callScript: async (_t, request) => {
        const call = connectorScriptCallRequest.parse(request);
        nonce = (call as { nonce: string }).nonce;
        body = connectorScriptCallBody(call);
        return { status: 503, body: { error: 'the script did not answer' } };
      },
    });
    await expect(send(host(), row, MAIL)).rejects.toThrow(/answered HTTP 503/);
    const ask = { nonce, digest: await connectorSendNonceDigest(body), role: 'send' };
    expect(await door({ script: 'substrat-connector-microsoft365', tenantId: t, connectionId: conn }, ask)).toEqual({ ok: false, reason: 'spent' });
  });

  it('refuses a consume past its window, for another body, from another connection, tenant or script', async () => {
    let ask = { nonce: '', digest: '', role: 'send' };
    let result: ConnectorSendNonceAnswer[] = [];
    const caller = { script: 'substrat-connector-microsoft365', tenantId: t, connectionId: conn };
    const { send } = placed({
      callScript: async (_t, request) => {
        const call = connectorScriptCallRequest.parse(request);
        ask = { nonce: (call as { nonce: string }).nonce, digest: await connectorSendNonceDigest(connectorScriptCallBody(call)), role: 'send' };
        result = [
          await door(caller, ask, () => Date.now() + 10 * 60_000), // past the window
          await door(caller, { ...ask, digest: 'f'.repeat(64) }), // another message under its nonce
          await door({ ...caller, tenantId: other, connectionId: otherConn }, ask), // another connection, which never held it
          await door({ ...caller, tenantId: other }, ask), // this connection named under another tenant
          await door({ ...caller, script: 'substrat-connector-scrive' }, ask), // another provider's script
          await door({ ...caller, script: 'acme-crm' }, ask), // a vertical's dispatch
          await door({ ...caller, script: 'substrat-connector-acme' }, ask), // a script no first-party provider has
        ];
        return { status: 200, body: { ok: true, result: SENT, state: [], uses: [] } };
      },
    });
    await send(host(), row, MAIL);
    expect(result).toEqual([
      { ok: false, reason: 'expired' },
      { ok: false, reason: 'mismatch' },
      { ok: false, reason: 'unknown' },
      { ok: false, reason: 'caller' },
      { ok: false, reason: 'caller' },
      { ok: false, reason: 'caller' },
      { ok: false, reason: 'caller' },
    ]);
  });

  it('stays in process unless REMOTE_CONNECTORS names the provider and the script declares it enforces a carried binding (D-81)', async () => {
    let scripted = 0;
    const callScript = async () => (scripted++, { status: 500, body: null });
    const undeclared = async (): Promise<ConnectorCallTransportResult> => ({ status: 200, body: { provider: PROVIDER, credentialBinding: false } });
    for (const [calls, over] of [
      [{ callScript }, { REMOTE_CONNECTORS: '' }],
      [{ callScript, describeScript: undeclared }, {}],
    ] as const) {
      const { s, send } = placed(calls, over);
      expect(await send(host(), row, MAIL)).toEqual(SENT);
      expect(s.inProcess).toBe(1);
    }
    expect(scripted).toBe(0);
  });
});

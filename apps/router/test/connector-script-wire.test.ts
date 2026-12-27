import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { generateScopeStoreKeyPair } from '@substrat-run/contracts/scope-store-envelope';
import { CONNECTOR_PROBE_PATH, CONNECTOR_SCRIPT_SIGNED_ROLES, CONNECTOR_SCRIPT_WIRE_STATE_HEADER } from '@substrat-run/contracts';
import { WIRE_ENVELOPE_HEADER, WIRE_SIGNATURE_HEADER, verifyWireEnvelope, wireRequestBinding, wireVerificationKeys } from '@substrat-run/contracts/wire-signing';
import { handleConnectorScriptCall, type Env } from '../src/worker.js';

/**
 * A connector script's signed door, the router's half (docs/rfc/connector-scripts.md §3.5): behind
 * `CONNECTOR_SCRIPT_WIRE`, beside `WIRE_SIGN` and a usable key, a covered role's call carries the router's
 * K-58 envelope over the exact bytes sent; a call the router does not sign goes as it does today; one line per call names
 * the state the script answered.
 */

const TENANT = '01JZ0000000000000000TENANT';
const SCOPE = '01JZ0000000000000000SC0PE0';
const SCRIPT = 'substrat-connector-bolagsverket';
const CONNECTION = { id: '01JZ00000000000000C0NNECT0', tenantId: TENANT, vertical: 'acme-crm', provider: 'bolagsverket', externalAccountRef: null, expiresAt: null, secret: { clientId: 'c', clientSecret: 's' } };
const target = (tenantId: string | null) => ({ script: SCRIPT, tenantId, hosts: ['portal.api.bolagsverket.se'] });
const candidate = { role: 'probe-candidate', provider: 'bolagsverket', secret: { clientId: 'c', clientSecret: 's' }, config: { environment: 'prod' } };
const probe = { role: 'probe', provider: 'bolagsverket', connection: CONNECTION, state: [] };
const lookup = {
  role: 'dispatch',
  provider: 'bolagsverket',
  connection: CONNECTION,
  scopeId: SCOPE,
  binding: null,
  event: {
    id: '01JZ000000000000000000EVT0',
    type: 'bolagsverket.organisation-lookup-requested',
    schemaVersion: 1,
    tenantId: TENANT,
    scopeId: SCOPE,
    actor: '01JZ0000000000000000ACT0RR',
    entity: { entityType: 'customer', entityId: 'c-1' },
    occurredAt: '2026-12-01T09:00:00.000Z',
    piiClass: 'none',
    payload: {},
  },
  state: [],
  opened: { cells: [], attachments: [] },
};

let key: { privateKey: string; publicKey: string };
let other: { privateKey: string; publicKey: string };
beforeAll(async () => {
  key = await generateScopeStoreKeyPair();
  other = await generateScopeStoreKeyPair();
});
afterEach(() => vi.restoreAllMocks());

/** A namespace whose script answers in `state`, recording the request it was sent. */
function namespace(state: string | null = 'dual') {
  const sent: Request[] = [];
  const ns = {
    get: () =>
      ({
        fetch: async (request: Request) => {
          sent.push(request);
          return Response.json({ ok: true, result: null, state: [], uses: [] }, { headers: state ? { [CONNECTOR_SCRIPT_WIRE_STATE_HEADER]: state } : {} });
        },
      }) as unknown as Fetcher,
  };
  return Object.assign(ns, { sent });
}

const wireLines = (spy: { mock: { calls: unknown[][] } }) =>
  spy.mock.calls.map((c) => String(c[0])).filter((l) => l.includes('"connector-script-wire"')).map((l) => JSON.parse(l) as Record<string, unknown>);

async function send(env: Partial<Env>, t: unknown, r: unknown, state?: string | null) {
  const ns = namespace(state);
  const out = await handleConnectorScriptCall({ PLATFORM_SECRET: 'p', DISPATCH: ns, ...env } as unknown as Env, t, r);
  return { out, request: ns.sent[0]! };
}

describe("a connector script's signed door: the router (§3.5)", () => {
  it('covers the two probes and nothing else', () => {
    expect([...CONNECTOR_SCRIPT_SIGNED_ROLES]).toEqual(['probe-candidate', 'probe']);
  });

  it("signs a covered role with both switches on: the script's audience, the empty pair, the exact bytes sent, and one line naming the state answered", async () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    const { out, request } = await send({ CONNECTOR_SCRIPT_WIRE: 'on', WIRE_SIGN: 'on', WIRE_ROUTER_KEY: key.privateKey }, target(TENANT), probe, 'signed-only');
    expect(out.status).toBe(200);
    const body = await request.text();
    const verdict = await verifyWireEnvelope({
      headers: request.headers,
      keys: await wireVerificationKeys({ router: key.publicKey }),
      expected: { iss: 'router', kind: 'call', aud: SCRIPT, ...wireRequestBinding(request), body, replay: 'none' },
      nowSeconds: Math.floor(Date.now() / 1000),
    });
    expect(verdict.ok).toBe(true);
    expect(verdict.ok && verdict.claims).toMatchObject({ tenantId: null, scopeId: null, actor: 'platform', callerApp: null });
    expect(new URL(request.url).pathname).toBe(CONNECTOR_PROBE_PATH);
    expect(wireLines(log)).toEqual([{ router: 'connector-script-wire', script: SCRIPT, role: 'probe', signed: true, status: 200, state: 'signed-only' }]);
    // The line names no envelope, signature or credential.
    const line = JSON.stringify(wireLines(log));
    for (const secret of [request.headers.get(WIRE_ENVELOPE_HEADER)!, request.headers.get(WIRE_SIGNATURE_HEADER)!, 's']) expect(line).not.toContain(`"${secret}"`);
  });

  it.each([
    ['the switch off', { wire: false, sign: true, key: 'good' }, target(null), candidate, null],
    ['WIRE_SIGN off', { wire: true, sign: false, key: 'good' }, target(null), candidate, 'unset'],
    ['an unusable key', { wire: true, sign: true, key: 'bad' }, target(null), candidate, 'key'],
    ['a role the door does not cover', { wire: true, sign: true, key: 'good' }, target(TENANT), lookup, 'uncovered'],
  ] as const)('sends the call as it does today, with %s', async (_, flags, t, r, reason) => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    const env: Partial<Env> = {
      ...(flags.wire ? { CONNECTOR_SCRIPT_WIRE: 'on' } : {}),
      ...(flags.sign ? { WIRE_SIGN: 'on' } : {}),
      WIRE_ROUTER_KEY: flags.key === 'good' ? key.privateKey : 'not-a-key',
    };
    const { out, request } = await send(env, t, r);
    expect(out.status).toBe(200);
    expect(request.headers.get(WIRE_ENVELOPE_HEADER)).toBeNull();
    expect(request.headers.get(WIRE_SIGNATURE_HEADER)).toBeNull();
    expect(wireLines(log)).toEqual(reason === null ? [] : [expect.objectContaining({ signed: false, reason, state: 'dual' })]);
  });

  it('signs with the key it holds, so a script listing only another key would not verify the call', async () => {
    vi.spyOn(console, 'log').mockImplementation(() => {});
    const { request } = await send({ CONNECTOR_SCRIPT_WIRE: 'on', WIRE_SIGN: 'on', WIRE_ROUTER_KEY: key.privateKey }, target(null), candidate);
    const verdict = await verifyWireEnvelope({
      headers: request.headers,
      keys: await wireVerificationKeys({ router: other.publicKey }),
      expected: { iss: 'router', kind: 'call', aud: SCRIPT, ...wireRequestBinding(request), body: await request.text(), replay: 'none' },
      nowSeconds: Math.floor(Date.now() / 1000),
    });
    expect(verdict.ok).toBe(false);
  });
});

import { beforeAll, describe, expect, it } from 'vitest';
import { generateScopeStoreKeyPair } from '@substrat-run/contracts/scope-store-envelope';
import { CONNECTOR_CALL_PATH, mintConnectorCallNonce, type ConnectorLandingDoor } from '@substrat-run/contracts';
import { handleConnectorLanding, signLandingDoor } from '../src/connector-landing-door.js';
import { handleConnectorScriptCall, type Env } from '../src/worker.js';

/**
 * §5.1 (docs/rfc/connector-scripts.md, owner decision 2026-12-08): the router signs the door a reconcile
 * carries to a connector script, and verifies it on every landing against the caller the egress worker
 * hands it — the dispatch's policy, never the script's word.
 */

const TENANT = '01JZ0000000000000000TENANT';
const OTHER_TENANT = '01JZ00000000000000000THER0';
const SCOPE = '01JZ0000000000000000SC0PE0';
const OTHER_SCOPE = '01JZ0000000000000000SC0PE1';
const CONNECTION = '01JZ00000000000000C0NNECT0';
const OTHER_CONNECTION = '01JZ00000000000000C0NNECT1';
const SCRIPT = 'substrat-connector-scrive';
const RECORD = 'inst-1';

let key: { privateKey: string; publicKey: string };
let other: { privateKey: string; publicKey: string };
beforeAll(async () => {
  key = await generateScopeStoreKeyPair();
  other = await generateScopeStoreKeyPair();
});

const signing = () => ({ WIRE_ROUTER_KEY: key.privateKey });

const reconcile = (over: Record<string, unknown> = {}) => ({
  role: 'reconcile',
  provider: 'scrive',
  connection: { id: CONNECTION, tenantId: TENANT, vertical: 'acme-crm', provider: 'scrive', externalAccountRef: null, expiresAt: null, secret: { token: 't' } },
  scopeId: SCOPE,
  record: RECORD,
  state: [],
  ...over,
});
const sweep = (over: Record<string, unknown> = {}) => ({
  role: 'sweep',
  provider: 'scrive',
  connection: reconcile().connection,
  binding: { scopeId: SCOPE, operation: 'protocol/record-signature', permission: 'protocol:record', options: {}, declared: {}, boundAt: '2026-12-01T00:00:00.000Z' },
  state: [],
  ...over,
});
const scriptTarget = (over: Record<string, unknown> = {}) => ({ script: SCRIPT, tenantId: TENANT, hosts: ['api.scrive.example'], ...over });

/** A dispatch namespace recording the outbound policy and the request. */
function dispatch() {
  const seen: { outbound?: Record<string, unknown>; request?: Request }[] = [];
  return Object.assign(
    {
      get: (_name: string, _args: unknown, options?: { outbound?: Record<string, unknown> }) => {
        const entry: (typeof seen)[number] = { outbound: options?.outbound };
        seen.push(entry);
        return {
          fetch: async (request: Request) => {
            entry.request = request;
            return Response.json({ ok: true, result: {}, state: [], uses: [] });
          },
        };
      },
    },
    { seen: () => seen },
  );
}

/** The control plane's landing entrypoint, recording what the router handed it. */
function landings(answer: unknown = { outcome: 'landed', result: { recorded: true } }) {
  const seen: unknown[][] = [];
  return Object.assign({ land: async (...args: unknown[]) => (seen.push(args), answer) }, { seen: () => seen });
}

const env = (over: Record<string, unknown> = {}) => ({ ...signing(), ...over }) as unknown as Env;
const caller = (over: Record<string, unknown> = {}) => ({ script: SCRIPT, tenantId: TENANT, connectionId: CONNECTION, ...over });
const invoke = (door: ConnectorLandingDoor, over: Record<string, unknown> = {}) => ({
  door: door.id,
  record: RECORD,
  nonce: mintConnectorCallNonce(),
  kind: 'invoke',
  operation: 'protocol/record-signature',
  input: { party: 'p1' },
  ...over,
});
const tokenOf = (door: ConnectorLandingDoor) => ({ envelope: door.envelope, signature: door.signature });
const NOW = 1_800_000_000;
const signed = (over: Partial<Parameters<typeof signLandingDoor>[1]> = {}, e: Env = env()) =>
  signLandingDoor(
    e,
    { script: SCRIPT, tenantId: TENANT, scopeId: SCOPE, vertical: 'acme-crm', connection: CONNECTION, record: RECORD, ask: { id: mintConnectorCallNonce(), seconds: 60 }, ...over },
    NOW,
  ) as Promise<ConnectorLandingDoor>;

describe('a reconcile to a connector script (§5.1)', () => {
  it.each([
    ['without the door the platform opened', scriptTarget(), reconcile(), 400, /carries the door/],
    ['carrying a door of its own', scriptTarget({ door: { id: mintConnectorCallNonce(), seconds: 60 } }), reconcile({ door: { id: mintConnectorCallNonce(), envelope: 'e', signature: 's' } }), 400, /no door of its own/],
    ['from a router that cannot sign', scriptTarget({ door: { id: mintConnectorCallNonce(), seconds: 60 } }), reconcile(), 503, /cannot sign a landing door/],
  ])('is refused, and nothing is sent, %s', async (name, t, r, status, error) => {
    const ns = dispatch();
    const out = await handleConnectorScriptCall((name.includes('cannot sign') ? { DISPATCH: ns } : env({ DISPATCH: ns })) as Env, t, r);
    expect(out).toEqual({ status, body: { error: expect.stringMatching(error) } });
    expect(ns.seen()).toHaveLength(0);
  });

  it('refuses a door asked for any other call', async () => {
    const ns = dispatch();
    const probe = { role: 'probe', provider: 'scrive', connection: reconcile().connection, state: [] };
    const out = await handleConnectorScriptCall(env({ DISPATCH: ns }), scriptTarget({ door: { id: mintConnectorCallNonce(), seconds: 60 } }), probe);
    expect(out).toEqual({ status: 400, body: { error: expect.stringMatching(/for a reconcile or a sweep only/) } });
    expect(ns.seen()).toHaveLength(0);
  });

  it('crosses with the door the router signed, and a landing through it reaches the control plane as what the router verified', async () => {
    const ns = dispatch();
    const cp = landings();
    const ask = { id: mintConnectorCallNonce(), seconds: 60 };
    const out = await handleConnectorScriptCall(env({ DISPATCH: ns }), scriptTarget({ door: ask }), reconcile());
    expect(out.status).toBe(200);
    const [seen] = ns.seen();
    expect(seen!.outbound).toMatchObject({ OUTBOUND_POLICY: { slug: SCRIPT, tenant: TENANT, scope: '', connection: CONNECTION } });
    expect(new URL(seen!.request!.url).pathname).toBe(CONNECTOR_CALL_PATH);
    const sent = (await seen!.request!.json()) as { door: ConnectorLandingDoor };
    expect(sent.door.id).toBe(ask.id);

    const landing = invoke(sent.door);
    const answer = await handleConnectorLanding(env({ CONNECTOR_LANDINGS: cp }), caller(), tokenOf(sent.door), landing);
    expect(answer).toEqual({ outcome: 'landed', result: { recorded: true } });
    expect(cp.seen()).toEqual([[{ script: SCRIPT, tenantId: TENANT, scopeId: SCOPE, connectionId: CONNECTION, record: RECORD, door: ask.id }, landing, undefined]]);
  });
});

describe("a scope's sweep to a connector script lands through a door too (§5.1)", () => {
  it.each([
    ['without the door the platform opened', scriptTarget(), sweep(), 400, /sweep to a connector script carries the door/],
    ['carrying a door of its own', scriptTarget({ door: { id: mintConnectorCallNonce(), seconds: 60 } }), sweep({ door: { id: mintConnectorCallNonce(), envelope: 'e', signature: 's' } }), 400, /no door of its own/],
    ['from a router that cannot sign', scriptTarget({ door: { id: mintConnectorCallNonce(), seconds: 60 } }), sweep(), 503, /cannot sign a landing door/],
  ])('is refused, and nothing is sent, %s', async (name, t, r, status, error) => {
    const ns = dispatch();
    const out = await handleConnectorScriptCall((name.includes('cannot sign') ? { DISPATCH: ns } : env({ DISPATCH: ns })) as Env, t, r);
    expect(out).toEqual({ status, body: { error: expect.stringMatching(error) } });
    expect(ns.seen()).toHaveLength(0);
  });

  it("signs a door for the sweep's one scope, connection and call, and a landing through it is that scope's and no other", async () => {
    const ns = dispatch();
    const cp = landings();
    const ask = { id: mintConnectorCallNonce(), seconds: 60 };
    expect((await handleConnectorScriptCall(env({ DISPATCH: ns }), scriptTarget({ door: ask }), sweep())).status).toBe(200);
    const [seen] = ns.seen();
    // The dispatch is made for the one connection, so the egress worker hands the platform that one as the caller.
    expect(seen!.outbound).toMatchObject({ OUTBOUND_POLICY: { slug: SCRIPT, tenant: TENANT, scope: '', connection: CONNECTION } });
    expect(new URL(seen!.request!.url).pathname).toBe(CONNECTOR_CALL_PATH);
    const sent = (await seen!.request!.json()) as { door: ConnectorLandingDoor };
    // Its record is the scope itself: a door signed for this scope does not verify for another record.
    const landing = invoke(sent.door, { record: SCOPE });
    expect(await handleConnectorLanding(env({ CONNECTOR_LANDINGS: cp }), caller(), tokenOf(sent.door), landing)).toEqual({ outcome: 'landed', result: { recorded: true } });
    expect(cp.seen()).toEqual([[{ script: SCRIPT, tenantId: TENANT, scopeId: SCOPE, connectionId: CONNECTION, record: SCOPE, door: ask.id }, landing, undefined]]);
    for (const refused of [
      [caller({ connectionId: OTHER_CONNECTION }), invoke(sent.door, { record: SCOPE })],
      [caller(), invoke(sent.door, { record: OTHER_SCOPE })],
      [caller({ tenantId: OTHER_TENANT }), invoke(sent.door, { record: SCOPE })],
    ] as const) {
      expect(await handleConnectorLanding(env({ CONNECTOR_LANDINGS: cp }), refused[0], tokenOf(sent.door), refused[1])).toEqual({ outcome: 'refused', reason: 'token' });
    }
    expect(cp.seen()).toHaveLength(1);
  });

  it('opens no door for any role but a reconcile and a sweep, named one by one', async () => {
    const ns = dispatch();
    const door = { id: mintConnectorCallNonce(), seconds: 60 };
    for (const request of [{ role: 'probe', provider: 'scrive', connection: reconcile().connection, state: [] }, { role: 'sweep-connection', provider: 'scrive', connection: reconcile().connection, state: [] }]) {
      expect(await handleConnectorScriptCall(env({ DISPATCH: ns }), scriptTarget({ door }), request)).toMatchObject({ status: 400 });
    }
    expect(ns.seen()).toHaveLength(0);
  });
});

describe('a landing through the door (§5.1)', () => {
  it.each<[string, (door: ConnectorLandingDoor) => Promise<Parameters<typeof handleConnectorLanding>>, string]>([
    ['from another script', async (d) => [env(), caller({ script: 'substrat-connector-other' }), tokenOf(d), invoke(d)], 'token'],
    ['in another tenant', async (d) => [env(), caller({ tenantId: OTHER_TENANT }), tokenOf(d), invoke(d)], 'token'],
    ['for another connection', async (d) => [env(), caller({ connectionId: OTHER_CONNECTION }), tokenOf(d), invoke(d)], 'token'],
    ['for another record', async (d) => [env(), caller(), tokenOf(d), invoke(d, { record: 'inst-2' })], 'token'],
    ['through another door', async (d) => [env(), caller(), tokenOf(d), invoke(d, { door: mintConnectorCallNonce() })], 'token'],
    ['with a tampered signature', async (d) => [env(), caller(), { envelope: d.envelope, signature: (await signed()).signature }, invoke(d)], 'token'],
    ['with no token', async (d) => [env(), caller(), {}, invoke(d)], 'token'],
    ['after the door expired', async (d) => [env(), caller(), tokenOf(d), invoke(d), undefined, NOW + 60 + 31], 'token'],
    ['to a router whose key has changed', async (d) => [env({ WIRE_ROUTER_KEY: other.privateKey }), caller(), tokenOf(d), invoke(d)], 'token'],
    ['to a router that no longer holds its key', async (d) => [env({ WIRE_ROUTER_KEY: undefined }), caller(), tokenOf(d), invoke(d)], 'token'],
    ['from a caller that is no connector script', async (d) => [env(), caller({ script: 'acme-crm' }), tokenOf(d), invoke(d)], 'caller'],
    ['as an upload whose bytes are not the length it declares', async (d) => [env(), caller(), tokenOf(d), { ...invoke(d), kind: 'upload', operation: undefined, input: undefined, entity: { entityType: 'protocol', entityId: 'p' }, filename: 's.pdf', contentType: 'application/pdf', visibility: 'customer', length: 4 }, new Uint8Array(3)], 'door'],
  ])('is refused %s, and the control plane is never reached', async (_, args, reason) => {
    const door = await signed();
    const cp = landings();
    const [e, ...rest] = await args(door);
    const withLandings = { ...(e as object), CONNECTOR_LANDINGS: cp } as unknown as Env;
    const answer = await handleConnectorLanding(withLandings, rest[0], rest[1], JSON.parse(JSON.stringify(rest[2])), rest[3], rest[4] ?? NOW + 1);
    expect(answer).toEqual({ outcome: 'refused', reason });
    expect(cp.seen()).toHaveLength(0);
  });

  it('is unavailable while the control plane is not bound', async () => {
    const door = await signed();
    expect(await handleConnectorLanding(env(), caller(), tokenOf(door), invoke(door), undefined, NOW + 1)).toEqual({ outcome: 'refused', reason: 'unavailable' });
  });
});

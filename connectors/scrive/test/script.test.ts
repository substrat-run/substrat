import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  CONNECTOR_CALL_PATH,
  CONNECTOR_DESCRIBE_PATH,
  CONNECTOR_LANDING_HEADER,
  CONNECTOR_LANDING_INVOKE_URL,
  CONNECTOR_LANDING_UPLOAD_URL,
  mintConnectorCallNonce,
  type ConnectorLandingAnswer,
} from '@substrat-run/contracts';
import { WIRE_ENVELOPE_HEADER, WIRE_SIGNATURE_HEADER } from '@substrat-run/contracts/wire-signing';
import { ulid, type FetchLike } from '@substrat-run/kernel';
import { ScriveMock, SCRIVE_SCRIPT_ROLES, runScriveCall, scriveCallState, serveScriveScriptCall } from '../src/index.js';

/**
 * Scrive's reconcile as its own script (docs/rfc/connector-scripts.md §5.1): what its door admits, and a
 * reconcile served from the call alone, landing through the router's signed door. The door itself (the
 * router's verification, the control plane's judgement) is held by `apps/router` and `control-plane-api`;
 * here it is stood in by a function answering as the platform answers.
 */
const BASE = 'https://api-testbed.scrive.test';
const SECRET = { clientId: 'client-id-synthetic', clientSecret: 'client-secret-synthetic', tokenId: 'token-id-synthetic', tokenSecret: 'token-secret-synthetic' };
const BINDING = { clientSecret: { hosts: ['api-testbed.scrive.test'] }, tokenSecret: { hosts: ['api-testbed.scrive.test'] } };
const tenant = ulid();
const scopeId = ulid();
const connection = { id: ulid(), tenantId: tenant, vertical: 'acme-crm', provider: 'scrive', externalAccountRef: null, expiresAt: null, secret: SECRET };
const door = { id: mintConnectorCallNonce(), envelope: 'signed-envelope', signature: 'signed-signature' };
const reconcile = (over: Record<string, unknown> = {}) => ({
  role: 'reconcile',
  provider: 'scrive',
  connection,
  scopeId,
  record: 'inst-1',
  state: [],
  config: { baseUrl: BASE },
  credentialBinding: BINDING,
  door,
  ...over,
});
const nothing: FetchLike = async () => {
  throw new Error('nothing is expected to be sent');
};

/** A document sent through the in-process dispatch, so the reconcile has a ledger row and a document at Scrive. */
async function sent(mock: ScriveMock) {
  const event = {
    id: ulid(),
    type: 'protocol.signatures-requested',
    schemaVersion: 1,
    occurredAt: '2026-11-18T09:00:00.000Z',
    tenantId: tenant,
    scopeId,
    actor: ulid(),
    entity: { entityType: 'protocol', entityId: 'inst-1' },
    piiClass: 'none',
    payload: {
      instanceId: 'inst-1',
      templateKey: 'anstallningsavtal',
      templateVersion: 1,
      contentHash: 'ab'.repeat(32),
      method: 'scrive',
      parties: [{ requestId: 'req-1', label: 'Anställd', kind: 'principal', ref: 'principal-1', signatureKind: 'primary', contact: { keyId: 'k1', ciphertext: 'sealed' } }],
    },
  };
  const answer = await runScriveCall(
    { role: 'dispatch', provider: 'scrive', connection, scopeId, binding: null, event, state: [] },
    { fetch: mock.fetch, delivery: { unseal: async () => JSON.stringify({ email: 'anstalld@example.se' }), openAttachmentStream: async () => null }, options: { baseUrl: BASE } },
  );
  if (answer.status !== 200 || !answer.body.ok) throw new Error('the dispatch did not send');
  const rows = answer.body.state;
  const { keys = [] } = scriveCallState({ role: 'reconcile', record: 'inst-1' });
  const [doc] = [...mock.documents.values()];
  return { doc: doc!, state: rows.filter((r) => keys.includes(r.key)) };
}

/** The platform's landing door, stood in: what each landing carried, answered as `answer` says. */
function platformDoor(answer: (kind: string, landing: Record<string, unknown>) => ConnectorLandingAnswer) {
  const seen: { kind: string; token: [string | null, string | null]; landing: Record<string, unknown>; bytes?: number }[] = [];
  const fetch = async (input: string, init: RequestInit) => {
    const headers = new Headers(init.headers);
    const token: [string | null, string | null] = [headers.get(WIRE_ENVELOPE_HEADER), headers.get(WIRE_SIGNATURE_HEADER)];
    const kind = input === CONNECTOR_LANDING_INVOKE_URL ? 'invoke' : input === CONNECTOR_LANDING_UPLOAD_URL ? 'upload' : null;
    if (!kind) return null;
    const landing = kind === 'invoke' ? JSON.parse(String(init.body)) : JSON.parse(headers.get(CONNECTOR_LANDING_HEADER)!);
    seen.push({ kind, token, landing, ...(kind === 'upload' ? { bytes: (init.body as Uint8Array).byteLength } : {}) });
    return Response.json(answer(kind, landing));
  };
  return { seen, fetch };
}

/** The script's one outbound: the platform's door where it answers, the provider otherwise. */
const outbound =
  (mock: ScriveMock, platform: ReturnType<typeof platformDoor>): FetchLike =>
  async (input, init) =>
    ((await platform.fetch(String(input), (init ?? {}) as RequestInit)) as never) ?? mock.fetch(input, init);

describe("Scrive's reconcile as its own script (§5.1)", () => {
  it('serves the reconcile alone', () => {
    expect(SCRIVE_SCRIPT_ROLES).toEqual(['reconcile']);
  });

  it('declares on a GET, with no credential, that it enforces a binding the call carries', async () => {
    expect(await serveScriveScriptCall(CONNECTOR_DESCRIBE_PATH, 'GET', null, { fetch: nothing })).toEqual({ status: 200, body: { provider: 'scrive', credentialBinding: true } });
    expect(await serveScriveScriptCall(CONNECTOR_DESCRIBE_PATH, 'POST', null, { fetch: nothing })).toMatchObject({ status: 405 });
  });

  it.each<[string, string, string, unknown, number, RegExp]>([
    ['another path', '/internal/connector-probe', 'POST', reconcile(), 404, /serves \/internal\/connector-call only/],
    ['a GET of a call', CONNECTOR_CALL_PATH, 'GET', null, 405, /a connector call is a POST/],
    ['another role', CONNECTOR_CALL_PATH, 'POST', { role: 'probe', provider: 'scrive', connection, config: { baseUrl: BASE } }, 400, /serves reconcile only/],
    ['a reconcile with no door', CONNECTOR_CALL_PATH, 'POST', reconcile({ door: undefined }), 400, /carries the door the router signed/],
    ['a reconcile with a door that does not parse', CONNECTOR_CALL_PATH, 'POST', reconcile({ door: { id: 'x' } }), 400, /carries the door the router signed/],
    ['a reconcile with no credential binding', CONNECTOR_CALL_PATH, 'POST', reconcile({ credentialBinding: undefined }), 400, /carries its credential binding/],
    ['another provider', CONNECTOR_CALL_PATH, 'POST', reconcile({ provider: 'fortnox' }), 400, /not a connector call|serves scrive, not fortnox/],
  ])('refuses %s, sending nothing', async (_, path, method, body, status, error) => {
    expect(await serveScriveScriptCall(path, method, body, { fetch: nothing })).toEqual({ status, body: { error: expect.stringMatching(error) } });
  });

  it('reconciles from the call alone: records the signature and uploads the sealed PDF through the door, each landing its own nonce, and answers the ledger write', async () => {
    const mock = new ScriveMock();
    const { doc, state } = await sent(mock);
    mock.sign(doc.id, doc.parties.findIndex((p) => p.isSignatory && !p.signTime), '2026-11-18T10:00:00.000Z');
    const platform = platformDoor((kind) => (kind === 'invoke' ? { outcome: 'landed', result: { recorded: true } } : { outcome: 'landed', result: { id: 'att-1' } }));

    const answer = await serveScriveScriptCall(CONNECTOR_CALL_PATH, 'POST', reconcile({ state }), { fetch: outbound(mock, platform) });

    expect(answer).toMatchObject({
      status: 200,
      body: {
        ok: true,
        result: { documentId: doc.id, complete: true, recorded: [{ requestId: 'req-1' }], sealedDocument: { attachmentId: 'att-1' } },
        state: [{ key: 'scrive:dispatch:inst-1', value: { recordedRequestIds: ['req-1'], sealedAttachmentId: 'att-1' } }],
      },
    });
    expect(platform.seen.map((s) => [s.kind, s.token, s.landing['door'], s.landing['record']])).toEqual([
      ['invoke', [door.envelope, door.signature], door.id, 'inst-1'],
      ['upload', [door.envelope, door.signature], door.id, 'inst-1'],
    ]);
    expect(platform.seen[0]!.landing).toMatchObject({ operation: 'protocol/record-signature', input: { requestId: 'req-1', contentHash: 'ab'.repeat(32) } });
    expect(platform.seen[1]!.landing).toMatchObject({ entity: { entityType: 'protocol', entityId: 'inst-1' }, contentType: 'application/pdf', visibility: 'customer', length: platform.seen[1]!.bytes });
    expect(new Set(platform.seen.map((s) => s.landing['nonce'])).size).toBe(2);
    // Only provider requests are uses of the connection; the door is the platform's.
    // The provider's get and its sealed file; the door is the platform's.
    expect(answer.status === 200 && 'uses' in answer.body ? answer.body.uses : null).toHaveLength(2);
  });

  it('fails the call, writing nothing, when the door refuses a landing (the call already answered)', async () => {
    const mock = new ScriveMock();
    const { doc, state } = await sent(mock);
    mock.sign(doc.id, doc.parties.findIndex((p) => p.isSignatory && !p.signTime), '2026-11-18T10:00:00.000Z');
    const platform = platformDoor(() => ({ outcome: 'refused', reason: 'closed' }));
    expect(await serveScriveScriptCall(CONNECTOR_CALL_PATH, 'POST', reconcile({ state }), { fetch: outbound(mock, platform) })).toMatchObject({
      status: 200,
      body: { ok: false, error: expect.stringMatching(/refused the landing \(closed\)/) },
    });
  });

  it('holds the credential to the binding the call carries: a provider host it does not admit is never sent it', async () => {
    const mock = new ScriveMock();
    const { state } = await sent(mock);
    const provider: string[] = [];
    const platform = platformDoor(() => ({ outcome: 'landed', result: null }));
    const fetch: FetchLike = async (input, init) => (provider.push(String(input)), outbound(mock, platform)(input, init));
    const elsewhere = { clientSecret: { hosts: ['elsewhere.example'] }, tokenSecret: { hosts: ['elsewhere.example'] } };
    const answer = await serveScriveScriptCall(CONNECTOR_CALL_PATH, 'POST', reconcile({ state, credentialBinding: elsewhere }), { fetch });
    // A failed call answers no write: the ledger row stays as it was.
    expect(answer).toMatchObject({ status: 200, body: { ok: false } });
    expect(answer.body).not.toHaveProperty('state');
    expect(provider).toEqual([]);
    expect(platform.seen).toEqual([]);
  });

  it('declares no binding in its wrangler.jsonc: everything it needs arrives in the call', () => {
    const text = readFileSync(new URL('../wrangler.jsonc', import.meta.url), 'utf8').replace(/^\s*\/\/.*$/gm, '');
    expect(Object.keys(JSON.parse(text)).sort()).toEqual(['compatibility_date', 'main', 'name', 'observability', 'workers_dev']);
    expect(JSON.parse(text)).toMatchObject({ name: 'substrat-connector-scrive', main: 'src/script.ts', workers_dev: false });
  });
});

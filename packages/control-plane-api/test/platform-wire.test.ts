import { Hono } from 'hono';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { PEER_CALL_QUEUED, PEER_CALL_QUEUED_HEADER, principalId, QUEUED_PEER_CALL_TARGET, scopeId, SUPERVISOR_SIGNED_PEER_VAR, tenantId, ULID_PATTERN, type ScopeId, type SignedRelayProof } from '@substrat-run/contracts';
import { generateScopeStoreKeyPair } from '@substrat-run/contracts/scope-store-envelope';
import { assertPlatformCall } from '@substrat-run/contracts/wire-auth';
import {
  decodeWireEnvelope,
  WIRE_AUDIENCE_VAR,
  WIRE_ENVELOPE_HEADER,
  WIRE_PLATFORM_KEYS_VAR,
  WIRE_ROUTER_KEYS_VAR,
  WIRE_SIGNATURE_HEADER,
  WIRE_STATE_VAR,
  WIRE_STREAM_CALLS,
  WIRE_STREAM_MARKER_TAG,
  wireDigest,
  verifyWireEnvelope,
  wireVerificationKeys,
  wireVerifiedCallerOf,
  type WireClaims,
  type WireVerificationLine,
} from '@substrat-run/contracts/wire-signing';
import { CONNECTOR_ATTACHMENT_META_HEADER } from '@substrat-run/contracts/wire-headers';
import { ControlPlaneError } from '@substrat-run/control-plane-client';
import { ulidFloor } from '@substrat-run/kernel';
import { mountPlatformSurface, readRoutedNode, withInvocationLog, type VerticalScopeHost } from '@substrat-run/vertical-host';
import { WIRE_FAULT_BODY, withWireGate, type GatedWorker } from '../platform-entry/wire-gate.js';
import { deploymentRefFor, environmentServingRefFor, stableDeploymentRefFor } from '../src/deploy.js';
import { FAULT_RESEND_DELAYS_MS, FRESH_SCRIPT_MS, freshScriptUntil, platformCallScope, platformSignedFetch, PlatformWireVersionRefused, streamedCallBinding, topLevelIds } from '../src/platform-wire.js';
import { SIGN_IN_DELIVERY_DEADLINE_MS } from '../src/sign-in-record.js';
import { AUDITED_CALL_DEADLINE_MS, PAGE_CALL_DEADLINE_MS, VerticalClient } from '../src/vertical-client.js';

/**
 * RFC wire-signing step 2, the control plane's signer: a `call` envelope, issuer `platform`, on
 * every call a `VerticalClient` makes, beside the legacy header. Each signed call is also run
 * through the verifier the platform's entry wraps around a deployment (#2511).
 */

const T = tenantId.parse('01JZ0000000000000000TEN001');
const S = scopeId.parse('01JZ0000000000000000SCP001');
/** A second pair, for look-alikes a body holds below its top level. */
const X = '01JZ0000000000000000TEN0X1';
const Y = '01JZ0000000000000000SCP0Y1';
const AUD = 'acme-widgets-01jz';
const SECRET = 'platform-legacy-value';

let active: { privateKey: string; publicKey: string };
let standby: { privateKey: string; publicKey: string };
let routerPair: { publicKey: string };
beforeAll(async () => {
  [active, standby, routerPair] = await Promise.all([generateScopeStoreKeyPair(), generateScopeStoreKeyPair(), generateScopeStoreKeyPair()]);
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

const claimsOf = (request: Request): WireClaims => decodeWireEnvelope(request.headers.get(WIRE_ENVELOPE_HEADER) ?? '')!.claims;

/** A deployment that records what it was sent and answers 200 with `{}`. */
function recorder() {
  const sent: Request[] = [];
  const fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    sent.push(new Request(input, init));
    return Response.json({});
  }) as typeof globalThis.fetch;
  return { fetch, sent };
}

/** `send` behind the control plane's signer, flag on, for `AUD`. */
const signed = (send: typeof fetch, key: string = active.privateKey, log?: (line: string) => void, aud = AUD) =>
  platformSignedFetch({ sign: 'on', key, ...(log ? { log } : {}) }, aud, send);

describe('platformSignedFetch: off by default', () => {
  it.each([undefined, '', 'off', 'ON', '1', 'true'])('flag %j: the client is handed the very fetch it would have had', (flag) => {
    const send = recorder().fetch;
    expect(platformSignedFetch({ sign: flag, key: active.privateKey }, AUD, send)).toBe(send);
  });

  it('without a signer, a client hands its fetch exactly the arguments it always did', async () => {
    const calls: unknown[][] = [];
    const fetch = (async (...args: unknown[]) => (calls.push(args), Response.json([]))) as typeof globalThis.fetch;
    const plain = new VerticalClient({ fetch, platformSecret: SECRET });
    await plain.listPlatformRequests(T, S);
    await plain.listScopeTables(S);
    expect(calls).toEqual([
      ['https://vertical.invalid/internal/platform-requests?tenantId=01JZ0000000000000000TEN001&scopeId=01JZ0000000000000000SCP001', { headers: { 'x-substrat-platform': SECRET } }],
      ['https://vertical.invalid/internal/tables?scopeId=01JZ0000000000000000SCP001', { headers: { 'x-substrat-platform': SECRET } }],
    ]);
  });
});

describe('platformCallScope: the tenant and scope a call names itself', () => {
  const body = (value: unknown) => new TextEncoder().encode(typeof value === 'string' ? value : JSON.stringify(value)).buffer as ArrayBuffer;
  const URL_ = 'https://vertical.invalid/internal/x';
  const at = (url: string, contentType = 'application/json') => new Request(url, { headers: { 'content-type': contentType } });

  it('a body naming both names them; a query naming both names them; a body wins over its query', () => {
    expect(platformCallScope(at(URL_), body({ tenantId: T, scopeId: S, other: 1 }))).toEqual({ tenantId: T, scopeId: S });
    expect(platformCallScope(at(`${URL_}?tenantId=${T}&scopeId=${S}`), undefined)).toEqual({ tenantId: T, scopeId: S });
    const other = '01JZ0000000000000000SCP002';
    expect(platformCallScope(at(`${URL_}?tenantId=${T}&scopeId=${other}`), body({ tenantId: T, scopeId: S }))).toEqual({ tenantId: T, scopeId: S });
  });

  it('half a pair, a malformed id, an array or no JSON names neither', () => {
    expect(platformCallScope(at(`${URL_}?scopeId=${S}`), undefined)).toBeNull();
    expect(platformCallScope(at(URL_), body({ scopeId: S }))).toBeNull();
    expect(platformCallScope(at(URL_), body({ tenantId: T.toLowerCase(), scopeId: S }))).toBeNull();
    expect(platformCallScope(at(URL_), body({ tenantId: 7, scopeId: S }))).toBeNull();
    expect(platformCallScope(at(URL_), body([{ tenantId: T, scopeId: S }]))).toBeNull();
    expect(platformCallScope(at(URL_), body('not json'))).toBeNull();
    expect(platformCallScope(at(URL_), new ArrayBuffer(0))).toBeNull();
  });

  it('the scope a client is resolved for completes what a call leaves out, and nothing it names', () => {
    const on = { tenantId: T, id: S };
    const other = '01JZ0000000000000000SCP002';
    const named = (value: unknown, query = '') => platformCallScope(at(`${URL_}${query}`), value === undefined ? undefined : body(value), on);
    expect(named({ scopeId: other })).toEqual({ tenantId: T, scopeId: other });
    expect(named({ tenantId: T, limit: 5 })).toEqual({ tenantId: T, scopeId: S });
    expect(named({ sourceScopeId: other })).toEqual({ tenantId: T, scopeId: S });
    expect(named(undefined, `?scopeId=${other}`)).toEqual({ tenantId: T, scopeId: other });
    expect(named({ tenantId: X, scopeId: Y })).toEqual({ tenantId: X, scopeId: Y });
    // Another tenant's call is not this client's to complete, and an id that is not one is not replaced.
    for (const value of [{ tenantId: X }, { tenantId: 7 }, { scopeId: null }, { scopeId: 'short' }]) expect(named(value), JSON.stringify(value)).toBeNull();
  });

  it('a body of bytes (multipart, an octet stream) is not read for a scope; its query still is', () => {
    const json = body({ tenantId: T, scopeId: S });
    expect(platformCallScope(at(URL_, 'multipart/form-data; boundary=x'), json)).toBeNull();
    expect(platformCallScope(at(URL_, 'application/octet-stream'), json)).toBeNull();
    expect(platformCallScope(at(`${URL_}?tenantId=${T}&scopeId=${S}`, 'multipart/form-data; boundary=x'), json)).toEqual({ tenantId: T, scopeId: S });
  });

  it('a page of several MiB is never parsed or decoded to name its scope, wherever its keys sit', () => {
    const rows = Array.from({ length: 40_000 }, (_, i) => ({ id: i, note: `row ${i} "quoted" {braced} [listed] \\ tenantId`, nested: { tenantId: 'x', scopeId: 'y' } }));
    const first = body({ tenantId: T, scopeId: S, rows });
    const last = body({ rows, scopeId: S, tenantId: T });
    expect(first.byteLength).toBeGreaterThan(4 * 1024 * 1024);
    const parse = vi.spyOn(JSON, 'parse');
    const decode = vi.spyOn(TextDecoder.prototype, 'decode');
    expect(platformCallScope(at(URL_), first)).toEqual({ tenantId: T, scopeId: S });
    expect(platformCallScope(at(URL_), last)).toEqual({ tenantId: T, scopeId: S });
    expect(parse).not.toHaveBeenCalled();
    // Only the two ids are decoded, each a ULID's 26 bytes.
    expect(decode.mock.calls.map(([input]) => (input as Uint8Array).byteLength)).toEqual([26, 26, 26, 26]);
  });
});

describe('topLevelIds: the walk reads what a parse reads, for every body JSON.stringify writes', () => {
  const URL_ = 'https://vertical.invalid/internal/x';
  const at = (url: string) => new Request(url, { headers: { 'content-type': 'application/json' } });
  const bytes = (value: unknown) => new TextEncoder().encode(JSON.stringify(value));
  /** What a full parse gives for the two keys: the value when it is a string of a ULID's length, else null. */
  const parsed = (value: unknown) => {
    const json = JSON.parse(JSON.stringify(value)) as Record<string, unknown>;
    const read = (v: unknown) => (typeof v === 'string' && new TextEncoder().encode(v).length === 26 ? v : null);
    return {
      ...('tenantId' in json ? { tenantId: read(json['tenantId']) } : {}),
      ...('scopeId' in json ? { scopeId: read(json['scopeId']) } : {}),
    };
  };

  it.each([
    ['both first', { tenantId: T, scopeId: S, rest: [1, 2] }],
    ['both last, after nested look-alikes', { a: { tenantId: 'n', scopeId: 'n' }, b: [{ tenantId: T }], scopeId: S, tenantId: T }],
    ['nested look-alikes after a comma, ahead of the real ones', { a: { x: 1, tenantId: X, scopeId: Y }, tenantId: T, scopeId: S }],
    ['look-alikes inside strings', { s: '"tenantId":"01JZ0000000000000000TEN009"', t: '\\"', scopeId: S, tenantId: T }],
    ['keys that only begin like the names', { tenantIds: T, scopeIdentity: S, tenant: T }],
    ['non-string values', { tenantId: 7, scopeId: null, x: true }],
    ['an object and an array as values', { tenantId: { id: T }, scopeId: [S] }],
    ['a string of another length', { tenantId: `${T}x`, scopeId: 'short' }],
    ['a non-ASCII string of a ULID’s byte length', { tenantId: 'é'.repeat(13), scopeId: S }],
    ['one key only', { scopeId: S, n: -1.5e3 }],
    ['nothing', {}],
    ['escapes and unicode around the keys', { 'k\n"': 'v\u0000', emoji: '𝄞', tenantId: T, scopeId: S }],
  ])('%s', (_, value) => {
    expect(topLevelIds(bytes(value))).toEqual(parsed(value));
  });

  it('names nothing for a body that is not an object', () => {
    for (const value of [[{ tenantId: T, scopeId: S }], 'tenantId', 7, null]) expect(topLevelIds(bytes(value))).toEqual({});
    expect(topLevelIds(new TextEncoder().encode('  \n {"tenantId":"' + T + '","scopeId":"' + S + '"}'))).toEqual({ tenantId: T, scopeId: S });
    expect(topLevelIds(new TextEncoder().encode('{"tenantId":"' + T))).toEqual({});
    // The walk ends with the object: a second one after it, which no parse admits, is never read.
    expect(topLevelIds(new TextEncoder().encode(`{"a":1}{"tenantId":"${T}","scopeId":"${S}"}`))).toEqual({});
  });

  it('names what a parse names over thousands of seeded bodies, compact and indented', () => {
    // A seeded generator, so a failure names a body that can be reproduced: nested objects and
    // arrays, the two names and look-alikes at every depth, and strings full of what the walk skips.
    let seed = 0x2532;
    const random = () => {
      seed = (seed + 0x6d2b79f5) | 0;
      let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
    const pick = <V,>(from: readonly V[]): V => from[Math.floor(random() * from.length)]!;
    const KEYS = ['tenantId', 'scopeId', 'tenantId', 'scopeId', 'tenantIds', 'scope', 'Id', 'x', 'k"\\', '{,}', 'é'];
    const STRINGS = [T, S, X, Y, `${T}x`, '"', '\\', '{}[],:', '\u2028', '\ud800', '𝄞', 'é'.repeat(13), '"'.repeat(26), ''];
    const value = (depth: number): unknown => {
      const kind = pick(depth < 3 ? ['string', 'string', 'number', 'literal', 'object', 'array'] : ['string', 'number', 'literal']);
      if (kind === 'string') return pick(STRINGS);
      if (kind === 'number') return pick([0, -1.5e3, 7, 1e21]);
      if (kind === 'literal') return pick([true, false, null]);
      if (kind === 'array') return Array.from({ length: Math.floor(random() * 4) }, () => value(depth + 1));
      return object(depth + 1);
    };
    const object = (depth: number) => Object.fromEntries(Array.from({ length: Math.floor(random() * 6) }, () => [pick(KEYS), value(depth)]));
    /** A top-level body: random entries, and most of the time a ULID under each name, at random places among them. */
    const top = () => {
      const entries = Object.entries(object(0));
      if (random() < 0.6) {
        entries.splice(Math.floor(random() * (entries.length + 1)), 0, ['tenantId', pick([T, X])]);
        entries.splice(Math.floor(random() * (entries.length + 1)), 0, ['scopeId', pick([S, Y])]);
      }
      return Object.fromEntries(entries);
    };
    /** The pair the full parse this walk replaced named, and which of the two keys it saw. */
    const reference = (json: string) => {
      const parsedBody = JSON.parse(json) as Record<string, unknown>;
      const ulid = (v: unknown) => typeof v === 'string' && ULID_PATTERN.test(v);
      return {
        pair: ulid(parsedBody['tenantId']) && ulid(parsedBody['scopeId']) ? { tenantId: parsedBody['tenantId'], scopeId: parsedBody['scopeId'] } : null,
        keys: ['tenantId', 'scopeId'].filter((k) => k in parsedBody),
      };
    };
    let named = 0;
    for (let n = 0; n < 3000; n++) {
      const body = top();
      for (const json of [JSON.stringify(body), JSON.stringify(body, null, 2), JSON.stringify(body, null, '\t')]) {
        const encoded = new TextEncoder().encode(json);
        const want = reference(json);
        const keys = Object.keys(topLevelIds(encoded)).sort();
        expect({ pair: platformCallScope(at(URL_), encoded.buffer as ArrayBuffer), keys }, json).toEqual({ ...want, keys: [...want.keys].sort() });
        if (want.pair) named++;
      }
    }
    // The bodies exercised the case that matters: a pair the parse names.
    expect(named).toBeGreaterThan(100);
  });

  it('stops once both keys are seen: what follows them is never walked', () => {
    // Its documented limit: the rest of a body is not validated, so a malformed tail after the
    // two keys still names them. The control plane writes none.
    expect(topLevelIds(new TextEncoder().encode(`{"tenantId":"${T}","scopeId":"${S}","rest":[[[`))).toEqual({ tenantId: T, scopeId: S });
    // And a key repeated after both were seen is never reached (a parse would take the last).
    const later = '01JZ0000000000000000TEN009';
    expect(topLevelIds(new TextEncoder().encode(`{"tenantId":"${T}","scopeId":"${S}","tenantId":"${later}"}`))).toEqual({ tenantId: T, scopeId: S });
  });
});

describe('on: every call a client makes carries a call envelope beside the legacy header', () => {
  it('a POST names the pair its body names and binds its exact body; a GET binds the empty one', async () => {
    const r = recorder();
    const client = new VerticalClient({ fetch: signed(r.fetch), platformSecret: SECRET });
    await client.provisionInstance({ tenantId: T, scopeId: S, owner: principalId.parse('01JZ0000000000000000PRNCP1'), slug: 'acme', name: 'Acme' } as never);
    await client.listScopeTables(S);
    const [post, get] = r.sent;
    const body = await post!.clone().text();
    expect(claimsOf(post!)).toMatchObject({
      iss: 'platform',
      kind: 'call',
      aud: AUD,
      tenantId: T,
      scopeId: S,
      surface: null,
      vertical: null,
      method: 'POST',
      targetDigest: await wireDigest('/internal/provision'),
      bodyDigest: await wireDigest(body),
    });
    expect(JSON.parse(body)).toMatchObject({ tenantId: T, scopeId: S, slug: 'acme' });
    expect(post!.headers.get('x-substrat-platform')).toBe(SECRET);
    expect(post!.headers.get('content-type')).toBe('application/json');
    // A scope alone is not a pair: the GET names neither, and binds the empty body.
    expect(claimsOf(get!)).toMatchObject({ method: 'GET', tenantId: null, scopeId: null, bodyDigest: await wireDigest('') });
    expect(get!.headers.get('x-substrat-platform')).toBe(SECRET);
  });

  it('each call is signed afresh: two calls, two nonces', async () => {
    const r = recorder();
    const client = new VerticalClient({ fetch: signed(r.fetch), platformSecret: SECRET });
    await client.listScopeTables(S);
    await client.listScopeTables(S);
    expect(claimsOf(r.sent[0]!).nonce).not.toBe(claimsOf(r.sent[1]!).nonce);
  });

  it("a call the supervisor refuses as 'unavailable' is answered as it is, and the call made again is signed anew", async () => {
    const sent: Request[] = [];
    const refused = (async (input: RequestInfo | URL, init?: RequestInit) => {
      sent.push(new Request(input, init));
      return Response.json({ code: 'unavailable', detail: 'make the call again' }, { status: 503, headers: { 'content-type': 'application/problem+json' } });
    }) as typeof globalThis.fetch;
    const client = new VerticalClient({ fetch: signed(refused), platformSecret: SECRET });
    await expect(client.deleteScope({ tenantId: T, scopeId: S })).rejects.toMatchObject({ status: 503 });
    expect(sent).toHaveLength(1); // nothing resends it on the wire's own: only the entry's fault is
    await expect(client.deleteScope({ tenantId: T, scopeId: S })).rejects.toMatchObject({ status: 503 });
    expect(sent).toHaveLength(2);
    expect(claimsOf(sent[0]!).nonce).not.toBe(claimsOf(sent[1]!).nonce);
  });

  it('counts each call it signs, by deployment', async () => {
    const lines: string[] = [];
    const client = new VerticalClient({ fetch: signed(recorder().fetch, active.privateKey, (l) => lines.push(l)), platformSecret: SECRET });
    await client.listScopeTables(S);
    expect(lines.map((l) => JSON.parse(l) as unknown)).toEqual([{ substrat: 'wire-sign', issuer: 'platform', aud: AUD, v: 2, outcome: 'signed' }]);
  });

  it('a call’s deadline still aborts it: the signed request carries the caller’s signal', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    let reached!: () => void;
    const arrived = new Promise<void>((resolve) => (reached = resolve));
    let aborted = false;
    const fetch = (async (input: RequestInfo | URL) => {
      const request = input as Request;
      reached();
      return new Promise<Response>((_, reject) => {
        request.signal.addEventListener('abort', () => {
          aborted = true;
          reject(new Error('aborted'));
        });
      });
    }) as typeof globalThis.fetch;
    const client = new VerticalClient({ fetch: signed(fetch), platformSecret: SECRET });
    const pending = client.exportScopePage(S, null).catch((e: unknown) => e);
    await arrived;
    await vi.advanceTimersByTimeAsync(PAGE_CALL_DEADLINE_MS);
    const error = await pending;
    expect(error).toBeInstanceOf(ControlPlaneError);
    expect((error as ControlPlaneError).status).toBe(504);
    expect(aborted).toBe(true);
  });
});

/** The streamed route, a metadata header naming `T`/`S` at `size`, and a body stream of one byte. */
const STREAM = WIRE_STREAM_CALLS[0]!;
const streamMeta = (size = 1) => encodeURIComponent(JSON.stringify({ tenantId: T, scopeId: S, size }));
const streamOf = () => new ReadableStream<Uint8Array>({ start: (c) => (c.enqueue(new Uint8Array([1])), c.close()) });

describe('every call a client makes, resolved for a scope', () => {
  const both = { tenantId: T, scopeId: S };
  const lineage = { kind: 'preview', forkedFrom: S };
  const at = '2026-12-11T00:00:00.000Z';
  const each = (args: unknown[], ...names: string[]) => Object.fromEntries(names.map((name) => [name, args]));
  /** Arguments for each method of the client that calls a deployment: enough for it to send its request. */
  const CALLS: Record<string, unknown[]> = {
    ...each([both], 'provisionInstance', 'configureInstance', 'readPreviewConfig', 'serviceAccounts', 'carryServiceAccounts', 'seedWorld', 'personas', 'reconcileInstance', 'seatEnvironment',
      'mintOwnerClaim', 'inviteMember', 'changeMemberRole', 'removeMember', 'transferOwner', 'connectorInvoke', 'connectorOpenAttachment',
      'connectorOpenAttachmentStream', 'connectorGrants', 'roleState', 'checkPreviewClient', 'mintPreviewClient', 'retirePreviewClients',
      'ensureManagedClient', 'pauseManagedClient', 'removeManagedClient', 'ensureStudioClient', 'removeStudioClient', 'ensureMachineClient', 'pauseMachineClient', 'removeMachineClient', 'issuerRewindState', 'checkIssuerRewind', 'takeIssuerPoint', 'startIssuerRewind', 'settleIssuerRewind', 'endIssuerRewind', 'deleteScope', 'erasePerson', 'personLogins',
      'answerPlatformContract', 'sweepOrphanAttachments', 'verticalInvoke', 'verticalRunStatus', 'exportedEvents', 'importState', 'importEvents', 'importCursorMove'),
    ...each([T, S], 'ownerSeat', 'listMembers', 'listRoleSeats', 'listPlatformRequests', 'issuerDeliveryMode', 'listPlatformRequestHistory', 'routeDueDeliveries'),
    ...each([T, S, X, 'x'], 'getPendingPlatformRequest', 'retryPlatformRequest', 'retryExecutorDelivery'),
    ...each([{ scopeId: S }], 'connectorGrant', 'connectorEntityGrant', 'connectorRevoke', 'setLifecycle', 'systemSwitch', 'switchFence', 'systemGrantsStatus',
      'peerGrantsStatus', 'peerSwitch', 'wipeCarriedCopy', 'releaseKeptCopy', 'discardKeptCopy'),
    ...each([S, { table: 't' }], 'listScopeTables', 'readScopeTable', 'readTombstoneTable', 'queryScope', 'listDenials', 'summarizeDenials',
      'listCapabilities', 'exportScope', 'exportScopeStamped', 'estimateScopeCopy', 'loadMarker', 'keptCopy', 'eventCause',
      'eventEffects', 'invocationEvents', 'deadLetters', 'lifecycleFlow', 'operationSeries', 'entityHistory', 'appliedMigrations', 'databaseSize',
      'attachmentSize', 'scopeObjectIds', 'migrationBookmarks', 'facetMoveState', 'requestFacetMove', 'withdrawFacetMove', 'requestFacetRollback', 'withdrawFacetRollback'),
    ...each([S, X], 'redactSubject', 'readSubject', 'discardStagedScope', 'endScopeCapture', 'rewindScope'),
    ...each([S, X, 0, []], 'stageScopePage', 'stageScopeChanges'),
    ...each([S, lineage], 'markCopy', 'clearCopyMark'),
    ...each([{ tenantId: T, home: Y, plugin: 'notes@0', scopeId: S }, {}, {}], 'provisionPlugin', 'pluginState', 'removePlugin', 'deletePluginScope', 'exportPlugin'),
    restorePlugin: [{ tenantId: T, home: Y, plugin: 'notes@0', scopeId: S }, [], S],
    ...each([T, {}, false], 'brokerDeadLetters', 'brokerQueue'),
    moveSeal: [S, { act: 'release', moveId: X }],
    revokeCapability: [{ scopeId: S, capabilityId: X, actor: Y }],
    takeBackRoleSeat: [{ ...both, principal: X, roleKey: 'listener' }],
    revokeEntityGrant: [{ ...both, principalId: X, permission: 'crate:read', entity: { entityType: 'crate', entityId: X }, actor: Y }],
    connectorUploadAttachment: [{ ...both, connectionId: X, filename: 'a.txt', contentType: 'text/plain', body: new Uint8Array([1]) }],
    facetEvents: [S, { groupBy: { kind: 'type' } }],
    listPlatformRequestPage: [T, S, null],
    settlePlatformRequest: [T, S, X, { status: 'done' }],
    moveBrokerQueue: [T, { verb: 'resume', target: {} }],
    signInRecords: ['read', T, S, {}],
    moveBrokerDeadLetter: [T, 'resend', {}],
    snapshotScope: [{ tenantId: T, sourceScopeId: S, newScopeId: Y }],
    restoreScope: [T, S, []],
    exportScopePage: [S, null],
    exportScopeChanges: [S, X, 0],
    exportAttachmentTextPage: [S, null],
    takeAttachmentText: [S, [], { first: true, last: true }],
    undrainedEvents: [S, 5],
    markEventsDrained: [S, [X], at],
    pruneDrainedEvents: [S, at, 5],
    pruneDrainedEventsReporting: [S, at, 5],
    acknowledgeOutboxPruneReport: [S, 7],
    pruneDrainedEventsCompared: [S, at, 5],
    takeOutboxPruneHandOff: [S, { versionId: X, leaseMs: 5 }, at, 5],
    redrainEvents: [S, at],
    rollbackScopeFromFacet: [T, S],
    switchHolds: [],
    sourceReadRedeem: [{ tenantId: T, scopeId: S, proof: `sbsr_${'a'.repeat(43)}`, provider: 'acme.files', connectionId: X, itemId: 'a.pdf' }],
    sourceReadSettle: [{ scopeId: S, readId: X, outcome: 'issued', linkExpiresAt: at, size: 1 }],
    sourceUploadRedeem: [{ tenantId: T, scopeId: S, proof: `sbsu_${'a'.repeat(43)}`, provider: 'acme.files', connectionId: X, sessionId: Y, step: 'status' }],
    sourceUploadSettle: [{ scopeId: S, sessionId: Y, event: { kind: 'ended', outcome: 'aborted' } }],
    staffRead: [{ tenantId: T, scopeId: S, name: 'agent-feedback', query: { since: '2026-12-01' } }],
  };
  /** The methods that send nothing of their own: each is reached through the ones above (`scriptRef` is a getter, #5537). */
  const HELPERS = ['scriptRef', 'seededAnswer', 'serviceAccountsAnswer', 'tablePage', 'assertWithinAttachmentBounds', 'connectorStreamAttachment', 'discardMismatchedUpload',
    'attachmentReadUrl', 'previewClientCall', 'issuerRewindCall', 'provision', 'postRaw', 'routeAnswer', 'parsedAnswer', 'readAnswer', 'internalSize', 'reach', 'refusal',
    'parseInternal', 'crossVerticalCall', 'postInternal', 'getInternal', 'getInternalWithin', 'getInternalResponse', 'facetMoveAnswer', 'owedErasureFields'];

  it('names its tenant and its scope in its envelope, a new method included: one left out of the table is red', async () => {
    const methods = Object.getOwnPropertyNames(VerticalClient.prototype).filter((name) => name !== 'constructor' && !HELPERS.includes(name));
    expect(Object.keys(CALLS).sort()).toEqual(methods.sort());
    for (const name of methods) {
      const r = recorder();
      const fetch = platformSignedFetch({ sign: 'on', key: active.privateKey, log: () => {} }, AUD, r.fetch, { tenantId: T, id: S });
      const attachmentStream = { sha256: (() => ({ update() {}, digest: () => '' })) as never };
      const client = new VerticalClient({ fetch, platformSecret: SECRET, attachmentStream }) as unknown as Record<string, (...args: unknown[]) => Promise<unknown>>;
      // The recorder's `{}` is not every method's answer; what it sent is the subject.
      const failed = await client[name]!(...CALLS[name]!).then(() => '', String);
      expect(r.sent.length, `${name} sent nothing: ${failed}`).toBeGreaterThan(0);
      for (const request of r.sent) {
        const { tenantId: t, scopeId: s } = claimsOf(request);
        expect({ t, s }, `${name}: ${request.method} ${new URL(request.url).pathname}`).toEqual({ t: T, s: S });
      }
    }
  });
});

describe('a streamed call (#2498): signed with a stream marker, its body never read by the signer (RFC §3.6, Q5)', () => {
  /** A sized stream that records whether anything has read it. */
  function sizedStream() {
    let read = false;
    const stream = new ReadableStream<Uint8Array>(
      {
        pull(controller) {
          read = true;
          controller.enqueue(new Uint8Array([1, 2, 3]));
          controller.close();
        },
      },
      { highWaterMark: 0 },
    );
    return { body: { stream, length: 3 }, read: () => read };
  }
  const upload = (body: unknown) =>
    ({ connectionId: '01JZ0000000000000000CNN001', tenantId: T, scopeId: S, entity: { entityType: 'document', entityId: 'd1' }, filename: 'a.pdf', contentType: 'application/pdf', visibility: 'internal', body }) as never;
  /** A deployment that records each call as it was handed over, reading nothing. */
  function deployment(s: ReturnType<typeof sizedStream>) {
    const calls: { input: RequestInfo | URL; init: RequestInit | undefined; readBefore: boolean }[] = [];
    const send = (async (input: RequestInfo | URL, init?: RequestInit) => {
      calls.push({ input, init, readBefore: s.read() });
      return Response.json({ id: '01JZ0000000000000000ATT001' });
    }) as typeof globalThis.fetch;
    return { send, calls };
  }

  it('on: the envelope binds the size and the metadata header, beside the legacy header, and the body object goes as given', async () => {
    const s = sizedStream();
    const d = deployment(s);
    const lines: string[] = [];
    await new VerticalClient({ fetch: signed(d.send, active.privateKey, (l) => lines.push(l)), platformSecret: SECRET }).connectorUploadAttachment(upload(s.body));
    const [{ input, init, readBefore }] = d.calls as [(typeof d.calls)[number]];
    expect(readBefore).toBe(false);
    // Handed over as the client made it, not rebuilt into a request around a read body.
    expect(typeof input).toBe('string');
    expect(String(input)).toMatch(/\/internal\/connector-attachment-stream$/);
    expect(typeof (init!.body as ReadableStream).getReader).toBe('function');
    const headers = new Headers(init!.headers);
    const meta = headers.get(CONNECTOR_ATTACHMENT_META_HEADER)!;
    expect(decodeWireEnvelope(headers.get(WIRE_ENVELOPE_HEADER)!)!.claims).toMatchObject({
      iss: 'platform',
      kind: 'call',
      method: 'POST',
      tenantId: T,
      scopeId: S,
      bodyDigest: `${WIRE_STREAM_MARKER_TAG}:3:${await wireDigest(meta)}`,
    });
    expect(headers.get('x-substrat-platform')).toBe(SECRET);
    expect(lines.map((l) => JSON.parse(l) as unknown)).toEqual([{ substrat: 'wire-sign', issuer: 'platform', aud: AUD, v: 2, outcome: 'signed' }]);
  });

  it('the metadata header binds the size and the scope it names, or nothing', () => {
    expect(streamedCallBinding(streamMeta(3))).toEqual({ length: 3, tenantId: T, scopeId: S });
    for (const bad of [null, '%', '[]', encodeURIComponent(JSON.stringify({ tenantId: T, scopeId: S })), encodeURIComponent(JSON.stringify({ tenantId: T, size: 1 })), encodeURIComponent(JSON.stringify({ tenantId: T, scopeId: S, size: -1 }))]) {
      expect(streamedCallBinding(bad), String(bad)).toBeNull();
    }
  });

  it('off: the client is handed the very fetch it had, so the streamed call reaches it unchanged and nothing is counted', async () => {
    const s = sizedStream();
    const d = deployment(s);
    const lines: string[] = [];
    const fetch = platformSignedFetch({ sign: 'off', key: active.privateKey, log: (l) => lines.push(l) }, AUD, d.send);
    expect(fetch).toBe(d.send);
    await new VerticalClient({ fetch, platformSecret: SECRET }).connectorUploadAttachment(upload(s.body));
    expect(d.calls[0]!.readBefore).toBe(false);
    expect(new Headers(d.calls[0]!.init!.headers).has(WIRE_ENVELOPE_HEADER)).toBe(false);
    expect(lines).toEqual([]);
  });

  it('a Request handed whole with a body is never read, whatever it was built from: to an unlisted route it is refused unsent', async () => {
    const lines: string[] = [];
    const calls: { input: RequestInfo | URL; init: RequestInit | undefined }[] = [];
    const send = (async (input: RequestInfo | URL, init?: RequestInit) => (calls.push({ input, init }), Response.json({}))) as typeof globalThis.fetch;
    const fetch = signed(send, active.privateKey, (l) => lines.push(l));
    const whole = new Request('https://vertical.invalid/internal/x', { method: 'POST', body: '{"a":1}', headers: { 'x-substrat-platform': SECRET } });
    await expect(fetch(whole)).rejects.toBeInstanceOf(PlatformWireVersionRefused);
    expect(whole.bodyUsed).toBe(false);
    // A null `init.body` keeps the Request's own body, as the Request constructor reads it.
    const kept = new Request('https://vertical.invalid/internal/x', { method: 'POST', body: '{"a":1}' });
    await expect(fetch(kept, { body: null })).rejects.toBeInstanceOf(PlatformWireVersionRefused);
    expect(kept.bodyUsed).toBe(false);
    expect(calls).toEqual([]);
    expect(lines.map((l) => JSON.parse(l) as unknown)).toEqual([{ substrat: 'wire-sign-refused', issuer: 'platform', aud: AUD, v: 2, reason: 'stream-unlisted' }, { substrat: 'wire-sign-refused', issuer: 'platform', aud: AUD, v: 2, reason: 'stream-unlisted' }]);
    // Handed whole to the streamed route with its metadata, it is signed with a marker and still not read.
    const toStream = new Request(`https://vertical.invalid${STREAM.path}`, { method: 'POST', body: 'x', headers: { [CONNECTOR_ATTACHMENT_META_HEADER]: streamMeta() } });
    await fetch(toStream);
    expect(toStream.bodyUsed).toBe(false);
    expect(calls.at(-1)!.input).toBe(toStream);
    expect(new Headers(calls.at(-1)!.init!.headers).get(CONNECTOR_ATTACHMENT_META_HEADER)).toBe(streamMeta());
    expect(new Headers(calls.at(-1)!.init!.headers).has(WIRE_ENVELOPE_HEADER)).toBe(true);
    expect(JSON.parse(lines.at(-1)!)).toMatchObject({ outcome: 'signed' });
  });

  it('its twins by call style: a Request with no body, and a Request given a held body in `init`, are signed', async () => {
    const r = recorder();
    const lines: string[] = [];
    const fetch = signed(r.fetch, active.privateKey, (l) => lines.push(l));
    await fetch(new Request('https://vertical.invalid/internal/tables'));
    await fetch(new Request('https://vertical.invalid/internal/x', { method: 'POST', body: 'old' }), { body: '{"a":1}' });
    expect(claimsOf(r.sent[0]!)).toMatchObject({ method: 'GET', bodyDigest: await wireDigest('') });
    expect(claimsOf(r.sent[1]!)).toMatchObject({ method: 'POST', bodyDigest: await wireDigest('{"a":1}') });
    expect(await r.sent[1]!.text()).toBe('{"a":1}');
    expect(lines.map((l) => (JSON.parse(l) as { outcome: string }).outcome)).toEqual(['signed', 'signed']);
  });

  it('its twin: the same attachment given as bytes rides the multipart route, and that call is signed', async () => {
    const r = recorder();
    const lines: string[] = [];
    await new VerticalClient({ fetch: signed(r.fetch, active.privateKey, (l) => lines.push(l)), platformSecret: SECRET }).connectorUploadAttachment(upload(new Uint8Array([1, 2, 3])));
    const sent = r.sent[0]!;
    expect(new URL(sent.url).pathname).toBe('/internal/connector-attachment');
    expect(claimsOf(sent)).toMatchObject({ iss: 'platform', kind: 'call', aud: AUD, bodyDigest: await wireDigest(await sent.clone().arrayBuffer()) });
    expect(lines.map((l) => JSON.parse(l) as unknown)).toEqual([{ substrat: 'wire-sign', issuer: 'platform', aud: AUD, v: 2, outcome: 'signed' }]);
  });
});

describe('version 2 (K-66): the platform row, and never a call without the envelope once the flag is on', () => {
  const v2 = (send: typeof fetch, over: { key?: string } = {}, log?: (line: string) => void, aud = AUD) =>
    platformSignedFetch({ sign: 'on', key: active.privateKey, ...over, ...(log ? { log } : {}) }, aud, send);

  it('signs version 2 naming no caller and the actor `platform`, beside the legacy header', async () => {
    const lines: string[] = [];
    const r = recorder();
    await new VerticalClient({ fetch: v2(r.fetch, {}, (l) => lines.push(l)), platformSecret: SECRET }).listScopeTables(S);
    expect(claimsOf(r.sent[0]!)).toMatchObject({ iss: 'platform', kind: 'call', aud: AUD, callerApp: null, callerScope: null, actor: 'platform' });
    expect(r.sent[0]!.headers.get('x-substrat-platform')).toBe(SECRET);
    expect(JSON.parse(lines[0]!)).toEqual({ substrat: 'wire-sign', issuer: 'platform', aud: AUD, v: 2, outcome: 'signed' });
  });

  it.each([
    ['no key', { key: '' }, 'unset'],
    ['a key that is not base64url', { key: '!!not-a-key!!' }, 'encoding'],
    ['a key that will not import', { key: 'AAAA' }, 'not-pkcs8-v1'],
    ['claims the encoder refuses (an over-long deployment name)', {}, 'claims', 'a'.repeat(256)],
  ])('%s: the call is refused and never sent, and the line says why, never the key', async (_, over, reason, aud = AUD) => {
    const lines: string[] = [];
    const r = recorder();
    const client = new VerticalClient({ fetch: v2(r.fetch, over, (l) => lines.push(l), aud), platformSecret: SECRET });
    await expect(client.listScopeTables(S)).rejects.toThrow();
    expect(r.sent).toEqual([]);
    expect(lines.map((l) => JSON.parse(l) as unknown)).toEqual([
      { substrat: 'wire-sign', issuer: 'platform', aud, v: 2, outcome: 'failed', reason },
      { substrat: 'wire-sign-refused', issuer: 'platform', aud, v: 2, reason },
    ]);
    if (over.key) expect(lines.join('')).not.toContain(over.key);
    // Its twin: a deployment name at the encoder's limit signs.
    if (reason === 'claims') {
      const twin = recorder();
      await new VerticalClient({ fetch: v2(twin.fetch, {}, () => {}, 'a'.repeat(255)), platformSecret: SECRET }).listScopeTables(S);
      expect(claimsOf(twin.sent[0]!).aud).toBe('a'.repeat(255));
    }
  });

  it('a streamed call is signed version 2 with its marker; one it cannot bind, or to an unlisted route, is refused', async () => {
    const calls: RequestInit[] = [];
    const send = (async (_input: RequestInfo | URL, init?: RequestInit) => (calls.push(init!), Response.json({}))) as typeof globalThis.fetch;
    const fetch = v2(send, {}, () => {});
    const headers = { [CONNECTOR_ATTACHMENT_META_HEADER]: streamMeta() };
    await fetch(`https://vertical.invalid${STREAM.path}`, { method: 'POST', headers, body: streamOf(), duplex: 'half' } as RequestInit);
    expect(decodeWireEnvelope(new Headers(calls[0]!.headers).get(WIRE_ENVELOPE_HEADER)!)!.claims).toMatchObject({ actor: 'platform', scopeId: S });
    for (const [url, init] of [
      [`https://vertical.invalid${STREAM.path}`, { method: 'POST', body: streamOf(), duplex: 'half' }],
      ['https://vertical.invalid/internal/another-stream', { method: 'POST', headers, body: streamOf(), duplex: 'half' }],
    ] as const) {
      await expect(fetch(url, init as RequestInit)).rejects.toBeInstanceOf(PlatformWireVersionRefused);
    }
    expect(calls).toHaveLength(1);
  });
});

/**
 * Round trips: the client's own calls into a deployment wrapped by the platform entry's verifier,
 * which judges them with the legacy checks every vertical-host build runs.
 */
describe('the control plane’s envelopes, judged by the entry’s verifier', () => {
  type Env = Record<string, string>;
  const deploymentEnv = (state: string, platformKeys = active.publicKey, aud = AUD): Env => ({
    ROUTER_SECRET: 'router-legacy-value',
    CALL_SECRET: SECRET,
    [WIRE_ROUTER_KEYS_VAR]: routerPair.publicKey,
    [WIRE_PLATFORM_KEYS_VAR]: platformKeys,
    [WIRE_AUDIENCE_VAR]: aud,
    [WIRE_STATE_VAR]: state,
  });

  /** A deployment behind the verifier; its `/internal/*` gate is the legacy one. */
  function deployment(env: Env, nonceCache?: (env: Env, scopeId: string) => { claim: () => boolean | Promise<boolean> }, claimTimeoutMs?: number) {
    const lines: WireVerificationLine[] = [];
    const handed: Request[] = [];
    const gate = withWireGate<Env>(
      {
        fetch: async (request: Request, e: Env) => {
          handed.push(request);
          assertPlatformCall(request.headers, { expectedSecret: e['CALL_SECRET'] });
          return Response.json(request.method === 'GET' ? [] : {});
        },
      } as GatedWorker<Env>,
      {
        routedNode: (headers, e) => readRoutedNode(headers, { expectedSecret: e['ROUTER_SECRET'] }),
        routerSecret: (e) => e['ROUTER_SECRET'],
        platformSecret: (e) => e['CALL_SECRET'],
        log: (line) => lines.push(JSON.parse(line) as WireVerificationLine),
        ...(nonceCache ? { nonceCache } : {}),
        ...(claimTimeoutMs !== undefined ? { claimTimeoutMs } : {}),
      },
    );
    const fetch = (async (input: RequestInfo | URL, init?: RequestInit) => gate.fetch!(new Request(input, init), env, {})) as typeof globalThis.fetch;
    return { fetch, lines, handed };
  }

  describe('K-58 step 7, withheld: a call goes on the envelope alone, never with neither', () => {
    /** A script the withdrawal gave a platform value of its own, in `dual`. */
    const own = () => ({ ...deploymentEnv('dual'), CALL_SECRET: 'own-platform-value' });
    const sentThrough = (fetch: typeof globalThis.fetch) => {
      const sent: Request[] = [];
      const through = (async (input: RequestInfo | URL, init?: RequestInit) => {
        const request = new Request(input, init);
        sent.push(request.clone());
        return fetch(request);
      }) as typeof globalThis.fetch;
      return { through, sent };
    };

    it('withheld: no shared value leaves, the entry admits on the envelope and hands the app its own value', async () => {
      const d = deployment(own(), () => ({ claim: () => true }));
      const { through, sent } = sentThrough(d.fetch);
      const fetch = platformSignedFetch({ sign: 'on', key: active.privateKey, withhold: async () => true }, AUD, through);
      await new VerticalClient({ fetch, platformSecret: SECRET }).listPlatformRequests(T, S);
      expect(sent[0]!.headers.get('x-substrat-platform')).toBeNull();
      expect(sent[0]!.headers.has(WIRE_ENVELOPE_HEADER)).toBe(true);
      expect(d.lines).toEqual([expect.objectContaining({ outcome: 'signed-accepted', legacy: 'absent' })]);
      expect(d.handed[0]!.headers.get('x-substrat-platform')).toBe('own-platform-value');
    });

    it('not withheld: the shared value still goes beside the envelope, as before', async () => {
      const d = deployment(own(), () => ({ claim: () => true }));
      const { through, sent } = sentThrough(d.fetch);
      const fetch = platformSignedFetch({ sign: 'on', key: active.privateKey, withhold: async () => false }, AUD, through);
      await new VerticalClient({ fetch, platformSecret: SECRET }).listPlatformRequests(T, S);
      expect(sent[0]!.headers.get('x-substrat-platform')).toBe(SECRET);
    });

    it('withheld with signing off: refused, and nothing is sent', async () => {
      const send = recorder();
      const lines: string[] = [];
      const fetch = platformSignedFetch({ sign: 'off', key: active.privateKey, withhold: async () => true, log: (l) => lines.push(l) }, AUD, send.fetch);
      await expect(new VerticalClient({ fetch, platformSecret: SECRET }).listPlatformRequests(T, S)).rejects.toThrow();
      expect(send.sent).toEqual([]);
      expect(lines.map((l) => JSON.parse(l) as unknown)).toEqual([{ substrat: 'wire-sign-refused', issuer: 'platform', aud: AUD, v: 2, reason: 'unsigned' }]);
    });
  });

  it('signed-only: the streamed upload is admitted on its envelope alone, its nonce spent in the scope its metadata names', async () => {
    const claimed: string[] = [];
    const d = deployment(deploymentEnv('signed-only'), (_e, scope) => ({ claim: () => (claimed.push(scope), true) }));
    const body = { stream: new ReadableStream<Uint8Array>({ start: (c) => (c.enqueue(new Uint8Array([1, 2, 3])), c.close()) }), length: 3 };
    await new VerticalClient({ fetch: signed(d.fetch), platformSecret: SECRET }).connectorUploadAttachment({
      connectionId: '01JZ0000000000000000CNN001',
      tenantId: T,
      scopeId: S,
      entity: { entityType: 'document', entityId: 'd1' },
      filename: 'a.pdf',
      contentType: 'application/pdf',
      visibility: 'internal',
      body,
    } as never);
    expect(d.lines).toEqual([expect.objectContaining({ state: 'signed-only', outcome: 'signed-accepted', scopeId: S })]);
    expect(claimed).toEqual([S]);
    // The route reads its metadata from the request it is handed: the bound header goes on.
    expect(JSON.parse(decodeURIComponent(d.handed[0]!.headers.get(CONNECTOR_ATTACHMENT_META_HEADER)!))).toMatchObject({ tenantId: T, scopeId: S, size: 3 });
  });

  it('no verifier configured: the envelope is carried and ignored, by a current entry with no key lists, the entry before it, and no entry at all', async () => {
    const seen: Request[] = [];
    const lines: string[] = [];
    // What a vertical runs itself on its internal surface, as every vertical-host build does.
    const vertical = {
      fetch: async (request: Request, e: Env) => {
        seen.push(request);
        assertPlatformCall(request.headers, { expectedSecret: e['CALL_SECRET'] });
        return Response.json({ body: JSON.parse(await request.text()) as unknown });
      },
    };
    const env: Env = { ROUTER_SECRET: 'router-legacy-value', CALL_SECRET: SECRET };
    const stamped = withInvocationLog<Env>(vertical as never, { routerSecret: (e) => e['ROUTER_SECRET'] });
    const current = withWireGate<Env>(stamped as GatedWorker<Env>, {
      routedNode: (headers, e) => readRoutedNode(headers, { expectedSecret: e['ROUTER_SECRET'] }),
      routerSecret: (e) => e['ROUTER_SECRET'],
      platformSecret: (e) => e['CALL_SECRET'],
      log: (line) => lines.push(line),
    });
    for (const deployed of [current, stamped as GatedWorker<Env>, vertical as GatedWorker<Env>]) {
      seen.length = 0;
      const fetch = (async (input: RequestInfo | URL, init?: RequestInit) => deployed.fetch!(new Request(input, init), env, {})) as typeof globalThis.fetch;
      const ack = await new VerticalClient({ fetch: signed(fetch), platformSecret: SECRET }).provisionInstance({
        tenantId: T,
        scopeId: S,
        owner: principalId.parse('01JZ0000000000000000PRNCP1'),
        slug: 'acme',
        name: 'Acme',
      } as never);
      expect(ack).toMatchObject({ tenantId: T, scopeId: S });
      // Carried beside the legacy header, with the body whole; nothing else about the call changed.
      expect(seen[0]!.headers.has(WIRE_ENVELOPE_HEADER)).toBe(true);
      expect(seen[0]!.headers.get('x-substrat-platform')).toBe(SECRET);
    }
    // Ignored: with no key lists the current entry judges nothing and writes no wire line.
    expect(lines).toEqual([]);
  });

  it('dual: a read is counted signed-accepted with its legacy credential valid; unsigned, legacy-accepted', async () => {
    const d = deployment(deploymentEnv('dual'));
    await new VerticalClient({ fetch: signed(d.fetch), platformSecret: SECRET }).listScopeTables(S);
    expect(d.lines).toEqual([expect.objectContaining({ state: 'dual', issuer: 'platform', kind: 'call', outcome: 'signed-accepted', reason: null, legacy: 'valid' })]);
    const twin = deployment(deploymentEnv('dual'));
    await new VerticalClient({ fetch: twin.fetch, platformSecret: SECRET }).listScopeTables(S);
    expect(twin.lines).toEqual([expect.objectContaining({ outcome: 'legacy-accepted', reason: 'missing' })]);
  });

  it('dual: a call that changes state spends its nonce in the scope it names', async () => {
    const claimed: string[] = [];
    const d = deployment(deploymentEnv('dual'), (_e, scope) => ({ claim: () => (claimed.push(scope), true) }));
    await new VerticalClient({ fetch: signed(d.fetch), platformSecret: SECRET }).provisionInstance({
      tenantId: T,
      scopeId: S,
      owner: principalId.parse('01JZ0000000000000000PRNCP1'),
      slug: 'acme',
      name: 'Acme',
    } as never);
    expect(d.lines).toEqual([expect.objectContaining({ outcome: 'signed-accepted', legacy: 'valid', tenantId: T, scopeId: S })]);
    expect(claimed).toEqual([S]);
    // Its twin: on a version with no store (one built before follow-on 5) the same call is the
    // counted fault, and in dual it is still served on its legacy credential.
    const noStore = deployment(deploymentEnv('dual'));
    const ack = await new VerticalClient({ fetch: signed(noStore.fetch), platformSecret: SECRET }).provisionInstance({
      tenantId: T,
      scopeId: S,
      owner: principalId.parse('01JZ0000000000000000PRNCP1'),
      slug: 'acme',
      name: 'Acme',
    } as never);
    expect(ack).toMatchObject({ tenantId: T, scopeId: S });
    expect(noStore.lines).toEqual([expect.objectContaining({ outcome: 'fault', fault: 'no-nonce-store', legacy: 'valid' })]);
  });

  describe('the routes that ask for the platform’s verified caller, behind the entry, with the signed platform switch on', () => {
    type Calls = string[];
    function door(state: 'dual' | 'signed-only') {
      const calls: Calls = [];
      const registration = (s: string) => ({ scopeId: s, requestedAt: '2026-12-16T00:00:00.000Z', attempts: 0 });
      const host = {
        requestFacetMoveLocal: async (s: string) => (calls.push(`request ${s}`), { registered: registration(s) }),
        facetMoveStateLocal: async (s: string) => (calls.push(`state ${s}`), { class: 'object', registration: null }),
        withdrawFacetMoveLocal: async (s: string) => (calls.push(`withdraw ${s}`), { withdrawn: true, class: 'object' }),
        rollbackScopeFromFacetLocal: async (s: string) => (calls.push(`rollback ${s}`), { class: 'object', attempt: 1, pages: 3, batches: 1 }),
        requestFacetRollbackLocal: async (s: string) => (calls.push(`request rollback ${s}`), { registered: registration(s) }),
        withdrawFacetRollbackLocal: async (s: string) => (calls.push(`withdraw rollback ${s}`), { withdrawn: true }),
        importEventsLocal: async (_t: string, s: string) => (calls.push(`import ${s}`), { delivered: 0, deadLettered: 0, duplicates: 0, withheld: 0, cursor: null, stale: false, paused: null }),
      } as unknown as VerticalScopeHost;
      const app = new Hono<{ Bindings: Env }>();
      mountPlatformSurface<Env>(app, { platformSecret: (e) => e['CALL_SECRET'], hostFor: () => host, roles: [], ownerRoleKey: 'admin' });
      const env = { ...deploymentEnv(state), SUBSTRAT_SUPERVISOR_SIGNED_PLATFORM: 'on' };
      const gate = withWireGate<Env>({ fetch: (request: Request, e: Env) => app.fetch(request, e) } as GatedWorker<Env>, {
        routedNode: (headers, e) => readRoutedNode(headers, { expectedSecret: e['ROUTER_SECRET'] }),
        routerSecret: (e) => e['ROUTER_SECRET'],
        platformSecret: (e) => e['CALL_SECRET'],
        log: () => undefined,
        nonceCache: () => ({ claim: () => true }),
      });
      const fetch = (async (input: RequestInfo | URL, init?: RequestInit) => gate.fetch!(new Request(input, init), env, {})) as typeof globalThis.fetch;
      return { fetch, calls };
    }
    const batch = { source: { vertical: 'peer-a', scopeId: S }, after: null, next: ulidFloor(1), events: [], withheld: [] };
    const wave = async (c: VerticalClient) => {
      await c.facetMoveState(S);
      await c.requestFacetMove(S);
      await c.withdrawFacetMove(S);
      await c.requestFacetMove(S);
      await c.rollbackScopeFromFacet(T, S);
      await c.requestFacetRollback(S);
      await c.withdrawFacetRollback(S);
      await c.importEvents({ tenantId: T, scopeId: S, batch } as never);
    };

    it.each(['dual', 'signed-only'] as const)('%s: a move wave, a withdrawal, a rollback and an import, signed by the control plane’s own client, are served', async (state) => {
      const d = door(state);
      const client = new VerticalClient({ fetch: platformSignedFetch({ sign: 'on', key: active.privateKey }, AUD, d.fetch, { tenantId: T, id: S }), platformSecret: SECRET });
      await wave(client);
      expect(d.calls).toEqual([`state ${S}`, `request ${S}`, `withdraw ${S}`, `request ${S}`, `rollback ${S}`, `request rollback ${S}`, `withdraw rollback ${S}`, `import ${S}`]);
    });

    it('a call that carries the shared value alone is refused at each of them, and reaches no host', async () => {
      const d = door('dual');
      const client = new VerticalClient({ fetch: d.fetch, platformSecret: SECRET });
      for (const call of [
        () => client.facetMoveState(S),
        () => client.requestFacetMove(S),
        () => client.withdrawFacetMove(S),
        () => client.rollbackScopeFromFacet(T, S),
        () => client.requestFacetRollback(S),
        () => client.withdrawFacetRollback(S),
        () => client.importEvents({ tenantId: T, scopeId: S, batch } as never),
      ]) {
        expect(await call().then(() => 200, (e: unknown) => (e as ControlPlaneError).status), String(call)).toBe(403);
      }
      expect(d.calls).toEqual([]);
    });
  });

  it('a route held to the platform’s verified caller answers a nonce store that fails as the store’s fault, resent once; any other route in dual is served as today', async () => {
    const owner = principalId.parse('01JZ0000000000000000PRNCP1');
    const provision = (c: VerticalClient) => c.provisionInstance({ tenantId: T, scopeId: S, owner, slug: 'acme', name: 'Acme' } as never);
    const remove = (c: VerticalClient) => c.deleteScope({ tenantId: T, scopeId: S });
    const down = () => {
      throw new Error('no such table');
    };
    const run = async (switchOn: boolean, call: (c: VerticalClient) => Promise<unknown>, claims: (() => boolean)[]) => {
      const d = deployment({ ...deploymentEnv('dual'), ...(switchOn ? { SUBSTRAT_SUPERVISOR_SIGNED_PLATFORM: 'on' } : {}) }, () => ({ claim: () => claims.shift()!() }), 20);
      const client = new VerticalClient({ fetch: signed(d.fetch, active.privateKey), platformSecret: SECRET });
      const status = await call(client).then(() => 200, (e: unknown) => (e as ControlPlaneError).status);
      return { status, handed: d.handed.length, outcomes: d.lines.map((l) => l.fault ?? l.outcome) };
    };
    // On a held route: one failure is resent and served once, with its caller recorded; a store that stays down is a 503.
    expect(await run(true, provision, [down, () => true])).toEqual({ status: 200, handed: 1, outcomes: ['nonce-store', 'signed-accepted'] });
    expect(await run(true, provision, [down, down])).toEqual({ status: 503, handed: 0, outcomes: ['nonce-store', 'nonce-store'] });
    // No store at all, and a call that names no scope: neither can spend a nonce, so each is the version's fault, answered 503
    // on a held route (never served unrecorded to meet the final 403), and still served as before off the list or with the switch off.
    const noStore = async (switchOn: boolean, call: (c: VerticalClient) => Promise<unknown>) => {
      const d = deployment({ ...deploymentEnv('dual'), ...(switchOn ? { SUBSTRAT_SUPERVISOR_SIGNED_PLATFORM: 'on' } : {}) });
      const status = await call(new VerticalClient({ fetch: signed(d.fetch, active.privateKey), platformSecret: SECRET })).then(() => 200, (e: unknown) => (e as ControlPlaneError).status);
      return { status, handed: d.handed.length, faults: d.lines.map((l) => l.fault) };
    };
    expect(await noStore(true, provision)).toEqual({ status: 503, handed: 0, faults: ['no-nonce-store', 'no-nonce-store'] });
    expect(await noStore(false, provision)).toEqual({ status: 200, handed: 1, faults: ['no-nonce-store'] });
    const queue = (c: VerticalClient) => c.brokerQueue(T, {} as never, false);
    const unscoped = async (switchOn: boolean) => {
      const d = deployment({ ...deploymentEnv('dual'), ...(switchOn ? { SUBSTRAT_SUPERVISOR_SIGNED_PLATFORM: 'on' } : {}) }, () => ({ claim: () => true }));
      const status = await queue(new VerticalClient({ fetch: signed(d.fetch, active.privateKey), platformSecret: SECRET })).then(() => 200, (e: unknown) => (e as ControlPlaneError).status);
      return { status, handed: d.handed.length, faults: d.lines.map((l) => l.fault) };
    };
    expect(await unscoped(true)).toEqual({ status: 503, handed: 0, faults: ['unscoped', 'unscoped'] });
    expect(await unscoped(false)).toEqual({ status: 200, handed: 1, faults: ['unscoped'] });
    // Not held: the switch off, or a route that asks for no caller, is served on its legacy credential as before.
    expect(await run(false, provision, [down, down])).toEqual({ status: 200, handed: 1, outcomes: ['nonce-store'] });
    expect(await run(true, remove, [down, down])).toEqual({ status: 200, handed: 1, outcomes: ['nonce-store'] });
  });

  it.each([
    ['a connection grant, which names only its scope', (c: VerticalClient) => c.connectorGrant({ connectionId: X as never, scopeId: S, permission: 'a:b' as never })],
    ['a connection grant on one entity, which names only its scope', (c: VerticalClient) => c.connectorEntityGrant({ connectionId: X as never, scopeId: S, permission: 'a:b' as never, entity: { entityType: 'box', entityId: 'b1' } })],
    ['a copy’s stage, which names only its scope', (c: VerticalClient) => c.stageScopePage(S, 'stage-1', 0, [])],
    ['a snapshot, which names its source and its copy', (c: VerticalClient) => c.snapshotScope({ tenantId: T, sourceScopeId: S, newScopeId: Y as never })],
    ['a broker’s queue, which names only its tenant', (c: VerticalClient) => c.brokerQueue(T, {} as never, false)],
  ])('%s: admitted on its envelope alone, its nonce spent in the scope its client is resolved for', async (_, call) => {
    const claimed: string[] = [];
    const d = deployment(deploymentEnv('dual'), (_e, scope) => ({ claim: () => (claimed.push(scope), true) }));
    const send = platformSignedFetch({ sign: 'on', key: active.privateKey }, AUD, d.fetch, { tenantId: T, id: S });
    await call(new VerticalClient({ fetch: send, platformSecret: 'withdrawn' }));
    expect(d.lines).toEqual([expect.objectContaining({ outcome: 'signed-accepted', legacy: 'invalid', tenantId: T, scopeId: S })]);
    expect(claimed).toEqual([S]);
    // Its twin: a client resolved for no scope leaves the call with nowhere to spend its nonce.
    const twin = deployment(deploymentEnv('dual'), () => ({ claim: () => true }));
    await call(new VerticalClient({ fetch: signed(twin.fetch), platformSecret: 'withdrawn' })).catch(() => undefined);
    expect(twin.lines).toEqual([expect.objectContaining({ outcome: 'fault', fault: 'unscoped', legacy: 'invalid' })]);
  });

  it('a nonce store that throws once, or a cold object’s that is past its limit once, costs one resend and the vertical runs once; one that keeps failing is asked twice and answered 503', async () => {
    const reap = async (claims: (() => boolean | Promise<boolean>)[]) => {
      const nonces: string[] = [];
      const signs: unknown[] = [];
      const d = deployment(deploymentEnv('signed-only'), () => ({ claim: () => claims.shift()!() }), 20);
      const send = (async (input: RequestInfo | URL) => (nonces.push(claimsOf(input as Request).nonce), d.fetch(input))) as typeof globalThis.fetch;
      const client = new VerticalClient({ fetch: signed(send, active.privateKey, (l) => signs.push(JSON.parse(l))), platformSecret: SECRET });
      const status = await client.deleteScope({ tenantId: T, scopeId: S }).then(() => 200, (e: unknown) => (e as ControlPlaneError).status);
      return { status, handed: d.handed.length, outcomes: d.lines.map((l) => l.fault ?? l.outcome), nonces: new Set(nonces).size, resent: signs.map((l) => (l as { resent?: true }).resent ?? false) };
    };
    const down = () => {
      throw new Error('no such table');
    };
    const cold = () => new Promise<boolean>(() => {});
    const servedOnce = { status: 200, handed: 1, outcomes: ['nonce-store', 'signed-accepted'], nonces: 2, resent: [false, true] };
    expect(await reap([down, () => true])).toEqual(servedOnce);
    expect(await reap([cold, () => true])).toEqual(servedOnce);
    expect(await reap([down, down])).toEqual({ status: 503, handed: 0, outcomes: ['nonce-store', 'nonce-store'], nonces: 2, resent: [false, true] });
  });

  describe('a script just made, whose scope object cannot be reached yet', () => {
    const MADE = Date.parse('2026-12-18T12:00:00.000Z');
    const NEW_AUD = `acme-widgets-${ulidFloor(MADE).toLowerCase()}`;
    /** A clock nobody waits for: a wait moves it, and is recorded. */
    const clockAt = (start: number) => {
      const waits: number[] = [];
      let at = start;
      return { waits, now: () => at, advance: (ms: number) => void (at += ms), sleep: async (ms: number) => (waits.push(ms), void (at += ms)) };
    };
    /** A deployment whose nonce store cannot be reached until `reachableAt`, and a client at `aud` that waits on `clock`. */
    const fresh = (clock: ReturnType<typeof clockAt>, reachableAt: number, aud = NEW_AUD, env = deploymentEnv('signed-only', active.publicKey, aud)) => {
      const d = deployment(env, () => ({
        claim: () => {
          if (clock.now() < reachableAt) throw new Error('not reachable');
          return true;
        },
      }));
      let sends = 0;
      const send = ((input: RequestInfo | URL, init?: RequestInit) => (sends++, d.fetch(input, init))) as typeof globalThis.fetch;
      const fetch = platformSignedFetch({ sign: 'on', key: active.privateKey, log: () => {}, resend: { now: clock.now, sleep: clock.sleep } }, aud, send);
      const reap = () => new VerticalClient({ fetch, platformSecret: SECRET }).deleteScope({ tenantId: T, scopeId: S }).then(() => 200, (e: unknown) => (e as ControlPlaneError).status);
      return { reap, d, sends: () => sends };
    };

    it('is asked again until its store is reached, and runs the writing call once', async () => {
      const clock = clockAt(MADE + 11_000);
      const f = fresh(clock, MADE + 25_000);
      expect(await f.reap()).toBe(200);
      expect(clock.waits).toEqual([750, 2_500, 5_000, 10_000]);
      expect(f.d.handed).toHaveLength(1);
      expect(f.d.lines.map((l) => l.outcome)).toEqual(['fault', 'fault', 'fault', 'fault', 'fault', 'signed-accepted']);
    });

    it('one that never answers: callers that try the whole call again share the one end, a minute after it was made', async () => {
      const clock = clockAt(MADE + 11_000);
      const f = fresh(clock, Number.POSITIVE_INFINITY);
      for (let attempt = 0; attempt < 9; attempt++) expect(await f.reap()).toBe(503);
      expect(clock.now()).toBeLessThanOrEqual(MADE + FRESH_SCRIPT_MS);
      expect(clock.waits.slice(0, 5)).toEqual(FAULT_RESEND_DELAYS_MS);
      const sends = f.sends();
      const waited = clock.waits.length;
      clock.advance(FRESH_SCRIPT_MS);
      expect(await f.reap()).toBe(503);
      expect([f.sends() - sends, clock.waits.length - waited]).toEqual([2, 0]);
      expect(f.d.handed).toEqual([]);
    });

    it('a stable script, and a version script made earlier, are asked twice at once and never waited for', async () => {
      for (const [aud, at] of [[AUD, MADE], [NEW_AUD, MADE + FRESH_SCRIPT_MS]] as const) {
        const clock = clockAt(at);
        const f = fresh(clock, Number.POSITIVE_INFINITY, aud);
        expect(await f.reap()).toBe(503);
        expect([f.sends(), clock.waits]).toEqual([2, []]);
      }
    });

    it('a signature the script refuses, and a 503 of the vertical’s own, are sent once', async () => {
      const clock = clockAt(MADE);
      const refused = fresh(clock, 0, NEW_AUD, deploymentEnv('signed-only', standby.publicKey, NEW_AUD));
      expect(await refused.reap()).toBe(401);
      expect([refused.sends(), refused.d.handed, refused.d.lines.map((l) => l.outcome)]).toEqual([1, [], ['refused']]);
      let calls = 0;
      const busy = (async () => (calls++, Response.json({ detail: 'busy' }, { status: 503, headers: { 'content-type': 'application/problem+json' } }))) as unknown as typeof globalThis.fetch;
      const fetch = platformSignedFetch({ sign: 'on', key: active.privateKey, log: () => {}, resend: { now: clock.now, sleep: clock.sleep } }, NEW_AUD, busy);
      await expect(new VerticalClient({ fetch, platformSecret: SECRET }).deleteScope({ tenantId: T, scopeId: S })).rejects.toMatchObject({ status: 503 });
      expect([calls, clock.waits]).toEqual([1, []]);
    });

    it.each([
      ['the caller’s clock is 20 s behind the one that minted the id: the end comes 20 s later', -20_000, 11_000, FRESH_SCRIPT_MS + 20_000],
      ['the caller’s clock is 20 s ahead: the end comes 20 s sooner', 20_000, 11_000, FRESH_SCRIPT_MS - 20_000],
      ['the upload ended 34 s after the id: what is left of the minute', 0, 34_000, FRESH_SCRIPT_MS],
      ['the upload ended past the minute: the one resend, as to an older script', 0, FRESH_SCRIPT_MS + 1, FRESH_SCRIPT_MS + 1],
    ])('%s', async (_, skew, firstCallAt, end) => {
      const clock = clockAt(MADE + firstCallAt + skew);
      const f = fresh(clock, Number.POSITIVE_INFINITY);
      for (let attempt = 0; attempt < 9; attempt++) expect(await f.reap()).toBe(503);
      const endedAt = clock.now() - skew - MADE;
      expect(endedAt).toBeLessThanOrEqual(end);
      // Less than the shortest wait is left unused, so the end is the one named and not some earlier one.
      expect(endedAt).toBeGreaterThan(end - FAULT_RESEND_DELAYS_MS[0]!);
      if (firstCallAt > FRESH_SCRIPT_MS) expect(clock.waits).toEqual([]);
    });

    it('a call past its deadline stops waiting and is not sent again', async () => {
      const aborter = new AbortController();
      let sends = 0;
      const faulting = (async () => {
        if (++sends === 2) setTimeout(() => aborter.abort(new Error('past its deadline')), 0);
        return new Response(WIRE_FAULT_BODY, { status: 503, headers: { 'content-type': 'application/problem+json' } });
      }) as unknown as typeof globalThis.fetch;
      const fetch = platformSignedFetch({ sign: 'on', key: active.privateKey, log: () => {}, resend: { now: () => MADE } }, NEW_AUD, faulting);
      await expect(fetch('https://vertical.invalid/internal/x', { method: 'POST', body: '{}', signal: aborter.signal })).rejects.toThrow('past its deadline');
      expect(sends).toBe(2);
    });

    it('reads when a script was made off the names the deploys mint, and nothing off any other', () => {
      const id = ulidFloor(MADE);
      expect(freshScriptUntil(deploymentRefFor('acme', id))).toBe(MADE + FRESH_SCRIPT_MS);
      expect(freshScriptUntil(environmentServingRefFor('acme', id))).toBe(MADE + FRESH_SCRIPT_MS);
      for (const name of [stableDeploymentRefFor('acme'), 'acme', id, `acme-${'z'.repeat(26)}`]) expect(freshScriptUntil(name)).toBeNull();
    });

    it('waits inside every limit it runs under', () => {
      const ladder = FAULT_RESEND_DELAYS_MS.reduce((a, b) => a + b, 0);
      expect(ladder).toBe(28_250);
      // A held sign-in delivery and a page call are aborted at their deadlines; the ladder ends before either.
      expect(ladder).toBeLessThan(Math.min(SIGN_IN_DELIVERY_DEADLINE_MS, PAGE_CALL_DEADLINE_MS, AUDITED_CALL_DEADLINE_MS));
      // A create, and a scheduled pass, have fifteen minutes.
      expect(FRESH_SCRIPT_MS).toBeLessThan(15 * 60_000);
    });
  });

  it('a 503 of the vertical’s own is its answer, never resent', async () => {
    let calls = 0;
    const send = (async () => (calls++, Response.json({ detail: 'busy' }, { status: 503, headers: { 'content-type': 'application/problem+json' } }))) as unknown as typeof globalThis.fetch;
    await expect(new VerticalClient({ fetch: signed(send), platformSecret: SECRET }).deleteScope({ tenantId: T, scopeId: S })).rejects.toMatchObject({ status: 503 });
    expect(calls).toBe(1);
  });

  it('signed-only: a signed read is served on its envelope alone; unsigned, it is refused and never reaches the vertical', async () => {
    const d = deployment(deploymentEnv('signed-only'));
    await new VerticalClient({ fetch: signed(d.fetch), platformSecret: SECRET }).listScopeTables(S);
    expect(d.handed).toHaveLength(1);
    expect(d.lines).toEqual([expect.objectContaining({ state: 'signed-only', outcome: 'signed-accepted' })]);
    const twin = deployment(deploymentEnv('signed-only'));
    await expect(new VerticalClient({ fetch: twin.fetch, platformSecret: SECRET }).listScopeTables(S)).rejects.toThrow();
    expect(twin.handed).toEqual([]);
  });

  it('signed-only serves a call on its envelope alone and hands the vertical the actor `platform`', async () => {
    const d = deployment(deploymentEnv('signed-only'));
    await new VerticalClient({ fetch: signed(d.fetch, active.privateKey, () => {}), platformSecret: SECRET }).listScopeTables(S);
    expect(d.lines).toEqual([expect.objectContaining({ state: 'signed-only', outcome: 'signed-accepted', envelope: 2 })]);
    expect(wireVerifiedCallerOf(d.handed[0]!)).toEqual({ iss: 'platform', callerApp: null, callerScope: null, actor: 'platform' });
  });

  it('a deployment named otherwise refuses the envelope as another audience’s', async () => {
    const d = deployment(deploymentEnv('dual', active.publicKey, 'another-script'));
    await new VerticalClient({ fetch: signed(d.fetch), platformSecret: SECRET }).listScopeTables(S);
    expect(d.lines).toEqual([expect.objectContaining({ outcome: 'legacy-accepted', reason: 'audience' })]);
  });

  it('rotation: a deployment listing the active and the standby key accepts the control plane signing with either', async () => {
    const both = `${active.publicKey},${standby.publicKey}`;
    for (const key of [active.privateKey, standby.privateKey]) {
      const d = deployment(deploymentEnv('signed-only', both));
      await new VerticalClient({ fetch: signed(d.fetch, key, () => {}), platformSecret: SECRET }).listScopeTables(S);
      expect(d.lines).toEqual([expect.objectContaining({ outcome: 'signed-accepted' })]);
    }
    // Its twin: a deployment the standby key never reached refuses a signer switched to it.
    const stale = deployment(deploymentEnv('dual', active.publicKey));
    await new VerticalClient({ fetch: signed(stale.fetch, standby.privateKey, () => {}), platformSecret: SECRET }).listScopeTables(S);
    expect(stale.lines).toEqual([expect.objectContaining({ outcome: 'legacy-accepted', reason: 'kid' })]);
  });

  it('a router key cannot sign as the platform: the same envelope signed with the router’s list is refused', async () => {
    // The deployment lists the active key as the ROUTER's: a platform envelope signed with it names
    // a kid the platform list does not hold.
    const d = deployment({ ...deploymentEnv('dual', standby.publicKey), [WIRE_ROUTER_KEYS_VAR]: active.publicKey });
    await new VerticalClient({ fetch: signed(d.fetch), platformSecret: SECRET }).listScopeTables(S as ScopeId);
    expect(d.lines).toEqual([expect.objectContaining({ outcome: 'legacy-accepted', reason: 'kid' })]);
  });

  /**
   * #4732: a queued call that starts a process works on a signed-only deployment. The control plane's
   * own client signs the mark into the call's target, the entry hands it on as proven, and the door
   * the vertical mounts reads it. A mark sent as a header alone grants nothing.
   */
  describe('a queued peer call that starts a process, signed-only (#4732)', () => {
    const run = { id: '01JZ0000000000000000RUN001', job: 'proc/rename', status: 'running' as const, startedAt: '2026-12-12T10:00:00.000Z', endedAt: null };
    const caller = { vertical: 'acme/board-room', scope: scopeId.parse('01JZ0000000000000000SCP009') };
    function door() {
      const options: unknown[] = [];
      const proofs: unknown[] = [];
      const host = {
        verticalInvokeLocal: async (...args: unknown[]) => {
          proofs.push(args[6]);
          const opts = args[5] as { queued?: true; onProcessStarted?: (r: { job: string; runId: string }) => void } | undefined;
          options.push(opts);
          if (opts?.queued) opts.onProcessStarted?.({ job: run.job, runId: run.id });
          return { renamed: true };
        },
        verticalRunStatusLocal: async () => run,
      } as unknown as VerticalScopeHost;
      const app = new Hono<{ Bindings: Env }>();
      mountPlatformSurface<Env>(app, { platformSecret: (e) => e['CALL_SECRET'], hostFor: () => host, roles: [], ownerRoleKey: 'admin' });
      const env = { ...deploymentEnv('signed-only'), [SUPERVISOR_SIGNED_PEER_VAR]: 'on' };
      const lines: WireVerificationLine[] = [];
      const gate = withWireGate<Env>({ fetch: (request: Request, e: Env) => app.fetch(request, e) } as GatedWorker<Env>, {
        routedNode: (headers, e) => readRoutedNode(headers, { expectedSecret: e['ROUTER_SECRET'] }),
        routerSecret: (e) => e['ROUTER_SECRET'],
        platformSecret: (e) => e['CALL_SECRET'],
        log: (line) => lines.push(JSON.parse(line) as WireVerificationLine),
        nonceCache: () => ({ claim: () => true }),
      });
      const fetch = (async (input: RequestInfo | URL, init?: RequestInit) => gate.fetch!(new Request(input, init), env, {})) as typeof globalThis.fetch;
      return { fetch, options, proofs, lines };
    }

    it.each(['1', '2'] as const)('version %s: the process starts and the client is told its run', async (version) => {
      const d = door();
      const told: unknown[] = [];
      const client = new VerticalClient({ fetch: platformSignedFetch({ sign: 'on', key: active.privateKey, version }, AUD, d.fetch), platformSecret: SECRET });
      const result = await client.verticalInvoke({ caller, tenantId: T, scopeId: S, operation: 'proc/rename', onProcess: (r) => told.push(r) });
      expect(result).toEqual({ renamed: true });
      expect(d.lines).toEqual([expect.objectContaining({ state: 'signed-only', outcome: 'signed-accepted' })]);
      expect(d.options.at(-1)).toMatchObject({ queued: true });
      expect(told).toEqual([run]);
    });

    it('the door hands a scope supervisor the very call it admits: signed for the queued target, the tenant and the scope, over the exact body (#3466)', async () => {
      const d = door();
      const client = new VerticalClient({ fetch: signed(d.fetch), platformSecret: SECRET });
      await client.verticalInvoke({ caller, tenantId: T, scopeId: S, operation: 'proc/rename', idempotencyKey: 'intent-1' });
      const proof = d.proofs.at(-1) as SignedRelayProof;
      // What `admitSignedPeer` (adapter-cloudflare) asks the same verifier for.
      const now = Math.floor(Date.now() / 1000);
      const verdict = await verifyWireEnvelope({
        headers: new Headers({ [WIRE_ENVELOPE_HEADER]: proof.envelope, [WIRE_SIGNATURE_HEADER]: proof.signature }),
        keys: await wireVerificationKeys({ platform: active.publicKey }),
        expected: { iss: 'platform', kind: 'call', aud: AUD, method: 'POST', target: QUEUED_PEER_CALL_TARGET, body: proof.body, tenantId: T, scopeId: S, replay: { claim: () => true } },
        nowSeconds: now,
        clockSeconds: () => now,
      });
      expect(verdict).toMatchObject({ ok: true, claims: { iss: 'platform', actor: 'platform', vertical: null, callerApp: null } });
      expect(JSON.parse(proof.body)).toEqual({ caller, tenantId: T, scopeId: S, operation: 'proc/rename', idempotencyKey: 'intent-1' });
    });

    it('the mark sent as a header alone, beside a valid envelope, is stripped: no queued option, no process', async () => {
      const d = door();
      const res = await signed(d.fetch)('https://vertical.invalid/internal/vertical-invoke', {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-substrat-platform': SECRET, [PEER_CALL_QUEUED_HEADER]: PEER_CALL_QUEUED },
        body: JSON.stringify({ caller, tenantId: T, scopeId: S, operation: 'proc/rename' }),
      });
      expect(res.status).toBe(200);
      expect(await res.json()).toEqual({ result: { renamed: true } });
      expect(d.lines).toEqual([expect.objectContaining({ outcome: 'signed-accepted' })]);
      expect(d.options.at(-1)).not.toHaveProperty('queued');
    });
  });
});

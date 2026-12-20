import { createControlPlaneApi } from './setup/build-fixtures.js';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { SqliteScopeHost } from '@substrat-run/adapter-sqlite';
import { OUTSIDE_CONNECTOR_MANIFEST_MODULE, OUTSIDE_CONNECTOR_RESPONSE_MAX_BYTES, platformActorId } from '@substrat-run/contracts';
import { ulid, type HostAdmin } from '@substrat-run/kernel';
import {
  DEV_ACTOR_HEADER,
  OUTSIDE_CONNECTOR_NOT_APPROVED_REASON,
  OUTSIDE_CONNECTOR_ROLE_NOT_DECLARED_REASON,
  UNSAFE_devPlatformActorAuth,
  callOutsideConnector,
  type OutsideConnectorRelease,
  type OutsideConnectorTransport,
} from '../src/index.js';

/**
 * #2614 (outside-connectors.md §1, §5): the connector worker protocol, held by a fixture release
 * (`fixtures/outside-connector/`) uploaded and approved through the real routes, then called through
 * `callOutsideConnector`. The transport runs the release's ADMITTED bytes, written out and imported,
 * so what answers is what was approved. Where a release runs in a deployment is the RFC's Q1, and
 * the transport is the whole of that choice.
 */
const FIXTURE = join(dirname(fileURLToPath(import.meta.url)), 'fixtures', 'outside-connector');
const PROVIDER = 'fixturebox';
const fixtureModule = (name: string, over?: (text: string) => string) => {
  const text = readFileSync(join(FIXTURE, name), 'utf8');
  return { name, contentBase64: btoa(over ? over(text) : text) };
};
const fixtureUpload = (manifest?: (m: Record<string, unknown>) => Record<string, unknown>) => ({
  modules: [
    fixtureModule('worker.js'),
    fixtureModule(OUTSIDE_CONNECTOR_MANIFEST_MODULE, manifest ? (t) => JSON.stringify(manifest(JSON.parse(t) as Record<string, unknown>)) : undefined),
  ],
});
const review = {
  reason: 'reviewed the fixture bundle',
  sourceReferences: [{ repository: 'https://example.test/acme/fixturebox-connector', commit: 'b'.repeat(40) }],
  isolationReview: {
    egressLimitedToDeclaredHosts: { met: true, evidence: 'it reaches no network' },
    credentialBehindRelay: { met: true, evidence: 'it is handed no credential' },
    resourceLimitsEnforced: { met: true, evidence: 'the test runs it in its own process' },
  },
};

describe('the connector worker protocol, held by a fixture outside release (#2614)', () => {
  let dir: string;
  let host: SqliteScopeHost;
  let app: ReturnType<typeof createControlPlaneApi>;
  const stored = new Map<string, Uint8Array>();
  const bytes = { get: async (k: string) => stored.get(k), put: async (k: string, v: Uint8Array) => void stored.set(k, v) };
  const person = platformActorId.parse(ulid());
  const route = (method: string, path: string, body?: unknown) =>
    app.request(path, {
      method,
      headers: { [DEV_ACTOR_HEADER]: person, 'content-type': 'application/json' },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
  const upload = async (body: unknown) => {
    const res = await route('PUT', `/connectors/outside/${PROVIDER}/releases`, body);
    expect(res.status, await res.clone().text()).toBeLessThan(300);
    return ((await res.json()) as { digest: string }).digest;
  };
  const approve = async (digest: string) => expect((await route('POST', `/connectors/outside/${PROVIDER}/releases/${digest}/approvals`, review)).status).toBe(201);

  /** Runs the admitted release: its modules written out, its entry imported, its `fetch` called. */
  let sent = 0;
  const run: OutsideConnectorTransport = async (release: OutsideConnectorRelease, request: Request) => {
    sent += 1;
    const at = join(dir, 'releases', release.digest);
    for (const m of release.modules) {
      mkdirSync(dirname(join(at, m.name)), { recursive: true });
      writeFileSync(join(at, m.name), m.content);
    }
    const entry = (await import(/* @vite-ignore */ pathToFileURL(join(at, release.manifest.entry)).href)) as { default: { fetch(r: Request): Promise<Response> } };
    return entry.default.fetch(request);
  };

  const tenantId = ulid();
  const scopeId = ulid();
  const connection = { id: ulid(), tenantId, vertical: 'docs', provider: PROVIDER, externalAccountRef: 'acct-1', expiresAt: null, secret: {} };
  const binding = { scopeId, operation: 'docs/land', permission: 'files:land', options: { folder: '/inbox' }, declared: { folder: '/Inbox' }, boundAt: '2026-12-07T10:00:00.000Z' };
  const event = {
    id: ulid(), type: 'docs.requested', schemaVersion: 1, occurredAt: '2026-12-07T10:00:00.000Z', tenantId, scopeId,
    actor: { system: 'docs' }, entity: { entityType: 'doc', entityId: ulid() }, piiClass: 'none', payload: {},
  };
  const calls = {
    probe: { role: 'probe', provider: PROVIDER, connection, state: [] },
    bind: { role: 'bind', provider: PROVIDER, connection, scopeId, options: { folder: '/Inbox' } },
    sweep: { role: 'sweep', provider: PROVIDER, connection, binding, state: [{ key: 'cursor', value: 2 }] },
    dispatch: { role: 'dispatch', provider: PROVIDER, connection, scopeId, binding, event, state: [] },
  };
  let digest: string;
  const callWith = (call: unknown, over: { digest?: string; transport?: OutsideConnectorTransport; admin?: HostAdmin } = {}) =>
    callOutsideConnector({
      admin: over.admin ?? host.admin,
      actor: person,
      bytes,
      provider: PROVIDER,
      digest: over.digest ?? digest,
      call,
      transport: over.transport ?? run,
    });

  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), 'cp-outside-protocol-'));
    host = new SqliteScopeHost({ dir });
    app = createControlPlaneApi({
      host,
      authenticate: UNSAFE_devPlatformActorAuth(),
      humanStaffActor: async (r) => (r.headers.get(DEV_ACTOR_HEADER) === person ? person : null),
      outsideConnectorReleases: { bytes },
    });
    digest = await upload(fixtureUpload());
    await approve(digest);
  });
  afterAll(async () => {
    await host.close();
    rmSync(dir, { recursive: true, force: true });
  });

  it('serves probe, bind, sweep and dispatch, each answer held to its role', async () => {
    expect(await callWith(calls.probe)).toEqual({ ok: true, result: { ok: true, refused: false, accountRef: 'acct-1', accountLabel: 'Fixture account', facts: [], error: null }, state: [], uses: [] });
    expect(await callWith(calls.bind)).toMatchObject({ ok: true, result: { options: { folder: '/inbox' } } });
    expect(await callWith(calls.sweep)).toMatchObject({ ok: true, result: { landed: 0, more: false }, state: [{ key: 'cursor', value: 3 }] });
    expect(await callWith(calls.dispatch)).toMatchObject({ ok: true, result: { handled: 'docs.requested' } });
    // A failure the release answers is returned as it came, for the caller to settle.
    expect(await callWith({ ...calls.bind, options: { folder: 'inbox' } })).toMatchObject({ ok: false, refused: true, status: 422, origin: 'provider' });
  });

  it.each([
    ['a credential value', { ...calls.probe, connection: { ...connection, secret: { apiKey: 'k' } } }],
    ['a candidate probe, which exists to carry a credential', { role: 'probe-candidate', provider: PROVIDER, secret: { apiKey: 'k' } }],
    ['deployment configuration', { ...calls.sweep, config: { region: 'eu' } }],
    ['a role an outside connector cannot serve', { role: 'sweep-connection', provider: PROVIDER, connection, bindings: [binding], state: [] }],
    ['another provider', { ...calls.probe, provider: 'other', connection: { ...connection, provider: 'other' } }],
  ])('refuses a call carrying %s, sending nothing', async (_what, call) => {
    const before = sent;
    await expect(callWith(call)).rejects.toMatchObject({ status: 422 });
    expect(sent).toBe(before);
  });

  it('sends nothing to a release no live approval names, or for a role its manifest does not declare', async () => {
    const before = sent;
    const probeOnly = await upload(fixtureUpload((m) => ({ ...m, roles: ['probe'] })));
    await expect(callWith(calls.probe, { digest: probeOnly })).rejects.toMatchObject({ code: 'forbidden', extensions: { reason: OUTSIDE_CONNECTOR_NOT_APPROVED_REASON } });
    await approve(probeOnly);
    await expect(callWith(calls.sweep, { digest: probeOnly })).rejects.toMatchObject({ code: 'forbidden', extensions: { reason: OUTSIDE_CONNECTOR_ROLE_NOT_DECLARED_REASON } });
    expect(sent).toBe(before);
    expect(await callWith(calls.probe, { digest: probeOnly })).toMatchObject({ ok: true });

    expect((await route('POST', `/connectors/outside/${PROVIDER}/releases/${probeOnly}/revoke`, { reason: 'withdrawn' })).status).toBe(200);
    await expect(callWith(calls.probe, { digest: probeOnly })).rejects.toMatchObject({ code: 'forbidden', extensions: { reason: OUTSIDE_CONNECTOR_NOT_APPROVED_REASON } });
    // A log that cannot be read refuses, and never reads as approved.
    const unreadable = { outsideConnectorReleases: async () => { throw new Error('directory unreachable'); } } as unknown as HostAdmin;
    await expect(callWith(calls.probe, { admin: unreadable })).rejects.toMatchObject({ status: 503 });
    expect(sent).toBe(before + 1);
  });

  const answering = (status: number, body: BodyInit | null, type = 'application/json'): OutsideConnectorTransport => async () =>
    new Response(body, { status, headers: { 'content-type': type } });
  it.each<[string, OutsideConnectorTransport]>([
    ['an entry that cannot be reached', async () => { throw new Error('connection refused'); }],
    ['a status other than 200', answering(500, '{"ok":true}')],
    ['a body that is not JSON', answering(200, 'not json', 'text/plain')],
    ['a body that is not a connector answer', answering(200, JSON.stringify({ fine: true }))],
    ['a probe result that is not a probe', answering(200, JSON.stringify({ ok: true, result: { ok: 'yes' }, state: [], uses: [] }))],
    ['an answer that breaks off after its headers', async () => new Response(new ReadableStream<Uint8Array>({
      start(c) { c.enqueue(new TextEncoder().encode('{"ok":true,')); c.error(new Error('connection reset')); },
    }), { status: 200, headers: { 'content-type': 'application/json' } })],
    ['an answer longer than the protocol reads', answering(200, `{"ok":true,"result":"${'x'.repeat(OUTSIDE_CONNECTOR_RESPONSE_MAX_BYTES)}","state":[],"uses":[]}`)],
  ])('reads %s as an answer outside the protocol (502)', async (_what, transport) => {
    await expect(callWith(calls.probe, { transport })).rejects.toMatchObject({ status: 502 });
  });
});

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { SqliteScopeHost } from '@substrat-run/adapter-sqlite';
import { assertAllowed, ulid, undeclaredOperations, webCryptoSecretBox, type ModuleRegistration, type OperationHandler } from '@substrat-run/kernel';
import {
  CONNECTOR_WEBHOOK_MAX_BODY_BYTES,
  connectionId,
  moduleManifest,
  permissionKey,
  platformActorId,
  scopeId,
  tenantId,
  verticalConnectorBindingKey,
  verticalConnectorDeclaration,
  type Connection,
  type ConnectorCallRequest,
  type ScopeId,
  type VerticalConnectorDeclaration,
} from '@substrat-run/contracts';
import {
  connectorWebhookResponse,
  readConnectorWebhookBody,
  receiveConnectorWebhook,
  verifyConnectorWebhook,
  WebhookAdmission,
  type VerticalConnectorDeps,
} from '../src/index.js';

/**
 * #4806: the platform verifies an app-defined connector's webhook before anything of the app's runs,
 * answers the provider, and only then hands the verified delivery to the app, landing what it answers.
 */
const enc = new TextEncoder();
const hex = (b: ArrayBuffer) => [...new Uint8Array(b)].map((x) => x.toString(16).padStart(2, '0')).join('');
async function hmac(secret: string, data: string | Uint8Array<ArrayBuffer>): Promise<string> {
  const key = await crypto.subtle.importKey('raw', enc.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  return hex(await crypto.subtle.sign('HMAC', key, typeof data === 'string' ? enc.encode(data) : data));
}
const headersOf = (h: Record<string, string>) => new Headers(h);
const NOW = '2026-12-24T12:00:00.000Z';
const NOW_S = Date.parse(NOW) / 1000;
const SECRET = 'whsec-test';

async function github(body: string, over: Record<string, string> = {}) {
  return headersOf({ 'x-hub-signature-256': `sha256=${await hmac(SECRET, body)}`, 'x-github-delivery': 'd-1', 'x-github-event': 'push', ...over });
}
async function slack(body: string, ts = NOW_S) {
  return headersOf({ 'x-slack-request-timestamp': String(ts), 'x-slack-signature': `v0=${await hmac(SECRET, `v0:${ts}:${body}`)}` });
}

describe('verifyConnectorWebhook (#4806)', () => {
  const now = Date.parse(NOW);
  const body = enc.encode('{"a":1}');

  it('admits a GitHub delivery signed over its exact body, by its delivery id', async () => {
    const headers = await github('{"a":1}');
    expect(await verifyConnectorWebhook({ scheme: 'github', secret: SECRET, body, headers, now })).toEqual({ ok: true, id: headers.get('x-hub-signature-256') });
  });

  it('admits a Slack call signed with a fresh timestamp, and reads its url_verification challenge', async () => {
    const challenge = enc.encode('{"type":"url_verification","challenge":"c-9"}');
    expect(await verifyConnectorWebhook({ scheme: 'slack-v0', secret: SECRET, body: challenge, headers: await slack(new TextDecoder().decode(challenge)), now }))
      .toEqual({ ok: true, id: expect.stringContaining(String(NOW_S)), challenge: 'c-9' });
  });

  it.each([
    ['a GitHub body changed after signing', 'github', async () => github('{"a":2}'), /signature/],
    ['a GitHub signature by another secret', 'github', async () => headersOf({ 'x-hub-signature-256': `sha256=${await hmac('other', '{"a":1}')}`, 'x-github-delivery': 'd-1' }), /signature/],
    ['a Slack timestamp over five minutes old', 'slack-v0', async () => slack('{"a":1}', NOW_S - 301), /age/],
    ['a Slack call with no signature', 'slack-v0', async () => headersOf({ 'x-slack-request-timestamp': String(NOW_S) }), /signature/],
  ] as const)('refuses %s', async (_what, scheme, headers, reason) => {
    const verdict = await verifyConnectorWebhook({ scheme, secret: SECRET, body, headers: await headers(), now });
    expect(verdict).toEqual({ ok: false, reason: expect.stringMatching(reason) });
  });

  it('reads no body past the size bound, by its declared length or by what arrives', async () => {
    const big = new Uint8Array(CONNECTOR_WEBHOOK_MAX_BODY_BYTES + 1);
    expect(await readConnectorWebhookBody(new Request('https://cp.example/x', { method: 'POST', body: big }))).toBe('too-large');
    const declared = new Request('https://cp.example/x', { method: 'POST', body: 'x', headers: { 'content-length': String(CONNECTOR_WEBHOOK_MAX_BODY_BYTES + 1) } });
    expect(await readConnectorWebhookBody(declared)).toBe('too-large');
    expect(await readConnectorWebhookBody(new Request('https://cp.example/x', { method: 'POST', body: 'hi' }))).toEqual(enc.encode('hi'));
  });
});

describe('WebhookAdmission (#4806)', () => {
  it('holds a source and a connection id each to its own per-minute limit, and opens a new window after a minute', () => {
    const admission = new WebhookAdmission({ perSourcePerMinute: 2, perConnectionPerMinute: 3 });
    const now = Date.parse(NOW);
    expect([1, 2, 3].map(() => admission.admitSource('a', now))).toEqual([true, true, false]);
    expect(admission.admitSource('b', now)).toBe(true);
    expect([1, 2, 3, 4].map(() => admission.admitConnection('c', now))).toEqual([true, true, true, false]);
    expect(admission.admitSource('a', now + 60_000)).toBe(true);
  });
});

describe('receiveConnectorWebhook (#4806)', () => {
  const PROVIDER = 'acme.hub';
  const SLUG = 'acme-code';
  const LAND = permissionKey.parse('hub:land');
  let dir: string;
  let host: SqliteScopeHost;
  let staff = platformActorId.parse(ulid());
  let t = tenantId.parse(ulid());
  let a: ScopeId;
  let row: Connection;
  let declaration: VerticalConnectorDeclaration;
  let calls: ConnectorCallRequest[];
  let answer: (request: ConnectorCallRequest) => unknown;
  let landed: unknown[];

  const hub: ModuleRegistration = {
    manifest: moduleManifest.parse({
      id: '@acme/hub',
      version: '1.0.0',
      kernelContract: '^0.0.1',
      permissions: [{ key: 'hub:land', description: 'land an event' }],
      events: { emits: [], consumes: [] },
      migrations: { journalDir: './migrations', compatibleFrom: '1.0.0' },
      attachmentTargets: [],
      entitlementKey: 'hub',
    }),
    ...undeclaredOperations('a test fixture standing in for the landing operation', {
      'hub/land': (async (ctx, input) => {
        assertAllowed(await ctx.check(LAND));
        landed.push(input);
        return { ok: true };
      }) as OperationHandler<never, unknown>,
    }),
  };
  const declare = (over: Record<string, unknown> = {}) =>
    verticalConnectorDeclaration.parse({
      provider: PROVIDER,
      label: 'Hub',
      description: 'A code host.',
      fields: [
        { key: 'token', label: 'Token', secret: true, sentTo: { hosts: ['api.hub.example'] } },
        { key: 'signingSecret', label: 'Webhook secret', secret: true, sentTo: { hosts: [] } },
      ],
      grants: [],
      events: [],
      sweeps: true,
      binds: false,
      dispatches: false,
      webhook: { scheme: 'github', secretField: 'signingSecret' },
      ...over,
    });
  const deps = (): VerticalConnectorDeps => ({
    host,
    actor: staff,
    now: () => NOW,
    resolve: async ({ scopeId: scope }) => ({ declaration, target: { deploymentRef: 'ref-serving', slug: SLUG, tenantId: t, scopeId: scope, hosts: ['api.hub.example'] } }),
    call: async (_target, request) => {
      calls.push(request);
      return { status: 200, body: answer(request) };
    },
  });
  const receive = async (body: string, headers?: Headers, id: string = row.id) =>
    receiveConnectorWebhook(deps(), { connectionId: id, body: enc.encode(body), headers: headers ?? (await github(body)) });

  beforeEach(async () => {
    dir = mkdtempSync(join(tmpdir(), 'connector-webhooks-'));
    staff = platformActorId.parse(ulid());
    t = tenantId.parse(ulid());
    a = scopeId.parse(ulid());
    calls = [];
    landed = [];
    declaration = declare();
    answer = (request) => ({ ok: true, result: { scopes: request.role === 'webhook' ? [{ scopeId: a, land: [{ event: 'push' }] }] : [], more: false }, state: [], uses: [] });
    host = new SqliteScopeHost({ dir, secretBox: webCryptoSecretBox('k', new Uint8Array(32).fill(7)) });
    host.registerModule(hub);
    await host.admin.createTenant(staff, { id: t, slug: 'acme', name: 'Acme' });
    await host.admin.grantEntitlement(staff, t, 'hub');
    await host.admin.registerVertical(staff, { slug: SLUG, name: 'Acme Code', source: 'builtin' });
    await host.provisionScope(staff, { tenantId: t, scopeId: a, jurisdiction: 'eu', vertical: SLUG });
    await host.admin.activateScope(staff, t, a);
    const id = connectionId.parse(ulid());
    await host.admin.createConnection(staff, { id, tenantId: t, vertical: SLUG, provider: PROVIDER, label: 'Hub', scopes: [], secret: { token: 't0k', signingSecret: SECRET } });
    await host.admin.grantToConnection(staff, { connectionId: id, permission: LAND, node: { tenantId: t, scopeId: a }, grantedBy: staff });
    await host.admin.putConnectorState(id, verticalConnectorBindingKey(a), { scopeId: a, operation: 'hub/land', permission: LAND, options: {}, declared: {}, boundAt: NOW });
    row = (await host.admin.listConnections(staff, { tenantId: t }))[0]!;
  });

  afterEach(async () => {
    await host.close();
    rmSync(dir, { recursive: true, force: true });
  });

  it('runs nothing of the app for a suspended tenant, at the ingress or after it', async () => {
    const verified = await receive('{"ref":"main"}', await github('{"ref":"main"}', { 'x-github-delivery': 'd-1' }));
    expect(verified.run).toBeDefined();
    await host.admin.setTenantStatus(staff, t, 'suspended');
    // The signing secret cannot be opened for it, so a new delivery is not verified and nothing is remembered.
    expect(await receive('{}', await github('{}', { 'x-github-delivery': 'd-2' }))).toMatchObject({ status: 404 });
    // One verified a moment before runs no call: the credential it would carry cannot be opened.
    expect((await verified.run!()).landed).toBe(0);
    expect(calls).toEqual([]);
    expect(landed).toEqual([]);
  });

  it("answers the provider before the app runs, then hands it the verified delivery without the signing secret and lands its answer", async () => {
    const ingress = await receive('{"ref":"main"}');
    expect(ingress).toMatchObject({ status: 200, run: expect.any(Function) });
    expect(calls).toEqual([]);

    expect(await ingress.run!()).toEqual({ landed: 1, failed: [] });
    expect(calls).toHaveLength(1);
    expect(calls[0]).toMatchObject({
      role: 'webhook',
      bindings: [{ scopeId: a }],
      delivery: { id: expect.stringMatching(/^sha256=[0-9a-f]{64}$/), scheme: 'github', receivedAt: NOW, body: '{"ref":"main"}', headers: { 'x-github-event': 'push' } },
    });
    expect(calls[0]!.role === 'webhook' && calls[0]!.connection.secret).toEqual({ token: 't0k' });
    expect(JSON.stringify(calls[0])).not.toContain('x-hub-signature');
    expect(landed).toEqual([{ event: 'push' }]);
  });

  it('answers the same signed body again without running anything, whatever delivery header it carries, and when two arrive at once', async () => {
    const both = await Promise.all([receive('{}'), receive('{}', await github('{}', { 'x-github-delivery': 'd-2' }))]);
    expect(both.map((i) => i.status)).toEqual([200, 200]);
    expect(both.filter((i) => i.run !== undefined)).toHaveLength(1);
    const again = await receive('{}', await github('{}', { 'x-github-delivery': 'd-3' }));
    expect(again).toMatchObject({ status: 200 });
    expect(again.run).toBeUndefined();
  });

  it.each([
    ['a wrong signature', async () => receive('{}', await github('{"x":1}'))],
    ['an unknown connection', async () => receive('{}', undefined, connectionId.parse(ulid()))],
    ['a version that declares no webhook', async () => {
      declaration = declare({ webhook: undefined });
      return receive('{}');
    }],
  ])('refuses %s with one uniform 404, calling nothing', async (_what, go) => {
    const ingress = await go();
    expect(ingress).toMatchObject({ status: 404 });
    expect(ingress.run).toBeUndefined();
    expect(calls).toEqual([]);
  });

  it('answers an id the directory did not know from memory, and holds a known id to its limit, before the directory is asked', async () => {
    const admission = new WebhookAdmission({ perConnectionPerMinute: 1 });
    const lookups = vi.spyOn(host.admin, 'connectionTenant');
    const stranger = connectionId.parse(ulid());
    const reads = vi.fn(async (): Promise<Uint8Array | 'too-large'> => enc.encode('{}'));
    const go = async (id: string) => receiveConnectorWebhook(deps(), { connectionId: id, body: reads, headers: await github('{}'), admission });
    expect((await go(stranger)).status).toBe(404);
    expect((await go(stranger)).status).toBe(404);
    expect((await go(row.id)).status).toBe(200);
    expect((await go(row.id)).status).toBe(429);
    expect(lookups).toHaveBeenCalledTimes(2);
    expect(reads).toHaveBeenCalledTimes(1); // the body is read only for the call that got past them
    expect(calls).toEqual([]);
  });

  it('reads the one connection the id names, never the tenant’s roster, and still finds it among others', async () => {
    // A second live connection of the same tenant, with another signing secret: the read must not mix them up.
    const other = connectionId.parse(ulid());
    await host.admin.registerVertical(staff, { slug: 'acme-code-2', name: 'Acme Code 2', source: 'builtin' });
    await host.admin.createConnection(staff, { id: other, tenantId: t, vertical: 'acme-code-2', provider: PROVIDER, label: 'Hub 2', scopes: [], secret: { token: 't1', signingSecret: 'another-secret' } });
    const reads = vi.spyOn(host.admin, 'listConnections');
    expect((await receive('{"n":1}')).status).toBe(200);
    expect(reads).toHaveBeenCalledTimes(1);
    expect(reads).toHaveBeenCalledWith(staff, { tenantId: t, connectionId: row.id });
    // The other connection is judged by its own secret, not this one's.
    expect(await receiveConnectorWebhook(deps(), { connectionId: other, body: enc.encode('{"n":2}'), headers: await github('{"n":2}') })).toMatchObject({ status: 404 });
  });

  it('refuses a webhook for a revoked connection\u2019s id, signed correctly, and runs nothing', async () => {
    const signed = await github('{"n":3}');
    expect((await receive('{"n":3}', signed)).status).toBe(200);
    await host.admin.revokeConnection(staff, row.id);
    // The one-row read must not admit a revoked row: the signature is right, and what refuses is the lookup
    // itself (its reason), not a later step that happens to fail for a connection with no credential left.
    const ingress = await receive('{"n":3}', signed);
    expect(ingress).toMatchObject({ status: 404, log: 'not an app-defined connection' });
    expect(ingress.run).toBeUndefined();
    expect(calls).toEqual([]);
  });

  it('answers a Slack url_verification itself after the signature, remembers nothing and runs nothing; a bad signature gets no challenge', async () => {
    declaration = declare({ webhook: { scheme: 'slack-v0', secretField: 'signingSecret' } });
    const body = '{"type":"url_verification","challenge":"c-9"}';
    const ingress = await receive(body, await slack(body));
    expect(ingress).toMatchObject({ status: 200, body: { challenge: 'c-9' } });
    expect(ingress.run).toBeUndefined();
    expect(calls).toEqual([]);
    expect(await host.admin.getConnectorState(row.id, 'vc:webhook:seen', { tenantId: t })).toBeUndefined();
    const forged = await receive(body, headersOf({ 'x-slack-request-timestamp': String(NOW_S), 'x-slack-signature': `v0=${'0'.repeat(64)}` }));
    expect(forged).toMatchObject({ status: 404 });
    expect(JSON.stringify(forged.body)).not.toContain('c-9');
  });

  it('lands nothing from an answer that writes state: deliveries run under no lease, so the cursor stays the sweep\'s', async () => {
    answer = () => ({ ok: true, result: { scopes: [{ scopeId: a, land: [{ event: 'push' }] }], more: false }, state: [{ key: 'cursor', value: 'x' }], uses: [] });
    const report = await (await receive('{}')).run!();
    expect(report).toEqual({ landed: 0, failed: [{ scopeId: '*', error: expect.stringMatching(/writes no state/) }] });
    expect(landed).toEqual([]);
  });

  it('remembers no delivery it cannot hand on, so the retry is judged again rather than answered as seen', async () => {
    const bytes = new Uint8Array(1024).fill(0xff); // signed, within the byte bound, and not UTF-8
    const headers = headersOf({ 'x-hub-signature-256': `sha256=${await hmac(SECRET, bytes)}`, 'x-github-event': 'push' });
    const go = () => receiveConnectorWebhook(deps(), { connectionId: row.id, body: bytes, headers });
    expect(await go()).toMatchObject({ status: 404, log: expect.stringMatching(/not UTF-8/) });
    expect(await go()).toMatchObject({ status: 404, log: expect.stringMatching(/not UTF-8/) });
  });

  it('lands nothing in a scope that moved to another version while the connector answered', async () => {
    const moving: VerticalConnectorDeps = {
      ...deps(),
      resolve: async ({ scopeId: scope }) => ({
        declaration,
        target: { deploymentRef: scope !== null && calls.length > 0 ? 'ref-moved' : 'ref-serving', slug: SLUG, tenantId: t, scopeId: scope, hosts: ['api.hub.example'] },
      }),
    };
    const ingress = await receiveConnectorWebhook(moving, { connectionId: row.id, body: enc.encode('{}'), headers: await github('{}') });
    expect(await ingress.run!()).toEqual({ landed: 0, failed: [{ scopeId: a, error: expect.stringMatching(/moved to another version/) }] });
    expect(landed).toEqual([]);
  });

  it('gives one answer for an oversized delivery, declared or streamed, whatever the id names', async () => {
    const disabled = row.id;
    await host.admin.revokeConnection(staff, disabled);
    const live = connectionId.parse(ulid());
    await host.admin.createConnection(staff, { id: live, tenantId: t, vertical: SLUG, provider: PROVIDER, label: 'Hub', scopes: [], secret: { token: 't0k', signingSecret: SECRET } });
    const otherProvider = connectionId.parse(ulid());
    await host.admin.createConnection(staff, { id: otherProvider, tenantId: t, vertical: SLUG, provider: 'stripe', label: 'Stripe', scopes: [], secret: { key: 'k' } });
    const ids = { live, unknown: connectionId.parse(ulid()), disabled, 'wrong-provider': otherProvider };
    const sent = async (ingress: Awaited<ReturnType<typeof receiveConnectorWebhook>>) => {
      const r = connectorWebhookResponse(ingress);
      return { status: r.status, headers: [...r.headers], body: await r.text() };
    };
    const over = CONNECTOR_WEBHOOK_MAX_BODY_BYTES + 1;
    const streamed = () =>
      new Request('https://cp.example/connectors/webhooks/x', {
        method: 'POST',
        body: new ReadableStream({
          start(c) {
            for (let n = 0; n < over; n += 64 * 1024) c.enqueue(new Uint8Array(Math.min(64 * 1024, over - n)));
            c.close();
          },
        }),
        duplex: 'half',
      } as RequestInit);
    const lookups = vi.spyOn(host.admin, 'connectionTenant');
    const unread = vi.fn(async (): Promise<Uint8Array | 'too-large'> => enc.encode('{}'));
    const declared = await Promise.all(
      Object.values(ids).map(async (id) => sent(await receiveConnectorWebhook(deps(), { connectionId: id, body: unread, headers: headersOf({ 'content-length': String(over), 'x-github-event': 'push' }) }))),
    );
    expect(unread).not.toHaveBeenCalled();
    expect(lookups).not.toHaveBeenCalled();
    for (const answer of declared) expect(answer).toEqual(declared[0]);

    const unknown = await sent(await receive('{}', undefined, ids.unknown));
    for (const [what, id] of Object.entries(ids)) {
      const request = streamed();
      const answer = await sent(await receiveConnectorWebhook(deps(), { connectionId: id, body: () => readConnectorWebhookBody(request), headers: headersOf({ 'x-github-event': 'push' }) }));
      expect({ what, ...answer }).toEqual({ what, ...unknown });
    }
    expect(calls).toEqual([]);
  });
});

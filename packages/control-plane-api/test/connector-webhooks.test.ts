import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { SqliteScopeHost } from '@substrat-run/adapter-sqlite';
import { assertAllowed, ulid, undeclaredOperations, webCryptoSecretBox, type ModuleRegistration, type OperationHandler } from '@substrat-run/kernel';
import {
  CONNECTOR_CONNECTION_SWEEP_MAX_BINDINGS,
  CONNECTOR_WEBHOOK_FILED_MAX,
  CONNECTOR_WEBHOOK_MAX_BODY_BYTES,
  VERTICAL_CONNECTOR_WEBHOOK_SEEN_KEY,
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
  WEBHOOK_ADMISSION_DEFAULTS,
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
  const now = Date.parse(NOW);

  it('holds a source and a connection id each to its own per-minute limit, and opens a new window after a minute', () => {
    const admission = new WebhookAdmission({ perSourcePerMinute: 2, perConnectionPerMinute: 3 });
    expect([1, 2, 3].map(() => admission.enterSource('a', 'c', now) !== undefined)).toEqual([true, true, false]);
    expect(admission.enterSource('b', 'c', now)).toBeDefined();
    expect([1, 2, 3, 4].map(() => admission.admitConnection('c', now))).toEqual([true, true, true, false]);
    expect(admission.enterSource('a', 'c', now + 60_000)).toBeDefined();
    expect(WEBHOOK_ADMISSION_DEFAULTS).toMatchObject({ perSourcePerMinute: 120, perSourceVerifiedPerMinute: 1_200, perSourceAndConnectionPerMinute: 120, verifiedForMs: 600_000 });
  });

  it('uses a place up while a call is being checked, and gives it back in its own minute only', () => {
    const admission = new WebhookAdmission({ perSourcePerMinute: 2 });
    const [first, second] = [admission.enterSource('a', undefined, now)!, admission.enterSource('a', undefined, now)!];
    expect(admission.enterSource('a', undefined, now)).toBeUndefined();
    expect(first.verified(now)).toBe(true);
    expect(admission.enterSource('a', undefined, now)).toBeDefined();
    // The next minute's two places are its own: one given back late adds none.
    const later = now + 60_000;
    expect(admission.enterSource('a', undefined, later)).toBeDefined();
    expect(admission.enterSource('a', undefined, later)).toBeDefined();
    second.verified(later);
    expect(admission.enterSource('a', undefined, later)).toBeUndefined();
  });

  it('holds verified calls to their limit both among calls checked at once and on arrival', () => {
    const admission = new WebhookAdmission({ perSourcePerMinute: 5, perSourceVerifiedPerMinute: 1 });
    const [first, second] = [admission.enterSource('a', undefined, now)!, admission.enterSource('a', undefined, now)!];
    expect([first.verified(now), second.verified(now)]).toEqual([true, false]);
    expect(admission.enterSource('a', undefined, now)).toBeUndefined();
    expect(admission.enterSource('a', undefined, now + 60_000)).toBeDefined();
  });

  it('counts a verified call as one that used a place, where its own count has no room', () => {
    const admission = new WebhookAdmission({ perSourcePerMinute: 1, maxKeys: 1 });
    admission.enterSource('a', undefined, now)!.verified(now);
    expect(admission.enterSource('b', undefined, now)!.verified(now)).toBe(true);
    expect(admission.enterSource('b', undefined, now)).toBeUndefined();
    // Room again once the first window has closed.
    admission.enterSource('b', undefined, now + 60_000)!.verified(now + 60_000);
    expect(admission.enterSource('b', undefined, now + 60_000)).toBeDefined();
  });

  it('lets no call past its source\'s places where the memory for that has no room', () => {
    const verified = (admission: WebhookAdmission, id: string) => admission.enterSource('x', id, now)!.verified(now);
    // The connections remembered as verified: the oldest is dropped, and is let past no more.
    const one = new WebhookAdmission({ perSourcePerMinute: 1, maxKeys: 1 });
    verified(one, 'c1');
    one.enterSource('a', undefined, now);
    expect(one.enterSource('a', 'c1', now)).toBeDefined();
    const forgot = new WebhookAdmission({ perSourcePerMinute: 1, maxKeys: 1 });
    verified(forgot, 'c1');
    verified(forgot, 'c2');
    forgot.enterSource('a', undefined, now);
    expect(forgot.enterSource('a', 'c1', now)).toBeUndefined();
    // The counts of those let past: no open window is dropped for a new pair.
    const full = new WebhookAdmission({ perSourcePerMinute: 1, maxKeys: 2 });
    verified(full, 'c1');
    verified(full, 'c2');
    full.enterSource('a', undefined, now);
    expect(full.enterSource('a', 'c1', now)).toBeDefined();
    expect(full.enterSource('a', 'c2', now)).toBeDefined();
    full.enterSource('b', undefined, now);
    expect(full.enterSource('b', 'c1', now)).toBeUndefined();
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
  let clock = NOW;
  let refusal: { refused: string; held?: true } | null;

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
    now: () => clock,
    resolve: async ({ scopeId: scope }) => (scope !== null && refusal) || ({ declaration, target: { deploymentRef: 'ref-serving', slug: SLUG, tenantId: t, scopeId: scope, hosts: ['api.hub.example'] } }),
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
    clock = NOW;
    refusal = null;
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
    vi.restoreAllMocks();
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

  /** Calls from sources under small limits: signed with the connection's secret, or not. */
  const callsUnder = (admission: WebhookAdmission) => {
    let n = 0;
    return async (source: string, how: 'signed' | 'forged' = 'signed', over: { id?: string; body?: string } = {}) => {
      const body = over.body ?? `call ${n++}`;
      const headers = how === 'signed' ? await github(body) : headersOf({ 'x-hub-signature-256': `sha256=${'0'.repeat(64)}` });
      const id = over.id ?? row.id;
      const place = admission.enterSource(source, id, Date.parse(clock));
      return place ? (await receiveConnectorWebhook(deps(), { connectionId: id, body: enc.encode(body), headers, admission, place })).status : 429;
    };
  };

  it('counts a source\'s verified calls toward a limit of their own, a repeat among them, and the refused toward its places', async () => {
    const call = callsUnder(new WebhookAdmission({ perSourcePerMinute: 2, perSourceVerifiedPerMinute: 4 }));
    expect([await call('a'), await call('a', 'signed', { body: 'same' }), await call('a', 'signed', { body: 'same' }), await call('a')]).toEqual([200, 200, 200, 200]);
    expect(await call('a')).toBe(429);
    // Another source has its own: two places for what does not verify.
    const toNobody = () => call('b', 'signed', { id: connectionId.parse(ulid()) });
    expect([await toNobody(), await toNobody(), await toNobody()]).toEqual([404, 404, 429]);
    clock = new Date(Date.parse(NOW) + 60_000).toISOString();
    expect(await call('a')).toBe(200);
  });

  it('judges a call past its source\'s used-up places where its connection recently verified one', async () => {
    const call = callsUnder(new WebhookAdmission({ perSourcePerMinute: 1, verifiedForMs: 120_000 }));
    const stranger = connectionId.parse(ulid());
    const refusedOnce = () => call('a', 'forged', { id: connectionId.parse(ulid()) });
    expect(await refusedOnce()).toBe(404);
    expect(await call('a')).toBe(429); // nothing of this connection has verified yet
    expect(await call('b')).toBe(200);
    expect(await call('a')).toBe(200);
    expect(await call('a', 'signed', { id: stranger })).toBe(429);
    clock = new Date(Date.parse(NOW) + 120_000).toISOString();
    expect(await refusedOnce()).toBe(404);
    expect(await call('a')).toBe(429);
  });

  it('holds the refused calls let past to a limit of their own, for that source and connection', async () => {
    const call = callsUnder(new WebhookAdmission({ perSourcePerMinute: 1, perSourceAndConnectionPerMinute: 2 }));
    expect([await call('b'), await call('a', 'forged')]).toEqual([200, 404]);
    expect([await call('a', 'forged'), await call('a', 'forged'), await call('a', 'forged')]).toEqual([404, 404, 429]);
    expect(await call('c')).toBe(200);
  });

  it('counts toward a connection\'s limit the calls that verified, from any source, and no refused one', async () => {
    const call = callsUnder(new WebhookAdmission({ perConnectionPerMinute: 2 }));
    expect([await call('a', 'forged'), await call('b', 'forged'), await call('c', 'forged')]).toEqual([404, 404, 404]);
    expect([await call('a'), await call('b'), await call('c'), await call('c', 'forged')]).toEqual([200, 200, 429, 429]);
    clock = new Date(Date.parse(NOW) + 60_000).toISOString();
    expect(await call('c')).toBe(200);
  });

  it('holds two calls to one connection checked at once to its limit', async () => {
    const call = callsUnder(new WebhookAdmission({ perConnectionPerMinute: 1 }));
    // The first makes the connection known; the next minute's two then both arrive before either has verified.
    expect(await call('a')).toBe(200);
    clock = new Date(Date.parse(NOW) + 60_000).toISOString();
    expect((await Promise.all([call('a'), call('b')])).sort()).toEqual([200, 429]);
  });

  it('asks the directory about a connection that takes no webhook as often a minute as the connection may be called', async () => {
    const admission = new WebhookAdmission({ perConnectionPerMinute: 2 });
    const resolve = vi.fn(async () => ({ refused: 'the serving version declares no connector' }));
    const go = async () => (await receiveConnectorWebhook({ ...deps(), resolve }, { connectionId: row.id, body: enc.encode('{}'), headers: headersOf({}), admission })).status;
    expect([await go(), await go(), await go()]).toEqual([404, 404, 429]);
    expect(resolve).toHaveBeenCalledTimes(2);
    // A version that declares one now is seen once the minute is over.
    const call = callsUnder(admission);
    expect(await call('a')).toBe(429);
    clock = new Date(Date.parse(NOW) + 60_000).toISOString();
    expect(await call('a')).toBe(200);
  });

  it('keeps the place of a call that throws or hangs up before it verifies, until its minute is over', async () => {
    const admission = new WebhookAdmission({ perSourcePerMinute: 2 });
    const call = callsUnder(admission);
    const broken = async (over: Partial<VerticalConnectorDeps> = {}) =>
      receiveConnectorWebhook({ ...deps(), ...over }, { connectionId: row.id, body: async () => { throw new Error('the caller hung up'); }, headers: headersOf({}), admission, place: admission.enterSource('a', row.id, Date.parse(clock))! });
    await expect(broken({ resolve: async () => { throw new Error('the directory did not answer'); } })).rejects.toThrow('did not answer');
    await expect(broken()).rejects.toThrow('hung up');
    expect(await call('a')).toBe(429);
    clock = new Date(Date.parse(NOW) + 60_000).toISOString();
    expect([await call('a'), await call('a'), await call('a')]).toEqual([200, 200, 200]);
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
    expect(ingress).toMatchObject({ status: 404, log: `${row.id}: the connection is revoked` });
    expect(ingress.run).toBeUndefined();
    expect(calls).toEqual([]);
  });

  it('asks the directory once a minute about an id whose calls do not verify, and refuses it from the moment it is revoked', async () => {
    const admission = new WebhookAdmission();
    const resolves = vi.fn(deps().resolve);
    const lookups = vi.spyOn(host.admin, 'listConnections');
    const recorded = async () => (await host.admin.accessLog(staff, {})).length;
    const go = async (headers: Headers) => receiveConnectorWebhook({ ...deps(), resolve: resolves }, { connectionId: row.id, body: enc.encode('{}'), headers, admission });
    const signed = await github('{}');
    const forged = headersOf({ 'x-hub-signature-256': `sha256=${'0'.repeat(64)}` });

    expect(await go(forged)).toMatchObject({ status: 404, log: `${row.id}: the signature does not match the body` });
    const after = await recorded();
    for (let n = 0; n < 5; n++) expect((await go(forged)).status).toBe(404);
    expect(await recorded()).toBe(after + 1); // the row of reading the log itself
    expect([lookups.mock.calls.length, resolves.mock.calls.length]).toEqual([1, 1]);

    clock = new Date(Date.parse(NOW) + 60_000).toISOString();
    expect((await go(signed)).status).toBe(200);
    expect(lookups).toHaveBeenCalledTimes(2);

    // Held or not, the credential is opened for every call: a revoked connection's opens nothing.
    await host.admin.revokeConnection(staff, row.id);
    expect((await go(await github('{}', { 'x-github-delivery': 'd-9' }))).status).toBe(404);
    // Once the minute is over the directory says so, and the id is refused from memory after that.
    clock = new Date(Date.parse(NOW) + 120_000).toISOString();
    expect(await go(signed)).toMatchObject({ status: 404, log: `${row.id}: the connection is revoked` });
    expect(await go(signed)).toMatchObject({ status: 404, log: `${row.id}: unknown or revoked connection (remembered)` });
    expect(lookups).toHaveBeenCalledTimes(3);
  });

  it('takes the first signed call after a promote that declares the webhook, and after a version that could not be read', async () => {
    const admission = new WebhookAdmission();
    let unread = false;
    const resolve: VerticalConnectorDeps['resolve'] = async (at) => (unread ? { refused: 'the version cannot be read' } : deps().resolve(at));
    const go = async (delivery: string) =>
      receiveConnectorWebhook({ ...deps(), resolve }, { connectionId: row.id, body: enc.encode(delivery), headers: await github(delivery), admission });
    declaration = declare({ webhook: undefined });
    expect(await go('d-1')).toMatchObject({ status: 404, log: expect.stringContaining('declares no webhook') });
    unread = true;
    expect(await go('d-2')).toMatchObject({ status: 404, log: `${row.id}: the version cannot be read` });
    unread = false;
    declaration = declare();
    expect((await go('d-3')).status).toBe(200);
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

  describe('a failed delivery, filed for staff', () => {
    const HOUR = 60 * 60_000;
    const PLANTED = 'could not read buyer@example.com, order-7731, Storgatan 12';
    const worked = (request: ConnectorCallRequest) => ({ ok: true, result: { scopes: request.role === 'webhook' ? [{ scopeId: a, land: [{ event: 'push' }] }] : [], more: false }, state: [], uses: [] });
    const failing = (over: Record<string, unknown> = {}) => () => ({ ok: false, refused: false, error: PLANTED, uses: [], ...over });
    const at = (ms: number) => { clock = new Date(Date.parse(NOW) + ms).toISOString(); };
    const verified = async () => (await receive(JSON.stringify({ n: ulid() }))).run!;
    const deliver = async (says: typeof answer) => {
      answer = says;
      await (await verified())();
    };
    const rows = () => host.admin.listOpsFailures(staff, { operation: `webhook.connector:${PROVIDER}` });

    it("is staff's row with the connection and the failure's status, type and code, never the app's words", async () => {
      await deliver(failing({ status: 503 }));
      const [filed, ...rest] = await rows();
      expect(rest).toEqual([]);
      expect(filed).toMatchObject({ tenantId: null, scopeId: null, vertical: SLUG, stage: 'webhook', status: 503, code: null });
      expect(filed!.message).toBe(`connection ${row.id} of tenant ${t}: status 503, type app_failed, code none`);
    });

    it("is a pair for a failure in one scope: the tenant's sentence, and staff's facts under the same reference", async () => {
      const door = vi.spyOn(host, 'getConnectorScope').mockResolvedValue({ invoke: async () => { throw Object.assign(new Error(PLANTED), { code: 'conflict' }); } } as never);
      await deliver(worked);
      door.mockRestore();
      const filed = await rows();
      const mine = filed.find((f) => f.tenantId === t)!;
      const staffs = filed.find((f) => f.tenantId === null)!;
      expect(filed).toHaveLength(2);
      expect(mine).toMatchObject({ scopeId: a, code: 'conflict', message: `a delivery from ${PROVIDER} did not land in this app (reference ${mine.reference})` });
      expect(staffs).toMatchObject({ scopeId: a, reference: mine.reference, message: `connection ${row.id} of tenant ${t}: scope ${a}: status none, type Error, code conflict` });
    });

    it('is a pair for a scope the platform refused itself, and no row for one that is only held', async () => {
      refusal = { refused: 'not active', held: true };
      await deliver(worked);
      expect(calls).toEqual([]);
      // And one that is held while the app answers.
      refusal = null;
      await deliver((request) => {
        refusal = { refused: 'not active', held: true };
        return worked(request);
      });
      expect(calls).toHaveLength(1);
      expect(landed).toEqual([]);
      expect(await rows()).toEqual([]);
      refusal = { refused: 'its version declares no connector' };
      await deliver(worked);
      expect((await rows()).map((f) => [f.tenantId, f.scopeId])).toEqual(expect.arrayContaining([[t, a], [null, a]]));
      expect((await rows()).find((f) => f.tenantId === null)!.message).toMatch(/: status none, type app_not_resolved, code none$/);
      expect(calls).toHaveLength(1);
    });

    it("names no scope the app answered for that the call did not carry", async () => {
      const other = scopeId.parse(ulid());
      const foreign = () => ({ ok: true, result: { scopes: [{ scopeId: other, land: [{ event: 'push' }] }], more: false }, state: [], uses: [] });
      await deliver(foreign);
      // The call was answered and failed in one delivery: that is a repeat, not a success before one.
      await deliver(foreign);
      at(HOUR);
      await deliver(foreign);
      const filed = await rows();
      expect(filed).toEqual([expect.objectContaining({ tenantId: null, scopeId: null, message: expect.stringMatching(/type scope_not_carried/) })]);
      expect(JSON.stringify(filed)).not.toContain(other);
    });

    it('is filed once while it repeats, writing nothing, and again after seven days', async () => {
      await deliver(failing());
      const run = await verified();
      const swaps = vi.spyOn(host.admin, 'swapConnectorState');
      const files = vi.spyOn(host.admin, 'recordOpsFailure');
      await run();
      expect([swaps.mock.calls.length, files.mock.calls.length]).toEqual([0, 0]);
      at(7 * 24 * HOUR - 1);
      await deliver(failing());
      expect(await rows()).toHaveLength(1);
      at(7 * 24 * HOUR);
      await deliver(failing());
      expect(await rows()).toHaveLength(2);
    });

    it('is filed once when two deliveries fail at once', async () => {
      answer = failing();
      const both = [await verified(), await verified()];
      await Promise.all(both.map((run) => run()));
      expect(await rows()).toHaveLength(1);
    });

    it('is filed again when it comes back after a delivery that worked, at most once an hour', async () => {
      await deliver(failing());
      await deliver(worked);
      at(HOUR - 1);
      await deliver(failing());
      expect(await rows()).toHaveLength(1);
      at(HOUR);
      await deliver(failing());
      expect(await rows()).toHaveLength(2);
    });

    it('still stands after a delivery that landed nothing in its scope', async () => {
      const door = vi.spyOn(host, 'getConnectorScope').mockResolvedValue({ invoke: async () => { throw new Error(PLANTED); } } as never);
      await deliver(worked);
      await deliver(() => ({ ok: true, result: { scopes: [{ scopeId: a, land: [] }], more: false }, state: [], uses: [] }));
      at(HOUR);
      await deliver(worked);
      expect(door).toHaveBeenCalledTimes(2);
      expect(await rows()).toHaveLength(2); // the one pair
    });

    it('is filed once in seven days for each scope, when every scope a connection may carry fails alike', async () => {
      const broken = CONNECTOR_CONNECTION_SWEEP_MAX_BINDINGS - 1; // and the one of the fixture
      for (let n = 0; n < broken; n += 1) await host.admin.putConnectorState(row.id, verticalConnectorBindingKey(scopeId.parse(ulid())), {});
      const files = vi.spyOn(host.admin, 'recordOpsFailure');
      const filed: number[] = [];
      // Every hour for three days, when a kind pushed out would be filed again; then a week on.
      for (const hour of [...Array.from({ length: 73 }, (_, h) => h), 7 * 24]) {
        at(hour * HOUR);
        await deliver(worked);
        filed.push(files.mock.calls.length);
      }
      expect(filed).toEqual([...Array.from({ length: 73 }, () => broken), 2 * broken]);
      expect(new Set(files.mock.calls.map(([f]) => f.scopeId)).size).toBe(broken);
    });

    it('is filed at once with another status, type or code, and two that take turns are filed once each', async () => {
      const kinds = [failing(), failing({ status: 503 }), failing({ refused: true }), failing({ origin: 'platform', code: 'conflict' })];
      for (const kind of [...kinds, ...kinds]) await deliver(kind);
      expect(await rows()).toHaveLength(kinds.length);
    });

    it('past the kinds it remembers, files one more an hour for the connection, and forgets the oldest', async () => {
      const kind = (status: number) => ({ scopeId: '*', status, type: 'app_failed', code: null, at: NOW });
      const full = Array.from({ length: CONNECTOR_WEBHOOK_FILED_MAX }, (_, n) => kind(100 + n));
      await host.admin.putConnectorState(row.id, VERTICAL_CONNECTOR_WEBHOOK_SEEN_KEY, { ids: [], filed: full });
      await deliver(failing({ status: 500 }));
      expect(await rows()).toEqual([]);
      at(HOUR);
      await deliver(failing({ status: 500 }));
      await deliver(failing({ status: 100 })); // pushed out by the one before
      expect((await rows()).map((f) => f.status)).toEqual([500]);
      const seen = (await host.admin.getConnectorState(row.id, VERTICAL_CONNECTOR_WEBHOOK_SEEN_KEY)) as { filed: { status: number }[] };
      expect(seen.filed.map((f) => f.status)).toEqual([...full.slice(1).map((f) => f.status), 500]);
    });

    it('costs a delivery that works no read and no write when nothing stands', async () => {
      answer = worked;
      const run = await verified();
      const reads = vi.spyOn(host.admin, 'getConnectorState');
      const swaps = vi.spyOn(host.admin, 'swapConnectorState');
      await run();
      expect(landed).toHaveLength(1);
      expect([reads.mock.calls.length, swaps.mock.calls.length]).toEqual([0, 0]);
    });

    it('is not remembered as filed when its row could not be written, so the next one files it', async () => {
      const said = vi.spyOn(console, 'error').mockImplementation(() => undefined);
      vi.spyOn(host.admin, 'recordOpsFailure').mockRejectedValueOnce(new Error(PLANTED));
      await deliver(failing());
      expect(await rows()).toEqual([]);
      expect(said.mock.calls).toEqual([['webhook-failure record failed', { connectionId: row.id, status: null, type: 'Error', code: null }]]);
      await deliver(failing());
      expect(await rows()).toHaveLength(1);
    });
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

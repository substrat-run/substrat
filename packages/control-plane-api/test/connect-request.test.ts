import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Hono } from 'hono';
import { SqliteScopeHost } from '@substrat-run/adapter-sqlite';
import { mountPlatformSurface, type VerticalScopeHost } from '@substrat-run/vertical-host';
import {
  CONNECT_PROVIDER_KIND,
  connectRequestUrl,
  moduleManifest,
  permissionKey,
  platformActorId,
  principalId,
  scopeId,
  tenantId,
  type ConnectProviderRequest,
} from '@substrat-run/contracts';
import { assertAllowed, requestConnect, ulid, webCryptoSecretBox, undeclaredOperations, type OperationHandler } from '@substrat-run/kernel';
import {
  connectRequestDrainHandler,
  drainScopePlatformRequests,
  redeemConnectRequest,
  verifyConnectState,
  VerticalClient,
  type ConnectRequestClient,
  type ConnectRequestRedeemDeps,
} from '../src/index.js';

/**
 * K-58 step 6 (#3374, decision (b)): a consent round asked for by WRITING. The vertical's operation
 * writes a `connect-provider` intent; the platform's page reads it out of the scope that wrote it,
 * spends it once, and mints the state itself. What is under test is the trust model: the principal
 * is the kernel's stamp, the request is bound to its tenant and scope, it is single-use and expires,
 * and the page never redirects anywhere the hostname map did not vouch for.
 */

type Env = { PLATFORM_SECRET: string };
const SECRET = 'platform-secret-value-32-bytes-min';
const CONNECT = permissionKey.parse('bureau:connect');
const CONNECT_STATE = { connectStateKey: 'connect-state-key-of-its-own-32-chars', platformSecret: SECRET };
const ORIGIN = 'https://app.substrat.net';
const RETURN = 'https://books.bureau.example/clients/42';

const bureauMod = {
  manifest: moduleManifest.parse({
    id: '@test/bureau',
    version: '1.0.0',
    kernelContract: '^0.0.1',
    permissions: [{ key: 'bureau:connect', description: 'connect a client company' }],
    events: { emits: [], consumes: [] },
    migrations: { journalDir: './migrations', compatibleFrom: '1.0.0' },
    attachmentTargets: [],
    entitlementKey: 'bureau',
  }),
  migrations: [],
  ...undeclaredOperations('a test fixture, built to drive the host rather than declared', {
    'bureau/connect': (async (ctx, input: ConnectProviderRequest) => {
      assertAllowed(await ctx.check(CONNECT));
      return requestConnect(ctx, input);
    }) as OperationHandler<never, unknown>,
  }),
};

describe('a consent round asked for by writing (#3374)', () => {
  let dir: string;
  let host: SqliteScopeHost;
  let client: VerticalClient;
  const staff = platformActorId.parse(ulid());
  const actor = platformActorId.parse(ulid());
  const t1 = tenantId.parse(ulid());
  const s1 = scopeId.parse(ulid());
  const sibling = scopeId.parse(ulid()); // the same tenant's other scope
  const t2 = tenantId.parse(ulid());
  const s2 = scopeId.parse(ulid());
  const clerk = principalId.parse(ulid());

  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), 'substrat-connect-request-'));
    host = new SqliteScopeHost({ dir, secretBox: webCryptoSecretBox('k', new Uint8Array(32).fill(5)) });
    host.registerModule(bureauMod);
    for (const [t, slug] of [[t1, 'bureau'], [t2, 'other']] as const) {
      await host.admin.createTenant(staff, { id: t, slug: `${slug}-${ulid().toLowerCase()}`, name: slug });
      await host.admin.grantEntitlement(staff, t, 'bureau');
      await host.admin.defineRole(staff, t, { key: 'clerk', permissions: [CONNECT], source: 'vertical' });
    }
    for (const [t, s] of [[t1, s1], [t1, sibling], [t2, s2]] as const) {
      await host.provisionScope(staff, { tenantId: t, scopeId: s, vertical: 'bureau-books' });
      await host.admin.activateScope(staff, t, s);
      await host.admin.assignRole(staff, { principalId: clerk, roleKey: 'clerk', node: { tenantId: t, scopeId: s } });
    }
    await host.admin.bindHostname(staff, { hostname: 'books.bureau.example', tenantId: t1, scopeId: s1, surface: 'app', region: null, canonical: true });
    await host.admin.bindHostname(staff, { hostname: 'other.example', tenantId: t2, scopeId: s2, surface: 'app', region: null, canonical: true });

    // The real platform surface over the host, and the client the control plane reaches it with.
    const app = new Hono<{ Bindings: Env }>();
    mountPlatformSurface<Env>(app, {
      platformSecret: (env) => env.PLATFORM_SECRET,
      hostFor: () => host as unknown as VerticalScopeHost,
      roles: [],
      ownerRoleKey: 'clerk',
    });
    client = new VerticalClient({
      fetch: ((input: RequestInfo, init?: RequestInit) => app.request(input, init, { PLATFORM_SECRET: SECRET })) as typeof fetch,
      platformSecret: SECRET,
    });
  });

  afterAll(async () => {
    await host.close();
    rmSync(dir, { recursive: true, force: true });
  });

  const ask = async (request: ConnectProviderRequest, t = t1, s = s1): Promise<string> =>
    (await host.getScope(clerk, t, s)).invoke<string>('bureau/connect', request);

  const deps = (over: Partial<ConnectRequestRedeemDeps> = {}, through: ConnectRequestClient = client): ConnectRequestRedeemDeps => ({
    host,
    actor,
    clientFor: async () => through,
    options: { connectOrigin: ORIGIN, connectState: CONNECT_STATE, flows: { fortnox: { startPath: '/api/integrations/fortnox/connect' } } },
    ...over,
  });

  const intent = async (id: string, s = s1, t = t1) => (await host.listPlatformRequestHistory(t, s)).find((r) => r.id === id)!;

  it('starts the round as the person whose operation asked, and spends the request', async () => {
    const id = await ask({ provider: 'fortnox', subjectRef: 'client-42', returnUrl: RETURN, ttlSeconds: 600 });
    const answer = await redeemConnectRequest(deps(), { tenantId: t1, scopeId: s1, requestId: id });
    expect(answer.started).toBe(true);
    const location = new URL(answer.started ? answer.location : '');
    expect(`${location.origin}${location.pathname}`).toBe(`${ORIGIN}/api/integrations/fortnox/connect`);
    const requested = await intent(id);
    const claim = await verifyConnectState(CONNECT_STATE, location.searchParams.get('token') ?? '', Date.now());
    expect(claim).toMatchObject({
      tenantId: t1,
      scopeId: s1,
      vertical: 'bureau-books',
      provider: 'fortnox',
      // The kernel's stamp on the row, not anything a harness said.
      principal: clerk,
      returnUrl: RETURN,
      subjectRef: 'client-42',
      // Counted from the press of the button, not from the redirect.
      exp: Date.parse(requested.requestedAt) + 600_000,
    });
    expect(requested.status).toBe('done');
    // The state is a capability: it never lands on the row.
    expect(JSON.stringify(requested.result)).not.toContain(location.searchParams.get('token'));
  });

  it('refuses a replay of a request already redeemed', async () => {
    const id = await ask({ provider: 'fortnox' });
    const ids = { tenantId: t1, scopeId: s1, requestId: id };
    expect((await redeemConnectRequest(deps(), ids)).started).toBe(true);
    expect(await redeemConnectRequest(deps(), ids)).toEqual({ started: false, refusal: 'connect_unknown', status: 404, location: null });
  });

  it('lets exactly one of two racing visits start the round', async () => {
    const id = await ask({ provider: 'fortnox' });
    const ids = { tenantId: t1, scopeId: s1, requestId: id };
    let n = 0;
    const answers = await Promise.all([
      redeemConnectRequest(deps({ nonce: () => `visit-${++n}` }), ids),
      redeemConnectRequest(deps({ nonce: () => `visit-${++n}` }), ids),
    ]);
    expect(answers.filter((a) => a.started)).toHaveLength(1);
  });

  it('finds a request only under the tenant and scope that wrote it', async () => {
    const id = await ask({ provider: 'fortnox' });
    for (const ids of [
      { tenantId: t1, scopeId: sibling, requestId: id },
      { tenantId: t2, scopeId: s1, requestId: id },
      { tenantId: t2, scopeId: s2, requestId: id },
    ]) {
      expect(await redeemConnectRequest(deps(), ids)).toMatchObject({ started: false, refusal: 'connect_unknown', location: null });
    }
    // A wrong URL spends nothing: the right one still starts the round.
    expect((await intent(id)).status).toBe('pending');
    expect((await redeemConnectRequest(deps(), { tenantId: t1, scopeId: s1, requestId: id })).started).toBe(true);
  });

  it('refuses a request past its expiry, returning to the vertical on its vouched-for return URL', async () => {
    const id = await ask({ provider: 'fortnox', subjectRef: 'client-7', returnUrl: RETURN, ttlSeconds: 60 });
    const answer = await redeemConnectRequest(deps({ now: () => Date.now() + 61_000 }), { tenantId: t1, scopeId: s1, requestId: id });
    expect(answer).toEqual({
      started: false,
      refusal: 'connect_expired',
      status: 410,
      location: `${RETURN}?error=connect_expired&subjectRef=client-7`,
    });
    expect((await intent(id)).status).toBe('failed');
  });

  it('never redirects to a return URL this scope does not answer on, and starts no round for it', async () => {
    // Another tenant's real hostname: the request parses, the hostname map refuses it.
    const id = await ask({ provider: 'fortnox', returnUrl: 'https://other.example/steal' });
    const answer = await redeemConnectRequest(deps(), { tenantId: t1, scopeId: s1, requestId: id });
    expect(answer).toEqual({ started: false, refusal: 'connect_refused', status: 400, location: null });
    expect((await intent(id)).status).toBe('failed');
  });

  it('starts no round for a request whose requester is not a person', async () => {
    const id = await ask({ provider: 'fortnox', returnUrl: RETURN });
    // As a schedule or a consumer would stamp it: a system actor, not a principal.
    const asSystem: ConnectRequestClient = {
      getPendingPlatformRequest: async (t, s, rid) => {
        const r = await client.getPendingPlatformRequest(t, s, rid);
        return (r && { ...r, requestedBy: { system: '@test/bureau' } }) as never;
      },
      listPlatformRequestHistory: (...a) => client.listPlatformRequestHistory(...a),
      settlePlatformRequest: (...a) => client.settlePlatformRequest(...a),
    };
    const answer = await redeemConnectRequest(deps({}, asSystem), { tenantId: t1, scopeId: s1, requestId: id });
    expect(answer).toMatchObject({ started: false, refusal: 'connect_refused', status: 403 });
    expect((await intent(id)).status).toBe('failed');
  });

  it('never tells a person nothing was spent once the request may have been', async () => {
    const id = await ask({ provider: 'fortnox', subjectRef: 'client-9', returnUrl: RETURN });
    // The settle lands, then the deployment stops answering before the read-back.
    const lost: ConnectRequestClient = {
      getPendingPlatformRequest: (...a) => client.getPendingPlatformRequest(...a),
      listPlatformRequestHistory: async () => {
        throw new Error('the deployment stopped answering');
      },
      settlePlatformRequest: (...a) => client.settlePlatformRequest(...a),
    };
    const answer = await redeemConnectRequest(deps({}, lost), { tenantId: t1, scopeId: s1, requestId: id });
    expect(answer).toEqual({
      started: false,
      refusal: 'connect_interrupted',
      status: 503,
      location: `${RETURN}?error=connect_interrupted&subjectRef=client-9`,
    });
    expect((await intent(id)).status).toBe('done');
  });

  it('spends nothing when this deployment cannot run a round', async () => {
    const id = await ask({ provider: 'fortnox' });
    const answer = await redeemConnectRequest(
      deps({ options: { connectOrigin: ORIGIN, flows: { fortnox: { startPath: '/x' } } } }),
      { tenantId: t1, scopeId: s1, requestId: id },
    );
    expect(answer).toMatchObject({ started: false, refusal: 'connect_unavailable', status: 503 });
    expect((await intent(id)).status).toBe('pending');
  });

  it('refuses a malformed request in the operation that writes it', async () => {
    await expect(ask({ provider: 'fortnox', ttlSeconds: 86_400 })).rejects.toThrow();
  });

  it('the drain leaves a fresh request to the page, and settles an expired one without an operator headline', async () => {
    const tenant = tenantId.parse(ulid());
    const scope = scopeId.parse(ulid());
    await host.admin.createTenant(staff, { id: tenant, slug: `drain-${ulid().toLowerCase()}`, name: 'drain' });
    await host.admin.grantEntitlement(staff, tenant, 'bureau');
    await host.admin.defineRole(staff, tenant, { key: 'clerk', permissions: [CONNECT], source: 'vertical' });
    await host.provisionScope(staff, { tenantId: tenant, scopeId: scope, vertical: 'bureau-books' });
    await host.admin.activateScope(staff, tenant, scope);
    await host.admin.assignRole(staff, { principalId: clerk, roleKey: 'clerk', node: { tenantId: tenant, scopeId: scope } });
    const id = await ask({ provider: 'fortnox', ttlSeconds: 60 }, tenant, scope);
    const headlines: unknown[] = [];
    const drain = (now: number) =>
      drainScopePlatformRequests(
        client,
        { tenantId: tenant, scopeId: scope, vertical: 'bureau-books', scope: { kind: 'app', forkedFrom: null }, lifecycle: { scope: 'active', tenant: 'active' } },
        { [CONNECT_PROVIDER_KIND]: connectRequestDrainHandler({ now: () => now }) },
        { recordFailure: (entry) => headlines.push(entry) },
      );
    await drain(Date.now());
    expect((await intent(id, scope, tenant)).status).toBe('pending');
    await drain(Date.now() + 61_000);
    expect((await intent(id, scope, tenant)).status).toBe('failed');
    expect(headlines).toEqual([]);
  });

  it('builds the page URL from the control plane origin and the three ids', () => {
    expect(connectRequestUrl('https://console.substrat.net/', { tenantId: 'T', scopeId: 'S', requestId: 'R/../x' })).toBe(
      'https://console.substrat.net/connect-request/T/S/R%2F..%2Fx',
    );
  });
});

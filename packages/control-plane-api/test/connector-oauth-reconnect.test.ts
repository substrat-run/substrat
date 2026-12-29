import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { SqliteScopeHost } from '@substrat-run/adapter-sqlite';
import { ulid, webCryptoSecretBox } from '@substrat-run/kernel';
import { platformActorId, scopeId, tenantId, verticalConnectorDeclaration, type ScopeId, type TenantId } from '@substrat-run/contracts';
import {
  CONNECTOR_OAUTH_LAPSED_REASON,
  completeConnectorOAuthRound,
  createControlPlaneApi,
  DEV_ACTOR_HEADER,
  relayConnectionUpsert,
  signConnectState,
  startConnectorOAuthRound,
  UNSAFE_devPlatformActorAuth,
  verifyConnectState,
  type ConnectorOAuthCompleteDeps,
  type ConnectUrlRelayOptions,
} from '../src/index.js';

/**
 * #4806: a team's connection whose sign-in at the provider has ended is connected again from the dashboard.
 * The round is the app's own with the connection it renews in its signed state, so it renews that connection
 * for the account it holds and can make no other. Driven from the route to the callback's store, on a real
 * directory; the provider is a fake.
 */
const PROVIDER = 'acme.hub';
const SLUG = 'acme-code';
const KEYS = { connectStateKey: 'k'.repeat(48) };
const START = 'https://cp.example/connect-oauth/start';
const ACCOUNT_OF: Record<string, string> = { 'access-1': 'user-42', 'access-2': 'user-42', 'access-other': 'user-77' };

const declaration = verticalConnectorDeclaration.parse({
  provider: PROVIDER,
  label: 'Hub',
  description: 'A code host a person signs in to.',
  fields: [{ key: 'accessToken', label: 'Access token', secret: true, sentTo: { hosts: ['api.hub.example'] }, injectAs: { as: 'bearer' } }],
  grants: [],
  events: [],
  sweeps: true,
  binds: false,
  dispatches: false,
  credential: 'injected',
  oauth: { authorizeUrl: 'https://hub.example/authorize', tokenUrl: 'https://hub.example/token', scopes: ['repo'], accessField: 'accessToken' },
});

describe("reconnecting an app connector's lapsed sign-in (#4806)", () => {
  let dir: string;
  let host: SqliteScopeHost;
  const staff = platformActorId.parse(ulid());
  let t: TenantId;
  let app: ScopeId;
  let elsewhere: ScopeId;

  const mint: ConnectUrlRelayOptions = {
    connectOrigin: 'https://app.example',
    connectState: KEYS,
    flows: {},
    appOAuth: { startUrl: START, declares: async (provider) => provider === PROVIDER },
  };
  const reconnect = async (connection: string, body: Record<string, unknown> = {}, connectorReconnect: ConnectUrlRelayOptions | undefined = mint) =>
    createControlPlaneApi({ host, authenticate: UNSAFE_devPlatformActorAuth(), ...(connectorReconnect ? { connectorReconnect } : {}) }).request(
      `/tenants/${t}/connections/${connection}/reconnect`,
      { method: 'POST', headers: { [DEV_ACTOR_HEADER]: staff, 'content-type': 'application/json' }, body: JSON.stringify({ scopeId: app, requestedBy: 'person-2', ...body }) },
    );

  /** The browser's walk from a signed state to the callback's store, the provider answering `token`. */
  async function walk(state: string, token: string) {
    const deps: ConnectorOAuthCompleteDeps = {
      connectState: KEYS,
      publicOrigin: 'https://cp.example',
      verticalOf: async () => SLUG,
      declarationOf: async () => ({ declaration }),
      client: () => ({ clientId: 'cid', clientSecret: 'client-secret-value', authorizeHost: 'hub.example', tokenHost: 'hub.example' }),
      now: () => Date.now(),
      fetch: async () => Response.json({ access_token: token, refresh_token: `refresh-of-${token}` }),
      store: async ({ renews, ...input }) => {
        const result = await relayConnectionUpsert(host, staff, input, {
          declarationOf: async () => ({ declaration }),
          probeCandidate: async (_provider, secret) => ({ ok: true as const, accountRef: ACCOUNT_OF[secret.accessToken ?? ''] ?? null }),
          accountFromProbe: () => true,
          oauthRound: true,
          ...(renews !== undefined ? { renews } : {}),
        });
        return { account: result.probe?.accountRef ?? null };
      },
    };
    const start = await startConnectorOAuthRound(deps, state);
    return completeConnectorOAuthRound(deps, { state, code: 'the-code', error: null, cookieHeader: (start as { cookie: string }).cookie.split(';')[0]! });
  }

  const rows = () => host.admin.listConnections(staff, { tenantId: t });
  const secretOf = async (account: string) => (await host.admin.openConnection(t, SLUG, PROVIDER, account))?.secret.accessToken;
  const lapse = (id: string) => host.admin.recordConnectionUse(id as never, { ok: false, error: CONNECTOR_OAUTH_LAPSED_REASON }, { tenantId: t });
  const stateOf = (url: string) => new URL(url).searchParams.get('token')!;

  /** The team's connection to user-42, as the app's own round made it. */
  async function connected(): Promise<string> {
    const state = await signConnectState(KEYS, { tenantId: t, scopeId: app, vertical: SLUG, provider: PROVIDER, principal: 'person-1', exp: Date.now() + 600_000 });
    expect(await walk(state, 'access-1')).toMatchObject({ kind: 'connected' });
    return (await rows())[0]!.id;
  }

  beforeEach(async () => {
    dir = mkdtempSync(join(tmpdir(), 'connector-oauth-reconnect-'));
    host = new SqliteScopeHost({ dir, secretBox: webCryptoSecretBox('k', new Uint8Array(32).fill(7)) });
    t = tenantId.parse(ulid());
    app = scopeId.parse(ulid());
    elsewhere = scopeId.parse(ulid());
    await host.admin.createTenant(staff, { id: t, slug: 'acme', name: 'Acme' });
    for (const [scope, slug] of [[app, SLUG], [elsewhere, 'acme-other']] as const) {
      await host.admin.registerVertical(staff, { slug, name: slug, source: 'builtin' });
      await host.provisionScope(staff, { tenantId: t, scopeId: scope, jurisdiction: 'eu', vertical: slug });
      await host.admin.activateScope(staff, t, scope);
    }
  });
  afterEach(async () => {
    await host.close();
    rmSync(dir, { recursive: true, force: true });
  });

  it('renews the connection in place for the account it holds, as the person who asked', async () => {
    const id = await connected();
    await lapse(id);
    const res = await reconnect(id);
    expect(res.status, await res.clone().text()).toBe(200);
    const { url } = (await res.json()) as { url: string };
    expect(url.startsWith(`${START}?token=`)).toBe(true);
    expect(await verifyConnectState(KEYS, stateOf(url), Date.now())).toMatchObject({ renews: id, principal: 'person-2', scopeId: app });

    expect(await walk(stateOf(url), 'access-2')).toMatchObject({ kind: 'connected' });
    expect(await rows()).toMatchObject([{ id, status: 'active', externalAccountRef: 'user-42' }]);
    expect(await secretOf('user-42')).toBe('access-2');
  });

  it('stores nothing for another account, connected already or not, and nothing once the connection is gone', async () => {
    const id = await connected();
    await lapse(id);
    const state = stateOf(((await (await reconnect(id)).json()) as { url: string }).url);
    const refused = { kind: 'page', status: 409, refusal: 'oauth_other_account' };
    expect(await walk(state, 'access-other')).toMatchObject(refused);
    expect(await rows()).toMatchObject([{ id, status: 'error' }]);

    // The other account connected in its own right: its credential is not rotated by this round either.
    const own = await signConnectState(KEYS, { tenantId: t, scopeId: app, vertical: SLUG, provider: PROVIDER, principal: 'person-1', exp: Date.now() + 600_000 });
    await walk(own, 'access-other');
    const before = (await rows()).map((r) => [r.id, r.status]);
    expect(await walk(state, 'access-other')).toMatchObject(refused);
    expect((await rows()).map((r) => [r.id, r.status])).toEqual(before);

    await host.admin.revokeConnection(staff, id as never, { tenantId: t });
    expect(await walk(state, 'access-2')).toMatchObject(refused);
    expect((await rows()).map((r) => r.externalAccountRef)).toEqual(['user-77']);
  });

  it("mints nothing for a live sign-in, a scope's own connection, another app's scope or an unknown id, nor where rounds are off", async () => {
    const id = await connected();
    expect((await reconnect(id)).status).toBe(409);
    await lapse(id);
    expect((await reconnect(id, { scopeId: elsewhere })).status).toBe(404);
    expect((await reconnect(id, { requestedBy: '' })).status).toBe(400);
    expect((await reconnect(ulid())).status).toBe(404);
    const off = createControlPlaneApi({ host, authenticate: UNSAFE_devPlatformActorAuth() });
    expect((await off.request(`/tenants/${t}/connections/${id}/reconnect`, { method: 'POST', headers: { [DEV_ACTOR_HEADER]: staff } })).status).toBe(404);

    const own = ulid();
    await host.admin.createConnection(staff, {
      id: own as never, tenantId: t, vertical: SLUG, provider: PROVIDER, label: 'Own', externalAccountRef: 'user-9', scopes: [], secret: { accessToken: 'x' }, ownerScopeId: app,
    });
    await lapse(own);
    const refused = await reconnect(own);
    expect(refused.status).toBe(409);
    expect(await refused.text()).toContain('from inside the app');
  });

  it('refuses a state whose renewal is malformed or carries what no renewal is minted with', async () => {
    const claim = { tenantId: t, scopeId: app, vertical: SLUG, provider: PROVIDER, principal: 'p', exp: Date.now() + 60_000 };
    for (const bad of [{ renews: '' }, { renews: 7 as never }, { renews: 'c', owner: 'scope' as const }, { renews: 'c', linkId: 'l' }]) {
      expect(await verifyConnectState(KEYS, await signConnectState(KEYS, { ...claim, ...bad }), Date.now())).toBeNull();
    }
  });
});

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { SqliteScopeHost } from '@substrat-run/adapter-sqlite';
import { assertAllowed, ulid, undeclaredOperations, webCryptoSecretBox, type ModuleRegistration, type OperationHandler } from '@substrat-run/kernel';
import {
  CONNECTOR_OAUTH_ACCESS_EXPIRES_KEY,
  CONNECTOR_OAUTH_REFRESH_KEY,
  connectionId as connectionIdOf,
  moduleManifest,
  permissionKey,
  platformActorId,
  scopeId,
  tenantId,
  verticalConnectorBindingKey,
  verticalConnectorDeclaration,
  type ConnectorCallRequest,
  type ConnectorOAuthClient,
  type ScopeId,
  type TenantId,
} from '@substrat-run/contracts';
import {
  ConnectionRelayError,
  completeConnectorOAuthRound,
  receiveConnectorWebhook,
  refreshConnectorOAuth,
  relayConnectionUpsert,
  signConnectState,
  startConnectorOAuthRound,
  type ConnectorOAuthCompleteDeps,
  type VerticalConnectorDeps,
} from '../src/index.js';

/**
 * #5269: an app-defined connector that declares both `oauth` and `webhook`. The consent round writes the
 * access token and its `_oauth_*` keys; a person types the webhook's signing secret. Each write keeps the
 * other half of the connection it renews as it is, takes nothing of the other half from its own input, and
 * never reads another connection.
 */
const PROVIDER = 'acme.hub';
const SLUG = 'acme-code';
const LAND = permissionKey.parse('hub:land');
const NOW = Date.parse('2026-12-24T12:00:00.000Z');
const KEYS = { connectStateKey: 'k'.repeat(48) };
const CLIENT: ConnectorOAuthClient = { clientId: 'cid', clientSecret: 'client-secret-value', authorizeHost: 'hub.example', tokenHost: 'hub.example' };
const SECRET = 'whsec-typed';

const enc = new TextEncoder();
async function signed(secret: string, body: string): Promise<Headers> {
  const key = await crypto.subtle.importKey('raw', enc.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const mac = [...new Uint8Array(await crypto.subtle.sign('HMAC', key, enc.encode(body)))].map((x) => x.toString(16).padStart(2, '0')).join('');
  return new Headers({ 'x-hub-signature-256': `sha256=${mac}`, 'x-github-event': 'push' });
}

const declaration = verticalConnectorDeclaration.parse({
  provider: PROVIDER,
  label: 'Hub',
  description: 'A code host whose app is signed into and calls back.',
  fields: [
    { key: 'accessToken', label: 'Access token', secret: true, sentTo: { hosts: ['api.hub.example'] }, injectAs: { as: 'bearer' } },
    { key: 'signingSecret', label: 'Webhook secret', secret: true, sentTo: { hosts: [] } },
  ],
  grants: [],
  events: [],
  sweeps: true,
  binds: false,
  dispatches: false,
  credential: 'injected',
  oauth: { authorizeUrl: 'https://hub.example/authorize', tokenUrl: 'https://hub.example/token', scopes: ['repo'], accessField: 'accessToken' },
  webhook: { scheme: 'github', secretField: 'signingSecret' },
});

/** The same provider declaring `oauth` alone: its credential is written whole, by one writer at a time too. */
const oauthOnly = verticalConnectorDeclaration.parse({ ...declaration, fields: [declaration.fields[0]], webhook: undefined });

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
    'hub/land': (async (ctx) => {
      assertAllowed(await ctx.check(LAND));
      return { ok: true };
    }) as OperationHandler<never, unknown>,
  }),
};

describe('a connector declaring both oauth and webhook (#5269)', () => {
  let dir: string;
  let host: SqliteScopeHost;
  const staff = platformActorId.parse(ulid());
  let t: TenantId;
  let a: ScopeId;
  let calls: ConnectorCallRequest[];
  /** What the token endpoint answers: the account each access token belongs to is the probe's answer. */
  let tokenAnswer: Record<string, unknown>;
  const ACCOUNT_OF: Record<string, string> = { 'access-1': 'user-42', 'access-2': 'user-42', 'access-other': 'user-77' };

  /** The clock the write lease is judged by. */
  let clock = NOW;
  /** What the app's serving version declares. */
  let declared = declaration;
  /** Run inside a typed write's window, between reading the half it keeps and writing (its probe). */
  let duringTypedProbe: (() => Promise<void>) | undefined;
  const relayOptions = {
    declarationOf: async () => ({ declaration: declared }),
    probeCandidate: async (_provider: string, secret: Record<string, string>) => {
      if (secret.signingSecret && duringTypedProbe) {
        const run = duringTypedProbe;
        duringTypedProbe = undefined;
        await run();
      }
      return { ok: true as const, accountRef: ACCOUNT_OF[secret.accessToken ?? ''] ?? null };
    },
    now: () => clock,
  };

  /** One consent round, start to callback, stored through the relay as the worker stores it. */
  async function round(answer: Record<string, unknown>) {
    tokenAnswer = answer;
    const deps: ConnectorOAuthCompleteDeps = {
      connectState: KEYS,
      publicOrigin: 'https://cp.example',
      verticalOf: async () => SLUG,
      declarationOf: async () => ({ declaration: declared }),
      client: () => CLIENT,
      now: () => NOW,
      fetch: async () => Response.json(tokenAnswer),
      store: async (input) => {
        const result = await relayConnectionUpsert(host, staff, input, { ...relayOptions, accountFromProbe: () => true, oauthRound: true });
        return { account: result.probe?.accountRef ?? null };
      },
    };
    const state = await signConnectState(KEYS, { tenantId: t, scopeId: a, vertical: SLUG, provider: PROVIDER, principal: 'person-1', exp: NOW + 600_000 });
    const start = await startConnectorOAuthRound(deps, state);
    const cookieHeader = (start as { cookie: string }).cookie.split(';')[0]!;
    return completeConnectorOAuthRound(deps, { state, code: 'the-code', error: null, cookieHeader });
  }

  /** A person typing into the connection's fields, as the platform's form hands them to the relay. */
  const paste = (secret: Record<string, string>, externalAccountRef?: string) =>
    relayConnectionUpsert(host, staff, { tenantId: t, scopeId: a, provider: PROVIDER, secret, createdBy: 'person-1', ...(externalAccountRef ? { externalAccountRef } : {}) }, relayOptions);

  const rows = async () => host.admin.listConnections(staff, { tenantId: t });
  const secretOf = async (account?: string) => (await host.admin.openConnection(t, SLUG, PROVIDER, account))?.secret;

  const webhookDeps = (): VerticalConnectorDeps => ({
    host,
    actor: staff,
    now: () => new Date(NOW).toISOString(),
    resolve: async ({ scopeId: scope }) => ({ declaration, target: { deploymentRef: 'ref-serving', slug: SLUG, tenantId: t, scopeId: scope, hosts: ['api.hub.example'] } }),
    call: async (_target, request) => {
      calls.push(request);
      return { status: 200, body: { ok: true, result: { scopes: [], more: false }, state: [], uses: [] } };
    },
  });
  async function deliver(connectionId: string, secret: string) {
    const body = `{"n":"${ulid()}"}`;
    return receiveConnectorWebhook(webhookDeps(), { connectionId, body: enc.encode(body), headers: await signed(secret, body) });
  }

  beforeEach(async () => {
    dir = mkdtempSync(join(tmpdir(), 'connector-oauth-webhook-'));
    t = tenantId.parse(ulid());
    a = scopeId.parse(ulid());
    calls = [];
    clock = NOW;
    declared = declaration;
    duringTypedProbe = undefined;
    host = new SqliteScopeHost({ dir, secretBox: webCryptoSecretBox('k', new Uint8Array(32).fill(7)) });
    host.registerModule(hub);
    await host.admin.createTenant(staff, { id: t, slug: 'acme', name: 'Acme' });
    await host.admin.grantEntitlement(staff, t, 'hub');
    await host.admin.registerVertical(staff, { slug: SLUG, name: 'Acme Code', source: 'builtin' });
    await host.provisionScope(staff, { tenantId: t, scopeId: a, jurisdiction: 'eu', vertical: SLUG });
    await host.admin.activateScope(staff, t, a);
  });

  afterEach(async () => {
    await host.close();
    rmSync(dir, { recursive: true, force: true });
  });

  it('stores no signing secret on a first round, even when the provider answers with a key of its name', async () => {
    expect(await round({ access_token: 'access-1', refresh_token: 'refresh-1', expires_in: 3600, signingSecret: 'from-the-provider' })).toMatchObject({ kind: 'connected' });
    expect(await secretOf('user-42')).toEqual({ accessToken: 'access-1', [CONNECTOR_OAUTH_REFRESH_KEY]: 'refresh-1', [CONNECTOR_OAUTH_ACCESS_EXPIRES_KEY]: '2026-12-24T13:00:00.000Z' });
  });

  it('refuses a webhook for a round-made connection with no signing secret, calling nothing, and verifies it once the secret is typed', async () => {
    await round({ access_token: 'access-1', refresh_token: 'refresh-1' });
    const id = (await rows())[0]!.id;
    expect(await deliver(id, SECRET)).toMatchObject({ status: 404, log: expect.stringContaining('holds no signing secret') });
    expect(calls).toEqual([]);

    await paste({ signingSecret: SECRET }, 'user-42');
    await host.admin.grantToConnection(staff, { connectionId: id, permission: LAND, node: { tenantId: t, scopeId: a }, grantedBy: staff });
    await host.admin.putConnectorState(id, verticalConnectorBindingKey(a), { scopeId: a, operation: 'hub/land', permission: LAND, options: {}, declared: {}, boundAt: new Date(NOW).toISOString() });
    const verified = await deliver(id, SECRET);
    expect(verified).toMatchObject({ status: 200, run: expect.any(Function) });
    await verified.run!();
    // The app is handed neither half: the token is injected at the exit, the signing secret is the platform's.
    expect(calls).toHaveLength(1);
    expect(calls[0]!.role === 'webhook' && calls[0]!.connection.secret).toEqual({});
  });

  it('keeps the access token and its oauth keys when the signing secret is typed, and the secret when a round renews the connection', async () => {
    await round({ access_token: 'access-1', refresh_token: 'refresh-1', expires_in: 3600 });
    await paste({ signingSecret: SECRET }, 'user-42');
    expect(await secretOf('user-42')).toEqual({
      accessToken: 'access-1',
      [CONNECTOR_OAUTH_REFRESH_KEY]: 'refresh-1',
      [CONNECTOR_OAUTH_ACCESS_EXPIRES_KEY]: '2026-12-24T13:00:00.000Z',
      signingSecret: SECRET,
    });

    await round({ access_token: 'access-2', refresh_token: 'refresh-2', signingSecret: 'from-the-provider' });
    expect(await rows()).toHaveLength(1);
    expect(await secretOf('user-42')).toEqual({ accessToken: 'access-2', [CONNECTOR_OAUTH_REFRESH_KEY]: 'refresh-2', signingSecret: SECRET });
  });

  it("keeps a secret typed for an account before that account's first round, on the connection the round renews", async () => {
    await paste({ signingSecret: SECRET }, 'user-42');
    await round({ access_token: 'access-1' });
    expect(await rows()).toHaveLength(1);
    expect(await secretOf('user-42')).toEqual({ accessToken: 'access-1', signingSecret: SECRET });
  });

  it('keeps nothing of a row no account owns when a round adopts it, so no later round of another account inherits it', async () => {
    await host.admin.createConnection(staff, { id: connectionIdOf.parse(ulid()), tenantId: t, vertical: SLUG, provider: PROVIDER, label: 'Hub', scopes: [], secret: { signingSecret: SECRET } });
    await round({ access_token: 'access-1' });
    expect(await rows()).toHaveLength(1);
    expect(await secretOf()).toEqual({ accessToken: 'access-1' });
  });

  it("never carries one connection's signing secret to a round for another account, nor accepts its webhook there", async () => {
    await round({ access_token: 'access-1' });
    await paste({ signingSecret: SECRET }, 'user-42');
    await round({ access_token: 'access-other' });
    expect(await secretOf('user-77')).toEqual({ accessToken: 'access-other' });
    const other = (await rows()).find((c) => c.externalAccountRef === 'user-77')!;
    expect(await deliver(other.id, SECRET)).toMatchObject({ status: 404 });
    expect(calls).toEqual([]);
  });

  it.each([
    ['the access token', { signingSecret: SECRET, accessToken: 'pasted' }],
    ['the refresh token', { signingSecret: SECRET, [CONNECTOR_OAUTH_REFRESH_KEY]: 'pasted' }],
  ])('refuses a typed credential naming %s, naming why, and leaves the connection as it was', async (_what, secret) => {
    await round({ access_token: 'access-1', refresh_token: 'refresh-1' });
    const before = await secretOf('user-42');
    await expect(paste(secret, 'user-42')).rejects.toThrow(expect.objectContaining({ status: 400, message: expect.stringMatching(/consent round/) }));
    expect(await secretOf('user-42')).toEqual(before);
  });

  it('refuses a typed signing secret naming no account, with or without a connection, and makes no row', async () => {
    const refusal = { status: 409, message: expect.stringMatching(/externalAccountRef/) };
    const first = await paste({ signingSecret: SECRET }).catch((e: unknown) => e);
    expect(first).toBeInstanceOf(ConnectionRelayError);
    expect(first).toMatchObject(refusal);
    await round({ access_token: 'access-1' });
    expect(await paste({ signingSecret: SECRET }).catch((e: unknown) => e)).toMatchObject(refusal);
    expect(await rows()).toHaveLength(1);
  });

  it("makes a connection of its own for a typed secret naming another account, leaving the first account's as it was", async () => {
    await round({ access_token: 'access-1' });
    const before = await secretOf('user-42');
    await paste({ signingSecret: 'whsec-other' }, 'user-77');
    expect(await rows()).toHaveLength(2);
    expect(await secretOf('user-77')).toEqual({ signingSecret: 'whsec-other' });
    expect(await secretOf('user-42')).toEqual(before);
  });

  it("keeps the round's half alone from a round's own input, whatever else it carries", async () => {
    const roundWrite = (secret: Record<string, string>) =>
      relayConnectionUpsert(host, staff, { tenantId: t, scopeId: a, provider: PROVIDER, secret, createdBy: 'person-1' }, { ...relayOptions, accountFromProbe: () => true, oauthRound: true });
    await roundWrite({ accessToken: 'access-1', signingSecret: 'from-the-input' });
    expect(await secretOf('user-42')).toEqual({ accessToken: 'access-1' });
    await paste({ signingSecret: SECRET }, 'user-42');
    await roundWrite({ accessToken: 'access-2', signingSecret: 'from-the-input' });
    expect(await secretOf('user-42')).toEqual({ accessToken: 'access-2', signingSecret: SECRET });
  });

  it("renews one account's connection beside another's, keeping each account's own secret", async () => {
    await round({ access_token: 'access-1' });
    await paste({ signingSecret: SECRET }, 'user-42');
    await round({ access_token: 'access-other' });
    await paste({ signingSecret: 'whsec-other' }, 'user-77');
    await round({ access_token: 'access-2' });
    expect(await secretOf('user-42')).toEqual({ accessToken: 'access-2', signingSecret: SECRET });
    expect(await secretOf('user-77')).toEqual({ accessToken: 'access-other', signingSecret: 'whsec-other' });
  });

  describe('two writes to one connection at once', () => {
    const busy = { status: 503, message: expect.stringMatching(/being written by another call/) };
    /** Holds the first write inside its window (between its read and its write) until the second has run. */
    function gate() {
      let open!: () => void;
      let reach!: () => void;
      const opened = new Promise<void>((r) => (open = r));
      const arrived = new Promise<void>((r) => (reach = r));
      return { pause: async () => { reach(); await opened; }, arrived, open };
    }
    /** A refresh of account user-42's token: `fetch` answers the token request; `afterReread` runs between its last read and its write. */
    async function refresh(fetch: () => Promise<Response>, afterReread?: () => Promise<void>) {
      const row = (await rows()).find((c) => c.externalAccountRef === 'user-42')!;
      const read = async () => (await host.admin.openConnection(t, SLUG, PROVIDER, 'user-42'))?.secret as Record<string, string> | undefined;
      let reads = 0;
      return refreshConnectorOAuth(
        {
          admin: host.admin,
          actor: staff,
          reopen: async () => {
            const now = await read();
            // The second read is the one just before the write: after the lease and the provider's answer.
            if (++reads === 2 && afterReread) await afterReread();
            return now;
          },
          client: () => CLIENT,
          fetch,
          now: () => clock,
        },
        { tenantId: t, vertical: SLUG, provider: PROVIDER, connectionId: row.id, oauth: declared.oauth!, secret: (await read())! },
      );
    }
    const renewal = async () => Response.json({ access_token: 'access-renewed', refresh_token: 'refresh-renewed', expires_in: 3600 });

    it('a typed secret first, a round inside its window: the round is refused, and the typed write keeps the token it read', async () => {
      await round({ access_token: 'access-1', refresh_token: 'refresh-1' });
      const g = gate();
      duringTypedProbe = g.pause;
      const typed = paste({ signingSecret: SECRET }, 'user-42');
      await g.arrived;
      expect(await round({ access_token: 'access-2', refresh_token: 'refresh-2' })).toMatchObject({ kind: 'page', refusal: 'oauth_store_failed', status: 503 });
      g.open();
      await typed;
      expect(await secretOf('user-42')).toEqual({ accessToken: 'access-1', [CONNECTOR_OAUTH_REFRESH_KEY]: 'refresh-1', signingSecret: SECRET });
      await round({ access_token: 'access-2', refresh_token: 'refresh-2' });
      expect(await secretOf('user-42')).toEqual({ accessToken: 'access-2', [CONNECTOR_OAUTH_REFRESH_KEY]: 'refresh-2', signingSecret: SECRET });
    });

    it('a round first, a typed secret inside its window: the typed secret is refused, and the round drops nothing', async () => {
      await round({ access_token: 'access-1', refresh_token: 'refresh-1' });
      await paste({ signingSecret: SECRET }, 'user-42');
      const g = gate();
      const open = host.admin.openConnection.bind(host.admin);
      vi.spyOn(host.admin, 'openConnection').mockImplementationOnce(async (...args) => {
        const read = await open(...args);
        await g.pause();
        return read;
      });
      const renewing = round({ access_token: 'access-2', refresh_token: 'refresh-2' });
      await g.arrived;
      vi.restoreAllMocks();
      expect(await paste({ signingSecret: 'whsec-new' }, 'user-42').catch((e: unknown) => e)).toMatchObject(busy);
      g.open();
      expect(await renewing).toMatchObject({ kind: 'connected' });
      expect(await secretOf('user-42')).toEqual({ accessToken: 'access-2', [CONNECTOR_OAUTH_REFRESH_KEY]: 'refresh-2', signingSecret: SECRET });
    });

    it('a typed secret first, a refresh inside its window: the refresh asks the provider nothing', async () => {
      await round({ access_token: 'access-1', refresh_token: 'refresh-1', expires_in: 1 });
      const g = gate();
      duringTypedProbe = g.pause;
      const typed = paste({ signingSecret: SECRET }, 'user-42');
      await g.arrived;
      const asked = vi.fn(renewal);
      expect(await refresh(asked)).toMatchObject({ ok: false, status: 503 });
      expect(asked).not.toHaveBeenCalled();
      g.open();
      await typed;
      expect(await secretOf('user-42')).toMatchObject({ accessToken: 'access-1', [CONNECTOR_OAUTH_REFRESH_KEY]: 'refresh-1', signingSecret: SECRET });
      expect(await refresh(renewal)).toMatchObject({ ok: true });
      expect(await secretOf('user-42')).toMatchObject({ accessToken: 'access-renewed', [CONNECTOR_OAUTH_REFRESH_KEY]: 'refresh-renewed', signingSecret: SECRET });
    });

    it('a refresh first, a typed secret inside its window: the typed secret is refused, and the refresh writes over only what it read', async () => {
      await round({ access_token: 'access-1', refresh_token: 'refresh-1', expires_in: 1 });
      const g = gate();
      const renewing = refresh(async () => {
        await g.pause();
        return renewal();
      });
      await g.arrived;
      expect(await paste({ signingSecret: SECRET }, 'user-42').catch((e: unknown) => e)).toMatchObject(busy);
      g.open();
      expect(await renewing).toMatchObject({ ok: true });
      expect(await secretOf('user-42')).toEqual(expect.objectContaining({ accessToken: 'access-renewed', [CONNECTOR_OAUTH_REFRESH_KEY]: 'refresh-renewed' }));
      await paste({ signingSecret: SECRET }, 'user-42');
      expect(await secretOf('user-42')).toMatchObject({ accessToken: 'access-renewed', signingSecret: SECRET });
    });

    it('a typed write that outlived its lease writes nothing, and leaves the newer token', async () => {
      await round({ access_token: 'access-1', refresh_token: 'refresh-1' });
      const g = gate();
      duringTypedProbe = g.pause;
      const typed = paste({ signingSecret: SECRET }, 'user-42').catch((e: unknown) => e);
      await g.arrived;
      clock += 31_000;
      await round({ access_token: 'access-2', refresh_token: 'refresh-2' });
      g.open();
      expect(await typed).toMatchObject(busy);
      expect(await secretOf('user-42')).toEqual({ accessToken: 'access-2', [CONNECTOR_OAUTH_REFRESH_KEY]: 'refresh-2' });
    });

    // A first write has no connection to lease yet. The directory keeps one live connection per account, so the
    // second of two first writes for one account is answered as busy, and the first's half is kept whole.
    const raced = { status: 503, message: expect.stringMatching(/connected by another call at the same moment; try again/) };

    it("a typed secret first, an account's first round inside its window: the typed write is refused, retryable, and the round's token is kept", async () => {
      const g = gate();
      duringTypedProbe = g.pause;
      const typed = paste({ signingSecret: SECRET }, 'user-42').catch((e: unknown) => e);
      await g.arrived;
      expect(await round({ access_token: 'access-1', refresh_token: 'refresh-1' })).toMatchObject({ kind: 'connected' });
      g.open();
      const refused = await typed;
      expect(refused).toBeInstanceOf(ConnectionRelayError);
      expect(refused).toMatchObject(raced);
      expect(await rows()).toHaveLength(1);
      expect(await secretOf('user-42')).toEqual({ accessToken: 'access-1', [CONNECTOR_OAUTH_REFRESH_KEY]: 'refresh-1' });
      await paste({ signingSecret: SECRET }, 'user-42');
      expect(await secretOf('user-42')).toEqual({ accessToken: 'access-1', [CONNECTOR_OAUTH_REFRESH_KEY]: 'refresh-1', signingSecret: SECRET });
    });

    it("an account's first round, a typed secret inside its window: the round is refused, retryable, and the typed secret is kept", async () => {
      const g = gate();
      const create = host.admin.createConnection.bind(host.admin);
      vi.spyOn(host.admin, 'createConnection').mockImplementationOnce(async (...args) => {
        await g.pause();
        return create(...args);
      });
      const connecting = round({ access_token: 'access-1', refresh_token: 'refresh-1' });
      await g.arrived;
      await paste({ signingSecret: SECRET }, 'user-42');
      g.open();
      expect(await connecting).toMatchObject({ kind: 'page', refusal: 'oauth_store_failed', status: 503 });
      expect(await rows()).toHaveLength(1);
      expect(await secretOf('user-42')).toEqual({ signingSecret: SECRET });
      await round({ access_token: 'access-1', refresh_token: 'refresh-1' });
      expect(await secretOf('user-42')).toEqual({ accessToken: 'access-1', [CONNECTOR_OAUTH_REFRESH_KEY]: 'refresh-1', signingSecret: SECRET });
    });

    it("passes a first write's own failure on unchanged when no connection of its account was made meanwhile, or when looking for one fails", async () => {
      const failure = new Error('the directory could not write');
      vi.spyOn(host.admin, 'createConnection').mockRejectedValueOnce(failure);
      expect(await paste({ signingSecret: SECRET }, 'user-42').catch((e: unknown) => e)).toBe(failure);

      const list = host.admin.listConnections.bind(host.admin);
      vi.spyOn(host.admin, 'createConnection').mockImplementationOnce(async () => {
        vi.spyOn(host.admin, 'listConnections').mockRejectedValueOnce(new Error('the lookup failed too'));
        throw failure;
      });
      expect(await paste({ signingSecret: SECRET }, 'user-42').catch((e: unknown) => e)).toBe(failure);
      vi.restoreAllMocks();
      expect(await list(staff, { tenantId: t })).toEqual([]);
    });

    it('two first writes for different accounts each make their own connection', async () => {
      const g = gate();
      duringTypedProbe = g.pause;
      const typed = paste({ signingSecret: 'whsec-other' }, 'user-77');
      await g.arrived;
      await round({ access_token: 'access-1' });
      g.open();
      await typed;
      expect(await rows()).toHaveLength(2);
      expect(await secretOf('user-77')).toEqual({ signingSecret: 'whsec-other' });
      expect(await secretOf('user-42')).toEqual({ accessToken: 'access-1' });
    });

    it('an oauth-only reconnect between a refresh\'s last read and its write is refused, so the refresh never writes over it', async () => {
      declared = oauthOnly;
      await round({ access_token: 'access-1', refresh_token: 'refresh-1', expires_in: 1 });
      const g = gate();
      const renewing = refresh(renewal, g.pause);
      await g.arrived;
      expect(await round({ access_token: 'access-2', refresh_token: 'refresh-2' })).toMatchObject({ kind: 'page', refusal: 'oauth_store_failed', status: 503 });
      g.open();
      expect(await renewing).toMatchObject({ ok: true });
      expect(await secretOf('user-42')).toMatchObject({ accessToken: 'access-renewed' });
      await round({ access_token: 'access-2', refresh_token: 'refresh-2' });
      expect(await secretOf('user-42')).toMatchObject({ accessToken: 'access-2', [CONNECTOR_OAUTH_REFRESH_KEY]: 'refresh-2' });
    });
  });
});

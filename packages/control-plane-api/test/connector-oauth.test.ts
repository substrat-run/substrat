import { describe, expect, it } from 'vitest';
import {
  CONNECTOR_OAUTH_ACCESS_EXPIRES_KEY,
  CONNECTOR_OAUTH_REFRESH_KEY,
  CONNECTOR_OAUTH_REFRESH_LEASE_KEY,
  CONNECTOR_OAUTH_REFRESH_LEASE_MS,
  CONNECTOR_OAUTH_TOKEN_DEADLINE_MS,
  connectionId,
  pkceChallenge,
  tenantId,
  type ConnectorOAuth,
  type ConnectorOAuthClient,
} from '@substrat-run/contracts';
import {
  completeConnectorOAuthRound,
  refreshConnectorOAuth,
  signConnectState,
  startConnectorOAuthRound,
  type ConnectorOAuthCompleteDeps,
  type ConnectorOAuthRefreshDeps,
} from '../src/index.js';

/**
 * #4806: the consent round and token refresh the platform runs for an app-defined connector. The
 * directory reads and the store are fakes; the state is the platform's real signed connect state.
 */
const KEYS = { connectStateKey: 'k'.repeat(48) };
const NOW = Date.parse('2026-12-24T10:00:00.000Z');
const TENANT = '01JZ00000000000000000000T1';
const SCOPE = '01JZ00000000000000000000S1';
const PROVIDER = 'acme.hub';
const RETURN = 'https://app.acme.example/settings';
const OAUTH: ConnectorOAuth = {
  authorizeUrl: 'https://hub.example/login/oauth/authorize',
  tokenUrl: 'https://hub.example/login/oauth/access_token',
  scopes: ['repo'],
  accessField: 'accessToken',
};
const CLIENT: ConnectorOAuthClient = { clientId: 'cid', clientSecret: 'client-secret-value', authorizeHost: 'hub.example', tokenHost: 'hub.example' };

const stateFor = (over: Record<string, unknown> = {}) =>
  signConnectState(KEYS, { tenantId: TENANT, scopeId: SCOPE, vertical: 'acme-docs', provider: PROVIDER, principal: 'person-1', returnUrl: RETURN, exp: NOW + 600_000, ...over });

function roundDeps(over: Partial<ConnectorOAuthCompleteDeps> = {}) {
  const requests: Request[] = [];
  const stored: unknown[] = [];
  const logged: string[] = [];
  const deps: ConnectorOAuthCompleteDeps = {
    connectState: KEYS,
    publicOrigin: 'https://cp.example',
    verticalOf: async (t, s) => (t === TENANT && s === SCOPE ? 'acme-docs' : null),
    declarationOf: async (provider) => (provider === PROVIDER ? { declaration: { label: 'Hub', oauth: OAUTH } } : { refused: 'not declared' }),
    client: (vertical, provider) => (vertical === 'acme-docs' && provider === PROVIDER ? CLIENT : null),
    now: () => NOW,
    fetch: async (request) => {
      requests.push(request);
      return Response.json({ access_token: 'access-value', refresh_token: 'refresh-value', expires_in: 28800 });
    },
    store: async (input) => {
      stored.push(input);
      return { account: 'user-42' };
    },
    log: (line) => logged.push(JSON.stringify(line)),
    ...over,
  };
  return { deps, requests, stored, logged };
}

/** The browser's half: the cookie the start set, as the callback's `Cookie` header. */
const cookieHeaderOf = (setCookie: string | undefined) => setCookie!.split(';')[0]!;

describe('startConnectorOAuthRound', () => {
  it('sends the browser to the declared page with the exact redirect, and keeps the PKCE verifier in a cookie for this state', async () => {
    const { deps } = roundDeps();
    const state = await stateFor();
    const page = await startConnectorOAuthRound(deps, state);
    expect(page.kind).toBe('redirect');
    if (page.kind !== 'redirect') return;
    const url = new URL(page.location);
    expect(url.origin + url.pathname).toBe(OAUTH.authorizeUrl);
    expect(url.searchParams.get('redirect_uri')).toBe('https://cp.example/connect-oauth/callback');
    expect(url.searchParams.get('state')).toBe(state);
    expect(url.searchParams.get('code_challenge_method')).toBe('S256');
    expect(page.cookie).toMatch(/^__Host-substrat-oa-[A-Za-z0-9]+=[A-Za-z0-9_-]{43}; Path=\/; Max-Age=900; HttpOnly; Secure; SameSite=Lax$/);
    const verifier = cookieHeaderOf(page.cookie).split('=')[1]!;
    expect(url.searchParams.get('code_challenge')).toBe(await pkceChallenge(verifier));
  });

  it('starts no round for a forged state, or a client approved for other hosts than the connector names', async () => {
    const { deps } = roundDeps();
    expect(await startConnectorOAuthRound(deps, `${await stateFor()}x`)).toEqual({ kind: 'page', status: 403, refusal: 'oauth_invalid' });
    const elsewhere = roundDeps({ client: () => ({ ...CLIENT, tokenHost: 'other.example' }) });
    const page = await startConnectorOAuthRound(elsewhere.deps, await stateFor());
    expect(page).toEqual({ kind: 'redirect', location: `${RETURN}?error=oauth_refused` });
  });
});

describe('completeConnectorOAuthRound', () => {
  async function started() {
    const world = roundDeps();
    const state = await stateFor({ owner: 'scope' });
    const start = await startConnectorOAuthRound(world.deps, state);
    return { ...world, state, cookieHeader: cookieHeaderOf((start as { cookie: string }).cookie) };
  }

  it('exchanges the code with the verifier at the declared endpoint and stores the token as the person, for the scope', async () => {
    const { deps, requests, stored, logged, state, cookieHeader } = await started();
    const page = await completeConnectorOAuthRound(deps, { state, code: 'the-code', error: null, cookieHeader });
    expect(page).toEqual({ kind: 'redirect', location: `${RETURN}?connected=1&account=user-42`, cookie: expect.stringContaining('Max-Age=0') });
    expect(requests).toHaveLength(1);
    expect(requests[0]!.url).toBe(OAUTH.tokenUrl);
    expect(requests[0]!.redirect).toBe('manual');
    const sent = Object.fromEntries(new URLSearchParams(await requests[0]!.text()));
    expect(sent).toEqual({
      grant_type: 'authorization_code',
      code: 'the-code',
      redirect_uri: 'https://cp.example/connect-oauth/callback',
      code_verifier: cookieHeader.split('=')[1],
      client_id: 'cid',
      client_secret: 'client-secret-value',
    });
    expect(stored).toEqual([
      {
        tenantId: TENANT,
        scopeId: SCOPE,
        provider: PROVIDER,
        label: 'Hub',
        secret: { accessToken: 'access-value', [CONNECTOR_OAUTH_REFRESH_KEY]: 'refresh-value', [CONNECTOR_OAUTH_ACCESS_EXPIRES_KEY]: '2026-12-24T18:00:00.000Z' },
        scopes: ['repo'],
        createdBy: 'person-1',
        owner: 'scope',
      },
    ]);
    expect(logged).toEqual([]);
  });

  it('refuses a code that arrives in another browser, before it is spent', async () => {
    const { deps, requests, stored, state } = await started();
    const page = await completeConnectorOAuthRound(deps, { state, code: 'the-code', error: null, cookieHeader: 'other=1' });
    expect(page).toMatchObject({ kind: 'redirect', location: `${RETURN}?error=oauth_unpaired` });
    expect(requests).toEqual([]);
    expect(stored).toEqual([]);
  });

  it('stores nothing when the provider refuses the code, and logs its error code without a value', async () => {
    const { deps, stored, logged, state, cookieHeader } = await started();
    deps.fetch = async () => Response.json({ error: 'bad_verification_code', error_description: 'the-code is wrong' });
    const page = await completeConnectorOAuthRound(deps, { state, code: 'the-code', error: null, cookieHeader });
    expect(page).toMatchObject({ kind: 'redirect', location: `${RETURN}?error=oauth_exchange_failed` });
    expect(stored).toEqual([]);
    expect(logged).toEqual([JSON.stringify({ event: 'connector-oauth.exchange-refused', provider: PROVIDER, error: 'bad_verification_code' })]);
  });
});

describe('refreshConnectorOAuth', () => {
  const ID = connectionId.parse('01JZ00000000000000000000C7');
  const DUE = { accessToken: 'old', [CONNECTOR_OAUTH_REFRESH_KEY]: 'rt-1', [CONNECTOR_OAUTH_ACCESS_EXPIRES_KEY]: '2026-12-24T09:59:00.000Z' };

  /** A connection's sealed credential and connector state, with the directory's compare-and-swap. */
  function world(answer: () => Response, over: { lease?: unknown } = {}) {
    let secret: Record<string, string> = { ...DUE };
    const state = new Map<string, string>();
    if (over.lease !== undefined) state.set(CONNECTOR_OAUTH_REFRESH_LEASE_KEY, JSON.stringify(over.lease));
    const requests: Request[] = [];
    const uses: unknown[] = [];
    const logged: string[] = [];
    let release: () => void = () => {};
    const gate = new Promise<void>((r) => (release = r));
    const deps: ConnectorOAuthRefreshDeps = {
      actor: 'platform:test' as never,
      admin: {
        getConnectorState: async (_id, key) => (state.has(key) ? JSON.parse(state.get(key)!) : undefined),
        // As the directory does it: `undefined` inserts only where no row is, and a `null` value is kept as a row.
        swapConnectorState: async (_id, key, expected, value) => {
          const held = state.has(key) ? state.get(key) : undefined;
          if (held !== (expected === undefined ? undefined : JSON.stringify(expected))) return false;
          state.set(key, JSON.stringify(value ?? null));
          return true;
        },
        updateConnectionSecret: async (_actor, _id, next) => {
          secret = { ...next };
        },
        recordConnectionUse: async (_id, outcome) => {
          uses.push(outcome);
        },
      },
      reopen: async () => secret,
      client: () => CLIENT,
      now: () => NOW,
      fetch: async (request) => {
        requests.push(request);
        await gate;
        return answer();
      },
      log: (line) => logged.push(JSON.stringify(line)),
    };
    const input = { tenantId: tenantId.parse(TENANT), vertical: 'acme-docs', provider: PROVIDER, connectionId: ID, oauth: OAUTH };
    return { deps, input, requests, uses, logged, release, secret: () => secret, state };
  }

  it('asks the provider once for two callers at a time, and the second is told to retry', async () => {
    const w = world(() => Response.json({ access_token: 'new', refresh_token: 'rt-2', expires_in: 3600 }));
    const first = refreshConnectorOAuth(w.deps, { ...w.input, secret: w.secret() });
    const second = await refreshConnectorOAuth(w.deps, { ...w.input, secret: w.secret() });
    expect(second).toEqual({ ok: false, status: 503, reason: `the ${PROVIDER} token is being renewed; try again in a moment` });
    w.release();
    const renewed = { accessToken: 'new', [CONNECTOR_OAUTH_REFRESH_KEY]: 'rt-2', [CONNECTOR_OAUTH_ACCESS_EXPIRES_KEY]: '2026-12-24T11:00:00.000Z' };
    expect(await first).toEqual({ ok: true, secret: renewed });
    expect(w.requests).toHaveLength(1);
    expect(Object.fromEntries(new URLSearchParams(await w.requests[0]!.text()))).toMatchObject({ grant_type: 'refresh_token', refresh_token: 'rt-1' });
    expect(w.state.get(CONNECTOR_OAUTH_REFRESH_LEASE_KEY)).toBe('null');
    // The retry takes the released lease, finds the renewed token and asks nobody.
    expect(await refreshConnectorOAuth(w.deps, { ...w.input, secret: DUE })).toEqual({ ok: true, secret: renewed });
    expect(w.requests).toHaveLength(1);
    expect(w.state.get(CONNECTOR_OAUTH_REFRESH_LEASE_KEY)).toBe('null');
  });

  it('takes over a lease whose holder ran out', async () => {
    const w = world(() => Response.json({ access_token: 'new', expires_in: 3600 }), { lease: { until: NOW - 1, holder: 'gone' } });
    w.release();
    expect(await refreshConnectorOAuth(w.deps, { ...w.input, secret: w.secret() })).toMatchObject({ ok: true, secret: { accessToken: 'new', [CONNECTOR_OAUTH_REFRESH_KEY]: 'rt-1' } });
  });

  it('lapses the grant when the provider says it is gone: the refresh token goes, and the health says to connect again', async () => {
    const w = world(() => Response.json({ error: 'bad_refresh_token' }));
    w.release();
    const answer = await refreshConnectorOAuth(w.deps, { ...w.input, secret: w.secret() });
    expect(answer).toMatchObject({ ok: false, status: 409 });
    expect(w.secret()).toEqual({ accessToken: 'old', [CONNECTOR_OAUTH_ACCESS_EXPIRES_KEY]: DUE[CONNECTOR_OAUTH_ACCESS_EXPIRES_KEY] });
    expect(w.uses).toEqual([{ ok: false, error: expect.stringContaining('connect it again') }]);
    expect(w.logged.join()).not.toMatch(/rt-1|old|client-secret-value/);
    // Nothing retries a dead grant.
    expect(await refreshConnectorOAuth(w.deps, { ...w.input, secret: w.secret() })).toMatchObject({ ok: false, status: 409 });
    expect(w.requests).toHaveLength(1);
  });

  it('leaves the credential as it is on any other error', async () => {
    const w = world(() => Response.json({ error: 'invalid_client' }, { status: 401 }));
    w.release();
    expect(await refreshConnectorOAuth(w.deps, { ...w.input, secret: w.secret() })).toMatchObject({ ok: false, status: 503 });
    expect(w.secret()).toEqual(DUE);
    expect(w.uses).toEqual([]);
  });
});

/** The lease and the write-back on a real directory: what the fakes above stand in for. */
describe('refreshConnectorOAuth on the SQLite host', () => {
  it('renews twice in a row, taking the released lease, and writes the token back sealed', async () => {
    const { mkdtempSync, rmSync } = await import('node:fs');
    const { tmpdir } = await import('node:os');
    const { join } = await import('node:path');
    const { SqliteScopeHost } = await import('@substrat-run/adapter-sqlite');
    const { ulid, webCryptoSecretBox } = await import('@substrat-run/kernel');
    const { platformActorId } = await import('@substrat-run/contracts');
    const dir = mkdtempSync(join(tmpdir(), 'substrat-oauth-refresh-'));
    const host = new SqliteScopeHost({ dir, secretBox: webCryptoSecretBox('k1', new Uint8Array(32).fill(7)) });
    try {
      const staff = platformActorId.parse(ulid());
      const t = tenantId.parse(ulid());
      const id = connectionId.parse(ulid());
      await host.admin.createTenant(staff, { id: t, slug: 'acme', name: 'Acme' });
      const due = (n: number) => ({ accessToken: `old-${n}`, [CONNECTOR_OAUTH_REFRESH_KEY]: `rt-${n}`, [CONNECTOR_OAUTH_ACCESS_EXPIRES_KEY]: '2026-12-24T09:59:00.000Z' });
      await host.admin.createConnection(staff, { id, tenantId: t, vertical: 'acme-docs', provider: PROVIDER, label: 'Hub', scopes: [], secret: due(1) });
      let issued = 0;
      const deps: ConnectorOAuthRefreshDeps = {
        admin: host.admin,
        actor: staff,
        reopen: async () => (await host.admin.openConnection(t, 'acme-docs', PROVIDER))?.secret as Record<string, string> | undefined,
        client: () => CLIENT,
        now: () => NOW,
        fetch: async () => Response.json({ access_token: `new-${++issued}`, refresh_token: `rt-${issued + 1}`, expires_in: 60 }),
      };
      const input = { tenantId: t, vertical: 'acme-docs', provider: PROVIDER, connectionId: id, oauth: OAUTH };
      expect(await refreshConnectorOAuth(deps, { ...input, secret: due(1) })).toMatchObject({ ok: true, secret: { accessToken: 'new-1' } });
      // Expiring within the skew, so it is due again at once: the second renewal needs the lease the first released.
      expect(await refreshConnectorOAuth(deps, { ...input, secret: due(2) })).toMatchObject({ ok: true, secret: { accessToken: 'new-2', [CONNECTOR_OAUTH_REFRESH_KEY]: 'rt-3' } });
      expect((await host.admin.openConnection(t, 'acme-docs', PROVIDER))?.secret).toMatchObject({ accessToken: 'new-2', [CONNECTOR_OAUTH_REFRESH_KEY]: 'rt-3' });
      expect(issued).toBe(2);
    } finally {
      await host.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

/**
 * The review of #5222: a token host slower than the lease. A second caller takes the lease over and
 * renews; the first caller's answer arrives after, and must write nothing over the second's secret.
 */
describe('refreshConnectorOAuth when the lease is outlived', () => {
  const ID = connectionId.parse('01JZ00000000000000000000C8');
  const DUE = { accessToken: 'old', [CONNECTOR_OAUTH_REFRESH_KEY]: 'rt-1', [CONNECTOR_OAUTH_ACCESS_EXPIRES_KEY]: '2026-12-24T09:59:00.000Z' };

  function race() {
    let clock = NOW;
    let secret: Record<string, string> = { ...DUE };
    const state = new Map<string, string>();
    const writes: Record<string, string>[] = [];
    // Each token request takes the next answer; the first one waits until it is let go.
    const answers: { gate: Promise<void>; response: () => Response }[] = [];
    const deps: ConnectorOAuthRefreshDeps = {
      actor: 'platform:test' as never,
      admin: {
        getConnectorState: async (_id, key) => (state.has(key) ? JSON.parse(state.get(key)!) : undefined),
        swapConnectorState: async (_id, key, expected, value) => {
          const held = state.has(key) ? state.get(key) : undefined;
          if (held !== (expected === undefined ? undefined : JSON.stringify(expected))) return false;
          state.set(key, JSON.stringify(value ?? null));
          return true;
        },
        updateConnectionSecret: async (_actor, _id, next) => {
          writes.push({ ...next });
          secret = { ...next };
        },
        recordConnectionUse: async () => {},
      },
      reopen: async () => secret,
      client: () => CLIENT,
      now: () => clock,
      fetch: async () => {
        const next = answers.shift()!;
        await next.gate;
        return next.response();
      },
    };
    const input = { tenantId: tenantId.parse(TENANT), vertical: 'acme-docs', provider: PROVIDER, connectionId: ID, oauth: OAUTH };
    return { deps, input, answers, writes, advance: (ms: number) => (clock += ms), secret: () => secret, reconnect: (next: Record<string, string>) => (secret = { ...next }) };
  }

  it.each([
    ['refuses the reused refresh token', () => Response.json({ error: 'invalid_grant' })],
    ['renews it too', () => Response.json({ access_token: 'late', refresh_token: 'rt-late', expires_in: 3600 })],
  ])('writes nothing from the slow caller when its token host %s after the lease moved on', async (_why, late) => {
    const w = race();
    let letGo: () => void = () => {};
    w.answers.push({ gate: new Promise<void>((r) => (letGo = r)), response: late });
    w.answers.push({ gate: Promise.resolve(), response: () => Response.json({ access_token: 'fresh', refresh_token: 'rt-2', expires_in: 3600 }) });
    const slow = refreshConnectorOAuth(w.deps, { ...w.input, secret: DUE });
    await new Promise((r) => setTimeout(r, 0));
    w.advance(31_000);
    const second = await refreshConnectorOAuth(w.deps, { ...w.input, secret: DUE });
    expect(second).toMatchObject({ ok: true, secret: { accessToken: 'fresh', [CONNECTOR_OAUTH_REFRESH_KEY]: 'rt-2' } });
    letGo();
    expect(await slow).toMatchObject({ ok: false, status: 503 });
    expect(w.writes).toHaveLength(1);
    expect(w.secret()).toMatchObject({ accessToken: 'fresh', [CONNECTOR_OAUTH_REFRESH_KEY]: 'rt-2' });
  });

  it.each([
    ['refuses the old refresh token', () => Response.json({ error: 'invalid_grant' })],
    ['renews the old grant', () => Response.json({ access_token: 'late', refresh_token: 'rt-late', expires_in: 3600 })],
  ])('keeps a reconnect made while its token host was asked, when the host %s', async (_why, late) => {
    const w = race();
    let letGo: () => void = () => {};
    w.answers.push({ gate: new Promise<void>((r) => (letGo = r)), response: late });
    const slow = refreshConnectorOAuth(w.deps, { ...w.input, secret: DUE });
    await new Promise((r) => setTimeout(r, 0));
    // The consent round stores the reconnected account's credential without the lease.
    const reconnected = { accessToken: 'reconnected', [CONNECTOR_OAUTH_REFRESH_KEY]: 'rt-new', [CONNECTOR_OAUTH_ACCESS_EXPIRES_KEY]: '2026-12-24T11:00:00.000Z' };
    w.reconnect(reconnected);
    letGo();
    expect(await slow).toEqual({ ok: true, secret: reconnected });
    expect(w.writes).toHaveLength(0);
    expect(w.secret()).toEqual(reconnected);
  });

  it('gives up on a token host that does not answer well inside the lease, and writes nothing', async () => {
    const w = race();
    w.answers.push({ gate: new Promise<void>(() => {}), response: () => Response.json({}) });
    expect(await refreshConnectorOAuth({ ...w.deps, deadlineMs: 20 }, { ...w.input, secret: DUE })).toMatchObject({ ok: false, status: 503 });
    expect(w.writes).toEqual([]);
    expect(CONNECTOR_OAUTH_TOKEN_DEADLINE_MS * 3).toBeLessThanOrEqual(CONNECTOR_OAUTH_REFRESH_LEASE_MS);
  });

  it('gives up on a code exchange that does not answer in time, and stores nothing', async () => {
    const { deps, stored } = roundDeps({ fetch: () => new Promise<Response>(() => {}), deadlineMs: 20 });
    const state = await stateFor();
    const start = await startConnectorOAuthRound(deps, state);
    const page = await completeConnectorOAuthRound(deps, { state, code: 'c', error: null, cookieHeader: cookieHeaderOf((start as { cookie: string }).cookie) });
    expect(page).toMatchObject({ kind: 'redirect', location: `${RETURN}?error=oauth_exchange_failed` });
    expect(stored).toEqual([]);
  });
});

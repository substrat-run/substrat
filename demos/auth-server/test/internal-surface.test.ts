import { describe, it, expect, beforeEach } from 'vitest';
import { ulid } from '@substrat-run/kernel';
import app, { type Env } from '../src/routes.js';
import { ISSUER_CLOSED, type AuthServerStub, type ConfigEntry, type InstanceMeta } from '../src/do-contract.js';
import type { HealClaim, HealResult } from '../src/social-relay-heal.js';
import type { SocialRelayRefusal } from '../src/social-relay.js';
import { OUTSIDE_API_ENFORCED, SOCIAL_RELAY_DELIVERY_STALE, SOCIAL_RELAY_SECRET_NEEDED, SOCIAL_RELAY_SECRET_STALE, SOCIAL_RELAY_SELF_PROVEN_HEADER } from '@substrat-run/contracts';

/**
 * The platform + routing surface of the worker app (`src/routes.ts`), driven in node with a
 * fake `AUTH` namespace. This is the layer the 2026-07-25 incident lived in: a platform
 * `/internal/provision` call fell through to the SPA catch-all, returned 200 text/html,
 * and surfaced in the dashboard as "Provisioning failed — internal error". Everything
 * here pins the contract the control plane and router rely on:
 *
 *   - `/internal/*` ALWAYS answers JSON — the implemented verbs (provision, configure,
 *     tables, export, delete-scope) work, everything else is an honest 501, and nothing
 *     reaches the SPA fallback.
 *   - Provisioning is platform-secret gated and fails closed when unconfigured.
 *   - The issuer DO is per-scope behind the router, the fixed standalone name without
 *     one, and a present-but-wrong router assertion is a 400, never a fall-through.
 */

const PLATFORM_SECRET = 'test-platform-secret';
const ROUTER_SECRET = 'test-router-secret';

/** A fake AUTH namespace: `idFromName` is identity, `get` hands out recording stubs. */
function fakeAuth() {
  const provisioned: Array<{ doName: string; meta: InstanceMeta; config?: ConfigEntry[] }> = [];
  const configured: Array<{ doName: string; entries: ConfigEntry[] }> = [];
  const reconciled: string[] = [];
  const introspected: Array<{ doName: string; verb: string }> = [];
  const exported: string[] = [];
  const destroyed: string[] = [];
  const told: unknown[] = [];
  const touched: string[] = [];
  /** The paths the worker forwarded to the DO's `fetch` (the `/__*` control surface). */
  const forwarded: string[] = [];
  /** Preview-client verbs (#1704) that reached a DO, and what the next one answers. */
  const previewCalls: Array<{ doName: string; verb: string; input: unknown }> = [];
  const previewAnswer: { next: { ok: true; value: unknown } | { ok: false; status: 400 | 403 | 409; error: string } } = {
    next: { ok: true, value: { claimed: true } },
  };
  const rewindAnswer = { next: { ok: true, value: {} } as unknown };
  /** Platform sign-in's self-heal (#1544): how the admin API answers, claims made, results recorded. */
  const heal = { adminStatus: 200, claims: 0, recorded: [] as HealResult[] };
  /** Why the DO declines the next social relay entry (#3275), or null to apply it. */
  const relay = { refused: null as SocialRelayRefusal | null };
  const healClaim: HealClaim = { attempt: 'attempt-1', tenantId: 'tenant-a', scopeId: 'scope-a', hasClient: false, relayOrigin: null, providerIds: [] };
  const namespace = {
    idFromName: (name: string) => name,
    get(id: unknown): AuthServerStub {
      const doName = id as string;
      touched.push(doName);
      return {
        fetch: async (request: Request) => {
          // Path AND query — `/__client-options` forwards its `client_id` in the query string.
          const url = new URL(request.url);
          forwarded.push(`${url.pathname}${url.search}`);
          if (url.pathname.startsWith('/__admin') && heal.adminStatus !== 200) {
            return Response.json({ error: 'administrator role required' }, { status: heal.adminStatus });
          }
          if (url.pathname === '/__admin/social-relay/sync') return Response.json(healClaim);
          return Response.json({ ok: true, doName });
        },
        issuerState: async () => ({ needsSetup: true, signupEnabled: false, providers: [] }),
        provisionInstance: async (meta, config) => {
          provisioned.push({ doName, meta, ...(config ? { config } : {}) });
        },
        // What the real DO answers: the metadata a provision recorded, or null if none was.
        reconcileInstance: async () => {
          reconciled.push(doName);
          return provisioned.findLast((p) => p.doName === doName)?.meta ?? null;
        },
        setInstanceConfig: async (entries) => {
          configured.push({ doName, entries });
          return { socialRelayRefused: relay.refused };
        },
        introspectTables: async () => {
          introspected.push({ doName, verb: 'tables' });
          return [{ name: 'user', rowCount: 1, system: false }];
        },
        introspectTable: async (table, limit, offset) => {
          introspected.push({ doName, verb: `table:${table}` });
          if (table === 'no_such_table') throw new Error(`unknown table '${table}'`);
          return { table, columns: ['id'], rows: [['u1']], rowCount: 1, limit, offset };
        },
        exportDump: async () => {
          exported.push(doName);
          return [{ name: 'user', ddl: 'CREATE TABLE user (id TEXT)', columns: ['id'], rows: [['u1']] }];
        },
        destroyStorage: async () => {
          destroyed.push(doName);
        },
        checkPreviewClient: async (input) => {
          previewCalls.push({ doName, verb: 'check', input });
          return previewAnswer.next as never;
        },
        mintPreviewClient: async (input) => {
          previewCalls.push({ doName, verb: 'mint', input });
          return previewAnswer.next as never;
        },
        retirePreviewClients: async (input) => {
          previewCalls.push({ doName, verb: 'retire', input });
          return previewAnswer.next as never;
        },
        ensureMachineClient: async (input) => {
          previewCalls.push({ doName, verb: 'ensure-machine', input });
          return previewAnswer.next as never;
        },
        pauseMachineClient: async (input) => ({ ok: true, value: { clientId: input.appScopeId } }),
        removeMachineClient: async (input) => {
          previewCalls.push({ doName, verb: 'remove-machine', input });
          return previewAnswer.next as never;
        },
        ensureManagedClient: async (input) => {
          previewCalls.push({ doName, verb: 'ensure-managed', input });
          return previewAnswer.next as never;
        },
        pauseManagedClient: async (input) => ({ ok: true, value: { clientId: input.appScopeId } }),
        removeManagedClient: async (input) => {
          previewCalls.push({ doName, verb: 'remove-managed', input });
          return previewAnswer.next as never;
        },
        ensureStudioClient: async (input) => {
          previewCalls.push({ doName, verb: 'ensure-studio', input });
          return previewAnswer.next as never;
        },
        removeStudioClient: async (input) => {
          previewCalls.push({ doName, verb: 'remove-studio', input });
          return previewAnswer.next as never;
        },
        claimSocialRelayHeal: async () => (heal.claims++, healClaim),
        recordSocialRelayHeal: async (attempt, result) => {
          expect(attempt).toBe(healClaim.attempt);
          heal.recorded.push(result);
        },
        // The drain's verbs are driven against the real issuer object (`test/workerd/platform-requests.test.ts`).
        listPlatformRequests: async (_t, _s, broker) => (told.push(broker), []),
        listPlatformRequestHistory: async () => [],
        deliveryModeState: async () => ({ on: false, issuerMailLive: false }),
        settlePlatformRequest: async () => true,
        // Driven against the real issuer object (`test/workerd/issuer-rewind.test.ts`).
        rewindState: async () => rewindAnswer.next as never,
        rewindCheck: async () => rewindAnswer.next as never,
        rewindPoint: async () => rewindAnswer.next as never,
        rewindStart: async () => rewindAnswer.next as never,
        rewindSettle: async () => rewindAnswer.next as never,
        rewindEnd: async () => rewindAnswer.next as never,
      };
    },
  };
  return {
    namespace,
    told,
    provisioned,
    configured,
    reconciled,
    introspected,
    exported,
    destroyed,
    touched,
    forwarded,
    previewCalls,
    previewAnswer,
    rewindAnswer,
    heal,
    relay,
  };
}

let auth: ReturnType<typeof fakeAuth>;
let env: Env;

beforeEach(() => {
  auth = fakeAuth();
  env = { AUTH: auth.namespace, PLATFORM_SECRET, ROUTER_SECRET };
});

const provisionBody = () => ({
  tenantId: ulid(),
  scopeId: ulid(),
  owner: ulid(),
  slug: 'acme-auth',
  name: 'Acme Auth',
});

function provision(body: unknown, secret?: string): Promise<Response> {
  return Promise.resolve(app.request(
    '/internal/provision',
    {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        ...(secret ? { 'x-substrat-platform': secret } : {}),
      },
      body: JSON.stringify(body),
    },
    env,
  ));
}

it.each([
  ['POST', '/internal/provision', provisionBody],
  ['POST', '/internal/reconcile', () => ({ tenantId: ulid(), scopeId: ulid() })],
  ['POST', '/internal/configure', () => ({ scopeId: ulid(), entries: [{ key: 'A', value: '1' }] })],
  ['GET', `/internal/tables?scopeId=${ulid()}`, undefined],
  ['GET', `/internal/tables/user?scopeId=${ulid()}`, undefined],
  ['GET', `/internal/export?scopeId=${ulid()}`, undefined],
  ['POST', '/internal/delete-scope', () => ({ scopeId: ulid() })],
  ['POST', '/internal/preview-client/check', () => ({ tenantId: ulid(), scopeId: ulid(), parentScopeId: ulid(), parentRedirectUris: ['https://acme.test/callback'] })],
  ['POST', '/internal/preview-client', () => ({ tenantId: ulid(), scopeId: ulid(), parentScopeId: ulid(), parentRedirectUris: ['https://acme.test/callback'], previewScopeId: ulid(), redirectUri: 'https://acme.test/callback', postLogoutRedirectUri: 'https://acme.test/', clientName: 'Preview' })],
  ['DELETE', '/internal/preview-client', () => ({ tenantId: ulid(), scopeId: ulid(), previewScopeId: ulid() })],
  ['POST', '/internal/machine-client', () => ({ tenantId: ulid(), scopeId: ulid(), appScopeId: ulid(), clientName: 'Desk', scopes: ['read:users'] })],
  ['PATCH', '/internal/machine-client', () => ({ tenantId: ulid(), scopeId: ulid(), appScopeId: ulid(), paused: true })],
  ['DELETE', '/internal/machine-client', () => ({ tenantId: ulid(), scopeId: ulid(), appScopeId: ulid() })],
  ['POST', '/internal/managed-client', () => ({ tenantId: ulid(), scopeId: ulid(), appTenantId: ulid(), appScopeId: ulid(), hostname: 'acme.test', clientName: 'Acme' })],
  ['PATCH', '/internal/managed-client', () => ({ tenantId: ulid(), scopeId: ulid(), appTenantId: ulid(), appScopeId: ulid(), paused: true })],
  ['DELETE', '/internal/managed-client', () => ({ tenantId: ulid(), scopeId: ulid(), appTenantId: ulid(), appScopeId: ulid() })],
  ['POST', '/internal/studio-client', () => ({ tenantId: ulid(), scopeId: ulid(), appTenantId: ulid(), hostname: 'build.acme.test', clientName: 'Studio' })],
  ['DELETE', '/internal/studio-client', () => ({ tenantId: ulid(), scopeId: ulid(), appTenantId: ulid() })],
  ['GET', `/internal/issuer-rewind?tenantId=${ulid()}&scopeId=${ulid()}`, undefined],
  ['POST', '/internal/issuer-rewind/check', () => ({ tenantId: ulid(), scopeId: ulid(), pointId: ulid() })],
  ['POST', '/internal/issuer-rewind/point', () => ({ tenantId: ulid(), scopeId: ulid(), reason: 'staff' })],
  ['POST', '/internal/issuer-rewind/start', () => ({ tenantId: ulid(), scopeId: ulid(), rewindId: ulid(), pointId: ulid(), undoId: ulid() })],
  ['POST', '/internal/issuer-rewind/settle', () => ({ tenantId: ulid(), scopeId: ulid(), rewindId: ulid() })],
  ['POST', '/internal/issuer-rewind/end-everything', () => ({ tenantId: ulid(), scopeId: ulid() })],
] as const)('%s %s refuses a call without the platform secret before touching any DO', async (method, path, body) => {
  const res = await app.request(path, {
    method,
    headers: { 'content-type': 'application/json' },
    ...(body ? { body: JSON.stringify(body()) } : {}),
  }, env);
  expect(res.status).toBe(403);
  expect(auth.touched).toEqual([]);
});

it('answers a rewind as the issuer does, and 503 for any door of a closed one', async () => {
  const headers = { 'x-substrat-platform': PLATFORM_SECRET };
  const get = (path: string) => app.request(`${path}?tenantId=${ulid()}&scopeId=${ulid()}`, { headers }, env);
  expect((await get('/internal/issuer-rewind')).status).toBe(200);
  auth.rewindAnswer.next = Promise.reject(new Error('the object restarted'));
  expect((await get('/internal/issuer-rewind')).status).toBe(503);
  auth.rewindAnswer.next = { ok: false, status: 409, error: 'not to this point' };
  expect((await get('/internal/issuer-rewind')).status).toBe(409);
  const stub = auth.namespace.get('x');
  env.AUTH = { idFromName: (n) => n, get: () => ({ ...stub, introspectTables: async () => { throw new Error(ISSUER_CLOSED); } }) };
  expect((await get('/internal/tables')).status).toBe(503);
});

describe('/internal/provision (K-31)', () => {
  it('provisions the SCOPE-NAMED issuer DO and echoes the instance', async () => {
    const body = provisionBody();
    const res = await provision(body, PLATFORM_SECRET);
    expect(res.status).toBe(201);
    expect(await res.json()).toEqual({ tenantId: body.tenantId, scopeId: body.scopeId, owner: body.owner });
    expect(auth.provisioned).toEqual([
      { doName: body.scopeId, meta: { tenantId: body.tenantId, scopeId: body.scopeId, slug: body.slug, name: body.name } },
    ]);
  });

  it('is idempotent — a re-run converges instead of erroring', async () => {
    const body = provisionBody();
    expect((await provision(body, PLATFORM_SECRET)).status).toBe(201);
    expect((await provision(body, PLATFORM_SECRET)).status).toBe(201);
    expect(auth.provisioned).toHaveLength(2);
    expect(auth.provisioned[0]).toEqual(auth.provisioned[1]);
  });

  it('fails closed when the deployment has no platform secret configured', async () => {
    delete env.PLATFORM_SECRET;
    const res = await provision(provisionBody(), PLATFORM_SECRET);
    expect(res.status).toBe(403);
    expect(auth.provisioned).toHaveLength(0);
  });

  it('rejects a malformed body as a 400, before touching any DO', async () => {
    const res = await provision({ scopeId: 'not-a-ulid' }, PLATFORM_SECRET);
    expect(res.status).toBe(400);
    expect(auth.provisioned).toHaveLength(0);
  });

  it('carries provision-time config to the DO, so an instance arrives configured', async () => {
    const body = { ...provisionBody(), config: { ADMIN_EMAIL: 'root@acme.test', ADMIN_PASSWORD: 'super-secret-1' } };
    const installerSetup = { principal: body.owner, scopeId: body.scopeId, expiresAt: Date.now() + 60_000 };
    const res = await provision({ ...body, installerSetup }, PLATFORM_SECRET);
    expect(res.status).toBe(201);
    expect(auth.provisioned[0]?.config).toEqual([
      { key: 'ADMIN_EMAIL', value: 'root@acme.test' },
      { key: 'ADMIN_PASSWORD', value: 'super-secret-1' },
    ]);
  });
});

describe('/internal/reconcile (#1660 — the sweep\'s re-provision)', () => {
  const reconcile = (body: unknown, secret?: string) =>
    Promise.resolve(app.request(
      '/internal/reconcile',
      {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          ...(secret ? { 'x-substrat-platform': secret } : {}),
        },
        body: JSON.stringify(body),
      },
      env,
    ));

  it('reconciles the SCOPE-NAMED issuer DO of a provisioned install, and provisions nothing itself', async () => {
    const body = provisionBody();
    await provision(body, PLATFORM_SECRET);
    // The body a sweep sends: a tenant and a scope, no slug or name.
    const res = await reconcile({ tenantId: body.tenantId, scopeId: body.scopeId, entitlements: [] }, PLATFORM_SECRET);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ tenantId: body.tenantId, scopeId: body.scopeId });
    expect(auth.reconciled).toEqual([body.scopeId]);
    expect(auth.provisioned).toHaveLength(1);
  });

  it('answers 409 for an install its issuer never recorded, so the sweep writes no receipt for it', async () => {
    const res = await reconcile({ tenantId: ulid(), scopeId: ulid() }, PLATFORM_SECRET);
    expect(res.status).toBe(409);
    expect(auth.provisioned).toHaveLength(0);
  });
});

describe('/internal/configure (vertical-auth-detach.md §2.2)', () => {
  const configure = (body: unknown, secret?: string) =>
    Promise.resolve(app.request(
      '/internal/configure',
      {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          ...(secret ? { 'x-substrat-platform': secret } : {}),
        },
        body: JSON.stringify(body),
      },
      env,
    ));

  it('upserts entries into the SCOPE-NAMED issuer DO', async () => {
    const scope = ulid();
    const entries = [{ key: 'EMAIL_FROM', value: 'no-reply@acme.test' }];
    const res = await configure({ scopeId: scope, entries }, PLATFORM_SECRET);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ applied: 1, enforces: [OUTSIDE_API_ENFORCED] });
    expect(auth.configured).toEqual([{ doName: scope, entries }]);
  });

  it('answers a declined social relay entry as a 409 whose detail says why (#3275)', async () => {
    for (const refused of [SOCIAL_RELAY_SECRET_NEEDED, SOCIAL_RELAY_SECRET_STALE, SOCIAL_RELAY_DELIVERY_STALE] as const) {
      auth.relay.refused = refused;
      const res = await configure({ scopeId: ulid(), entries: [{ key: 'substrat:social-relay', value: '{}' }] }, PLATFORM_SECRET);
      expect(res.status).toBe(409);
      expect(await res.json()).toMatchObject({ code: 'conflict', detail: refused });
    }
  });

  it('answers an empty delivery with what it enforces and writes nothing (#4395)', async () => {
    const res = await configure({ scopeId: ulid(), entries: [] }, PLATFORM_SECRET);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ applied: 0, enforces: [OUTSIDE_API_ENFORCED] });
    expect(auth.configured).toHaveLength(0);
  });
});

describe('/internal/tables (§5.4 introspection — the dashboard Data tab)', () => {
  const get = (path: string, secret?: string) =>
    Promise.resolve(app.request(path, { headers: secret ? { 'x-substrat-platform': secret } : {} }, env));

  it('lists the SCOPE-NAMED issuer DO’s tables', async () => {
    const scope = ulid();
    const res = await get(`/internal/tables?scopeId=${scope}`, PLATFORM_SECRET);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual([{ name: 'user', rowCount: 1, system: false }]);
    expect(auth.introspected).toEqual([{ doName: scope, verb: 'tables' }]);
  });

  it('reads a bounded page of one table', async () => {
    const scope = ulid();
    const res = await get(`/internal/tables/user?scopeId=${scope}&limit=5&offset=0`, PLATFORM_SECRET);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ table: 'user', columns: ['id'], rows: [['u1']], rowCount: 1, limit: 5, offset: 0 });
    expect(auth.introspected).toEqual([{ doName: scope, verb: 'table:user' }]);
  });

  it('answers 404 for a table outside the live schema', async () => {
    const res = await get(`/internal/tables/no_such_table?scopeId=${ulid()}`, PLATFORM_SECRET);
    expect(res.status).toBe(404);
  });

  it('rejects a malformed scope id as a 400', async () => {
    expect((await get('/internal/tables?scopeId=not-a-ulid', PLATFORM_SECRET)).status).toBe(400);
  });
});

describe('/internal/export (#590 — the full dump behind backed-up reap and carried rebind)', () => {
  const get = (path: string, secret?: string) =>
    Promise.resolve(app.request(path, { headers: secret ? { 'x-substrat-platform': secret } : {} }, env));

  it('dumps the SCOPE-NAMED issuer DO in full', async () => {
    const scope = ulid();
    const res = await get(`/internal/export?scopeId=${scope}`, PLATFORM_SECRET);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual([
      { name: 'user', ddl: 'CREATE TABLE user (id TEXT)', columns: ['id'], rows: [['u1']] },
    ]);
    expect(auth.exported).toEqual([scope]);
  });

  it('rejects a malformed scope id as a 400', async () => {
    expect((await get('/internal/export?scopeId=not-a-ulid', PLATFORM_SECRET)).status).toBe(400);
    expect(auth.exported).toHaveLength(0);
  });
});

describe('/internal/delete-scope (#590 — the wipe half of a reap or carried rebind)', () => {
  const del = (body: unknown, secret?: string) =>
    Promise.resolve(app.request(
      '/internal/delete-scope',
      {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          ...(secret ? { 'x-substrat-platform': secret } : {}),
        },
        body: JSON.stringify(body),
      },
      env,
    ));

  it('destroys the SCOPE-NAMED issuer DO and echoes what it deleted', async () => {
    const scope = ulid();
    const res = await del({ scopeId: scope }, PLATFORM_SECRET);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ deleted: scope });
    expect(auth.destroyed).toEqual([scope]);
  });

  it('rejects a malformed scope id as a 400 — a wipe must never guess its target', async () => {
    expect((await del({ scopeId: 'not-a-ulid' }, PLATFORM_SECRET)).status).toBe(400);
    expect((await del({}, PLATFORM_SECRET)).status).toBe(400);
    expect(auth.destroyed).toHaveLength(0);
  });
});

describe('/internal/preview-client (#1704 — a preview’s own client)', () => {
  const call = (method: string, path: string, body: unknown, secret?: string) =>
    Promise.resolve(app.request(
      path,
      {
        method,
        headers: {
          'content-type': 'application/json',
          ...(secret ? { 'x-substrat-platform': secret } : {}),
        },
        body: JSON.stringify(body),
      },
      env,
    ));
  const address = () => ({ tenantId: ulid(), scopeId: ulid() });
  const parent = { parentScopeId: ulid(), parentRedirectUris: ['https://desk-acme.global.substrat.run/api/auth/callback'] };
  const mintBody = () => ({
    ...address(),
    ...parent,
    previewScopeId: ulid(),
    redirectUri: 'https://desk-acme--pr-7.global.substrat.run/api/auth/callback',
    postLogoutRedirectUri: 'https://desk-acme--pr-7.global.substrat.run/',
    clientName: 'Desk (pr-7)',
  });

  it.each([
    ['POST', '/internal/preview-client/check', () => ({ ...address(), ...parent }), 'check', 200],
    ['POST', '/internal/preview-client', mintBody, 'mint', 201],
    ['DELETE', '/internal/preview-client', () => ({ ...address(), previewScopeId: ulid() }), 'retire', 200],
  ] as const)('%s %s reaches the BODY-named issuer DO (%s)', async (method, path, body, verb, status) => {
    const b = body();
    auth.previewAnswer.next = { ok: true, value: { answered: verb } };
    const res = await call(method, path, b, PLATFORM_SECRET);
    expect(res.status).toBe(status);
    expect(await res.json()).toEqual({ answered: verb });
    expect(auth.previewCalls).toEqual([{ doName: b.scopeId, verb, input: b }]);
  });

  it('answers a DO refusal with its own status — a foreign tenant is a 403, an unclaimed parent a 409', async () => {
    auth.previewAnswer.next = { ok: false, status: 403, error: 'scope x is not an issuer of tenant y' };
    const foreign = await call('POST', '/internal/preview-client', mintBody(), PLATFORM_SECRET);
    expect(foreign.status).toBe(403);
    expect(((await foreign.json()) as { error: string }).error).toContain('not an issuer of tenant');
    auth.previewAnswer.next = { ok: false, status: 409, error: 'does not sign in scope' };
    expect((await call('POST', '/internal/preview-client', mintBody(), PLATFORM_SECRET)).status).toBe(409);
  });

  it('parses before it addresses — a malformed body never reaches a DO', async () => {
    expect((await call('POST', '/internal/preview-client', { ...mintBody(), scopeId: 'nope' }, PLATFORM_SECRET)).status).toBe(400);
    expect((await call('POST', '/internal/preview-client', { ...mintBody(), redirectUri: 'javascript:alert(1)' }, PLATFORM_SECRET)).status).toBe(400);
    expect(
      (await call('DELETE', '/internal/preview-client', { ...address(), previewScopeId: ulid(), keep: 'a', only: 'b' }, PLATFORM_SECRET)).status,
    ).toBe(400);
    expect(auth.touched).toEqual([]);
  });
});

describe('/internal/machine-client (#3134 — an app’s machine client)', () => {
  const call = (method: string, body: unknown) =>
    Promise.resolve(app.request(
      '/internal/machine-client',
      { method, headers: { 'content-type': 'application/json', 'x-substrat-platform': PLATFORM_SECRET }, body: JSON.stringify(body) },
      env,
    ));
  const address = () => ({ tenantId: ulid(), scopeId: ulid(), appScopeId: ulid() });
  const ensureBody = () => ({ ...address(), clientName: 'Desk', scopes: ['read:users'] });

  it.each([
    ['POST', ensureBody, 'ensure-machine'],
    ['DELETE', address, 'remove-machine'],
  ] as const)('%s reaches the BODY-named issuer DO and answers what it answered', async (method, body, verb) => {
    const b = body();
    auth.previewAnswer.next = { ok: true, value: { answered: verb } };
    const res = await call(method, b);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ answered: verb });
    expect(auth.previewCalls).toEqual([{ doName: b.scopeId, verb, input: b }]);
  });

  it('answers a foreign tenant’s refusal as the DO’s 403, and never addresses a DO for a body it cannot parse', async () => {
    auth.previewAnswer.next = { ok: false, status: 403, error: 'scope x is not an issuer of tenant y' };
    expect((await call('POST', ensureBody())).status).toBe(403);
    const reached = auth.touched.length;

    // A scope a person grants by signing in is not one a machine client may hold.
    expect((await call('POST', { ...ensureBody(), scopes: ['openid'] })).status).toBe(400);
    expect((await call('DELETE', { ...address(), appScopeId: 'nope' })).status).toBe(400);
    expect(auth.touched).toHaveLength(reached);
  });
});

describe('/internal/managed-client (#3261 — a managed tenant’s sign-in client)', () => {
  const call = (method: string, body: unknown) =>
    Promise.resolve(app.request(
      '/internal/managed-client',
      { method, headers: { 'content-type': 'application/json', 'x-substrat-platform': PLATFORM_SECRET }, body: JSON.stringify(body) },
      env,
    ));
  const address = () => ({ tenantId: ulid(), scopeId: ulid(), appTenantId: ulid(), appScopeId: ulid() });
  const ensureBody = () => ({ ...address(), hostname: 'acme.test', clientName: 'Acme' });

  it.each([
    ['POST', ensureBody, 'ensure-managed'],
    ['DELETE', address, 'remove-managed'],
  ] as const)('%s reaches the BODY-named issuer DO and answers what it answered', async (method, body, verb) => {
    const b = body();
    auth.previewAnswer.next = { ok: true, value: { answered: verb } };
    const res = await call(method, b);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ answered: verb });
    expect(auth.previewCalls).toEqual([{ doName: b.scopeId, verb, input: b }]);
  });

  it('never addresses a DO for a body naming a URI instead of a hostname, or no managed tenant', async () => {
    // The issuer derives every URI from the hostname; a URI, or an extra field carrying one, is refused.
    expect((await call('POST', { ...ensureBody(), hostname: 'https://evil.test/callback' })).status).toBe(400);
    expect((await call('POST', { ...ensureBody(), redirectUri: 'https://evil.test/callback' })).status).toBe(400);
    const { appTenantId: _dropped, ...noTenant } = address();
    expect((await call('DELETE', noTenant)).status).toBe(400);
    expect(auth.touched).toEqual([]);
  });
});

describe('/internal/studio-client (D-94 — the studio’s sign-in client at a tenant’s issuer)', () => {
  const call = (method: string, body: unknown) =>
    Promise.resolve(app.request(
      '/internal/studio-client',
      { method, headers: { 'content-type': 'application/json', 'x-substrat-platform': PLATFORM_SECRET }, body: JSON.stringify(body) },
      env,
    ));
  const address = () => ({ tenantId: ulid(), scopeId: ulid(), appTenantId: ulid() });
  const ensureBody = () => ({ ...address(), hostname: 'build.acme.test', clientName: 'Studio' });

  it.each([
    ['POST', ensureBody, 'ensure-studio'],
    ['DELETE', address, 'remove-studio'],
  ] as const)('%s reaches the BODY-named issuer DO and answers what it answered', async (method, body, verb) => {
    const b = body();
    auth.previewAnswer.next = { ok: true, value: { answered: verb } };
    const res = await call(method, b);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ answered: verb });
    expect(auth.previewCalls).toEqual([{ doName: b.scopeId, verb, input: b }]);
  });

  it('never addresses a DO for a body naming a URI, or an app scope the studio has none of', async () => {
    expect((await call('POST', { ...ensureBody(), hostname: 'https://evil.test/callback' })).status).toBe(400);
    expect((await call('POST', { ...ensureBody(), appScopeId: ulid() })).status).toBe(400);
    expect(auth.touched).toEqual([]);
  });
});

describe('the journal handed to the delivery broker (#3695)', () => {
  const platformGet = (path: string, over: Partial<Env> = {}) =>
    app.request(path, { headers: { 'x-substrat-platform': PLATFORM_SECRET } }, { ...env, ...over });

  it("passes the drain's told mode to the issuer, shadow from a control plane from before as off, and a value it does not know as none", async () => {
    const [t, s] = [ulid(), ulid()];
    for (const q of ['&broker=live&brokerEnvironment=staging', '&broker=shadow', '&broker=bogus', '']) {
      expect((await platformGet(`/internal/platform-requests?tenantId=${t}&scopeId=${s}${q}`)).status).toBe(200);
    }
    expect(auth.told).toEqual([{ mode: 'live', environment: 'staging' }, { mode: 'off' }, undefined, undefined]);
  });
});

describe('the /internal/* surface never reaches the SPA', () => {
  // The incident: an unknown /internal/* path served the SPA's index.html with 200, the
  // platform's JSON parse threw, and the dashboard showed the generic "internal error".
  it.each([
    ['GET', '/internal/bookmarks?scopeId=01JZ0000000000000000000000'],
    ['POST', '/internal/snapshot'],
    ['POST', '/internal/restore'],
    ['POST', '/internal/rewind'],
  ])('%s %s is a problem 501, not the SPA fallback', async (method, path) => {
    const res = await app.request(path, { method, headers: { 'x-substrat-platform': PLATFORM_SECRET } }, env);
    expect(res.status).toBe(501);
    expect(res.headers.get('content-type')).toContain('application/problem+json');
    const body = (await res.json()) as { detail: string; error: string };
    expect(body.detail).toContain('auth-server does not implement');
    expect(body.error).toBe(body.detail);
  });
});

describe('the public per-client read (/api/client-options)', () => {
  it('forwards to the issuer DO as /__client-options with the client id intact', async () => {
    const res = await app.request('/api/client-options?client_id=abc123', {}, env);
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toContain('application/json');
    expect(await res.json()).toMatchObject({ ok: true });
    expect(auth.forwarded).toEqual(['/__client-options?client_id=abc123']);
  });
});

describe('the issuer’s own admin API (/api/admin)', () => {
  it('forwards to the issuer DO under /__admin, never the SPA catch-all', async () => {
    const res = await app.request('/api/admin/clients', {}, env);
    expect(res.status).toBe(200);
    // The DO fake echoes what it was asked for. A fall-through to the inlined SPA would be
    // 200 text/html — the 2026-07-25 shape, where a JSON caller got a rendered page.
    expect(res.headers.get('content-type')).toContain('application/json');
    expect(await res.json()).toMatchObject({ ok: true });
    expect(auth.forwarded).toEqual(['/__admin/clients']);
  });

  it('reaches the routed scope’s issuer, not the standalone one', async () => {
    const scope = ulid();
    const res = await app.request(
      '/api/admin/settings',
      {
        method: 'PATCH',
        headers: {
          'x-substrat-tenant': ulid(),
          'x-substrat-scope': scope,
          'x-substrat-router': ROUTER_SECRET,
          'content-type': 'application/json',
        },
        body: JSON.stringify({ allowSignup: true }),
      },
      env,
    );
    expect(res.status).toBe(200);
    expect(auth.touched).toEqual([scope]);
    expect(auth.forwarded).toEqual(['/__admin/settings']);
  });
});

describe('platform sign-in’s self-heal (#1544)', () => {
  const CP = 'https://cp.test';

  /** One request, then every task it left behind, as the runtime's `waitUntil` runs them. */
  async function run(path: string, init: RequestInit, over: Partial<Env> = {}) {
    const asked: unknown[] = [];
    const realFetch = globalThis.fetch;
    globalThis.fetch = (async (input: string, i?: RequestInit) => {
      const headers = new Headers(i?.headers);
      asked.push({ url: String(input), secret: headers.get('x-substrat-platform'), proven: headers.get(SOCIAL_RELAY_SELF_PROVEN_HEADER), body: JSON.parse(String(i?.body)) });
      return Response.json({ status: 'delivered', providers: ['github'], rotated: false });
    }) as typeof fetch;
    try {
      const pending: Promise<unknown>[] = [];
      const ctx = { waitUntil: (p: Promise<unknown>) => void pending.push(p), passThroughOnException: () => {}, props: {} };
      const res = await app.request(path, init, { ...env, CONTROL_PLANE_URL: CP, ...over }, ctx as never);
      await Promise.all(pending);
      return { res, asked };
    } finally {
      globalThis.fetch = realFetch;
    }
  }
  // #3374 (d)(2): no credential — the platform knows the caller from the dispatch — and the mark that says so
  // (K-58 step 7), so the control plane never lets it in on the credential and the upload counts no up-call.
  const self = { url: `${CP}/internal/social-relay/self`, secret: null, proven: '1', body: { tenantId: 'tenant-a', scopeId: 'scope-a', hasClient: false } };

  it('the Connections read asks behind an administrator’s answer, and only where there is a platform to ask', async () => {
    const hosted = await run('/api/admin/providers', {});
    expect(hosted.res.status).toBe(200);
    expect(hosted.asked).toEqual([self]);
    expect(auth.heal.recorded).toEqual([{ status: 'delivered', providers: ['github'] }]);

    auth.heal.adminStatus = 403;
    const refused = await run('/api/admin/providers', {});
    auth.heal.adminStatus = 200;
    const standalone = await run('/api/admin/providers', {}, { CONTROL_PLANE_URL: undefined });
    expect([refused.res.status, refused.asked, standalone.asked]).toEqual([403, [], []]);
    expect(auth.heal.claims).toBe(1);
  });

  it('the button asks once the admin API has claimed it, and answers with what the platform said', async () => {
    auth.heal.adminStatus = 403;
    const refused = await run('/api/admin/social-relay/sync', { method: 'POST' });
    expect([refused.res.status, refused.asked]).toEqual([403, []]);

    auth.heal.adminStatus = 200;
    const { res, asked } = await run('/api/admin/social-relay/sync', { method: 'POST' });
    expect(await res.json()).toEqual({ result: { status: 'delivered', providers: ['github'] } });
    expect(asked).toEqual([self]);
    expect(auth.heal.recorded).toEqual([{ status: 'delivered', providers: ['github'] }]);
  });
});

describe('the Auth0 Management API doors (#3107)', () => {
  it('forwards Auth0’s token endpoint under its control path, and every /api/v2 method as it came', async () => {
    const token = await app.request('/oauth/token', { method: 'POST', body: '{}', headers: { 'content-type': 'application/json' } }, env);
    const write = await app.request('/api/v2/users/u1?fields=email', { method: 'PATCH' }, env);
    for (const res of [token, write]) expect(res.headers.get('content-type')).toContain('application/json');
    expect(auth.forwarded).toEqual(['/__oauth-token', '/api/v2/users/u1?fields=email']);
  });
});

describe('the SCIM door (#2941)', () => {
  it('forwards every /scim/v2 method as it came', async () => {
    const res = await app.request('/scim/v2/Users/u1?dryRun=true', { method: 'DELETE' }, env);
    expect(res.headers.get('content-type')).toContain('application/json');
    expect(auth.forwarded).toEqual(['/scim/v2/Users/u1?dryRun=true']);
  });
});

describe('issuer addressing (router assertion → DO name)', () => {
  it('routes an asserted request to the SCOPE-NAMED issuer', async () => {
    const scope = ulid();
    const res = await app.request(
      '/api/setup-state',
      { headers: { 'x-substrat-tenant': ulid(), 'x-substrat-scope': scope, 'x-substrat-router': ROUTER_SECRET } },
      env,
    );
    expect(res.status).toBe(200);
    expect(auth.touched).toEqual([scope]);
  });

  it('routes an unasserted request to the fixed standalone issuer', async () => {
    const res = await app.request('/api/setup-state', {}, env);
    expect(res.status).toBe(200);
    expect(auth.touched).toEqual(['auth-server']);
  });

  it('ignores scope headers entirely when no router secret is configured (standalone)', async () => {
    // A standalone deploy has a public route, so an unsigned x-substrat-scope header is
    // attacker-reachable; honoring it would let a stranger bootstrap a phantom issuer
    // under the real hostname.
    delete env.ROUTER_SECRET;
    const res = await app.request(
      '/api/setup-state',
      { headers: { 'x-substrat-tenant': ulid(), 'x-substrat-scope': ulid() } },
      env,
    );
    expect(res.status).toBe(200);
    expect(auth.touched).toEqual(['auth-server']);
  });

  it('refuses an assertion with a wrong router secret — 400, never a fall-through', async () => {
    const res = await app.request(
      '/api/setup-state',
      { headers: { 'x-substrat-tenant': ulid(), 'x-substrat-scope': ulid(), 'x-substrat-router': 'wrong' } },
      env,
    );
    expect(res.status).toBe(400);
    expect(auth.touched).toEqual([]);
  });

  it('serves the OIDC discovery alias from the routed scope’s issuer', async () => {
    const scope = ulid();
    const res = await app.request(
      '/.well-known/openid-configuration',
      { headers: { 'x-substrat-tenant': ulid(), 'x-substrat-scope': scope, 'x-substrat-router': ROUTER_SECRET } },
      env,
    );
    expect(res.status).toBe(200);
    expect(auth.touched).toEqual([scope]);
  });
});

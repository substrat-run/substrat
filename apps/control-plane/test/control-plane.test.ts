import { SELF, env, runDurableObjectAlarm, runInDurableObject } from 'cloudflare:test';
import { beforeAll, describe, expect, it } from 'vitest';
import { CloudflareScopeHost, kickCoalescerName } from '@substrat-run/adapter-cloudflare';
import { DEV_ACTOR_HEADER } from '@substrat-run/control-plane-api';
import { PLATFORM_BROKER_PEER_HANDOVER_MARK, PLATFORM_IDENTITY_PROVIDER, connectionId, platformActorId, principalId, scopeId as scopeIdSchema, tenantId, type Scope } from '@substrat-run/contracts';
import { previewScopeSlug, ulid, webCryptoSecretBox } from '@substrat-run/kernel';
import { mintSession, type OidcEnv } from '@substrat-run/oidc-rp';
import { oidcBuilderReader, resolveWhoami } from '../src/builder-auth.js';
import { d1StaffRoster, listStaff } from '../src/staff-roster.js';
import { brokerRetirementCensus } from '../src/delivery-broker-census.js';
import worker, { delegateLakeToDrainObject, lakeDrainOf, deliveryModeForScope, deliveryOfScope, drainKickOf, effectiveDeliveryOfScope, heldPeerCall, kickCrossVertical, platformStoreClients, sameDeploymentScope, scopeWokeAtFor } from '../src/worker.js';
import { SCOPE_WAKE_KICK, SCOPE_WOKE_AT_KEY } from '../src/scope-wake.js';
import { brokerHoldFrom, deliveryBrokerSwitchesOf, lakeHoldOf } from '../src/delivery-broker-switch.js';

/**
 * Slice 1's definition of done, as an automated workerd test (first-flow.md §4):
 * the control-plane worker stands up, `/tenants` starts empty, a POST persists
 * into the durable ControlPlaneDO, and an unauthenticated request fails closed.
 *
 * Persistence is asserted two ways. Within the worker: a POST is read back by a
 * later GET. Across the coordinator: a *fresh* `CloudflareScopeHost` — a new
 * stateless coordinator, exactly what a real second request or the console is —
 * reads the same tenant straight from the DO. That second assertion is the real
 * property: the directory lives in durable DO storage, not in any isolate's
 * memory, so any coordinator that reaches this DO namespace sees it.
 */

// A valid ULID platform actor; the dev stub (enabled via ALLOW_DEV_ACTOR in
// vitest.config.ts) trusts this header verbatim.
const ACTOR = ulid();
/**
 * K-69: every kick is answered who owns each phase. The drain object is bound here, so the intents are
 * the scope's; the lake is the pass's in code (`LAKE_DRAIN_OWNER`).
 */
const INTENTS_TO_SCOPE = { platformRequests: 'scope', events: 'pass', broker: 'off' };
const authed = {
  [DEV_ACTOR_HEADER]: ACTOR,
  'content-type': 'application/json',
};

describe('shared control-plane worker', () => {
  it('lets only staff read the preflight for one valid directory cut-over tenant', async () => {
    const tenant = ulid();
    const url = `https://cp.test/api/directory-split/cutover/${tenant}/preflight`;
    expect((await SELF.fetch(url)).status).toBe(401);
    expect((await SELF.fetch(url, { headers: { 'x-service-token': 'test-service-token' } })).status).toBe(403);
    expect((await SELF.fetch('https://cp.test/api/directory-split/cutover/not-a-tenant/preflight', { headers: authed })).status).toBe(400);
    const response = await SELF.fetch(url, { headers: authed });
    expect(response.status).toBe(200);
    // The two logs the dual-write no longer copies are named as not mirrored, never left to read as equal (K-68 3b amended).
    expect(await response.json()).toEqual({
      tenantId: tenant,
      status: 'blocked',
      reason: expect.stringMatching(/DIRECTORY_CUTOVER/),
      notMirrored: ['_substrat_access_log', '_substrat_admin_log'].map((table) => ({ table, reason: expect.stringMatching(/^not mirrored: the directory holds the only complete copy/) })),
    });
  });

  it('lets only staff stop or resume the directory dual-write', async () => {
    const post = (headers: Record<string, string>, to: unknown) =>
      SELF.fetch('https://cp.test/api/directory-split/mirror', { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify({ to }) });
    expect((await post({}, 'stop')).status).toBe(401);
    expect((await post({ 'x-service-token': 'test-service-token' }, 'stop')).status).toBe(403);
    expect((await post(authed, 'off')).status).toBe(400);
    // The dual-write is off in this suite's directory, so the call reaches the object and is refused there.
    const response = await post(authed, 'stop');
    expect(response.status).toBe(409);
    expect(await response.json()).toMatchObject({ detail: expect.stringMatching(/DIRECTORY_MIRROR/) });
  });

  it('lets only staff read the SecretBox canary preflight, which seeds nothing and leaves one access receipt per read (#3464)', async () => {
    const url = 'https://cp.test/api/secret-box/canary/preflight';
    // A secret sealed under the suite's own key, as the worker's box seals it: the oldest one then opens.
    const host = new CloudflareScopeHost({ scope: env.SCOPE, controlPlane: env.CONTROL_PLANE, secretBox: webCryptoSecretBox('sb1', new Uint8Array(32).fill(7)) });
    const staff = platformActorId.parse(ACTOR);
    const receipts = () => host.admin.accessLog(staff, { actor: staff, method: 'secretBoxCanaryPreflight' });
    const before = (await receipts()).length;
    // Refused callers are answered before the host is reached, so they leave no receipt.
    expect((await SELF.fetch(url)).status).toBe(401);
    expect((await SELF.fetch(url, { headers: { 'x-service-token': 'test-service-token' } })).status).toBe(403);
    expect(await receipts()).toHaveLength(before);

    const tenant = tenantId.parse(ulid());
    await host.admin.createTenant(staff, { id: tenant, slug: `canary-${tenant.slice(-6).toLowerCase()}`, name: 'Canary' });
    await host.admin.createConnection(staff, {
      id: connectionId.parse(ulid()),
      tenantId: tenant,
      vertical: 'canary-vertical',
      provider: 'canary',
      label: 'canary',
      scopes: ['read'],
      secret: { accessToken: 'preflight' },
    });
    const expected = {
      mode: 'off',
      keyConfigured: true,
      canary: 'absent',
      oldestSealedSecret: 'opens',
      wouldSeal: { 'fresh-only': expect.stringMatching(/fresh-only/), 'adopt-oldest': true },
    };
    const first = await SELF.fetch(url, { headers: authed });
    expect(first.status).toBe(200);
    expect(await first.json()).toEqual(expected);
    // Read twice: the first seeded nothing.
    expect(await (await SELF.fetch(url, { headers: authed })).json()).toEqual(expected);
    // One receipt per read, of verdicts alone (the whole params string): no tenant, no secret, no
    // ciphertext, no connection id.
    const log = await receipts();
    expect(log).toHaveLength(before + 2);
    const verdicts = JSON.stringify({ mode: 'off', keyConfigured: true, canary: 'absent', oldestSealedSecret: 'opens' });
    expect(log.filter((r) => r.tenantId === null && r.resultCount === 1 && r.params === verdicts).length).toBeGreaterThanOrEqual(2);
  });

  it('serves the tenant registry before this suite creates anything', async () => {
    const res = await SELF.fetch('https://cp.test/api/tenants', { headers: authed });
    expect(res.status).toBe(200);
    // Every list route answers the platform page envelope (contracts pagination.ts);
    // a short page carries `nextCursor: null` — the walk is done. Storage is shared
    // across test FILES (the plugin never rolls it back — deliberately, durability is the
    // point), so another suite's seed may already be listed: assert the envelope and
    // "not ours yet", not literal emptiness.
    const page = (await res.json()) as { entries: unknown[]; nextCursor: unknown };
    expect(page.nextCursor).toBeNull();
    expect(Array.isArray(page.entries)).toBe(true);
  });

  it('persists a created tenant through the durable DO', async () => {
    const id = ulid();
    const create = await SELF.fetch('https://cp.test/api/tenants', {
      method: 'POST',
      headers: authed,
      body: JSON.stringify({ id, slug: 'acme', name: 'Acme AB' }),
    });
    expect(create.status).toBe(201);
    expect(await create.json()).toMatchObject({ id, slug: 'acme', name: 'Acme AB', status: 'active' });

    // Read back through the worker — a page envelope now, entries inside.
    const list = (await (await SELF.fetch('https://cp.test/api/tenants', { headers: authed })).json()) as {
      entries: { id: string }[];
    };
    expect(list.entries.map((t) => t.id)).toContain(id);

    // Read back through a brand-new coordinator against the same DO namespace —
    // proof the row is in durable storage, reachable by any stateless host.
    const fresh = new CloudflareScopeHost({ scope: env.SCOPE, controlPlane: env.CONTROL_PLANE });
    // Reads take an actor now (K-24) — the same one the dev stub authenticated as.
    const tenants = await fresh.admin.listTenants(platformActorId.parse(ACTOR));
    expect(tenants.map((t) => t.id)).toContain(id);
    await fresh.close();
  });

  it('fails closed without a platform actor', async () => {
    const res = await SELF.fetch('https://cp.test/api/tenants');
    expect(res.status).toBe(401);
    // A problem document (#113), still carrying the `error` a client read before it.
    expect(res.headers.get('content-type')).toBe('application/problem+json');
    expect(await res.json()).toMatchObject({ error: 'unauthenticated', code: 'unauthenticated', status: 401 });
  });
});

/**
 * The staff roster (#42). Before this, every rostered email mapped to ONE
 * hardcoded actor, so the admin log could not distinguish which operator
 * suspended a tenant — the surface could act without a durable record of *who*,
 * which §4.4 says is worse than no surface at all.
 */
describe('staff roster', () => {
  const resolver = d1StaffRoster(env.AUTH_DB);
  const ACTOR_A = '01JZ0000000000000000000AAA';
  const ACTOR_B = '01JZ0000000000000000000BBB';

  beforeAll(async () => {
    await env.AUTH_DB.exec(
      'CREATE TABLE IF NOT EXISTS staff_actor (email TEXT PRIMARY KEY, actor TEXT NOT NULL, name TEXT, added_at TEXT NOT NULL, added_by TEXT, revoked_at TEXT)',
    );
    const add = (email: string, actor: string, revokedAt: string | null) =>
      env.AUTH_DB.prepare(
        'INSERT OR REPLACE INTO staff_actor (email, actor, name, added_at, revoked_at) VALUES (?, ?, NULL, ?, ?)',
      )
        .bind(email, actor, new Date().toISOString(), revokedAt)
        .run();
    await add('ada@substrat.run', ACTOR_A, null);
    await add('grace@substrat.run', ACTOR_B, null);
    await add('gone@substrat.run', '01JZ0000000000000000000CCC', new Date().toISOString());
    await add('broken@substrat.run', 'not-a-ulid', null);
  });

  it('resolves each operator to their OWN actor', async () => {
    // The whole point: two operators must be distinguishable in the audit trail.
    const a = await resolver({ email: 'ada@substrat.run' });
    const b = await resolver({ email: 'grace@substrat.run' });
    expect(a).toBe(ACTOR_A);
    expect(b).toBe(ACTOR_B);
    expect(a).not.toBe(b);
  });

  it('is case-insensitive on email', async () => {
    expect(await resolver({ email: 'Ada@Substrat.RUN' })).toBe(ACTOR_A);
  });

  it('refuses someone not on the roster', async () => {
    expect(await resolver({ email: 'stranger@example.com' })).toBeNull();
  });

  it('refuses a revoked operator — the row stays as evidence', async () => {
    expect(await resolver({ email: 'gone@substrat.run' })).toBeNull();
    // Tombstone, not delete (K-21): revoking access must not erase the record
    // that it was once granted.
    const row = await env.AUTH_DB.prepare(
      'SELECT revoked_at FROM staff_actor WHERE email = ?',
    )
      .bind('gone@substrat.run')
      .first<{ revoked_at: string | null }>();
    expect(row?.revoked_at).toEqual(expect.any(String));
  });

  it('fails closed on a malformed stored actor rather than coercing it', async () => {
    // An actor the audit log cannot name is exactly what §4.4 refuses to write.
    expect(await resolver({ email: 'broken@substrat.run' })).toBeNull();
  });

  it('lists the roster, revoked included, for "who has platform access"', async () => {
    const roster = await listStaff(env.AUTH_DB);
    const emails = roster.map((r) => r.email);
    expect(emails).toContain('ada@substrat.run');
    expect(emails).toContain('gone@substrat.run');
    // Live first, revoked last — the roster reads as a roster, not a history.
    expect(roster.findIndex((r) => r.revokedAt !== null)).toBeGreaterThan(
      roster.findIndex((r) => r.revokedAt === null),
    );
    // A row whose stored actor is unusable is still LISTED, with a null actor —
    // one bad row must not blank the roster, and hiding it would hide the problem.
    const broken = roster.find((r) => r.email === 'broken@substrat.run');
    expect(broken).toBeDefined();
    expect(broken?.actor).toBeNull();
  });
});

describe('no public account surface (OIDC)', () => {
  // Identity is resolved by an OIDC relying party, so the control plane has no
  // signup or password endpoint at all — the old "Better Auth public signup, gated
  // by the roster" hole (#47) cannot exist because there is nothing to gate.
  // Authorization is still the roster (see 'staff roster' above); this guards that
  // no credential-creation route creeps back onto the deployed origin.
  it('exposes no sign-up endpoint', async () => {
    const res = await SELF.fetch('https://cp.test/api/auth/sign-up/email', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ email: 'stranger@example.com', password: 'hunter2hunter2' }),
    });
    expect(res.ok).toBe(false);
  });
});

/**
 * The live BUILDER path (builder-plane.md §4/§5), end-to-end in workerd: a NON-staff
 * session resolves — via the shared identity directory — to a builder principal, and the
 * control plane forms `<tenantSlug>/<name>` from the authenticated tenant. What's under
 * test: self-serve with no vetting roster, the prefix the builder never types, and that a
 * user with no workspace is declined (fail-closed).
 *
 * In THIS file (not its own) on purpose: storage is shared across files (the
 * plugin never rolls it back), so seeding a tenant elsewhere would pollute the "empty
 * registry" test above. Here the seed runs after it, in guaranteed document order.
 */
describe('builder auth — live self-serve path', () => {
  const oidcEnv = { SESSION_SECRET: env.SESSION_SECRET } as unknown as OidcEnv;
  const PROVIDER = PLATFORM_IDENTITY_PROVIDER;
  // The same fixed resolver actor builder-auth.ts uses to read the directory.
  const RESOLVER = platformActorId.parse('01JZ000000000000000000BDR1');
  const userId = ulid();
  const email = 'builder@acme.example';
  // Hoisted so the identity-tenants (studio entitlement) tests below can grant to it.
  const t = tenantId.parse(ulid());

  const sessionFor = (id: string, mail: string): Promise<string> =>
    mintSession(oidcEnv, { id, email: mail, name: 'Builder' });
  /** The login's principal in the tenant — what the studio names when it forks as them (#3108). */
  const me = principalId.parse(ulid());

  beforeAll(async () => {
    // The staff roster table must exist so staff auth fails closed (returns null, not
    // throws) and the request falls through to the BUILDER path. Empty: the builder is
    // deliberately not staff. In prod this table is a migration; here we seed it.
    await env.AUTH_DB.exec(
      'CREATE TABLE IF NOT EXISTS staff_actor (email TEXT PRIMARY KEY, actor TEXT NOT NULL, name TEXT, added_at TEXT NOT NULL, added_by TEXT, revoked_at TEXT)',
    );
    // Seed a tenant + link the OIDC identity to it, the way dashboard sign-up would.
    const host = new CloudflareScopeHost({ scope: env.SCOPE, controlPlane: env.CONTROL_PLANE });
    await host.admin.createTenant(RESOLVER, { id: t, slug: 'acme-co', name: 'Acme Co' });
    await host.admin.registerIdentityPool(RESOLVER, { provider: PROVIDER, topology: 'central', tenantId: null });
    await host.admin.linkIdentity(RESOLVER, {
      tenantId: t,
      provider: PROVIDER,
      externalId: userId,
      principal: me,
    });
    await host.close();
  });

  it('sends the signed subject and selected workspace to the private gate on both writes', async () => {
    const token = await sessionFor(userId, email);
    const calls: string[][] = [];
    const access = { allowed: async (team: string, subject: string) => { calls.push([team, subject]); return false; } };
    for (const suffix of ['', `/${ulid()}/update`]) {
      const res = await worker.fetch(new Request(`https://cp.test/api/tenants/${t}/installs${suffix}`, {
        method: 'POST',
        headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json', 'x-substrat-actor': 'forged' },
        body: JSON.stringify(suffix ? {} : { vertical: 'todo' }),
      }), { ...env, STUDIO_ACCESS: access } as never);
      expect(res.status).toBe(403);
    }
    expect(calls).toEqual([[t, userId], [t, userId]]);
  });

  // #4245: the mint domain is read by the request that would name an app, and never defaulted.
  it('refuses only the request that mints when PLATFORM_HOSTNAME_DOMAIN is unset', async () => {
    const headers = { authorization: `Bearer ${await sessionFor(userId, email)}`, 'content-type': 'application/json' };
    const unset = { ...env, PLATFORM_HOSTNAME_DOMAIN: '', TENANT_TOKEN_SECRET: 'test-tenant-secret', STUDIO_ACCESS: { allowed: async () => true } } as never;

    const other = await worker.fetch(new Request('https://cp.test/api/auth/whoami', { headers }), unset);
    expect(other.status).toBe(200);
    const res = await worker.fetch(
      new Request(`https://cp.test/api/tenants/${t}/installs/${ulid()}/update`, { method: 'POST', headers, body: '{}' }),
      unset,
    );
    expect(res.status, await res.clone().text()).toBe(503);
    expect(await res.json()).toMatchObject({ detail: expect.stringContaining('PLATFORM_HOSTNAME_DOMAIN is not set') });
  });

  it('forbids signed-in strangers on both install routes, in each spelling the router matches, even without another workspace', async () => {
    const token = await sessionFor(ulid(), 'other@example.test');
    for (const route of ['installs', `installs/${ulid()}/update`, 'install%73', `inst%61lls/${ulid()}/upd%61te`]) {
      const res = await SELF.fetch(`https://cp.test/api/tenants/${t}/${route}`, {
        method: 'POST',
        headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
        body: JSON.stringify(route.includes('/') ? {} : { vertical: 'todo' }),
      });
      expect(res.status, route).toBe(403);
    }
  });

  /** The whole worker, as this session's CLI calls it. */
  const asCli = async (token: string, path: string, method: string, body: object, over: object = {}) =>
    worker.fetch(new Request(`https://cp.test/api${path}`, {
      method, headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' }, body: JSON.stringify(body),
    }), { ...env, ...over } as never);

  it('a promote from the CLI is judged as the person whose session it is, for a team that is named', async () => {
    const token = await sessionFor(userId, email);
    const slug = 'acme-co/approved';
    const host = new CloudflareScopeHost({ scope: env.SCOPE, controlPlane: env.CONTROL_PLANE });
    try {
      await host.admin.registerVertical(RESOLVER, { slug, name: 'Approved', source: 'cli', ownerTenant: t });
      const id = ulid();
      await host.admin.publishVersion(RESOLVER, {
        id, verticalSlug: slug, version: `1.0.${id.toLowerCase()}`, manifestDigest: 'm', permissionDigest: 'p', migrationDigest: 'g', deploymentRef: null,
      });
      await host.admin.admitVersion(RESOLVER, id);
      const asked: unknown[] = [];
      const access = (allowed: boolean) => ({
        PUBLISH_APPROVAL_TEAMS: t,
        STUDIO_ACCESS: { mayApprove: async (team: string, person: object) => { asked.push([team, person]); return allowed ? { allowed, principal: me } : { allowed }; } },
        SOURCE_BUILDER: { fetch: async () => Response.json({ outcome: 'unchanged', status: { state: 'artifacts', projectId: 'P1', branch: 'main', madeInBuilder: true } }) },
      });
      const promote = (over: object) => asCli(token, `/verticals/${encodeURIComponent(slug)}/channels/prod/promote`, 'POST', { versionId: id }, over);
      const prod = async () => (await host.admin.listChannels(RESOLVER, slug)).find((c) => c.channel === 'prod')?.versionId;

      const refused = await promote(access(false));
      expect([refused.status, await refused.json()]).toEqual([403, expect.objectContaining({ reason: 'publish_approval_needed' })]);
      expect(await prod()).toBeUndefined();
      const published = await promote(access(true));
      expect(published.status, await published.clone().text()).toBe(200);
      expect(asked).toEqual([[t, { subject: userId }], [t, { subject: userId }]]);
      expect(await prod()).toBe(id);
    } finally {
      await host.close();
    }
  });

  it('names the session’s login on every route, and the person an install is for on the install routes alone', async () => {
    const token = await sessionFor(userId, email);
    const host = new CloudflareScopeHost({ scope: env.SCOPE, controlPlane: env.CONTROL_PLANE });
    try {
      const read = (path: string) => oidcBuilderReader(host, oidcEnv)(new Request(`https://cp.test/api${path}`, { method: 'POST', headers: { authorization: `Bearer ${token}` } }));
      const promote = await read('/verticals/x/channels/prod/promote');
      expect(promote).toMatchObject({ tenantId: t, signedInAs: { id: userId } });
      expect(promote).not.toHaveProperty('person');
      expect(await read(`/tenants/${t}/installs`)).toMatchObject({ signedInAs: { id: userId }, person: { id: userId } });
    } finally {
      await host.close();
    }
  });

  it('changes no other door that asks for a person: each answers this session as it did', async () => {
    const token = await sessionFor(userId, email);
    const slug = 'acme-co/doors';
    const host = new CloudflareScopeHost({ scope: env.SCOPE, controlPlane: env.CONTROL_PLANE });
    try {
      await host.admin.registerVertical(RESOLVER, { slug, name: 'Doors', source: 'cli', ownerTenant: t });
    } finally {
      await host.close();
    }
    const app = `/verticals/${encodeURIComponent(slug)}`;
    const uncopied = await asCli(token, `${app}/channels/prod/promote`, 'POST', { versionId: ulid(), acknowledge: { noCopy: { installs: 1, teams: 1 } } });
    expect([uncopied.status, await uncopied.json()]).toEqual([403, expect.objectContaining({ detail: expect.stringContaining('is acknowledged by a person') })]);
    const setting = await asCli(token, `${app}/environments/test/settings/MODE`, 'PUT', { value: 'x' });
    expect([setting.status, await setting.json()]).toEqual([403, expect.objectContaining({ detail: expect.stringContaining('changes no environment') })]);
  });

  it('whoami resolves the session to its tenants', async () => {
    const token = await sessionFor(userId, email);
    const res = await SELF.fetch('https://cp.test/api/auth/whoami', {
      headers: { authorization: `Bearer ${token}` },
    });
    expect(res.status).toBe(200);
    const body = (await res.json()) as { user: { id: string } | null; tenants: { slug: string }[] };
    expect(body.user?.id).toBe(userId);
    expect(body.tenants.map((t) => t.slug)).toContain('acme-co');
  });

  const whoamiRequest = (token: string, query = '?identityOnly=1') =>
    new Request(`https://cp.test/api/auth/whoami${query}`, { headers: { authorization: `Bearer ${token}` } });

  it('only skips the directory on an explicit identity-only lookup', async () => {
    const token = await sessionFor(userId, email);
    const res = await SELF.fetch(whoamiRequest(token));
    expect(await res.json()).toEqual({ user: { id: userId, email } });

    // Count actual directory RPCs (including access records) on each uncached lookup.
    let calls = 0;
    const directory = env.CONTROL_PLANE;
    const isolated = directory.idFromName(ulid());
    const host = new CloudflareScopeHost({
      scope: env.SCOPE,
      controlPlane: {
        idFromName: (_name: string) => isolated,
        get: (id: DurableObjectId) => new Proxy(directory.get(id), {
          get(stub, key) {
            const method = Reflect.get(stub, key, stub);
            return (...args: unknown[]) => {
              calls++;
              return Reflect.apply(method, stub, args);
            };
          },
        }),
      } as typeof directory,
    });
    try {
      await host.admin.registerIdentityPool(RESOLVER, { provider: PROVIDER, topology: 'central', tenantId: null });
      const subject = ulid();
      const session = await sessionFor(subject, email);
      for (let i = 0; i < 12; i++) {
        const id = tenantId.parse(ulid());
        await host.admin.createTenant(RESOLVER, { id, slug: 'group-' + id.toLowerCase(), name: 'Group' });
        await host.admin.linkIdentity(RESOLVER, { provider: PROVIDER, externalId: subject, principal: me, tenantId: id });
      }
      calls = 0;
      await host.admin.registerIdentityPool(RESOLVER, { provider: PROVIDER, topology: 'central', tenantId: null });
      const previous = [];
      for (const id of await host.admin.listIdentityTenants(RESOLVER, PROVIDER, subject)) {
        const tenant = await host.admin.getTenant(RESOLVER, id);
        if (tenant) previous.push({ id, name: tenant.name, slug: tenant.slug });
      }
      expect(calls).toBe(28);
      calls = 0;
      const full = await resolveWhoami(host, oidcEnv, whoamiRequest(session, ''));
      expect(full.tenants).toEqual(previous);
      expect(calls).toBe(2);
      calls = 0;
      expect(await resolveWhoami(host, oidcEnv, whoamiRequest(session))).toEqual({ user: full.user });
      expect(calls).toBe(0);
      // A deleted team is no workspace, even while its link is still there.
      await host.admin.setTenantStatus(RESOLVER, previous[0]!.id, 'deleting');
      expect((await resolveWhoami(host, oidcEnv, whoamiRequest(session, ''))).tenants).toEqual(previous.slice(1));
    } finally {
      await host.close();
    }
  });

  it('rejects invalid, expired and key-revoked CLI sessions with or without the opt-in', async () => {
    // CLI sessions are stateless. Rotating the signing secret revokes outstanding bearers.
    const previous = { ...oidcEnv, SESSION_SECRET: 'retired-test-secret' };
    const revoked = await mintSession(previous, { id: userId });
    const expired = await mintSession(oidcEnv, { id: userId }, 0);
    const host = new CloudflareScopeHost({ scope: env.SCOPE, controlPlane: env.CONTROL_PLANE });
    try {
      expect((await resolveWhoami(host, previous, whoamiRequest(revoked))).user?.id).toBe(userId);
    } finally {
      await host.close();
    }
    for (const token of ['invalid', expired, revoked]) {
      for (const query of ['', '?identityOnly=1']) {
        const res = await SELF.fetch(whoamiRequest(token, query));
        expect(res.status).toBe(200);
        expect(await res.json()).toEqual({ user: null, tenants: [] });
      }
    }
  });

  it('whoami is empty for no session', async () => {
    const res = await SELF.fetch('https://cp.test/api/auth/whoami');
    expect(await res.json()).toEqual({ user: null, tenants: [] });
  });

  it('a builder pushes a BARE slug and the control plane forms <tenantSlug>/<name>', async () => {
    const token = await sessionFor(userId, email);
    // Register (claim) a bare `helpdesk`; the id comes back prefixed — the builder never
    // typed `acme-co/`.
    const res = await SELF.fetch('https://cp.test/api/verticals', {
      method: 'POST',
      headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
      body: JSON.stringify({ slug: 'helpdesk', name: 'Helpdesk', source: 'cli' }),
    });
    expect(res.status).toBe(201);
    expect(await res.json()).toMatchObject({ slug: 'acme-co/helpdesk' });

    // The list is filtered to the builder's own namespace (page envelope).
    const list = (await (
      await SELF.fetch('https://cp.test/api/verticals', { headers: { authorization: `Bearer ${token}` } })
    ).json()) as { entries: { slug: string }[] };
    expect(list.entries.map((v) => v.slug)).toContain('acme-co/helpdesk');

    // Staff-only surfaces stay closed to a builder (default-deny confinement) —
    // including the identity mirror: a builder must not write the directory
    // that authenticates builders.
    const tenants = await SELF.fetch('https://cp.test/api/tenants', {
      headers: { authorization: `Bearer ${token}` },
    });
    expect(tenants.status).toBe(403);
    const mirror = await SELF.fetch(`https://cp.test/api/tenants/${ulid()}/identities`, {
      method: 'PUT',
      headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
      body: JSON.stringify({ provider: PLATFORM_IDENTITY_PROVIDER, externalId: 'auth0|self', principal: ulid() }),
    });
    expect(mirror.status).toBe(403);
  });

  it('declines a signed-in user who has no workspace yet (fail closed)', async () => {
    const token = await sessionFor(ulid(), 'nobody@example.com'); // never seeded
    const res = await SELF.fetch('https://cp.test/api/verticals', {
      headers: { authorization: `Bearer ${token}` },
    });
    // No builder tenant → the reader declines → the API falls through to 401.
    expect(res.status).toBe(401);
  });

  /**
   * The studio's membership lookup (`/internal/builder/identity-tenants`) with the
   * `builder` ENTITLEMENT flag — the gate the hosted studio enforces. Access is a
   * property of the TEAM (granted in the console like any SKU), so what's under
   * test: the service-token gate, the flag flipping with grant, and expiry applied
   * at read (the kernel only enforces expiry at its own per-invoke gate, and
   * listEntitlements keeps lapsed rows visible — the lookup must not mistake a
   * lapsed trial for access).
   */
  const lookup = async () => {
    const res = await SELF.fetch('https://cp.test/internal/builder/identity-tenants', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-service-token': 'test-service-token' },
      body: JSON.stringify({ externalId: userId }),
    });
    expect(res.status).toBe(200);
    const body = (await res.json()) as { tenants: { slug: string; entitled: boolean }[] };
    return body.tenants.find((x) => x.slug === 'acme-co');
  };

  it('identity-tenants refuses without the service token (fail closed)', async () => {
    const res = await SELF.fetch('https://cp.test/internal/builder/identity-tenants', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ externalId: userId }),
    });
    expect(res.status).toBe(403);
  });

  it('tenant-status answers the studio a tenant\'s status, null for an unknown one, and only with the service token (#4379)', async () => {
    const ask = (tenantId: string, token?: string) => SELF.fetch('https://cp.test/internal/builder/tenant-status', {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...(token ? { 'x-service-token': token } : {}) },
      body: JSON.stringify({ tenantId }),
    });
    expect((await ask(t)).status).toBe(403);
    expect(await (await ask(t, 'test-service-token')).json()).toEqual({ status: 'active' });
    expect(await (await ask(ulid(), 'test-service-token')).json()).toEqual({ status: null });
  });

  it('a membership without the builder entitlement is listed, not entitled, with the login\'s principal there', async () => {
    expect(await lookup()).toMatchObject({ entitled: false, principal: me });
  });

  it('granting the builder entitlement to the TENANT entitles the membership', async () => {
    const grant = await SELF.fetch(`https://cp.test/api/tenants/${t}/entitlements/builder`, {
      method: 'PUT',
      headers: authed,
    });
    expect(grant.ok).toBe(true);
    expect(await lookup()).toMatchObject({ entitled: true });
  });

  it('an expired grant reads as not entitled — a lapsed trial closes the studio', async () => {
    const lapse = await SELF.fetch(`https://cp.test/api/tenants/${t}/entitlements/builder`, {
      method: 'PUT',
      headers: authed,
      body: JSON.stringify({ expiresAt: new Date(Date.now() - 60_000).toISOString() }),
    });
    expect(lapse.ok).toBe(true);
    expect(await lookup()).toMatchObject({ entitled: false });
  });
});

/**
 * The router kick's landing endpoint (platform-intents.md §"router kick"). The router
 * pings `/internal/drain-scope` so a scope's just-enqueued platform intent runs in
 * seconds. It is platform-secret gated, and this deployment binds no PLATFORM_SECRET —
 * so, per contracts' `assertPlatformCall`, an unconfigured secret is a REFUSAL, never a
 * bypass. The security-relevant property: a deployment that never set the secret must not
 * drain scopes for an anonymous caller. The drain's own logic is unit-tested in
 * control-plane-api's platform-drain suite; here we prove the surface fails closed.
 */
describe('router kick — /internal/drain-scope', () => {
  /**
   * #1705 PR 2, end to end through the route. The suite's own environment binds no platform
   * secret, and must not (the route-gate table below depends on it), so these call the worker with that
   * one variable added and every other binding real, the coalescer's namespace included.
   */
  describe('the exports branch (#1705 PR 2)', () => {
    const SECRET = 'drain-kick-test-secret';
    const staff = platformActorId.parse(ulid());
    const t = tenantId.parse(ulid());
    const producers = [ulid(), ulid()];
    /** A producer whose app serves a version recorded as handing everything to its broker (K-74). */
    const leaving = ulid();
    const leavingApp = 'acme/broker-crm';
    let fork = '';
    const kickRoute = (over: Record<string, unknown>, body: object) =>
      worker.fetch(
        new Request('https://cp.test/internal/drain-scope', {
          method: 'POST',
          headers: { 'content-type': 'application/json', 'x-substrat-platform': SECRET },
          body: JSON.stringify(body),
        }),
        { ...env, PLATFORM_SECRET: SECRET, ...over } as never,
      );
    const exportsKick = (scopeId: string, tenant: string = t) => ({ tenantId: tenant, scopeId, platformRequests: false, exports: true });
    /** A coalescer namespace that records whether it was ever asked for an object. */
    const spyNamespace = () => {
      const asked: string[] = [];
      return {
        asked,
        ns: {
          idFromName: (name: string) => {
            asked.push(name);
            return {};
          },
          get: () => ({ kick: async () => 'ran' }),
        },
      };
    };

    beforeAll(async () => {
      // Real producers in this deployment's own directory: active, primary, bound to a vertical.
      const host = new CloudflareScopeHost({ scope: env.SCOPE, controlPlane: env.CONTROL_PLANE });
      await host.admin.createTenant(staff, { id: t, slug: `kick-${t.toLowerCase()}`, name: 'Kick' });
      for (const s of producers) {
        await host.provisionScope(staff, { tenantId: t, scopeId: s as never, vertical: 'acme/crm' });
        await host.admin.activateScope(staff, t, s as never);
      }
      fork = await host.snapshotScope(staff, t, producers[0] as never);
      await host.admin.registerVertical(staff, { slug: leavingApp, name: 'Broker CRM', source: 'cli', ownerTenant: t });
      const id = ulid();
      await host.admin.publishVersion(staff, {
        id, verticalSlug: leavingApp, version: `1.0.${id.toLowerCase()}`, manifestDigest: `m-${id}`, permissionDigest: 'p', migrationDigest: 'g',
        deploymentRef: `broker-${id.toLowerCase()}`, manifestJson: JSON.stringify({ platformBroker: true, platformBrokerSweepHandOff: true }),
      });
      await host.admin.setVerticalServing(staff, leavingApp, { versionId: id, ref: `kick-${t.toLowerCase()}`, doClasses: [], migrationTag: 'v1' });
      await host.provisionScope(staff, { tenantId: t, scopeId: leaving as never, vertical: leavingApp });
      await host.admin.activateScope(staff, t, leaving as never);
    });

    it("asks the producer's coalescer, and a second kick inside the window is deferred, not a second pass", async () => {
      const first = await kickRoute({}, exportsKick(producers[0]!));
      expect(first.status).toBe(200);
      expect(await first.json()).toEqual({ drained: 0, done: 0, failed: 0, pending: 0, wake: INTENTS_TO_SCOPE, crossVertical: 'ran' });
      expect(await (await kickRoute({}, exportsKick(producers[0]!))).json()).toMatchObject({ crossVertical: 'deferred' });
      // Another producer is its own coalescer.
      expect(await (await kickRoute({}, exportsKick(producers[1]!))).json()).toMatchObject({ crossVertical: 'ran' });
    });

    it('a scope that is not an active primary install never reaches a coalescer (#1737 review)', async () => {
      for (const [scopeId, tenant] of [
        [ulid(), t], // unknown to the directory: a secret-holder minting ids
        [fork, t], // a fork is not the install
        [producers[1]!, ulid()], // a real producer named under the wrong tenant
      ] as const) {
        const spy = spyNamespace();
        const res = await kickRoute({ CROSS_VERTICAL_KICK: spy.ns }, exportsKick(scopeId, tenant));
        expect(res.status).toBe(200);
        expect(await res.json()).toMatchObject({ crossVertical: 'not-a-producer' });
        expect(spy.asked).toEqual([]);
      }
      // The twin: a real producer does reach its coalescer.
      const spy = spyNamespace();
      await kickRoute({ CROSS_VERTICAL_KICK: spy.ns }, exportsKick(producers[1]!));
      expect(spy.asked).toHaveLength(1);
    });

    it("#3365: an intents kick hands the scope to its drain object, and an id not on record mints none", async () => {
      const intentsKick = (scopeId: string) => ({ tenantId: t, scopeId, platformRequests: true, exports: false });
      const res = await kickRoute({}, intentsKick(producers[0]!));
      expect(res.status).toBe(200);
      // Run from the object's alarm, never in the router's `waitUntil` that this request lives in.
      expect(await res.json()).toEqual({ drained: 0, done: 0, failed: 0, pending: 0, drain: 'deferred', wake: INTENTS_TO_SCOPE });
      const spy = spyNamespace();
      expect(await (await kickRoute({ PLATFORM_DRAIN_KICK: spy.ns }, intentsKick(ulid()))).json()).toMatchObject({ drain: 'not-on-record' });
      expect(spy.asked).toEqual([]);
    });

    it('a store asking to be opened has the one the scope is routed to opened, by the move that one names, and asks for no drain', async () => {
      const sent: string[] = [];
      const script = {
        fetch: async (input: Request | string, init?: RequestInit) => {
          const req = new Request(input, init);
          const path = new URL(req.url).pathname;
          if (path !== '/internal/move-seal') return path === '/internal/kept-copy' ? Response.json({ kept: null }) : new Response(null, { status: 404 });
          const { act, moveId } = (await req.json()) as { act: string; moveId: string | null };
          const opened = sent.some((call) => call === `${act} m1`);
          sent.push(`${act} ${moveId}`);
          return Response.json(moveId === null ? { refused: 'changed', ...(opened ? {} : { left: 'm1' }) } : { done: true });
        },
      };
      const asked: string[] = [];
      const spy = spyNamespace();
      const ask = { tenantId: t, scopeId: leaving, platformRequests: false, events: false, source: 'scope', awaits: true };
      const res = await kickRoute({ DISPATCH: { get: (ref: string) => (asked.push(ref), script) }, PLATFORM_DRAIN_KICK: spy.ns }, ask);
      expect([res.status, await res.json()]).toEqual([200, { opened: true }]);
      expect([sent, new Set(asked), spy.asked]).toEqual([['open null', 'open m1', 'open null'], new Set([`kick-${t.toLowerCase()}`]), []]);
      expect((await kickRoute({ DISPATCH: undefined }, ask)).status).toBe(503);
    });

    it("K-69: a scope's own wake asking for its lake is answered `pass` and ships nothing, whatever SCOPE_WAKE_PHASES says", async () => {
      const asks: (readonly string[] | undefined)[] = [];
      const ns = {
        idFromName: (name: string) => ({ name }),
        get: () => ({ kick: async (_t: string, _s: string, wants?: readonly string[]) => (asks.push(wants), 'ran') }),
      };
      // The lake wired as production wires it, and the value its runbook planned: no longer read.
      const over = {
        PLATFORM_DRAIN_KICK: ns, SUBSTRAT_OUTBOX_STREAM: { send: async () => {} }, DISPATCH: {},
        SCOPE_WAKE_PHASES: 'platform-requests,events',
      };
      const wake = async (platformRequests: boolean) => {
        const res = await kickRoute(over, { tenantId: t, scopeId: producers[0]!, platformRequests, exports: false, events: true, source: 'scope' });
        return (await res.json()) as { wake: unknown; lake?: unknown };
      };
      const both = await wake(true);
      expect(both.wake).toEqual(INTENTS_TO_SCOPE);
      const lakeOnly = await wake(false);
      expect(lakeOnly.wake).toEqual(INTENTS_TO_SCOPE);
      expect(lakeOnly.lake).toBeUndefined();
      // The intents reach the drain object; the lake never does.
      expect(asks).toEqual([['intents', SCOPE_WAKE_KICK]]);
    });

    it("#3461: a scope's own wake asking for its intents is remembered past the coalescer's cleanup; a router kick is not", async () => {
      const scope = producers[1]!;
      const kicks = { PLATFORM_DRAIN_KICK: (env as unknown as { PLATFORM_DRAIN_KICK: DurableObjectNamespace }).PLATFORM_DRAIN_KICK };
      const ask = (extra: object) => kickRoute({}, { tenantId: t, scopeId: scope, platformRequests: true, exports: false, ...extra });
      expect(await (await ask({})).json()).toMatchObject({ drain: expect.any(String) });
      expect(await scopeWokeAtFor(kicks, t, scope as never)).toBeNull();
      const before = new Date().toISOString();
      expect(await (await ask({ source: 'scope' })).json()).toMatchObject({ drain: expect.any(String) });
      const woke = await scopeWokeAtFor(kicks, t, scope as never);
      expect(woke !== null && woke >= before).toBe(true);
      // The window's end with nothing left to run clears the coalescer's own state, and only that.
      const stub = kicks.PLATFORM_DRAIN_KICK.get(kicks.PLATFORM_DRAIN_KICK.idFromName(kickCoalescerName(t, scope as never)));
      await runInDurableObject(stub, async (_o, state) => {
        const prior = await state.storage.get<Record<string, unknown>>('state');
        await state.storage.put('state', { ...prior, dirty: false, lastStartedAt: 0 });
        // Ahead, so only the test runs it.
        await state.storage.setAlarm(Date.now() + 60_000);
      });
      expect(await runDurableObjectAlarm(stub)).toBe(true);
      expect(await runInDurableObject(stub, async (_o, state) => [...(await state.storage.list()).keys()])).toEqual([SCOPE_WOKE_AT_KEY]);
      expect(await scopeWokeAtFor(kicks, t, scope as never)).toBe(woke);
    });

    it("A5, K-74: tells an install live only while its running version leaves the drain, a fork always off, and declines a broker's ask unless it is live", async () => {
      const intentsKick = (scopeId: string, extra: object = {}) => ({ tenantId: t, scopeId, platformRequests: true, exports: false, ...extra });
      const wakeOf = async (over: Record<string, unknown>, body: object) => ((await (await kickRoute(over, body)).json()) as { wake: unknown }).wake;
      // The version is read where this deployment can reach the app (DISPATCH beside the secret).
      const reads = { DISPATCH: {} };
      // Live: the scope keeps looking on its back-off, which is the backstop behind its broker.
      expect(await wakeOf(reads, intentsKick(leaving))).toEqual({ ...INTENTS_TO_SCOPE, broker: 'live' });
      // A version on no record, a deployment that cannot read one, and a fork: drain only.
      expect(await wakeOf(reads, intentsKick(producers[0]!))).toMatchObject({ broker: 'off' });
      expect(await wakeOf({ DISPATCH: undefined }, intentsKick(leaving))).toMatchObject({ broker: 'off' });
      expect(await wakeOf(reads, intentsKick(fork))).toMatchObject({ broker: 'off' });

      const spy = spyNamespace();
      const declined = await (await kickRoute({ ...reads, PLATFORM_DRAIN_KICK: spy.ns }, intentsKick(producers[0]!, { broker: true }))).json();
      expect(declined).toMatchObject({ broker: 'declined', drained: 0 });
      expect(spy.asked).toEqual([]);
      const driven = await (await kickRoute({ ...reads, PLATFORM_DRAIN_KICK: spy.ns }, intentsKick(leaving, { broker: true }))).json();
      expect(driven).toMatchObject({ drain: 'ran' });
      expect(spy.asked).toHaveLength(1);
    });

    it("A6: ships a live install's lake from its drain object for the broker only where the lake is switched on and wired, and the pass hands it there", async () => {
      const asks: { name: string; wants: readonly string[] | undefined }[] = [];
      let answer: () => Promise<string> = async () => 'ran';
      const ns = {
        idFromName: (name: string) => ({ name }),
        get: (id: { name: string }) => ({
          kick: async (_t: string, _s: string, wants?: readonly string[]) => (asks.push({ name: id.name, wants }), answer()),
        }),
      };
      const wired = { PLATFORM_DRAIN_KICK: ns, SUBSTRAT_OUTBOX_STREAM: { send: async () => {} }, DISPATCH: {} };
      const on = { ...wired, DELIVERY_BROKER_LAKE: t };
      const lakeAsk = (scopeId: string) => ({ tenantId: t, scopeId, platformRequests: false, events: true, broker: true, lake: true });
      const ask = async (over: Record<string, unknown>, scopeId = leaving) => {
        const res = await kickRoute(over, lakeAsk(scopeId));
        return { status: res.status, body: (await res.json()) as { brokerLake?: string; broker?: string; wake: Record<string, unknown> } };
      };

      // Switched on and wired: the scope is told, and the ask queues the events for the broker, unheld.
      const shipping = await ask(on);
      expect(shipping).toMatchObject({ status: 200, body: { brokerLake: 'shipping', wake: { broker: 'live', brokerLake: true } } });
      expect(asks).toEqual([{ name: kickCoalescerName(t, leaving as never), wants: ['events', 'broker-lake'] }]);
      asks.length = 0;
      // Every other answer leaves the event to the drain, and kicks nothing: live without the lake, the
      // lake without live, a deployment that does not ship from the drain object, a fork.
      for (const [over, scopeId] of [
        [wired, leaving],
        [on, producers[0]!],
        [{ ...on, SUBSTRAT_OUTBOX_STREAM: undefined }, leaving],
        [on, fork],
      ] as const) {
        const { status, body } = await ask(over, scopeId);
        expect(status).toBe(200);
        expect(body.brokerLake === 'shipping').toBe(false);
        expect(body.wake.brokerLake).toBeUndefined();
      }
      expect(asks).toEqual([]);
      // A drain object out of reach is a failure the broker retries, never a ship somebody else runs.
      answer = async () => {
        throw new Error('unreachable');
      };
      expect(await ask(on)).toMatchObject({ status: 503, body: { code: 'unavailable' } });

      // The pass: an owned scope goes to its drain object (held, so the broker asks first) and the pass
      // ships nothing for it; anything else stays the pass's.
      answer = async () => 'ran';
      asks.length = 0;
      const rec = (await new CloudflareScopeHost({ scope: env.SCOPE, controlPlane: env.CONTROL_PLANE }).admin.getScopeRecord(staff, t, leaving as never))!;
      const passEnv = { ...env, PLATFORM_SECRET: SECRET } as never as Parameters<typeof delegateLakeToDrainObject>[0];
      expect(await delegateLakeToDrainObject({ ...passEnv, ...on } as never, rec)).toBe(true);
      expect(asks).toEqual([{ name: kickCoalescerName(t, leaving as never), wants: ['events'] }]);
      expect(await delegateLakeToDrainObject({ ...passEnv, ...wired } as never, rec)).toBe(false);
      expect(asks).toHaveLength(1);
    });

    it("D-90 (§5): tells a live install its peer calls are the broker's only while switched on, and hands every peer ask it does not deliver to the drain", async () => {
      const spy = spyNamespace();
      const reads = { DISPATCH: {}, PLATFORM_DRAIN_KICK: spy.ns };
      const on = { ...reads, DELIVERY_BROKER_PEER: `${t}:${leavingApp}` };
      const peerAsk = (scopeId: string, extra: object = {}) =>
        ({ tenantId: t, scopeId, platformRequests: false, events: false, broker: true, peerIntent: ulid(), ...extra });
      const ask = async (over: Record<string, unknown>, body: object) => {
        const res = await kickRoute(over, body);
        return { status: res.status, body: (await res.json()) as { peer?: unknown; broker?: string; wake: Record<string, unknown> } };
      };
      const wakeOf = async (over: Record<string, unknown>, scopeId: string) =>
        (await ask(over, { tenantId: t, scopeId, platformRequests: true, exports: false, source: 'scope', brokerEnvironments: true })).body.wake;

      // Off by default: the scope is told nothing of peer calls, so it owes them the live receiver as before.
      expect((await wakeOf(reads, leaving)).brokerPeer).toBeUndefined();
      // On: a live install of the app it names is told; another app's install, a scope off the broker, a fork are not.
      expect(await wakeOf(on, leaving)).toMatchObject({ broker: 'live', brokerPeer: true });
      for (const scopeId of [producers[0]!, fork]) expect((await wakeOf(on, scopeId)).brokerPeer).toBeUndefined();
      spy.asked.length = 0;

      // A call still owed the broker after the switch went off is handed to the drain at its next attempt.
      expect(await ask(reads, peerAsk(leaving))).toMatchObject({ status: 200, body: { peer: { owned: false } } });
      // A scope that is not live declines the broker outright, as it does any broker ask: no peer answer at all.
      expect(await ask(on, peerAsk(producers[0]!))).toMatchObject({ status: 200, body: { broker: 'declined' } });
      expect((await ask(on, peerAsk(producers[0]!))).body.peer).toBeUndefined();
      // Switched on, with a deployment this control plane cannot reach: nothing is delivered here, the drain's.
      expect(await ask(on, peerAsk(leaving))).toMatchObject({ status: 200, body: { peer: { owned: false } } });
      // An ask that names no well-formed intent, or is not a broker's, asks for no delivery and gets no peer answer.
      expect((await ask(on, peerAsk(leaving, { peerIntent: 'not-an-id' }))).body.peer).toBeUndefined();
      expect((await ask(on, peerAsk(leaving, { broker: false }))).body.peer).toBeUndefined();
      // A scope whose record cannot be read now is not one that is off: the broker keeps the call and asks again.
      const unreadable = { ...on, CONTROL_PLANE: { idFromName: () => ({}), get: () => ({ getScopeRecord: async () => { throw new Error('the read failed'); } }) } };
      for (const body of [peerAsk(leaving), { tenantId: t, scopeId: leaving, platformRequests: true, events: false, broker: true, peerCall: ulid() }])
        expect(await ask(unreadable, body)).toMatchObject({ status: 503, body: { code: 'unavailable' } });
      // A peer ask drains nothing: the scope's drain object is never asked by it.
      expect(spy.asked).toEqual([]);
    });

    it("D-90 (§5): a live receiver's drain ask names the peer call it delivers, and the scope's going-live kick holds none while switched on", async () => {
      const asks: (readonly string[] | undefined)[] = [];
      const ns = {
        idFromName: (name: string) => ({ name }),
        get: () => ({ kick: async (_t: string, _s: string, wants?: readonly string[]) => (asks.push(wants), 'ran') }),
      };
      const reads = { DISPATCH: {}, PLATFORM_DRAIN_KICK: ns };
      const on = { ...reads, DELIVERY_BROKER_PEER: `${t}:${leavingApp}` };
      const call = ulid();
      const liveAsk = { tenantId: t, scopeId: leaving, platformRequests: true, events: false, broker: true, peerCall: call };
      const goingLive = { tenantId: t, scopeId: leaving, platformRequests: true, events: false, source: 'scope', brokerEnvironments: true, broker: true };

      // Off: nothing is held, and the name is kept all the same: switched on again, it is what the call is followed by.
      for (const body of [liveAsk, goingLive]) expect((await kickRoute(reads, body)).status).toBe(200);
      expect(asks).toEqual([['intents', 'broker', `broker-peer-returned:${call}`], ['intents', 'broker', 'scope-wake']]);
      asks.length = 0;
      // On: the named call is the way back past the peer hold, and the going-live kick holds no peer call.
      for (const body of [liveAsk, goingLive]) expect((await kickRoute(on, body)).status).toBe(200);
      expect(asks).toEqual([
        ['intents', 'broker', `broker-peer-returned:${call}`],
        ['intents', 'broker', 'broker-seed', 'scope-wake'],
      ]);
      asks.length = 0;
      // A scope that handed the calls it held to its broker says so, and no drain takes them for it.
      expect((await kickRoute(on, { ...goingLive, [PLATFORM_BROKER_PEER_HANDOVER_MARK]: true })).status).toBe(200);
      expect(asks).toEqual([['intents', 'broker', 'scope-wake']]);
      asks.length = 0;
      // Only a broker's ask names a call, and only a well-formed id.
      for (const body of [{ ...liveAsk, broker: false }, { ...liveAsk, peerCall: 'not-an-id' }]) expect((await kickRoute(on, body)).status).toBe(200);
      expect(asks).toEqual([['intents'], ['intents', 'broker']]);
    });

    it('D-90 (§5): a queued peer call of a held scope waits at its broker, and longer while the scope is archived', () => {
      expect(heldPeerCall('suspended', 0)).toEqual({ deferred: true, reason: 'the scope is suspended' });
      for (const status of ['archiving', 'archived'] as const)
        expect(heldPeerCall(status, 0)).toEqual({ deferred: true, reason: `the scope is ${status}`, until: '1970-01-01T06:00:00.000Z' });
    });

    it("A6: gives a named environment's lake to its broker only beside the environments switch, while the environment has connections of its own", async () => {
      const asks: { name: string; wants: readonly string[] | undefined }[] = [];
      const ns = {
        idFromName: (name: string) => ({ name }),
        get: (id: { name: string }) => ({ kick: async (_t: string, _s: string, wants?: readonly string[]) => (asks.push({ name: id.name, wants }), 'ran') }),
      };
      const wired = { PLATFORM_DRAIN_KICK: ns, SUBSTRAT_OUTBOX_STREAM: { send: async () => {} }, DISPATCH: {} };
      const lakeOn = { ...wired, DELIVERY_BROKER_LAKE: t };
      const envsOn = { ...lakeOn, DELIVERY_BROKER_LAKE_ENVIRONMENTS: `${t}:acme/crm` };
      // The pinned preview that is the app's staging environment, given connections of its own.
      const host = new CloudflareScopeHost({ scope: env.SCOPE, controlPlane: env.CONTROL_PLANE });
      const staging = scopeIdSchema.parse(ulid());
      await host.provisionScope(staff, {
        tenantId: t, scopeId: staging, vertical: 'acme/crm', kind: 'preview', slug: previewScopeSlug('acme/crm', 'staging'),
        forkedFrom: producers[0] as never, forkedAt: new Date().toISOString(),
      });
      await host.admin.activateScope(staff, t, staging);
      const where = { tenantId: t, vertical: 'acme/crm', name: 'staging' };
      await host.admin.defineEnvironment(staff, where);
      await host.admin.setEnvironmentEffects(staff, where, 'own-connections');
      const ask = async (over: Record<string, unknown>) => {
        const res = await kickRoute(over, { tenantId: t, scopeId: staging, platformRequests: false, events: true, broker: true, lake: true });
        return (await res.json()) as { brokerLake?: string; broker?: string; wake: Record<string, unknown> };
      };
      const rec = (await host.admin.getScopeRecord(staff, t, staging))!;
      const passEnv = { ...env, PLATFORM_SECRET: SECRET } as never as Parameters<typeof delegateLakeToDrainObject>[0];

      // The pass reads a preview's reach only for a tenant and app inside the rollout: a canary for
      // another app, or the lake switch alone, costs no directory call at all, and the drain keeps the lake.
      let reads = 0;
      const directory = {
        idFromName: (name: string) => env.CONTROL_PLANE.idFromName(name),
        get: (id: DurableObjectId) => (reads++, env.CONTROL_PLANE.get(id)),
      };
      for (const over of [lakeOn, { ...lakeOn, DELIVERY_BROKER_LAKE_ENVIRONMENTS: `${t}:acme/shop` }, { ...lakeOn, DELIVERY_BROKER_LAKE_ENVIRONMENTS: ulid() }]) {
        expect(await delegateLakeToDrainObject({ ...passEnv, ...over, CONTROL_PLANE: directory } as never, rec)).toBe(false);
      }
      expect(reads).toBe(0);
      expect(await delegateLakeToDrainObject({ ...passEnv, ...envsOn, CONTROL_PLANE: directory } as never, rec)).toBe(true);
      expect(reads).toBeGreaterThan(0);
      asks.length = 0;
      // The lake switch alone: the environment's broker is live, but its lake stays the drain's.
      expect(await ask(lakeOn)).toMatchObject({ brokerLake: 'declined', wake: { broker: 'live', brokerEnvironment: 'staging' } });
      expect((await ask(lakeOn)).wake.brokerLake).toBeUndefined();
      expect(await delegateLakeToDrainObject({ ...passEnv, ...lakeOn } as never, rec)).toBe(false);
      expect(asks).toEqual([]);
      // Named as well: the ask ships through the staging scope's own drain object, and the pass hands it there.
      expect(await ask(envsOn)).toMatchObject({ brokerLake: 'shipping', wake: { broker: 'live', brokerEnvironment: 'staging', brokerLake: true } });
      expect(await delegateLakeToDrainObject({ ...passEnv, ...envsOn } as never, rec)).toBe(true);
      expect(asks).toEqual([
        { name: kickCoalescerName(t, staging), wants: ['events', 'broker-lake'] },
        { name: kickCoalescerName(t, staging), wants: ['events'] },
      ]);
      asks.length = 0;
      // The environment taken back to no effects of its own: the lake is the drain's again at once.
      await host.admin.setEnvironmentEffects(staff, where, 'none');
      const back = await ask(envsOn);
      expect(back).toMatchObject({ broker: 'declined', wake: { broker: 'off' } });
      expect(back.brokerLake).toBeUndefined();
      expect(await delegateLakeToDrainObject({ ...passEnv, ...envsOn } as never, rec)).toBe(false);
      expect(asks).toEqual([]);
    });

    it("separates a live app's wake and broker kick from an issuer's drain on the same tenant", async () => {
      const host = new CloudflareScopeHost({ scope: env.SCOPE, controlPlane: env.CONTROL_PLANE });
      const issuerScope = scopeIdSchema.parse(ulid());
      await host.provisionScope(staff, { tenantId: t, scopeId: issuerScope, vertical: 'acme/auth-server' });
      await host.admin.activateScope(staff, t, issuerScope);
      const spy = spyNamespace();
      // No issuer mail is configured here, so the issuer is drain only.
      const live = { DISPATCH: {}, PLATFORM_DRAIN_KICK: spy.ns };
      const kick = async (over: Record<string, unknown>, scopeId: string, broker = false) =>
        (await kickRoute(over, { tenantId: t, scopeId, platformRequests: true, broker })).json();

      expect(await kick(live, leaving, true)).toMatchObject({
        drain: 'ran', wake: { platformRequests: 'scope', broker: 'live' },
      });
      expect(await kick(live, issuerScope, true)).toMatchObject({ broker: 'declined', drained: 0 });
      expect(await kick(live, issuerScope)).toMatchObject({ drain: 'ran', wake: { broker: 'off' } });
      expect(spy.asked).toHaveLength(2);
    });

    it('a coalescer that is unavailable loses the kick quietly: 200, and the sweep is the backstop', async () => {
      const broken = {
        idFromName: () => ({}),
        get: () => ({
          kick: async () => {
            throw new Error('Durable Object is overloaded');
          },
        }),
      };
      const res = await kickRoute({ CROSS_VERTICAL_KICK: broken }, exportsKick(producers[0]!));
      expect(res.status).toBe(200);
      expect(await res.json()).toMatchObject({ crossVertical: 'lost' });
    });

    it('an unbound coalescer runs nothing, and says so', async () => {
      await expect(
        kickCrossVertical({ CROSS_VERTICAL_KICK: undefined }, { tenantId: tenantId.parse(ulid()), scopeId: ulid() as never }),
      ).resolves.toBe('unwired');
    });
  });

  it("drains a response-named scope only when it is a live primary install of the routed scope's tenant and vertical", () => {
    const live = { status: 'active', kind: 'org', forkedFrom: null } as const;
    const scope = (tenantId: string, vertical: string | null, over: object = {}) => ({ ...live, tenantId, vertical, ...over }) as never;
    const routed = scope('t1', 'drive');
    expect(sameDeploymentScope(routed, scope('t1', 'drive'))).toBe(true);
    expect(sameDeploymentScope(routed, scope('t1', 'crm'))).toBe(false); // another vertical's scope
    expect(sameDeploymentScope(routed, scope('t2', 'drive'))).toBe(false); // another tenant's
    expect(sameDeploymentScope(routed, undefined)).toBe(false); // not on record
    expect(sameDeploymentScope(scope('t1', null), scope('t1', null))).toBe(false); // no vertical serves it
    expect(sameDeploymentScope(routed, scope('t1', 'drive', { kind: 'preview' }))).toBe(false); // a preview runs other code (#2005)
    expect(sameDeploymentScope(routed, scope('t1', 'drive', { forkedFrom: 'x' }))).toBe(false); // a fork
    expect(sameDeploymentScope(routed, scope('t1', 'drive', { status: 'archived' }))).toBe(false); // not active
    expect(sameDeploymentScope(scope('t1', 'drive', { kind: 'preview' }), scope('t1', 'drive'))).toBe(false); // a preview cannot aim at production
  });

  it('reads what the kick asks for: a legacy router means the intent drain, and only `true` runs edges', () => {
    expect(drainKickOf({})).toEqual({ intents: true, exports: false, events: false, broker: false, brokerEnvironments: false, lake: false, peerIntent: null, peerCall: null });
    expect(drainKickOf({ platformRequests: true, exports: false })).toEqual({ intents: true, exports: false, events: false, broker: false, brokerEnvironments: false, lake: false, peerIntent: null, peerCall: null });
    expect(drainKickOf({ platformRequests: false, exports: true })).toEqual({ intents: false, exports: true, events: false, broker: false, brokerEnvironments: false, lake: false, peerIntent: null, peerCall: null });
    expect(drainKickOf({ platformRequests: true, exports: true })).toEqual({ intents: true, exports: true, events: false, broker: false, brokerEnvironments: false, lake: false, peerIntent: null, peerCall: null });
    expect(drainKickOf({ platformRequests: false, exports: 'yes' })).toEqual({ intents: false, exports: false, events: false, broker: false, brokerEnvironments: false, lake: false, peerIntent: null, peerCall: null });
    // K-69: a scope's own wake asking for its lake shipment alone is not a legacy kick.
    expect(drainKickOf({ platformRequests: false, events: true })).toEqual({ intents: false, exports: false, events: true, broker: false, brokerEnvironments: false, lake: false, peerIntent: null, peerCall: null });
    // A5 (#3471): a delivery broker's ask, only on a literal `true`.
    expect(drainKickOf({ platformRequests: true, broker: true })).toMatchObject({ intents: true, broker: true });
    expect(drainKickOf({ platformRequests: true, broker: 'yes' })).toMatchObject({ broker: false, brokerEnvironments: false, lake: false });
    // #3639: a scope that can name its environment's broker says so; a broker's own ask is from one.
    expect(drainKickOf({ platformRequests: true, brokerEnvironments: true })).toMatchObject({ brokerEnvironments: true });
    expect(drainKickOf({ platformRequests: true, brokerEnvironments: 'yes' })).toMatchObject({ brokerEnvironments: false });
    expect(drainKickOf({ platformRequests: true, broker: true })).toMatchObject({ brokerEnvironments: true });
    // A6 (#3472): a lake ask is a broker's alone.
    expect(drainKickOf({ platformRequests: false, events: true, broker: true, lake: true })).toMatchObject({ intents: false, events: true, broker: true, lake: true });
    expect(drainKickOf({ platformRequests: false, events: true, lake: true })).toMatchObject({ broker: false, lake: false });
    expect(drainKickOf({ platformRequests: false, events: true, broker: true, lake: 'yes' })).toMatchObject({ lake: false });
    // D-90 §5: a broker's ask may name the peer call it is retrying; nobody else's may.
    const call = ulid();
    expect(drainKickOf({ platformRequests: true, broker: true, peerCall: call })).toMatchObject({ peerCall: call });
    expect(drainKickOf({ platformRequests: true, peerCall: call })).toMatchObject({ peerCall: null });
    expect(drainKickOf({ platformRequests: true, broker: true, peerCall: 'not-an-id' })).toMatchObject({ peerCall: null });
  });

  it("tells a named environment's own scope its environment, only when its reach was read, and production none (#3639)", () => {
    const t = ulid();
    const env = {};
    const install = { tenantId: t, vertical: 'acme/shop', status: 'active', kind: 'shop', forkedFrom: null, slug: 'shop' } as unknown as Scope;
    const staging = { ...install, kind: 'preview', slug: 'shop--staging', forkedFrom: ulid() } as unknown as Scope;
    // K-74: every scope that may be told live is selected, pending its version's proof.
    expect(deliveryOfScope(env, install)).toEqual({ mode: 'live' });
    expect(deliveryOfScope(env, install, 'all')).toEqual({ mode: 'live' });
    expect(deliveryOfScope(env, staging, 'own')).toEqual({ mode: 'live', environment: 'staging' });
    // A scope from before, whose reach the plane did not read, and one nobody gave connections: off.
    expect(deliveryOfScope(env, staging)).toEqual({ mode: 'off' });
    expect(deliveryOfScope(env, staging, 'none')).toEqual({ mode: 'off' });
    // Without a proof nothing is selected, and no environment is named either.
    expect(deliveryOfScope(env, staging, 'own', deliveryBrokerSwitchesOf(env, false))).toEqual({ mode: 'off' });
    expect(deliveryModeForScope(env, staging)).toBe('off');
    // A live environment is held from every kick but its broker's, as production is.
    const live = deliveryOfScope(env, staging, 'own').mode;
    expect(brokerHoldFrom(live, false, Date.now())).toBeDefined();
    expect(brokerHoldFrom(live, true, Date.now())).toBeUndefined();
    // A6 (#3472): the lake switch alone gives the broker the production install's lake; an environment's
    // stays the drain's until the environments switch names it too, and then only by its reach.
    const wired = { PLATFORM_DRAIN_KICK: {}, SUBSTRAT_OUTBOX_STREAM: {}, DISPATCH: {}, PLATFORM_SECRET: 's' };
    const lakeOn = { ...wired, DELIVERY_BROKER_LAKE: t } as never;
    expect(deliveryOfScope(lakeOn, install)).toEqual({ mode: 'live', lake: true });
    expect(deliveryOfScope(lakeOn, staging, 'own')).toEqual({ mode: 'live', environment: 'staging' });
    const envsOn = { ...wired, DELIVERY_BROKER_LAKE: t, DELIVERY_BROKER_LAKE_ENVIRONMENTS: t } as never;
    expect(deliveryOfScope(envsOn, staging, 'own')).toEqual({ mode: 'live', environment: 'staging', lake: true });
    expect(deliveryOfScope(envsOn, install)).toEqual({ mode: 'live', lake: true });
    expect(deliveryOfScope(envsOn, staging)).toEqual({ mode: 'off' });
    expect(deliveryOfScope(envsOn, staging, 'none')).toEqual({ mode: 'off' });
    expect(deliveryOfScope({ ...wired, DELIVERY_BROKER_LAKE_ENVIRONMENTS: t } as never, staging, 'own')).toEqual({ mode: 'live', environment: 'staging' });
    // D-90 (§5): the peer switch gives the broker the install's queued peer calls; and its
    // environment's too, unless those are stopped: then they are the drain's, which settles them inert.
    const peerOn = { DELIVERY_BROKER_PEER: t } as never;
    expect(deliveryOfScope(peerOn, install)).toEqual({ mode: 'live', peer: true });
    expect(deliveryOfScope(peerOn, staging, 'own')).toEqual({ mode: 'live', environment: 'staging', peer: true });
    expect(deliveryOfScope(peerOn, staging, 'none')).toEqual({ mode: 'off' });
    expect(deliveryOfScope({ DELIVERY_BROKER_PEER: t, ENVIRONMENT_QUEUED_PEER_CALLS: 'off' } as never, staging, 'own')).toEqual({ mode: 'live', environment: 'staging' });
    // G (#3473): a retired drain is told to the drain only where the scope is live, environments included.
    const retired = { DELIVERY_DRAIN_RETIRED: t };
    expect(deliveryOfScope(retired, install)).toEqual({ mode: 'live', drainRetired: true });
    expect(deliveryOfScope(retired, staging, 'own')).toEqual({ mode: 'live', environment: 'staging', drainRetired: true });
    expect(deliveryOfScope(retired, install, undefined, deliveryBrokerSwitchesOf(retired, false))).toEqual({ mode: 'off' });
  });

  it('K-74, D-83: tells a live scope to owe the relay only while scripts are given one, a named environment only by its own opt-in', () => {
    const t = ulid();
    const install = { tenantId: t, vertical: 'acme/shop', status: 'active', kind: 'shop', forkedFrom: null, slug: 'shop' } as unknown as Scope;
    const staging = { ...install, kind: 'preview', slug: 'shop--staging', forkedFrom: ulid() } as unknown as Scope;
    const on = { DELIVERY_BROKER_RELAY: t, SUPERVISOR_RELAY_SERVICE: 'substrat-router' };
    expect(deliveryOfScope(on, install)).toEqual({ mode: 'live', relay: true });
    // No relay service, no relay: no broker could relay what it would be owed.
    expect(deliveryOfScope({ ...on, SUPERVISOR_RELAY_SERVICE: undefined }, install)).toEqual({ mode: 'live' });
    expect(deliveryOfScope(on, staging, 'own')).toEqual({ mode: 'live', environment: 'staging' });
    const environments = { ...on, ENVIRONMENT_BROKER_RELAY: 'on' };
    expect(deliveryOfScope(environments, staging, 'own')).toEqual({ mode: 'live', environment: 'staging', relay: true });
    // An environment given no connections of its own runs no broker, so it owes nothing either.
    expect(deliveryOfScope(environments, staging, 'none')).toEqual({ mode: 'off' });
  });

  it('makes the issuer live in production only where its mail is routed to its broker (K-74)', async () => {
    const t = ulid();
    const app = 'acme/auth-server';
    const issuer = { tenantId: t, vertical: app, status: 'active', kind: 'app', forkedFrom: null, slug: 'auth-server' } as unknown as Scope;
    const preview = { ...issuer, kind: 'preview', slug: 'auth-server--staging', forkedFrom: ulid() } as unknown as Scope;
    const configured = { AUTH_SERVER_MAIL_BROKER_APP: app, PLATFORM_DRAIN_KICK: {} as DurableObjectNamespace };
    const wired = { ...configured, AUTH_SERVER_MAIL_BROKER_SERVICE: 'control-plane-test' };
    // Its mail goes to the broker only with the service named and the drain object bound.
    expect(deliveryOfScope(configured, issuer)).toEqual({ mode: 'off' });
    expect(deliveryOfScope({ ...wired, PLATFORM_DRAIN_KICK: undefined }, issuer)).toEqual({ mode: 'off' });
    expect(deliveryOfScope(wired, issuer)).toEqual({ mode: 'live', issuerMail: true });
    // A named environment of it, and an issuer the setting does not name, hand nothing off.
    expect(deliveryOfScope(wired, preview, 'own')).toEqual({ mode: 'off' });
    expect(deliveryOfScope(wired, { ...issuer, vertical: 'other/auth-server' })).toEqual({ mode: 'off' });
    // Its version is asked nothing, and a retired drain is never told to it: its mail takes its own path.
    expect(await effectiveDeliveryOfScope(wired as never, issuer)).toEqual({ mode: 'live', issuerMail: true });
    expect(await effectiveDeliveryOfScope({ ...wired, DELIVERY_DRAIN_RETIRED: t } as never, issuer)).toEqual({ mode: 'live', issuerMail: true });
    expect(await effectiveDeliveryOfScope(configured as never, issuer)).toEqual({ mode: 'off' });
  });

  it('K-74: tells a production install live only while its running version leaves the drain', async () => {
    const tenant = tenantId.parse(ulid());
    const actor = platformActorId.parse(ACTOR);
    const slug = `broker-wave-${tenant.toLowerCase()}`;
    const vertical = `acme/${slug}`;
    const host = new CloudflareScopeHost({ scope: env.SCOPE, controlPlane: env.CONTROL_PLANE });
    await host.admin.createTenant(actor, { id: tenant, slug, name: 'Broker wave' });
    await host.admin.registerVertical(actor, { slug: vertical, name: 'Broker wave', source: 'cli', ownerTenant: tenant });
    const publish = async (version: string, platformBroker?: boolean, platformBrokerSweepHandOff?: boolean) => {
      const id = ulid();
      await host.admin.publishVersion(actor, {
        id, verticalSlug: vertical, version, manifestDigest: `m-${id}`, permissionDigest: 'p', migrationDigest: 'g',
        deploymentRef: `broker-${id.toLowerCase()}`, manifestJson: JSON.stringify({ platformBroker, platformBrokerSweepHandOff }),
      });
      return id;
    };
    const [old, supported, handsOff] = [await publish('1.0.0'), await publish('1.0.1', true), await publish('1.0.2', true, true)];
    const install = { tenantId: tenant, vertical, status: 'active', kind: 'install', forkedFrom: null, slug, verticalVersionId: old } as Scope;
    const reads = { ...env, DISPATCH: {}, PLATFORM_SECRET: 's' };
    const modeUnder = async (over: object, versionId: string, rec: object = {}, reach?: 'own') =>
      effectiveDeliveryOfScope({ ...reads, ...over } as never, { ...install, verticalVersionId: versionId, ...rec } as Scope, reach);

    // Live once its version hands everything to the broker; any other version, or one on no record, is drain only.
    expect(await modeUnder({}, handsOff)).toEqual({ mode: 'live' });
    for (const versionId of [old, supported, ulid()]) expect(await modeUnder({}, versionId)).toEqual({ mode: 'off' });
    // Without the means to read a version, nothing is live.
    expect(await effectiveDeliveryOfScope({ ...env, DISPATCH: undefined, PLATFORM_SECRET: 's' } as never, { ...install, verticalVersionId: handsOff })).toEqual({ mode: 'off' });
    // The serving pointer is read where the scope names its reference, and one it cannot place is drain only.
    const servingRef = slug;
    await host.admin.setVerticalServing(actor, vertical, { versionId: handsOff, ref: servingRef, doClasses: [], migrationTag: 'v1' });
    expect(await modeUnder({}, old, { servingRef })).toEqual({ mode: 'live' });
    expect(await modeUnder({}, handsOff, { servingRef: 'unrecorded' })).toEqual({ mode: 'off' });
    // A named environment is live unjudged: its script is no version the registry can place.
    expect(await modeUnder({}, old, { kind: 'preview', slug: `${slug}--staging` }, 'own')).toEqual({ mode: 'live', environment: 'staging' });
    // Drain only means unheld: the regular drain runs its intents at once.
    expect(brokerHoldFrom((await modeUnder({}, old)).mode, false, Date.now())).toBeUndefined();

    // G (#3473): the drain is retired only for a live install whose version carries the broker AND was
    // recorded as handing a sweeper's report to it (#4281). An install on any other version is drain only
    // and counted (H, the pass's `heldUnproven`); a named environment keeps the hour's hold.
    const retired = { DELIVERY_DRAIN_RETIRED: tenant };
    expect(await modeUnder(retired, handsOff)).toEqual({ mode: 'live', drainRetired: true });
    for (const versionId of [old, supported]) expect(await modeUnder(retired, versionId)).toEqual({ mode: 'off', retirementHeld: true });
    expect(await modeUnder(retired, handsOff, { kind: 'preview', slug: `${slug}--staging` }, 'own')).toEqual({ mode: 'live', environment: 'staging' });
    // G (#3473): where its broker owns the lake as well, the same verdict retires the lake's backstop.
    const now = Date.now();
    const lake = { ...reads, ...retired, PLATFORM_DRAIN_KICK: {}, SUBSTRAT_OUTBOX_STREAM: {}, DELIVERY_BROKER_LAKE: tenant } as never;
    expect(await lakeDrainOf(lake, { ...install, verticalVersionId: handsOff }, false, now)).toEqual({ app: vertical, retired: true, hold: lakeHoldOf(true, false, now) });
    expect(await lakeDrainOf(lake, { ...install, verticalVersionId: supported }, false, now)).toBeUndefined();
    expect(await lakeDrainOf({ ...reads, ...retired } as never, { ...install, verticalVersionId: handsOff }, false, now)).toBeUndefined();

    // K-74: a version the platform recorded as carrying no kernel scope is the census's own line; the pass's verdict still reads it
    // as without a broker (the pass is unchanged), and a record that is not exactly `false` is read as before.
    const noScopeId = ulid();
    await host.admin.publishVersion(actor, {
      id: noScopeId, verticalSlug: vertical, version: '1.0.3', manifestDigest: `m-${noScopeId}`, permissionDigest: 'p', migrationDigest: 'g',
      deploymentRef: `broker-${noScopeId.toLowerCase()}`, manifestJson: JSON.stringify({ platformBroker: false, platformKernelScope: false }),
    });
    const onNoScope = { ...install, verticalVersionId: noScopeId } as Scope;
    expect(await host.brokerRetirementVerdict(onNoScope)).toBe('withoutBroker');
    expect(await host.censusRetirementVerdict(onNoScope)).toBe('noKernelScope');
    expect(await host.censusRetirementVerdict(install)).toBe('withoutBroker');
    expect(await host.censusRetirementVerdict({ ...install, verticalVersionId: handsOff } as Scope)).toBe('leaves');

    // H (#3473): the census judges each production scope by the same verdict, once per app and version.
    const census = await brokerRetirementCensus(
      [
        install,
        { ...install, verticalVersionId: supported },
        { ...install, verticalVersionId: handsOff },
        { ...install, slug: `${slug}-2`, verticalVersionId: handsOff },
        { ...install, verticalVersionId: ulid() },
        { ...install, vertical: 'acme/auth-server' },
        { ...install, kind: 'preview', slug: `${slug}--staging`, verticalVersionId: old },
        { ...install, status: 'archived' },
      ],
      (scope) => host.brokerRetirementVerdict(scope),
    );
    const { pairs: _pairs, pairsByStatus: _byStatus, ...counts } = census;
    expect(counts).toEqual({
      ready: false,
      copies: 1,
      // the archived install is counted by its version (it runs that path on resume); the preview is a copy, counted apart
      scopes: { exempt: 1, noKernelScope: 0, unreadable: 1, withoutBroker: 2, withoutSweepHandOff: 1, leaves: 2 },
      apps: { exempt: 1, noKernelScope: 0, unreadable: 1, withoutBroker: 1, withoutSweepHandOff: 1, leaves: 1 },
      owedApps: { withoutBroker: [vertical], withoutSweepHandOff: [vertical], unreadable: [vertical] },
      reads: 5,
    });
    const done = await brokerRetirementCensus([{ ...install, verticalVersionId: handsOff }], (scope) => host.brokerRetirementVerdict(scope));
    expect(done.ready).toBe(true);
  });

  it.each([
    { appName: 'team-issuer', provides: ['oidc-issuer'] },
    { appName: 'auth-server', provides: undefined },
  ])('an issuer the mail setting does not name is drain only, whatever its version records ($appName)', async ({ appName, provides }) => {
    const tenant = tenantId.parse(ulid());
    const actor = platformActorId.parse(ACTOR);
    const tag = `broker-wave-${tenant.toLowerCase()}`;
    const vertical = `${tag}/${appName}`;
    const host = new CloudflareScopeHost({ scope: env.SCOPE, controlPlane: env.CONTROL_PLANE });
    await host.admin.createTenant(actor, { id: tenant, slug: tag, name: 'Broker wave issuer' });
    await host.admin.registerVertical(actor, { slug: vertical, name: 'Issuer', source: 'cli', ownerTenant: tenant, provides });
    const id = ulid();
    await host.admin.publishVersion(actor, {
      id, verticalSlug: vertical, version: '1.0.0', manifestDigest: 'm', permissionDigest: 'p', migrationDigest: 'g',
      deploymentRef: `broker-${id.toLowerCase()}`, manifestJson: JSON.stringify({ platformBroker: true }),
    });
    await host.admin.setVerticalServing(actor, vertical, { versionId: id, ref: tag, doClasses: [], migrationTag: 'v1' });
    const install = {
      tenantId: tenant, vertical, status: 'active', kind: 'install', forkedFrom: null, slug: appName, servingRef: tag, verticalVersionId: id,
    } as Scope;
    const selected = { ...env, DISPATCH: {}, PLATFORM_SECRET: 's', DELIVERY_DRAIN_RETIRED: 'all' };
    const result = await effectiveDeliveryOfScope(selected as never, install);
    expect(result).toEqual({ mode: 'off' });
    expect(brokerHoldFrom(result.mode, false, Date.now())).toBeUndefined();
  });
});

/** An unconfigured platform secret refuses every internal relay, even with a supplied header. */
it.each([
  ['/internal/drain-scope', 'intents', () => ({ tenantId: ulid(), scopeId: ulid() })],
  ['/internal/drain-scope', 'exports', () => ({ tenantId: ulid(), scopeId: ulid(), platformRequests: false, exports: true })],
  ['/internal/email/send', 'email', () => ({ tenantId: ulid(), scopeId: ulid(), to: 'user@example.com', subject: 'Reset your password', html: '<p>reset</p>', text: 'reset' })],
  ['/internal/connections/upsert', 'upsert', () => ({ tenantId: ulid(), scopeId: ulid(), provider: 'scrive', secret: { apiToken: 'tok' }, createdBy: ulid() })],
  ['/internal/connections/connect-url', 'connect URL', () => ({ tenantId: ulid(), scopeId: ulid(), provider: 'fortnox', createdBy: ulid() })],
  ['/internal/connections/connect-links', 'link mint', () => ({ tenantId: ulid(), scopeId: ulid(), provider: 'fortnox', createdBy: ulid(), linkId: ulid() })],
  ['/internal/connections/connect-links/list', 'link list', () => ({ tenantId: ulid(), scopeId: ulid(), provider: 'fortnox', createdBy: ulid(), linkId: ulid() })],
  ['/internal/connections/connect-links/revoke', 'link revoke', () => ({ tenantId: ulid(), scopeId: ulid(), provider: 'fortnox', createdBy: ulid(), linkId: ulid() })],
] as const)('%s (%s) fails closed when the platform secret is not configured', async (route, _case, body) => {
  const res = await SELF.fetch(`https://cp.test${route}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-substrat-platform': 'anything' },
    body: JSON.stringify(body()),
  });
  expect(res.status).toBe(403);
});

/**
 * The members surface (console → Members): the staff roster over /api/members*.
 * What's under test: the fail-closed gate, grant/revoke round-trips, attribution
 * (`added_by` = the acting staff actor), and the two K-21 invariants — revocation
 * tombstones, and a re-granted staff member KEEPS their actor so admin-log
 * history stays attributed.
 *
 * Authenticated via the dev-actor stub (ALLOW_DEV_ACTOR, vitest.config.ts) — the
 * same PlatformActorAuth seam a staff session resolves through in prod. (The
 * builder studio is deliberately NOT here: studio access is the `builder`
 * entitlement on the tenant — see the identity-tenants tests above.)
 */
describe('members surface (console → Members)', () => {
  beforeAll(async () => {
    // In prod the store is migrations 0002 + 0003; here we seed the schema.
    await env.AUTH_DB.exec(
      'CREATE TABLE IF NOT EXISTS staff_actor (email TEXT PRIMARY KEY, actor TEXT NOT NULL, name TEXT, added_at TEXT NOT NULL, added_by TEXT, revoked_at TEXT)',
    );
  });

  it('fails closed without a platform actor', async () => {
    const res = await SELF.fetch('https://cp.test/api/members');
    expect(res.status).toBe(401);
  });

  it('lists the roster', async () => {
    const res = await SELF.fetch('https://cp.test/api/members', { headers: authed });
    expect(res.status).toBe(200);
    const body = (await res.json()) as { staff: unknown[] };
    expect(Array.isArray(body.staff)).toBe(true);
  });

  it('rejects a malformed email', async () => {
    const res = await SELF.fetch('https://cp.test/api/members/staff', {
      method: 'POST',
      headers: authed,
      body: JSON.stringify({ email: 'not-an-email' }),
    });
    expect(res.status).toBe(400);
  });

  it('a re-granted staff member keeps their actor — history stays attributed', async () => {
    const grant = await SELF.fetch('https://cp.test/api/members/staff', {
      method: 'POST',
      headers: authed,
      body: JSON.stringify({ email: 'Lin@Substrat.example', name: 'Lin' }),
    });
    expect(grant.status).toBe(200);
    const first = (
      (await grant.json()) as { staff: { email: string; actor: string | null; addedBy: string | null }[] }
    ).staff.find((r) => r.email === 'lin@substrat.example'); // lowercased at the boundary
    expect(first?.actor).toEqual(expect.any(String));
    expect(first?.addedBy).toBe(ACTOR);

    const revoke = await SELF.fetch('https://cp.test/api/members/staff/revoke', {
      method: 'POST',
      headers: authed,
      body: JSON.stringify({ email: 'lin@substrat.example' }),
    });
    expect(revoke.status).toBe(200);
    // Tombstoned, not deleted: the row is still listed as evidence.
    const revoked = (
      (await revoke.json()) as { staff: { email: string; revokedAt: string | null }[] }
    ).staff.find((r) => r.email === 'lin@substrat.example');
    expect(revoked?.revokedAt).toEqual(expect.any(String));

    const regrant = await SELF.fetch('https://cp.test/api/members/staff', {
      method: 'POST',
      headers: authed,
      body: JSON.stringify({ email: 'lin@substrat.example' }),
    });
    const second = (
      (await regrant.json()) as { staff: { email: string; actor: string | null; revokedAt: string | null }[] }
    ).staff.find((r) => r.email === 'lin@substrat.example');
    // The actor is that person's identity in the admin log forever — never re-minted.
    expect(second?.actor).toBe(first?.actor);
    expect(second?.revokedAt).toBeNull();
  });
});

/**
 * #828: the deployed worker must actually CONSTRUCT every platform client the host
 * refuses without. `createR2BlobStores` shipped with #473, was exported, and was covered
 * by tests against an injected fake — and nothing in the worker ever called it, so every
 * declared blob store refused in production on a control plane that looked configured.
 * The suite could not have caught it: no test asserted the WIRING, only the client.
 *
 * This is that assertion, and it is deliberately about the pairing rather than about R2:
 * the next store substrate added to the host has to appear here too, or this test fails
 * on the same shape of omission.
 */
describe('platform store clients (#828)', () => {
  it('constructs BOTH store clients when the platform credential is present', () => {
    const stores = platformStoreClients({ CF_API_TOKEN: 'tok', CF_ACCOUNT_ID: 'acct' } as never);
    expect(stores.tenantStores).toBeDefined();
    expect(stores.blobStores).toBeDefined();
  });

  it('constructs neither without the credential — the host then refuses loudly, not halfway', () => {
    expect(platformStoreClients({} as never)).toEqual({ tenantStores: undefined, blobStores: undefined });
    expect(platformStoreClients({ CF_ACCOUNT_ID: 'acct' } as never).blobStores).toBeUndefined();
    expect(platformStoreClients({ CF_API_TOKEN: 'tok' } as never).tenantStores).toBeUndefined();
  });
});

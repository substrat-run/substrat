import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SqliteScopeHost } from '@substrat-run/adapter-sqlite';
import { connectionPersonWaitLine, PLATFORM_IDENTITY_PROVIDER, platformActorId, principalId, scopeId, tenantId } from '@substrat-run/contracts';
import { ulid } from '@substrat-run/kernel';
import { CONNECTOR_OAUTH_LAPSED_REASON } from '@substrat-run/control-plane-api';
import { MODULES, provisionDashboard } from '../src/index.js';
import { CONNECT_LINK_PURPOSE, verifyClaim } from '../src/signed-token.js';

/**
 * A bureau's Fortnox fleet (#1267 follow-up): one app, one connection per client company.
 *
 * #1267 keyed the plane's Fortnox connections on the company, so a second consent is a
 * second row. What these routes add is the ability to ADDRESS one row of that fleet —
 * list them all, inspect one, disconnect one — and the property that matters is that the
 * id only ever selects among this app's own live rows for the named provider. An id from
 * another vertical or another provider is a 404, never a reach into someone else's row.
 *
 * Driven through the worker with the seams `app-processes.test.ts` uses; the plane behind
 * the service binding is an in-memory directory that honours the `vertical` filter, so
 * the cross-vertical case is decided by the route and not by the fake.
 */
const shared = vi.hoisted(() => ({ host: null as unknown }));

vi.mock('cloudflare:workers', () => ({ DurableObject: class {}, WorkerEntrypoint: class {} }));
vi.mock('@substrat-run/adapter-cloudflare', () => ({
  defineScopeDO: () => class {},
  defineScopeSweeperDO: () => class {},
  SCOPE_SWEEPER_NAME: 'scope-sweeper',
  ControlPlaneDO: class {},
  CloudflareScopeHost: class {
    constructor() {
      const target = shared.host as object;
      return new Proxy(target, {
        get(t, key) {
          if (key === 'registerModule' || key === 'registerExecutor') return () => undefined;
          const v = Reflect.get(t, key) as unknown;
          return typeof v === 'function' ? (v as (...a: unknown[]) => unknown).bind(t) : v;
        },
      });
    }
  },
}));
vi.mock('@substrat-run/oidc-rp', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@substrat-run/oidc-rp')>()),
  mountOidcRoutes: () => undefined,
  verifySession: async (_env: unknown, token: string | undefined) => (token ? { id: token } : null),
}));

const workerModule = '../src/worker.js';
const { default: app } = (await import(/* @vite-ignore */ workerModule)) as {
  default: { request(path: string, init: RequestInit, env: unknown): Response | Promise<Response> };
};

const VERTICAL = 'acme/books';
/** A connector this app's vertical declares (vertical-connectors.md §7.2), and nothing `requires`. */
const DOC_CONNECTOR = {
  provider: 'acme.docbox',
  label: 'docbox archive',
  description: 'Files signed documents into the archive.',
  fields: [
    { key: 'apiKey', label: 'API key', secret: true },
    { key: 'archive', label: 'Archive id', secret: false, placeholder: 'arc-123' },
  ],
  grants: ['books:file-document'],
  events: [],
  sweeps: true,
  binds: false,
  dispatches: false,
};
const staff = platformActorId.parse(ulid());

interface Row {
  id: string;
  tenantId: string;
  vertical: string;
  provider: string;
  label: string;
  status: 'active' | 'error' | 'expired' | 'revoked';
  externalAccountRef: string | null;
  /** #2732: the scope whose own connection this is; absent or null for the tenant's. */
  ownerScopeId?: string | null;
  scopes: string[];
  expiresAt: string | null;
  lastOkAt: string | null;
  lastError: string | null;
  lastErrorAt: string | null;
  createdAt: string;
}

describe('a Fortnox fleet on one app (#1267 follow-up)', () => {
  let dir: string;
  let host: SqliteScopeHost;
  const tenant = tenantId.parse(ulid());
  const dashScope = scopeId.parse(ulid());
  const appScope = scopeId.parse(ulid());
  let rows: Row[];
  let revoked: string[];
  let verified: string[];
  // What the plane's intent journal answers; the default `[]` is a clean journal.
  let intents: unknown[];
  let failingSyncs: Record<string, unknown>[] | null = [];
  // What the connect door sent the plane's upsert (vertical-connectors.md §7.2).
  let upserts: Record<string, unknown>[];
  let refuseUpsert: boolean;
  let planeCalls: string[];
  // The tenant each minted plane credential names: what narrows a read with no tenant in its path.
  let tokenTenants: string[];
  // What this vertical's latest push declares; a test empties it to model a push that dropped one.
  let declared: (typeof DOC_CONNECTOR)[];
  // What acme/other's latest push declares: by default a connector of its own.
  // The team's owner — the person the `sb_session=sub-owner` cookie signs in as.
  let owner: ReturnType<typeof principalId.parse>;
  let otherDeclared: Array<Omit<typeof DOC_CONNECTOR, 'fields'> & { fields: Array<Record<string, unknown>> }>;
  let env: Record<string, unknown>;

  const row = (over: Partial<Row>): Row => ({
    id: ulid(),
    tenantId: tenant,
    vertical: VERTICAL,
    provider: 'fortnox',
    label: 'Fortnox',
    status: 'active',
    externalAccountRef: null,
    scopes: [],
    expiresAt: null,
    lastOkAt: null,
    lastError: null,
    lastErrorAt: null,
    createdAt: '2026-10-01T09:00:00.000Z',
    ...over,
  });

  beforeEach(async () => {
    dir = mkdtempSync(join(tmpdir(), 'substrat-integrations-fleet-'));
    host = new SqliteScopeHost({ dir });
    shared.host = host;
    for (const m of MODULES) host.registerModule(m);
    revoked = [];
    verified = [];
    failingSyncs = [];
    intents = [];
    upserts = [];
    refuseUpsert = false;
    planeCalls = [];
    tokenTenants = [];
    declared = [DOC_CONNECTOR];
    otherDeclared = [{ ...DOC_CONNECTOR, provider: 'acme.other', label: 'Other archive' }];

    owner = principalId.parse(ulid());
    const node = await provisionDashboard(host, { tenantId: tenant, scopeId: dashScope, owner, slug: 'bureau', name: 'Bureau' });
    await host.admin.registerIdentityPool(staff, { provider: PLATFORM_IDENTITY_PROVIDER, topology: 'central', tenantId: null });
    await host.admin.linkIdentity(staff, {
      provider: PLATFORM_IDENTITY_PROVIDER, externalId: 'sub-owner', principal: owner, tenantId: tenant, scopeId: dashScope,
    });
    const dash = await host.getScope(node.principal, node.tenantId, node.scopeId);
    await dash.invoke('dashboard/provision-app', { appScopeId: appScope, verticalSlug: VERTICAL, name: 'Books' });

    // ULIDs sort by time, so minting in sequence fixes "newest first".
    const first = row({ externalAccountRef: '111111', label: 'Alfa AB' });
    const second = row({ externalAccountRef: '222222', label: 'Beta AB', status: 'error', lastError: 'HTTP 401' });
    const third = row({ externalAccountRef: '333333', label: 'Gamma AB' });
    rows = [
      first,
      second,
      third,
      row({ externalAccountRef: '444444', label: 'Gone AB', status: 'revoked' }),
      // The same provider under another vertical — not this app's to see or touch.
      row({ vertical: 'acme/other', externalAccountRef: '555555', label: 'Other AB' }),
      // Another provider on this app's own vertical.
      row({ provider: 'scrive', label: 'Scrive' }),
    ];

    env = {
      SCOPE: {},
      CONTROL_PLANE: {},
      SESSION_SECRET: 'test-session-secret',
      CP_SERVICE_TOKEN: 'service-token',
      CONTROL_PLANE_SVC: {
        fetch: async (url: string | URL | Request, init?: RequestInit) => {
          const u = new URL(String(url));
          const path = u.pathname.replace(/^\/api/, '');
          planeCalls.push(path);
          const method = init?.method ?? 'GET';
          if (path === '/tenant-tokens') {
            tokenTenants.push((JSON.parse(String(init?.body)) as { tenantId: string }).tenantId);
            return Response.json({ token: 'tenant-token' });
          }
          if (path === '/verticals') {
            return Response.json({
              entries: [
                { slug: VERTICAL, name: 'Books', source: 'registry', ownerTenant: null, listed: true, requires: ['fortnox'], connectors: declared },
                // Another vertical's own connector: not a door on this app.
                {
                  slug: 'acme/other', name: 'Other', source: 'registry', ownerTenant: null, listed: true,
                  connectors: otherDeclared,
                },
              ],
              nextCursor: null,
            });
          }
          if (path === `/tenants/${tenant}/connections` && method === 'POST') {
            upserts.push(JSON.parse(String(init?.body)) as Record<string, unknown>);
            if (refuseUpsert) return Response.json({ detail: 'Provider refused the credential', probe: { ok: false, refused: true, accountRef: null, accountLabel: null, facts: [], error: 'Invalid credential' } }, { status: 422 });
            return Response.json({ connectionId: ulid(), created: true, granted: [] });
          }
          if (path === `/tenants/${tenant}/connections` && method === 'GET') {
            const vertical = u.searchParams.get('vertical');
            return Response.json(rows.filter((r) => r.status !== 'revoked' && (!vertical || r.vertical === vertical)));
          }
          const one = path.match(new RegExp(`^/tenants/${tenant}/connections/([^/]+)(/[a-z]+)?$`));
          if (one) {
            const [, id, tail] = one;
            if (!tail && method === 'DELETE') {
              revoked.push(id!);
              for (const r of rows) if (r.id === id) r.status = 'revoked';
              return new Response(null, { status: 204 });
            }
            if (tail === '/verify') {
              verified.push(id!);
              // The probe writes health, as the real one does — what the re-read must show.
              for (const r of rows) if (r.id === id) Object.assign(r, { status: 'active', lastError: null });
              return Response.json({ ok: true, accountRef: null, accountLabel: null, facts: [], error: null });
            }
            if (tail === '/activity') return Response.json({ source: 'ledger', live: false, entries: [] });
            if (tail === '/credential') return Response.json({ fields: [] });
          }
          if (path === `/tenants/${tenant}/connection-grants`) return Response.json([]);
          // The links the app itself mailed: none here, so the panel lists the dashboard's own.
          if (path === `/tenants/${tenant}/connect-links`) return Response.json([]);
          if (path === `/tenants/${tenant}/scopes/${appScope}/intents`) return Response.json(intents);
          if (path === '/failing-syncs') return failingSyncs ? Response.json({ entries: failingSyncs, truncated: false }) : new Response('down', { status: 500 });
          if (path === '/sweep-runs' || path === '/ops-failures') return Response.json({ entries: [], nextCursor: null });
          if (path === `/tenants/${tenant}/identities`) return Response.json([]);
          return Response.json({ error: `unexpected ${method} ${path}` }, { status: 500 });
        },
      },
    };
  });

  afterEach(async () => {
    await host.close();
    rmSync(dir, { recursive: true, force: true });
  });

  const req = (path: string, method = 'GET') =>
    app.request(`/api/teams/${tenant}/apps/${appScope}/integrations${path}`, { method, headers: { cookie: 'sb_session=sub-owner' } }, env);

  const byLabel = (label: string) => rows.find((r) => r.label === label)!;

  /** A second team the same person owns, with an app of its own: the team another tab switched to. */
  const joinOtherTeam = async () => {
    const otherTeam = tenantId.parse(ulid());
    const otherScope = scopeId.parse(ulid());
    const otherOwner = principalId.parse(ulid());
    await provisionDashboard(host, { tenantId: otherTeam, scopeId: otherScope, owner: otherOwner, slug: 'other-team', name: 'Other Team' });
    await host.admin.linkIdentity(staff, {
      provider: PLATFORM_IDENTITY_PROVIDER, externalId: 'sub-owner', principal: otherOwner, tenantId: otherTeam, scopeId: otherScope,
    });
    const otherApp = scopeId.parse(ulid());
    const otherDash = await host.getScope(otherOwner, otherTeam, otherScope);
    await otherDash.invoke('dashboard/provision-app', { appScopeId: otherApp, verticalSlug: VERTICAL, name: 'Other App' });
    return { otherTeam, otherApp };
  };

  it('uses the app path team when another tab has switched the shared cookie', async () => {
    const { otherTeam, otherApp } = await joinOtherTeam();

    const response = await app.request(`/api/teams/${tenant}/apps/${appScope}/integrations`, {
      headers: { cookie: `sb_session=sub-owner; sb_team=${otherTeam}` },
    }, env);
    expect(response.status).toBe(200);
    const body = (await response.json()) as { providers: { provider: string }[] };
    expect(body.providers.map((p) => p.provider)).toEqual(['fortnox', 'acme.docbox', 'scrive']);
    expect((await app.request(`/api/teams/${tenant}/apps/${otherApp}/integrations`, {
      headers: { cookie: `sb_session=sub-owner; sb_team=${otherTeam}` },
    }, env)).status).toBe(404);
    // The account-wide page's Connect targets are the path team's apps, the team its dialog connects in.
    const teamWide = await app.request(`/api/teams/${tenant}/integrations`, {
      headers: { cookie: `sb_session=sub-owner; sb_team=${otherTeam}` },
    }, env);
    expect(teamWide.status).toBe(200);
    const { providers } = (await teamWide.json()) as { providers: { provider: string; connectTargets: { scopeId: string }[] }[] };
    expect(providers.find((p) => p.provider === 'fortnox')!.connectTargets.map((t) => t.scopeId)).toEqual([appScope]);
    // The other team-wide reads answer through the path team as well, and every plane credential names it.
    const teamRead = async (path: string) => {
      const res = await app.request(`/api/teams/${tenant}${path}`, { headers: { cookie: `sb_session=sub-owner; sb_team=${otherTeam}` } }, env);
      expect(res.status, path).toBe(200);
      return res.json() as Promise<Record<string, unknown>>;
    };
    expect(((await teamRead('/fleet-health')).rows as { scopeId: string }[]).map((r) => r.scopeId)).toEqual([appScope]);
    expect(await teamRead('/identity-mirror')).toMatchObject({ tenant, counts: { local: 1, shared: 0, missing: 1 } });
    expect(planeCalls).toContain(`/tenants/${tenant}/identities`);
    expect(await teamRead('/github/workflow-preview?repo=acme/books')).toMatchObject({ workflowPath: '.github/workflows/substrat-deploy.yml' });
    expect(tokenTenants.length).toBeGreaterThan(0);
    expect(tokenTenants.every((t) => t === tenant)).toBe(true);

    const outside = tenantId.parse(ulid());
    const base = `/api/teams/${outside}/apps/${appScope}/integrations`;
    const before = planeCalls.length;
    const teamReads = ['/integrations', '/fleet-health', '/identity-mirror', '/audit', '/github/workflow-preview'];
    for (const path of teamReads) {
      expect((await app.request(`/api/teams/${outside}${path}`, { headers: { cookie: 'sb_session=sub-owner' } }, env)).status, path).toBe(404);
      expect((await app.request(`/api${path}`, { headers: { cookie: 'sb_session=sub-owner' } }, env)).status, path).toBe(404);
    }
    for (const [path, method] of [
      ['', 'GET'], ['/acme.docbox', 'POST'], ['/fortnox', 'DELETE'],
      [`/fortnox/connections/${byLabel('Alfa AB').id}`, 'DELETE'],
      ['/fortnox/verify', 'POST'], ['/fortnox/activity', 'GET'],
      ['/fortnox/connect-links', 'POST'], ['/fortnox/connect-links', 'GET'], [`/fortnox/connect-links/${ulid()}`, 'DELETE'],
    ] as const) {
      expect((await app.request(`${base}${path}`, { method, headers: { cookie: 'sb_session=sub-owner' } }, env)).status).toBe(404);
    }
    expect(planeCalls).toHaveLength(before);
    for (const [path, method] of [
      ['', 'GET'], ['/acme.docbox', 'POST'], ['/fortnox', 'DELETE'],
      [`/fortnox/connections/${byLabel('Alfa AB').id}`, 'DELETE'],
      ['/fortnox/verify', 'POST'], [`/fortnox/connections/${byLabel('Alfa AB').id}/verify`, 'POST'],
      ['/fortnox/activity', 'GET'], [`/fortnox/connections/${byLabel('Alfa AB').id}/activity`, 'GET'],
      ['/fortnox/connect-links', 'POST'], ['/fortnox/connect-links', 'GET'], [`/fortnox/connect-links/${ulid()}`, 'DELETE'],
    ] as const) {
      expect((await app.request(`/api/apps/${appScope}/integrations${path}`, {
        method, headers: { cookie: 'sb_session=sub-owner' },
      }, env)).status).toBe(404);
    }
  });

  it('mints, lists and revokes connect links in the path team, and the minted claim names it, when another tab has switched the shared cookie', async () => {
    const { otherTeam, otherApp } = await joinOtherTeam();
    const fortnoxEnv = { ...env, FORTNOX_CLIENT_ID: 'client-id', FORTNOX_CLIENT_SECRET: 'client-secret' };
    const send = (path: string, method = 'GET') => app.request(path, {
      method,
      headers: { cookie: `sb_session=sub-owner; sb_team=${otherTeam}`, 'content-type': 'application/json' },
      ...(method === 'POST' ? { body: '{}' } : {}),
    }, fortnoxEnv);
    const links = `/api/teams/${tenant}/apps/${appScope}/integrations/fortnox/connect-links`;

    const minted = await send(links, 'POST');
    expect(minted.status).toBe(201);
    const link = (await minted.json()) as { id: string; url: string };
    const token = new URL(link.url).searchParams.get('token')!;
    const claim = await verifyClaim<{ exp: number }>(String(env.SESSION_SECRET), CONNECT_LINK_PURPOSE, token, Date.now());
    expect(claim).toMatchObject({ linkId: link.id, tenantId: tenant, scopeId: dashScope, appScopeId: appScope });

    expect(((await (await send(links)).json()) as { links: unknown[] }).links).toEqual([
      expect.objectContaining({ id: link.id, source: 'dashboard', status: 'outstanding' }),
    ]);
    const revoked = await send(`${links}/${link.id}`, 'DELETE');
    expect(revoked.status).toBe(200);
    expect(await revoked.json()).toEqual({ revoked: link.id });
    expect(await (await send(links)).json()).toEqual({ links: [] });
    expect((await send(`/api/teams/${tenant}/apps/${otherApp}/integrations/fortnox/connect-links`, 'POST')).status).toBe(404);
  });

  it('keeps connect, disconnect and verify gated by the path team scope', async () => {
    const viewer = principalId.parse(ulid());
    await host.admin.assignRole(staff, { principalId: viewer, roleKey: 'viewer', node: { tenantId: tenant, scopeId: null } });
    await host.admin.linkIdentity(staff, {
      provider: PLATFORM_IDENTITY_PROVIDER, externalId: 'sub-viewer', principal: viewer, tenantId: tenant, scopeId: dashScope,
    });
    const base = `/api/teams/${tenant}/apps/${appScope}/integrations`;
    const send = (path: string, method: string, body?: unknown) => app.request(`${base}${path}`, {
      method,
      headers: { cookie: 'sb_session=sub-viewer', 'content-type': 'application/json' },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    }, env);
    expect((await send('/acme.docbox', 'POST', { secret: { apiKey: 'key', archive: 'archive' } })).status).toBe(403);
    expect((await send('/scrive', 'DELETE')).status).toBe(403);
    expect((await send(`/fortnox/connections/${byLabel('Alfa AB').id}`, 'DELETE')).status).toBe(403);
    expect((await send('/fortnox/verify', 'POST')).status).toBe(403);
    expect((await send(`/fortnox/connections/${byLabel('Alfa AB').id}/verify`, 'POST')).status).toBe(403);
    expect(upserts).toEqual([]);
    expect(revoked).toEqual([]);
    expect(verified).toEqual([]);
  });

  it('marks the connection whose sweep keeps failing on both pages, and says so when that read fails', async () => {
    const stuck = byLabel('Alfa AB').id;
    const failing = { since: '2026-11-01T00:00:00.000Z', attempts: 4, lastSuccessAt: null, reason: 'the sweep did not complete' };
    failingSyncs = [{ kind: 'connector', connectionId: stuck, ...failing }];
    type View = { syncCheckFailed?: boolean; providers: { connections: { id: string; failing: unknown }[] }[] };
    const pages = async () =>
      Promise.all(
        [`/apps/${appScope}/integrations`, '/integrations'].map(async (path) =>
          (await (await app.request(`/api/teams/${tenant}${path}`, { headers: { cookie: 'sb_session=sub-owner' } }, env)).json()) as View,
        ),
      );
    for (const page of await pages()) {
      const connections = page.providers.flatMap((p) => p.connections);
      expect(connections.filter((c) => c.failing !== null)).toEqual([expect.objectContaining({ id: stuck, failing })]);
      expect(page.syncCheckFailed).toBeUndefined();
    }
    failingSyncs = null;
    for (const page of await pages()) expect(page.syncCheckFailed).toBe(true);
  });

  it('marks a connection lapsed by its exact reason on both pages, and no other failed one (#4806)', async () => {
    Object.assign(byLabel('Alfa AB'), { status: 'error', lastError: CONNECTOR_OAUTH_LAPSED_REASON });
    type Conn = { label: string; lapsed: boolean };
    const appPage = (await (await req('')).json()) as { providers: { provider: string; connections: Conn[] }[] };
    expect(appPage.providers.find((p) => p.provider === 'fortnox')!.connections.map((c) => [c.label, c.lapsed])).toEqual([
      ['Gamma AB', false],
      // `error` with another reason: a failure, not a lapse.
      ['Beta AB', false],
      ['Alfa AB', true],
    ]);
    const res = await app.request(`/api/teams/${tenant}/integrations`, { headers: { cookie: 'sb_session=sub-owner' } }, env);
    const team = (await res.json()) as { providers: { provider: string; connections: (Conn & { apps: unknown[] })[] }[] };
    const alfa = team.providers.find((p) => p.provider === 'fortnox')!.connections.find((c) => c.label === 'Alfa AB')!;
    // The app the person connects it again from, with the address the dashboard holds for it (none here).
    expect(alfa).toMatchObject({ lapsed: true, apps: [{ scopeId: appScope, name: 'Books', hostname: null }] });
  });

  it('says on both pages what a connection waits for a person to do, and of no other failed one', async () => {
    Object.assign(byLabel('Alfa AB'), { status: 'error', lastError: connectionPersonWaitLine('approval-needed', '2026-11-01T00:00:00.000Z') });
    type Page = { providers: { connections: { label: string; waitsFor: unknown }[] }[] };
    for (const path of [`/apps/${appScope}/integrations`, '/integrations']) {
      const page = (await (await app.request(`/api/teams/${tenant}${path}`, { headers: { cookie: 'sb_session=sub-owner' } }, env)).json()) as Page;
      const told = page.providers.flatMap((p) => p.connections).filter((c) => c.waitsFor !== null);
      expect(told.map((c) => [c.label, c.waitsFor])).toEqual([['Alfa AB', { code: 'approval-needed', since: '2026-11-01T00:00:00.000Z' }]]);
    }
  });

  it('lists every live company of the fleet, newest first, and says the provider is multi-account', async () => {
    const res = await req('');
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      providers: { provider: string; multiAccount: boolean; connection: { id: string } | null; connections: { id: string; label: string }[] }[];
    };
    const fortnox = body.providers.find((p) => p.provider === 'fortnox')!;
    expect(fortnox.multiAccount).toBe(true);
    expect(fortnox.connections.map((c) => c.label)).toEqual(['Gamma AB', 'Beta AB', 'Alfa AB']);
    // The single-connection field is unchanged: the newest row of an all-account-keyed fleet.
    expect(fortnox.connection?.id).toBe(byLabel('Gamma AB').id);
    const scrive = body.providers.find((p) => p.provider === 'scrive')!;
    expect(scrive.multiAccount).toBe(false);
    expect(scrive.connections.map((c) => c.label)).toEqual(['Scrive']);
  });

  it('disconnects exactly the addressed company and leaves the rest of the fleet', async () => {
    const beta = byLabel('Beta AB');
    expect((await req(`/fortnox/connections/${beta.id}`, 'DELETE')).status).toBe(200);
    expect(revoked).toEqual([beta.id]);
    const body = (await (await req('')).json()) as { providers: { provider: string; connections: { label: string }[] }[] };
    expect(body.providers.find((p) => p.provider === 'fortnox')!.connections.map((c) => c.label)).toEqual([
      'Gamma AB',
      'Alfa AB',
    ]);
  });

  it('the un-addressed disconnect still refuses to pick one of many', async () => {
    expect((await req('/fortnox', 'DELETE')).status).toBe(409);
    expect(revoked).toEqual([]);
  });

  it('refuses an id that is not one of this app’s live rows for this provider — 404, nothing touched', async () => {
    const foreign = [
      byLabel('Other AB').id, // same provider, another vertical
      byLabel('Scrive').id, // this vertical, another provider
      byLabel('Gone AB').id, // this fleet, already revoked
      ulid(), // nobody's
    ];
    for (const id of foreign) {
      expect((await req(`/fortnox/connections/${id}`, 'DELETE')).status).toBe(404);
      expect((await req(`/fortnox/connections/${id}/verify`, 'POST')).status).toBe(404);
      expect((await req(`/fortnox/connections/${id}/activity`)).status).toBe(404);
    }
    expect(revoked).toEqual([]);
    expect(verified).toEqual([]);
  });

  it("lists this app's own connection beside the team's, and never a sibling app's own (#3201)", async () => {
    const sibling = scopeId.parse(ulid());
    rows.push(
      row({ externalAccountRef: '666666', label: 'Sibling own AB', ownerScopeId: sibling }),
      row({ externalAccountRef: '777777', label: 'Own AB', ownerScopeId: appScope }),
    );
    const body = (await (await req('')).json()) as { providers: { provider: string; connections: { label: string; ownerScopeId: string | null }[] }[] };
    expect(body.providers.find((p) => p.provider === 'fortnox')!.connections.map((c) => [c.label, c.ownerScopeId])).toEqual([
      ['Own AB', appScope],
      ['Gamma AB', null],
      ['Beta AB', null],
      ['Alfa AB', null],
    ]);
    // A sibling app's own connection is not this app's to inspect or disconnect.
    const siblings = byLabel('Sibling own AB').id;
    expect((await req(`/fortnox/connections/${siblings}`, 'DELETE')).status).toBe(404);
    expect((await req(`/fortnox/connections/${siblings}/verify`, 'POST')).status).toBe(404);
    expect(revoked).toEqual([]);
    expect(verified).toEqual([]);
    // Its own is.
    expect((await req(`/fortnox/connections/${byLabel('Own AB').id}`, 'DELETE')).status).toBe(200);
    expect(revoked).toEqual([byLabel('Own AB').id]);
  });

  it('verifies the addressed company and re-reads that same row afterwards', async () => {
    const beta = byLabel('Beta AB');
    const res = await req(`/fortnox/connections/${beta.id}/verify`, 'POST');
    expect(res.status).toBe(200);
    const body = (await res.json()) as { ok: boolean; connection?: { id: string; status: string; lastError: string | null } };
    expect(verified).toEqual([beta.id]);
    // Not the newest row: the one that was probed, with the health the probe just wrote.
    expect(body.connection).toMatchObject({ id: beta.id, status: 'active', lastError: null });
  });

  it('reads the activity of the addressed company', async () => {
    const alfa = byLabel('Alfa AB');
    const res = await req(`/fortnox/connections/${alfa.id}/activity`);
    expect(res.status).toBe(200);
    expect(((await res.json()) as { connection: { id: string } }).connection.id).toBe(alfa.id);
  });

  it('names an intent row whose identity did not decode, apart from the deliveries — never drops it (#1637)', async () => {
    const delivered = {
      id: ulid(),
      kind: 'connector:fortnox',
      payload: { event: { type: 'invoice.sent' } },
      requestedBy: { system: 'connector-dispatch' },
      impersonation: null,
      status: 'done',
      attempts: 1,
      lastError: null,
      failure: null,
      result: null,
      requestedAt: '2026-09-01T00:00:00.000Z',
      settledAt: '2026-09-01T00:00:01.000Z',
    };
    const unreadable = {
      undecodable: true,
      id: 'not-a-ulid',
      kind: 'connector:fortnox',
      status: 'queued',
      attempts: '0',
      requestedAt: '1756684800',
      decodeError: 'id: Invalid string; status: Invalid option',
    };
    intents = [unreadable, delivered];
    const res = await req(`/fortnox/connections/${byLabel('Alfa AB').id}/activity`);
    const body = (await res.json()) as { intents: { id: string }[]; unreadableIntents: unknown[] };
    // The delivery list is exactly the rows that ARE deliveries…
    expect(body.intents.map((i) => i.id)).toEqual([delivered.id]);
    // …and the row that is not one is named as stored, not folded into an empty drawer.
    expect(body.unreadableIntents).toEqual([
      { id: 'not-a-ulid', status: 'queued', requestedAt: '1756684800', decodeError: 'id: Invalid string; status: Invalid option' },
    ]);
  });

  it('a clean journal names nothing unreadable (the positive twin)', async () => {
    const res = await req(`/fortnox/connections/${byLabel('Alfa AB').id}/activity`);
    expect(((await res.json()) as { unreadableIntents: unknown[] }).unreadableIntents).toEqual([]);
  });

  it('every addressed route needs a signed-in member of the team', async () => {
    const id = byLabel('Alfa AB').id;
    const anon = await app.request(`/api/teams/${tenant}/apps/${appScope}/integrations/fortnox/connections/${id}`, { method: 'DELETE' }, env);
    expect(anon.status).toBe(401);
    expect(revoked).toEqual([]);
  });

  // Vertical-defined connectors (vertical-connectors.md §7.2): declared on the vertical's
  // registry record, offered on its apps' panel only, stored with the declaration's grants.
  it('offers the connector the vertical declares, with its form, beside the first-party ones', async () => {
    const body = (await (await req('')).json()) as {
      providers: { provider: string; name: string; monogram: string; required: boolean; fields: unknown[]; connectFlow: unknown }[];
    };
    expect(body.providers.map((p) => p.provider)).toEqual(['fortnox', 'acme.docbox', 'scrive']);
    expect(body.providers.find((p) => p.provider === 'acme.docbox')).toMatchObject({
      name: 'docbox archive',
      monogram: 'DO',
      required: true,
      connectFlow: null,
      fields: DOC_CONNECTOR.fields,
    });
  });

  it('connecting the declared connector stores the parsed secret with the declared grants', async () => {
    const res = await app.request(
      `/api/teams/${tenant}/apps/${appScope}/integrations/acme.docbox`,
      {
        method: 'POST',
        headers: { cookie: 'sb_session=sub-owner', 'content-type': 'application/json' },
        body: JSON.stringify({ secret: { apiKey: ' k-1 ', archive: 'arc-9', stray: 'dropped' } }),
      },
      env,
    );
    expect(res.status).toBe(200);
    expect(upserts).toEqual([
      expect.objectContaining({
        scopeId: appScope,
        provider: 'acme.docbox',
        secret: { apiKey: 'k-1', archive: 'arc-9' },
        grants: ['books:file-document'],
      }),
    ]);
  });

  it('keeps a provider refusal on connect as a 422 with its probe', async () => {
    refuseUpsert = true;
    const res = await app.request(`/api/teams/${tenant}/apps/${appScope}/integrations/acme.docbox`, {
      method: 'POST',
      headers: { cookie: 'sb_session=sub-owner', 'content-type': 'application/json' },
      body: JSON.stringify({ secret: { apiKey: 'bad', archive: 'archive' } }),
    }, env);
    expect(res.status).toBe(422);
    expect(res.headers.get('content-type')).toBe('application/problem+json');
    expect(await res.json()).toMatchObject({ error: 'Provider refused the credential', probe: { ok: false, refused: true, error: 'Invalid credential' } });
  });

  it('a provider another vertical declares is no door on this app — 404, nothing stored', async () => {
    const post = await app.request(
      `/api/teams/${tenant}/apps/${appScope}/integrations/acme.other`,
      {
        method: 'POST',
        headers: { cookie: 'sb_session=sub-owner', 'content-type': 'application/json' },
        body: JSON.stringify({ secret: { apiKey: 'k', archive: 'a' } }),
      },
      env,
    );
    expect(post.status).toBe(404);
    expect((await req('/acme.other', 'DELETE')).status).toBe(404);
    expect((await req('/acme.other/verify', 'POST')).status).toBe(404);
    expect(upserts).toEqual([]);
  });

  it('a live connection outlives the declaration: still listed, formless, and revocable', async () => {
    const live = row({ provider: 'acme.docbox', label: 'Docbox' });
    // Another vertical's connection to a provider of the same shape — still not this app's.
    const foreign = row({ vertical: 'acme/other', provider: 'acme.other', label: 'Other archive' });
    rows.push(live, foreign);
    declared = [];
    const body = (await (await req('')).json()) as {
      providers: { provider: string; required: boolean; fields: unknown[]; connection: { id: string } | null }[];
    };
    expect(body.providers.find((p) => p.provider === 'acme.docbox')).toMatchObject({
      required: false,
      fields: [],
      connection: { id: live.id },
    });
    expect(body.providers.some((p) => p.provider === 'acme.other')).toBe(false);
    // Connecting and verifying still need a declaration; withdrawing never does.
    expect((await req('/acme.docbox/verify', 'POST')).status).toBe(404);
    expect((await req(`/acme.other/connections/${foreign.id}`, 'DELETE')).status).toBe(404);
    expect((await req('/acme.other', 'DELETE')).status).toBe(404);
    expect((await req('/acme.docbox', 'DELETE')).status).toBe(200);
    expect(revoked).toEqual([live.id]);
  });

  it("the team-wide page lists the connectors its apps' verticals declare, and a live undeclared one formless", async () => {
    type TeamProvider = { provider: string; fields: unknown[]; connections: { id: string }[]; connectTargets: { scopeId: string }[] };
    const teamWide = async () =>
      ((await (await app.request(`/api/teams/${tenant}/integrations`, { headers: { cookie: 'sb_session=sub-owner' } }, env)).json()) as {
        providers: TeamProvider[];
      }).providers;
    const live = row({ provider: 'acme.docbox', label: 'Docbox' });
    rows.push(live);
    const docbox = (await teamWide()).find((p) => p.provider === 'acme.docbox');
    expect(docbox).toMatchObject({ fields: DOC_CONNECTOR.fields, connections: [{ id: live.id }], connectTargets: [{ scopeId: appScope }] });
    // acme/other declares its own, but no app of this team runs that vertical.
    expect((await teamWide()).some((p) => p.provider === 'acme.other')).toBe(false);

    declared = [];
    expect((await teamWide()).find((p) => p.provider === 'acme.docbox')).toMatchObject({
      fields: [],
      connections: [{ id: live.id }],
      connectTargets: [],
    });
  });

  it('two verticals declaring one provider differently get a card each, with their own form, apps and connections', async () => {
    // acme/other declares the same dotted provider with the archive field left out.
    otherDeclared = [{ ...DOC_CONNECTOR, fields: [DOC_CONNECTOR.fields[0]!] }];
    const otherApp = scopeId.parse(ulid());
    await (await host.getScope(owner, tenant, dashScope)).invoke('dashboard/provision-app', { appScopeId: otherApp, verticalSlug: 'acme/other', name: 'Ledger' });
    const mine = row({ provider: 'acme.docbox', label: 'Books docbox' });
    const theirs = row({ vertical: 'acme/other', provider: 'acme.docbox', label: 'Ledger docbox' });
    rows.push(mine, theirs);

    const res = await app.request(`/api/teams/${tenant}/integrations`, { headers: { cookie: 'sb_session=sub-owner' } }, env);
    const { providers } = (await res.json()) as {
      providers: { provider: string; fields: { key: string }[]; connections: { id: string }[]; connectTargets: { scopeId: string }[] }[];
    };
    const docboxes = providers.filter((p) => p.provider === 'acme.docbox');
    expect(docboxes.map((p) => ({
      fields: p.fields.map((f) => f.key),
      targets: p.connectTargets.map((t) => t.scopeId),
      connections: p.connections.map((c) => c.id),
    })).sort((a, b) => b.fields.length - a.fields.length)).toEqual([
      { fields: ['apiKey', 'archive'], targets: [appScope], connections: [mine.id] },
      { fields: ['apiKey'], targets: [otherApp], connections: [theirs.id] },
    ]);

    // acme/books drops it while acme/other keeps it: the books row moves to the formless card
    // (withdraw only), never onto acme/other's card, whose Details door would refuse it.
    declared = [];
    const after = ((await (await app.request(`/api/teams/${tenant}/integrations`, { headers: { cookie: 'sb_session=sub-owner' } }, env)).json()) as {
      providers: { provider: string; fields: { key: string }[]; connections: { id: string }[]; connectTargets: { scopeId: string }[] }[];
    }).providers.filter((p) => p.provider === 'acme.docbox');
    expect(after.map((p) => ({ fields: p.fields.length, targets: p.connectTargets.length, connections: p.connections.map((c) => c.id) }))).toEqual([
      { fields: 1, targets: 1, connections: [theirs.id] },
      { fields: 0, targets: 0, connections: [mine.id] },
    ]);
    declared = [DOC_CONNECTOR];

    // The second card's form is what that app's door parses against: no archive asked for.
    const post = await app.request(`/api/teams/${tenant}/apps/${otherApp}/integrations/acme.docbox`, {
      method: 'POST',
      headers: { cookie: 'sb_session=sub-owner', 'content-type': 'application/json' },
      body: JSON.stringify({ secret: { apiKey: 'k-2' } }),
    }, env);
    expect(post.status).toBe(200);
    expect(upserts).toEqual([expect.objectContaining({ scopeId: otherApp, provider: 'acme.docbox', secret: { apiKey: 'k-2' } })]);
  });

  it("the team page's door withdraws a live connection no app serves, and only a live one it lists", async () => {
    const del = (id: string, cookie = 'sb_session=sub-owner') =>
      app.request(`/api/teams/${tenant}/integrations/connections/${id}`, { method: 'DELETE', headers: { cookie } }, env);
    // Fortnox for acme/other: this team runs no app of that vertical, so no app door reaches it.
    const orphan = byLabel('Other AB');
    const mailIn = row({ provider: 'mail-in', label: 'Mail in' });
    rows.push(mailIn);

    expect((await del(orphan.id, '')).status).toBe(401);
    expect((await del(ulid())).status).toBe(404);
    expect((await del(byLabel('Gone AB').id)).status).toBe(404);
    // Not a provider the page lists: mail-in's own door also deletes the mail it holds.
    expect((await del(mailIn.id)).status).toBe(404);
    expect(revoked).toEqual([]);

    const res = await del(orphan.id);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ disconnected: orphan.id });
    expect(revoked).toEqual([orphan.id]);
  });

  it('the addressed revoke reaches an undeclared connection of this vertical too', async () => {
    const live = row({ provider: 'acme.docbox', label: 'Docbox' });
    rows.push(live);
    declared = [];
    expect((await req(`/acme.docbox/connections/${live.id}`, 'DELETE')).status).toBe(200);
    expect(revoked).toEqual([live.id]);
  });
});

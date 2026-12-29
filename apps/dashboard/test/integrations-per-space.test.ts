import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SqliteScopeHost } from '@substrat-run/adapter-sqlite';
import { PLATFORM_IDENTITY_PROVIDER, platformActorId, principalId, scopeId, tenantId, verticalConnectorDeclaration } from '@substrat-run/contracts';
import { ulid } from '@substrat-run/kernel';
import { MODULES, provisionDashboard } from '../src/index.js';

/**
 * #4315: a provider an app connects from inside itself, one connection per scope. Its Integrations tab
 * lists the connections of the app's scopes, read only, instead of "Not connected" and a Connect. The
 * connectors here are made up: one that takes uploads, one that does not.
 *
 * Driven through the worker with the seams `integrations-fleet.test.ts` uses; the plane behind the
 * service binding is a fake answering the connection list, the scope list and each folder's mode.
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

const VERTICAL = 'acme/sites';
const base = { grants: [], events: [], sweeps: true, binds: true, dispatches: false };
/** Takes uploads: `upload` signed with `presign.signing`, so each bound folder has a mode. Parsed as a push is. */
const STORE = verticalConnectorDeclaration.parse({
  ...base,
  provider: 'acme.filestore',
  label: 'File store',
  description: 'Files in a folder of your own storage.',
  fields: [
    { key: 'token', label: 'Token', secret: true },
    { key: 'keyId', label: 'Key id', secret: true, sentTo: { hosts: [] }, injectAs: { as: 'sigv4' } },
    { key: 'secretKey', label: 'Secret key', secret: true, sentTo: { hosts: [] }, injectAs: { as: 'sigv4' } },
    { key: 'region', label: 'Region', secret: false, optional: true },
  ],
  presign: { scheme: 's3-sigv4', urlStyle: 'path', signing: { accessKeyId: 'keyId', secretAccessKey: 'secretKey', region: 'region' } },
  upload: {
    limits: { singlePutMaxBytes: 5 * 2 ** 30, partMinBytes: 5 * 2 ** 20, partMaxBytes: 5 * 2 ** 30, maxParts: 10_000, maxObjectBytes: 5 * 2 ** 40, uniformParts: false },
    conditionalCreate: true,
  },
});
/** Takes no uploads, so no folder mode is asked. */
const PLAIN = verticalConnectorDeclaration.parse({
  ...base,
  provider: 'acme.plain',
  label: 'Plain feed',
  description: 'Reads a feed.',
  fields: [{ key: 'token', label: 'Token', secret: true }],
});
const staff = platformActorId.parse(ulid());

describe('a provider the app connects per scope (#4315)', () => {
  let dir: string;
  let host: SqliteScopeHost;
  const tenant = tenantId.parse(ulid());
  const dashScope = scopeId.parse(ulid());
  const appScope = scopeId.parse(ulid());
  const north = scopeId.parse(ulid());
  const south = scopeId.parse(ulid());
  const closed = scopeId.parse(ulid());
  const siblingApp = scopeId.parse(ulid());
  // A preview forked from a space, and a clean-room preview: copies, never spaces of the app.
  const forked = scopeId.parse(ulid());
  const cleanRoom = scopeId.parse(ulid());
  type ScopeRow = { id: string; tenantId: string; vertical: string; name: string; status: string; kind: string; forkedFrom: string | null };
  const scope = (id: string, name: string, status = 'active', over: Partial<ScopeRow> = {}): ScopeRow =>
    ({ id, tenantId: tenant, vertical: VERTICAL, name, status, kind: 'production', forkedFrom: null, ...over });
  let scopeRows: ScopeRow[];
  let declared: unknown[];
  let rows: Record<string, unknown>[];
  let modeAsks: string[];
  let planeCalls: string[];
  /** What the mode door answers, per connection id; absent answers 404, as a plane with uploads off does. */
  let modeOf: Map<string, Response | (() => Response)>;
  let env: Record<string, unknown>;

  const conn = (over: Record<string, unknown>) => ({
    id: ulid(), tenantId: tenant, vertical: VERTICAL, provider: STORE.provider, label: 'File store', status: 'active',
    externalAccountRef: null, ownerScopeId: null, scopes: [], expiresAt: null, lastOkAt: null, lastError: null,
    lastErrorAt: null, createdAt: '2026-10-01T09:00:00.000Z', ...over,
  });
  const problem = (status: number, code: string, reason: string) =>
    new Response(JSON.stringify({ type: `https://substrat.net/errors/${code}`, title: code, status, code, reason, detail: reason }), {
      status, headers: { 'content-type': 'application/problem+json' },
    });

  beforeEach(async () => {
    dir = mkdtempSync(join(tmpdir(), 'substrat-integrations-per-space-'));
    host = new SqliteScopeHost({ dir });
    shared.host = host;
    for (const m of MODULES) host.registerModule(m);
    declared = [STORE, PLAIN];
    modeAsks = [];
    planeCalls = [];
    const owner = principalId.parse(ulid());
    const viewer = principalId.parse(ulid());
    const node = await provisionDashboard(host, { tenantId: tenant, scopeId: dashScope, owner, slug: 'sites', name: 'Sites' });
    await host.admin.registerIdentityPool(staff, { provider: PLATFORM_IDENTITY_PROVIDER, topology: 'central', tenantId: null });
    await host.admin.linkIdentity(staff, { provider: PLATFORM_IDENTITY_PROVIDER, externalId: 'sub-owner', principal: owner, tenantId: tenant, scopeId: dashScope });
    await host.admin.assignRole(staff, { principalId: viewer, roleKey: 'viewer', node: { tenantId: tenant, scopeId: null } });
    await host.admin.linkIdentity(staff, { provider: PLATFORM_IDENTITY_PROVIDER, externalId: 'sub-viewer', principal: viewer, tenantId: tenant, scopeId: dashScope });
    const dash = await host.getScope(node.principal, node.tenantId, node.scopeId);
    await dash.invoke('dashboard/provision-app', { appScopeId: appScope, verticalSlug: VERTICAL, name: 'Sites' });
    // A second app of the same vertical: its default scope, and its own connections, are not this app's.
    await dash.invoke('dashboard/provision-app', { appScopeId: siblingApp, verticalSlug: VERTICAL, name: 'Sites two' });

    const northOwn = conn({ ownerScopeId: north, externalAccountRef: 'acct-north' });
    const southOwn = conn({ ownerScopeId: south, externalAccountRef: 'acct-south' });
    rows = [
      conn({ ownerScopeId: appScope, label: 'Default own' }),
      northOwn,
      southOwn,
      conn({ ownerScopeId: closed, externalAccountRef: 'acct-closed' }),
      conn({ ownerScopeId: siblingApp, externalAccountRef: 'acct-sibling' }),
      conn({ ownerScopeId: forked, externalAccountRef: 'acct-forked' }),
      conn({ ownerScopeId: cleanRoom, externalAccountRef: 'acct-clean-room' }),
      conn({ ownerScopeId: north, status: 'revoked', externalAccountRef: 'acct-gone' }),
    ];
    scopeRows = [
      scope(appScope, 'Head office'),
      scope(south, 'South'),
      scope(north, 'North'),
      scope(closed, 'Closed', 'archived'),
      scope(siblingApp, 'Other app'),
      scope(forked, 'Forked preview', 'active', { kind: 'preview', forkedFrom: north }),
      scope(cleanRoom, 'Clean-room preview', 'active', { kind: 'preview' }),
    ];
    modeOf = new Map<string, Response | (() => Response)>([
      [northOwn.id as string, () => Response.json({ connectionId: northOwn.id, scopeId: north, mode: 'read-write', conditionalCreate: true, folder: 'files/north', holderOnly: false, mayAllowUploads: true, setAt: null })],
      [southOwn.id as string, () => problem(409, 'conflict', 'source_presign_unsupported')],
    ]);

    env = {
      SCOPE: {},
      CONTROL_PLANE: {},
      SESSION_SECRET: 'test-session-secret',
      CP_SERVICE_TOKEN: 'service-token',
      CONTROL_PLANE_SVC: {
        fetch: async (url: string | URL | Request, init?: RequestInit) => {
          const u = new URL(String(url));
          const path = u.pathname.replace(/^\/api/, '');
          const method = init?.method ?? 'GET';
          planeCalls.push(path);
          if (path === '/tenant-tokens') return Response.json({ token: 'tenant-token' });
          if (path === '/verticals') {
            return Response.json({
              entries: [{ slug: VERTICAL, name: 'Sites', source: 'registry', ownerTenant: null, listed: true, connectors: declared }],
              nextCursor: null,
            });
          }
          if (path === `/tenants/${tenant}/connections` && method === 'GET') {
            return Response.json(rows.filter((r) => r.status !== 'revoked' && r.vertical === u.searchParams.get('vertical')));
          }
          if (path === '/scopes') {
            return Response.json({ entries: scopeRows, nextCursor: null });
          }
          const mode = path.match(new RegExp(`^/tenants/${tenant}/connections/([^/]+)/bindings/([^/]+)/mode$`));
          if (mode && method === 'GET') {
            modeAsks.push(mode[1]!);
            const answer = modeOf.get(mode[1]!);
            return answer ? (typeof answer === 'function' ? answer() : answer) : problem(404, 'not_found', 'no such route');
          }
          if (path === '/failing-syncs') return Response.json({ entries: [], truncated: false });
          return Response.json({ error: `unexpected ${method} ${path}` }, { status: 500 });
        },
      },
    };
  });

  afterEach(async () => {
    await host.close();
    rmSync(dir, { recursive: true, force: true });
  });

  type Body = { providers: Array<{ provider: string; connections: { label: string }[]; perSpace?: { details: boolean; rows: Record<string, unknown>[]; more: number } }> };
  const read = async (as = 'sub-owner') => {
    const res = await app.request(`/api/teams/${tenant}/apps/${appScope}/integrations`, { headers: { cookie: `sb_session=${as}` } }, env);
    expect(res.status).toBe(200);
    return ((await res.json()) as Body).providers;
  };

  it("lists the connections the app's other scopes own, read only, when the app declares nothing", async () => {
    const providers = await read();
    const store = providers.find((p) => p.provider === STORE.provider)!;
    // In scope-name order; not the sibling app's own, a preview's or the revoked row; the default scope's own
    // stays on the card. Inferred, so the card keeps its Connect (`declared: false`).
    expect(store.perSpace).toEqual({
      declared: false,
      details: true,
      more: 0,
      archived: 1,
      rows: [
        { scopeId: north, scopeName: 'North', mode: 'read-write', state: 'usable', account: 'acct-north', folder: 'files/north' },
        { scopeId: south, scopeName: 'South', mode: null, state: 'reconnect-to-upload', account: 'acct-south', folder: null },
      ],
    });
    expect(store.connections.map((c) => c.label)).toEqual(['Default own']);
    // An archived space is counted, never named, and its folder is not asked about (B-1).
    expect(JSON.stringify(providers)).not.toContain('Closed');
    expect(modeAsks).toHaveLength(2);
    // A connector that is neither declared per scope nor owned by another scope keeps its card as it was.
    expect(providers.find((p) => p.provider === PLAIN.provider)!.perSpace).toBeUndefined();
  });

  it('reads a connection that answers disconnected, or a plane with uploads off, in words', async () => {
    const [, northOwn, southOwn] = rows;
    modeOf.set(southOwn!.id as string, problem(403, 'forbidden', 'source_disconnected'));
    modeOf.delete(northOwn!.id as string);
    const store = (await read()).find((p) => p.provider === STORE.provider)!;
    expect(store.perSpace!.rows.map((r) => [r.scopeName, r.mode, r.state])).toEqual([
      ['North', null, 'usable'],
      ['South', null, 'not-usable'],
    ]);
  });

  it("lists a provider declared `connect: 'app-scope'` with no connection yet, and asks no folder of one that takes no uploads", async () => {
    declared = [STORE, verticalConnectorDeclaration.parse({ ...PLAIN, connect: 'app-scope' })];
    rows.push({ ...conn({ provider: PLAIN.provider, ownerScopeId: north }) });
    const plain = (await read()).find((p) => p.provider === PLAIN.provider)!;
    expect(plain.perSpace).toEqual({
      declared: true,
      details: true,
      more: 0,
      archived: 0,
      rows: [{ scopeId: north, scopeName: 'North', mode: null, state: 'usable', account: 'File store', folder: null }],
    });
    expect(modeAsks.filter((id) => id === rows.at(-1)!.id)).toEqual([]);

    rows = rows.filter((r) => r.provider !== PLAIN.provider);
    expect((await read()).find((p) => p.provider === PLAIN.provider)!.perSpace).toEqual({ declared: true, details: true, more: 0, archived: 0, rows: [] });
  });

  it('shows a viewer who may not manage integrations the active spaces’ names and nothing more, reading nothing for them', async () => {
    const providers = await read('sub-viewer');
    const store = providers.find((p) => p.provider === STORE.provider)!;
    expect(store.perSpace).toEqual({
      declared: false,
      details: false,
      more: 0,
      rows: [{ scopeId: north, scopeName: 'North' }, { scopeId: south, scopeName: 'South' }],
    });
    // No mode, state, account, folder or archived count anywhere in the answer, and no mode was read.
    const body = JSON.stringify(store.perSpace);
    for (const word of ['mode', 'state', 'account', 'folder', 'archived', 'read-write', 'files/north', 'acct-']) expect(body).not.toContain(word);
    expect(modeAsks).toEqual([]);
  });

  it("gives a member of another team nothing of this app's list, not even a count (207)", async () => {
    // A second team with its own dashboard; its member is linked to it and to nothing of the first team.
    const other = tenantId.parse(ulid());
    const otherDash = scopeId.parse(ulid());
    const foreigner = principalId.parse(ulid());
    await provisionDashboard(host, { tenantId: other, scopeId: otherDash, owner: foreigner, slug: 'other', name: 'Other' });
    await host.admin.linkIdentity(staff, { provider: PLATFORM_IDENTITY_PROVIDER, externalId: 'sub-foreign', principal: foreigner, tenantId: other, scopeId: otherDash });
    const ask = async (team: string) => {
      const res = await app.request(`/api/teams/${team}/apps/${appScope}/integrations`, { headers: { cookie: 'sb_session=sub-foreign' } }, env);
      return { status: res.status, text: await res.text() };
    };
    // Through the first team's address, and through their own team's address with the first team's app id.
    for (const team of [tenant, other]) {
      const { status, text } = await ask(team);
      expect(status).toBeGreaterThanOrEqual(400);
      for (const leak of ['North', 'South', 'Closed', 'acct-', 'files/north', 'perSpace', 'archived', 'read-write']) expect(text).not.toContain(leak);
    }
    // The first team's scopes and connections were never asked for.
    expect(planeCalls).not.toContain('/scopes');
    expect(planeCalls).not.toContain(`/tenants/${tenant}/connections`);
    expect(modeAsks).toEqual([]);
  });

  it('lists no forked or clean-room preview as a space, and infers nothing from their connections (B-5)', async () => {
    rows = rows.filter((r) => r.ownerScopeId === appScope || r.ownerScopeId === forked || r.ownerScopeId === cleanRoom);
    const providers = await read();
    expect(providers.every((p) => p.perSpace === undefined)).toBe(true);
    expect(JSON.stringify(providers)).not.toContain('preview');
  });

  it('names at most 50 rows across providers together, counts the rest, and shows invisible characters', async () => {
    declared = [STORE, verticalConnectorDeclaration.parse({ ...PLAIN, connect: 'app-scope' })];
    // A name carrying a right-to-left override, as the plane would hand it back.
    scopeRows.find((r) => r.id === north)!.name = 'North\u202Eevil';
    for (let i = 0; i < 30; i++) {
      const id = scopeId.parse(ulid());
      scopeRows.push(scope(id, `Space ${String(i).padStart(2, '0')}`));
      rows.push(conn({ ownerScopeId: id }), conn({ ownerScopeId: id, provider: PLAIN.provider }));
    }
    const providers = await read();
    const store = providers.find((p) => p.provider === STORE.provider)!.perSpace!;
    const plain = providers.find((p) => p.provider === PLAIN.provider)!.perSpace!;
    expect(store.rows.length + plain.rows.length).toBe(50);
    expect(store.more + plain.more).toBe(32 + 30 - 50);
    expect(store.rows.find((r) => r.scopeId === north)!.scopeName).toBe('North<U+202E>evil');
  });

  it('costs no scope read for an app with nothing per scope', async () => {
    rows = rows.filter((r) => r.ownerScopeId === appScope);
    const providers = await read();
    expect(providers.every((p) => p.perSpace === undefined)).toBe(true);
    expect(planeCalls).not.toContain('/scopes');
  });
});

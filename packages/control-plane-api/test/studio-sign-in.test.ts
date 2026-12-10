import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { SqliteScopeHost } from '@substrat-run/adapter-sqlite';
import { ulid } from '@substrat-run/kernel';
import { platformActorId, scopeId, tenantId, type ScopeId, type ScopeSignIn, type TenantId } from '@substrat-run/contracts';
import { studioSignInFor, type StudioSignInDeps, type VerticalClient } from '../src/index.js';

/**
 * D-94: the studio's sign-in for a scope is ensured at the issuer that scope, or its nearest
 * ancestor, was delivered, read from the directory's record (K-67), and only at an active
 * auth-server of the tenant or its manager. Over a real directory, with the record and the issuer as
 * fakes. A store is a child scope of its host app's home scope, which is where the sign-in is recorded.
 */

const staff = platformActorId.parse(ulid());
const STUDIO = 'builder.substrat.test';

let dir: string;
let host: SqliteScopeHost;
const manager = tenantId.parse(ulid());
const managerIssuer = scopeId.parse(ulid());
const managerCrm = scopeId.parse(ulid());
const otherTeam = tenantId.parse(ulid());
const otherIssuer = scopeId.parse(ulid());

/** The K-67 record per scope; the SQLite host records none of its own. */
let records: Map<ScopeId, ScopeSignIn>;
let ensured: Array<{ issuerScope: string; input: unknown }>;

const issuerClient = {
  ensureStudioClient: async (input: { scopeId: string }) => {
    ensured.push({ issuerScope: input.scopeId, input });
    return { clientId: 'studio-client', clientSecret: `secret-${ensured.length}`, registered: ensured.length === 1 };
  },
} as unknown as VerticalClient;

const deps = (): StudioSignInDeps => ({
  admin: {
    getTenant: (a, t) => host.admin.getTenant(a, t),
    listVerticals: (a) => host.admin.listVerticals(a),
    resolveHostname: (h) => host.admin.resolveHostname(h),
    getScopeRecord: (a, t, s) => host.admin.getScopeRecord(a, t, s),
    scopeSignIn: async (_a, _t, s) => records.get(s) ?? null,
  },
  actor: staff,
  resolveVerticalForScope: async (s) => (s.vertical === 'team-auth' ? issuerClient : undefined),
  studioHostname: STUDIO,
});

async function scope(t: TenantId, s: ScopeId, vertical: string, hostname?: string) {
  await host.provisionScope(staff, { tenantId: t, scopeId: s, vertical });
  await host.admin.activateScope(staff, t, s);
  if (!hostname) return;
  await host.admin.bindHostname(staff, { hostname, tenantId: t, scopeId: s, surface: 'app', region: null, canonical: true });
  await host.admin.setHostnameStatus(staff, hostname, 'active');
}

/** A business the manager provisioned: its app's home scope, recorded at `issuer`, and one store below it. */
async function business(issuer?: string) {
  const t = tenantId.parse(ulid());
  const home = scopeId.parse(ulid());
  const store = scopeId.parse(ulid());
  await host.admin.createTenant(staff, { id: t, slug: `biz-${t.slice(-8).toLowerCase()}`, name: 'Corner Shop', provisionedByTenant: manager });
  await scope(t, home, 'managed-product');
  await host.provisionScope(staff, { tenantId: t, scopeId: store, vertical: 'managed-product', scopeType: 'store', parentScopeId: home });
  await host.admin.activateScope(staff, t, store);
  if (issuer) records.set(home, { issuer, clientId: `app-of-${home}` });
  return { t, home, store };
}

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), 'cp-studio-sign-in-'));
  host = new SqliteScopeHost({
    dir,
    permissions: { modules: [], scopeTypes: [{ name: 'home', modules: [], children: ['store'] }, { name: 'store', modules: [] }] },
  });
  await host.admin.registerVertical(staff, { slug: 'team-auth', name: 'Team Auth', source: 'builtin', provides: ['oidc-issuer'] });
  await host.admin.registerVertical(staff, { slug: 'crm', name: 'CRM', source: 'builtin' });
  await host.admin.registerVertical(staff, { slug: 'managed-product', name: 'Managed Product', source: 'builtin' });
  await host.admin.createTenant(staff, { id: manager, slug: 'manager', name: 'Manager' });
  await scope(manager, managerIssuer, 'team-auth', 'login.manager.test');
  await scope(manager, managerCrm, 'crm', 'crm.manager.test');
  await host.admin.createTenant(staff, { id: otherTeam, slug: 'other-team', name: 'Other Team' });
  await scope(otherTeam, otherIssuer, 'team-auth', 'login.other.test');
});
afterAll(async () => {
  await host.close();
  rmSync(dir, { recursive: true, force: true });
});
beforeEach(() => {
  records = new Map();
  ensured = [];
});

describe("the studio's sign-in for a scope at the issuer it signs in at (D-94)", () => {
  it("ensures the studio's client, keyed by the tenant, at the manager's auth-server a store's home scope signs in at", async () => {
    const { t, home, store } = await business('https://login.manager.test');
    const expected = { issuer: 'https://login.manager.test', clientId: 'studio-client' };
    expect(await studioSignInFor(deps(), t, store)).toEqual({ ...expected, clientSecret: 'secret-1' });
    expect(await studioSignInFor(deps(), t, home)).toEqual({ ...expected, clientSecret: 'secret-2' });
    const input = { tenantId: manager, scopeId: managerIssuer, appTenantId: t, hostname: STUDIO, clientName: 'Substrat studio' };
    expect(ensured).toEqual([{ issuerScope: managerIssuer, input }, { issuerScope: managerIssuer, input }]);
  });

  it.each([
    ['no recorded sign-in', undefined],
    ["another team's auth-server", 'https://login.other.test'],
    ['an app of the manager that is no auth-server', 'https://crm.manager.test'],
    ['an issuer that is not a bare https origin', 'https://login.manager.test/x'],
  ] as const)('refuses a scope whose record names %s, and ensures nothing', async (_what, issuer) => {
    const { t, store } = await business(issuer);
    await expect(studioSignInFor(deps(), t, store)).rejects.toMatchObject({ status: 404 });
    expect(ensured).toEqual([]);
  });

  it("refuses a tenant that is not active, a scope that is not the tenant's, and a host that records no sign-in", async () => {
    const deleting = await business('https://login.manager.test');
    await host.admin.setTenantStatus(staff, deleting.t, 'deleting');
    await expect(studioSignInFor(deps(), deleting.t, deleting.store)).rejects.toMatchObject({ status: 404 });

    const { t, store } = await business('https://login.manager.test');
    await expect(studioSignInFor(deps(), t, deleting.store)).rejects.toMatchObject({ status: 404 });

    const { scopeSignIn: _none, ...admin } = deps().admin;
    await expect(studioSignInFor({ ...deps(), admin }, t, store)).rejects.toMatchObject({ status: 501 });
    expect(ensured).toEqual([]);
  });
});

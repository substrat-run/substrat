/**
 * Track B (#3466): the member reads and writes the dashboard's Members section makes
 * (`/internal/members*`, #1150), against a supervised scope — Manyfold's generated entry with
 * `substrat.entry.scopes: "supervised"`, rendered by `vitest.supervised.config.ts`.
 *
 * Todo's supervised suite holds the control plane's other calls, but Todo declares no member roles,
 * so its entry serves none of these. Manyfold's door does (`members: { roles }`, src/door.ts).
 *
 * What it holds: on a scope the supervisor serves, the listing reads the scope's role holders and
 * the directory's invites; an invite mints its principal, seats it at the role and lists it; a role
 * move is one bounded scope task; a removal takes every role, and withdraws an open invite with its
 * link. Every scope row those writes leave is in the facet, and none in the supervisor.
 *
 * Run twice: against the entry whose scope class runs as a facet (`manyfold.test`), and against the one
 * whose scopes and routes all do (`routes.test`, 25d A), which holds the door module's options as data:
 * the roles the listing names come from that data there.
 *
 * Each run is a fresh install, so the storage that carries across `it`s in this pool is not shared.
 */
import { env, runInDurableObject, SELF } from 'cloudflare:test';
import { describe, expect, it } from 'vitest';
import { principalId, scopeId, tenantId, type PrincipalId, type ScopeId, type TenantId } from '@substrat-run/contracts';
import { ulid } from '@substrat-run/kernel';
import { CloudflareScopeHost, SUPERVISOR_MARKER_TABLE } from '@substrat-run/adapter-cloudflare';
import { MODULES, permissions } from '../../src/provision.js';

interface SupervisedEnv {
  SCOPE: DurableObjectNamespace;
  /** The two scope classes of the checked-in entry, at `https://both.test`. */
  BOTH_SCOPE: DurableObjectNamespace;
  BOTH_SUPERVISED: DurableObjectNamespace;
  PLATFORM_SECRET: string;
  /** JSON: the entitlements a dashboard install projects into a scope. */
  TEST_INSTALL_ENTITLEMENTS: string;
}
const e = env as unknown as SupervisedEnv;

const host = new CloudflareScopeHost({ scope: e.SCOPE, permissions });
for (const m of MODULES) host.registerModule(m);

const headers = { 'content-type': 'application/json', 'x-substrat-platform': e.PLATFORM_SECRET };

const post = (origin: string, path: string, body: unknown) =>
  SELF.fetch(`${origin}${path}`, { method: 'POST', headers, body: JSON.stringify(body) });

/** A fresh install, provisioned the way the platform does: through the generated app's `/internal/provision`. */
async function install(origin: string): Promise<{ t: TenantId; s: ScopeId; owner: PrincipalId }> {
  const t = tenantId.parse(ulid());
  const s = scopeId.parse(ulid());
  const owner = principalId.parse(ulid());
  const slug = `site-${ulid().toLowerCase()}`;
  const entitlements = (JSON.parse(e.TEST_INSTALL_ENTITLEMENTS) as string[]).map((entitlementKey) => ({
    entitlementKey,
    expiresAt: null,
    quota: null,
    plan: null,
    grantedAt: null,
    grantedBy: null,
  }));
  expect((await post(origin, '/internal/provision', { tenantId: t, scopeId: s, owner, entitlements, slug, name: slug })).status).toBe(201);
  return { t, s, owner };
}

interface Members {
  roles: string[];
  members: { principal: string; roles: string[]; logins: number; email: string | null; owner: boolean }[];
  invites: { principal: string; roleKey: string; roles: string[]; email: string | null }[];
}
async function members(origin: string, t: TenantId, s: ScopeId): Promise<Members> {
  const res = await SELF.fetch(`${origin}/internal/members?tenantId=${t}&scopeId=${s}`, { headers });
  expect(res.status).toBe(200);
  return (await res.json()) as Members;
}

/** The supervisor's own tables: the marker alone, when every scope row is the facet's. */
const supervisorTables = (s: ScopeId) =>
  runInDurableObject(e.SCOPE.get(e.SCOPE.idFromName(s)), (_instance, state) =>
    (state.storage.sql.exec(`SELECT name FROM sqlite_master WHERE type = 'table'`).toArray() as { name: string }[])
      .map((r) => r.name)
      .filter((n) => !n.startsWith('_cf_')),
  );

describe('Manyfold’s member verbs against a supervised scope (#3466)', () => {
  it.each(['https://manyfold.test', 'https://routes.test'])('lists, invites, moves and removes members, with every row in the facet, at %s', async (ORIGIN) => {
    const { t, s, owner } = await install(ORIGIN);
    const caller = { tenantId: t, scopeId: s, caller: owner };

    // The listing: the roles the door declares, the owner of record at the owner role, no invites.
    expect(await members(ORIGIN, t, s)).toEqual({
      roles: ['viewer', 'author', 'editor', 'publisher', 'admin'],
      members: [{ principal: owner, roles: ['admin'], logins: 0, email: null, owner: true }],
      invites: [],
    });

    // An invite mints its principal and seats it at the role, in the scope; the directory lists it.
    const invited = await post(ORIGIN, '/internal/members/invite', { ...caller, origin: ORIGIN, roleKey: 'viewer', email: 'reader@example.com' });
    expect(invited.status).toBe(201);
    const link = (await invited.json()) as { principal: PrincipalId; roleKey: string; email: string | null; acceptUrl: string };
    expect(link).toMatchObject({ roleKey: 'viewer', email: 'reader@example.com', acceptUrl: expect.stringMatching(new RegExp(`^${ORIGIN.replace(/\./g, '\\.')}/`)) });
    expect((await members(ORIGIN, t, s)).invites).toEqual([
      expect.objectContaining({ principal: link.principal, roleKey: 'viewer', roles: ['viewer'], email: 'reader@example.com' }),
    ]);

    // A second member, seated by the kernel's bounded verb as an accepted invite leaves them, then
    // moved: one bounded scope task on the supervised scope. An invitee's role is not moved.
    const member = principalId.parse(ulid());
    expect(await host.assignScopeRoleBounded(t, s, owner, member, 'author')).toMatchObject({ covered: true });
    const moved = await post(ORIGIN, '/internal/members/role', { ...caller, principal: member, from: 'author', to: 'editor' });
    expect(moved.status).toBe(200);
    expect(await moved.json()).toEqual({ principal: member, from: 'author', to: 'editor' });
    expect((await post(ORIGIN, '/internal/members/role', { ...caller, principal: link.principal, from: 'viewer', to: 'editor' })).status).toBe(409);
    // The listing's order is the scope's; compare by principal.
    const byPrincipal = (a: { principal: string }, b: { principal: string }) => a.principal.localeCompare(b.principal);
    expect((await members(ORIGIN, t, s)).members.sort(byPrincipal)).toEqual(
      [
        { principal: owner, roles: ['admin'], logins: 0, email: null, owner: true },
        { principal: member, roles: ['editor'], logins: 0, email: null, owner: false },
      ].sort(byPrincipal),
    );

    // Removal: every role taken, and the invitee's invite withdrawn with its link.
    const removedMember = await post(ORIGIN, '/internal/members/remove', { ...caller, principal: member });
    expect(removedMember.status).toBe(200);
    expect(await removedMember.json()).toEqual({ revoked: ['editor'], unbound: 0, inviteWithdrawn: false });
    const removedInvitee = await post(ORIGIN, '/internal/members/remove', { ...caller, principal: link.principal });
    expect(removedInvitee.status).toBe(200);
    expect(await removedInvitee.json()).toEqual({ revoked: ['viewer'], unbound: 0, inviteWithdrawn: true });
    // A second removal finds nobody to remove.
    expect((await post(ORIGIN, '/internal/members/remove', { ...caller, principal: member })).status).toBe(404);

    expect(await members(ORIGIN, t, s)).toEqual({
      roles: ['viewer', 'author', 'editor', 'publisher', 'admin'],
      members: [{ principal: owner, roles: ['admin'], logins: 0, email: null, owner: true }],
      invites: [],
    });
    expect(await host.listScopeRoleHolders(t, s, member)).toEqual([]);

    // The supervisor holds its marker alone: the roles, the capability and its revocation are the facet's.
    expect(await supervisorTables(s)).toEqual([SUPERVISOR_MARKER_TABLE]);
  });
});

describe('Manyfold’s checked-in entry, which runs both scope classes (#3466)', () => {
  it('starts an install from before the second class as the object it is, and a new one in a facet', async () => {
    const both = new CloudflareScopeHost({ scope: e.BOTH_SCOPE, supervisedScope: e.BOTH_SUPERVISED, permissions });
    for (const m of MODULES) both.registerModule(m);
    const old = await install('https://before.test');
    const invited = await post('https://before.test', '/internal/members/invite', {
      tenantId: old.t, scopeId: old.s, caller: old.owner, origin: 'https://before.test', roleKey: 'viewer', email: 'reader@example.com',
    });
    expect(invited.status).toBe(201);
    // The release that brings the second class restarts the object: what follows is its first start under it.
    await runInDurableObject(e.BOTH_SCOPE.get(e.BOTH_SCOPE.idFromName(old.s)), (_i, state) => state.abort('both forms: release')).catch(() => undefined);

    const again = await post('https://both.test', '/internal/provision', { tenantId: old.t, scopeId: old.s, owner: old.owner });
    expect(again.status).toBe(201);
    const fresh = await install('https://both.test');
    expect([await both.scopeClassLocal(old.s), await both.scopeClassLocal(fresh.s)]).toEqual(['object', 'supervised']);
    // What was written before is read, and a write lands.
    const member = principalId.parse(ulid());
    expect(await both.assignScopeRoleBounded(old.t, old.s, old.owner, member, 'author')).toMatchObject({ covered: true });
    const listed = await members('https://both.test', old.t, old.s);
    expect(listed.invites).toEqual([expect.objectContaining({ roleKey: 'viewer', email: 'reader@example.com' })]);
    expect(listed.members.map((m) => m.principal).sort()).toEqual([old.owner, member].sort());
    expect((await members('https://both.test', fresh.t, fresh.s)).members.map((m) => m.principal)).toEqual([fresh.owner]);
  });
});

import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { SqliteScopeHost } from '@substrat-run/adapter-sqlite';
import { reapTenantThroughScopes, ulid } from '@substrat-run/kernel';
import { platformActorId, scopeId, tenantId, type ScopeId, type SourceBuildService, type TenantId } from '@substrat-run/contracts';
import { createControlPlaneApi } from './setup/build-fixtures.js';
import { ControlPlaneError, DEV_ACTOR_HEADER, UNSAFE_devPlatformActorAuth, type VerticalClient } from '../src/index.js';

/**
 * A managed tenant's END takes its sign-in off its manager's team auth-servers (#3261, D-72).
 *
 * A tenant a manager provisioned with `instance.signIn` signs in at one of the manager's team
 * auth-servers and is a place there, so people's account pages list it. These are the staff
 * routes that end it, over a real directory, with the auth-servers as fakes that record what
 * they are told:
 *
 *   - `deleting` takes the place off (`substrat:places:<tenant>` = `""`) and keeps the client;
 *   - a tenant or scope reap removes the client, the place and the redirect record, keyed by
 *     the scope, BEFORE anything is wiped;
 *   - an auth-server that cannot be reached stops the reap (502, nothing wiped) and is answered
 *     on the status change (502), and the retry finishes it;
 *   - only the MANAGER's issuers are asked, and a tenant no manager provisioned asks nobody.
 */

const staff = platformActorId.parse(ulid());
const auth = { [DEV_ACTOR_HEADER]: staff, 'content-type': 'application/json' };

let dir: string;
let host: SqliteScopeHost;
const manager = tenantId.parse(ulid());
const managerIssuer = scopeId.parse(ulid());
const managerCrm = scopeId.parse(ulid());
const otherTeam = tenantId.parse(ulid());
const otherIssuer = scopeId.parse(ulid());

type Call =
  | { at: string; verb: 'configure'; tenantId: string; entries: Array<{ key: string; value: string }> }
  | { at: string; verb: 'remove'; tenantId: string; appTenantId: string; appScopeId: string }
  | { at: string; verb: 'pause'; tenantId: string; appScopeId: string; paused: boolean }
  | { at: string; verb: 'remove-studio'; tenantId: string; appTenantId: string }
  | { at: string; verb: 'workspace'; tenantId: string }
  | { at: string; verb: 'wipe' };
let calls: Call[];
let issuerMode: 'ok' | 'down' | 'legacy';
/** Set to hold the issuer's removal open until released: a deletion in flight. */
let paused: { reached: () => void; release: Promise<void> } | null;

/** One fake deployment per vertical; each records the scope it was addressed for. */
const issuerClient = {
  configureInstance: async (input: { tenantId: string; scopeId: string; entries: Array<{ key: string; value: string }> }) => {
    if (issuerMode === 'down') throw new Error('auth server unreachable');
    calls.push({ at: input.scopeId, verb: 'configure', tenantId: input.tenantId, entries: input.entries });
  },
  removeManagedClient: async (input: { tenantId: string; scopeId: string; appTenantId: string; appScopeId: string }) => {
    if (issuerMode === 'down') throw new Error('auth server unreachable');
    if (issuerMode === 'legacy') throw new ControlPlaneError(501, 'the auth server predates managed clients (#3261) — redeploy it');
    if (paused) {
      paused.reached();
      await paused.release;
    }
    calls.push({ at: input.scopeId, verb: 'remove', tenantId: input.tenantId, appTenantId: input.appTenantId, appScopeId: input.appScopeId });
    return { removed: `client-of-${input.appScopeId}`, unlisted: true };
  },
  pauseManagedClient: async (input: { tenantId: string; scopeId: string; appScopeId: string; paused: boolean }) => {
    if (issuerMode === 'down') throw new Error('auth server unreachable');
    if (issuerMode === 'legacy') throw new ControlPlaneError(501, 'the auth server predates paused clients — redeploy it');
    calls.push({ at: input.scopeId, verb: 'pause', tenantId: input.tenantId, appScopeId: input.appScopeId, paused: input.paused });
    return { clientId: `client-of-${input.appScopeId}` };
  },
  removeStudioClient: async (input: { tenantId: string; scopeId: string; appTenantId: string }) => {
    calls.push({ at: input.scopeId, verb: 'remove-studio', tenantId: input.tenantId, appTenantId: input.appTenantId });
    return { removed: `studio-of-${input.appTenantId}` };
  },
  deleteScope: async (input: { scopeId: string }) => {
    calls.push({ at: input.scopeId, verb: 'wipe' });
  },
} as unknown as VerticalClient;
const appClient = {
  deleteScope: async (input: { scopeId: string }) => {
    calls.push({ at: input.scopeId, verb: 'wipe' });
  },
} as unknown as VerticalClient;

/** The studio's half of a reap (D-94), for the tests that have one. */
let workspaces: SourceBuildService | null = null;

const api = () =>
  createControlPlaneApi({
    host,
    authenticate: UNSAFE_devPlatformActorAuth(),
    verticals: { 'team-auth': issuerClient, crm: appClient, 'managed-product': appClient },
    ...(workspaces ? { sourceBuilds: workspaces } : {}),
  });

async function scope(t: TenantId, s: ScopeId, vertical: string) {
  await host.provisionScope(staff, { tenantId: t, scopeId: s, vertical });
  await host.admin.activateScope(staff, t, s);
}

/** A business the manager provisioned (stamped as `provision-tenant` stamps it), or one nobody manages. */
async function business(managed = true, by: TenantId = manager) {
  const t = tenantId.parse(ulid());
  const s = scopeId.parse(ulid());
  await host.admin.createTenant(staff, {
    id: t,
    slug: `biz-${t.slice(-8).toLowerCase()}`,
    name: 'Corner Shop',
    ...(managed ? { provisionedByTenant: by } : {}),
  });
  await scope(t, s, 'managed-product');
  return { t, s };
}

const patchStatus = (t: string, status: string) =>
  api().request(`/tenants/${t}/status`, { method: 'PATCH', headers: auth, body: JSON.stringify({ status }) });
const reapTenant = (t: string) => api().request(`/tenants/${t}/reap`, { method: 'POST', headers: auth, body: '{}' });
const reapScope = (t: string, s: string) =>
  api().request(`/tenants/${t}/scopes/${s}/reap`, { method: 'POST', headers: auth, body: JSON.stringify({ backup: false }) });

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), 'cp-managed-end-'));
  host = new SqliteScopeHost({ dir });
  await host.admin.registerVertical(staff, { slug: 'team-auth', name: 'Team Auth', source: 'builtin', provides: ['oidc-issuer'] });
  await host.admin.registerVertical(staff, { slug: 'crm', name: 'CRM', source: 'builtin' });
  await host.admin.registerVertical(staff, { slug: 'managed-product', name: 'Managed Product', source: 'builtin' });
  await host.admin.createTenant(staff, { id: manager, slug: 'manager', name: 'Manager' });
  await scope(manager, managerIssuer, 'team-auth');
  await scope(manager, managerCrm, 'crm');
  await host.admin.createTenant(staff, { id: otherTeam, slug: 'other-team', name: 'Other Team' });
  await scope(otherTeam, otherIssuer, 'team-auth');
});
afterAll(async () => {
  await host.close();
  rmSync(dir, { recursive: true, force: true });
});
beforeEach(() => {
  calls = [];
  issuerMode = 'ok';
  paused = null;
  workspaces = null;
});

/** Hold the next removal open; resolves once the reap reaches it, with the release. */
function pauseRemoval(): { reached: Promise<void>; release: () => void } {
  let reached!: () => void;
  let release!: () => void;
  const reachedP = new Promise<void>((r) => (reached = r));
  paused = { reached, release: new Promise<void>((r) => (release = r)) };
  return { reached: reachedP, release };
}

describe("a managed tenant's end at its manager's auth-servers (#3261, D-72)", () => {
  it("deleting takes its place off the manager's auth-server only, and keeps the client", async () => {
    const { t } = await business();
    const res = await patchStatus(t, 'deleting');
    expect(res.status).toBe(200);
    expect(((await res.json()) as { status: string }).status).toBe('deleting');
    // Its own key, the whole set emptied; no other team's issuer, no app that is no issuer, no removal.
    expect(calls).toEqual([{ at: managerIssuer, verb: 'configure', tenantId: manager, entries: [{ key: `substrat:places:${t}`, value: '' }] }]);
  });

  it('a tenant no manager provisioned asks no auth-server, on deleting or on its reap', async () => {
    const { t, s } = await business(false);
    expect((await patchStatus(t, 'deleting')).status).toBe(200);
    await host.admin.archiveScope(staff, t, s);
    expect((await reapTenant(t)).status).toBe(200);
    expect(calls).toEqual([{ at: s, verb: 'wipe' }]);
  });

  it("the reap of a plugin built for a scope takes its sign-in off the tenant's own auth-server, and no other app's does (D-94)", async () => {
    const { t, s } = await business(false);
    const issuer = scopeId.parse(ulid());
    await scope(t, issuer, 'team-auth');
    const plugin = async () => {
      const slug = `plug-${ulid().toLowerCase()}`;
      const at = scopeId.parse(ulid());
      await host.admin.registerVertical(staff, { slug, name: 'Plugin', source: 'cli', ownerTenant: t, builtForScope: s });
      await scope(t, at, slug);
      await host.admin.archiveScope(staff, t, at);
      return at;
    };
    const asked = (at: ScopeId) => calls.filter((c) => c.verb !== 'wipe' && 'appScopeId' in c && c.appScopeId === at);
    const first = await plugin();
    expect((await reapScope(t, first)).status).toBe(200);
    expect(asked(first)).toEqual([{ at: issuer, verb: 'remove', tenantId: t, appTenantId: t, appScopeId: first }]);

    // One that predates the verb holds none, and the tenant's set of places is not cleared there.
    calls = [];
    issuerMode = 'legacy';
    expect((await reapScope(t, await plugin())).status).toBe(200);
    expect(calls.filter((c) => c.verb === 'configure')).toEqual([]);

    calls = [];
    issuerMode = 'ok';
    const other = scopeId.parse(ulid());
    await scope(t, other, 'crm');
    await host.admin.archiveScope(staff, t, other);
    expect((await reapScope(t, other)).status).toBe(200);
    expect(calls.filter((c) => c.verb !== 'wipe')).toEqual([]);
  });

  it("archiving a plugin built for a scope turns its client off at the tenant's auth-servers, restoring it turns it on, and no other app's archive asks (D-94)", async () => {
    const { t, s } = await business();
    const issuer = scopeId.parse(ulid());
    await scope(t, issuer, 'team-auth');
    const slug = `plug-${ulid().toLowerCase()}`;
    const at = scopeId.parse(ulid());
    await host.admin.registerVertical(staff, { slug, name: 'Plugin', source: 'cli', ownerTenant: t, builtForScope: s });
    await scope(t, at, slug);
    const move = (id: ScopeId, action: 'archive' | 'unarchive') => api().request(`/tenants/${t}/scopes/${id}/${action}`, { method: 'POST', headers: auth });
    const told = (paused: boolean) => [
      { at: managerIssuer, verb: 'pause', tenantId: manager, appScopeId: at, paused },
      { at: issuer, verb: 'pause', tenantId: t, appScopeId: at, paused },
    ];

    // The archive has happened and says what has not; the same request again finishes it.
    issuerMode = 'down';
    const failed = await move(at, 'archive');
    expect(failed.status).toBe(502);
    expect(await failed.json()).toMatchObject({ detail: expect.stringMatching(/is archived, but people may still be able to sign in/), reason: expect.stringContaining('auth server unreachable') });
    expect((await host.admin.getScopeRecord(staff, t, at))?.status).toBe('archived');
    issuerMode = 'ok';
    const again = await move(at, 'archive');
    expect(again.status).toBe(200);
    expect(await again.json()).toMatchObject({ status: 'archived' });
    expect(calls).toEqual(told(true));

    calls = [];
    expect((await move(at, 'unarchive')).status).toBe(200);
    expect(calls).toEqual(told(false));

    // One that predates the verb holds no plugin's client.
    calls = [];
    issuerMode = 'legacy';
    expect((await move(at, 'archive')).status).toBe(200);

    issuerMode = 'ok';
    expect((await move(s, 'archive')).status).toBe(200);
    expect((await move(s, 'archive')).status).toBe(409);
    expect(calls).toEqual([]);
  });

  it('an auth-server that cannot be told while deleting is answered, and repeating the request finishes it', async () => {
    const { t } = await business();
    issuerMode = 'down';
    const res = await patchStatus(t, 'deleting');
    expect(res.status).toBe(502);
    expect(await res.json()).toMatchObject({
      detail: expect.stringMatching(/is deleting, but its place may still be listed/),
      reason: expect.stringContaining(`${managerIssuer}: auth server unreachable`),
    });
    // The containment did not wait on the auth-server.
    expect((await host.admin.getTenant(staff, t))?.status).toBe('deleting');
    issuerMode = 'ok';
    expect((await patchStatus(t, 'deleting')).status).toBe(200);
    expect(calls.map((c) => c.verb)).toEqual(['configure']);
  });

  it('a manager is not deleted, by staff or by its own request, while it manages a tenant that is not deleted', async () => {
    const boss = await business(false);
    const { t } = await business(true, boss.t);
    for (const [path, init] of [
      [`/tenants/${boss.t}/status`, { method: 'PATCH', body: JSON.stringify({ status: 'deleting' }) }],
      [`/tenants/${boss.t}/delete`, { method: 'POST' }],
    ] as const) {
      const res = await api().request(path, { ...init, headers: auth });
      expect(res.status).toBe(409);
      expect(((await res.json()) as { detail: string }).detail).toContain(`Corner Shop (biz-${t.slice(-8).toLowerCase()})`);
    }
    expect((await host.admin.getTenant(staff, boss.t))?.status).toBe('active');
  });

  it('a manager deleted before that was refused is not reaped, by staff or by the sweep, and nothing of it is wiped', async () => {
    const boss = await business(false);
    const { t } = await business(true, boss.t);
    // As a delete left it before managers were kept: no write makes this state any more.
    (host as unknown as { directory: { prepare(sql: string): { run(...v: unknown[]): unknown } } }).directory
      .prepare("UPDATE tenants SET status = 'deleting', deleting_at = '2026-01-01T00:00:00.000Z' WHERE tenant_id = ?").run(boss.t);
    const res = await reapTenant(boss.t);
    expect(res.status).toBe(409);
    expect(((await res.json()) as { detail: string }).detail).toMatch(/cannot be reaped before them/);
    const reaped: string[] = [];
    await expect(reapTenantThroughScopes(host.admin, staff, boss.t, async (_t, s) => void reaped.push(s))).rejects.toThrow(/cannot be reaped before them/);
    await expect(host.admin.reapTenant(staff, boss.t)).rejects.toThrow(/cannot be reaped before them/);
    expect([reaped, calls]).toEqual([[], []]);
    expect((await host.admin.getScopeRecord(staff, boss.t, boss.s))?.status).toBe('active');
    // Its managed tenant deleted, the reap goes through.
    await host.admin.setTenantStatus(staff, t, 'deleting');
    expect((await reapTenant(boss.t)).status).toBe(200);
  });

  it("the tenant's reap removes its client, place and record, keyed by its scope, and the studio's client (D-94), before anything is wiped", async () => {
    const { t, s } = await business();
    await host.admin.setTenantStatus(staff, t, 'deleting');
    expect((await reapTenant(t)).status).toBe(200);
    expect(calls).toEqual([
      { at: managerIssuer, verb: 'remove', tenantId: manager, appTenantId: t, appScopeId: s },
      { at: managerIssuer, verb: 'remove-studio', tenantId: manager, appTenantId: t },
      { at: s, verb: 'wipe' },
    ]);
    expect((await host.admin.getTenant(staff, t))?.status).toBe('reaped');
  });

  it('a reap whose auth-server cannot be reached wipes nothing, and its retry finishes the job', async () => {
    const { t, s } = await business();
    await host.admin.setTenantStatus(staff, t, 'deleting');
    issuerMode = 'down';
    const res = await reapTenant(t);
    expect(res.status).toBe(502);
    expect(await res.json()).toMatchObject({
      detail: expect.stringMatching(/not reaped .* nothing more was wiped/),
      reason: expect.stringContaining(`${managerIssuer}: auth server unreachable`),
    });
    expect(calls).toEqual([]);
    expect((await host.admin.getTenant(staff, t))?.status).toBe('deleting');
    // Committed (marked, so no un-delete can land under the half-done removal), and nothing wiped.
    expect((await host.admin.getScopeRecord(staff, t, s))?.status).toBe('archived');
    expect(await host.admin.scopeStoresFencedAt(staff, t, s)).not.toBeNull();

    issuerMode = 'ok';
    expect((await reapTenant(t)).status).toBe(200);
    expect(calls.map((c) => c.verb)).toEqual(['remove', 'remove-studio', 'wipe']);
  });

  it('a reap refused before its wipe keeps the client the scope still signs in with', async () => {
    // The scope reap: a copy of the scope in another script, which this platform (no script
    // dispatch) cannot reach, refuses it in the storage preflight.
    const a = await business();
    await host.admin.recordScopeScriptCopy(staff, a.t, a.s, 'managed-product-old', ulid(), { role: 'source' });
    await host.admin.archiveScope(staff, a.t, a.s);
    expect((await reapScope(a.t, a.s)).status).not.toBe(200);
    expect(calls).toEqual([]);
    // The tenant reap: a backup asked for, which this control plane has nowhere to store.
    const b = await business();
    await host.admin.setTenantStatus(staff, b.t, 'deleting');
    calls = [];
    const refused = await api().request(`/tenants/${b.t}/reap`, { method: 'POST', headers: auth, body: JSON.stringify({ backup: true }) });
    expect(refused.status).toBe(501);
    // Neither refused reap asked an auth-server to remove anything, or wiped anything.
    expect(calls).toEqual([]);
    expect((await host.admin.getScopeRecord(staff, a.t, a.s))?.status).toBe('archived');
    expect((await host.admin.getTenant(staff, b.t))?.status).toBe('deleting');
  });

  it('no recovery lands while the client is being deleted: an unarchive, or an un-delete, is refused', async () => {
    const a = await business();
    await host.admin.archiveScope(staff, a.t, a.s);
    const held = pauseRemoval();
    const scopeReap = reapScope(a.t, a.s);
    await held.reached;
    await expect(host.admin.unarchiveScope(staff, a.t, a.s)).rejects.toThrow();
    held.release();
    expect((await scopeReap).status).toBe(200);

    const b = await business();
    await host.admin.setTenantStatus(staff, b.t, 'deleting');
    const heldB = pauseRemoval();
    const tenantReap = reapTenant(b.t);
    await heldB.reached;
    await expect(host.admin.setTenantStatus(staff, b.t, 'active')).rejects.toThrow(/un-deleted/);
    heldB.release();
    expect((await tenantReap).status).toBe(200);
    expect((await host.admin.getTenant(staff, b.t))?.status).toBe('reaped');
  });

  it("an auth-server deployed before the keyed verb is told the un-registrations a delivery can say", async () => {
    const { t, s } = await business();
    await host.admin.setTenantStatus(staff, t, 'deleting');
    issuerMode = 'legacy';
    expect((await reapTenant(t)).status).toBe(200);
    expect(calls).toEqual([
      {
        at: managerIssuer,
        verb: 'configure',
        tenantId: manager,
        entries: [
          { key: `substrat:redirects:${s}`, value: '' },
          { key: `substrat:places:${t}`, value: '' },
        ],
      },
      { at: s, verb: 'wipe' },
    ]);
  });

  it("the scope reap removes that scope's sign-in, and refuses to wipe while it cannot", async () => {
    const { t, s } = await business();
    await host.admin.archiveScope(staff, t, s);
    issuerMode = 'down';
    expect((await reapScope(t, s)).status).toBe(502);
    expect(calls).toEqual([]);
    expect((await host.admin.getScopeRecord(staff, t, s))?.status).toBe('archived');
    issuerMode = 'ok';
    expect((await reapScope(t, s)).status).toBe(200);
    expect(calls).toEqual([
      { at: managerIssuer, verb: 'remove', tenantId: manager, appTenantId: t, appScopeId: s },
      { at: managerIssuer, verb: 'remove-studio', tenantId: manager, appTenantId: t },
      { at: s, verb: 'wipe' },
    ]);
  });
});

describe('a reap takes the studio workspace kept for the scope (D-94)', () => {
  const statusOf = async (t: TenantId, s: ScopeId) => (await host.admin.getScopeRecord(staff, t, s))?.status;
  /** The studio, where `running` refuses the question before the reap and `fail` the removal itself. */
  const removing = (fail?: () => Error | undefined, running?: () => Error | undefined) => {
    const refuse = (error: Error | undefined) => { if (error) throw error; };
    return {
      scopeWorkspace: {
        assertIdle: async () => refuse(running?.()),
        remove: async (t: string, s: string) => {
          refuse(fail?.());
          calls.push({ at: s, verb: 'workspace', tenantId: t });
        },
      },
    } as unknown as SourceBuildService;
  };

  /** Somebody was let in to build for the scope, as `studioBuilderAnswerFor` records it. */
  const letIn = (t: TenantId, s: ScopeId) =>
    host.admin.admitStudioBuilder!(staff, { tenantId: t, scopeId: s, vertical: 'managed-product', versionId: 'v1', issuer: 'https://login.example.test', sub: 'person-1' });

  it('after its data and before the directory ends it; one that fails leaves the reap to be repeated', async () => {
    const { t, s } = await business(false);
    await letIn(t, s);
    await host.admin.archiveScope(staff, t, s);
    let busy: Error | undefined = new ControlPlaneError(409, 'a turn is running');
    workspaces = removing(() => busy);
    const refused = await reapScope(t, s);
    expect(refused.status).toBe(409);
    expect(await refused.json()).toMatchObject({ detail: expect.stringMatching(/data is wiped.*\(a turn is running\)/) });
    expect(await statusOf(t, s)).toBe('archived');
    // Its data is gone, so it cannot come back.
    await expect(host.admin.unarchiveScope(staff, t, s)).rejects.toThrow();

    busy = undefined;
    calls = [];
    expect((await reapScope(t, s)).status).toBe(200);
    expect(calls.map((c) => c.verb)).toEqual(['wipe', 'workspace']);
    expect(calls[1]).toEqual({ at: s, verb: 'workspace', tenantId: t });
    expect(await statusOf(t, s)).toBe('reaped');
  });

  it('a build running there refuses the reap before anything of the scope is touched, whoever reaps it', async () => {
    const { t, s } = await business(false);
    await letIn(t, s);
    await host.admin.archiveScope(staff, t, s);
    let running: Error | undefined = new ControlPlaneError(409, 'a build is running');
    workspaces = removing(undefined, () => running);
    const refused = await reapScope(t, s);
    expect(refused.status).toBe(409);
    expect(await refused.json()).toMatchObject({ reason: 'workspace_busy', detail: expect.stringMatching(/wiped nothing.*\(a build is running\)/) });
    expect(calls).toEqual([]);
    // Nothing was committed either: the scope can still come back.
    expect(await host.admin.scopeStoresFencedAt(staff, t, s)).toBeNull();
    await host.admin.setTenantStatus(staff, t, 'deleting');
    expect((await reapTenant(t)).status).toBe(409);
    expect(calls).toEqual([]);

    running = undefined;
    expect((await reapTenant(t)).status).toBe(200);
    expect(calls.map((c) => c.verb)).toEqual(['wipe', 'workspace']);
  });

  it("a tenant's reap takes each of its scopes', and no copy's", async () => {
    const { t, s } = await business(false);
    await letIn(t, s);
    const copy = scopeId.parse(ulid());
    await host.provisionScope(staff, { tenantId: t, scopeId: copy, vertical: 'managed-product', forkedFrom: s, forkedAt: new Date().toISOString() });
    await host.admin.setTenantStatus(staff, t, 'deleting');
    workspaces = removing();
    expect((await reapTenant(t)).status).toBe(200);
    expect(calls.filter((c) => c.verb === 'workspace').map((c) => c.at)).toEqual([s]);
    expect(await statusOf(t, copy)).toBe('reaped');
  });

  it('a scope nobody was let in to build for is reaped without asking the studio', async () => {
    const { t, s } = await business(false);
    await host.admin.archiveScope(staff, t, s);
    workspaces = removing(() => new Error('the studio is down'));
    expect((await reapScope(t, s)).status).toBe(200);
    expect(await statusOf(t, s)).toBe('reaped');
  });
});

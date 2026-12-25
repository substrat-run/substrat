import { createControlPlaneApi } from './setup/build-fixtures.js';
import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { SqliteScopeHost } from '@substrat-run/adapter-sqlite';
import { ulid } from '@substrat-run/kernel';
import { platformActorId, scopeId, tenantId, type ScopeId, type ScopeSignIn, type TenantId } from '@substrat-run/contracts';
import { DEV_ACTOR_HEADER, UNSAFE_devPlatformActorAuth, type VerticalClient } from '../src/index.js';

/**
 * #3134: suspending an app turns its machine client off at its auth-server, and every way back to a
 * live app turns the same client on again: an unsuspend, a restore after an archive made while it
 * was suspended, a tenant's delete cancelled and then the unsuspend. Through the staff routes, over a
 * real directory, with the K-67 record, the running version's manifest and the auth-server as fakes.
 * The fake auth-server keeps what the real one keeps (`pauseMachineClient`): `disabled`, and what it
 * was before the pause, so a client an operator disabled by hand must end disabled whatever the order.
 */
describe("an app's machine client follows its app's lifecycle (#3134)", () => {
  const staff = platformActorId.parse(ulid());
  const auth = { [DEV_ACTOR_HEADER]: staff, 'content-type': 'application/json' };
  let dir: string;
  let host: SqliteScopeHost;
  let app: ReturnType<typeof createControlPlaneApi>;

  /** The K-67 record per scope, the version each scope runs and each version's manifest. */
  const records = new Map<string, ScopeSignIn>();
  const runs = new Map<string, string>();
  const manifests = new Map<string, string>();
  /** What the auth-server holds per app scope: whether the client is disabled, and what it was before a pause. */
  const clients = new Map<string, { disabled: boolean; before: boolean | null }>();
  let calls: Array<{ appScopeId: string; paused: boolean }>;
  let down: boolean;

  const issuer = {
    pauseMachineClient: async (input: { appScopeId: string; paused: boolean }) => {
      if (down) throw new Error('auth server unreachable');
      calls.push({ appScopeId: input.appScopeId, paused: input.paused });
      const c = clients.get(input.appScopeId);
      if (!c) return { clientId: null };
      if (input.paused) {
        c.before ??= c.disabled;
        c.disabled = true;
      } else if (c.before !== null) {
        c.disabled = c.before;
        c.before = null;
      }
      return { clientId: `mc-of-${input.appScopeId}` };
    },
  } as unknown as VerticalClient;

  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), 'cp-suspend-machine-client-'));
    host = new SqliteScopeHost({ dir });
    const getScopeRecord = host.admin.getScopeRecord.bind(host.admin);
    // The SQLite host keeps no K-67 record and binds no version here; the hosted one does both.
    Object.assign(host.admin, {
      scopeSignIn: async (_a: unknown, _t: unknown, s: ScopeId) => records.get(s) ?? null,
      versionManifest: async (_a: unknown, _slug: string, v: string) => manifests.get(v) ?? null,
      getScopeRecord: async (...args: Parameters<typeof getScopeRecord>) => {
        const rec = await getScopeRecord(...args);
        return rec && { ...rec, verticalVersionId: runs.get(rec.id) ?? rec.verticalVersionId };
      },
    });
    app = createControlPlaneApi({ host, authenticate: UNSAFE_devPlatformActorAuth(), verticals: { 'team-auth': issuer } });
    await host.admin.registerVertical(staff, { slug: 'team-auth', name: 'Team Auth', source: 'builtin', provides: ['oidc-issuer'] });
    await host.admin.registerVertical(staff, { slug: 'crm', name: 'CRM', source: 'builtin' });
  });
  afterAll(async () => {
    await host.close();
    rmSync(dir, { recursive: true, force: true });
  });
  beforeEach(() => {
    calls = [];
    down = false;
  });

  /** A team of its own, with its auth-server, so one test's tenant status never reaches another. */
  async function team(): Promise<{ t: TenantId; issuerScope: ScopeId; login: string }> {
    const t = tenantId.parse(ulid());
    const issuerScope = scopeId.parse(ulid());
    const login = `login-${ulid().toLowerCase()}.test`;
    await host.admin.createTenant(staff, { id: t, slug: `team-${ulid().slice(-8).toLowerCase()}`, name: 'Team' });
    await host.provisionScope(staff, { tenantId: t, scopeId: issuerScope, vertical: 'team-auth' });
    await host.admin.activateScope(staff, t, issuerScope);
    await host.admin.bindHostname(staff, { hostname: login, tenantId: t, scopeId: issuerScope, surface: 'app', region: null, canonical: true });
    await host.admin.setHostnameStatus(staff, login, 'active');
    return { t, issuerScope, login };
  }

  /** An app of `t` running a version that declares `scopes`, signing in at `login` unless it is null. */
  async function install(t: TenantId, login: string | null, scopes: string[], opts: { operatorDisabled?: boolean } = {}): Promise<ScopeId> {
    const s = scopeId.parse(ulid());
    await host.provisionScope(staff, { tenantId: t, scopeId: s, vertical: 'crm' });
    await host.admin.activateScope(staff, t, s);
    runs.set(s, `v-${s}`);
    manifests.set(`v-${s}`, JSON.stringify(scopes.length ? { issuerScopes: scopes, registry: { issuerScopes: scopes } } : {}));
    if (login) records.set(s, { issuer: `https://${login}`, clientId: `sign-in-of-${s}` });
    if (scopes.length) clients.set(s, { disabled: opts.operatorDisabled ?? false, before: null });
    return s;
  }
  const move = (t: TenantId, s: ScopeId, action: 'suspend' | 'unsuspend' | 'archive' | 'unarchive') =>
    app.request(`/tenants/${t}/scopes/${s}/${action}`, { method: 'POST', headers: auth });
  const tenantStatus = (t: TenantId, status: 'deleting' | 'active') =>
    app.request(`/tenants/${t}/status`, { method: 'PATCH', headers: auth, body: JSON.stringify({ status }) });
  const statusOf = async (t: TenantId, s: ScopeId) => (await host.admin.getScopeRecord(staff, t, s))?.status;
  const ok = async (res: Response | Promise<Response>) => {
    const r = await res;
    expect(r.status, await r.clone().text()).toBe(200);
  };

  /** Each order a person can take from the consoles that ends with the app live again. */
  const ORDERS: Array<[string, (t: TenantId, s: ScopeId) => Promise<void>]> = [
    ['suspend, unsuspend', async (t, s) => {
      await ok(move(t, s, 'suspend'));
      await ok(move(t, s, 'unsuspend'));
    }],
    ['suspend, archive, restore', async (t, s) => {
      await ok(move(t, s, 'suspend'));
      await ok(move(t, s, 'archive'));
      expect(clients.get(s)!.disabled).toBe(true);
      await ok(move(t, s, 'unarchive'));
    }],
    ['suspend, archive, restore that fails at the auth-server and is repeated', async (t, s) => {
      await ok(move(t, s, 'suspend'));
      await ok(move(t, s, 'archive'));
      down = true;
      const failed = await move(t, s, 'unarchive');
      expect(failed.status).toBe(502);
      expect(await failed.json()).toMatchObject({ detail: expect.stringMatching(/is active again, but its machine client may still be off/) });
      expect(await statusOf(t, s)).toBe('active');
      down = false;
      await ok(move(t, s, 'unarchive'));
    }],
    ['suspend, tenant delete, delete cancelled, unsuspend', async (t, s) => {
      await ok(move(t, s, 'suspend'));
      await ok(tenantStatus(t, 'deleting'));
      await ok(tenantStatus(t, 'active'));
      // Back from the delete, the app is still suspended, so its client is still off.
      expect(await statusOf(t, s)).toBe('suspended');
      expect(clients.get(s)!.disabled).toBe(true);
      await ok(move(t, s, 'unsuspend'));
    }],
  ];

  describe.each([false, true])('a client an operator %s disabled by hand', (operatorDisabled) => {
    it.each(ORDERS)('%s: the app is live, and the client is back to what it was before the suspend', async (_order, run) => {
      const { t, login } = await team();
      const s = await install(t, login, ['read:users'], { operatorDisabled });
      await run(t, s);
      expect(await statusOf(t, s)).toBe('active');
      expect(clients.get(s)).toEqual({ disabled: operatorDisabled, before: null });
    });
  });

  it('a suspend is not held up by an unreachable auth-server, and repeating it finishes the client', async () => {
    const { t, login } = await team();
    const s = await install(t, login, ['read:users']);
    down = true;
    const failed = await move(t, s, 'suspend');
    expect(failed.status).toBe(502);
    expect(await failed.json()).toMatchObject({ detail: expect.stringMatching(/is suspended, but its machine client may still get tokens/) });
    expect(await statusOf(t, s)).toBe('suspended');
    down = false;
    await ok(move(t, s, 'suspend'));
    expect(clients.get(s)).toEqual({ disabled: true, before: false });
  });

  it('an auth-server that is recorded but not active is a 502 to repeat, never "no client"', async () => {
    const { t, issuerScope, login } = await team();
    const s = await install(t, login, ['read:users']);
    await ok(move(t, s, 'suspend'));
    await host.admin.suspendScope(staff, t, issuerScope);
    expect((await move(t, s, 'unsuspend')).status).toBe(502);
    expect(clients.get(s)!.disabled).toBe(true);
    await host.admin.unsuspendScope(staff, t, issuerScope);
    await ok(move(t, s, 'unsuspend'));
    expect(clients.get(s)).toEqual({ disabled: false, before: null });
  });

  it('an app that declares no issuer scopes, or signs in at no auth-server of its own, reaches no issuer and keeps the 409 on a repeat', async () => {
    const { t, login } = await team();
    const none = await install(t, login, []);
    await ok(move(t, none, 'suspend'));
    expect((await move(t, none, 'suspend')).status).toBe(409);

    const elsewhere = await install(t, null, ['read:users']);
    await ok(move(t, elsewhere, 'suspend'));
    await ok(move(t, elsewhere, 'unsuspend'));
    expect(calls).toEqual([]);
  });
});

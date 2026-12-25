import { createControlPlaneApi } from './setup/build-fixtures.js';
import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { SqliteScopeHost } from '@substrat-run/adapter-sqlite';
import { ulid } from '@substrat-run/kernel';
import { platformActorId, scopeId, tenantId, type ScopeId, type ScopeSignIn } from '@substrat-run/contracts';
import { DEV_ACTOR_HEADER, UNSAFE_devPlatformActorAuth, type VerticalClient } from '../src/index.js';

/**
 * #3134: suspending an app turns its machine client off at its auth-server, and unsuspending turns
 * the same client on again. Through the staff transition routes, over a real directory, with the
 * K-67 record, the running version's manifest and the auth-server as fakes. The suspend happens
 * whether or not the auth-server answers, and the same request repeated finishes the client.
 */
describe("an app's machine client follows its suspend and unsuspend (#3134)", () => {
  const staff = platformActorId.parse(ulid());
  const auth = { [DEV_ACTOR_HEADER]: staff, 'content-type': 'application/json' };
  const team = tenantId.parse(ulid());
  const issuerScope = scopeId.parse(ulid());
  let dir: string;
  let host: SqliteScopeHost;
  let app: ReturnType<typeof createControlPlaneApi>;

  /** The K-67 record per scope, the version each scope runs and each version's manifest. */
  const records = new Map<string, ScopeSignIn>();
  const runs = new Map<string, string>();
  const manifests = new Map<string, string>();
  let calls: Array<{ appScopeId: string; paused: boolean }>;
  let down: boolean;

  const issuer = {
    pauseMachineClient: async (input: { appScopeId: string; paused: boolean }) => {
      if (down) throw new Error('auth server unreachable');
      calls.push({ appScopeId: input.appScopeId, paused: input.paused });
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
    await host.admin.createTenant(staff, { id: team, slug: `team-${ulid().slice(-6).toLowerCase()}`, name: 'Team' });
    await host.provisionScope(staff, { tenantId: team, scopeId: issuerScope, vertical: 'team-auth' });
    await host.admin.activateScope(staff, team, issuerScope);
    await host.admin.bindHostname(staff, { hostname: 'login.team.test', tenantId: team, scopeId: issuerScope, surface: 'app', region: null, canonical: true });
    await host.admin.setHostnameStatus(staff, 'login.team.test', 'active');
  });
  afterAll(async () => {
    await host.close();
    rmSync(dir, { recursive: true, force: true });
  });
  beforeEach(() => {
    calls = [];
    down = false;
  });

  /** An app of the team running a version that declares `scopes`, signing in at the team's issuer unless `signsIn` is false. */
  async function install(scopes: string[], signsIn = true): Promise<ScopeId> {
    const s = scopeId.parse(ulid());
    await host.provisionScope(staff, { tenantId: team, scopeId: s, vertical: 'crm' });
    await host.admin.activateScope(staff, team, s);
    runs.set(s, `v-${s}`);
    manifests.set(`v-${s}`, JSON.stringify(scopes.length ? { issuerScopes: scopes, registry: { issuerScopes: scopes } } : {}));
    if (signsIn) records.set(s, { issuer: 'https://login.team.test', clientId: `sign-in-of-${s}` });
    return s;
  }
  const move = (s: ScopeId, action: 'suspend' | 'unsuspend') => app.request(`/tenants/${team}/scopes/${s}/${action}`, { method: 'POST', headers: auth });
  const statusOf = async (s: ScopeId) => (await host.admin.getScopeRecord(staff, team, s))?.status;

  it('a suspend is not held up by an unreachable auth-server, and repeating it, or the unsuspend, finishes the client', async () => {
    const s = await install(['read:users']);

    down = true;
    const failed = await move(s, 'suspend');
    expect(failed.status).toBe(502);
    expect(await failed.json()).toMatchObject({ detail: expect.stringMatching(/is suspended, but its machine client may still get tokens/) });
    expect(await statusOf(s)).toBe('suspended');

    down = false;
    const again = await move(s, 'suspend');
    expect(again.status).toBe(200);
    expect(await again.json()).toMatchObject({ status: 'suspended' });
    expect(calls).toEqual([{ appScopeId: s, paused: true }]);

    down = true;
    expect((await move(s, 'unsuspend')).status).toBe(502);
    expect(await statusOf(s)).toBe('active');
    down = false;
    expect((await move(s, 'unsuspend')).status).toBe(200);
    expect(calls).toEqual([{ appScopeId: s, paused: true }, { appScopeId: s, paused: false }]);
  });

  it('an app that declares no issuer scopes, or signs in at no auth-server of its own, reaches no issuer and keeps the 409 on a repeat', async () => {
    const none = await install([]);
    expect((await move(none, 'suspend')).status).toBe(200);
    expect((await move(none, 'suspend')).status).toBe(409);

    const elsewhere = await install(['read:users'], false);
    expect((await move(elsewhere, 'suspend')).status).toBe(200);
    expect((await move(elsewhere, 'unsuspend')).status).toBe(200);
    expect(calls).toEqual([]);
  });
});

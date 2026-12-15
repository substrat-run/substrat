/**
 * #3466, owner decision 2026-12-08: a supervised scope's own reads of the control plane run in its
 * facet. A permission check in a scope whose permission source is still the control plane reads the
 * directory, as the object reads it over RPC, through the supervisor: the binding stays in the
 * supervisor, and every read is pinned to the scope's own tenant. In local workerd, through the
 * platform's own `CloudflareScopeHost`, against the platform's own directory class
 * (`DirectoryScopeDO` over `FacetDirectoryDO`, fixture/worker.ts).
 *
 * What it holds:
 *   - a check in the facet reads the directory, so a role held there and nowhere else allows, and a
 *     revoke there, which writes nothing in the scope, refuses the next call;
 *   - a live catch-up pass decides each socket by the same read;
 *   - every listed method naming its call's tenant reads the directory for it on a scope with no pin;
 *   - after an await, a call reaches the platform with its own handle, whatever call entered since;
 *   - the facet never holds the binding, and a read naming another tenant, or a directory method a
 *     check does not make, is refused at the supervisor.
 *
 * Every scope is fresh: storage carries across `it`s in this pool.
 */
import { env } from 'cloudflare:test';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { errorCodeOf, platformActorId, principalId, scopeId, tenantId, type ScopeId, type TenantId } from '@substrat-run/contracts';
import { ulid, webCryptoSecretBox } from '@substrat-run/kernel';
import { CloudflareScopeHost } from '../src/host.js';
import { OWNER_ROLE_KEY, READ, WRITE } from './fixture/module.js';
import { PLATFORM_MODULES, PLATFORM_ROLES, platformPermissions } from './fixture/platform-module.js';
import { DIRECTORY_APP, platformHost, type FixtureEnv } from './fixture/worker.js';

const e = env as unknown as FixtureEnv;
const staff = platformActorId.parse(ulid());
const member = principalId.parse(ulid());
const ROLE = 'directory-reader';

interface DirectoryStub {
  reach(): Promise<{ envKeys: string[]; ambientEnvKeys: string[]; switches: Record<string, unknown>; handle: boolean }>;
  directoryAsk(method: string, args: unknown[]): Promise<{ value: unknown; error: string | null }>;
  ownHandleAfterGate(): Promise<{ carried: boolean; own: boolean }>;
  gateArrived(): Promise<boolean>;
  gateRelease(lingerMs: number): Promise<boolean>;
}
const stub = (s: ScopeId) => e.DIRECTORY_SCOPE.get(e.DIRECTORY_SCOPE.idFromName(s)) as DurableObjectStub & DirectoryStub;
const directory = () =>
  e.FACET_DIRECTORY.get(e.FACET_DIRECTORY.idFromName('control-plane')) as unknown as {
    writeTenantTuple(tenantId: string, subject: string, relation: string, object: string, expiresAt: string | null): Promise<void>;
    revokeTenantTuple(tenantId: string, subject: string, relation: string, object: string, at: string): Promise<boolean>;
  };

const host = new CloudflareScopeHost({
  scope: e.DIRECTORY_SCOPE,
  controlPlane: e.FACET_DIRECTORY,
  permissions: platformPermissions,
  secretBox: webCryptoSecretBox('test-key', new Uint8Array(32).fill(7)),
});
for (const m of PLATFORM_MODULES) host.registerModule(m);
/** A CP-less host over the same scopes, for a scope provisioned with its receipt, so its tenant pins. */
const local = platformHost(e.DIRECTORY_SCOPE);

/** The member's role, held in the directory and nowhere else: written and revoked there directly. */
const holdRole = (t: TenantId) => directory().writeTenantTuple(t, `principal:${member}`, `role:${ROLE}`, `tenant:${t}`, null);
const dropRole = (t: TenantId) =>
  directory().revokeTenantTuple(t, `principal:${member}`, `role:${ROLE}`, `tenant:${t}`, new Date().toISOString());

/** A tenant and a scope provisioned through the directory, so its permission source is the control plane. */
async function directoryScope(): Promise<{ t: TenantId; s: ScopeId }> {
  const t = tenantId.parse(ulid());
  const s = scopeId.parse(ulid());
  await host.admin.createTenant(staff, { id: t, slug: `t-${t.toLowerCase()}`, name: 'Directory' });
  await host.admin.grantEntitlement(staff, t, 'facets');
  await host.admin.grantEntitlement(staff, t, 'bins');
  await host.provisionScope(staff, { tenantId: t, scopeId: s, vertical: DIRECTORY_APP });
  await host.admin.activateScope(staff, t, s);
  await host.admin.defineRole(staff, t, { key: ROLE, permissions: [READ, WRITE], source: 'vertical' });
  return { t, s };
}

/** The member's call: true when it ran, false when a check refused it. Anything else fails the test. */
const memberMay = async (t: TenantId, s: ScopeId, op: string, input: unknown): Promise<boolean> => {
  try {
    await (await host.getScope(member, t, s)).invoke(op, input);
    return true;
  } catch (err) {
    if (err instanceof Error && err.name === 'PermissionDenied') return false;
    throw err;
  }
};

async function until<T>(read: () => Promise<T> | T, done: (v: T) => boolean, ms = 3_000): Promise<T> {
  const deadline = Date.now() + ms;
  for (;;) {
    const v = await read();
    if (done(v) || Date.now() > deadline) return v;
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}

describe("a supervised scope's permission checks read the directory through its supervisor (#3466)", () => {
  const open: WebSocket[] = [];
  afterAll(async () => {
    for (const ws of open.splice(0)) {
      try {
        ws.close(1000, 'test over');
      } catch {
        // Already closed.
      }
    }
    await host.close();
    await local.close();
  });

  let scope: { t: TenantId; s: ScopeId };
  beforeAll(async () => {
    scope = await directoryScope();
  });

  it('allows on a role held only in the directory, and refuses again once it is revoked there', async () => {
    const { t, s } = scope;
    expect(await memberMay(t, s, 'facets/count', {})).toBe(false);
    await holdRole(t);
    expect(await memberMay(t, s, 'facets/count', {})).toBe(true);
    // The revoke writes nothing in the scope: only a read of the directory can see it.
    expect(await dropRole(t)).toBe(true);
    expect(await memberMay(t, s, 'facets/count', {})).toBe(false);

    // The facet held the switch and a handle for the call, never the binding.
    const reach = await stub(s).reach();
    expect(reach.switches.directory).toBe(true);
    expect(reach.handle).toBe(true);
    expect(reach.envKeys).not.toContain('CONTROL_PLANE');
    expect(reach.ambientEnvKeys).toEqual([]);
  });

  it('decides a live catch-up pass by the same read', async () => {
    const { t, s } = scope;
    await holdRole(t);
    try {
      const response = await host.liveReads.subscribe({
        tenantId: t,
        scopeId: s,
        principal: member,
        request: new Request('https://app.test/live', { headers: { upgrade: 'websocket', connection: 'Upgrade' } }),
      });
      expect(response.status).toBe(101);
      const ws = response.webSocket!;
      open.push(ws);
      const frames: string[] = [];
      ws.accept();
      ws.addEventListener('message', (event) => {
        const data = String((event as MessageEvent).data);
        if (data !== 'pong') frames.push(data);
      });
      expect(await memberMay(t, s, 'facets/touch', { noteId: 'watched' })).toBe(true);
      // The pass checks the socket's read of the note against the directory, where alone the role is.
      expect((await until(() => frames.length, (n) => n > 0)) > 0).toBe(true);
      expect(frames[0]).toContain('watched');
    } finally {
      await dropRole(t);
    }
  });

  it("answers the host's role doors on a scope with no pin, for the tenant the host names", async () => {
    // A directory-provisioned scope holds no pin; each listed method names its call's tenant.
    const { t, s } = await directoryScope();
    await holdRole(t);
    expect(await host.canAssign(t, s, member, ROLE)).toMatchObject({ covered: true });
    expect(await host.assignScopeRoleBounded(t, s, member, principalId.parse(ulid()), ROLE)).toMatchObject({ covered: true });
    // `principalHoldings` takes its tenant second: listing what the member holds walks the directory.
    expect(await (await host.getScope(member, t, s)).heldPermissions!()).toEqual(expect.arrayContaining([READ, WRITE]));
    // #4361: so does a batched read, each check in it a read of the directory inside its one transaction.
    const reads = [{ id: 'a', operation: 'facets/count', input: {} }, { id: 'b', operation: 'facets/count', input: {} }];
    const ask = async () => (await host.getScope(member, t, s)).readTogether!(reads);
    const held = await ask();
    expect(held.map((x) => 'result' in x)).toEqual([true, true]);
    await dropRole(t);
    expect((await ask()).map((x) => 'error' in x && errorCodeOf(x.error))).toEqual(['permission_denied', 'permission_denied']);
  });

  it('reaches the platform with its own call after an await, while a later call is still inside', async () => {
    const s = scopeId.parse(ulid());
    // The first call waits in the facet; a second (as an alarm would) enters, opens the gate and stays
    // inside while the first reaches for the platform again.
    const first = stub(s).ownHandleAfterGate();
    expect(await until(() => stub(s).gateArrived(), (v) => v)).toBe(true);
    expect(await stub(s).gateRelease(300)).toBe(true);
    expect(await first).toEqual({ carried: true, own: true });
  });

  it("refuses a read of another tenant's directory, or a method no check makes, at the supervisor", async () => {
    // Unpinned (a directory-provisioned scope holds no receipt until it is projected), a call that
    // names no tenant reads nothing, not even this scope's own.
    expect((await stub(scope.s).directoryAsk('getRole', [scope.t, ROLE])).error).toMatch(/no tenant is pinned/);

    // Pinned (provisioned with its receipt, then its tenant's first call), the scope's own tenant
    // alone. The handle is the call's: the runtime disposes it when the call returns.
    const t = tenantId.parse(ulid());
    const s = scopeId.parse(ulid());
    const owner = principalId.parse(ulid());
    await local.provisionScopeLocal({ tenantId: t, scopeId: s, owner, roles: PLATFORM_ROLES, ownerRoleKey: OWNER_ROLE_KEY });
    await (await local.getScope(owner, t, s)).invoke('facets/touch', { noteId: 'pin' });
    const other = tenantId.parse(ulid());
    const ask = (method: string, args: unknown[]) => stub(s).directoryAsk(method, args);
    expect(await ask('listEntitlements', [t])).toEqual({ value: [], error: null });
    expect((await ask('tenantTuples', [other, `principal:${member}`, 'role:'])).error).toMatch(/names another tenant/);
    expect((await ask('getRole', [other, ROLE])).error).toMatch(/names another tenant/);
    expect((await ask('listEntitlements', [other])).error).toMatch(/names another tenant/);
    expect((await ask('writeTenantTuple', [t, `principal:${member}`, `role:${ROLE}`, `tenant:${t}`, null])).error).toMatch(
      /is not a scope's/,
    );
  });
});

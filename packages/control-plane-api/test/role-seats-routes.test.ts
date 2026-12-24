import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { SqliteScopeHost } from '@substrat-run/adapter-sqlite';
import { ulid } from '@substrat-run/kernel';
import { platformActorId, principalId, scopeId, tenantId } from '@substrat-run/contracts';
import {
  ControlPlaneError,
  createControlPlaneApi,
  tenantTokenAuth,
  DEV_ACTOR_HEADER,
  SERVICE_TOKEN_HEADER,
  UNSAFE_devPlatformActorAuth,
  type VerticalClient,
} from '../src/index.js';

/**
 * #3721: staff read who holds which role in an app's scope, and take back ONE named seat, in the
 * deployment that holds the scope. The plane decides who may ask (staff and the platform service
 * token, never a tenant credential), which scope (K-3) and audits the take-back; what the seat is
 * and whether it may go is the app's answer, tested against vertical-host in `role-seats.test.ts`.
 */
describe('/tenants/:t/scopes/:s/role-seats — staff read and take back one seat', () => {
  const SECRET = 'test-tenant-token-secret';
  const serviceActor = platformActorId.parse('01JZ00000000000000000000SV');
  const staff = platformActorId.parse(ulid());
  const staffHeaders = { [DEV_ACTOR_HEADER]: staff, 'content-type': 'application/json' };
  const tA = tenantId.parse(ulid());
  const tB = tenantId.parse(ulid());
  const sA = scopeId.parse(ulid());
  const sB = scopeId.parse(ulid());
  const ann = principalId.parse(ulid());
  const hostPrincipal = principalId.parse(ulid());
  let dir: string;
  let host: SqliteScopeHost;
  let app: ReturnType<typeof createControlPlaneApi>;
  const asked: { verb: string; input: unknown }[] = [];
  let refuseNext: ControlPlaneError | null = null;
  const SEATS = {
    seats: [
      { principal: ann, roleKey: 'admin', holder: 'person', owner: true },
      { principal: hostPrincipal, roleKey: 'listener', holder: 'unrecorded', owner: false },
    ],
  };

  const fakeVertical = {
    listRoleSeats: async (tenant: string, scope: string) => {
      asked.push({ verb: 'list', input: { tenant, scope } });
      return SEATS;
    },
    takeBackRoleSeat: async (input: { principal: string; roleKey: string }) => {
      asked.push({ verb: 'take-back', input });
      if (refuseNext) {
        const e = refuseNext;
        refuseNext = null;
        throw e;
      }
      return { principal: input.principal, roleKey: input.roleKey, remaining: [] };
    },
  } as unknown as VerticalClient;

  const mint = async (t: string, principal?: string): Promise<Record<string, string>> => {
    const res = await app.request('/tenant-tokens', {
      method: 'POST', headers: staffHeaders, body: JSON.stringify(principal ? { tenantId: t, principal } : { tenantId: t }),
    });
    expect(res.status).toBe(201);
    const { token } = (await res.json()) as { token: string };
    return { [SERVICE_TOKEN_HEADER]: token, 'content-type': 'application/json' };
  };
  const takeBack = (t: string, s: string, headers: Record<string, string>, body: unknown = { principal: hostPrincipal, roleKey: 'listener' }) =>
    app.request(`/tenants/${t}/scopes/${s}/role-seats/take-back`, { method: 'POST', headers, body: JSON.stringify(body) });
  const takeBackRows = async () =>
    (await host.admin.auditLog(staff, { tenantId: tA }))
      .filter((r) => r.action === 'manageScopeMember')
      .map((r) => r.after as Record<string, unknown>)
      .filter((a) => a.change === 'take-back');

  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), 'cp-role-seats-'));
    host = new SqliteScopeHost({ dir });
    app = createControlPlaneApi({
      host,
      authenticate: UNSAFE_devPlatformActorAuth(),
      authenticateTenantService: tenantTokenAuth(SECRET, serviceActor),
      tenantTokenSecret: SECRET,
      verticals: { 'demo-vert': fakeVertical },
    });
    for (const [t, s, slug] of [[tA, sA, 'acme'], [tB, sB, 'rival']] as const) {
      await host.admin.createTenant(staff, { id: t, slug, name: slug });
      await host.provisionScope(staff, { tenantId: t, scopeId: s, vertical: 'demo-vert' });
      await host.admin.activateScope(staff, t, s);
    }
  });

  afterAll(async () => {
    await host.close();
    rmSync(dir, { recursive: true, force: true });
  });

  it('staff read the seats, take back the one named, and the take-back is audited intent then applied', async () => {
    asked.length = 0;
    const read = await app.request(`/tenants/${tA}/scopes/${sA}/role-seats`, { headers: staffHeaders });
    expect(read.status).toBe(200);
    expect(await read.json()).toEqual(SEATS);
    const res = await takeBack(tA, sA, staffHeaders);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ principal: hostPrincipal, roleKey: 'listener', remaining: [], operationId: expect.any(String) });
    expect(asked).toEqual([
      { verb: 'list', input: { tenant: tA, scope: sA } },
      { verb: 'take-back', input: { tenantId: tA, scopeId: sA, principal: hostPrincipal, roleKey: 'listener' } },
    ]);
    const rows = await takeBackRows();
    expect(rows.map((r) => r.phase).sort()).toEqual(['applied', 'intent']);
    for (const r of rows) expect(r).toMatchObject({ principal: hostPrincipal, roleKey: 'listener' });
    expect(rows.every((r) => r.caller === undefined)).toBe(true);
    expect(rows.find((r) => r.phase === 'applied')).toMatchObject({ revoked: ['listener'] });
  });

  it("relays the app's refusal and audits it refused", async () => {
    refuseNext = new ControlPlaneError(409, "owner's last seat");
    const before = (await takeBackRows()).length;
    const res = await takeBack(tA, sA, staffHeaders, { principal: ann, roleKey: 'admin' });
    expect(res.status).toBe(409);
    const rows = (await takeBackRows()).slice(before);
    expect(rows.map((r) => r.phase).sort()).toEqual(['intent', 'refused']);
  });

  it("carries the caller's systemHeld word to the app and onto both audit rows", async () => {
    asked.length = 0;
    const before = (await takeBackRows()).length;
    const res = await takeBack(tA, sA, staffHeaders, { principal: hostPrincipal, roleKey: 'encoder', systemHeld: true });
    expect(res.status).toBe(200);
    expect(asked).toEqual([
      { verb: 'take-back', input: { tenantId: tA, scopeId: sA, principal: hostPrincipal, roleKey: 'encoder', systemHeld: true } },
    ]);
    const rows = (await takeBackRows()).slice(before);
    expect(rows.map((r) => [r.phase, r.systemHeld]).sort()).toEqual([['applied', true], ['intent', true]]);
  });

  it('an app from before the route (its 404, read as 501) is audited failed, not refused', async () => {
    refuseNext = new ControlPlaneError(501, 'the app serving scope predates the seat take-back (#3721) — push the app again');
    const before = (await takeBackRows()).length;
    expect((await takeBack(tA, sA, staffHeaders)).status).toBe(501);
    expect((await takeBackRows()).slice(before).map((r) => r.phase).sort()).toEqual(['failed', 'intent']);
  });

  it('refuses a tenant credential, even one naming a person, and asks the app nothing', async () => {
    asked.length = 0;
    for (const headers of [await mint(tA), await mint(tA, ann)]) {
      expect((await app.request(`/tenants/${tA}/scopes/${sA}/role-seats`, { headers })).status).toBe(403);
      expect((await takeBack(tA, sA, headers)).status).toBe(403);
    }
    expect(asked).toEqual([]);
  });

  it("answers another tenant's scope as absent, and asks the app nothing", async () => {
    asked.length = 0;
    expect((await app.request(`/tenants/${tA}/scopes/${sB}/role-seats`, { headers: staffHeaders })).status).toBe(404);
    expect((await takeBack(tA, sB, staffHeaders)).status).toBe(404);
    expect(asked).toEqual([]);
  });

  it('takes no list: a body naming more than one seat is refused', async () => {
    asked.length = 0;
    const res = await takeBack(tA, sA, staffHeaders, { seats: [{ principal: hostPrincipal, roleKey: 'listener' }] });
    expect(res.status).toBe(400);
    expect(asked).toEqual([]);
  });
});

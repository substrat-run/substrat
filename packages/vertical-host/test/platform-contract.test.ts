/**
 * D-94: `/internal/platform-contract`, the far end of a contract the platform calls, against a REAL
 * `SqliteScopeHost` behind the platform-secret gate every `/internal` verb shares. Only the platform
 * reaches it; it answers only a contract the platform calls, run as the module that offers it; a
 * deployment that does not offer what was asked refuses with nothing run; one built before the door
 * answers 501, which the control plane reports as "redeploy".
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Hono } from 'hono';
import { platformActorId, scopeId, tenantId, PLATFORM_SECRET_HEADER, STUDIO_BUILDER_CONTRACT } from '@substrat-run/contracts';
import { ulid } from '@substrat-run/kernel';
import { SqliteScopeHost } from '@substrat-run/adapter-sqlite';
import { platformContractMod } from '@substrat-run/contract-tests';
import { mountPlatformSurface, type VerticalScopeHost } from '../src/index.js';

type Env = { PLATFORM_SECRET: string };
const SECRET = 'sekret';
const platform = { [PLATFORM_SECRET_HEADER]: SECRET };

describe('/internal/platform-contract — a contract the platform calls (D-94)', () => {
  const dir = mkdtempSync(join(tmpdir(), 'substrat-platform-contract-http-'));
  const sqlite = new SqliteScopeHost({ dir });
  const staff = platformActorId.parse(ulid());
  const t = tenantId.parse(ulid());
  const s = scopeId.parse(ulid());

  const appOver = (host: VerticalScopeHost) => {
    const app = new Hono<{ Bindings: Env }>();
    mountPlatformSurface<Env>(app, { platformSecret: (env) => env.PLATFORM_SECRET, hostFor: () => host, roles: [], ownerRoleKey: 'admin' });
    return (body: unknown, headers: Record<string, string> = platform) =>
      app.request(
        '/internal/platform-contract',
        { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body) },
        { PLATFORM_SECRET: SECRET },
      );
  };
  const ask = appOver(sqlite as unknown as VerticalScopeHost);
  const question = (over: Record<string, unknown> = {}) => ({
    tenantId: t,
    scopeId: s,
    contract: STUDIO_BUILDER_CONTRACT,
    member: 'mayBuild',
    operation: 'pc/may-build',
    input: { sub: 'builder' },
    ...over,
  });

  beforeAll(async () => {
    sqlite.registerModule(platformContractMod);
    await sqlite.admin.createTenant(staff, { id: t, slug: `pc-http-${t.slice(-8).toLowerCase()}`, name: 'Platform contract HTTP' });
    await sqlite.admin.grantEntitlement(staff, t, 'platform-contract');
    await sqlite.provisionScope(staff, { tenantId: t, scopeId: s });
    await sqlite.admin.activateScope(staff, t, s);
  });

  afterAll(async () => {
    await sqlite.close();
    rmSync(dir, { recursive: true, force: true });
  });

  it('answers the platform with the offering module’s output', async () => {
    const res = await ask(question());
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ result: { allowed: true } });
  });

  it.each([
    ['without the platform secret', question(), {}, 403],
    ['a contract the platform does not call', question({ contract: '@acme/platform-contract.notes@1', operation: 'pc/notes' }), platform, 403],
    ['an operation the offer does not name', question({ operation: 'pc/notes' }), platform, 409],
    ['a body naming a principal', question({ principal: 'someone' }), platform, 400],
  ])('refuses %s, running nothing', async (_name, body, headers, status) => {
    expect((await ask(body, headers)).status).toBe(status);
  });

  it('answers 501 from a deployment built before the door', async () => {
    expect((await appOver({} as VerticalScopeHost)(question())).status).toBe(501);
  });
});

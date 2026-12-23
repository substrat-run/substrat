import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { SqliteScopeHost } from '@substrat-run/adapter-sqlite';
import { platformActorId, principalId, scopeId, tenantId } from '@substrat-run/contracts';
import { ulid } from '@substrat-run/kernel';
import { MODULES, provisionDashboard } from '../src/index.js';

/**
 * #4708: the act behind each of these doors is made at the control plane with the member's own
 * credential, which carries no staff stamp. So a staff session (K-42) stops at the door: past it,
 * the admin log would name the member for what the staff member did.
 */
describe('a staff session at the doors in front of the control plane', () => {
  let dir: string;
  let host: SqliteScopeHost;
  const staff = platformActorId.parse(ulid());
  const tenant = tenantId.parse(ulid());
  const scope = scopeId.parse(ulid());
  const owner = principalId.parse(ulid());

  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), 'substrat-staff-doors-'));
    host = new SqliteScopeHost({ dir });
    for (const m of MODULES) host.registerModule(m);
    await provisionDashboard(host, { tenantId: tenant, scopeId: scope, owner, slug: 'acme', name: 'Acme' });
  });
  afterAll(async () => {
    await host.close();
    rmSync(dir, { recursive: true, force: true });
  });

  const under = async (mode: 'read-only' | 'write') => {
    const session = await host.admin.beginImpersonation(staff, {
      tenantId: tenant, scopeId: scope, principal: owner, reason: 'looking into a support case', mode,
    });
    return host.getImpersonatedScope(session.id, tenant, scope);
  };

  it.each([
    'dashboard/authorize-restore',
    'dashboard/authorize-subject-access',
    'dashboard/authorize-dead-letters',
    'dashboard/authorize-rewind',
    'dashboard/authorize-scope-change',
  ])('%s refuses a read-only and a write session, and admits the member', async (door) => {
    for (const mode of ['read-only', 'write'] as const) {
      await expect((await under(mode)).invoke(door, {}), mode).rejects.toMatchObject({
        code: 'forbidden',
        message: expect.stringContaining(`${door} must be performed by the person themselves`),
      });
    }
    await expect((await host.getScope(owner, tenant, scope)).invoke(door, {})).resolves.toEqual({ ok: true });
  });
});

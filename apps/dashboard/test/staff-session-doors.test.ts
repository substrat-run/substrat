import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { SqliteScopeHost } from '@substrat-run/adapter-sqlite';
import { platformActorId, principalId, scopeId, tenantId } from '@substrat-run/contracts';
import { ulid } from '@substrat-run/kernel';
import { MODULES, provisionDashboard } from '../src/index.js';
import { dashboardOperations } from '../src/module.js';

/**
 * The doors a staff session still passes, each with why. A new door is refused to a session or is
 * named here.
 */
const ADMITTED: Record<string, string> = {
  'dashboard/authorize-support-trace-read':
    'the control plane refuses staff on the route behind it, so they have no way of their own to the same read (#5015)',
};

/** The operations that record a row on an app's trail before the control-plane call. */
const RECORDS = { appScopeId: ulid(), detail: 'a detail' };

/**
 * #4708, #5015: the act behind each of these doors is made at the control plane with the member's own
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

  it.each<[string, object]>([
    ['dashboard/authorize-restore', {}],
    ['dashboard/authorize-subject-access', {}],
    ['dashboard/authorize-dead-letters', {}],
    ['dashboard/authorize-rewind', {}],
    ['dashboard/authorize-scope-change', {}],
    ['dashboard/authorize-support-grants', {}],
    ['dashboard/authorize-publish', {}],
    ['dashboard/authorize-egress-policy', {}],
    ['dashboard/authorize-findings-change', {}],
    ['dashboard/authorize-findings-read', {}],
    ['dashboard/authorize-event-lake-read', {}],
    ['dashboard/snapshot-app', RECORDS],
    ['dashboard/delete-app-snapshot', RECORDS],
    ['dashboard/export-app-data', RECORDS],
    ['dashboard/bind-app-hostname', RECORDS],
    ['dashboard/unbind-app-hostname', RECORDS],
  ])('%s refuses a read-only and a write session, and admits the member', async (door, input) => {
    for (const mode of ['read-only', 'write'] as const) {
      await expect((await under(mode)).invoke(door, input), mode).rejects.toMatchObject({
        code: 'forbidden',
        message: expect.stringContaining(`${door} must be performed by the person themselves`),
      });
    }
    await expect((await host.getScope(owner, tenant, scope)).invoke(door, input)).resolves.toEqual({ ok: true });
  });

  it('every authorize-* door refuses a session, or is named above with why it does not', () => {
    const admitting = Object.entries(dashboardOperations)
      .filter(([name, op]) => name.startsWith('dashboard/authorize-') && !('impersonation' in op && op.impersonation === 'refused'))
      .map(([name]) => name);
    expect(admitting).toEqual(Object.keys(ADMITTED));
  });
});

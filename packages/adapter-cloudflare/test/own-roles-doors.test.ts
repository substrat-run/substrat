/**
 * K-82: the scope-role doors a host with no directory has (`assignScopeRole`, `revokeScopeRole`),
 * at a scope whose roles are its own. They are this adapter's alone, so `scopeMembershipContractSuite`
 * cannot reach them: each write is recorded on the person's `membership` entity in the same task,
 * and a take that found nothing held is recorded too, since it raises the fence.
 */
import { env } from 'cloudflare:test';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { MEMBERSHIP_ROLES_CHANGED, permissionKey, principalId, scopeId, tenantId } from '@substrat-run/contracts';
import { ulid } from '@substrat-run/kernel';
import { CloudflareScopeHost } from './test-host.js';

const READ = permissionKey.parse('perm:read');

describe('the directory-less role doors at a scope whose roles are its own (K-82)', () => {
  const t = tenantId.parse(ulid());
  const s = scopeId.parse(ulid());
  const owner = principalId.parse(ulid());
  let host: CloudflareScopeHost;

  beforeAll(async () => {
    host = new CloudflareScopeHost({ scope: env.OWN_ROLES_SCOPE });
    await host.provisionScopeLocal({
      tenantId: t,
      scopeId: s,
      owner,
      roles: [{ key: 'reader', permissions: [READ], source: 'vertical' }],
      ownerRoleKey: 'reader',
    });
  });

  afterAll(async () => host.close());

  it('records the give and each take, the one that took nothing included', async () => {
    const dan = principalId.parse(ulid());
    await host.assignScopeRole(s, dan, 'reader');
    expect(await host.revokeScopeRole(s, dan, 'reader')).toBe(true);
    expect(await host.revokeScopeRole(s, dan, 'reader')).toBe(false);

    const page = await host.entityHistoryLocal(s, { entityType: 'membership', entityId: dan });
    expect(page.entries.filter((e) => e.type === MEMBERSHIP_ROLES_CHANGED).map((e) => e.payload)).toEqual([
      { principal: dan, door: 'assignScopeRole', granted: ['reader'], revoked: [], take: false },
      { principal: dan, door: 'revokeScopeRole', granted: [], revoked: ['reader'], take: true },
      { principal: dan, door: 'revokeScopeRole', granted: [], revoked: [], take: true },
    ]);
  });
});

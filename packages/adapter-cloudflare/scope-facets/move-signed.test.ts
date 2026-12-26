/**
 * A scope moved into a facet and back while its supervisor holds the control plane's calls to their
 * signature (`SUBSTRAT_SUPERVISOR_SIGNED_PLATFORM` on, `SignedMoveScopeDO`). The move's own calls to the
 * scope class go by the plain scope method names, and the older transfer routes' calls by names of
 * their own (`PLATFORM_SIGNED_SCOPE_CALLS`), so holding those routes leaves the move and its rollback
 * as they were.
 */
import { env } from 'cloudflare:test';
import { describe, expect, it } from 'vitest';
import { principalId, scopeId, tenantId } from '@substrat-run/contracts';
import { ulid } from '@substrat-run/kernel';
import { CloudflareScopeHost } from '../src/host.js';
import { MODULES, OWNER_ROLE_KEY, ROLES, permissions } from './fixture/module.js';
import type { SignedRelayEnv } from './fixture/worker.js';

const e = env as unknown as SignedRelayEnv;
const owner = principalId.parse(ulid());
const routed = (() => {
  const h = new CloudflareScopeHost({ scope: e.SIGNED_MOVE_OBJECT_SCOPE, supervisedScope: e.SIGNED_MOVE_SCOPE, permissions });
  for (const m of MODULES) h.registerModule(m);
  return h;
})();

describe('a move and a rollback with the signed relay on', () => {
  it('moves a scope into the facet and back, paged, keeping every write', async () => {
    const t = tenantId.parse(ulid());
    const s = scopeId.parse(ulid());
    await routed.provisionScopeLocal({ tenantId: t, scopeId: s, owner, roles: ROLES, ownerRoleKey: OWNER_ROLE_KEY });
    const touch = async (noteId: string) => (await routed.getScope(owner, t, s)).invoke('facets/touch', { noteId });
    const count = async () => (await routed.getScope(owner, t, s)).invoke('facets/count', {});
    await touch('a');
    await touch('b');

    expect(await routed.moveScopeIntoFacetLocal(s, { maxBytes: 512 })).toMatchObject({ class: 'supervised' });
    expect(await routed.scopeClassLocal(s)).toBe('supervised');
    await touch('c');
    expect(await count()).toBe(3);

    expect(await routed.rollbackScopeFromFacetLocal(s)).toMatchObject({ class: 'object' });
    expect(await routed.scopeClassLocal(s)).toBe('object');
    expect(await count()).toBe(3);
  });
});

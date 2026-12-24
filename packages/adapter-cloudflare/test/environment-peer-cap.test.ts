import { env } from 'cloudflare:test';
import { beforeAll, describe, expect, it } from 'vitest';
import { errorCodeOf, permissionKey, principalId, scopeId, tenantId, type VerticalCaller } from '@substrat-run/contracts';
import { ulid } from '@substrat-run/kernel';
import { PEER_CALLER, PEER_LISTENER, peerMod } from '@substrat-run/contract-tests';
import { CloudflareScopeHost } from './test-host.js';
import { warmControlPlane } from './do-warmup.js';

/**
 * D-83 on the hosted shape: a named environment's scope is seated with its declared peers capped at
 * what the app's install holds (`peerCap`), on real DO SQLite. The cap is stored in the scope and
 * bounds the checker and the door from then on, so the next seat takes back a key the install lost
 * and gives back one it regained; a peer the cap leaves out is no peer of the scope.
 */
describe("an environment's peers are seated no further than its cap (D-83)", () => {
  beforeAll(() => warmControlPlane(env.CONTROL_PLANE));

  const t = tenantId.parse(ulid());
  const s = scopeId.parse(ulid());
  // `peerMod` declares the board room with `peer:read` + `peer:write`, and a listener with `peer:read`.
  const board: VerticalCaller = { vertical: PEER_CALLER, scope: scopeId.parse(ulid()) };
  const hostFor = () => {
    const host = new CloudflareScopeHost({ scope: env.SCOPE });
    host.registerModule(peerMod);
    return host;
  };
  const seat = (peerCap: Record<string, string[]>) => hostFor().seatScopeLocal({ tenantId: t, scopeId: s, peerCap });
  const calls = (operation: string, input?: unknown) =>
    hostFor().verticalInvokeLocal(board, t, s, operation, input).then(() => 'admitted', (e: unknown) => errorCodeOf(e));

  it('seats only the capped keys, takes one back on the next seat, and gives it back on the one after', async () => {
    expect(hostFor().appliesPeerCap).toBe(true);
    // Provisioned as any scope is, which seats every declared peer uncapped: the cap bounds those too.
    const READ = permissionKey.parse('peer:read');
    await hostFor().provisionScopeLocal({
      tenantId: t, scopeId: s, owner: principalId.parse(ulid()),
      roles: [{ key: 'office-admin', permissions: [READ], source: 'vertical' }], ownerRoleKey: 'office-admin',
    });
    expect(await calls('peer/note', { id: ulid(), body: 'x' })).toBe('admitted');
    expect(await seat({ [PEER_CALLER]: ['peer:read'] })).toMatchObject({ peerCapped: true });
    expect(await calls('peer/list')).toBe('admitted');
    // Declared, and not held by the install: the environment holds it no more than the install does.
    expect(await calls('peer/note', { id: ulid(), body: 'x' })).toBe('permission_denied');
    // A declared peer the cap leaves out holds nothing.
    expect(await hostFor().peerCovers(t, s, PEER_LISTENER, [READ])).toEqual([{ permission: 'peer:read', held: false }]);

    // The install lost the peer (or switched it off): the next seat takes back what was seated.
    await seat({});
    expect(await calls('peer/list')).not.toBe('admitted');

    // And regained it, with the second key too: the seat after gives both.
    await seat({ [PEER_CALLER]: ['peer:read', 'peer:write'] });
    expect(await calls('peer/list')).toBe('admitted');
    expect(await calls('peer/note', { id: ulid(), body: 'x' })).toBe('admitted');
  });
});

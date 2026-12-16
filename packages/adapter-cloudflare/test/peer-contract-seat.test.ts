import { env } from 'cloudflare:test';
import { beforeAll, describe, expect, it } from 'vitest';
import { errorCodeOf, permissionKey, principalId, scopeId, tenantId, type VerticalCaller } from '@substrat-run/contracts';
import { ulid } from '@substrat-run/kernel';
import { PEER_CALLER, PEER_OFFERED_CONTRACT, peerMod } from '@substrat-run/contract-tests';
import { CloudflareScopeHost } from './test-host.js';
import { warmControlPlane } from './do-warmup.js';

/**
 * App contracts step 5b on the hosted shape: a CP-less deployment handed the directory's contract
 * bindings to a scope by the platform's provision and ownerless reconcile, on real DO SQLite. The
 * list is the record: a listed install is bound and holds the offer's keys, and a list that no
 * longer names it takes its marker back.
 */
describe('the contract bindings a reconcile delivers (app contracts step 5b)', () => {
  beforeAll(() => warmControlPlane(env.CONTROL_PLANE));

  const CONTRACT = PEER_OFFERED_CONTRACT;
  const READ = permissionKey.parse('peer:read');
  const t = tenantId.parse(ulid());
  const s = scopeId.parse(ulid());
  const owner = principalId.parse(ulid());
  const notes: VerticalCaller = { vertical: 'acme/notes', scope: scopeId.parse(ulid()) };
  // `peerMod` offers the contract; `acme/notes` is no peer it declares, so only a binding admits it.
  const hostFor = () => {
    const host = new CloudflareScopeHost({ scope: env.SCOPE });
    host.registerModule(peerMod);
    return host;
  };
  const provision = (extra: Record<string, unknown> = {}) =>
    hostFor().provisionScopeLocal({
      tenantId: t,
      scopeId: s,
      owner,
      roles: [{ key: 'office-admin', permissions: [READ], source: 'vertical' }],
      ownerRoleKey: 'office-admin',
      ...extra,
    });
  const lists = (caller: VerticalCaller) =>
    hostFor().verticalInvokeLocal(caller, t, s, 'peer/list').then(() => 'admitted', (e: unknown) => errorCodeOf(e));

  it('binds a listed install to the offer alone, and a list without it unbinds it', async () => {
    expect(await provision()).not.toHaveProperty('contractBindings');
    expect(await lists(notes)).toBe('forbidden');

    const bound = await provision({ contractBindings: [{ callerScopeId: notes.scope, vertical: notes.vertical, contracts: [CONTRACT] }] });
    expect(bound).toMatchObject({ contractBindings: { bound: 1, unbound: 0 } });
    expect(await lists(notes)).toBe('admitted');
    expect(await lists({ vertical: notes.vertical, scope: scopeId.parse(ulid()) })).toBe('forbidden');
    await expect(hostFor().verticalInvokeLocal(notes, t, s, 'peer/note', { body: 'x' })).rejects.toThrow();

    // The ownerless reconcile carries the list too; an empty one is what takes the marker back.
    expect(await hostFor().seatScopeLocal({ tenantId: t, scopeId: s, contractBindings: [] })).toMatchObject({
      contractBindings: { bound: 0, unbound: 1 },
    });
    expect(await lists(notes)).toBe('forbidden');
    expect(await hostFor().peerCovers(t, s, notes.vertical, [READ])).toEqual([{ permission: READ, held: false }]);
  });

  // D-89 (row 14): a key delegated through a contract counts for a person's call only from an install bound for it.
  it("counts a key delegated through a contract only for a call from an install bound for it", async () => {
    const board: VerticalCaller = { vertical: PEER_CALLER, scope: scopeId.parse(ulid()) };
    // The board room is a declared peer, so its call is admitted whatever is bound: only the ceiling moves.
    const asPerson = (via: VerticalCaller, idempotencyKey?: string) =>
      hostFor()
        .getScope(owner, t, s, { delegation: { actor: 'client-board', scope: [], via, bound: [{ contract: CONTRACT, keys: [READ] }] } })
        .then((stub) => stub.invoke('peer/list', undefined, idempotencyKey ? { idempotencyKey } : {}))
        .then(() => 'admitted', (e: unknown) => errorCodeOf(e));
    await provision({ contractBindings: [] });
    expect(await asPerson(board)).toBe('permission_denied');
    await provision({ contractBindings: [{ callerScopeId: board.scope, vertical: board.vertical, contracts: [CONTRACT] }] });
    expect(await asPerson(board)).toBe('admitted');
    expect(await asPerson({ vertical: PEER_CALLER, scope: scopeId.parse(ulid()) })).toBe('permission_denied');
    expect(await asPerson(board, 'key-1')).toBe('admitted');
    await provision({ contractBindings: [] });
    // A replay runs no check, so the answer recorded while the binding held is out of reach once it ends.
    expect(await asPerson(board, 'key-1')).toBe('permission_denied');
  });
});

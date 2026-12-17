import { env, runInDurableObject } from 'cloudflare:test';
import { beforeAll, describe, expect, it } from 'vitest';
import { errorCodeOf, permissionKey, principalId, scopeId, tenantId, type VerticalCaller } from '@substrat-run/contracts';
import { boundMarker, ulid } from '@substrat-run/kernel';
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

  // D-89, option A: `peer/off-list` declares `reached` personal. A bound use without personal data
  // gets the answer without it, on its own call and a person's through it; the binding that names the use's personal data gets it whole.
  it('answers a bound use without the offer\'s personal fields, unless its binding takes personal data', async () => {
    const offList = async () => {
      const forOwner = await hostFor().getScope(owner, t, s, { delegation: { actor: 'client-notes', scope: [READ], via: notes } });
      const [together] = await forOwner.readTogether!([{ id: 'r', operation: 'peer/off-list' }]);
      return [
        await hostFor().verticalInvokeLocal(notes, t, s, 'peer/off-list'),
        await forOwner.invoke('peer/off-list'),
        together && 'result' in together ? together.result : together,
      ];
    };
    const binding = { callerScopeId: notes.scope, vertical: notes.vertical, contracts: [CONTRACT] };
    await provision({ contractBindings: [binding] });
    expect(await offList()).toEqual([{}, {}, {}]);
    await provision({ contractBindings: [{ ...binding, personal: [CONTRACT] }] });
    expect(await offList()).toEqual([{ reached: true }, { reached: true }, { reached: true }]);
    await provision({ contractBindings: [] });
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

  // #4631: an install bound while a `peers` entry folded its pinned name to the bare slug keeps that
  // name once a version drops the entry. `peerMod` names neither spelling: the entry is the dropped one.
  it('admits an install under the name its markers carry, its switch still holds, and a reconcile keeps the name', async () => {
    const pinned: VerticalCaller = { vertical: 'acme/notes', scope: scopeId.parse(ulid()) };
    await provision({ contractBindings: [] });
    expect(await lists(pinned)).toBe('forbidden');
    const marker = boundMarker({ vertical: 'notes', contract: CONTRACT, callerScopeId: pinned.scope });
    const write = (rows: [string, string, string, string | null][]) =>
      runInDurableObject(env.SCOPE.get(env.SCOPE.idFromName(s)), (_instance, state) => {
        for (const [subject, relation, object, revoked] of rows) {
          state.storage.sql.exec(
            'INSERT OR REPLACE INTO _substrat_tuples (subject, relation, object, expires_at, revoked_at) VALUES (?, ?, ?, NULL, ?)',
            subject, relation, object, revoked,
          );
        }
      });
    // What the earlier version's binding wrote: the marker and the seated key under the bare slug.
    await write([[marker.subject, marker.relation, marker.object, null], [marker.subject, `granted:${READ}`, `scope:${s}`, null]]);
    expect(await lists(pinned)).toBe('admitted');
    expect(await lists({ vertical: pinned.vertical, scope: scopeId.parse(ulid()) })).toBe('forbidden');
    // A person's call through the install counts the keys its binding delegates, read under the same name.
    const delegation = { actor: 'client-notes', scope: [], via: pinned, bound: [{ contract: CONTRACT, keys: [READ] }] };
    expect(
      await hostFor().getScope(owner, t, s, { delegation }).then((stub) => stub.invoke('peer/list')).then(() => 'admitted', (e: unknown) => errorCodeOf(e)),
    ).toBe('admitted');
    // An operator's switch-off, recorded under the same name, still applies.
    await write([[marker.subject, 'switch:off', `scope:${s}`, null]]);
    expect(await lists(pinned)).toBe('forbidden');
    await write([[marker.subject, 'switch:off', `scope:${s}`, '2026-12-16T00:00:00.000Z']]);
    expect(await lists(pinned)).toBe('admitted');
    // The directory's reconcile names the install by its registered spelling; the marker stays under the recorded name.
    await provision({ contractBindings: [{ callerScopeId: pinned.scope, vertical: pinned.vertical, tenantSlug: 'acme', contracts: [CONTRACT] }] });
    const live = await hostFor().introspectScopeQuery(s, {
      sql: `SELECT subject FROM _substrat_tuples WHERE relation = '${marker.relation}' AND object = '${marker.object}' AND revoked_at IS NULL`,
    });
    expect(live.rows).toEqual([['vertical:notes']]);
    expect(await lists(pinned)).toBe('admitted');
    await provision({ contractBindings: [] });
  });
});

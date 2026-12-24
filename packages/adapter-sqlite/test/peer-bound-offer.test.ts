import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { errorCodeOf, platformActorId, principalId, scopeId, tenantId, type ScopeId, type VerticalCaller } from '@substrat-run/contracts';
import { boundMarker, PERSON_CONTRACT_OFFER, previewScopeSlug, seatScopeTuple, ulid } from '@substrat-run/kernel';
import { heldVersion, PEER_CALLER, PEER_OFFERED_CONTRACT, peerMod } from '@substrat-run/contract-tests';
import { SqliteScopeHost } from '../src/index.js';
import { assertLiveCaller } from '../src/vertical-broker.js';

/**
 * App contracts step 5: an app no `peers` entry names, bound here by a tenant for a contract this
 * app offers. The door admits that install, and only it, to the offer's operations, holding what
 * the binding seated. The first case writes the scope's file between two hosts, to hold the door to
 * the marker alone; the second makes the binding through the directory (step 5b).
 */
describe('a bound install of an undeclared app (pure adapter, app contracts step 5)', () => {
  it('is refused until bound, then admitted to the offer alone, from its own install only, and refused again once unbound', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'substrat-peer-offer-'));
    const staff = platformActorId.parse(ulid());
    const t = tenantId.parse(ulid());
    const s = scopeId.parse(ulid());
    const CONTRACT = '@acme/board.notes@1';
    const notes: VerticalCaller = { vertical: 'acme/notes', scope: scopeId.parse(ulid()) };
    const offering = {
      ...peerMod,
      manifest: {
        ...peerMod.manifest,
        peers: undefined,
        offers: [{ contract: CONTRACT, operations: ['peer/list'], permissions: [peerMod.manifest.permissions[0]!.key] }],
      },
    };
    const hostOf = () => {
      const host = new SqliteScopeHost({ dir });
      host.registerModule(offering);
      return host;
    };
    const refusal = (p: Promise<unknown>) => p.then(() => 'admitted', (e: unknown) => errorCodeOf(e));

    const before = hostOf();
    await before.admin.createTenant(staff, { id: t, slug: 'peer-offer', name: 'Peer offer' });
    await before.admin.grantEntitlement(staff, t, 'peer');
    await before.provisionScope(staff, { tenantId: t, scopeId: s });
    await before.admin.activateScope(staff, t, s);
    expect(await refusal((await before.getVerticalScope(notes, t, s)).invoke('peer/list'))).toBe('forbidden');
    await before.close();

    const db = new Database(join(dir, `${t}__${s}.sqlite`));
    const marker = boundMarker({ vertical: notes.vertical, contract: CONTRACT, callerScopeId: notes.scope });
    for (const seat of [marker, { subject: marker.subject, relation: 'granted:peer:read', object: `scope:${s}` }]) {
      const st = seatScopeTuple(seat.subject, seat.relation, seat.object, null);
      db.prepare(st.sql).run(...st.params);
    }
    db.close();

    const after = hostOf();
    try {
      await expect((await after.getVerticalScope(notes, t, s)).invoke('peer/list')).resolves.toEqual([]);
      expect(await refusal((await after.getVerticalScope(notes, t, s)).invoke('peer/note', { body: 'x' }))).toBe('forbidden');
      const otherInstall: VerticalCaller = { vertical: notes.vertical, scope: scopeId.parse(ulid()) };
      expect(await refusal((await after.getVerticalScope(otherInstall, t, s)).invoke('peer/list'))).toBe('forbidden');
    } finally {
      await after.close();
    }

    // Unbound: the marker is tombstoned and the seated key stays, as evidence, and inert.
    const unbind = new Database(join(dir, `${t}__${s}.sqlite`));
    unbind.prepare('UPDATE _substrat_tuples SET revoked_at = ? WHERE relation = ?').run('2026-12-11T00:00:00.000Z', marker.relation);
    unbind.close();
    const unbound = hostOf();
    try {
      expect(await refusal((await unbound.getVerticalScope(notes, t, s)).invoke('peer/list'))).toBe('forbidden');
      expect(await unbound.peerCovers(t, s, notes.vertical, [peerMod.manifest.permissions[0]!.key])).toEqual([
        { permission: peerMod.manifest.permissions[0]!.key, held: false },
      ]);
    } finally {
      await unbound.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("the directory's contract binding seats the target (pure adapter, app contracts step 5b)", () => {
  it('admits the bound install where it is bound, follows a move, and lets go when the binding is cleared', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'substrat-peer-seat-'));
    const staff = platformActorId.parse(ulid());
    const t = tenantId.parse(ulid());
    const CONTRACT = '@acme/board.notes@1';
    const BOARD = 'acme/board';
    const host = new SqliteScopeHost({ dir });
    host.registerModule({
      ...peerMod,
      manifest: {
        ...peerMod.manifest,
        peers: undefined,
        offers: [{ contract: CONTRACT, operations: ['peer/list'], permissions: [peerMod.manifest.permissions[0]!.key] }],
      },
    });
    const install = async (vertical: string) => {
      const s = scopeId.parse(ulid());
      await host.provisionScope(staff, { tenantId: t, scopeId: s, vertical });
      await host.admin.activateScope(staff, t, s);
      return s;
    };
    const lists = (caller: VerticalCaller, target: string) =>
      host.getVerticalScope(caller, t, scopeId.parse(target)).then((v) => v.invoke('peer/list')).then(() => 'admitted', (e: unknown) => errorCodeOf(e));
    try {
      await host.admin.createTenant(staff, { id: t, slug: 'peer-seat', name: 'Peer seat' });
      await host.admin.grantEntitlement(staff, t, 'peer');
      const [a, b] = [await install(BOARD), await install(BOARD)];
      const notes: VerticalCaller = { vertical: 'acme/notes', scope: await install('acme/notes') };
      expect(await lists(notes, a)).toBe('forbidden');

      await host.admin.setPeerBinding(staff, t, notes.scope, BOARD, a, [CONTRACT]);
      expect([await lists(notes, a), await lists(notes, b)]).toEqual(['admitted', 'forbidden']);
      // A move keeps the contracts the row was made for, and takes the marker with it.
      await host.admin.setPeerBinding(staff, t, notes.scope, BOARD, b);
      expect([await lists(notes, a), await lists(notes, b)]).toEqual(['forbidden', 'admitted']);
      await host.admin.setPeerBinding(staff, t, notes.scope, BOARD, null);
      expect(await lists(notes, b)).toBe('forbidden');
      // Bound again: the tombstoned marker is the directory's to revive.
      await host.admin.setPeerBinding(staff, t, notes.scope, BOARD, b, [CONTRACT]);
      expect(await lists(notes, b)).toBe('admitted');

      // Suspended, then the target provisioned again: the caller is refused before any door, by the
      // gate in front of every one, so its marker is left and it is bound as soon as it is resumed.
      const asCaller = { vertical: notes.vertical, tenantId: t, scopeId: notes.scope };
      await host.admin.suspendScope(staff, t, notes.scope);
      await host.provisionScope(staff, { tenantId: t, scopeId: b, vertical: BOARD });
      expect(await assertLiveCaller(host, asCaller).catch(errorCodeOf)).toBe('forbidden');
      await host.admin.unsuspendScope(staff, t, notes.scope);
      await assertLiveCaller(host, asCaller);
      expect(await lists(notes, b)).toBe('admitted');

      // Given an empty list, the row keeps its target and admits by contract no more.
      await host.admin.setPeerBinding(staff, t, notes.scope, BOARD, b, []);
      expect(await lists(notes, b)).toBe('forbidden');
      expect(await host.admin.peerBinding(staff, t, notes.scope, BOARD)).toMatchObject({ targetScopeId: b, invalidated: false });
    } finally {
      await host.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('admits a plugin bound to a child scope there alone, not in the home scope or another child (D-94)', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'substrat-peer-child-'));
    const staff = platformActorId.parse(ulid());
    const t = tenantId.parse(ulid());
    const CONTRACT = '@acme/board.notes@1';
    const BOARD = 'acme/board';
    const offering = {
      ...peerMod,
      manifest: {
        ...peerMod.manifest,
        peers: undefined,
        offers: [{ contract: CONTRACT, operations: ['peer/list'], permissions: [peerMod.manifest.permissions[0]!.key] }],
      },
    };
    const modules = [offering.manifest.id];
    const host = new SqliteScopeHost({
      dir,
      // A store is reached by people through its parent only: the binding is what lets the plugin in.
      permissions: { modules: [offering], scopeTypes: [{ name: 'home', modules, children: ['store'] }, { name: 'store', modules, accepts: ['parent'] }] },
    });
    host.registerModule(offering);
    const provision = async (vertical: string, child?: { scopeType: string; parentScopeId: ReturnType<typeof scopeId.parse> }) => {
      const s = scopeId.parse(ulid());
      await host.provisionScope(staff, { tenantId: t, scopeId: s, vertical, ...child });
      await host.admin.activateScope(staff, t, s);
      return s;
    };
    try {
      await host.admin.createTenant(staff, { id: t, slug: 'peer-child', name: 'Peer child' });
      await host.admin.grantEntitlement(staff, t, 'peer');
      const home = await provision(BOARD);
      const [mine, theirs] = [await provision(BOARD, { scopeType: 'store', parentScopeId: home }), await provision(BOARD, { scopeType: 'store', parentScopeId: home })];
      const plugin: VerticalCaller = { vertical: 'acme/plugin', scope: await provision('acme/plugin') };
      await host.admin.setPeerBinding(staff, t, plugin.scope, BOARD, mine, [CONTRACT]);
      const lists = (target: typeof home) =>
        host.getVerticalScope(plugin, t, target).then((v) => v.invoke('peer/list')).then(() => 'admitted', (e: unknown) => errorCodeOf(e));
      expect([await lists(mine), await lists(theirs), await lists(home)]).toEqual(['admitted', 'forbidden', 'forbidden']);
    } finally {
      await host.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

// D-89 (row 14 step 3-3, option A): an offered answer's personal fields reach a bound app only where
// its running use takes personal data, as the directory's binding delivers it to this install.
describe("an offer's personal fields, to a bound app (pure adapter, D-89)", () => {
  it('are withheld from a use that takes none, on its own call and a person\'s through it, read alone or together, and reach it once its use does', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'substrat-peer-personal-'));
    const staff = platformActorId.parse(ulid());
    const t = tenantId.parse(ulid());
    const CONTRACT = '@acme/board.notes@1';
    const BOARD = 'acme/board';
    const NOTES = 'acme/notes';
    const read = peerMod.manifest.permissions[0]!.key;
    const host = new SqliteScopeHost({ dir });
    host.registerModule({
      ...peerMod,
      manifest: {
        ...peerMod.manifest,
        peers: undefined,
        offers: [{ contract: CONTRACT, operations: ['peer/off-list'], permissions: [read], personal: [{ operation: 'peer/off-list', fields: ['reached'] }] }],
      },
    });
    const install = async (vertical: string) => {
      const s = scopeId.parse(ulid());
      await host.provisionScope(staff, { tenantId: t, scopeId: s, vertical });
      await host.admin.activateScope(staff, t, s);
      return s;
    };
    try {
      await host.admin.createTenant(staff, { id: t, slug: 'peer-personal', name: 'Peer personal' });
      await host.admin.grantEntitlement(staff, t, 'peer');
      await host.admin.registerVertical(staff, { slug: NOTES, name: 'Notes', source: 'cli' });
      const alice = principalId.parse(ulid());
      await host.admin.defineRole(staff, t, { key: 'reader', permissions: [read], source: 'vertical' });
      await host.admin.assignRole(staff, { principalId: alice, roleKey: 'reader', node: { tenantId: t, scopeId: null } });
      const board = await install(BOARD);
      const notes: VerticalCaller = { vertical: NOTES, scope: await install(NOTES) };
      await host.admin.setPeerBinding(staff, t, notes.scope, BOARD, board, [CONTRACT]);
      const asked = async () => {
        const forAlice = await host.getScope(alice, t, board, { delegation: { actor: 'client-notes', scope: [read], via: notes } });
        const [together] = await forAlice.readTogether!([{ id: 'r', operation: 'peer/off-list' }]);
        return [
          await (await host.getVerticalScope(notes, t, board)).invoke('peer/off-list'),
          await forAlice.invoke('peer/off-list'),
          together && 'result' in together ? together.result : together,
        ];
      };
      expect(await asked()).toEqual([{}, {}, {}]);

      // Its running version's use takes personal data, and the binding is delivered again.
      const id = ulid();
      await host.admin.publishVersion(staff, await heldVersion({
        id, verticalSlug: NOTES, version: `1.0.${id.toLowerCase()}`, manifestDigest: `m-${id}`, permissionDigest: 'p', migrationDigest: 'g', deploymentRef: null,
        manifestJson: JSON.stringify({
          version: '1.0.0', entry: 'index.js', compatibilityDate: '2026-07-01', digests: { manifest: 'm', permission: 'p', migration: 'g' },
          registry: { permissions: [], roles: [], entityGrants: [], uses: [{ contract: CONTRACT, as: 'app', personalData: true }] },
        }),
      }));
      await host.admin.admitVersion(staff, id);
      await host.admin.bindScopeVersion(staff, t, notes.scope, id);
      await host.provisionScope(staff, { tenantId: t, scopeId: board, vertical: BOARD });
      expect(await asked()).toEqual([{ reached: true }, { reached: true }, { reached: true }]);
    } finally {
      await host.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('a person question from the app serving a call of this install (pure adapter, D-96 #3436)', () => {
  it('is admitted unbound to the person offer alone, holding its keys for the call; asked plainly, or of another offer, it is refused', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'substrat-peer-asks-'));
    const staff = platformActorId.parse(ulid());
    const t = tenantId.parse(ulid());
    const s = scopeId.parse(ulid());
    const read = peerMod.manifest.permissions[0]!.key;
    const hostOf = (contract: string) => {
      const host = new SqliteScopeHost({ dir });
      host.registerModule({ ...peerMod, manifest: { ...peerMod.manifest, peers: undefined, offers: [{ contract, operations: ['peer/list'], permissions: [read] }] } });
      return host;
    };
    const notes: VerticalCaller = { vertical: 'acme/notes', scope: scopeId.parse(ulid()) };
    const asks: VerticalCaller = { ...notes, asks: 'person' };
    const outcome = (host: SqliteScopeHost, caller: VerticalCaller, op: string, input?: unknown) =>
      host.getVerticalScope(caller, t, s).then((v) => v.invoke(op, input)).then(() => 'admitted', (e: unknown) => errorCodeOf(e));
    const offering = hostOf(PERSON_CONTRACT_OFFER);
    try {
      await offering.admin.createTenant(staff, { id: t, slug: 'peer-asks', name: 'Peer asks' });
      await offering.admin.grantEntitlement(staff, t, 'peer');
      await offering.provisionScope(staff, { tenantId: t, scopeId: s });
      await offering.admin.activateScope(staff, t, s);
      expect([await outcome(offering, asks, 'peer/list'), await outcome(offering, asks, 'peer/note', { body: 'x' }), await outcome(offering, notes, 'peer/list')])
        .toEqual(['admitted', 'forbidden', 'forbidden']);
      // Nothing was seated for it: the key is the offer's, for the call.
      expect(await offering.peerCovers(t, s, notes.vertical, [read])).toEqual([{ permission: read, held: false }]);
    } finally {
      await offering.close();
    }
    const other = hostOf('@acme/board.notes@1');
    try {
      expect(await outcome(other, asks, 'peer/list')).toBe('forbidden');
    } finally {
      await other.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  // D-89 (row 14): a key delegated through a contract counts for a person's call only from an install bound for it.
  it('counts a key delegated through a contract only for a call from an install bound for it', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'substrat-peer-delegated-bound-'));
    const host = new SqliteScopeHost({ dir });
    host.registerModule(peerMod);
    try {
      const staff = platformActorId.parse(ulid());
      const t = tenantId.parse(ulid());
      const s = scopeId.parse(ulid());
      const board = scopeId.parse(ulid());
      const alice = principalId.parse(ulid());
      const READ = peerMod.manifest.permissions.find((p) => p.key === 'peer:read')!.key;
      await host.admin.createTenant(staff, { id: t, slug: 'peer-delegated', name: 'Peer delegated' });
      await host.admin.grantEntitlement(staff, t, 'peer');
      await host.admin.defineRole(staff, t, { key: 'reader', permissions: [READ], source: 'vertical' });
      await host.admin.assignRole(staff, { principalId: alice, roleKey: 'reader', node: { tenantId: t, scopeId: null } });
      for (const [id, vertical] of [[s, 'board'], [board, PEER_CALLER]] as const) {
        await host.provisionScope(staff, { tenantId: t, scopeId: id, vertical });
        await host.admin.activateScope(staff, t, id);
      }
      // The board room is a declared peer, so its call is admitted whatever is bound: only the ceiling moves.
      const asPerson = (via: VerticalCaller, idempotencyKey?: string) =>
        host
          .getScope(alice, t, s, { delegation: { actor: 'client-board', scope: [], via, bound: [{ contract: PEER_OFFERED_CONTRACT, keys: [READ] }] } })
          .then((stub) => stub.invoke('peer/list', undefined, idempotencyKey ? { idempotencyKey } : {}))
          .then(() => 'admitted', (e: unknown) => errorCodeOf(e));
      expect(await asPerson({ vertical: PEER_CALLER, scope: board })).toBe('permission_denied');
      await host.admin.setPeerBinding(staff, t, board, 'board', s, [PEER_OFFERED_CONTRACT]);
      expect(await asPerson({ vertical: PEER_CALLER, scope: board })).toBe('admitted');
      expect(await asPerson({ vertical: PEER_CALLER, scope: scopeId.parse(ulid()) })).toBe('permission_denied');
      expect(await asPerson({ vertical: PEER_CALLER, scope: board }, 'key-1')).toBe('admitted');
      // Still the same install, no longer bound for the contract: a replay runs no check, so the answer
      // recorded while the binding held is out of reach once it ends.
      await host.admin.setPeerBinding(staff, t, board, 'board', s, []);
      expect(await asPerson({ vertical: PEER_CALLER, scope: board }, 'key-1')).toBe('permission_denied');
      await host.admin.setPeerBinding(staff, t, board, 'board', null);
      expect(await asPerson({ vertical: PEER_CALLER, scope: board })).toBe('permission_denied');
    } finally {
      await host.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

// #4631: an install bound while a `peers` entry folded its pinned name to the bare slug keeps that
// name once a version drops the entry: its markers, its keys and its switch were all written under it.
describe('a bound install named by its binding once no `peers` entry names it (pure adapter, #4631)', () => {
  it('is admitted under the name its markers carry, its switch still holds, and a reconcile keeps the name', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'substrat-peer-bound-name-'));
    const staff = platformActorId.parse(ulid());
    const t = tenantId.parse(ulid());
    const READ = peerMod.manifest.permissions.find((p) => p.key === 'peer:read')!.key;
    // Neither spelling is in `peerMod`'s `peers`: the entry naming `notes` is the dropped one.
    const host = new SqliteScopeHost({ dir });
    host.registerModule(peerMod);
    const refusal = (p: Promise<unknown>) => p.then(() => 'admitted', (e: unknown) => errorCodeOf(e));
    try {
      await host.admin.createTenant(staff, { id: t, slug: 'acme', name: 'Acme' });
      await host.admin.grantEntitlement(staff, t, 'peer');
      const install = async (vertical: string) => {
        const id = scopeId.parse(ulid());
        await host.provisionScope(staff, { tenantId: t, scopeId: id, vertical });
        await host.admin.activateScope(staff, t, id);
        return id;
      };
      const s = await install('board');
      const notes: VerticalCaller = { vertical: 'acme/notes', scope: await install('acme/notes') };
      const lists = (caller: VerticalCaller) => refusal(host.getVerticalScope(caller, t, s).then((v) => v.invoke('peer/list')));
      expect(await lists(notes)).toBe('forbidden');

      // What the earlier version's binding wrote: the marker and the seated key under the bare slug.
      const db = new Database(join(dir, `${t}__${s}.sqlite`));
      const marker = boundMarker({ vertical: 'notes', contract: PEER_OFFERED_CONTRACT, callerScopeId: notes.scope });
      for (const seat of [marker, { subject: marker.subject, relation: `granted:${READ}`, object: `scope:${s}` }]) {
        const st = seatScopeTuple(seat.subject, seat.relation, seat.object, null);
        db.prepare(st.sql).run(...st.params);
      }
      db.close();

      expect(await lists(notes)).toBe('admitted');
      expect(await refusal(host.getVerticalScope(notes, t, s).then((v) => v.invoke('peer/note', { body: 'x' })))).toBe('forbidden');
      expect(await lists({ vertical: notes.vertical, scope: scopeId.parse(ulid()) })).toBe('forbidden');

      // A person's call through the install counts the keys its binding delegates, read under the same name.
      const alice = principalId.parse(ulid());
      await host.admin.defineRole(staff, t, { key: 'reader', permissions: [READ], source: 'vertical' });
      await host.admin.assignRole(staff, { principalId: alice, roleKey: 'reader', node: { tenantId: t, scopeId: null } });
      const delegated = { actor: 'client-notes', scope: [], via: notes, bound: [{ contract: PEER_OFFERED_CONTRACT, keys: [READ] }] };
      expect(await refusal(host.getScope(alice, t, s, { delegation: delegated }).then((stub) => stub.invoke('peer/list')))).toBe('admitted');

      // An operator's switch-off is recorded under the same name, so it still applies.
      const node = { tenantId: t, scopeId: s };
      await host.admin.revokeFromPeer(staff, { vertical: 'notes', node, reason: 'incident' });
      expect(await lists(notes)).toBe('forbidden');
      await host.admin.restoreToPeer(staff, { vertical: 'notes', node, reason: 'resolved' });
      expect(await lists(notes)).toBe('admitted');

      // The directory's reconcile names the install by its registered spelling, and writes under the recorded name.
      await host.admin.setPeerBinding(staff, t, notes.scope, 'board', s, [PEER_OFFERED_CONTRACT]);
      const check = new Database(join(dir, `${t}__${s}.sqlite`), { readonly: true });
      const live = check
        .prepare(`SELECT subject FROM _substrat_tuples WHERE relation = ? AND revoked_at IS NULL`)
        .all(marker.relation) as { subject: string }[];
      check.close();
      expect(live).toEqual([{ subject: 'vertical:notes' }]);
      await host.admin.revokeFromPeer(staff, { vertical: 'notes', node, reason: 'incident' });
      expect(await lists(notes)).toBe('forbidden');
    } finally {
      await host.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

// D-83 with D-89: a named environment's scope is bound from production's binding (`scopeContractBindingsIn`),
// so what production's install takes away its environments lose at once: an unbind, a narrowed list, and a
// caller's running version that stops taking personal data each re-seat the paired environment's scope,
// and a write queued from the environment before the unbind is refused when the platform places it.
describe("production's change to a contract binding reaches the environments bound from it (pure adapter, D-83, D-89)", () => {
  const dir = mkdtempSync(join(tmpdir(), 'substrat-peer-env-reseat-'));
  const staff = platformActorId.parse(ulid());
  const t = tenantId.parse(ulid());
  const CONTRACT = '@acme/board.notes@1';
  const OTHER = '@acme/board.other@1';
  const BOARD = 'acme/board';
  const NOTES = 'acme/notes';
  const [read, write] = [peerMod.manifest.permissions[0]!.key, peerMod.manifest.permissions[1]!.key];
  const host = new SqliteScopeHost({ dir });
  host.registerModule({
    ...peerMod,
    manifest: {
      ...peerMod.manifest,
      peers: undefined,
      offers: [{
        contract: CONTRACT, operations: ['peer/note', 'peer/list', 'peer/off-list'], permissions: [read, write],
        personal: [{ operation: 'peer/off-list', fields: ['reached'] }],
      }],
    },
  });
  const ends = {} as Record<'board' | 'notes' | 'envBoard' | 'envNotes', ScopeId>;
  const versions = {} as Record<'personal' | 'none', string>;
  const live = async (vertical: string, extra: Record<string, unknown> = {}) => {
    const s = scopeId.parse(ulid());
    await host.provisionScope(staff, { tenantId: t, scopeId: s, vertical, ...extra });
    await host.admin.activateScope(staff, t, s);
    return s;
  };
  const environment = async (vertical: string, install: ScopeId) => {
    const s = await live(vertical, { kind: 'preview', slug: previewScopeSlug(vertical, 'staging'), forkedFrom: install, forkedAt: new Date().toISOString() });
    await host.admin.defineEnvironment(staff, { tenantId: t, vertical, name: 'staging' });
    return s;
  };
  const version = async (personalData: boolean) => {
    const id = ulid();
    await host.admin.publishVersion(staff, await heldVersion({
      id, verticalSlug: NOTES, version: `1.0.${id.toLowerCase()}`, manifestDigest: `m-${id}`, permissionDigest: 'p', migrationDigest: 'g', deploymentRef: null,
      manifestJson: JSON.stringify({
        version: '1.0.0', entry: 'index.js', compatibilityDate: '2026-07-01', digests: { manifest: 'm', permission: 'p', migration: 'g' },
        registry: { permissions: [], roles: [], entityGrants: [], uses: [{ contract: CONTRACT, as: 'app', personalData }] },
      }),
    }));
    await host.admin.admitVersion(staff, id);
    return id;
  };
  const fromEnv = (): VerticalCaller => ({ vertical: NOTES, scope: ends.envNotes });
  const call = (op: string, input?: unknown) =>
    host.getVerticalScope(fromEnv(), t, ends.envBoard).then((v) => v.invoke(op, input)).then((r) => r, (e: unknown) => errorCodeOf(e));
  /** Production bound for both contracts, its caller taking personal data, and the environment seated once from it. */
  const bound = async () => {
    await host.admin.bindScopeVersion(staff, t, ends.notes, versions.personal);
    await host.admin.setPeerBinding(staff, t, ends.notes, BOARD, ends.board, [CONTRACT, OTHER]);
    await host.provisionScope(staff, { tenantId: t, scopeId: ends.envBoard, vertical: BOARD });
    expect(await call('peer/off-list')).toEqual({ reached: true });
  };

  beforeAll(async () => {
    await host.admin.createTenant(staff, { id: t, slug: 'peer-env-reseat', name: 'Peer environments' });
    await host.admin.grantEntitlement(staff, t, 'peer');
    await host.admin.registerVertical(staff, { slug: NOTES, name: 'Notes', source: 'cli' });
    versions.personal = await version(true);
    versions.none = await version(false);
    ends.board = await live(BOARD);
    ends.notes = await live(NOTES);
    ends.envBoard = await environment(BOARD, ends.board);
    ends.envNotes = await environment(NOTES, ends.notes);
    await host.admin.bindScopeVersion(staff, t, ends.envNotes, versions.personal);
    // Eight scopes and two versions, one after another: about 2 s on a CI runner.
  }, 30_000);

  afterAll(async () => {
    await host.close();
    rmSync(dir, { recursive: true, force: true });
  });

  it("an unbind in production refuses the environment's call, and its write queued before the unbind", async () => {
    await bound();
    // An environment's queued call is placed through the router at its pair (D-90), and the target judges
    // it at that door when it is placed: the door taken while bound stands for a write queued then.
    const door = await host.getVerticalScope(fromEnv(), t, ends.envBoard);
    await expect(door.invoke('peer/note', { id: ulid(), body: 'placed while bound' })).resolves.toBeDefined();
    await host.admin.setPeerBinding(staff, t, ends.notes, BOARD, null);
    expect(await call('peer/list')).toBe('forbidden');
    expect(await door.invoke('peer/note', { id: ulid(), body: 'queued before the unbind' }).then(() => 'placed', errorCodeOf)).toBe('forbidden');
  });

  it("a list narrowed in production takes the contract from the environment, and widened gives it back", async () => {
    await bound();
    await host.admin.setPeerBinding(staff, t, ends.notes, BOARD, ends.board, [OTHER]);
    expect(await call('peer/list')).toBe('forbidden');
    await host.admin.setPeerBinding(staff, t, ends.notes, BOARD, ends.board, [CONTRACT, OTHER]);
    expect(await call('peer/list')).toEqual(expect.any(Array));
  });

  it("production's caller moved to a version taking no personal data withholds it from the environment at once", async () => {
    await bound();
    await host.admin.bindScopeVersion(staff, t, ends.notes, versions.none);
    expect(await call('peer/off-list')).toEqual({});
    await host.admin.bindScopeVersion(staff, t, ends.notes, versions.personal);
    expect(await call('peer/off-list')).toEqual({ reached: true });
  });
});

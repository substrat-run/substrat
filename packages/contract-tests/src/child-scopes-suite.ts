/**
 * Contract suite for child scopes (#2995, K-64): the parent link a provision writes, the door a
 * parent's host code calls a child through, and a lifecycle that follows the link.
 *
 * `childScopesContractSuite` takes the host `scopeTypesContractSuite` takes: given
 * `SCOPE_TYPE_PERMISSIONS` with `SCOPE_TYPE_MODULES` registered, where `home` holds `record` children
 * (reached through their parent only) and `ledger` children (reached directly only). The host must
 * have `getChildScope` and `getChildScopeStore`, and the fixture binds the runner it is handed, as the
 * `NOTES` store both child types hold.
 *
 * What it holds:
 * - the link is recorded on the child, written once, and refused for another tenant's scope, a type
 *   the parent does not declare, a child of a child (one level), a parent not active, and a copy;
 * - a call into a child goes through the door as a person, and every check in the child is that
 *   person's own: a role at the parent reaches nothing in the child;
 * - the app calls a child as itself only where the child's type declares `accepts: ['app']` (K-64),
 *   through a module's system door in the child, and holds there only what the child grants it;
 * - reach follows the link: a sibling, another tenant's scope and the child itself are answered as if
 *   the child did not exist, and a child reached through its parent only refuses a direct request;
 * - a child's store is reached the same way (K-64's store rule unchanged): a proof the person mints in
 *   the child, under their own key there, spent through the parent's door as that person, and the
 *   direct store door refuses a child reached through its parent only. The app reaches it as itself
 *   where the type accepts `app`, with a proof its module's system door minted under the module's own
 *   grants in the child, which no person's door and no direct door spends;
 * - another app reaches a child only through a binding made for a contract (D-84 as D-94 amends it),
 *   never by name, and not while the parent is suspended;
 * - archiving a parent archives its children, none comes back while it is archived, and no child
 *   outlives a reaped parent: a host that reaps them itself does (the pure host), and a host whose
 *   children's bytes live elsewhere refuses the parent's reap until each child is reaped (the Durable
 *   Object host, whose caller reaps them first: `reapsChildren: false`);
 * - a scope of a type other than home is provisioned with a parent, unless it is a copy, and one that
 *   names none is a child of its app's home scope (#3625), refused where the tenant has none, and a
 *   sibling beside that home scope is refused (#2993);
 * - a copy carries no link, and holds no children.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import {
  moduleId,
  platformActorId,
  principalId,
  scopeId,
  tenantId,
  type PrincipalId,
  type ScopeId,
  type StoreProof,
  type TenantId,
} from '@substrat-run/contracts';
import { SIBLING_OF_HOME_REASON, appStoreProofMinter, ulid, type ChildScopeCaller, type ScopeHost, type ScopeStoreRunner, type ScopeStub } from '@substrat-run/kernel';
import { counterScopeStoreRunner } from './counter-runner.js';
import type { ScopeHostFixture } from './scope-host-suite.js';
import {
  SCOPE_TYPE_CLINIC_ROLE,
  SCOPE_TYPE_READ_NOTE,
  SCOPE_TYPE_RECORD_MODULE_ID,
  SCOPE_TYPE_RECORD_ROLE,
  SCOPE_TYPE_STORE,
} from './scope-types-module.js';

const staff = platformActorId.parse(ulid());
const VERTICAL = 'scope-types';
/** A role no scope type names, so it can be seated on a `ledger` child, which holds no typed role. */
const READER_ROLE = 'child-scope-reader';

async function tenantOn(host: ScopeHost): Promise<TenantId> {
  const t = tenantId.parse(ulid());
  await host.admin.createTenant(staff, { id: t, slug: `cs-${t.toLowerCase()}`, name: 'Child scopes' });
  for (const key of ['scope-types', 'scope-type-clinic', 'scope-type-record']) await host.admin.grantEntitlement(staff, t, key);
  for (const key of [SCOPE_TYPE_CLINIC_ROLE, SCOPE_TYPE_RECORD_ROLE, READER_ROLE]) {
    await host.admin.defineRole(staff, t, { key, permissions: [SCOPE_TYPE_READ_NOTE], source: 'vertical' });
  }
  return t;
}

async function provisioned(host: ScopeHost, t: TenantId, opts: { type?: string; parent?: ScopeId } = {}): Promise<ScopeId> {
  const s = scopeId.parse(ulid());
  await host.provisionScope(staff, {
    tenantId: t,
    scopeId: s,
    vertical: VERTICAL,
    ...(opts.type ? { scopeType: opts.type } : {}),
    ...(opts.parent ? { parentScopeId: opts.parent } : {}),
  });
  await host.admin.activateScope(staff, t, s);
  return s;
}

const seat = (host: ScopeHost, t: TenantId, s: ScopeId, person: PrincipalId, roleKey: string) =>
  host.admin.assignRole(staff, { principalId: person, roleKey, node: { tenantId: t, scopeId: s } });

const statusOf = async (host: ScopeHost, t: TenantId, s: ScopeId) => (await host.admin.getScopeRecord(staff, t, s))?.status;

export function childScopesContractSuite(
  adapterName: string,
  makeFixture: (scopeStores: { runners: { binding: string; runner: ScopeStoreRunner }[] }) => Promise<ScopeHostFixture>,
  /** Whether `reapScope` on a parent reaps its children itself. Default: it does. */
  opts: { reapsChildren?: boolean } = {},
): void {
  const reapsChildren = opts.reapsChildren ?? true;
  describe(`child scopes (#2995): ${adapterName}`, () => {
    const state = {} as {
      fixture: ScopeHostFixture;
      host: ScopeHost;
      t: TenantId;
      other: TenantId;
      home: ScopeId;
      record: ScopeId;
      ledger: ScopeId;
      otherHome: ScopeId;
      reader: PrincipalId;
      parentOnly: PrincipalId;
      door: (caller: ScopeId, t: TenantId, child: ScopeId, person?: PrincipalId) => Promise<ScopeStub>;
    };
    beforeAll(async () => {
      state.fixture = await makeFixture({ runners: [{ binding: SCOPE_TYPE_STORE, runner: counterScopeStoreRunner() }] });
      const host = (state.host = state.fixture.host);
      if (!host.getChildScope || !host.getChildScopeStore) {
        throw new Error(`${adapterName} has no getChildScope or getChildScopeStore: this suite holds the doors they open`);
      }
      state.door = (caller, t, child, person = state.reader) =>
        host.getChildScope!({ parentScopeId: caller, actor: { kind: 'person', principal: person } } satisfies ChildScopeCaller, t, child);
      state.t = await tenantOn(host);
      state.other = await tenantOn(host);
      state.home = await provisioned(host, state.t);
      state.otherHome = await provisioned(host, state.other);
      state.record = await provisioned(host, state.t, { type: 'record', parent: state.home });
      state.ledger = await provisioned(host, state.t, { type: 'ledger', parent: state.home });
      state.reader = principalId.parse(ulid());
      state.parentOnly = principalId.parse(ulid());
      await seat(host, state.t, state.record, state.reader, SCOPE_TYPE_RECORD_ROLE);
      await seat(host, state.t, state.ledger, state.reader, READER_ROLE);
      await seat(host, state.t, state.home, state.parentOnly, SCOPE_TYPE_CLINIC_ROLE);
    });
    afterAll(async () => {
      await state.fixture.cleanup();
    });

    it("is never a peer binding's target, and refusing it leaves the caller's other app bound", async () => {
      const { host } = state;
      const t = await tenantOn(host);
      const home = await provisioned(host, t);
      const child = await provisioned(host, t, { type: 'record', parent: home });
      const install = async (vertical: string) => {
        const id = scopeId.parse(ulid());
        await host.provisionScope(staff, { tenantId: t, scopeId: id, vertical });
        await host.admin.activateScope(staff, t, id);
        return id;
      };
      // The workspace's own app of the same bare name, which that name reaches once no install of the exact one is live.
      const ownName = `cs-${t.toLowerCase()}/${VERTICAL}`;
      const [caller, own] = [await install('caller'), await install(ownName)];
      await host.admin.setPeerBinding(staff, t, caller, ownName, own);
      await host.admin.suspendScope(staff, t, home);
      await expect(host.admin.setPeerBinding(staff, t, caller, VERTICAL, child)).rejects.toThrow(/not a live primary instance/);
      expect((await host.admin.peerBindings(staff, t, caller)).map((b) => [b.vertical, b.targetScopeId])).toEqual([[ownName, own]]);
    });

    it('refuses moving a marked master to a child unless the mark is cleared', async () => {
      const { host } = state;
      const t = await tenantOn(host);
      const home = await provisioned(host, t);
      const child = await provisioned(host, t, { type: 'record', parent: home });
      const caller = scopeId.parse(ulid());
      await host.provisionScope(staff, { tenantId: t, scopeId: caller, vertical: 'caller' });
      await host.admin.activateScope(staff, t, caller);
      await host.admin.setPeerBinding(staff, t, caller, VERTICAL, home, undefined, { people: true });
      const contracts = ['@todo/lists@1'];
      await expect(host.admin.setPeerBinding(staff, t, caller, VERTICAL, child, contracts)).rejects.toMatchObject({ code: 'not_found' });
      expect(await host.admin.peerBinding(staff, t, caller, VERTICAL)).toMatchObject({ targetScopeId: home, people: true });
      await host.admin.setPeerBinding(staff, t, caller, VERTICAL, child, contracts, { people: false });
      expect(await host.admin.peerBinding(staff, t, caller, VERTICAL)).toMatchObject({ targetScopeId: child });
    });

    it("records the link on the child's record, and fixes it at provisioning", async () => {
      const { host, t } = state;
      expect(await host.admin.getScopeRecord(staff, t, state.record)).toMatchObject({ parentScopeId: state.home, scopeType: 'record' });
      expect((await host.admin.getScopeRecord(staff, t, state.home))?.parentScopeId).toBeNull();
      const again = (s: ScopeId, parent?: ScopeId) =>
        host.provisionScope(staff, { tenantId: t, scopeId: s, vertical: VERTICAL, ...(parent ? { parentScopeId: parent } : {}) });
      await expect(again(state.record, state.home)).resolves.toBeUndefined();
      await expect(again(state.record)).resolves.toBeUndefined();
      await expect(again(state.record, state.ledger)).rejects.toMatchObject({ code: 'conflict' });
      await expect(again(state.home, state.record)).rejects.toMatchObject({ code: 'conflict' });
      expect((await host.admin.getScopeRecord(staff, t, state.record))?.parentScopeId).toBe(state.home);
    });

    it("makes a scope of a type other than home with no parent a child of the app's home scope, and refuses it where there is none", async () => {
      const { host, t } = state;
      // A parent's children are listed by the link.
      expect((await host.admin.listScopes(staff, { tenantId: t, parentScopeId: state.home })).map((x) => x.id).sort()).toEqual(
        [state.record, state.ledger].sort(),
      );
      // #3625: a tenant without the app has no home scope to default to, so nothing is recorded.
      const bare = await tenantOn(host);
      const s = scopeId.parse(ulid());
      await expect(host.provisionScope(staff, { tenantId: bare, scopeId: s, vertical: VERTICAL, scopeType: 'record' })).rejects.toMatchObject({
        code: 'validation_failed',
      });
      expect((await host.admin.listScopes(staff, { tenantId: bare })).map((x) => x.id)).not.toContain(s);
      // Once it has one, the typed scope is provisioned under it, and judged as a named parent is.
      const home = await provisioned(host, bare);
      const record = await provisioned(host, bare, { type: 'record' });
      expect(await host.admin.getScopeRecord(staff, bare, record)).toMatchObject({ parentScopeId: home, scopeType: 'record' });
      await expect(
        host.provisionScope(staff, { tenantId: bare, scopeId: scopeId.parse(ulid()), vertical: VERTICAL, scopeType: 'home', install: true }),
      ).rejects.toMatchObject({ code: 'conflict' });
      // #2993: so is a sibling of it, as provision-sibling asks for one: a typed app's new scope is a child.
      const sibling = scopeId.parse(ulid());
      await expect(
        host.provisionScope(staff, { tenantId: bare, scopeId: sibling, vertical: VERTICAL, verticalSource: 'copy', sibling: true }),
      ).rejects.toMatchObject({ code: 'conflict', extensions: { reason: SIBLING_OF_HOME_REASON } });
      expect((await host.admin.listScopes(staff, { tenantId: bare })).map((x) => x.id)).not.toContain(sibling);
    });

    it.each<[string, () => { type: string; parent: ScopeId }, string]>([
      ["another tenant's scope, answered as an unknown one", () => ({ type: 'record', parent: state.otherHome }), 'not_found'],
      ['a child of a child: one level', () => ({ type: 'record', parent: state.record }), 'validation_failed'],
      ['a type the parent does not hold', () => ({ type: 'home', parent: state.home }), 'validation_failed'],
    ])('refuses a parent link to %s, and records nothing', async (_, link, code) => {
      const { host, t } = state;
      const s = scopeId.parse(ulid());
      const { type, parent } = link();
      await expect(host.provisionScope(staff, { tenantId: t, scopeId: s, vertical: VERTICAL, scopeType: type, parentScopeId: parent })).rejects.toMatchObject({ code });
      expect((await host.admin.listScopes(staff, { tenantId: t })).map((x) => x.id)).not.toContain(s);
    });

    it("reaches a child through its parent's door as the person, and every check there is the person's own", async () => {
      const { host, t } = state;
      await expect((await state.door(state.home, t, state.record)).invoke('scope-type/read-note', { id: 'n1' })).resolves.toEqual({ id: 'n1' });
      // The parent holds no standing access: a role at the parent is no grant in the child.
      const asParentOnly = await state.door(state.home, t, state.record, state.parentOnly);
      await expect(asParentOnly.invoke('scope-type/read-note', { id: 'n2' })).rejects.toMatchObject({ code: 'permission_denied' });
      // A record child accepts its parent only, a ledger child direct requests only.
      await expect(host.getScope(state.reader, t, state.record)).rejects.toMatchObject({ code: 'forbidden' });
      await expect((await host.getScope(state.reader, t, state.ledger)).invoke('scope-type/read-note', { id: 'n3' })).resolves.toEqual({ id: 'n3' });
      await expect(state.door(state.home, t, state.ledger)).rejects.toMatchObject({ code: 'forbidden' });
    });

    it("reaches a child as the app only where its type accepts 'app', holding there only what the child grants it", async () => {
      const { host, t } = state;
      const app = { kind: 'app', moduleId: moduleId.parse(SCOPE_TYPE_RECORD_MODULE_ID) } as const;
      const asApp = (caller: ScopeId, child: ScopeId) => host.getChildScope!({ parentScopeId: caller, actor: app }, t, child);
      // A record child declares it: the app acts through the record module's system door there.
      const stub = await asApp(state.home, state.record);
      await expect(stub.invoke('scope-type/note', { id: 'a1' })).resolves.toEqual({ id: 'a1' });
      // Every check is the child's own: the key the record's people hold is no grant to the app.
      await expect(stub.invoke('scope-type/read-note', { id: 'a2' })).rejects.toMatchObject({ code: 'permission_denied' });
      // Off unless declared: a ledger child does not accept it. Reach still follows the link.
      await expect(asApp(state.home, state.ledger)).rejects.toMatchObject({ code: 'forbidden' });
      await expect(asApp(state.otherHome, state.record)).rejects.toMatchObject({ code: 'not_found' });
      // The app is no person: it carries no person's delegation.
      await expect(
        host.getChildScope!({ parentScopeId: state.home, actor: app }, t, state.record, { delegation: { actor: 'client-a', scope: [SCOPE_TYPE_READ_NOTE] } }),
      ).rejects.toMatchObject({ code: 'validation_failed' });
    });

    it("reaches a child's store as the app where its type accepts 'app', with a proof its module's system door minted there", async () => {
      const { host, t } = state;
      const mod = moduleId.parse(SCOPE_TYPE_RECORD_MODULE_ID);
      const app = { kind: 'app', moduleId: mod } as const;
      // A child of its own: the grant below must not reach the record child the other cases read.
      const child = await provisioned(host, t, { type: 'record', parent: state.home });
      const mint = async (operation: string): Promise<StoreProof> =>
        (await host.getChildScope!({ parentScopeId: state.home, actor: app }, t, child)).invoke<StoreProof>('scope-type/mint', {
          binding: SCOPE_TYPE_STORE,
          operation,
        });
      const store = () => host.getChildScopeStore!({ parentScopeId: state.home, actor: app }, t, child, SCOPE_TYPE_STORE);
      // The key is checked against the module's own `system:` grants in the child, and it holds none yet.
      await expect(mint('increment')).rejects.toMatchObject({ code: 'permission_denied' });
      await host.admin.grantToSystem(staff, { moduleId: mod, permission: SCOPE_TYPE_READ_NOTE, node: { tenantId: t, scopeId: child }, grantedBy: staff });
      await expect((await store()).invoke('increment', { by: 3 }, await mint('increment'))).resolves.toBe(3);
      // The app's proof is no person's to spend, and the direct door never spends under the app's name.
      const appProof = await mint('read');
      const asPerson = await host.getChildScopeStore!({ parentScopeId: state.home, actor: { kind: 'person', principal: state.reader } }, t, child, SCOPE_TYPE_STORE);
      await expect(asPerson.invoke('read', undefined, appProof)).rejects.toMatchObject({ code: 'forbidden', extensions: { reason: 'store_proof_refused' } });
      await expect(host.getScopeStore(appStoreProofMinter(mod) as PrincipalId, t, child, SCOPE_TYPE_STORE)).rejects.toMatchObject({
        code: 'validation_failed',
      });
      // Off unless declared: a ledger child does not accept the app. A store call as the app carries no person's token.
      await expect(host.getChildScopeStore!({ parentScopeId: state.home, actor: app }, t, state.ledger, SCOPE_TYPE_STORE)).rejects.toMatchObject({
        code: 'forbidden',
      });
      await expect(
        host.getChildScopeStore!({ parentScopeId: state.home, actor: app }, t, child, SCOPE_TYPE_STORE, { onBehalf: { token: 'a-token' } }),
      ).rejects.toMatchObject({ code: 'validation_failed' });
    });

    it("refuses the public system door into a child its type keeps behind the parent, as getScope does (K-64)", async () => {
      const { host, t } = state;
      const record = moduleId.parse(SCOPE_TYPE_RECORD_MODULE_ID);
      // A record child is reached through its parent only: the system door is no way round that,
      // or `accepts: ['app']` would be a gate any host code could step past.
      await expect(host.getSystemScope(record, t, state.record)).rejects.toMatchObject({ code: 'forbidden' });
      await expect(host.getSystemAttachments(record, t, state.record)).rejects.toMatchObject({ code: 'forbidden' });
      // A ledger child accepts a direct request, so the system door opens it as before.
      await expect((await host.getSystemScope(record, t, state.ledger)).invoke('scope-type/note', { id: 's1' })).resolves.toEqual({ id: 's1' });
    });

    it('answers every caller but the child\'s own parent as if the child did not exist: a sibling, itself, another tenant', async () => {
      const { t } = state;
      await expect(state.door(state.ledger, t, state.record)).rejects.toMatchObject({ code: 'not_found' });
      await expect(state.door(state.record, t, state.record)).rejects.toMatchObject({ code: 'not_found' });
      await expect(state.door(state.otherHome, t, state.record)).rejects.toMatchObject({ code: 'not_found' });
      await expect(state.door(state.home, state.other, state.record)).rejects.toMatchObject({ code: 'not_found' });
    });

    it("reaches a child's store through its parent's door, with a proof the person minted in the child", async () => {
      const { host, t } = state;
      const mint = async (child: ScopeId, operation: string, person = state.reader): Promise<StoreProof> =>
        (await state.door(state.home, t, child, person)).invoke<StoreProof>('scope-type/mint', { binding: SCOPE_TYPE_STORE, operation });
      const store = (caller: ScopeId, child: ScopeId, person = state.reader) =>
        host.getChildScopeStore!({ parentScopeId: caller, actor: { kind: 'person', principal: person } }, t, child, SCOPE_TYPE_STORE);
      const before = (await (await store(state.home, state.record)).invoke('read', undefined, await mint(state.record, 'read'))) as number;
      await expect((await store(state.home, state.record)).invoke('increment', { by: 2 }, await mint(state.record, 'increment'))).resolves.toBe(
        before + 2,
      );
      // The key is the person's own in the child: a role at the parent mints nothing there, and a
      // proof minted by one person is not another's to spend through the same door.
      await expect(mint(state.record, 'increment', state.parentOnly)).rejects.toMatchObject({ code: 'permission_denied' });
      const readers = await mint(state.record, 'increment');
      await expect((await store(state.home, state.record, state.parentOnly)).invoke('increment', { by: 1 }, readers)).rejects.toMatchObject({
        code: 'forbidden',
        extensions: { reason: 'store_proof_refused' },
      });
      // Reach follows the link, as at the operation door: no direct request, no sibling, no other tenant.
      await expect(host.getScopeStore(state.reader, t, state.record, SCOPE_TYPE_STORE)).rejects.toMatchObject({ code: 'forbidden' });
      await expect(store(state.ledger, state.record)).rejects.toMatchObject({ code: 'not_found' });
      await expect(store(state.otherHome, state.record)).rejects.toMatchObject({ code: 'not_found' });
      // A ledger child is reached directly only, its store too.
      await expect(store(state.home, state.ledger)).rejects.toMatchObject({ code: 'forbidden' });
      const direct = await (await host.getScope(state.reader, t, state.ledger)).invoke<StoreProof>('scope-type/mint', {
        binding: SCOPE_TYPE_STORE,
        operation: 'read',
      });
      await expect((await host.getScopeStore(state.reader, t, state.ledger, SCOPE_TYPE_STORE)).invoke('read', undefined, direct)).resolves.toBe(0);
    });

    it('is the target of a binding made for a contract, and of no other, while its parent is active (D-94)', async () => {
      const { host } = state;
      const t = await tenantOn(host);
      const home = await provisioned(host, t);
      const child = await provisioned(host, t, { type: 'record', parent: home });
      const caller = scopeId.parse(ulid());
      await host.provisionScope(staff, { tenantId: t, scopeId: caller, vertical: 'child-scope-plugin' });
      await host.admin.activateScope(staff, t, caller);
      const bind = (target: ScopeId, contracts?: string[]) => host.admin.setPeerBinding(staff, t, caller, VERTICAL, target, contracts);
      const reached = async () => {
        const r = await host.admin.resolvePeerInstance(t, caller, VERTICAL);
        return r.outcome === 'resolved' ? r.instance.scopeId : r.outcome;
      };
      // By name, the app is its home scope; a binding that names no contract cannot name the child.
      expect(await reached()).toBe(home);
      await expect(bind(child)).rejects.toMatchObject({ code: 'not_found' });
      await bind(child, ['@acme/notes.store@1']);
      expect(await reached()).toBe(child);
      await host.admin.suspendScope(staff, t, home);
      expect(await reached()).toBe('bound-unavailable');
      await host.admin.unsuspendScope(staff, t, home);
      expect(await reached()).toBe(child);
    });

    it('archives the children with their parent, brings none back while it is archived, and reaps them with it', async () => {
      const { host, t } = state;
      const parent = await provisioned(host, t);
      const record = await provisioned(host, t, { type: 'record', parent });
      const ledger = await provisioned(host, t, { type: 'ledger', parent });
      await host.admin.archiveScope(staff, t, parent);
      expect([await statusOf(host, t, record), await statusOf(host, t, ledger)]).toEqual(['archived', 'archived']);
      // Nothing is called through, or provisioned under, an archived parent, and no child comes back alone.
      await expect(state.door(parent, t, record)).rejects.toMatchObject({ code: 'conflict' });
      const late = scopeId.parse(ulid());
      await expect(
        host.provisionScope(staff, { tenantId: t, scopeId: late, vertical: VERTICAL, scopeType: 'record', parentScopeId: parent }),
      ).rejects.toMatchObject({ code: 'conflict' });
      await expect(host.admin.unarchiveScope(staff, t, record)).rejects.toMatchObject({ code: 'conflict' });
      // Restoring the parent restores the parent; each child is restored on its own.
      await host.admin.unarchiveScope(staff, t, parent);
      expect(await statusOf(host, t, record)).toBe('archived');
      await host.admin.unarchiveScope(staff, t, record);
      await host.admin.archiveScope(staff, t, parent);
      if (!reapsChildren) {
        // Refused before anything is wiped, while one child is not reaped; the parent stays archived.
        await expect(host.admin.reapScope(staff, t, parent, { force: true })).rejects.toMatchObject({ code: 'conflict' });
        await host.admin.reapScope(staff, t, record, { force: true });
        await expect(host.admin.reapScope(staff, t, parent, { force: true })).rejects.toMatchObject({ code: 'conflict' });
        expect(await statusOf(host, t, parent)).toBe('archived');
        await host.admin.reapScope(staff, t, ledger, { force: true });
      }
      await host.admin.reapScope(staff, t, parent, { force: true });
      expect([await statusOf(host, t, parent), await statusOf(host, t, record), await statusOf(host, t, ledger)]).toEqual(['reaped', 'reaped', 'reaped']);
    });

    it('carries no link into a copy, and provisions no child under one', async () => {
      const { host, t } = state;
      const copyOfChild = await host.snapshotScope(staff, t, state.record);
      expect(await host.admin.getScopeRecord(staff, t, copyOfChild)).toMatchObject({ parentScopeId: null, scopeType: 'record' });
      const copyOfParent = await host.snapshotScope(staff, t, state.home);
      await expect(
        host.provisionScope(staff, { tenantId: t, scopeId: scopeId.parse(ulid()), vertical: VERTICAL, scopeType: 'record', parentScopeId: copyOfParent }),
      ).rejects.toMatchObject({ code: 'conflict' });
      const dump = await host.admin.exportScope(staff, t, state.record);
      await expect(
        host.importScope(staff, { tenantId: t, scopeId: scopeId.parse(ulid()), vertical: VERTICAL, parentScopeId: state.home }, dump),
      ).rejects.toMatchObject({ code: 'validation_failed' });
    });
  });
}

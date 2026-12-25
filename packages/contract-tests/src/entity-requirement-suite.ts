/**
 * A second key on part of a scope (K-85, #4855), held to the same answer on both adapters.
 *
 * A folder is marked as needing `fence:secret`. A principal holding `fence:read` on the whole
 * scope then reads every file but the ones beneath that folder, on every path a read takes:
 * `ctx.check`, `ctx.page` (rows and total), `ctx.search`, `ctx.grantedEntities`, `ctx.grant`
 * (which re-checks the granter), and the attachment surface (list, open, upload, search). A grant
 * of the second key on the folder lets one person in; moving a file out lets everyone in at once;
 * releasing the mark takes the requirement away.
 *
 * The tree, in one scope:
 *
 *     root ─┬─ open ─── a
 *           └─ secret ─┬─ c
 *                      └─ d1 ─ d2 ─ d3 ─ d4 ─ d5 ─ b      (b is six levels below `secret`)
 *
 * `secret` is marked. `b` sits deeper than a grant's walk reaches (four levels), which is the
 * point: a requirement that stopped being seen there would fail open.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import {
  errorCodeOf,
  platformActorId,
  principalId,
  scopeId,
  tenantId,
  type Decision,
  type EntityRef,
  type PermissionKey,
  type PrincipalId,
} from '@substrat-run/contracts';
import { ulid, type GrantedEntitiesPage, type ScopeHost } from '@substrat-run/kernel';
import type { ScopeHostFixture } from './scope-host-suite.js';
import { FENCE_READ, FENCE_SECRET, fenceMod } from './fence-module.js';

const folder = (id: string): EntityRef => ({ entityType: 'ffolder', entityId: id });
const file = (id: string): EntityRef => ({ entityType: 'ffile', entityId: id });
const bytes = (s: string): Uint8Array => new TextEncoder().encode(s);
const refusal = (p: Promise<unknown>): Promise<unknown> => p.then(() => undefined, (e: unknown) => e);

export function entityRequirementContractSuite(
  adapterName: string,
  makeFixture: () => Promise<ScopeHostFixture>,
): void {
  describe(`a second key on part of a scope (K-85): ${adapterName}`, () => {
    let fixture: ScopeHostFixture;
    let host: ScopeHost;
    const t1 = tenantId.parse(ulid());
    const s1 = scopeId.parse(ulid());
    const owner: PrincipalId = principalId.parse(ulid()); // read + secret, at the scope
    const member: PrincipalId = principalId.parse(ulid()); // read, at the scope
    const guest: PrincipalId = principalId.parse(ulid()); // read, granted on `root` only
    const outsider: PrincipalId = principalId.parse(ulid()); // nothing
    const stranger: PrincipalId = principalId.parse(ulid()); // nothing, until the grant case gives it one file
    const staff = platformActorId.parse(ulid());

    const as = (who: PrincipalId) => host.getScope(who, t1, s1);
    const invoke = async <T>(who: PrincipalId, op: string, input: unknown = {}): Promise<T> =>
      (await as(who)).invoke<T>(op, input);
    const probe = (who: PrincipalId, entity: EntityRef, permission: PermissionKey = FENCE_READ) =>
      invoke<Decision>(who, 'fence/probe', { permission, entity });
    const pageIds = async (who: PrincipalId, op = 'fence/page') => {
      const page = await invoke<{ entries: { id: string }[]; total?: number }>(who, op);
      return { ids: page.entries.map((r) => r.id).sort(), total: page.total };
    };
    const mark = (who: PrincipalId, entity: EntityRef = folder('secret')) =>
      invoke(who, 'fence/mark', { entity, permission: FENCE_SECRET });
    const release = (who: PrincipalId, entity: EntityRef = folder('secret')) =>
      invoke(who, 'fence/release', { entity, permission: FENCE_SECRET });
    const move = (child: EntityRef, from: EntityRef, to: EntityRef, who: PrincipalId = owner) =>
      invoke(who, 'fence/relink', { child, from, to });

    const ALL = ['a', 'b', 'c'];

    beforeAll(async () => {
      fixture = await makeFixture();
      host = fixture.host;
      host.registerModule(fenceMod);
      await host.admin.createTenant(staff, { id: t1, slug: 'fence-tenant', name: 'Fence Tenant' });
      await host.admin.grantEntitlement(staff, t1, 'fence');
      await host.provisionScope(staff, { tenantId: t1, scopeId: s1, vertical: 'fence-vertical' });
      await host.admin.activateScope(staff, t1, s1);
      await host.provisionBlobStore(staff, { tenantId: t1, vertical: 'fence-vertical', binding: 'ATTACHMENTS' });
      await host.admin.defineRole(staff, t1, { key: 'fence-owner', permissions: [FENCE_READ, FENCE_SECRET], source: 'vertical' });
      await host.admin.defineRole(staff, t1, { key: 'fence-member', permissions: [FENCE_READ], source: 'vertical' });
      const node = { tenantId: t1, scopeId: s1 };
      await host.admin.assignRole(staff, { principalId: owner, roleKey: 'fence-owner', node });
      await host.admin.assignRole(staff, { principalId: member, roleKey: 'fence-member', node });

      for (const [id, name] of [['a', 'report open'], ['b', 'report deep'], ['c', 'report secret']]) {
        await invoke(owner, 'fence/add', { id, name });
      }
      const links: [EntityRef, EntityRef][] = [
        [folder('open'), folder('root')],
        [folder('secret'), folder('root')],
        [file('a'), folder('open')],
        [file('c'), folder('secret')],
        [folder('d1'), folder('secret')],
        [folder('d2'), folder('d1')],
        [folder('d3'), folder('d2')],
        [folder('d4'), folder('d3')],
        [folder('d5'), folder('d4')],
        [file('b'), folder('d5')],
      ];
      for (const [child, parent] of links) await invoke(owner, 'fence/link', { child, parent });
      await host.admin.grant(staff, { principalId: guest, permission: FENCE_READ, node, entity: folder('root'), grantedBy: owner });

      // One file on each side, written before the mark: the bytes are there, the reads are not.
      const files = await host.attachments(owner, t1, s1);
      for (const id of ['a', 'b']) {
        await files.upload({ entity: file(id), filename: `${id}.txt`, contentType: 'text/plain', visibility: 'internal', body: bytes(`body ${id}`) });
      }
      // The text the attachment search reads is extracted by the scope's due runs.
      for (let i = 0; i < 100 && (await host.runDueJobs(t1, s1, { limit: 500 })).attempted > 0; i += 1);
      await mark(owner);
    });

    afterAll(async () => {
      await fixture?.cleanup();
    });

    it('an entity with no mark above it answers exactly as before: the plain proof, nothing added', async () => {
      const open = await probe(member, file('a'));
      const plain = await invoke<Decision>(member, 'fence/probe', { permission: FENCE_READ });
      expect(open).toEqual(plain);
    });

    describe('ctx.check — every operation, and every surface that asks it', () => {
      it('refuses the read key beneath the mark, at any depth, and names the key — the marked entity only when it is the one asked', async () => {
        for (const entity of [folder('secret'), file('c'), file('b')]) {
          const d = await probe(member, entity);
          expect(d).toEqual({
            allowed: false,
            checked: FENCE_READ,
            node: { tenantId: t1, scopeId: s1 },
            // A mark above the checked entity is on one the caller is fenced from: its id is not told.
            requires: entity.entityId === 'secret' ? { permission: FENCE_SECRET, entity: folder('secret') } : { permission: FENCE_SECRET },
          });
        }
      });

      it('admits a holder of the second key, with both proofs and its own grant last', async () => {
        const d = await probe(owner, file('b'));
        expect(d.allowed).toBe(true);
        const proof = (d as { proof: { subject: string; relation: string; object: string }[] }).proof;
        expect(proof[0]).toEqual({ subject: 'ffolder:secret', relation: `requires:${FENCE_SECRET}`, object: 'ffolder:secret' });
        expect(proof.at(-1)).toMatchObject({ relation: `granted:${FENCE_READ}` });
      });

      it('holds an entity-narrowed grant above the mark to it too', async () => {
        expect(await probe(guest, file('a'))).toMatchObject({ allowed: true });
        expect(await probe(guest, file('c'))).toMatchObject({ allowed: false, requires: { permission: FENCE_SECRET } });
      });

      it('leaves a check with no entity, and a key nobody holds, as they were', async () => {
        expect(await invoke<Decision>(member, 'fence/probe', { permission: FENCE_READ })).toMatchObject({ allowed: true });
        expect(await probe(outsider, file('a'))).toEqual({ allowed: false, checked: FENCE_READ, node: { tenantId: t1, scopeId: s1 } });
      });
    });

    describe('ctx.page and ctx.search — the unchecked readers', () => {
      it('leaves the fenced rows out of the page and out of its total', async () => {
        expect(await pageIds(member)).toEqual({ ids: ['a'], total: 1 });
        expect(await pageIds(owner)).toEqual({ ids: ALL, total: 3 });
      });

      it('closes before the first check: a page read before anything was asked shows nothing beneath any mark', async () => {
        expect(await pageIds(member, 'fence/page-unasked')).toEqual({ ids: ['a'], total: 1 });
        expect(await pageIds(owner, 'fence/page-unasked')).toEqual({ ids: ['a'], total: 1 });
      });

      it('leaves the fenced rows out of a search, before the limit', async () => {
        expect(await invoke(member, 'fence/search', { term: 'report' })).toEqual(['a']);
        expect(await invoke(owner, 'fence/search', { term: 'report' })).toEqual(ALL);
      });
    });

    describe('readScopeHistory — the scope-wide walk', () => {
      it('leaves out the events about entities beneath the mark', async () => {
        expect(await invoke(member, 'fence/events')).toEqual(['attachment.added a']);
        expect(await invoke(owner, 'fence/events')).toEqual(['attachment.added a', 'attachment.added b']);
      });
    });

    describe('ctx.grantedEntities — the list a portal walks', () => {
      it('does not answer `all` to a holder of the node-wide key who is fenced', async () => {
        expect(await invoke<GrantedEntitiesPage>(member, 'fence/granted')).toEqual({ kind: 'incomplete', reason: 'requirement' });
        expect(await invoke<GrantedEntitiesPage>(owner, 'fence/granted')).toEqual({ kind: 'all' });
        expect(await invoke<GrantedEntitiesPage>(outsider, 'fence/granted')).toEqual({ kind: 'ids', ids: [], nextCursor: null });
      });
    });

    describe('ctx.grant — a grant delegates what the granter holds there', () => {
      it('refuses a grant of the read key beneath the mark by someone fenced from it', async () => {
        const err = await refusal(invoke(member, 'fence/grant', { principal: stranger, permission: FENCE_READ, entity: file('c') }));
        expect(errorCodeOf(err)).toBe('permission_denied');
        // Above the fence it delegates as it always did.
        await invoke(member, 'fence/grant', { principal: stranger, permission: FENCE_READ, entity: file('a') });
        expect(await probe(stranger, file('a'))).toMatchObject({ allowed: true });
      });

      it('a grant of the second key on the marked folder opens it to that one person', async () => {
        await invoke(owner, 'fence/grant', { principal: member, permission: FENCE_SECRET, entity: folder('secret') });
        expect(await probe(member, file('b'))).toMatchObject({ allowed: true });
        expect(await pageIds(member)).toEqual({ ids: ALL, total: 3 });
        expect(await probe(guest, file('b'))).toMatchObject({ allowed: false });
        await invoke(owner, 'fence/revoke', { principal: member, permission: FENCE_SECRET, entity: folder('secret') });
        expect(await probe(member, file('b'))).toMatchObject({ allowed: false });
      });
    });

    describe('the attachment surface — read and write', () => {
      it('refuses to list, open, upload or find a file beneath the mark', async () => {
        const files = await host.attachments(member, t1, s1);
        expect(errorCodeOf(await refusal(files.list(file('b'))))).toBe('permission_denied');
        const [held] = await (await host.attachments(owner, t1, s1)).list(file('b'));
        expect(errorCodeOf(await refusal(files.open(held!.id)))).toBe('permission_denied');
        const upload = files.upload({ entity: file('c'), filename: 'c.txt', contentType: 'text/plain', visibility: 'internal', body: bytes('c') });
        expect(errorCodeOf(await refusal(upload))).toBe('permission_denied');
        expect((await files.search('body')).map((r) => r.entity.entityId)).toEqual(['a']);
        expect((await (await host.attachments(owner, t1, s1)).search('body')).map((r) => r.entity.entityId).sort()).toEqual(['a', 'b']);
        expect((await files.list(file('a'))).length).toBe(1);
      });
    });

    describe('moving and releasing', () => {
      it('moving a file out of the marked folder changes the answer at once, and back again', async () => {
        await move(file('b'), folder('d5'), folder('open'));
        expect(await probe(member, file('b'))).toMatchObject({ allowed: true });
        expect(await pageIds(member)).toEqual({ ids: ['a', 'b'], total: 2 });
        await move(file('b'), folder('open'), folder('d5'));
        expect(await probe(member, file('b'))).toMatchObject({ allowed: false });
      });

      it('a caller fenced from a mark cannot move a file, or a folder above it, off the marked part', async () => {
        // The operation checks only the destination, which the member may read.
        for (const [child, from] of [[file('b'), folder('d5')], [folder('d1'), folder('secret')]] as const) {
          expect(errorCodeOf(await refusal(move(child, from, folder('open'), member)))).toBe('permission_denied');
        }
        expect(await probe(member, file('b'))).toMatchObject({ allowed: false });
        expect(await pageIds(member)).toEqual({ ids: ['a'], total: 1 });
      });

      it('only a holder of the key may place or release a mark', async () => {
        expect(errorCodeOf(await refusal(release(member)))).toBe('permission_denied');
        expect(errorCodeOf(await refusal(mark(member, folder('open'))))).toBe('permission_denied');
        expect(await probe(member, file('a'))).toMatchObject({ allowed: true });
      });

      it('releasing the mark takes the requirement away, and marking again brings it back', async () => {
        await release(owner);
        expect(await probe(member, file('b'))).toMatchObject({ allowed: true });
        expect(await invoke<GrantedEntitiesPage>(member, 'fence/granted')).toEqual({ kind: 'all' });
        await mark(owner);
        expect(await probe(member, file('b'))).toMatchObject({ allowed: false, requires: { permission: FENCE_SECRET } });
        expect(await pageIds(member)).toEqual({ ids: ['a'], total: 1 });
      });
    });
  });
}

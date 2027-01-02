/**
 * Contract suite for a family's moves (K-64): a parent and its children run on one script, so a write that changes the
 * script of one of them is judged against the others in the step that writes it.
 *
 * `scopeFamilyContractSuite` takes the host `childScopesContractSuite` takes: given `SCOPE_TYPE_PERMISSIONS` with
 * `SCOPE_TYPE_MODULES` registered. `settled` runs once a test's team and app are there, before anything of them is
 * moved: the Durable Object host cuts the team over to its own object there, which then judges instead of the directory.
 *
 * A change between a caller's read and its write is a family named as it was before that change.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { platformActorId, scopeId, tenantId, type ScopeId, type TenantId } from '@substrat-run/contracts';
import { ulid, type FamilyChild, type ScopeFamily, type ScopeHost, type ScopePair } from '@substrat-run/kernel';
import type { ScopeHostFixture } from './scope-host-suite.js';

const staff = platformActorId.parse(ulid());

export function scopeFamilyContractSuite(
  adapterName: string,
  makeFixture: () => Promise<ScopeHostFixture>,
  opts: { settled?: (t: TenantId) => Promise<void> } = {},
): void {
  describe(`a family moves whole (K-64): ${adapterName}`, () => {
    let fixture: ScopeHostFixture;
    let host: ScopeHost;
    let t: TenantId;
    /** Versions by the script each has: two on `a`, two on none. */
    const v = {} as Record<'a' | 'a2' | 'b' | 'none' | 'none2', string>;
    let slug: string;
    beforeAll(async () => {
      fixture = await makeFixture();
      host = fixture.host;
      t = tenantId.parse(ulid());
      slug = `family-${t.toLowerCase()}`;
      await host.admin.createTenant(staff, { id: t, slug, name: 'A family' });
      await host.admin.registerVertical(staff, { slug, name: 'A family', source: 'builtin' });
      for (const [key, ref] of [['a', 'script-a'], ['a2', 'script-a'], ['b', 'script-b'], ['none', null], ['none2', null]] as const) {
        const id = ulid();
        await host.admin.publishVersion(staff, {
          id, verticalSlug: slug, version: `1.0.${id.toLowerCase()}`, manifestDigest: 'm', permissionDigest: 'p', migrationDigest: 'g', deploymentRef: ref,
        });
        v[key] = id;
      }
      await opts.settled?.(t);
    });
    afterAll(() => fixture.cleanup());

    const made = async (parentScopeId?: ScopeId): Promise<ScopeId> => {
      const s = scopeId.parse(ulid());
      await host.provisionScope(staff, { tenantId: t, scopeId: s, vertical: slug, kind: 'preview', ...(parentScopeId ? { scopeType: 'record', parentScopeId } : {}) });
      return s;
    };
    const rowOf = async (s: ScopeId) => (await host.admin.getScopeRecord(staff, t, s))!;
    const pairOf = async (s: ScopeId): Promise<ScopePair> => {
      const row = await rowOf(s);
      return { servingRef: row.servingRef ?? null, verticalVersionId: row.verticalVersionId ?? null };
    };
    const named = async (s: ScopeId): Promise<FamilyChild> => ({ id: s, status: (await rowOf(s)).status, ...(await pairOf(s)) });
    const bind = (s: ScopeId, version: string, family?: ScopeFamily) => host.admin.bindScopeVersion(staff, t, s, version, family && { family });
    const at = (version: string): ScopePair => ({ servingRef: null, verticalVersionId: version });
    /** An active scope on `version`, and a child beside it: active, or still being set up. */
    const pair = async (version = v.a, child: 'active' | 'provisioning' = 'active') => {
      const parent = await made();
      await bind(parent, version);
      await host.admin.activateScope(staff, t, parent);
      const one = await made(parent);
      await bind(one, version, { parent: at(version) });
      if (child === 'active') await host.admin.activateScope(staff, t, one);
      return { parent, child: one };
    };
    const refused = (message: RegExp) => ({ code: 'conflict', message: expect.stringMatching(message) as string });

    it.each<[string, 'active' | 'provisioning', (w: { child: ScopeId }) => Promise<readonly FamilyChild[] | undefined>, RegExp]>([
      ['did not name', 'active', async () => undefined, /did not look at it/],
      ['named on another version', 'active', async ({ child }) => [{ ...(await named(child)), verticalVersionId: v.a2 }], /changed while the scope was being moved/],
      ['named before it was suspended', 'active', async ({ child }) => {
        const before = await named(child);
        await host.admin.suspendScope(staff, t, child);
        return [before];
      }, /is suspended and changed while/],
      ['named while it is still being set up', 'provisioning', async ({ child }) => [await named(child)], /still being set up.*Make it active, or archive it/],
    ])('refuses to move a parent beside a child the move %s', async (_what, state, children, message) => {
      const w = await pair(v.a, state);
      const family = { children: await children(w) };
      await expect(bind(w.parent, v.b, family)).rejects.toMatchObject(refused(message));
      await expect(host.admin.setScopeServingRef(staff, t, w.parent, 'script-b', { family })).rejects.toMatchObject(refused(message));
      expect([await pairOf(w.parent), await pairOf(w.child)]).toEqual([at(v.a), at(v.a)]);
    });

    it('moves a parent whose children are as they were named, and says that it was judged', async () => {
      const w = await pair();
      const gone = await made(w.parent);
      await host.admin.archiveScope(staff, t, gone); // runs nowhere, so no move looks at it
      const before = await named(w.child);
      await expect(bind(w.parent, v.b, { own: at(v.a), children: [before] })).resolves.toEqual({ family: 'judged' });
      expect(await pairOf(w.parent)).toEqual(at(v.b));
      // The child follows, beside where its parent is now.
      await expect(bind(w.child, v.b, { own: at(v.a), parent: at(v.b) })).resolves.toEqual({ family: 'judged' });
      await expect(host.admin.setScopeServingRef(staff, t, w.parent, 'script-c', { family: { children: [await named(w.child)] } })).resolves.toEqual({ family: 'judged' });
      expect(await pairOf(w.parent)).toEqual({ servingRef: 'script-c', verticalVersionId: v.b });
    });

    it('asks for no family where the script stays, and still holds the write to the scope it was judged on', async () => {
      const [onA, onNone] = [await pair(v.a), await pair(v.none)];
      await bind(onA.parent, v.a2);
      await bind(onNone.parent, v.none2);
      await host.admin.setScopeServingRef(staff, t, onA.parent, 'script-a');
      expect([await pairOf(onA.parent), await pairOf(onNone.parent)]).toEqual([{ servingRef: 'script-a', verticalVersionId: v.a2 }, at(v.none2)]);
      await expect(bind(onNone.parent, v.none, { own: at(v.none) })).rejects.toMatchObject({ code: 'precondition_failed' });
      expect(await pairOf(onNone.parent)).toEqual(at(v.none2));
    });

    it('refuses to move a child whose parent was not named, or is not where it was', async () => {
      const { parent, child } = await pair();
      for (const family of [undefined, { parent: at(v.b) }]) {
        await expect(bind(child, v.b, family)).rejects.toMatchObject(refused(/is a child of .* not where this move found it/));
      }
      expect([await pairOf(parent), await pairOf(child)]).toEqual([at(v.a), at(v.a)]);
    });

    it('makes a child active only beside its parent, where its maker read the parent', async () => {
      const { parent, child } = await pair(v.a, 'provisioning');
      const activate = (on?: ScopePair) => host.admin.activateScope(staff, t, child, on && { parent: on });
      await bind(child, v.b, { parent: at(v.a) });
      await expect(activate()).rejects.toMatchObject(refused(/is on another script than its parent/));
      // Its maker read the parent on the child's script, and it is not there any more: refused in the write.
      await expect(activate(at(v.b))).rejects.toMatchObject({ code: 'precondition_failed' });
      expect((await rowOf(child)).status).toBe('provisioning');
      await bind(child, v.a, { parent: at(v.a) });
      await expect(activate(at(v.a))).resolves.toEqual({ family: 'judged' });
      expect((await rowOf(child)).status).toBe('active');
      expect(await pairOf(parent)).toEqual(at(v.a));
    });

    it('judges a first activation alone: a family that stands apart already comes back as it was', async () => {
      const { parent, child } = await pair();
      await bind(child, v.b, { parent: at(v.a) });
      for (const s of [child, parent]) {
        await host.admin.suspendScope(staff, t, s);
        await host.admin.unsuspendScope(staff, t, s);
        await host.admin.activateScope(staff, t, s);
      }
      await host.admin.archiveScope(staff, t, child);
      await host.admin.unarchiveScope(staff, t, child);
      expect([(await rowOf(parent)).status, (await rowOf(child)).status]).toEqual(['active', 'active']);
      expect([await pairOf(parent), await pairOf(child)]).toEqual([at(v.a), at(v.b)]);
    });
  });
}

import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { platformActorId, scopeId, tenantId, type PlatformActorId, type ScopeId } from '@substrat-run/contracts';
import { isActivationRace, ulid, type ScopeActivationVersion, type ScopeHost } from '@substrat-run/kernel';
import type { AppEnvironmentsFixture } from './app-environments-suite.js';

/** An activation that records the scope's version (`activateScope`'s `version`): both are written, or neither. */
export function scopeActivationContractSuite(adapterName: string, makeFixture: () => Promise<AppEnvironmentsFixture>): void {
  describe(`an activation with the scope's version [${adapterName}]`, () => {
    let fixture: AppEnvironmentsFixture;
    let host: ScopeHost;
    const staff: PlatformActorId = platformActorId.parse(ulid());
    const t = tenantId.parse(ulid());

    beforeAll(async () => {
      fixture = await makeFixture();
      host = fixture.host;
      await host.admin.createTenant(staff, { id: t, slug: `act-${t.toLowerCase()}`, name: 'Activation' });
    });
    afterAll(async () => {
      await fixture.cleanup();
    });

    const serve = (slug: string, versionId: string, ref = `${slug}-serving`) =>
      host.admin.setVerticalServing(staff, slug, { ref, versionId, doClasses: [], migrationTag: 'v1' });
    const row = async (s: ScopeId) => {
      const r = (await host.admin.getScopeRecord(staff, t, s))!;
      return { status: r.status, versionId: r.verticalVersionId ?? null, servingRef: r.servingRef ?? null };
    };
    const moves = async (s: ScopeId) =>
      (await host.admin.auditLog(staff, { scopeId: s })).map((r) => r.action).filter((a) => a === 'bindScopeVersion' || a === 'activateScope').sort();
    /** An app serving its first version in place, a scope recorded on it, and what was read for its activation. */
    const world = async () => {
      const slug = `act-${ulid().toLowerCase()}`;
      await host.admin.registerVertical(staff, { slug, name: 'App', source: 'cli' });
      const version = async (label: string) => {
        const id = ulid();
        await host.admin.publishVersion(staff, { id, verticalSlug: slug, version: label, manifestDigest: 'm', permissionDigest: 'p', migrationDigest: 'g', deploymentRef: null });
        await host.admin.admitVersion(staff, id);
        return id;
      };
      const [v1, v2] = [await version('1.0.0'), await version('1.1.0')];
      const ref = `${slug}-serving`;
      await serve(slug, v1);
      const s = scopeId.parse(ulid());
      await host.provisionScope(staff, { tenantId: t, scopeId: s, vertical: slug });
      const read: ScopeActivationVersion = { versionId: v1, expectedVersionId: null, servingRef: ref, expectedServing: { ref, versionId: v1 } };
      return { slug, v1, v2, ref, s, read };
    };
    type World = Awaited<ReturnType<typeof world>>;
    const activate = (s: ScopeId, version: ScopeActivationVersion) => host.admin.activateScope(staff, t, s, { version });

    it('records both, and leaves the version of a scope that is active already', async () => {
      const { s, v1, v2, ref, read } = await world();
      await activate(s, read);
      expect(await row(s)).toEqual({ status: 'active', versionId: v1, servingRef: ref });
      await activate(s, { ...read, versionId: v2, expectedVersionId: v1 });
      expect((await row(s)).versionId).toBe(v1);
      expect(await moves(s)).toEqual(['activateScope', 'bindScopeVersion']);
    });

    it('replaces the version a scope that never started was given before', async () => {
      const { s, v1, v2, read } = await world();
      await host.admin.bindScopeVersion(staff, t, s, v2);
      await activate(s, { ...read, expectedVersionId: v2 });
      expect(await row(s)).toMatchObject({ status: 'active', versionId: v1 });
    });

    it.each<[string, (w: World) => Promise<unknown>, (w: World) => Partial<ScopeActivationVersion>]>([
      ['a release', (w) => serve(w.slug, w.v2), (w) => ({ versionId: w.v2, expectedServing: { ref: w.ref, versionId: w.v2 } })],
      ['a bind', (w) => host.admin.bindScopeVersion(staff, t, w.s, w.v2), (w) => ({ expectedVersionId: w.v2 })],
      ['a move to another script', (w) => host.admin.setScopeServingRef(staff, t, w.s, `${w.slug}-major-1`),
        (w) => ({ servingRef: `${w.slug}-major-1`, expectedServing: undefined })],
    ])('writes nothing where %s landed since it was read, and lands once it is read again', async (_, landed, again) => {
      const w = await world();
      await landed(w);
      const [before, rows] = [await row(w.s), await moves(w.s)];
      const refused = await activate(w.s, w.read).then(() => null, (e: unknown) => e);
      expect(isActivationRace(refused)).toBe(true);
      expect(await row(w.s)).toEqual(before);
      expect(await moves(w.s)).toEqual(rows);
      const now = { ...w.read, ...again(w) };
      await activate(w.s, now);
      expect(await row(w.s)).toMatchObject({ status: 'active', versionId: now.versionId });
    });

    it('records no version where the activation is refused, nor one of another app', async () => {
      const [w, other] = [await world(), await world()];
      await expect(activate(w.s, { versionId: other.v1, expectedVersionId: null, servingRef: w.ref })).rejects.toMatchObject({ code: 'conflict' });
      await host.admin.archiveScope(staff, t, w.s);
      await expect(activate(w.s, w.read)).rejects.toMatchObject({ code: 'conflict' });
      expect(await row(w.s)).toMatchObject({ status: 'archived', versionId: null });
    });
  });
}

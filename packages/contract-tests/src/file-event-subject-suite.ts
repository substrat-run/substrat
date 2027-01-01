/**
 * Whose a kernel-written file event is (`fileEventClassified`, kernel `file-event-subject.ts`): the
 * record's first named person; else, for a removal, its upload's event (its person, else its uploader when
 * a person), and for any other, the person its own payload names when they acted; else nobody. A classified event is erased with its person, and a strict consumer of
 * the platform's file events reads it whole until then.
 *
 * Over `uploadLinkMod`: a `udoc` row names an owner and a reviewer, in that order, and the module's
 * `attachment.added` consumer parses each `udoc` upload strictly.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  dataSubjectId,
  platformActorId,
  principalId,
  scopeId,
  tenantId,
  type EntityRef,
  type PrincipalId,
  type ScopeId,
  type TenantId,
} from '@substrat-run/contracts';
import { ulid, type ScopeHost } from '@substrat-run/kernel';
import type { ScopeHostFixture } from './scope-host-suite.js';
import { UPL_READ, UPL_WRITE, uploadLinkMod } from './upload-link-module.js';

interface Classed {
  type: string;
  entityId: string;
  piiClass: string;
  subjectId: string | null;
  held: number;
}

const bytes = (text: string): Uint8Array => new TextEncoder().encode(text);

export function fileEventSubjectContractSuite(adapterName: string, makeFixture: () => Promise<ScopeHostFixture>): void {
  describe(`a file event is classified to its record's person, or to the person who acted: ${adapterName}`, () => {
    let fixture: ScopeHostFixture;
    let host: ScopeHost;
    const t: TenantId = tenantId.parse(ulid());
    const s: ScopeId = scopeId.parse(ulid());
    const staff = platformActorId.parse(ulid());
    // Staff of the tenant: holds the write key everywhere. Customers are named on records only.
    const alice: PrincipalId = principalId.parse(ulid());
    const bob: PrincipalId = principalId.parse(ulid());
    const carol = dataSubjectId.parse(ulid());
    const dave = dataSubjectId.parse(ulid());
    const doc = (id: string): EntityRef => ({ entityType: 'udoc', entityId: id });

    const as = () => host.getScope(alice, t, s);
    const files = () => host.attachments(alice, t, s);
    const upload = async (entity: EntityRef, filename = 'a.txt') =>
      (await files()).upload({ entity, filename, contentType: 'text/plain', visibility: 'internal', body: bytes('hello') });
    const classed = async (entityId: string): Promise<Omit<Classed, 'entityId'>[]> =>
      ((await (await as()).invoke<Classed[]>('upl/classed')) as Classed[])
        .filter((e) => e.entityId === entityId)
        .map(({ entityId: _, ...rest }) => ({ ...rest, held: Number(rest.held) }));
    const direct = (type: string, subjectId: string) => ({ type, piiClass: 'direct', subjectId, held: 1 });

    beforeAll(async () => {
      fixture = await makeFixture();
      host = fixture.host;
      host.registerModule(uploadLinkMod);
      await host.admin.createTenant(staff, { id: t, slug: `fes-${t.toLowerCase()}`, name: 'File event subjects' });
      await host.admin.grantEntitlement(staff, t, 'upl');
      await host.provisionScope(staff, { tenantId: t, scopeId: s, vertical: 'upl-vertical' });
      await host.admin.activateScope(staff, t, s);
      await host.provisionBlobStore(staff, { tenantId: t, vertical: 'upl-vertical', binding: 'ATTACHMENTS' });
      await host.admin.defineRole(staff, t, { key: 'owner', permissions: [UPL_READ, UPL_WRITE], source: 'vertical' });
      await host.admin.assignRole(staff, { principalId: alice, roleKey: 'owner', node: { tenantId: t, scopeId: null } });
      await host.admin.assignRole(staff, { principalId: bob, roleKey: 'owner', node: { tenantId: t, scopeId: null } });
    });

    afterAll(async () => {
      await fixture.cleanup();
    });

    it("names the record's first named person whoever uploads, the uploader on a record naming nobody, and a link's minter likewise", async () => {
      await (await as()).invoke('upl/doc', { id: 'both', owner: carol, reviewer: dave });
      await (await as()).invoke('upl/doc', { id: 'reviewed', owner: null, reviewer: dave });
      // `bare` has no row: a record that names nobody, or one the app keeps elsewhere.
      await upload(doc('both'));
      await upload(doc('reviewed'));
      const own = await upload(doc('bare'));
      await (await as()).invoke('upl/mint', { entity: doc('both') });
      await (await as()).invoke('upl/mint-download', { attachmentId: own.id });

      expect(await classed('both')).toEqual([direct('attachment.added', carol), direct('attachment.upload-link-minted', carol)]);
      expect(await classed('reviewed')).toEqual([direct('attachment.added', dave)]);
      expect(await classed('bare')).toEqual([direct('attachment.added', alice), direct('attachment.download-link-minted', alice)]);
    });

    it('classifies a redeemed upload as the record names it, else as its minter', async () => {
      if (!host.redeemUploadLink) return;
      await (await as()).invoke('upl/doc', { id: 'linked', owner: carol });
      for (const id of ['linked', 'unlinked']) {
        const minted = await (await as()).invoke<{ secret: string }>('upl/mint', { entity: doc(id) });
        await host.redeemUploadLink(t, s, minted.secret, { entity: doc(id), filename: 'up.txt', contentType: 'text/plain', body: bytes('hi') });
      }
      // The anonymous uploader is nobody the platform knows; the write is made as the link's minter.
      expect((await classed('linked')).map((e) => [e.type, e.subjectId])).toEqual([
        ['attachment.upload-link-minted', carol],
        ['attachment.added', carol],
        ['attachment.upload-link-redeemed', carol],
      ]);
      expect((await classed('unlinked')).map((e) => e.subjectId)).toEqual([alice, alice, alice]);
    });

    it("classifies a removal at its own moment: after its record is gone, to the person its upload was classified to, never the remover", async () => {
      await (await as()).invoke('upl/doc', { id: 'gone', owner: carol });
      const file = await upload(doc('gone'));
      await (await as()).invoke('upl/drop-doc', { id: 'gone' });
      // Another staff member removes it: the record names nobody now, and its upload was carol's.
      await (await host.attachments(bob, t, s)).remove(file.id);
      expect(await classed('gone')).toEqual([direct('attachment.added', carol), direct('attachment.removed', carol)]);
    });

    it("erases the person's file events and leaves everyone else's, after a strict consumer read them whole", async () => {
      await (await as()).invoke('upl/doc', { id: 'erased', owner: carol });
      const theirs = await upload(doc('erased'), 'theirs.txt');
      const others = await upload(doc('kept'), 'others.txt');
      // Delivered at once, before any erasure: the consumer parsed both.
      const seen = await (await as()).invoke<{ attachmentId: string }[]>('upl/seen');
      expect(seen.map((r) => r.attachmentId)).toEqual(expect.arrayContaining([theirs.id, others.id]));

      await host.admin.shredSubject(staff, t, s, carol);

      for (const e of await classed('erased')) expect(e).toMatchObject({ piiClass: 'direct', subjectId: carol, held: 0 });
      expect(await classed('kept')).toEqual([direct('attachment.added', alice)]);
      // The file itself is not erased by a subject erasure (kernel-design §13.1): its row and bytes stay.
      expect((await (await files()).list(doc('erased'))).map((f) => f.id)).toEqual([theirs.id]);
    });
  });
}

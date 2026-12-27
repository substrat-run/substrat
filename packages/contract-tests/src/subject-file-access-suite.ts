/**
 * Subject access reads the file events that are a person's and not keyed to them (kernel
 * `subject-access.ts`, sources (a) and (b)), on every adapter:
 *
 * - (a) a file event on one of the person's records that is keyed to someone else, read whole;
 * - (b) a file event naming the person as uploader or minter on a record not matched to them (another
 *   person's, or one whose row is gone or whose entity has no single-column key): the person's own act, the file's facts and the record's TYPE, never the record's id or its people.
 *
 * And the other side of (b): the person whose record it is reads the event as their own, keyed to
 * them, with the uploader's id as the payload recorded it (the package masks it, control-plane-api).
 *
 * Over `uploadLinkMod`: a `udoc` row names an owner and a reviewer, in that order, so an upload to it
 * is the owner's event (`fileEventSubjectContractSuite`).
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
  type SubjectEvent,
  type SubjectFileEvent,
  type SubjectScan,
  type TenantId,
} from '@substrat-run/contracts';
import { ulid, type ScopeHost } from '@substrat-run/kernel';
import type { ScopeHostFixture } from './scope-host-suite.js';
import { UPL_READ, UPL_WRITE, uploadLinkMod } from './upload-link-module.js';

const bytes = (text: string): Uint8Array => new TextEncoder().encode(text);

interface Walked {
  events: SubjectEvent[];
  fileEvents: SubjectFileEvent[];
  scans: SubjectScan[];
  pages: number;
}

export function subjectFileAccessContractSuite(adapterName: string, makeFixture: () => Promise<ScopeHostFixture>): void {
  describe(`subject access reads the file events that are a person's and not keyed to them: ${adapterName}`, () => {
    let fixture: ScopeHostFixture;
    let host: ScopeHost;
    const t: TenantId = tenantId.parse(ulid());
    const s: ScopeId = scopeId.parse(ulid());
    const staff = platformActorId.parse(ulid());
    // Staff of the tenant, uploading to customers' records. Customers are named on records only.
    const alice: PrincipalId = principalId.parse(ulid());
    const carol = dataSubjectId.parse(ulid());
    const dave = dataSubjectId.parse(ulid());
    const doc = (id: string): EntityRef => ({ entityType: 'udoc', entityId: id });
    const ids: Record<string, string> = {};

    const as = () => host.getScope(alice, t, s);
    const upload = async (entity: EntityRef, filename: string) =>
      (await host.attachments(alice, t, s)).upload({ entity, filename, contentType: 'text/plain', visibility: 'internal', body: bytes('hello') });
    const walk = async (subject: string, limit?: number): Promise<Walked> => {
      const out: Walked = { events: [], fileEvents: [], scans: [], pages: 0 };
      let cursor: string | undefined;
      do {
        const page = await host.admin.readSubject(staff, t, s, subject, { ...(cursor ? { cursor } : {}), ...(limit ? { limit } : {}) });
        out.pages += 1;
        out.events.push(...page.events);
        out.fileEvents.push(...(page.fileEvents ?? []));
        out.scans.push(...(page.scans ?? []));
        cursor = page.nextCursor ?? undefined;
      } while (cursor);
      return out;
    };

    beforeAll(async () => {
      fixture = await makeFixture();
      host = fixture.host;
      host.registerModule(uploadLinkMod);
      await host.admin.createTenant(staff, { id: t, slug: `sfa-${t.toLowerCase()}`, name: 'Subject file access' });
      await host.admin.grantEntitlement(staff, t, 'upl');
      await host.provisionScope(staff, { tenantId: t, scopeId: s, vertical: 'upl-vertical' });
      await host.admin.activateScope(staff, t, s);
      await host.provisionBlobStore(staff, { tenantId: t, vertical: 'upl-vertical', binding: 'ATTACHMENTS' });
      await host.admin.defineRole(staff, t, { key: 'owner', permissions: [UPL_READ, UPL_WRITE], source: 'vertical' });
      await host.admin.assignRole(staff, { principalId: alice, roleKey: 'owner', node: { tenantId: t, scopeId: null } });
      // `shared` is dave's first and carol's second: its file events are dave's.
      await (await as()).invoke('upl/doc', { id: 'shared', owner: dave, reviewer: carol });
      await (await as()).invoke('upl/doc', { id: 'daves', owner: dave });
      ids['shared'] = (await upload(doc('shared'), 'minutes.txt')).id;
      const forDave = await upload(doc('daves'), 'for-dave.txt');
      ids['daves'] = forDave.id;
      await (await as()).invoke('upl/mint-download', { attachmentId: forDave.id });
      // On a record that names nobody: alice's own event, keyed to her.
      ids['bare'] = (await upload(doc('bare'), 'own.txt')).id;
    });

    afterAll(async () => {
      await fixture.cleanup();
    });

    it("lists a file event on the person's record that is keyed to someone else, whole", async () => {
      const read = await walk(carol);
      expect(read.events).toEqual([]);
      expect(read.fileEvents).toEqual([
        expect.objectContaining({
          via: 'record',
          type: 'attachment.added',
          entity: doc('shared'),
          subjectId: dave,
          payload: expect.objectContaining({ attachment: expect.objectContaining({ filename: 'minutes.txt' }) }),
          // Classified to dave, whom the record names too: its file name is for the controller to judge.
          review: 'file-name',
        }),
      ]);
      expect(read.scans.map((x) => [x.source, x.done])).toEqual([['record-files', true], ['named-files', true], ['runs', true], ['requests', true]]);
    });

    it("lists the person's acts on other people's records as the act, the file and the record's type only", async () => {
      const read = await walk(alice);
      expect(read.events.map((e) => [e.type, e.entity.entityId])).toEqual([['attachment.added', 'bare']]);
      expect(read.fileEvents).toEqual([
        {
          via: 'named', id: expect.any(String), type: 'attachment.added', occurredAt: expect.any(String), entityType: 'udoc',
          onAnotherRecord: true, role: 'uploader', piiClass: 'direct', review: 'file-name',
          file: { attachmentId: ids['shared'], filename: 'minutes.txt', contentType: 'text/plain', size: 5, sha256: expect.any(String) },
        },
        {
          via: 'named', id: expect.any(String), type: 'attachment.added', occurredAt: expect.any(String), entityType: 'udoc',
          onAnotherRecord: true, role: 'uploader', piiClass: 'direct', review: 'file-name',
          file: { attachmentId: ids['daves'], filename: 'for-dave.txt', contentType: 'text/plain', size: 5, sha256: expect.any(String) },
        },
        {
          via: 'named', id: expect.any(String), type: 'attachment.download-link-minted', occurredAt: expect.any(String), entityType: 'udoc',
          onAnotherRecord: true, role: 'minter', piiClass: 'direct', file: { attachmentId: ids['daves'] },
        },
      ]);
      // Never the other record's id, nor the people it names.
      const text = JSON.stringify(read.fileEvents);
      for (const hidden of ['shared', 'daves', carol, dave]) expect(text).not.toContain(hidden);
    });

    it("gives the record's person the upload as their own event, with the uploader's id as recorded", async () => {
      const read = await walk(dave);
      expect(read.events.map((e) => [e.type, e.entity.entityId])).toEqual([
        ['attachment.added', 'shared'],
        ['attachment.added', 'daves'],
        ['attachment.download-link-minted', 'daves'],
      ]);
      expect(read.events[0]!.payload).toEqual(expect.objectContaining({ attachment: expect.objectContaining({ createdBy: alice }) }));
      expect(read.fileEvents).toEqual([]);
    });

    it('reads the same whatever the page size, every page that walks saying how far it got', async () => {
      const whole = await walk(alice);
      const paged = await walk(alice, 1);
      expect(paged.pages).toBeGreaterThan(whole.pages);
      expect(paged.fileEvents).toEqual(whole.fileEvents);
      expect(paged.events).toEqual(whole.events);
      expect(paged.scans.filter((x) => x.source === 'named-files').at(-1)).toEqual(expect.objectContaining({ done: true }));
    });

    it('shows an erased person what is left of their events, marked erased, never as nothing held', async () => {
      await host.admin.shredSubject(staff, t, s, dave);
      const read = await walk(dave);
      expect(read.events.map((e) => [e.type, e.erased, e.payload])).toEqual([
        ['attachment.added', true, null],
        ['attachment.added', true, null],
        ['attachment.download-link-minted', true, null],
      ]);
      // Carol's record still holds the event, emptied with dave: listed, and marked erased.
      expect((await walk(carol)).fileEvents).toEqual([expect.objectContaining({ via: 'record', erased: true, payload: null })]);
      // Alice's acts on dave's records were emptied with him, so no payload names her any more. The
      // envelope's actor still holds her id, which no source of this read lists.
      expect((await walk(alice)).fileEvents).toEqual([]);
    });
  });
}

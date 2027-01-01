/**
 * Subject access reads the stored requests about the person (kernel `subject-requests.ts`, source (d)),
 * on every adapter: the `send-email` and `connect-link-send` intents whose payload's `subjectId` is
 * theirs, decided by what each row STORES. Nothing that signs someone in or acts for them reaches a
 * page: a mail its sender marked is withheld while its row holds the message, whatever the row's state;
 * a cleared one says it was cleared; an erased one says it was erased; every web address shown is
 * replaced. What a row holds and its entry does not show is named, never shown. An entry that shows
 * free text is marked for review. A request with no `subjectId`, or another person's, is not found.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  dataSubjectId,
  platformActorId,
  principalId,
  scopeId,
  tenantId,
  type PlatformRequestId,
  type ScopeId,
  type SubjectStoredRequest,
  type TenantId,
} from '@substrat-run/contracts';
import { ulid, type ScopeHost } from '@substrat-run/kernel';
import type { ScopeHostFixture } from './scope-host-suite.js';
import { sreqMod } from './subject-request-module.js';


export function subjectRequestAccessContractSuite(adapterName: string, makeFixture: () => Promise<ScopeHostFixture>): void {
  describe(`subject access reads the stored requests about the person: ${adapterName}`, () => {
    let fixture: ScopeHostFixture;
    let host: ScopeHost;
    const t: TenantId = tenantId.parse(ulid());
    const s: ScopeId = scopeId.parse(ulid());
    const staff = platformActorId.parse(ulid());
    const app = principalId.parse(ulid());
    const eve = dataSubjectId.parse(ulid());
    const fay = dataSubjectId.parse(ulid());
    const ids: Record<string, PlatformRequestId> = {};

    const mail = async (input: Record<string, unknown>) =>
      (await (await host.getScope(app, t, s)).invoke('sreq/mail', { subject: 'Your order', html: '<p>x</p>', text: 'x', ...input })) as PlatformRequestId;
    const walk = async (subject: string, limit?: number): Promise<SubjectStoredRequest[]> => {
      const out: SubjectStoredRequest[] = [];
      let cursor: string | undefined;
      do {
        const page = await host.admin.readSubject(staff, t, s, subject, { ...(cursor ? { cursor } : {}), ...(limit ? { limit } : {}) });
        out.push(...(page.requests ?? []));
        cursor = page.nextCursor ?? undefined;
      } while (cursor);
      return out;
    };
    const byId = (read: SubjectStoredRequest[], key: string) => read.find((r) => r.id === ids[key]);

    beforeAll(async () => {
      fixture = await makeFixture();
      host = fixture.host;
      host.registerModule(sreqMod);
      await host.admin.createTenant(staff, { id: t, slug: `sreq-${t.toLowerCase()}`, name: 'Subject requests' });
      await host.admin.grantEntitlement(staff, t, 'sreq');
      await host.provisionScope(staff, { tenantId: t, scopeId: s, vertical: 'sreq-vertical' });
      await host.admin.activateScope(staff, t, s);
      const inAnHour = new Date(Date.now() + 60 * 60_000).toISOString();
      ids['plain'] = await mail({
        to: 'eve@example.test', subject: 'Order at HTTPS://shop.example.test/o/1', text: 'See www.shop.example.test/o/1?t=abc or shop.example.test/help.',
        fromName: 'Shop http://shop.example.test', subjectId: eve,
      });
      ids['marked'] = await mail({ to: 'eve@example.test', text: 'Your code is 123456', subjectId: eve, clearOnSettle: true });
      ids['expiring'] = await mail({ to: 'eve@example.test', text: 'Sign in: https://shop.example.test/s?k=1', subjectId: eve, expiresAt: inAnHour });
      ids['cleared'] = await mail({ to: 'eve@example.test', text: 'Reset: https://shop.example.test/r?k=2', subjectId: eve, clearOnSettle: true });
      ids['refused'] = await mail({ to: 'eve@example.test', subjectId: eve });
      ids['link'] = (await (await host.getScope(app, t, s)).invoke('sreq/link', {
        provider: 'fortnox', to: 'eve@example.test', subject: 'Connect your books', message: 'Approve at the provider.', subjectId: eve,
        returnUrl: 'https://shop.example.test/back', subjectRef: 'books-ref-1',
      })) as PlatformRequestId;
      ids['nobody'] = await mail({ to: 'eve@example.test' });
      ids['fay'] = await mail({ to: 'fay@example.test', subjectId: fay });
      await host.settlePlatformRequest(t, s, ids['expiring'], { status: 'done' });
      await host.settlePlatformRequest(t, s, ids['cleared'], { status: 'done' });
      await host.settlePlatformRequest(t, s, ids['refused'], { status: 'failed', lastError: 'refused, see https://provider.example.test/why' });
    });

    afterAll(async () => {
      await fixture.cleanup();
    });

    it('shows an unmarked mail with every web address withheld, and never another person’s or an unnamed request', async () => {
      const read = await walk(eve);
      expect(read.map((r) => r.id).sort()).toEqual(['plain', 'marked', 'expiring', 'cleared', 'refused', 'link'].map((k) => ids[k]).sort());
      expect(byId(read, 'plain')).toEqual({
        id: ids['plain'], kind: 'send-email', status: 'pending', attempts: 0, requestedAt: expect.any(String), settledAt: null,
        content: 'shown', to: 'eve@example.test', fromName: 'Shop [link withheld]', review: 'message', lastError: null,
        subject: 'Order at [link withheld]', text: 'See [link withheld] or [link withheld].', notShown: ['html'],
      });
      expect(JSON.stringify(read)).not.toContain('<p>');
      expect(await walk(fay)).toEqual([expect.objectContaining({ id: ids['fay'] })]);
    });

    it('withholds a marked mail while its row holds the message, and says of a settled one that it was cleared', async () => {
      const read = await walk(eve);
      expect(byId(read, 'marked')).toEqual(expect.objectContaining({ status: 'pending', content: 'withheld', to: 'eve@example.test', review: 'message' }));
      // Every settled mail is cleared, marked or not.
      expect(byId(read, 'expiring')).toEqual(expect.objectContaining({ status: 'done', content: 'cleared' }));
      expect(byId(read, 'refused')).toEqual(expect.objectContaining({ status: 'failed', content: 'cleared' }));
      expect(byId(read, 'cleared')).toEqual(expect.objectContaining({ status: 'done', content: 'cleared', to: 'eve@example.test' }));
      // The clear took the HTML part with the rest of the message, so nothing is named as held.
      expect(byId(read, 'cleared')).not.toHaveProperty('notShown');
      expect(byId(read, 'marked')).toEqual(expect.objectContaining({ notShown: ['html'] }));
      for (const key of ['marked', 'expiring', 'cleared']) {
        expect(byId(read, key)).not.toHaveProperty('text');
        expect(byId(read, key)).not.toHaveProperty('subject');
      }
      expect(JSON.stringify(read)).not.toContain('123456');
      expect(JSON.stringify(read)).not.toContain('k=');
    });

    it("shows a connect link request's own words and says its link is not stored, and withholds an error's web address", async () => {
      const read = await walk(eve);
      expect(byId(read, 'link')).toEqual(expect.objectContaining({
        kind: 'connect-link-send', content: 'shown', subject: 'Connect your books', text: 'Approve at the provider.', linkNotStored: true,
        notShown: ['return-address', 'subject-ref'], review: 'message',
      }));
      expect(JSON.stringify(read)).not.toContain('books-ref-1');
      expect(JSON.stringify(read)).not.toContain('/back');
      expect(byId(read, 'refused')).toEqual(expect.objectContaining({ status: 'failed', lastError: 'refused, see [link withheld]' }));
    });

    it('reads the same whatever the page size', async () => {
      expect(await walk(eve, 1)).toEqual(await walk(eve));
    });

    it('shows an erased person their requests as erased, never as nothing held', async () => {
      await host.admin.shredSubject(staff, t, s, eve);
      const read = await walk(eve);
      expect(read.length).toBe(6);
      for (const r of read) {
        expect(r.content).toBe('erased');
        expect(r).not.toHaveProperty('to');
        expect(r).not.toHaveProperty('notShown');
        // An error is free text, so an entry that shows one is marked; one that shows none is not.
        expect(r.review).toBe(r.lastError === null ? undefined : 'message');
      }
      expect(read.some((r) => r.lastError !== null)).toBe(true);
    });
  });
}

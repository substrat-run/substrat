/**
 * #37: a subject erasure the platform owes is held before anything is erased, kept one attempt on per
 * try still refused, and settled when it lands or meets a real no. This suite holds both adapters'
 * ledger to the contract the erasure route and its retry are written against:
 *
 * - a hold is not due before the first rung, and a second hold keeps the row as it stands;
 * - a try still owed counts up and moves the next try up the ladder, with an admin row;
 * - a settle removes the row, with an admin row only when the row had been tried before;
 * - the actors a request named come back to the retry as they were held, an empty list included;
 * - a hold of a row owed for the sign-in mark alone owes the whole erasure again, and a try of the mark alone
 *   records nothing over a row that is not owed for that alone;
 * - the tenant's list carries what it is owed at its scopes and at its masters' dependents;
 * - one tenant's due read answers that tenant's rows only, and of two starters claiming a row read
 *   at the same `next_at`, one has it, the try is counted and the row moves to the claimed rung.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { platformActorId, scopeId, tenantId, type TenantId } from '@substrat-run/contracts';
import { DEPENDENT_ERASURE_RETRY_MS, ERASE_MARK_OWED_REASON, rewindErasureRefusal, ulid, type ScopeHost } from '@substrat-run/kernel';
import type { ScopeHostFixture } from './scope-host-suite.js';

const later = (ms: number) => new Date(Date.now() + ms).toISOString();

export function owedErasureContractSuite(name: string, makeFixture: () => Promise<ScopeHostFixture>) {
  describe(`${name}: a subject erasure the platform owes is kept until it lands (#37)`, () => {
    let fixture: ScopeHostFixture;
    let host: ScopeHost;
    const staff = platformActorId.parse(ulid());
    let tenant: TenantId;

    beforeAll(async () => {
      fixture = await makeFixture();
      host = fixture.host;
      tenant = tenantId.parse(ulid());
      await host.admin.createTenant(staff, { id: tenant, slug: `owed-${ulid().toLowerCase()}`, name: 'Owed' });
    });
    afterAll(async () => fixture?.cleanup());

    const triesOf = async (subject: string) =>
      (await host.admin.auditLog(staff, { tenantId: tenant, action: 'subjectShredOwed' }))
        .filter((e) => (e.after as { subjectId?: string }).subjectId === subject)
        .map((e) => e.after);

    it('holds, counts each try still owed up the ladder, and settles with the tries on the log', async () => {
      const scope = scopeId.parse(ulid());
      const subject = ulid();
      const due = async (at: string) => (await host.admin.dueOwedErasures!(staff, at, 100)).filter((o) => o.subjectId === subject);

      const held = await host.admin.holdOwedErasure!(staff, tenant, scope, subject, null);
      expect(held).toMatchObject({ tenantId: tenant, scopeId: scope, subjectId: subject, attempts: 0, actors: null });
      expect(await due(later(DEPENDENT_ERASURE_RETRY_MS / 2))).toEqual([]);
      expect(await due(later(DEPENDENT_ERASURE_RETRY_MS + 60_000))).toMatchObject([{ attempts: 0 }]);

      const first = await host.admin.recordOwedErasure!(staff, tenant, scope, subject, { outcome: 'owed', reason: '409: held', actors: null });
      expect(first).toMatchObject({ attempts: 1, firstAt: held.firstAt, reason: '409: held' });
      expect(await host.admin.holdOwedErasure!(staff, tenant, scope, subject, null)).toMatchObject({ attempts: 1, firstAt: held.firstAt });
      const second = await host.admin.recordOwedErasure!(staff, tenant, scope, subject, { outcome: 'owed', reason: '502: away', actors: null });
      expect(Date.parse(second!.nextAt) - Date.parse(first!.nextAt)).toBeGreaterThanOrEqual(DEPENDENT_ERASURE_RETRY_MS);
      expect((await host.admin.owedErasures!(staff, tenant)).erasures.filter((e) => e.subjectId === subject)).toEqual([
        { tenantId: tenant, scopeId: scope, subjectId: subject, attempts: 2, firstAt: held.firstAt, nextAt: second!.nextAt, reason: '502: away' },
      ]);

      expect(await host.admin.recordOwedErasure!(staff, tenant, scope, subject, { outcome: 'done' })).toBeNull();
      expect(await due(later(365 * 24 * 60 * 60_000))).toEqual([]);
      expect(await triesOf(subject)).toEqual([
        { subjectId: subject, outcome: 'owed', attempts: 1, nextAt: first!.nextAt, reason: '409: held' },
        { subjectId: subject, outcome: 'owed', attempts: 2, nextAt: second!.nextAt, reason: '502: away' },
        { subjectId: subject, outcome: 'done', attempts: 3 },
      ]);
    });

    it('a first try that lands logs nothing, a settle without erasing always logs, and the actors come back as they were held', async () => {
      const scope = scopeId.parse(ulid());
      const [landed, refused, named, none] = [ulid(), ulid(), ulid(), ulid()];
      await host.admin.holdOwedErasure!(staff, tenant, scope, landed, null);
      await host.admin.recordOwedErasure!(staff, tenant, scope, landed, { outcome: 'done' });
      expect(await triesOf(landed)).toEqual([]);
      // Settled with its scope gone on the first try: logged, so a status read answers no earlier receipt for it.
      await host.admin.holdOwedErasure!(staff, tenant, scope, refused, null);
      await host.admin.recordOwedErasure!(staff, tenant, scope, refused, { outcome: 'refused', reason: 'scope gone' });
      expect(await triesOf(refused)).toEqual([expect.objectContaining({ subjectId: refused, outcome: 'refused', attempts: 1 })]);

      expect(await host.admin.holdOwedErasure!(staff, tenant, scope, named, ['actor-a', 'actor-b'])).toMatchObject({ actors: ['actor-a', 'actor-b'] });
      expect(await host.admin.holdOwedErasure!(staff, tenant, scope, none, [])).toMatchObject({ actors: [] });
      const owed = (await host.admin.owedErasures!(staff, tenant)).erasures.map((e) => e.subjectId);
      expect(owed).toEqual(expect.arrayContaining([named, none]));
      expect(owed).not.toEqual(expect.arrayContaining([landed]));
      expect(owed).not.toEqual(expect.arrayContaining([refused]));
    });

    it('keeps the actors an erasure finds beside those a request named, through every try and hold, and never as named', async () => {
      const scope = scopeId.parse(ulid());
      const subject = ulid();
      const hold = (actors: string[] | null, found?: string[]) => host.admin.holdOwedErasure!(staff, tenant, scope, subject, actors, found);
      const row = async () => (await host.admin.dueOwedErasures!(staff, later(365 * 24 * 60 * 60_000), 1000, tenant)).find((d) => d.subjectId === subject);
      expect(await hold(null)).not.toHaveProperty('found');
      expect(await hold(null, ['a'])).toMatchObject({ actors: null, found: ['a'], attempts: 0 });
      expect(await hold(null, ['b', 'a'])).toMatchObject({ actors: null, found: ['a', 'b'] });
      const record = (actors: string[] | null, found?: string[]) =>
        host.admin.recordOwedErasure!(staff, tenant, scope, subject, { outcome: 'owed', reason: '503: away', actors, ...(found ? { found } : {}) });
      expect(await record(null)).toMatchObject({ actors: null, found: ['a', 'b'] });
      expect(await record(['n'], ['c'])).toMatchObject({ actors: ['n'], found: ['a', 'b', 'c'] });
      expect(await hold(null)).toMatchObject({ actors: ['n'], found: ['a', 'b', 'c'] });
      expect(await row()).toMatchObject({ actors: ['n'], found: ['a', 'b', 'c'] });
      const [listed] = (await host.admin.owedErasures!(staff, tenant)).erasures.filter((e) => e.subjectId === subject);
      expect(Object.keys(listed!)).not.toEqual(expect.arrayContaining(['found']));
      expect(JSON.stringify(await triesOf(subject))).not.toContain('"a"');
    });

    it('owes the whole erasure again where a hold finds a row owed for the mark alone, and lets no try of the mark over it', async () => {
      const scope = scopeId.parse(ulid());
      const subject = ulid();
      const reason = `${ERASE_MARK_OWED_REASON} 'old' (no-answer)`;
      const record = (attempt: Parameters<NonNullable<ScopeHost['admin']['recordOwedErasure']>>[4]) =>
        host.admin.recordOwedErasure!(staff, tenant, scope, subject, attempt);
      await host.admin.holdOwedErasure!(staff, tenant, scope, subject, null);
      const marking = await record({ outcome: 'owed', reason, actors: null });
      // The ledger and the log as this host keeps them; the scope was never provisioned, so it has no tombstones.
      const admin = {
        auditLog: host.admin.auditLog.bind(host.admin),
        owedErasures: host.admin.owedErasures!.bind(host.admin),
        listShreddedSubjects: async () => ({ subjects: [], nextCursor: null }),
      };
      const rewind = () => rewindErasureRefusal({ admin, actor: staff, tenantId: tenant, scopeId: scope, takenAt: later(0) });
      // Waiting for the mark alone holds no rewind back; the hold does.
      expect(await rewind()).toBeNull();
      const held = await host.admin.holdOwedErasure!(staff, tenant, scope, subject, null);
      expect(held).toEqual({ ...marking, reason: 'not asked yet' });
      expect(await rewind()).not.toBeNull();
      expect(await record({ outcome: 'done', markOnly: true })).toEqual(held);
      expect(await record({ outcome: 'owed', reason, actors: null, markOnly: true })).toEqual(held);
      expect(await triesOf(subject)).toHaveLength(1);
      // A row still owed for the mark alone is the try's to settle.
      await record({ outcome: 'owed', reason, actors: null });
      expect(await record({ outcome: 'done', markOnly: true })).toBeNull();
    });

    it("reads one tenant's due rows, and gives a row read once to one claim of two", async () => {
      const other = tenantId.parse(ulid());
      await host.admin.createTenant(staff, { id: other, slug: `owed-${ulid().toLowerCase()}`, name: 'Owed other' });
      const scope = scopeId.parse(ulid());
      const subject = ulid();
      const held = await host.admin.holdOwedErasure!(staff, other, scope, subject, null);
      await host.admin.holdOwedErasure!(staff, tenant, scopeId.parse(ulid()), ulid(), null);
      const at = later(DEPENDENT_ERASURE_RETRY_MS + 60_000);
      expect(await host.admin.dueOwedErasures!(staff, at, 100, other)).toEqual([held]);

      const until = later(3 * DEPENDENT_ERASURE_RETRY_MS);
      const claims = await Promise.all([
        host.admin.claimOwedErasure!(staff, other, scope, subject, held.nextAt, until),
        host.admin.claimOwedErasure!(staff, other, scope, subject, held.nextAt, until),
      ]);
      expect(claims.sort()).toEqual([false, true]);
      // Claimed: the try is counted, it is not due before its rung, and its first ask is as it was.
      expect(await host.admin.dueOwedErasures!(staff, at, 100, other)).toEqual([]);
      expect(await host.admin.dueOwedErasures!(staff, until, 100, other)).toEqual([{ ...held, attempts: 1, nextAt: until }]);
    });

    it("lists the dependents a tenant's masters are owed beside its own", async () => {
      const subject = ulid();
      const scope = scopeId.parse(ulid());
      await host.admin.holdDependentErasures!(staff, tenant, subject, [{ vertical: 'notes', scopeId: scope }]);
      expect((await host.admin.owedErasures!(staff, tenant)).dependents.filter((d) => d.subjectId === subject)).toEqual([
        { tenantId: tenant, subjectId: subject, vertical: 'notes', scopeId: scope, attempts: 0, firstAt: expect.any(String), nextAt: expect.any(String), reason: 'not asked yet' },
      ]);
    });
  });
}

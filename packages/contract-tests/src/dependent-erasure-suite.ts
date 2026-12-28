/**
 * K-63 (#3624): an erasure at a master reaches every dependent, and one not reached is kept and
 * asked again until it answers. This suite holds both adapters' ledger to the one contract the
 * kernel's fan-out (`reachDependents`, `retryOwedDependentErasures`) is written against:
 *
 * - an `outstanding` dependent is kept, is not due before its next try, and its attempts count up;
 * - an `erased` one leaves the ledger, so it is never asked again;
 * - every attempt leaves an `eraseAtDependents` admin row with its outcomes;
 * - and, through the kernel's retry, a dependent is reported erased only once its door answered;
 * - a due row is claimed by one of two starters at once, and its try is counted once (K-69).
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { platformActorId, scopeId, tenantId, type DependentErasure, type ScopeId, type TenantId } from '@substrat-run/contracts';
import { DEPENDENT_ERASURE_RETRY_MS, dependentErasureClaimUntil, retryOwedDependentErasures, ulid, type ScopeHost } from '@substrat-run/kernel';
import type { ScopeHostFixture } from './scope-host-suite.js';

const later = (ms: number) => new Date(Date.now() + ms).toISOString();

export function dependentErasureContractSuite(name: string, makeFixture: () => Promise<ScopeHostFixture>) {
  describe(`${name}: an erasure owed to a dependent is kept until its door answers (K-63)`, () => {
    let fixture: ScopeHostFixture;
    let host: ScopeHost;
    const staff = platformActorId.parse(ulid());
    let tenant: TenantId;
    const notesA = scopeId.parse(ulid());
    const notesB = scopeId.parse(ulid());

    beforeAll(async () => {
      fixture = await makeFixture();
      host = fixture.host;
      tenant = tenantId.parse(ulid());
      await host.admin.createTenant(staff, { id: tenant, slug: `dependents-${ulid().toLowerCase()}`, name: 'Dependents' });
    });
    afterAll(async () => fixture?.cleanup());

    it('keeps an outstanding dependent until it is due, lets an erased one go, and logs both', async () => {
      const subject = ulid();
      const outcomes: DependentErasure[] = [
        { vertical: 'notes', scopeId: notesA, outcome: 'outstanding', attempts: 1, error: 'no deployment serves the scope' },
        { vertical: 'notes', scopeId: notesB, outcome: 'erased', logins: 2, seats: 1, attempts: 1 },
      ];
      await host.admin.recordDependentErasures!(staff, tenant, subject, outcomes);

      const mine = async (at: string) => (await host.admin.dueDependentErasures!(staff, at, 100)).filter((o) => o.subjectId === subject);
      expect(await mine(later(DEPENDENT_ERASURE_RETRY_MS / 2))).toEqual([]);
      expect(await mine(later(DEPENDENT_ERASURE_RETRY_MS + 60_000))).toEqual([
        { tenantId: tenant, subjectId: subject, vertical: 'notes', scopeId: notesA, attempts: 1, nextAt: expect.any(String) },
      ]);

      const rows = (await host.admin.auditLog(staff, { tenantId: tenant })).filter((e) => e.action === 'eraseAtDependents');
      expect(rows.at(-1)!.after).toEqual({ subjectId: subject, dependents: outcomes });
    });

    it('holds a dependent as owed before it is asked, due at the first retry so no starter asks beside the request, and a second hold keeps what it already owed', async () => {
      const subject = ulid();
      const scope: ScopeId = scopeId.parse(ulid());
      await host.admin.holdDependentErasures!(staff, tenant, subject, [{ vertical: 'notes', scopeId: scope }]);
      const owed = async () => (await host.admin.dueDependentErasures!(staff, later(1_000), 100)).filter((o) => o.subjectId === subject);
      expect(await owed()).toEqual([]);
      expect(
        (await host.admin.dueDependentErasures!(staff, later(DEPENDENT_ERASURE_RETRY_MS + 60_000), 100)).filter((o) => o.subjectId === subject),
      ).toEqual([{ tenantId: tenant, subjectId: subject, vertical: 'notes', scopeId: scope, attempts: 0, nextAt: expect.any(String) }]);

      await host.admin.recordDependentErasures!(staff, tenant, subject, [
        { vertical: 'notes', scopeId: scope, outcome: 'outstanding', attempts: 1, error: 'unreachable' },
      ]);
      await host.admin.holdDependentErasures!(staff, tenant, subject, [{ vertical: 'notes', scopeId: scope }]);
      expect(await owed()).toEqual([]);
      expect(
        (await host.admin.dueDependentErasures!(staff, later(DEPENDENT_ERASURE_RETRY_MS + 60_000), 100)).filter((o) => o.subjectId === subject),
      ).toMatchObject([{ attempts: 1 }]);
    });

    it('asks again until the door answers, and reports it erased only then', async () => {
      const subject = ulid();
      const scope: ScopeId = scopeId.parse(ulid());
      await host.admin.recordDependentErasures!(staff, tenant, subject, [
        { vertical: 'notes', scopeId: scope, outcome: 'outstanding', attempts: 1, error: 'unreachable' },
      ]);
      const owedNow = async (at: string) => (await host.admin.dueDependentErasures!(staff, at, 100)).filter((o) => o.subjectId === subject);
      let reachable = false;
      const asked: string[] = [];
      const pass = (at: string) =>
        retryOwedDependentErasures({
          admin: host.admin,
          actor: staff,
          now: at,
          erase: async (owed, principal) => {
            if (owed.subjectId !== subject) throw new Error('another test’s erasure');
            asked.push(principal);
            if (!reachable) throw new Error('still unreachable');
            return { logins: 1, seats: 1 };
          },
        });

      // Due, and still not reached: owed again, with one more attempt, and due later than before.
      await pass(later(DEPENDENT_ERASURE_RETRY_MS + 60_000));
      expect(await owedNow(later(DEPENDENT_ERASURE_RETRY_MS + 60_000))).toEqual([]);
      expect(await owedNow(later(2 * DEPENDENT_ERASURE_RETRY_MS + 60_000))).toMatchObject([{ attempts: 2 }]);

      // The door answers: the dependent leaves the ledger, and the log says it was erased.
      reachable = true;
      await pass(later(2 * DEPENDENT_ERASURE_RETRY_MS + 60_000));
      expect(await owedNow(later(365 * 24 * 60 * 60_000))).toEqual([]);
      expect(asked).toEqual([subject, subject]);
      const rows = (await host.admin.auditLog(staff, { tenantId: tenant }))
        .filter((e) => e.action === 'eraseAtDependents' && (e.after as { subjectId?: string }).subjectId === subject)
        .map((e) => (e.after as { dependents: DependentErasure[] }).dependents.map((d) => d.outcome));
      expect(rows).toEqual([['outstanding'], ['outstanding'], ['erased']]);
    });

    it("lets one of two starters claim a due row, reads one tenant's rows alone, and counts the claimed try once", async () => {
      const subject = ulid();
      const scope: ScopeId = scopeId.parse(ulid());
      const other = tenantId.parse(ulid());
      await host.admin.createTenant(staff, { id: other, slug: `dependents-${ulid().toLowerCase()}`, name: 'Other' });
      await host.admin.holdDependentErasures!(staff, tenant, subject, [{ vertical: 'notes', scopeId: scope }]);
      await host.admin.holdDependentErasures!(staff, other, subject, [{ vertical: 'notes', scopeId: scope }]);
      const due = later(DEPENDENT_ERASURE_RETRY_MS + 60_000);
      const [row, ...rest] = (await host.admin.dueDependentErasures!(staff, due, 100, tenant)).filter((o) => o.subjectId === subject);
      expect([row, rest]).toEqual([{ tenantId: tenant, subjectId: subject, vertical: 'notes', scopeId: scope, attempts: 0, nextAt: expect.any(String) }, []]);

      // Claimed as a starter does, once the row is due: its next rung is past the row's own time.
      const until = dependentErasureClaimUntil(due, row!.attempts);
      const claims = await Promise.all([0, 1].map(() => host.admin.claimDependentErasure!(staff, tenant, subject, scope, row!.nextAt!, until)));
      expect(claims.sort()).toEqual([false, true]);
      // The other tenant's row is untouched; a claim with a stale read finds nothing.
      expect((await host.admin.dueDependentErasures!(staff, due, 100, other)).filter((o) => o.subjectId === subject)).toMatchObject([{ attempts: 0 }]);
      expect(await host.admin.claimDependentErasure!(staff, tenant, subject, scope, row!.nextAt!, until)).toBe(false);

      // The claimed try records itself from the count it read: one attempt, not two.
      await host.admin.recordDependentErasures!(staff, tenant, subject, [
        { vertical: 'notes', scopeId: scope, outcome: 'outstanding', attempts: row!.attempts + 1, error: 'unreachable' },
      ]);
      expect((await host.admin.dueDependentErasures!(staff, later(365 * 24 * 60 * 60_000), 100, tenant)).filter((o) => o.subjectId === subject))
        .toMatchObject([{ attempts: 1 }]);
    });

    it('counts no try for an erasure only put off to a later time, claimed or not, and keeps it due then', async () => {
      const subject = ulid();
      const scope = scopeId.parse(ulid());
      const held = await host.admin.holdOwedErasure!(staff, tenant, scope, subject, null);
      const doorAt = later(3_000);
      // Claimed first, as a starter does: the claim counted the try, and the record takes it back.
      expect(await host.admin.claimOwedErasure!(staff, tenant, scope, subject, held.nextAt, later(DEPENDENT_ERASURE_RETRY_MS))).toBe(true);
      const claimed = await host.admin.recordOwedErasure!(staff, tenant, scope, subject,
        { outcome: 'owed', reason: 'waits for its people door', actors: null, claimed: true, deferredTo: doorAt });
      expect(claimed).toMatchObject({ attempts: 0, nextAt: doorAt });
      // Unclaimed, after one real try: that try stays counted, and this one adds none.
      await host.admin.recordOwedErasure!(staff, tenant, scope, subject, { outcome: 'owed', reason: 'a store failed', actors: null });
      const later2 = later(DEPENDENT_ERASURE_RETRY_MS * 3);
      expect(await host.admin.recordOwedErasure!(staff, tenant, scope, subject,
        { outcome: 'owed', reason: 'waits for its people door', actors: null, deferredTo: later2 })).toMatchObject({ attempts: 1, nextAt: later2 });
    });

    it('writes nothing back for a claimed try whose row another settled meanwhile', async () => {
      const subject = ulid();
      const scope = scopeId.parse(ulid());
      const held = await host.admin.holdOwedErasure!(staff, tenant, scope, subject, null);
      expect(await host.admin.claimOwedErasure!(staff, tenant, scope, subject, held.nextAt, later(DEPENDENT_ERASURE_RETRY_MS))).toBe(true);
      // The request's own try lands while the starter holding the claim is still at work, and settles the row.
      await host.admin.recordOwedErasure!(staff, tenant, scope, subject, { outcome: 'done' });
      // The starter's try then finds the door owed, or fails: the row is not written back.
      expect(await host.admin.recordOwedErasure!(staff, tenant, scope, subject,
        { outcome: 'owed', reason: 'waits for its people door', actors: null, claimed: true })).toBeNull();
      expect((await host.admin.owedErasures!(staff, tenant)).erasures.filter((e) => e.subjectId === subject)).toEqual([]);
    });
  });
}

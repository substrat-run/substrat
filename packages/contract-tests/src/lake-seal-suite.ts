/**
 * Contract suite for the lake's sealing (#3464, K-74, K-37 limit 6) where it meets a deployment that
 * is not in the state the seal assumes: a host with no wrapping key, a host holding another key than
 * the one a subject's key was wrapped under, and rows written before the switch was turned on.
 *
 * The seal itself, and an erasure reaching the sealed copy, is held by `scope-host-suite.ts`
 * (`subject erasure (#37)`) on both adapters; each case here ends with the same erasure, so this
 * file is a whole proof on its own. What must hold:
 *
 * - **a missing or wrong key fails closed**: the drain throws before the ship, so nothing leaves and
 *   nothing is stamped, and the same events ship sealed once a host holds the key again. The wrong
 *   key mints no replacement for a subject that has one, so every cell opens under the one key the
 *   directory holds;
 * - **but a wrong key is not harmless**: for a subject it sees first it mints a key wrapped under
 *   itself, which the right key cannot open, so that scope's drain stalls once the right key is back
 *   (the limit the target architecture states; re-wrapping is not built);
 * - **the refusal needs no key**: an erased subject's payload ships with nothing in it even from a
 *   host with no key at all;
 * - **rows from before the switch**: a row already shipped stays as it shipped (an erasure does not
 *   reach it, as the target architecture states), a row written before the switch and not yet shipped
 *   ships sealed, and a redrain re-ships the old rows sealed, which is what a rebuilt lake table holds.
 *
 * The fixture owns what differs: how three hosts are built over one directory and one set of scopes.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import {
  dataSubjectId,
  lakeSealedPayload,
  platformActorId,
  principalId,
  scopeId,
  tenantId,
  type DrainedEvent,
  type ScopeId,
  type TenantId,
} from '@substrat-run/contracts';
import { drainScopeEvents, ulid, type ScopeHost } from '@substrat-run/kernel';

export interface LakeSealFixture {
  /** A host holding the deployment's wrapping key: the one that seals. */
  host: ScopeHost;
  /** A host over the same directory and scopes, built with no wrapping key. */
  keyless: ScopeHost;
  /** A host over the same directory and scopes, holding another wrapping key than `host`'s. */
  otherKey: ScopeHost;
  /** The vertical a scope is provisioned as, whose operations include `test/emit-event`. */
  vertical: string;
  cleanup(): Promise<void>;
}

export function lakeSealContractSuite(adapterName: string, makeFixture: () => Promise<LakeSealFixture>): void {
  describe(`the lake's seal on a missing key and on rows from before it (#3464): ${adapterName}`, () => {
    let fixture: LakeSealFixture;
    const staff = platformActorId.parse(ulid());
    const alice = principalId.parse(ulid());
    const lake: DrainedEvent[] = [];
    const sink = { ship: async (_scope: unknown, batch: DrainedEvent[]) => (lake.push(...batch), { ref: 'lake' }) };

    beforeAll(async () => {
      fixture = await makeFixture();
    });
    afterAll(async () => {
      await fixture.cleanup();
    });

    const fresh = async (): Promise<{ t: TenantId; s: ScopeId }> => {
      const { host } = fixture;
      const t = tenantId.parse(ulid());
      const s = scopeId.parse(ulid());
      await host.admin.createTenant(staff, { id: t, slug: `seal-${t.slice(-6).toLowerCase()}`, name: 'Seal' });
      await host.provisionScope(staff, { tenantId: t, scopeId: s, vertical: fixture.vertical });
      await host.admin.activateScope(staff, t, s);
      return { t, s };
    };
    const emit = async (t: TenantId, s: ScopeId, input?: { subject: string; secret: string }) =>
      (await fixture.host.getScope(alice, t, s)).invoke('test/emit-event', input);
    /** One ship of a scope, as the pass and a kicked drain both run it, from the host given. */
    const drain = (via: ScopeHost, t: TenantId, s: ScopeId, seal = true) =>
      drainScopeEvents(via, { actor: staff, sealEventPayloads: seal }, sink, { tenantId: t, scopeId: s, budget: 200 });
    const undrained = async (t: TenantId, s: ScopeId) => (await fixture.host.admin.readUndrainedEvents(staff, t, s, 200)).length;
    const cellOf = (e: DrainedEvent) => lakeSealedPayload.parse(e.payload).__sealed;
    const open = (t: TenantId, s: ScopeId, subject: string, events: DrainedEvent[]) =>
      fixture.host.admin.openSubjectPayloads(staff, t, s, events.map((e) => ({ subjectId: subject, sealed: cellOf(e) })));
    const secretOf = (opened: string | null) => (opened === null ? null : (JSON.parse(opened) as { secret?: string }).secret);
    /** Reopen every row stamped so far, once the clock is past the stamps (a future instant is refused). */
    const redrainAll = async (t: TenantId, s: ScopeId) => {
      const past = Date.now() + 1;
      while (Date.now() <= past) await new Promise((r) => setTimeout(r, 1));
      return fixture.host.admin.redrainEvents(staff, t, s, { drainedBefore: new Date(past).toISOString() });
    };

    it('a host with no key, or another key, ships and stamps nothing; the keyed host then seals what it left', async () => {
      const { t, s } = await fresh();
      const subject = dataSubjectId.parse(ulid());
      await emit(t, s);
      await emit(t, s, { subject, secret: 'waited-for-the-key' });
      lake.length = 0;

      // No key: the seal throws before the ship, so neither event leaves, the plain one included.
      await expect(drain(fixture.keyless, t, s)).rejects.toMatchObject({ name: 'SecretBoxUnconfiguredError' });
      expect(lake).toEqual([]);
      expect(await undrained(t, s)).toBe(2);

      // The keyed host ships both, the classified one sealed, and mints the subject's key.
      expect((await drain(fixture.host, t, s)).shipped).toBe(2);
      const first = lake.find((e) => e.subjectId === subject)!;
      expect(JSON.stringify(first)).not.toContain('waited-for-the-key');

      // Another key cannot unwrap the subject's key, and mints none in its place: nothing ships.
      await emit(t, s, { subject, secret: 'after-the-key-moved' });
      await expect(drain(fixture.otherKey, t, s)).rejects.toThrow(/cannot open a secret sealed by key/);
      expect(lake).toHaveLength(2);
      expect(await undrained(t, s)).toBe(1);
      expect((await drain(fixture.host, t, s)).shipped).toBe(1);
      const sealed = lake.filter((e) => e.subjectId === subject);
      expect((await open(t, s, subject, sealed)).map(secretOf)).toEqual(['waited-for-the-key', 'after-the-key-moved']);

      // The erasure: both lake copies stop opening, and the refusal needs no key, so even the host
      // with none ships an event about the erased subject with nothing in it.
      await fixture.host.admin.shredSubject(staff, t, s, subject);
      expect(await open(t, s, subject, sealed)).toEqual([null, null]);
      await emit(t, s, { subject, secret: 'after-the-erasure' });
      expect((await drain(fixture.keyless, t, s)).shipped).toBe(1);
      expect(lake.at(-1)!.payload ?? null).toBeNull();
    });

    it('another key mints for a subject it sees first, under itself: the right key then cannot open it, and that scope stalls', async () => {
      // The limit the target architecture states for activation: a wrong key is not harmless for a
      // subject with no key yet. Pinned so the row's text stays true; re-wrapping is not built.
      const { t, s } = await fresh();
      const subject = dataSubjectId.parse(ulid());
      lake.length = 0;
      await emit(t, s, { subject, secret: 'first-seen-by-the-wrong-key' });
      expect((await drain(fixture.otherKey, t, s)).shipped).toBe(1);
      expect(JSON.stringify(lake[0])).not.toContain('first-seen-by-the-wrong-key');

      await emit(t, s, { subject, secret: 'after-the-right-key-is-back' });
      await expect(drain(fixture.host, t, s)).rejects.toThrow(/cannot open a secret sealed by key/);
      expect(await undrained(t, s)).toBe(1);
      await expect(open(t, s, subject, [lake[0]!])).rejects.toThrow(/cannot open a secret sealed by key/);
    });

    it('rows from before the switch: shipped ones stay as shipped, unshipped ones and a redrain ship sealed', async () => {
      const { t, s } = await fresh();
      const subject = dataSubjectId.parse(ulid());
      lake.length = 0;

      // Switch off: shipped in the clear, and stamped.
      await emit(t, s, { subject, secret: 'shipped-before-sealing' });
      expect((await drain(fixture.host, t, s, false)).shipped).toBe(1);
      const before = lake[0]!;
      expect(before.payload).toMatchObject({ secret: 'shipped-before-sealing' });

      // Written while off, shipped after it is on: only that row ships, sealed.
      await emit(t, s, { subject, secret: 'written-before-sealing' });
      expect((await drain(fixture.host, t, s)).shipped).toBe(1);
      // A redrain (the rebuild of a lake table) re-ships both rows, sealed this time.
      expect(await redrainAll(t, s)).toBe(2);
      expect((await drain(fixture.host, t, s)).shipped).toBe(2);
      const sealed = lake.slice(1);
      expect(sealed.map((e) => JSON.stringify(e)).join()).not.toMatch(/(shipped|written)-before-sealing/);
      expect((await open(t, s, subject, sealed)).map(secretOf)).toEqual([
        'written-before-sealing',
        'shipped-before-sealing',
        'written-before-sealing',
      ]);

      // The erasure reaches every sealed copy. The copy shipped before the switch (`before`, asserted
      // in the clear above) is not sealed, so no key reaches it: the lake keeps it as it shipped, and
      // that row is the owner's to rebuild or rewrite.
      await fixture.host.admin.shredSubject(staff, t, s, subject);
      expect(await open(t, s, subject, sealed)).toEqual([null, null, null]);
    });
  });
}

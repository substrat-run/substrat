/**
 * Contract suite for the lake's sealing (#3464, K-74, K-37 limit 6) where it meets a deployment that
 * is not in the state the seal assumes: a host with no wrapping key, a host holding another key than
 * the one a subject's key was wrapped under, and rows shipped in the clear before the lake was sealed.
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
 * - **waiting loses nothing**: a refused drain writes nothing, a prune takes none of the waiting rows,
 *   and the pass names the scope and what to do. Nothing bounds the wait: the outbox grows with what the
 *   scope emits until the key is back, and is then shipped and pruned as usual;
 * - **the refusal needs no key, and neither does the erasure**: an erased subject's payload ships with
 *   nothing in it even from a host with no key at all, and one erased while its events wait has no key
 *   minted for it when they ship;
 * - **rows from before the lake was sealed**: a redrain re-ships a row that shipped in the clear, sealed,
 *   which is what a rebuilt lake table holds. The lake's own clear copy of it is not reached.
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
import { drainScopeEvents, LAKE_SEAL_KEY_MISSING, runPlatformSweep, ulid, type ScopeHost } from '@substrat-run/kernel';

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
    const drain = (via: ScopeHost, t: TenantId, s: ScopeId, budget = 200) =>
      drainScopeEvents(via, { actor: staff }, sink, { tenantId: t, scopeId: s, budget });
    const undrained = async (t: TenantId, s: ScopeId) => (await fixture.host.admin.readUndrainedEvents(staff, t, s, 200)).length;
    const cellOf = (e: DrainedEvent) => lakeSealedPayload.parse(e.payload).__sealed;
    const open = (t: TenantId, s: ScopeId, subject: string, events: DrainedEvent[]) =>
      fixture.host.admin.openSubjectPayloads(staff, t, s, events.map((e) => ({ subjectId: subject, sealed: cellOf(e) })));
    const secretOf = (opened: string | null) => (opened === null ? null : (JSON.parse(opened) as { secret?: string }).secret);
    /** An instant past every stamp so far, waited for: a redrain and a prune refuse a future one. */
    const pastStamps = async () => {
      const past = Date.now() + 1;
      while (Date.now() <= past) await new Promise((r) => setTimeout(r, 1));
      return new Date(past).toISOString();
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

    it('a scope waiting for the key loses nothing and grows only by what it emits; staff are told; the key back ships and prunes it', async () => {
      const { t, s } = await fresh();
      const subject = dataSubjectId.parse(ulid());
      lake.length = 0;
      const waiting = async () => (await fixture.host.admin.readUndrainedEvents(staff, t, s, 200)).map((e) => (e as DrainedEvent).id);
      const prune = async (via: ScopeHost) =>
        via.admin.pruneDrainedEvents!(staff, t, s, { drainedBefore: await pastStamps(), limit: 200, due: true });

      for (const n of [1, 2]) await emit(t, s, { subject, secret: `waits-${n}` });
      const first = await waiting();
      expect(first).toHaveLength(2);
      // Pass after pass with no key, each naming the scope and what to do; a prune takes no waiting row.
      for (let pass = 0; pass < 2; pass++) {
        const report = await runPlatformSweep(fixture.keyless, { actor: staff, fetch: async () => new Response(), sweepers: {}, drainRetries: false, eventSink: sink });
        expect(report.errors).toContainEqual(expect.objectContaining({ kind: 'event-drain', id: s, error: LAKE_SEAL_KEY_MISSING }));
        expect(await prune(fixture.keyless)).toBe(0);
        expect(await waiting()).toEqual(first);
      }
      // What it emits meanwhile is all that is added.
      await emit(t, s, { subject, secret: 'waits-3' });
      const all = await waiting();
      expect(all).toHaveLength(3);
      expect(all.slice(0, 2)).toEqual(first);
      expect(lake.filter((e) => e.scopeId === s)).toEqual([]);

      // The key back: every one of them ships, once, sealed, over as many batches as it takes.
      expect((await drain(fixture.host, t, s, 2)).shipped).toBe(2);
      expect((await drain(fixture.host, t, s, 2)).shipped).toBe(1);
      const theirs = lake.filter((e) => e.scopeId === s);
      expect(theirs.map((e) => e.id)).toEqual(all);
      expect((await open(t, s, subject, theirs)).map(secretOf)).toEqual(['waits-1', 'waits-2', 'waits-3']);
      expect(await waiting()).toEqual([]);
      // And retention takes them again, but for the newest, which the entity's version reads.
      expect(await prune(fixture.host)).toBe(2);
    });

    it('an erasure while a scope waits needs no key, and the key back ships that person with nothing in it', async () => {
      const { t, s } = await fresh();
      const [gone, stays] = [dataSubjectId.parse(ulid()), dataSubjectId.parse(ulid())];
      lake.length = 0;
      await emit(t, s, { subject: gone, secret: 'erased-while-waiting' });
      await emit(t, s, { subject: stays, secret: 'still-here' });
      await expect(drain(fixture.keyless, t, s)).rejects.toMatchObject({ name: 'SecretBoxUnconfiguredError' });

      // Neither person has a key yet. The erasure is the host's with none, as the deployment would run it.
      const { admin } = fixture.keyless;
      expect(await admin.shredSubject(staff, t, s, gone)).toMatchObject({ eventsRedacted: 1, keyDestroyed: false });

      expect((await drain(fixture.host, t, s)).shipped).toBe(2);
      expect(JSON.stringify(lake)).not.toMatch(/erased-while-waiting|still-here/);
      expect(lake.find((e) => e.subjectId === gone)!.payload ?? null).toBeNull();
      expect((await open(t, s, stays, lake.filter((e) => e.subjectId === stays))).map(secretOf)).toEqual(['still-here']);
      // No key was minted for the erased person by the drain, and none can be: a second erasure finds
      // none to destroy, and a seal is refused.
      expect(await admin.shredSubject(staff, t, s, gone)).toMatchObject({ keyDestroyed: false });
      expect(await fixture.host.admin.sealSubjectPayloads(staff, t, s, [{ subjectId: gone, plaintext: 'x' }])).toEqual([null]);
    });

    it('a row shipped before the lake was sealed is shipped again sealed by a redrain, beside one still waiting', async () => {
      const { t, s } = await fresh();
      const subject = dataSubjectId.parse(ulid());
      lake.length = 0;

      // What an earlier release left: a row in the lake in the clear and stamped, and one not yet shipped.
      await emit(t, s, { subject, secret: 'shipped-before-sealing' });
      const [old] = (await fixture.host.admin.readUndrainedEvents(staff, t, s, 200)) as DrainedEvent[];
      await fixture.host.admin.markEventsDrained(staff, t, s, [old!.id]);
      await emit(t, s, { subject, secret: 'written-before-sealing' });
      expect((await drain(fixture.host, t, s)).shipped).toBe(1);

      expect(await fixture.host.admin.redrainEvents(staff, t, s, { drainedBefore: await pastStamps() })).toBe(2);
      expect((await drain(fixture.host, t, s)).shipped).toBe(2);
      expect(lake.map((e) => JSON.stringify(e)).join()).not.toMatch(/(shipped|written)-before-sealing/);
      expect((await open(t, s, subject, lake)).map(secretOf)).toEqual([
        'written-before-sealing',
        'shipped-before-sealing',
        'written-before-sealing',
      ]);

      // The erasure reaches every sealed copy; the lake's older clear copy is the owner's to rebuild or rewrite.
      await fixture.host.admin.shredSubject(staff, t, s, subject);
      expect(await open(t, s, subject, lake)).toEqual([null, null, null]);
    });
  });
}

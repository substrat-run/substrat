/**
 * Contract suite: a load runs the recorded erasures again before the scope serves.
 *
 * A dump is a copy of a scope at one moment. Restoring one taken before a subject was erased, or
 * copying one into another scope, brings back that subject's rows in the module's own tables and
 * its spine copies. Every adapter owes the same answer: each subject whose key the target or the
 * dump's source has tombstoned is erased again, through the same scope half `shredSubject` runs,
 * before the scope answers a call. A re-run that fails leaves the scope refusing calls, and the next
 * try finishes it.
 *
 * The world is `erasureMod`'s (the subject erasure suite's), so what "erased" means here is what it
 * means there: a blanked name and email, a deleted signup, a hook's rating, a payload gone.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import {
  dataSubjectId,
  platformActorId,
  principalId,
  scopeId,
  tenantId,
  type DataSubjectId,
  type DrainedEvent,
  type ScopeDump,
  type ScopeId,
} from '@substrat-run/contracts';
import { drainScopeEvents, OWED_ERASURE_REFUSAL, OWED_ERASURE_STAGE_MAX, ulid, type ScopeHost, type StoreErasureReplay } from '@substrat-run/kernel';
import type { ScopeHostFixture } from './scope-host-suite.js';
import { erasureMod, erasureOtherMod } from './erasure-module.js';

type Row = Record<string, unknown>;

/** What an adapter can show a test of its own state, beyond what a call answers. */
export interface RestoreErasureProbes {
  /** How many erasures the scope owes now: the marks a load wrote and the pass has not yet finished. */
  owed?(tenantId: string, scopeId: ScopeId): Promise<number>;
  /** Writes tombstones for `subjects` in the scope straight into the directory, as that many erasures would. */
  plantTombstones?(tenantId: string, scopeId: ScopeId, subjects: readonly string[]): Promise<void>;
  /** When the scope's last pass failed, as the host keeps it for the gap between tries; none when it has not. */
  failedAt?(tenantId: string, scopeId: ScopeId): Promise<number | undefined>;
  /** Moves the scope's last failure back by the gap, as though the gap had passed. */
  ageFailure?(tenantId: string, scopeId: ScopeId): Promise<void>;
}

export function restoreErasureContractSuite(
  adapterName: string,
  makeFixture: () => Promise<ScopeHostFixture>,
  probes: RestoreErasureProbes = {},
): void {
  describe(`a load runs the recorded erasures again before the scope serves: ${adapterName}`, () => {
    let fixture: ScopeHostFixture;
    let host: ScopeHost;
    const t = tenantId.parse(ulid());
    const staff = platformActorId.parse(ulid());
    const alice = principalId.parse(ulid());

    const subject = (): DataSubjectId => dataSubjectId.parse(ulid());
    const stub = (s: ScopeId) => host.getScope(alice, t, s);
    const put = async (s: ScopeId, sql: string, params: (string | null)[] = []) =>
      (await stub(s)).invoke('erasure/put', { sql, params });
    const read = async (s: ScopeId, sql: string, params: (string | null)[] = []) =>
      (await stub(s)).invoke<Row[]>('erasure/read', { sql, params });

    const scope = async (): Promise<ScopeId> => {
      const s = scopeId.parse(ulid());
      await host.provisionScope(staff, { tenantId: t, scopeId: s, vertical: 'erasure-vertical' });
      await host.admin.activateScope(staff, t, s);
      return s;
    };

    /** A subject's row in each erasure mode, and a classified event about them. */
    const seed = async (s: ScopeId, who: DataSubjectId) => {
      const note = ulid();
      await put(s, 'INSERT INTO er_people (id, email, name) VALUES (?, ?, ?)', [who, 'p@example.test', 'Pat Person']);
      await put(s, 'INSERT INTO er_signups (id, kind, email) VALUES (?, ?, ?)', [who, 'news', `${who}@example.test`]);
      await put(s, 'INSERT INTO er_notes (id, author, editor, title, body) VALUES (?, ?, NULL, ?, ?)', [note, who, 'mine', 'they wrote this']);
      await put(s, 'INSERT INTO er_ratings (note_id, comment) VALUES (?, ?)', [note, 'great service']);
      await (await stub(s)).invoke('erasure/emit', { subject: who, secret: 'their own words' });
    };

    /** What the scope holds of the subject, through a call: so reading it is also being served. */
    const footprint = async (s: ScopeId, who: DataSubjectId) => ({
      person: (await read(s, 'SELECT email, name FROM er_people WHERE id = ?', [who]))[0],
      signups: (await read(s, 'SELECT id FROM er_signups WHERE id = ?', [who])).length,
      rating: (await read(s, 'SELECT r.comment FROM er_ratings r JOIN er_notes n ON n.id = r.note_id WHERE n.author = ?', [who]))[0],
      payload: (await read(s, 'SELECT payload FROM _substrat_outbox WHERE subject_id = ?', [who]))[0]?.payload ?? null,
    });
    const erased = { person: { email: null, name: '' }, signups: 0, rating: { comment: null }, payload: null };

    beforeAll(async () => {
      fixture = await makeFixture();
      host = fixture.host;
      host.registerModule(erasureMod);
      host.registerModule(erasureOtherMod);
      await host.admin.createTenant(staff, { id: t, slug: `restore-erasure-${t.toLowerCase()}`, name: 'Restore erasure' });
      await host.admin.grantEntitlement(staff, t, 'erasure');
    });

    afterAll(async () => {
      await fixture.cleanup();
    });

    it('a restore of a copy from before an erasure erases the subject again, and spares everyone else', async () => {
      const s = await scope();
      const who = subject();
      const other = subject();
      await seed(s, who);
      await seed(s, other);
      const before = await host.admin.exportScope(staff, t, s);
      await host.admin.shredSubject(staff, t, s, who);
      expect(await footprint(s, who)).toEqual(erased);

      const result = (await host.restoreScope(staff, t, s, before)) as StoreErasureReplay | undefined;
      expect(result).toMatchObject({ erasuresReapplied: 1 });
      expect(result?.erasureIncomplete).toBeUndefined();
      expect(await footprint(s, who)).toEqual(erased);
      // The person the erasure was not about comes back whole.
      expect(await footprint(s, other)).toMatchObject({
        person: { email: 'p@example.test', name: 'Pat Person' },
        signups: 1,
        rating: { comment: 'great service' },
      });
      expect(String((await footprint(s, other)).payload)).toContain('their own words');
      // The tombstone stays, so every later load runs it again; over a copy that brings nothing back
      // it finds nothing, and the restore reports nothing.
      const after = await host.admin.exportScope(staff, t, s);
      expect(((await host.restoreScope(staff, t, s, after)) as StoreErasureReplay | undefined)?.erasuresReapplied).toBeUndefined();
    });

    it('an erasure still owed, whose key is not yet shredded, is run again by a restore as a tombstone is', async () => {
      // An owed erasure may have redacted the scope and failed before the key: no tombstone yet.
      const s = await scope();
      const who = subject();
      await seed(s, who);
      const before = await host.admin.exportScope(staff, t, s);
      expect(host.admin.holdOwedErasure).toBeTypeOf('function');
      await host.admin.holdOwedErasure!(staff, t, s, who, null);

      const result = (await host.restoreScope(staff, t, s, before)) as StoreErasureReplay | undefined;
      expect(result).toMatchObject({ erasuresReapplied: 1 });
      expect(await footprint(s, who)).toEqual(erased);
    });

    it('a re-run that fails leaves the scope answering no call, and a second restore finishes it', async () => {
      const s = await scope();
      const who = subject();
      await seed(s, who);
      // The copy that cannot be erased again: its hook throws for this subject.
      await put(s, 'INSERT INTO er_bombs (subject, kind) VALUES (?, ?)', [who, 'throw']);
      const poisoned = await host.admin.exportScope(staff, t, s);
      await put(s, 'DELETE FROM er_bombs WHERE subject = ?', [who]);
      const clean = await host.admin.exportScope(staff, t, s);
      await host.admin.shredSubject(staff, t, s, who);

      const failed = (await host.restoreScope(staff, t, s, poisoned)) as StoreErasureReplay | undefined;
      // The cause as a code or class for the ops row, and never the hook's own message.
      expect(failed).toMatchObject({ erasureIncomplete: true, erasureFailure: expect.stringMatching(/^[A-Za-z][A-Za-z0-9_]*$/) });
      expect(JSON.stringify(failed)).not.toContain('half-way');
      const refused = await read(s, 'SELECT name FROM er_people WHERE id = ?', [who]).then(
        () => undefined,
        (e: unknown) => e,
      );
      // Refused with the one fixed sentence, whatever the hook said: its message may name the person.
      // The code is `unavailable` where it is thrown; a Durable Object's hop folds a thrown code into
      // the message, so the message is what both hosts are held to.
      expect(refused).toBeInstanceOf(Error);
      expect((refused as Error).message).toContain(OWED_ERASURE_REFUSAL);
      expect((refused as Error).message).not.toContain('half-way');

      const finished = (await host.restoreScope(staff, t, s, clean)) as StoreErasureReplay | undefined;
      expect(finished).toMatchObject({ erasuresReapplied: 1 });
      expect(finished?.erasureIncomplete).toBeUndefined();
      expect(await footprint(s, who)).toEqual(erased);
    });

    it('a restored, undrained event of an erased subject never ships its payload', async () => {
      const s = await scope();
      const who = subject();
      await seed(s, who);
      await put(s, 'INSERT INTO er_bombs (subject, kind) VALUES (?, ?)', [who, 'throw']);
      const poisoned = await host.admin.exportScope(staff, t, s);
      await put(s, 'DELETE FROM er_bombs WHERE subject = ?', [who]);
      const clean = await host.admin.exportScope(staff, t, s);
      await host.admin.shredSubject(staff, t, s, who);
      const lake: DrainedEvent[] = [];
      const sink = { ship: async (_scope: unknown, batch: DrainedEvent[]) => (lake.push(...batch), { ref: 'lake' }) };
      const drain = () => drainScopeEvents(host, { actor: staff }, sink, { tenantId: t, scopeId: s, budget: 200 });

      // The copy's event is undrained again, and the scope owes its subject: the drain is refused.
      expect(await host.restoreScope(staff, t, s, poisoned)).toMatchObject({ erasureIncomplete: true });
      await expect(drain()).rejects.toThrow(OWED_ERASURE_REFUSAL);
      expect(lake).toEqual([]);

      // Once erased again, the event ships, without its payload.
      await host.restoreScope(staff, t, s, clean);
      // Read before the ship: the seal refuses an erased subject too, and would hide a payload left here.
      const left = (await host.admin.readUndrainedEvents(staff, t, s, 200)).filter((e) => (e as DrainedEvent).subjectId === who);
      expect(left.length).toBeGreaterThan(0);
      for (const e of left) expect((e as DrainedEvent).payload ?? null).toBeNull();
      await drain();
      const theirs = lake.filter((e) => e.subjectId === who);
      expect(theirs.length).toBeGreaterThan(0);
      for (const e of theirs) expect(e.payload ?? null).toBeNull();
    });

    it('a mark whose load never ran is harmless: the pass over live data changes nothing', async () => {
      const s = await scope();
      const who = subject();
      const other = subject();
      await seed(s, who);
      await seed(s, other);
      await host.admin.shredSubject(staff, t, s, who);
      const live = await host.admin.exportScope(staff, t, s);
      const before = { who: await footprint(s, who), other: await footprint(s, other) };
      // A dump the load refuses once it has started: a spine table this kernel does not build. The
      // subjects it owed are written first.
      const refusedDump: ScopeDump = {
        ...live,
        tables: [...live.tables, { name: '_substrat_not_a_spine_table', ddl: 'CREATE TABLE _substrat_not_a_spine_table (id TEXT)', columns: ['id'], rows: [['x']] }],
      };
      await expect(host.restoreScope(staff, t, s, refusedDump)).rejects.toThrow();
      if (probes.owed) expect(await probes.owed(t, s)).toBeGreaterThan(0);
      // The next call runs the pass over the live rows, which are already erased: it finds nothing,
      // and the scope serves as it did.
      expect({ who: await footprint(s, who), other: await footprint(s, other) }).toEqual(before);
      if (probes.owed) expect(await probes.owed(t, s)).toBe(0);
    });

    // More subjects than one call carries (`OWED_ERASURE_STAGE_MAX`) and than one page of the pass reads.
    it.skipIf(!probes.failedAt || !probes.ageFailure)('a hook that always throws costs one try per gap, and the calls inside it are refused at once', async () => {
      const s = await scope();
      const who = subject();
      await seed(s, who);
      // The copy carries the hook's failure for this subject, so every pass over it throws.
      await put(s, 'INSERT INTO er_bombs (subject, kind) VALUES (?, ?)', [who, 'throw']);
      const poisoned = await host.admin.exportScope(staff, t, s);
      await put(s, 'DELETE FROM er_bombs WHERE subject = ?', [who]);
      await host.admin.shredSubject(staff, t, s, who);
      expect(await host.restoreScope(staff, t, s, poisoned)).toMatchObject({ erasureIncomplete: true });
      const first = await probes.failedAt!(t, s);
      expect(first).toBeDefined();
      const refusal = () => put(s, 'SELECT 1').then(() => 'answered', (e: unknown) => (e as Error).message);
      // Inside the gap: refused with the same sentence, and no pass ran, so the failure stands as it was.
      expect(await refusal()).toContain(OWED_ERASURE_REFUSAL);
      expect(await refusal()).toContain(OWED_ERASURE_REFUSAL);
      expect(await probes.failedAt!(t, s)).toBe(first);
      // Past the gap the next call tries at once, and fails again.
      await probes.ageFailure!(t, s);
      const aged = await probes.failedAt!(t, s);
      expect(await refusal()).toContain(OWED_ERASURE_REFUSAL);
      expect(await probes.failedAt!(t, s)).toBeGreaterThan(aged!);
    });

    it.skipIf(!probes.plantTombstones)('a list of owed erasures longer than one call and one page is erased whole', async () => {
      const s = await scope();
      const who = subject();
      await seed(s, who);
      const before = await host.admin.exportScope(staff, t, s);
      await host.admin.shredSubject(staff, t, s, who);
      await probes.plantTombstones!(t, s, Array.from({ length: OWED_ERASURE_STAGE_MAX }, () => subject()));
      expect(await host.restoreScope(staff, t, s, before)).toMatchObject({ erasuresReapplied: 1 });
      expect(await footprint(s, who)).toEqual(erased);
      if (probes.owed) expect(await probes.owed(t, s)).toBe(0);
    });

    it("a copy into another scope is erased again for its source's erasures", async () => {
      const source = await scope();
      const who = subject();
      await seed(source, who);
      const before: ScopeDump = await host.admin.exportScope(staff, t, source);
      await host.admin.shredSubject(staff, t, source, who);

      // Into an existing scope that never held the subject: the source's tombstone is what applies.
      const into = await scope();
      expect(await host.restoreScope(staff, t, into, before)).toMatchObject({ erasuresReapplied: 1 });
      expect(await footprint(into, who)).toEqual(erased);

      // And into a scope the copy creates.
      const created = scopeId.parse(ulid());
      await host.importScope(staff, { tenantId: t, scopeId: created, vertical: 'erasure-vertical' }, before);
      expect(await footprint(created, who)).toEqual(erased);
    });
  });
}

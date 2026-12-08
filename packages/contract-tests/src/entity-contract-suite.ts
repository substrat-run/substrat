/**
 * SPIKE (target §3, entity contracts; one-model §5.7). Not for merge: the README under
 * spikes/entity-contracts cites the commit that holds this.
 *
 * Does a consumer rebuild an entity's state from a paged start-up list plus the lifecycle event
 * stream, without gaps, on both hosts? Three ways of ordering an entity's events are compared:
 *
 * - `payload`: a dense sequence the module stamps into each event (and its row);
 * - `derived`: a dense sequence read off the spine (the entity's outbox rows up to the event);
 * - `version`: the version the platform has today, `ctx.versionOf`, the entity's newest outbox id.
 *
 * Every scenario prints what it found (`[ec]` lines), since the spike's output is the finding.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { dataSubjectId, platformActorId, principalId, scopeId, tenantId, type PrincipalId, type ScopeId } from '@substrat-run/contracts';
import { ulid, type ScopeHost, type ScopeStub } from '@substrat-run/kernel';
import type { ScopeHostFixture } from './scope-host-suite.js';
import { ecMod } from './entity-contract-module.js';

type ListRow = { id: string; name: string; seq: number; derivedSeq: number; version: string | null };
type ListPage = { entries: ListRow[]; nextCursor: string | null; position: string | null };
type StreamEntry = { id: string; type: string; entityId: string; payload: Record<string, unknown> | null; derivedSeq: number };
type Order = 'payload' | 'derived' | 'version';

const TERMINAL = new Set(['ec.deleted', 'ec.merged']);

/** A consumer of the contract: a list for start-up, then the stream from a position. */
class Consumer {
  readonly state = new Map<string, { name: string | null; seq: number; version: string; gone: boolean }>();
  readonly gaps: string[] = [];
  readonly unordered: string[] = [];
  constructor(readonly order: Order) {}

  private known(id: string) {
    const k = this.state.get(id);
    return { seq: k?.seq ?? 0, version: k?.version ?? '' };
  }

  fromList(row: ListRow) {
    const seq = this.order === 'derived' ? row.derivedSeq : row.seq;
    const k = this.known(row.id);
    const newer = this.order === 'version' ? (row.version ?? '') > k.version : seq > k.seq;
    if (newer) this.state.set(row.id, { name: row.name, seq, version: row.version ?? '', gone: false });
  }

  apply(e: StreamEntry) {
    const k = this.known(e.entityId);
    let seq = 0;
    if (this.order === 'version') {
      if (e.id <= k.version) return; // already reflected
    } else {
      const s = this.order === 'derived' ? e.derivedSeq : (e.payload?.['seq'] as number | undefined);
      if (s === undefined) {
        this.unordered.push(`${e.entityId}: ${e.type} carries no sequence (payload erased)`);
        return;
      }
      seq = s;
      if (seq <= k.seq) return; // already reflected: a duplicate or an event the list already showed
      // A dense sequence shows a gap: the next event must be the one after the last applied. An
      // entity the consumer never saw may first appear as its end (it was deleted before the list
      // reached it), which loses nothing.
      if (seq !== k.seq + 1 && !(k.seq === 0 && TERMINAL.has(e.type))) this.gaps.push(`${e.entityId}: ${k.seq} -> ${seq} (${e.type})`);
    }
    const prev = this.state.get(e.entityId);
    const name = TERMINAL.has(e.type) ? null : ((e.payload?.['name'] as string | undefined) ?? null);
    this.state.set(e.entityId, { name: name ?? (TERMINAL.has(e.type) ? null : (prev?.name ?? null)), seq, version: e.id, gone: TERMINAL.has(e.type) });
  }

  live(): Record<string, string | null> {
    return Object.fromEntries([...this.state].filter(([, v]) => !v.gone).map(([id, v]) => [id, v.name]).sort());
  }
}

export function entityContractSpikeSuite(adapterName: string, makeFixture: () => Promise<ScopeHostFixture>): void {
  describe(`SPIKE entity contracts: ${adapterName}`, () => {
    let fixture: ScopeHostFixture;
    let host: ScopeHost;
    const t1 = tenantId.parse(ulid());
    const alice: PrincipalId = principalId.parse(ulid());
    const staff = platformActorId.parse(ulid());
    const log = (line: string) => console.log(`[ec] ${adapterName} ${line}`);

    beforeAll(async () => {
      fixture = await makeFixture();
      host = fixture.host;
      host.registerModule(ecMod);
      await host.admin.createTenant(staff, { id: t1, slug: 'ec-tenant', name: 'EC Tenant' });
      await host.admin.grantEntitlement(staff, t1, 'entity-contract');
    });
    afterAll(async () => {
      await fixture.cleanup();
    });

    const freshScope = async (): Promise<{ stub: ScopeStub; scope: ScopeId }> => {
      const scope = scopeId.parse(ulid());
      await host.provisionScope(staff, { tenantId: t1, scopeId: scope, vertical: 'ec-vertical' });
      await host.admin.activateScope(staff, t1, scope);
      return { stub: await host.getScope(alice, t1, scope), scope };
    };

    const wholeList = async (stub: ScopeStub): Promise<ListRow[]> => {
      const out: ListRow[] = [];
      let cursor: string | undefined;
      for (;;) {
        const p = await stub.invoke<ListPage>('ec/list', { limit: 100, ...(cursor ? { cursor } : {}) });
        out.push(...p.entries);
        if (!p.nextCursor) return out;
        cursor = p.nextCursor;
      }
    };
    const stream = async (stub: ScopeStub, from: string | null): Promise<StreamEntry[]> => {
      const out: StreamEntry[] = [];
      let cursor = from ?? undefined;
      for (;;) {
        const p = await stub.invoke<{ entries: StreamEntry[]; nextCursor: string | null }>('ec/since', { limit: 3, ...(cursor ? { cursor } : {}) });
        out.push(...p.entries);
        if (p.entries.length === 0) return out;
        cursor = p.entries[p.entries.length - 1]!.id; // the watermark: the last applied id
      }
    };
    const truth = (rows: ListRow[]) => Object.fromEntries(rows.map((r) => [r.id, r.name]).sort());

    /** Seven things, two renamed; ids sort `a`..`g` so the pages are predictable. */
    const seed = async (stub: ScopeStub) => {
      for (const id of ['a', 'c', 'd', 'e', 'f', 'g', 'h']) await stub.invoke('ec/create', { id, name: `${id}0` });
      await stub.invoke('ec/rename', { id: 'c', name: 'c1' });
      await stub.invoke('ec/rename', { id: 'g', name: 'g1' });
    };

    /**
     * The start-up walk, with writes between its pages: each page is its own invocation, so the
     * list is not a snapshot. `position` is where the consumer will resume the stream.
     */
    const startUp = async (stub: ScopeStub, consumers: Consumer[], positionAt: 'first-page' | 'after-list') => {
      const p1 = await stub.invoke<ListPage>('ec/list', { limit: 3 });
      p1.entries.forEach((r) => consumers.forEach((c) => c.fromList(r)));
      // Between pages 1 and 2: a listed thing renamed, an unlisted one renamed, one created
      // inside the range already paged (never listed), one created after it, an unlisted one
      // deleted, and an unlisted one merged into a listed one.
      await stub.invoke('ec/rename', { id: 'a', name: 'a1' });
      await stub.invoke('ec/rename', { id: 'e', name: 'e1' });
      await stub.invoke('ec/create', { id: 'b', name: 'b0' });
      await stub.invoke('ec/create', { id: 'z', name: 'z0' });
      await stub.invoke('ec/delete', { id: 'f' });
      await stub.invoke('ec/merge', { from: 'h', into: 'c' });
      const p2 = await stub.invoke<ListPage>('ec/list', { limit: 3, cursor: p1.nextCursor! });
      p2.entries.forEach((r) => consumers.forEach((c) => c.fromList(r)));
      // Between pages 2 and 3: a listed thing deleted, the never-listed one renamed.
      await stub.invoke('ec/delete', { id: 'd' });
      await stub.invoke('ec/rename', { id: 'b', name: 'b1' });
      let cursor = p2.nextCursor;
      while (cursor) {
        const p = await stub.invoke<ListPage>('ec/list', { limit: 3, cursor });
        p.entries.forEach((r) => consumers.forEach((c) => c.fromList(r)));
        cursor = p.nextCursor;
      }
      return positionAt === 'first-page' ? p1.position : await stub.invoke<string | null>('ec/position', {});
    };

    it('rebuilds without gaps when the stream resumes from the first page’s position', async () => {
      const { stub } = await freshScope();
      await seed(stub);
      const consumers = (['payload', 'derived', 'version'] as const).map((o) => new Consumer(o));
      const from = await startUp(stub, consumers, 'first-page');
      // After the list: one more write the stream must carry.
      await stub.invoke('ec/rename', { id: 'z', name: 'z1' });
      const events = await stream(stub, from);
      for (const e of events) consumers.forEach((c) => c.apply(e));
      const expected = truth(await wholeList(stub));
      // The two dense sequences agree, event by event.
      const mismatched = events.filter((e) => e.payload && e.payload['seq'] !== e.derivedSeq);
      log(`first-page: ${events.length} events streamed; payload seq vs derived seq mismatches: ${mismatched.length}`);
      for (const c of consumers) {
        log(`first-page ${c.order}: state ${JSON.stringify(c.live()) === JSON.stringify(expected) ? 'equal' : 'DIFFERS ' + JSON.stringify(c.live())}; gaps ${c.gaps.length ? c.gaps.join('; ') : 'none'}`);
        expect(c.live()).toEqual(expected);
        expect(c.gaps).toEqual([]);
      }
      expect(mismatched).toEqual([]);
    });

    it('loses what happened during the walk when the stream resumes from after the list', async () => {
      const { stub } = await freshScope();
      await seed(stub);
      const consumers = (['payload', 'derived', 'version'] as const).map((o) => new Consumer(o));
      const from = await startUp(stub, consumers, 'after-list');
      await stub.invoke('ec/rename', { id: 'z', name: 'z1' });
      // Later: the never-listed `b` is touched again, and only then can a dense sequence see it.
      await stub.invoke('ec/rename', { id: 'b', name: 'b2' });
      const events = await stream(stub, from);
      for (const e of events) consumers.forEach((c) => c.apply(e));
      const expected = truth(await wholeList(stub));
      for (const c of consumers) {
        const live = c.live();
        const wrong = [...new Set([...Object.keys(expected), ...Object.keys(live)])].filter((k) => live[k] !== expected[k]).sort();
        log(`after-list ${c.order}: wrong ${wrong.map((k) => `${k} (has ${live[k] ?? 'nothing'}, truth ${expected[k] ?? 'gone'})`).join(', ') || 'nothing'}; gaps ${c.gaps.length ? c.gaps.join('; ') : 'none'}`);
      }
      // The dense sequences detect the loss, but only once the lost entity is touched again;
      // the version applies the late event and cannot tell anything was missed.
      expect(consumers[0]!.gaps.length).toBeGreaterThan(0);
      expect(consumers[1]!.gaps.length).toBeGreaterThan(0);
      expect(consumers[2]!.gaps).toEqual([]);
    });

    it('keeps the order through an erasure only when the sequence is outside the payload', async () => {
      const { stub, scope } = await freshScope();
      const subject = dataSubjectId.parse(ulid());
      const from = await stub.invoke<string | null>('ec/position', {});
      await stub.invoke('ec/create', { id: 'p', name: 'p0', subject });
      await stub.invoke('ec/rename', { id: 'p', name: 'p1', subject });
      await stub.invoke('ec/rename', { id: 'p', name: 'p2' });
      await host.admin.shredSubject(staff, t1, scope, subject);
      const consumers = (['payload', 'derived', 'version'] as const).map((o) => new Consumer(o));
      const events = await stream(stub, from);
      for (const e of events) consumers.forEach((c) => c.apply(e));
      log(`erasure: payloads after the shred: ${events.map((e) => (e.payload ? 'kept' : 'null')).join(', ')}`);
      for (const c of consumers) {
        log(`erasure ${c.order}: state ${JSON.stringify(c.live())}; gaps ${c.gaps.length ? c.gaps.join('; ') : 'none'}; unordered ${c.unordered.length ? c.unordered.join('; ') : 'none'}`);
      }
      expect(consumers[0]!.unordered.length).toBe(2);
      expect(consumers[0]!.gaps).toEqual(['p: 0 -> 3 (ec.renamed)']);
      expect(consumers[1]!.gaps).toEqual([]);
      expect(consumers[1]!.live()).toEqual({ p: 'p2' });
    });

    it('applies a redelivered stream once', async () => {
      const { stub } = await freshScope();
      await seed(stub);
      const consumers = (['payload', 'derived', 'version'] as const).map((o) => new Consumer(o));
      const from = await startUp(stub, consumers, 'first-page');
      const events = await stream(stub, from);
      for (const e of [...events, ...events]) consumers.forEach((c) => c.apply(e));
      const expected = truth(await wholeList(stub));
      for (const c of consumers) {
        expect(c.live()).toEqual(expected);
        expect(c.gaps).toEqual([]);
      }
      log(`redelivery: ${events.length} events delivered twice; every consumer equal, no gaps`);
    });
  });
}

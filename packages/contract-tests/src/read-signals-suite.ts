/**
 * Contract suite for the signal socket of `GET /api/reads` (#4361 rows 6 and 7, RFC live-client §4, §5
 * and §8; #4591): a page names its reads and the answers it holds, and the scope says which to ask for
 * again. What a message and a pass decide is the kernel's (`ReadSignalSession`); what is judged here is
 * that a host's sockets, its write notes and its recorded runs carry those decisions to a page, so every
 * case runs on both adapters.
 *
 * The adapter opens a socket its own way (`ReadSignalsFixture.open`) and hands the suite its hosts with
 * `READ_SIGNALS_SUITE_LIMITS`: a 20 ms pass and two sockets a person.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { permissionKey, platformActorId, principalId, scopeId as scopeIdOf, tenantId as tenantIdOf, type ScopeId, type TenantId } from '@substrat-run/contracts';
import {
  READ_SIGNAL_CLOSE,
  READ_SIGNAL_LIMITS,
  ulid,
  type ReadSignalLimits,
  type ReadSignalSession,
  type ReadTable,
  type ScopeHost,
  type ScopeStub,
} from '@substrat-run/kernel';
import { READ_TOGETHER_USE, readTogetherMod } from './read-together-module.js';
import { derivedMod } from './derived-module.js';

/** The limits a fixture's hosts run with: a pass 20 ms after a write, and two sockets a person. */
export const READ_SIGNALS_SUITE_LIMITS: ReadSignalLimits = { ...READ_SIGNAL_LIMITS, passEveryMs: 20, socketsPerPerson: 2 };

/** What a page hears on its socket. */
export interface ReadSignalsListener {
  message(text: string): void;
  close(code: number): void;
}

/** A page's end of an open signal socket. */
export interface ReadSignalsPage {
  send(text: string): void;
  close(code: number, reason: string): void;
}

/** Inside one scope, for what a page cannot do: forget, spy on runs, and write past the scope's operations. */
export interface ReadSignalsInside {
  readonly signals: ReadSignalSession;
  /** A write through the scope's own handle, which its write notes see. */
  write(sql: string): void;
  /** A write through the storage the notes do not wrap: the scope does not know it happened. */
  writeBehindNotes(sql: string): void;
}

export interface ReadSignalsFixture {
  /** Signals on. */
  readonly on: ScopeHost;
  /**
   * Signals on, each scope's grants held in the scope as a hosted scope has them, so its checks read
   * nothing outside it. May be `on` itself, where a scope's checks never read outside it anyway.
   */
  readonly local: ScopeHost;
  /** Signals off. */
  readonly off: ScopeHost;
  /**
   * Whether `on`'s checks read grants from somewhere its write notes do not see (a hosted scope's
   * directory, over a call): a refusal there is marked `partly`. A host that watches where its grants
   * live (the node host's directory) marks it `full`.
   */
  readonly grantsOutside: boolean;
  /** Open a signal socket on `stub` for the reads `table` names: the page's end, or the refusal. */
  open(stub: ScopeStub, table: ReadTable, listener: ReadSignalsListener): Promise<ReadSignalsPage | { status: number; mode: string | null }>;
  /** Run `fn` inside the scope `scopeId` that `host` provisioned. */
  inside(host: ScopeHost, scopeId: ScopeId, fn: (scope: ReadSignalsInside) => void): Promise<void>;
  cleanup(): Promise<void>;
}

const TABLE: ReadTable = {
  'together/count': { paged: false, takesInput: true },
  'together/list': { paged: true, takesInput: true },
  'together/list-visible': { paged: true, takesInput: true },
  'together/entity-note': { paged: false, takesInput: false },
  'together/clock': { paged: false, takesInput: false },
  'together/shuffled': { paged: false, takesInput: false },
  'together/refused': { paged: false, takesInput: false },
  'derived/list-notes': { paged: true, takesInput: true },
};

type Frame = { v: number; watching?: { id: string; live: string }[]; stale?: string[] };

const marks = (f: Frame) => (f.watching ? Object.fromEntries(f.watching.map((w) => [w.id, w.live])) : undefined);
const stale = (f: Frame) => f.stale;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const tokenOf = (answer: unknown) => (answer as { token: string }).token;

export function readSignalsContractSuite(adapterName: string, makeFixture: () => Promise<ReadSignalsFixture>): void {
  describe(`the signal socket of GET /api/reads (#4591): ${adapterName}`, () => {
    let fixture: ReadSignalsFixture;
    const staff = platformActorId.parse(ulid());
    const alice = principalId.parse(ulid());
    const bob = principalId.parse(ulid());
    const carol = principalId.parse(ulid());
    /** Each host's own tenant: hosts may share a control plane, or hold one each. */
    const tenants = new Map<ScopeHost, TenantId>();

    beforeAll(async () => {
      fixture = await makeFixture();
      for (const host of new Set([fixture.on, fixture.local, fixture.off])) {
        host.registerModule(readTogetherMod);
        host.registerModule(derivedMod);
        const t = tenantIdOf.parse(ulid());
        tenants.set(host, t);
        await host.admin.createTenant(staff, { id: t, slug: `read-signals-${t.slice(-6).toLowerCase()}`, name: 'Read signals' });
        await host.admin.grantEntitlement(staff, t, 'together');
        await host.admin.grantEntitlement(staff, t, 'derived');
        await host.admin.defineRole(staff, t, { key: 'reader', permissions: [READ_TOGETHER_USE], source: 'vertical' });
        await host.admin.assignRole(staff, { principalId: alice, roleKey: 'reader', node: { tenantId: t, scopeId: null } });
        const notes = ['dnote:read', 'dnote:write'].map((k) => permissionKey.parse(k));
        await host.admin.defineRole(staff, t, { key: 'noter', permissions: notes, source: 'vertical' });
        for (const p of [alice, bob]) await host.admin.assignRole(staff, { principalId: p, roleKey: 'noter', node: { tenantId: t, scopeId: null } });
      }
    });
    afterAll(async () => {
      await fixture.cleanup();
    });

    const freshScope = async (host: ScopeHost = fixture.on): Promise<ScopeId> => {
      const s = scopeIdOf.parse(ulid());
      const t = tenants.get(host)!;
      await host.provisionScope(staff, { tenantId: t, scopeId: s, vertical: 'together-vertical' });
      await host.admin.activateScope(staff, t, s);
      return s;
    };
    const stubOf = (host: ScopeHost, who: typeof alice, s: ScopeId) => host.getScope(who, tenants.get(host)!, s);

    /** Open a socket and collect what it hears. */
    async function open(stub: ScopeStub) {
      const frames: Frame[] = [];
      let closed: number | null = null;
      const page = await fixture.open(stub, TABLE, {
        message: (text) => frames.push(JSON.parse(text) as Frame),
        close: (code) => {
          closed = code;
        },
      });
      if (!('send' in page)) throw new Error(`the socket was refused: ${page.status}`);
      /** Wait for a frame `pick` finds something in, and take every frame up to it. */
      const next = async <T>(pick: (frame: Frame) => T | undefined, ms = 1_500): Promise<T> => {
        const until = Date.now() + ms;
        while (Date.now() < until) {
          const i = frames.findIndex((f) => pick(f) !== undefined);
          if (i >= 0) return pick(frames.splice(0, i + 1)[i]!)!;
          await sleep(5);
        }
        throw new Error(`no such frame in ${ms} ms; heard ${JSON.stringify(frames)}`);
      };
      const closeCode = async (ms = 1_500): Promise<number> => {
        const until = Date.now() + ms;
        while (closed === null && Date.now() < until) await sleep(5);
        return closed ?? -1;
      };
      const send = (message: unknown) => page.send(JSON.stringify({ v: 1, ...(message as object) }));
      return { page, frames, next, send, closeCode, done: () => page.close(1000, 'done') };
    }

    it('polls where the switch is off', async () => {
      const s = await freshScope(fixture.off);
      const refused = await fixture.open(await stubOf(fixture.off, alice, s), TABLE, { message: () => undefined, close: () => undefined });
      expect(refused).toEqual({ status: 501, mode: 'poll' });
    });

    it('marks each watched read, signals a commit that changed an answer, and holds the clock of the answer the page has', async () => {
      const s = await freshScope();
      const stub = await stubOf(fixture.on, alice, s);
      await stub.invoke('together/add', { first: 0, count: 2 });
      const asked = await stub.readTogether!([{ id: 'count', operation: 'together/count', input: { label: 'c' } }]);

      const page = await open(stub);
      page.send({
        watch: [
          { id: 'count', operation: 'together/count', input: { label: 'c' }, have: tokenOf(asked[0]) },
          { id: 'list', operation: 'together/list', input: { limit: 2 }, pages: 2 },
          { id: 'clock', operation: 'together/clock' },
          { id: 'shuffled', operation: 'together/shuffled' },
          { id: 'stranger', operation: 'together/add', input: { first: 9, count: 1 } },
        ],
      });
      expect(await page.next(marks)).toEqual({ stranger: 'poll', count: 'full', list: 'full', clock: 'partly', shuffled: 'poll' });
      // The page holds `count`'s answer, and none yet to `list` and `clock`: its ask is on the way, so the
      // scope says nothing of those. The answers come, and the page names them: remembered, so nothing runs.
      const answers = await stub.readTogether!([
        { id: 'list', operation: 'together/list', input: { limit: 2 }, pages: 2 },
        { id: 'clock', operation: 'together/clock' },
      ]);
      page.send({ have: answers.map((a) => ({ id: a.id, token: tokenOf(a) })) });

      // A commit: `count` and `list` changed; `clock` runs with its clock held and stays the same.
      await stub.invoke('together/add', { first: 2, count: 1 });
      expect((await page.next(stale)).sort()).toEqual(['count', 'list']);
      page.done();
    });

    /** A page watching `count`, holding its answer now; `ask` reads it again over HTTP. */
    async function watchingCount() {
      const s = await freshScope();
      const stub = await stubOf(fixture.on, alice, s);
      const ask = async () => tokenOf((await stub.readTogether!([{ id: 'count', operation: 'together/count', input: { label: 'c' } }]))[0]);
      const page = await open(stub);
      page.send({ watch: [{ id: 'count', operation: 'together/count', input: { label: 'c' }, have: await ask() }] });
      expect(await page.next(marks)).toEqual({ count: 'full' });
      let first = 0;
      const commit = () => stub.invoke('together/add', { first: first++, count: 1 });
      // Past the pass a commit queues: one that ran rows rests nine turns (20 ms each) before the next.
      const passed = () => sleep(400);
      return { s, page, ask, commit, passed };
    }

    it('tells a page `stale` once for the answer it holds, and again after it names another (#4577)', async () => {
      const { page, ask, commit, passed } = await watchingCount();
      await commit();
      expect(await page.next(stale)).toEqual(['count']);
      // The page owes the read and has not made it: another commit says nothing more.
      await commit();
      await passed();
      expect(page.frames).toEqual([]);
      page.send({ have: [{ id: 'count', token: await ask() }] });
      await commit();
      expect(await page.next(stale)).toEqual(['count']);
      page.done();
    });

    it('runs a read whose page names the answer it was told about, when a commit since went unrun (#4577)', async () => {
      const { s, page, ask, commit, passed } = await watchingCount();
      await commit();
      expect(await page.next(stale)).toEqual(['count']);
      const reread = await ask();
      await commit();
      await passed();
      // The scope forgets the answer it gave, as a sleep does: the `have` names the one it last ran.
      await fixture.inside(fixture.on, s, (scope) => {
        (scope.signals.givenAnswers as unknown as { answers: Map<string, unknown> }).answers.clear();
      });
      page.send({ have: [{ id: 'count', token: reread }] });
      expect(await page.next(stale)).toEqual(['count']);
      page.done();
    });

    it('runs a read again once its person asks for it, when the change was undone before the re-read (#4577)', async () => {
      const { s, page, ask, commit } = await watchingCount();
      await commit();
      expect(await page.next(stale)).toEqual(['count']);
      // Undone before the page re-reads: its ask comes back with the answer it holds, and a page on an
      // older client names nothing.
      await fixture.inside(fixture.on, s, (scope) => scope.write('DELETE FROM together_notes'));
      await ask();
      await commit();
      expect(await page.next(stale)).toEqual(['count']);
      page.done();
    });

    it('tells a page `stale` when its person is given a role, and again when it is taken back (#4576)', async () => {
      const s = await freshScope(fixture.local);
      const dave = principalId.parse(ulid());
      const stub = await stubOf(fixture.local, dave, s);
      const read = { id: 'visible', operation: 'together/list-visible', input: { limit: 2 }, pages: 1 };
      const [refused] = await stub.readTogether!([read]);
      expect(refused).toMatchObject({ error: expect.anything(), token: expect.any(String) });
      const page = await open(stub);
      page.send({ watch: [{ ...read, have: tokenOf(refused) }] });
      expect(await page.next(marks)).toEqual({ visible: 'full' });
      const reader = { principalId: dave, roleKey: 'reader', node: { tenantId: tenants.get(fixture.local)!, scopeId: null } };
      await fixture.local.admin.assignRole(staff, reader);
      expect(await page.next(stale)).toEqual(['visible']);
      const [answered] = await stub.readTogether!([read]);
      expect(answered).not.toHaveProperty('error');
      page.send({ have: [{ id: 'visible', token: tokenOf(answered) }] });
      await fixture.local.admin.unassignRole(staff, reader);
      expect(await page.next(stale)).toEqual(['visible']);
      page.done();
    });

    it('tells a page `stale` when a per-entity grant is given to its person, and again when staff take it back (#4586)', async () => {
      const s = await freshScope(fixture.local);
      const erin = principalId.parse(ulid());
      const stub = await stubOf(fixture.local, erin, s);
      const read = { id: 'one', operation: 'together/entity-note', input: {}, pages: 1 };
      const [refused] = await stub.readTogether!([read]);
      expect(refused).toMatchObject({ error: expect.anything(), token: expect.any(String) });
      const page = await open(stub);
      page.send({ watch: [{ ...read, have: tokenOf(refused) }] });
      expect(await page.next(marks)).toEqual({ one: 'full' });
      const at = { tenantId: tenants.get(fixture.local)!, scopeId: s };
      const held = { principalId: erin, permission: READ_TOGETHER_USE, node: at, entity: { entityType: 'togethernote', entityId: '000001' } };
      await fixture.local.admin.grant(staff, { ...held, grantedBy: alice });
      expect(await page.next(stale)).toEqual(['one']);
      const [answered] = await stub.readTogether!([read]);
      expect(answered).not.toHaveProperty('error');
      page.send({ have: [{ id: 'one', token: tokenOf(answered) }] });
      expect(await fixture.local.admin.revokeEntityGrant(staff, held)).toEqual({ changed: true });
      expect(await page.next(stale)).toEqual(['one']);
      page.done();
    });

    it('writes its pass and missed lines as the team’s log lines, stamped with the tenant and scope (#4575)', async () => {
      const lines: Record<string, unknown>[] = [];
      const keep = (text: unknown) => {
        try {
          const line = JSON.parse(String(text)) as Record<string, unknown>;
          if (line['substrat'] === 'log') lines.push(line);
        } catch {
          // Not a line of ours.
        }
      };
      const spies = [vi.spyOn(console, 'log').mockImplementation(keep), vi.spyOn(console, 'error').mockImplementation(keep)];
      try {
        const s = await freshScope();
        const stub = await stubOf(fixture.on, alice, s);
        await stub.invoke('together/add', { first: 0, count: 2 });
        const ask = async () => tokenOf((await stub.readTogether!([{ id: 'count', operation: 'together/count', input: { label: 'c' } }]))[0]);
        const page = await open(stub);
        page.send({ watch: [{ id: 'count', operation: 'together/count', input: { label: 'c' }, have: await ask() }] });
        expect(await page.next(marks)).toEqual({ count: 'full' });
        // Rows go behind the notes' back, so the person's next ask is the first to see it.
        await fixture.inside(fixture.on, s, (scope) => scope.writeBehindNotes('DELETE FROM together_notes'));
        await ask();
        await stub.invoke('together/add', { first: 5, count: 1 });
        expect(await page.next(stale)).toEqual(['count']);
        const stamp = { tenantId: tenants.get(fixture.on), scopeId: s, invocationId: null, principalKind: 'system' };
        expect(lines.find((l) => l['template'] === 'substrat: read signals missed a change an ask found')).toMatchObject({
          ...stamp, level: 'error', operation: 'together/count', fields: { missed: 1, defects: 0 },
        });
        expect(lines.find((l) => String(l['template']).startsWith('substrat: read signals pass'))).toMatchObject({
          ...stamp, level: 'info', operation: null,
          message: 'substrat: read signals pass: 1 stale of 1 suspect, 1 missed, 0 defects',
          fields: expect.objectContaining({ suspect: 1, stale: 1, commitToSignalMsP50: expect.any(Number) }),
        });
        page.done();
      } finally {
        for (const spy of spies) spy.mockRestore();
      }
    });

    it('says nothing for a commit that wrote none of a read’s tables', async () => {
      const s = await freshScope();
      const stub = await stubOf(fixture.on, alice, s);
      const [answer] = await stub.readTogether!([{ id: 'count', operation: 'together/count', input: { label: 'c' } }]);
      const page = await open(stub);
      page.send({ watch: [{ id: 'count', operation: 'together/count', input: { label: 'c' }, have: tokenOf(answer) }] });
      expect(await page.next(marks)).toEqual({ count: 'full' });
      // A write the read never looks at, which the notes see: a pass runs, and the notes call the read clean.
      await fixture.inside(fixture.on, s, (scope) => scope.write("INSERT OR REPLACE INTO derived_labels (id, name) VALUES ('elsewhere', 'Elsewhere')"));
      await sleep(120);
      expect(page.frames).toEqual([]);
      page.done();
    });

    it('gives a refusal a token, so a page that shows it is not told again', async () => {
      const s = await freshScope();
      const stub = await stubOf(fixture.on, alice, s);
      const [refused] = await stub.readTogether!([{ id: 'no', operation: 'together/refused' }]);
      expect(refused).toMatchObject({ error: expect.anything(), token: expect.any(String) });
      const page = await open(stub);
      page.send({ watch: [{ id: 'no', operation: 'together/refused', have: tokenOf(refused) }] });
      expect(await page.next(marks)).toEqual({ no: fixture.grantsOutside ? 'partly' : 'full' });
      await sleep(60);
      expect(page.frames).toEqual([]);
      page.done();
    });

    it('closes a page that speaks another version, and holds a person to their sockets (two here)', async () => {
      const s = await freshScope();
      const stub = await stubOf(fixture.on, alice, s);
      const old = await open(stub);
      old.page.send(JSON.stringify({ v: 2, watch: [] }));
      expect(await old.closeCode()).toBe(READ_SIGNAL_CLOSE.reload);

      const pages = [];
      for (let i = 0; i < 2; i++) pages.push(await open(stub));
      const third = await open(stub);
      expect(await third.closeCode()).toBe(READ_SIGNAL_CLOSE.tooMany);
      for (const p of pages) p.done();
    });

    it('runs a read whose answer depends on the person only through its check once, and each person’s check alone (row 7)', async () => {
      const s = await freshScope(fixture.local);
      const [a, b, c] = await Promise.all([alice, bob, carol].map((p) => stubOf(fixture.local, p, s)));
      await a!.invoke('derived/add-folder', { id: 'f1', name: 'Folder' });
      const read = { operation: 'derived/list-notes', input: { dfolderId: 'f1' }, pages: 1 };
      const pages = [];
      for (const stub of [a!, b!, c!]) {
        const [held] = await stub.readTogether!([{ id: 'notes', ...read }]);
        const page = await open(stub);
        page.send({ watch: [{ id: 'notes', ...read, have: tokenOf(held) }] });
        await page.next(marks);
        pages.push(page);
        expect(page.frames).toEqual([]);
      }
      await sleep(60);
      expect(pages.map((page) => page.frames)).toEqual([[], [], []]);
      const runs: string[] = [];
      await fixture.inside(fixture.local, s, (scope) => {
        const session = scope.signals as unknown as { runWatches: (...args: [unknown, unknown, unknown, { checkOnly?: boolean }]) => Promise<unknown> };
        const real = session.runWatches.bind(session);
        session.runWatches = (...args) => {
          runs.push(args[3].checkOnly ? 'check' : 'run');
          return real(...args);
        };
      });
      await a!.invoke('derived/add-note', { id: 'n1', folderId: 'f1', title: 'One', body: null, rank: 1 });
      // Alice and Bob may read the folder and are told; Carol's refusal is the same as before, and her
      // check alone decides that: she is never given the answer the others share.
      expect(await pages[0]!.next(stale)).toEqual(['notes']);
      expect(await pages[1]!.next(stale)).toEqual(['notes']);
      await sleep(60);
      // The body ran once, and each suspect person's check alone: Alice's and Bob's, and Carol's where
      // her refused read reached a table the commit wrote (a host whose checks walk the scope's links).
      expect(pages[2]!.frames).toEqual([]);
      expect(runs.filter((r) => r === 'run')).toEqual(['run']);
      expect(runs.filter((r) => r === 'check').length).toBeGreaterThanOrEqual(2);
      for (const page of pages) page.done();
    });
  });
}

/**
 * The signal socket of `GET /api/reads` on the scope object (#4361 row 6, RFC live-client §4, §5 and
 * §8): the page names its reads and the answers it holds, and the scope says which to ask for again.
 * Run against `SIGNALS_SCOPE`, the contract-test scope with the switch on and a 20 ms pass.
 */
import { env, runInDurableObject } from 'cloudflare:test';
import { beforeAll, describe, expect, it, vi } from 'vitest';
import { LIVE_MODE_HEADER, permissionKey, platformActorId, principalId, scopeId as scopeIdOf, tenantId as tenantIdOf, type ScopeId } from '@substrat-run/contracts';
import { READ_SIGNAL_CLOSE, ulid, webCryptoSecretBox, type ReadTable, type ScopeStub } from '@substrat-run/kernel';
import { derivedMod, readTogetherMod } from '@substrat-run/contract-tests';
import { CloudflareScopeHost } from './test-host.js';

const staff = platformActorId.parse(ulid());
const t = tenantIdOf.parse(ulid());
const alice = principalId.parse(ulid());
const READ_TOGETHER_USE = permissionKey.parse('together:use');
const bob = principalId.parse(ulid());
const carol = principalId.parse(ulid());

const TABLE: ReadTable = {
  'together/count': { paged: false, takesInput: true },
  'together/list': { paged: true, takesInput: true },
  'together/list-visible': { paged: true, takesInput: true },
  'together/clock': { paged: false, takesInput: false },
  'together/shuffled': { paged: false, takesInput: false },
  'together/refused': { paged: false, takesInput: false },
  'derived/list-notes': { paged: true, takesInput: true },
};

type Frame = { v: number; watching?: { id: string; live: string }[]; stale?: string[] };

let host: CloudflareScopeHost;
let off: CloudflareScopeHost;
/** Projects each scope's grants into it at provisioning, as a hosted scope has them: its checks read nothing outside. */
let local: CloudflareScopeHost;

beforeAll(async () => {
  const secretBox = webCryptoSecretBox('test-key', new Uint8Array(32).fill(7));
  host = new CloudflareScopeHost({ scope: env.SIGNALS_SCOPE, controlPlane: env.CONTROL_PLANE, secretBox });
  off = new CloudflareScopeHost({ scope: env.SCOPE, controlPlane: env.CONTROL_PLANE, secretBox });
  local = new CloudflareScopeHost({ scope: env.SIGNALS_SCOPE, controlPlane: env.CONTROL_PLANE, secretBox, scopeLocalPermissions: true });
  for (const h of [host, off, local]) h.registerModule(readTogetherMod);
  local.registerModule(derivedMod);
  await host.admin.createTenant(staff, { id: t, slug: 'read-signals', name: 'Read signals' });
  await host.admin.grantEntitlement(staff, t, 'together');
  await host.admin.grantEntitlement(staff, t, 'derived');
  await host.admin.defineRole(staff, t, { key: 'reader', permissions: [READ_TOGETHER_USE], source: 'vertical' });
  await host.admin.assignRole(staff, { principalId: alice, roleKey: 'reader', node: { tenantId: t, scopeId: null } });
  const notes = ['dnote:read', 'dnote:write'].map((k) => permissionKey.parse(k));
  await host.admin.defineRole(staff, t, { key: 'noter', permissions: notes, source: 'vertical' });
  for (const p of [alice, bob]) {
    await host.admin.assignRole(staff, { principalId: p, roleKey: 'noter', node: { tenantId: t, scopeId: null } });
  }
});

const freshScope = async (on = host): Promise<ScopeId> => {
  const s = scopeIdOf.parse(ulid());
  await on.provisionScope(staff, { tenantId: t, scopeId: s, vertical: 'together-vertical' });
  await on.admin.activateScope(staff, t, s);
  return s;
};

const upgrade = (headers: Record<string, string> = { Upgrade: 'websocket' }) => new Request('https://app.test/api/reads', { headers });

/** Open a socket and collect what it hears. */
async function open(stub: ScopeStub) {
  const response = (await stub.watchReads!(upgrade(), TABLE)) as Response;
  expect(response.status).toBe(101);
  const ws = response.webSocket!;
  ws.accept();
  const frames: Frame[] = [];
  let closed: number | null = null;
  ws.addEventListener('message', (event) => frames.push(JSON.parse(event.data as string) as Frame));
  ws.addEventListener('close', (event) => {
    closed = event.code;
  });
  /** Wait for a frame `pick` finds something in, and take every frame up to it. */
  const next = async <T>(pick: (frame: Frame) => T | undefined, ms = 1_500): Promise<T> => {
    const until = Date.now() + ms;
    while (Date.now() < until) {
      const i = frames.findIndex((f) => pick(f) !== undefined);
      if (i >= 0) return pick(frames.splice(0, i + 1)[i]!)!;
      await new Promise((r) => setTimeout(r, 5));
    }
    throw new Error(`no such frame in ${ms} ms; heard ${JSON.stringify(frames)}`);
  };
  const closeCode = async (ms = 1_500): Promise<number> => {
    const until = Date.now() + ms;
    while (closed === null && Date.now() < until) await new Promise((r) => setTimeout(r, 5));
    return closed ?? -1;
  };
  const send = (message: unknown) => ws.send(JSON.stringify({ v: 1, ...(message as object) }));
  return { ws, frames, next, send, closeCode };
}

const marks = (f: Frame) => (f.watching ? Object.fromEntries(f.watching.map((w) => [w.id, w.live])) : undefined);
const stale = (f: Frame) => f.stale;

describe('the signal socket of GET /api/reads', () => {
  it('is refused before the upgrade where it cannot open, and polls where the switch is off', async () => {
    const s = await freshScope(off);
    const plain = await off.getScope(alice, t, s);
    const notUpgrade = (await plain.watchReads!(upgrade({}), TABLE)) as Response;
    expect(notUpgrade.status).toBe(426);
    const switchedOff = (await plain.watchReads!(upgrade(), TABLE)) as Response;
    expect([switchedOff.status, switchedOff.headers.get(LIVE_MODE_HEADER)]).toEqual([501, 'poll']);
  });

  it('marks each watched read, signals a commit that changed an answer, and holds the clock of the answer the page has', async () => {
    const s = await freshScope();
    const stub = await host.getScope(alice, t, s);
    await stub.invoke('together/add', { first: 0, count: 2 });
    const asked = await stub.readTogether!([{ id: 'count', operation: 'together/count', input: { label: 'c' } }]);
    const held = (asked[0] as { token: string }).token;

    const page = await open(stub);
    page.send({
      watch: [
        { id: 'count', operation: 'together/count', input: { label: 'c' }, have: held },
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
    page.send({ have: answers.map((a) => ({ id: a.id, token: (a as { token: string }).token })) });

    // A commit: `count` and `list` changed; `clock` runs with its clock held and stays the same.
    await stub.invoke('together/add', { first: 2, count: 1 });
    expect((await page.next(stale)).sort()).toEqual(['count', 'list']);
    page.ws.close(1000, 'done');
  });

  /** A page watching `count`, holding its answer now; `ask` reads it again over HTTP. */
  async function watchingCount() {
    const s = await freshScope();
    const stub = await host.getScope(alice, t, s);
    const ask = async () => ((await stub.readTogether!([{ id: 'count', operation: 'together/count', input: { label: 'c' } }]))[0] as { token: string }).token;
    const page = await open(stub);
    page.send({ watch: [{ id: 'count', operation: 'together/count', input: { label: 'c' }, have: await ask() }] });
    expect(await page.next(marks)).toEqual({ count: 'full' });
    let first = 0;
    const commit = () => stub.invoke('together/add', { first: first++, count: 1 });
    // Past the pass a commit queues: one that ran rows rests nine turns (20 ms each) before the next.
    const passed = () => new Promise((r) => setTimeout(r, 400));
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
    page.ws.close(1000, 'done');
  });

  it('runs a read whose page names the answer it was told about, when a commit since went unrun (#4577)', async () => {
    const { s, page, ask, commit, passed } = await watchingCount();
    await commit();
    expect(await page.next(stale)).toEqual(['count']);
    const reread = await ask();
    await commit();
    await passed();
    // The scope forgets the answer it gave, as a sleep does: the `have` names the one it last ran.
    await runInDurableObject(env.SIGNALS_SCOPE.get(env.SIGNALS_SCOPE.idFromName(s)), (instance) => {
      (instance as unknown as { givenAnswers: { answers: Map<string, unknown> } }).givenAnswers.answers.clear();
    });
    page.send({ have: [{ id: 'count', token: reread }] });
    expect(await page.next(stale)).toEqual(['count']);
    page.ws.close(1000, 'done');
  });

  it('runs a read again once its person asks for it, when the change was undone before the re-read (#4577)', async () => {
    const { s, page, ask, commit } = await watchingCount();
    await commit();
    expect(await page.next(stale)).toEqual(['count']);
    // Undone before the page re-reads: its ask comes back with the answer it holds, and a page on an
    // older client names nothing.
    await runInDurableObject(env.SIGNALS_SCOPE.get(env.SIGNALS_SCOPE.idFromName(s)), (instance) => {
      (instance as unknown as { sql: SqlStorage }).sql.exec('DELETE FROM together_notes');
    });
    await ask();
    await commit();
    expect(await page.next(stale)).toEqual(['count']);
    page.ws.close(1000, 'done');
  });

  it('tells a page `stale` when the control plane gives its person a role, and again when it takes it back (#4576)', async () => {
    const s = await freshScope(local);
    const dave = principalId.parse(ulid());
    const stub = await local.getScope(dave, t, s);
    const read = { id: 'visible', operation: 'together/list-visible', input: { limit: 2 }, pages: 1 };
    const [refused] = await stub.readTogether!([read]);
    expect(refused).toMatchObject({ error: expect.anything(), token: expect.any(String) });
    const page = await open(stub);
    page.send({ watch: [{ ...read, have: (refused as { token: string }).token }] });
    expect(await page.next(marks)).toEqual({ visible: 'full' });
    const reader = { principalId: dave, roleKey: 'reader', node: { tenantId: t, scopeId: null } };
    await local.admin.assignRole(staff, reader);
    expect(await page.next(stale)).toEqual(['visible']);
    const [answered] = await stub.readTogether!([read]);
    expect(answered).not.toHaveProperty('error');
    page.send({ have: [{ id: 'visible', token: (answered as { token: string }).token }] });
    await local.admin.unassignRole(staff, reader);
    expect(await page.next(stale)).toEqual(['visible']);
    page.ws.close(1000, 'done');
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
      const stub = await host.getScope(alice, t, s);
      await stub.invoke('together/add', { first: 0, count: 2 });
      const ask = async () => ((await stub.readTogether!([{ id: 'count', operation: 'together/count', input: { label: 'c' } }]))[0] as { token: string }).token;
      const page = await open(stub);
      page.send({ watch: [{ id: 'count', operation: 'together/count', input: { label: 'c' }, have: await ask() }] });
      expect(await page.next(marks)).toEqual({ count: 'full' });
      // Rows go behind the notes' back, through the storage the notes do not wrap: so the person's next ask
      // is the first to see it.
      await runInDurableObject(env.SIGNALS_SCOPE.get(env.SIGNALS_SCOPE.idFromName(s)), (instance) => {
        (instance as unknown as { ctx: DurableObjectState }).ctx.storage.sql.exec('DELETE FROM together_notes');
      });
      await ask();
      await stub.invoke('together/add', { first: 5, count: 1 });
      expect(await page.next(stale)).toEqual(['count']);
      const stamp = { tenantId: t, scopeId: s, invocationId: null, principalKind: 'system' };
      expect(lines.find((l) => l['template'] === 'substrat: read signals missed a change an ask found')).toMatchObject({
        ...stamp, level: 'error', operation: 'together/count', fields: { missed: 1, defects: 0 },
      });
      expect(lines.find((l) => String(l['template']).startsWith('substrat: read signals pass'))).toMatchObject({
        ...stamp, level: 'info', operation: null,
        message: 'substrat: read signals pass: 1 stale of 1 suspect, 1 missed, 0 defects',
        fields: expect.objectContaining({ suspect: 1, stale: 1, commitToSignalMsP50: expect.any(Number) }),
      });
      page.ws.close(1000, 'done');
    } finally {
      for (const spy of spies) spy.mockRestore();
    }
  });

  it('says nothing for a commit that wrote none of a read’s tables', async () => {
    const s = await freshScope();
    const stub = await host.getScope(alice, t, s);
    const [answer] = await stub.readTogether!([{ id: 'count', operation: 'together/count', input: { label: 'c' } }]);
    const page = await open(stub);
    page.send({ watch: [{ id: 'count', operation: 'together/count', input: { label: 'c' }, have: (answer as { token: string }).token }] });
    expect(await page.next(marks)).toEqual({ count: 'full' });
    // A write the read never looks at, through the object's own handle: a pass runs, and the notes
    // call the read clean.
    await runInDurableObject(env.SIGNALS_SCOPE.get(env.SIGNALS_SCOPE.idFromName(s)), (instance) => {
      (instance as unknown as { sql: SqlStorage }).sql.exec(
        "INSERT INTO _substrat_meta (key, value) VALUES ('test-elsewhere', '1') ON CONFLICT (key) DO UPDATE SET value = value || '1'",
      );
    });
    await new Promise((r) => setTimeout(r, 120));
    expect(page.frames).toEqual([]);
    page.ws.close(1000, 'done');
  });

  it('gives a refusal a token, so a page that shows it is not told again', async () => {
    const s = await freshScope();
    const stub = await host.getScope(alice, t, s);
    const [refused] = await stub.readTogether!([{ id: 'no', operation: 'together/refused' }]);
    expect(refused).toMatchObject({ error: expect.anything(), token: expect.any(String) });
    const page = await open(stub);
    page.send({ watch: [{ id: 'no', operation: 'together/refused', have: (refused as { token: string }).token }] });
    expect(await page.next(marks)).toEqual({ no: 'partly' });
    await new Promise((r) => setTimeout(r, 60));
    expect(page.frames).toEqual([]);
    page.ws.close(1000, 'done');
  });

  it('closes a page that speaks another version, and holds a person to their sockets (two in this class)', async () => {
    const s = await freshScope();
    const stub = await host.getScope(alice, t, s);
    const old = await open(stub);
    old.ws.send(JSON.stringify({ v: 2, watch: [] }));
    expect(await old.closeCode()).toBe(READ_SIGNAL_CLOSE.reload);

    const pages = [];
    for (let i = 0; i < 2; i++) pages.push(await open(stub));
    const third = await open(stub);
    expect(await third.closeCode()).toBe(READ_SIGNAL_CLOSE.tooMany);
    for (const p of pages) p.ws.close(1000, 'done');
  });

  it('runs a read whose answer depends on the person only through its check once, and each person’s check alone (row 7)', async () => {
    const s = await freshScope(local);
    const object = env.SIGNALS_SCOPE.get(env.SIGNALS_SCOPE.idFromName(s));
    const [a, b, c] = await Promise.all([local.getScope(alice, t, s), local.getScope(bob, t, s), local.getScope(carol, t, s)]);
    await a.invoke('derived/add-folder', { id: 'f1', name: 'Folder' });
    const read = { operation: 'derived/list-notes', input: { dfolderId: 'f1' }, pages: 1 };
    const pages = [];
    for (const stub of [a, b, c]) {
      const [held] = await stub.readTogether!([{ id: 'notes', ...read }]);
      const page = await open(stub);
      page.send({ watch: [{ id: 'notes', ...read, have: (held as { token: string }).token }] });
      await page.next(marks);
      pages.push(page);
      expect(page.frames).toEqual([]);
    }
    await new Promise((r) => setTimeout(r, 60));
    expect(pages.map((page) => page.frames)).toEqual([[], [], []]);
    const runs: string[] = [];
    await runInDurableObject(object, (instance) => {
      const inside = instance as unknown as { runWatches: (...args: [unknown, unknown, unknown, { checkOnly?: boolean }]) => Promise<unknown> };
      const real = inside.runWatches.bind(inside);
      inside.runWatches = (...args) => {
        runs.push(args[3].checkOnly ? 'check' : 'run');
        return real(...args);
      };
    });
    await a.invoke('derived/add-note', { id: 'n1', folderId: 'f1', title: 'One', body: null, rank: 1 });
    // Alice and Bob may read the folder and are told; Carol's refusal is the same as before, and her
    // check alone decides that: she is never given the answer the others share.
    expect(await pages[0]!.next(stale)).toEqual(['notes']);
    expect(await pages[1]!.next(stale)).toEqual(['notes']);
    await new Promise((r) => setTimeout(r, 60));
    expect([pages[2]!.frames, runs.sort()]).toEqual([[], ['check', 'check', 'check', 'run']]);
    for (const page of pages) page.ws.close(1000, 'done');
  });
});

/**
 * The signal socket of `GET /api/reads` on the scope object (#4361 row 6, RFC live-client §4, §5 and
 * §8): the page names its reads and the answers it holds, and the scope says which to ask for again.
 * Run against `SIGNALS_SCOPE`, the contract-test scope with the switch on and a 20 ms pass.
 */
import { env, runInDurableObject } from 'cloudflare:test';
import { beforeAll, describe, expect, it } from 'vitest';
import { LIVE_MODE_HEADER, permissionKey, platformActorId, principalId, scopeId as scopeIdOf, tenantId as tenantIdOf, type ScopeId } from '@substrat-run/contracts';
import { READ_SIGNAL_CLOSE, ulid, webCryptoSecretBox, type ReadTable, type ScopeStub } from '@substrat-run/kernel';
import { readTogetherMod } from '@substrat-run/contract-tests';
import { CloudflareScopeHost } from './test-host.js';

const staff = platformActorId.parse(ulid());
const t = tenantIdOf.parse(ulid());
const alice = principalId.parse(ulid());
const READ_TOGETHER_USE = permissionKey.parse('together:use');

const TABLE: ReadTable = {
  'together/count': { paged: false, takesInput: true },
  'together/list': { paged: true, takesInput: true },
  'together/clock': { paged: false, takesInput: false },
  'together/shuffled': { paged: false, takesInput: false },
  'together/refused': { paged: false, takesInput: false },
};

type Frame = { v: number; watching?: { id: string; live: string }[]; stale?: string[] };

let host: CloudflareScopeHost;
let off: CloudflareScopeHost;

beforeAll(async () => {
  const secretBox = webCryptoSecretBox('test-key', new Uint8Array(32).fill(7));
  host = new CloudflareScopeHost({ scope: env.SIGNALS_SCOPE, controlPlane: env.CONTROL_PLANE, secretBox });
  off = new CloudflareScopeHost({ scope: env.SCOPE, controlPlane: env.CONTROL_PLANE, secretBox });
  for (const h of [host, off]) h.registerModule(readTogetherMod);
  await host.admin.createTenant(staff, { id: t, slug: 'read-signals', name: 'Read signals' });
  await host.admin.grantEntitlement(staff, t, 'together');
  await host.admin.defineRole(staff, t, { key: 'reader', permissions: [READ_TOGETHER_USE], source: 'vertical' });
  await host.admin.assignRole(staff, { principalId: alice, roleKey: 'reader', node: { tenantId: t, scopeId: null } });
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
    // The page holds no answer to `list` and `clock` yet; it holds `count`'s.
    expect((await page.next(stale)).sort()).toEqual(['clock', 'list']);

    // The page asks, and names what it now holds: remembered, so nothing runs and nothing is said.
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
});

/**
 * The whole loop in random orders (#4361 row 6, RFC live-client §5): app-client's own core as the page,
 * the scope object as the scope, and nothing polling. Another person's writes, the page's own writes,
 * a socket dropped and opened again, and answers that come back in another order than they were asked
 * for are shuffled; when it has all settled, every read the page shows is the answer a fresh ask gives.
 * A page left behind here would stay behind, since only a signal or the page's own write asks again.
 *
 * Over the 2 s a workerd test is given: each run is a sequence of real passes 20 ms apart plus a 400 ms
 * settle, about 1 s each, and one run says little. Three seeds: 7 fails when a re-sent watch carries no
 * `have`, and 42 and 123 are orders that once left a socket behind. The three took 10 s on a machine at
 * load 60, so the timeout is 60 s.
 */
import { env } from 'cloudflare:test';
import { beforeAll, expect, it } from 'vitest';
import { permissionKey, platformActorId, principalId, scopeId as scopeIdOf, tenantId as tenantIdOf } from '@substrat-run/contracts';
import { ulid, webCryptoSecretBox, type ReadTable, type ScopeStub } from '@substrat-run/kernel';
import { readTogetherMod } from '@substrat-run/contract-tests';
import { connect, type Connection, type ReadOf, type SignalSocket } from '@substrat-run/app-client';
import { CloudflareScopeHost } from './test-host.js';

const staff = platformActorId.parse(ulid());
const t = tenantIdOf.parse(ulid());
const alice = principalId.parse(ulid());
const TABLE: ReadTable = {
  'together/count': { paged: false, takesInput: true },
  'together/list': { paged: true, takesInput: true },
};
const READS: ReadOf<unknown>[] = [
  { operation: 'together/count', method: 'count', input: { label: 'c' } },
  { operation: 'together/list', method: 'list', input: { limit: 2 }, paged: true },
];

let host: CloudflareScopeHost;
beforeAll(async () => {
  host = new CloudflareScopeHost({ scope: env.SIGNALS_SCOPE, controlPlane: env.CONTROL_PLANE, secretBox: webCryptoSecretBox('test-key', new Uint8Array(32).fill(7)) });
  host.registerModule(readTogetherMod);
  await host.admin.createTenant(staff, { id: t, slug: 'read-signals-order', name: 'Read signals order' });
  await host.admin.grantEntitlement(staff, t, 'together');
  await host.admin.defineRole(staff, t, { key: 'reader', permissions: [permissionKey.parse('together:use')], source: 'vertical' });
  await host.admin.assignRole(staff, { principalId: alice, roleKey: 'reader', node: { tenantId: t, scopeId: null } });
});

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
/** A small seeded generator, so a failing order can be run again. */
const randomFrom = (seed: number) => () => ((seed = (seed * 1_103_515_245 + 12_345) % 2 ** 31) / 2 ** 31);

async function run(seed: number): Promise<void> {
  const random = randomFrom(seed);
  const s = scopeIdOf.parse(ulid());
  await host.provisionScope(staff, { tenantId: t, scopeId: s, vertical: 'together-vertical' });
  await host.admin.activateScope(staff, t, s);
  const stub: ScopeStub = await host.getScope(alice, t, s);
  let first = 0;
  const write = () => stub.invoke('together/add', { first: (first += 3), count: 1 });

  // The page's sockets, over the object's own; `drop` ends one from the page's side.
  const drops: (() => void)[] = [];
  const log: string[] = [];
  const openSocket = (): SignalSocket => {
    let ws: WebSocket | undefined;
    let gone = false;
    const socket: SignalSocket = {
      send: (data) => {
        log.push(`-> ${data}`);
        ws?.send(data);
      },
      close: () => ws?.close(1000),
      onopen: null,
      onmessage: null,
      onclose: null,
    };
    void (stub.watchReads!(new Request('https://app.test/api/reads', { headers: { Upgrade: 'websocket' } }), TABLE) as Promise<Response>).then((res) => {
      // A refused handshake is a close with 1006 to a browser.
      if (!res.webSocket) return gone || (log.push(`refused ${res.status}`), socket.onclose?.({ code: 1006 }));
      ws = res.webSocket;
      ws.accept();
      // Dropped before it opened: the page has moved on, so it is closed at once.
      if (gone) return ws.close(1000);
      log.push('open');
      ws.addEventListener('message', (e) => gone || (log.push(`<- ${e.data}`), socket.onmessage?.({ data: e.data })));
      ws.addEventListener('close', (e) => gone || (log.push(`closed ${e.code}`), socket.onclose?.({ code: e.code })));
      socket.onopen?.({});
    }, (err: unknown) => gone || (log.push(`failed ${String(err)}`), socket.onclose?.({ code: 1006 })));
    // Only an open socket is dropped: a page told to go away before its socket opened rests and polls
    // (RFC §2, a network that blocks upgrades), and this test has no poll.
    const drop = () => {
      if (gone || !ws) return;
      log.push('drop');
      gone = true;
      ws?.close(1000);
      socket.onclose?.({ code: 4000 });
    };
    drops.push(drop);
    return socket;
  };
  // The batch as the app's route serves it, each answer held back a while so they cross.
  const askReads = async (body: unknown): Promise<Response> => {
    const { reads } = body as { reads: Parameters<NonNullable<ScopeStub['readTogether']>>[0] };
    const answers = await stub.readTogether!(reads);
    await sleep(random() * 40);
    const wire = answers.map((a) => ('error' in a ? { id: a.id, problem: { status: 403 }, ...(a.token ? { token: a.token } : {}) } : a));
    return new Response(JSON.stringify({ v: 1, answers: wire }));
  };
  const connection: Connection = connect({ askReads }, { pollEveryMs: 3_600_000, openSocket, signals: 'https://app.test/api/reads' });

  // What the page shows: the token of the answer to its latest ask, as an adapter keeps it.
  const shown = READS.map((read) => {
    const live = connection.live(read);
    const page = { token: undefined as string | undefined, asked: 0 };
    const ask = async () => {
      const n = ++page.asked;
      const got = await live.read({ pages: 1, have: page.token });
      if (n === page.asked) page.token = got.token;
    };
    live.onStale(() => void ask());
    void ask();
    return page;
  });

  try {
    for (let step = 0; step < 16; step++) {
      const roll = random();
      if (roll < 0.45) {
        await write();
        log.push('write');
      } else if (roll < 0.65) {
        await write();
        log.push('own write');
        connection.stale();
      } else if (roll < 0.75) drops.at(-1)?.();
      await sleep(random() * 30);
    }
    // Settled: passes are 20 ms apart, and every answer has come.
    await sleep(400);
    const fresh = await stub.readTogether!(READS.map((r, i) => ({ id: String(i), operation: r.operation, input: r.input, ...(r.paged ? { pages: 1 } : {}) })));
    expect(shown.map((p) => p.token), `seed ${seed}\n${log.join('\n')}`).toEqual(fresh.map((a) => (a as { token: string }).token));
  } finally {
    connection.close();
  }
}

it('leaves no page behind, whatever the order', async () => {
  for (const seed of [7, 42, 123]) await run(seed);
}, 60_000);

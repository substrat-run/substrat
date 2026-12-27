/**
 * Signals for reads behind a facet that keeps throwing. A pass that failed is queued again, and only a
 * pass that ran closes a socket at the end of its life, so a facet that never answers held the object
 * awake on the pass timer for as long as a page stayed open. After `READS_FAILED_POLL` failed calls in a
 * row the supervisor closes the sockets with `poll`. The page here follows the app-client's own rule
 * (`packages/app-client/src/signals.ts`): `again` opens another socket at once, and `poll` opens none until
 * the tab is looked at again.
 */
import { env, runInDurableObject } from 'cloudflare:test';
import { describe, expect, it } from 'vitest';
import { principalId, scopeId, tenantId } from '@substrat-run/contracts';
import { READ_SIGNAL_CLOSE, READ_SIGNAL_LIMITS, ulid, type ReadTable, type ScopeStub } from '@substrat-run/kernel';
import { CloudflareScopeHost } from '../src/host.js';
import { READS_FAILED_POLL } from '../src/scope-supervisor-do.js';
import { MODULES, OWNER_ROLE_KEY, ROLES, permissions } from './fixture/module.js';
import type { FixtureEnv } from './fixture/worker.js';

const e = env as unknown as FixtureEnv;
const owner = principalId.parse(ulid());
const TABLE: ReadTable = { 'facets/count': { paged: false, takesInput: false } };
const host = new CloudflareScopeHost({ scope: e.SIGNALS_SCOPE, permissions });
for (const m of MODULES) host.registerModule(m);

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function until(ok: () => boolean, ms = 3_000): Promise<void> {
  const end = Date.now() + ms;
  while (!ok()) {
    if (Date.now() > end) throw new Error(`not settled in ${ms} ms`);
    await sleep(10);
  }
}

async function freshScope(): Promise<{ s: string; stub: ScopeStub; have: string }> {
  const t = tenantId.parse(ulid());
  const s = scopeId.parse(ulid());
  await host.provisionScopeLocal({ tenantId: t, scopeId: s, owner, roles: ROLES, ownerRoleKey: OWNER_ROLE_KEY });
  const stub = await host.getScope(owner, t, s);
  await stub.invoke('facets/touch', { noteId: 'a' });
  const [asked] = await stub.readTogether!([{ id: 'count', operation: 'facets/count' }]);
  return { s, stub, have: (asked as { token: string }).token };
}

/**
 * The supervisor's facet, with `readsPass` and `readsMessage` answering by script: `true` runs the facet's
 * own, `false` throws, and a call past the end runs the facet's own. Counts the calls of each.
 */
async function scriptFacet(s: string, script: { readsPass?: boolean[]; readsMessage?: boolean[] }) {
  const calls = { readsPass: 0, readsMessage: 0 };
  await runInDurableObject(e.SIGNALS_SCOPE.get(e.SIGNALS_SCOPE.idFromName(s)) as DurableObjectStub, async (_i, state) => {
    type Stub = Record<string, (...a: unknown[]) => unknown>;
    const real = (state as unknown as { facets: { get(...a: unknown[]): Stub; abort(...a: unknown[]): void } }).facets;
    const facets = {
      abort: (...a: unknown[]) => real.abort(...a),
      get: (...a: unknown[]) =>
        new Proxy(real.get(...a), {
          get: (stub, name: string) => (...args: unknown[]) => {
            if (name === 'readsPass' || name === 'readsMessage') {
              const runs = script[name]?.[calls[name]++] ?? true;
              if (!runs) return Promise.reject(new Error(`the facet's ${name} threw`));
            }
            return stub[name]!(...args);
          },
        }),
    };
    Object.defineProperty(state, 'facets', { configurable: true, value: facets });
  });
  return calls;
}

/** A page, as the app-client is one: it watches on open, opens again on `again`, and rests on `poll`. */
async function page(stub: ScopeStub, have: string) {
  const closes: number[] = [];
  let opened = 0;
  let ws: WebSocket | undefined;
  const connect = async () => {
    const response = (await stub.watchReads!(new Request('https://app.test/api/reads', { headers: { Upgrade: 'websocket' } }), TABLE)) as Response;
    expect(response.status).toBe(101);
    const socket = response.webSocket!;
    socket.accept();
    opened++;
    ws = socket;
    socket.addEventListener('close', (event) => {
      closes.push(event.code);
      ws = undefined;
      if (event.code === READ_SIGNAL_CLOSE.again) void connect();
    });
    socket.send(JSON.stringify({ v: 1, watch: [{ id: 'count', operation: 'facets/count', have }] }));
  };
  await connect();
  return { closes, opened: () => opened, close: () => ws?.close() };
}

describe('signals for reads behind a facet that keeps throwing', () => {
  it('closes the sockets with poll after three failed passes in a row, a good pass starting the count again', async () => {
    expect(READS_FAILED_POLL).toBe(3);
    // The fixture's facet passes every 20 ms; the platform's pass waits 250.
    expect(READ_SIGNAL_LIMITS.passEveryMs).toBe(250);
    const { s, stub, have } = await freshScope();
    // A failure, a good pass, then failures until the sockets close.
    const calls = await scriptFacet(s, { readsPass: [false, true, false, false, false, false] });
    const p = await page(stub, have);
    await stub.invoke('facets/touch', { noteId: 'b' });
    await until(() => calls.readsPass >= 2);
    // The good pass cleared the count: the socket closes on the third failure after it, not the second.
    await stub.invoke('facets/touch', { noteId: 'c' });
    await until(() => p.closes.length > 0);
    expect([calls.readsPass, p.closes, p.opened()]).toEqual([5, [READ_SIGNAL_CLOSE.poll], 1]);
    // The page rests and no pass is queued: the object may sleep.
    await sleep(100);
    expect([calls.readsPass, p.opened()]).toEqual([5, 1]);
  });

  it('a page whose messages keep failing reopens twice and then polls', async () => {
    const { s, stub, have } = await freshScope();
    const calls = await scriptFacet(s, { readsMessage: [false, false, false, false] });
    const p = await page(stub, have);
    await until(() => p.closes.includes(READ_SIGNAL_CLOSE.poll));
    await sleep(100);
    expect([calls.readsMessage, p.closes, p.opened()]).toEqual([
      3,
      [READ_SIGNAL_CLOSE.again, READ_SIGNAL_CLOSE.again, READ_SIGNAL_CLOSE.poll],
      3,
    ]);
  });
});

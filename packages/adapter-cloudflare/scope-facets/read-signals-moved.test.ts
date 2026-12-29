/**
 * A scope that moves between the object form and the facet (a move into the facet, a rollback out of it):
 * the copy a move seals closes its open live-read sockets, with the code the page opens another on, and
 * the supervisor a rollback seals does the same. The object form's own move to another script is held in
 * `test/read-signals-moved.test.ts`.
 */
import { env } from 'cloudflare:test';
import { expect, it } from 'vitest';
import { principalId, scopeId, tenantId } from '@substrat-run/contracts';
import { READ_SIGNAL_CLOSE, ulid, type ReadTable } from '@substrat-run/kernel';
import { CloudflareScopeHost } from '../src/host.js';
import { MODULES, OWNER_ROLE_KEY, ROLES, permissions } from './fixture/module.js';
import type { FixtureEnv } from './fixture/worker.js';

const e = env as unknown as FixtureEnv;
const owner = principalId.parse(ulid());
const TABLE: ReadTable = { 'facets/count': { paged: false, takesInput: false } };
const routed = new CloudflareScopeHost({ scope: e.OBJECT_SIGNALS_SCOPE, permissions, supervisedScope: e.SIGNALS_SCOPE });
for (const m of MODULES) routed.registerModule(m);

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function until(ok: () => boolean, ms = 5_000): Promise<void> {
  const end = Date.now() + ms;
  while (!ok()) {
    if (Date.now() > end) throw new Error(`not settled in ${ms} ms`);
    await sleep(10);
  }
}

it('closes a page\'s live reads with the code that opens another, whichever way the scope moves', async () => {
  const t = tenantId.parse(ulid());
  const s = scopeId.parse(ulid());
  await routed.provisionScopeLocal({ tenantId: t, scopeId: s, owner, roles: ROLES, ownerRoleKey: OWNER_ROLE_KEY });
  await (await routed.getScope(owner, t, s)).invoke('facets/touch', { noteId: 'a' });

  const open = async () => {
    const stub = await routed.getScope(owner, t, s);
    const response = (await stub.watchReads!(new Request('https://app.test/api/reads', { headers: { Upgrade: 'websocket' } }), TABLE)) as Response;
    expect(response.status).toBe(101);
    const ws = response.webSocket!;
    ws.accept();
    const closes: number[] = [];
    ws.addEventListener('close', (event) => closes.push(event.code));
    return closes;
  };

  const feed = async () => {
    const response = await routed.liveReads.subscribe({
      tenantId: t,
      scopeId: s,
      principal: owner,
      request: new Request('https://app.test/live', {
        headers: { Upgrade: 'websocket', Connection: 'Upgrade', 'Sec-WebSocket-Version': '13', 'Sec-WebSocket-Key': 'dGhlIHNhbXBsZSBub25jZQ==' },
      }),
    });
    expect(response.status).toBe(101);
    const ws = response.webSocket!;
    ws.accept();
    const closes: number[] = [];
    ws.addEventListener('close', (event) => closes.push(event.code));
    return closes;
  };

  // Into the facet: the object form's copy is sealed, and its sockets close.
  const held = await open();
  const heldFeed = await feed();
  await sleep(50);
  expect(held).toEqual([]);
  await routed.moveScopeIntoFacetLocal(s);
  await until(() => held.length > 0);
  expect(held).toEqual([READ_SIGNAL_CLOSE.again]);
  await until(() => heldFeed.length > 0);
  expect(heldFeed).toEqual([1012]);

  // The facet serves it now: a socket opened there closes when the rollback seals it.
  const supervised = await open();
  const supervisedFeed = await feed();
  await sleep(50);
  expect(supervised).toEqual([]);
  await routed.rollbackScopeFromFacetLocal(s);
  await until(() => supervised.length > 0);
  expect(supervised).toEqual([READ_SIGNAL_CLOSE.again]);
  await until(() => supervisedFeed.length > 0);
  expect(supervisedFeed).toEqual([1012]);
});

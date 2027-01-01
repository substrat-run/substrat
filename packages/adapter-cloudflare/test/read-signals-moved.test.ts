/**
 * The signal socket of a scope that moved to another script: the old copy closes it when the copy is
 * sealed, with the code every other turn of the revision uses, so the page connects again and is routed
 * to the new place; a socket opened on the old copy after that is refused.
 */
import { env } from 'cloudflare:test';
import { expect, it } from 'vitest';
import { permissionKey, platformActorId, principalId, scopeId as scopeIdOf, tenantId as tenantIdOf } from '@substrat-run/contracts';
import { READ_SIGNAL_CLOSE, ulid, webCryptoSecretBox, type ReadTable } from '@substrat-run/kernel';
import { readTogetherMod } from '@substrat-run/contract-tests';
import { CloudflareScopeHost } from './test-host.js';

const secretBox = webCryptoSecretBox('test-key', new Uint8Array(32).fill(7));
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function until(ok: () => boolean, ms = 3_000): Promise<void> {
  const end = Date.now() + ms;
  while (!ok()) {
    if (Date.now() > end) throw new Error(`not settled in ${ms} ms`);
    await sleep(5);
  }
}
const table: ReadTable = { 'together/count': { paged: false, takesInput: true } };

it("a moved scope's old copy closes its open live connections once the seal is written, and refuses a new one", async () => {
  const host = new CloudflareScopeHost({ scope: env.SIGNALS_SCOPE, controlPlane: env.CONTROL_PLANE, secretBox });
  host.registerModule(readTogetherMod);
  const staff = platformActorId.parse(ulid());
  const alice = principalId.parse(ulid());
  const t = tenantIdOf.parse(ulid());
  const s = scopeIdOf.parse(ulid());
  await host.admin.createTenant(staff, { id: t, slug: `moved-${t.toLowerCase()}`, name: 'Moved reads' });
  await host.admin.grantEntitlement(staff, t, 'together');
  await host.admin.defineRole(staff, t, { key: 'reader', permissions: [permissionKey.parse('together:use')], source: 'vertical' });
  await host.admin.assignRole(staff, { principalId: alice, roleKey: 'reader', node: { tenantId: t, scopeId: null } });
  await host.provisionScope(staff, { tenantId: t, scopeId: s, vertical: 'together-vertical' });
  await host.admin.activateScope(staff, t, s);
  const stub = await host.getScope(alice, t, s);

  const open = async () => (await stub.watchReads!(new Request('https://app.test/api/reads', { headers: { Upgrade: 'websocket' } }), table)) as Response;
  const first = await open();
  const ws = first.webSocket!;
  ws.accept();
  const closes: number[] = [];
  ws.addEventListener('close', (event) => closes.push(event.code));
  // A live feed (an untagged socket) is open on the same copy.
  const feedResponse = await host.liveReads.subscribe({
    tenantId: t,
    scopeId: s,
    principal: alice,
    request: new Request('https://app.test/live', {
      headers: { Upgrade: 'websocket', Connection: 'Upgrade', 'Sec-WebSocket-Version': '13', 'Sec-WebSocket-Key': 'dGhlIHNhbXBsZSBub25jZQ==' },
    }),
  });
  expect(feedResponse.status).toBe(101);
  const feed = feedResponse.webSocket!;
  feed.accept();
  const feedCloses: number[] = [];
  feed.addEventListener('close', (event) => feedCloses.push(event.code));
  await sleep(50);
  expect(closes).toEqual([]);
  expect(feedCloses).toEqual([]);

  // A wipe refused (the store was loaded since the export read it) leaves the scope served here: its sockets stay.
  const { loadStamp } = await host.exportScopeStampedLocal(s);
  const away = { to: 'elsewhere', at: new Date().toISOString() };
  expect(await host.wipeCarriedLocal(s, ulid(), away)).toBe(false);
  await sleep(100);
  expect(closes).toEqual([]);
  expect(feedCloses).toEqual([]);

  // The seal is written: the socket closes with the code its client opens another on, once.
  expect(await host.wipeCarriedLocal(s, loadStamp, away)).toBe(true);
  await until(() => closes.length > 0);
  await sleep(50);
  expect(closes).toEqual([READ_SIGNAL_CLOSE.again]);
  await until(() => feedCloses.length > 0);
  expect(feedCloses).toEqual([1012]);

  // A socket opened on the old copy afterwards is refused, not served.
  await expect(open()).rejects.toThrow(/carried to another script/);
});

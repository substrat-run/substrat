/**
 * Signals for reads on a scope object whose runs keep failing as a whole (its migrations failing closed).
 * Each such pass says `again`, and a socket closed at the end of its life is opened again at once, so the
 * object passed every `passDelay` for as long as a page stayed open. After three such passes in a row the
 * session closes the sockets with `poll`; a pass whose runs ran clears the count. The facet form's own
 * failures are held in `scope-facets/read-signals-failing.test.ts`.
 */
import { env, runInDurableObject } from 'cloudflare:test';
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

it('closes the sockets with poll after three passes in a row whose runs failed, a pass that ran starting the count again', async () => {
  const host = new CloudflareScopeHost({ scope: env.SIGNALS_SCOPE, controlPlane: env.CONTROL_PLANE, secretBox });
  host.registerModule(readTogetherMod);
  const staff = platformActorId.parse(ulid());
  const alice = principalId.parse(ulid());
  const t = tenantIdOf.parse(ulid());
  const s = scopeIdOf.parse(ulid());
  await host.admin.createTenant(staff, { id: t, slug: `failing-${t.toLowerCase()}`, name: 'Failing reads' });
  await host.admin.grantEntitlement(staff, t, 'together');
  await host.admin.defineRole(staff, t, { key: 'reader', permissions: [permissionKey.parse('together:use')], source: 'vertical' });
  await host.admin.assignRole(staff, { principalId: alice, roleKey: 'reader', node: { tenantId: t, scopeId: null } });
  await host.provisionScope(staff, { tenantId: t, scopeId: s, vertical: 'together-vertical' });
  await host.admin.activateScope(staff, t, s);
  const stub = await host.getScope(alice, t, s);

  // The scope's watched runs answer by script: `false` fails as a whole, as a migration failing closed does.
  const script = [false, false, true, false, false, false, false];
  let runs = 0;
  await runInDurableObject(env.SIGNALS_SCOPE.get(env.SIGNALS_SCOPE.idFromName(s)), (instance) => {
    const object = instance as unknown as { checkWatched: (...args: unknown[]) => Promise<unknown> };
    const own = object.checkWatched.bind(instance);
    object.checkWatched = async (...args: unknown[]) =>
      (script[runs++] ?? true) ? own(...args) : { failure: { code: 'unavailable', message: 'migrations failed closed' } };
  });

  const table: ReadTable = { 'together/count': { paged: false, takesInput: true } };
  const response = (await stub.watchReads!(new Request('https://app.test/api/reads', { headers: { Upgrade: 'websocket' } }), table)) as Response;
  const ws = response.webSocket!;
  ws.accept();
  const closes: number[] = [];
  ws.addEventListener('close', (event) => closes.push(event.code));
  // The new watch's run fails (not a pass), the first pass's fails, the second pass's runs.
  ws.send(JSON.stringify({ v: 1, watch: [{ id: 'c', operation: 'together/count', input: { label: 'c' } }] }));
  await until(() => runs >= 3);
  await sleep(100);
  expect(closes).toEqual([]);
  // A write makes it suspect again: without the cleared count the socket would close on run 5, not 6.
  await stub.invoke('together/add', { first: 0, count: 1 });
  await until(() => closes.length > 0);
  expect([runs, closes]).toEqual([6, [READ_SIGNAL_CLOSE.poll]]);
  // No pass is queued after it.
  await sleep(200);
  expect(runs).toBe(6);
});

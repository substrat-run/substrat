import { env, SELF } from 'cloudflare:test';
import { it } from 'vitest';
import { principalId, scopeId, tenantId } from '@substrat-run/contracts';
import { ulid } from '@substrat-run/kernel';
import { CloudflareScopeHost } from '@substrat-run/adapter-cloudflare';
import { OWNER_GRANTS } from '../src/manifest.js';
import { MODULES, permissions } from '../src/provision.js';
const e = env as any;
const host = new CloudflareScopeHost({ scope: e.SCOPE, permissions }); for (const m of MODULES) host.registerModule(m);
const per = (ms: number, n: number) => (ms / n).toFixed(3) + ' ms';
it('read costs', async () => {
  const t = tenantId.parse(ulid()), s = scopeId.parse(ulid()), owner = principalId.parse(ulid());
  const res = await SELF.fetch('https://t.test/internal/provision', { method: 'POST', headers: { 'content-type': 'application/json', 'x-substrat-platform': 'local-probe' }, body: JSON.stringify({ tenantId: t, scopeId: s, owner }) });
  console.log('provision', res.status);
  const stub = await host.getScope(owner, t, s, { verifiedEmail: 'ada@example.com' }); await stub.invoke('todo/join', { displayName: 'Ada' }); await host.grantSelfShapesLocal(s, owner); const obj = e.SCOPE.get(e.SCOPE.idFromName(s));
  const lists: any[] = []; for (let i = 0; i < 50; i++) lists.push(await stub.invoke('todo/create-list', { name: 'list ' + i }));
  const full = lists[0].id, empty = lists[1].id;
  for (let i = 0; i < 500; i++) await stub.invoke('todo/add-item', { listId: full, text: 'some item with a normal length of text ' + i });
  for (const [name, op, input] of [
    ['list-items empty', 'todo/list-items', { listId: empty, limit: 50 }],
    ['list-items 50 of 500', 'todo/list-items', { listId: full, limit: 50 }],
    ['list-items 200 of 500', 'todo/list-items', { listId: full, limit: 200 }],
    ['my-lists 50 (a check per list)', 'todo/my-lists', { limit: 50 }],
  ] as const) {
    await stub.invoke(op, input); console.log('[p795] rows', name, JSON.stringify(await obj.rows())); await obj.again(100);
    const rpc0 = performance.now(); for (let i = 0; i < 300; i++) await stub.invoke(op, input); const rpc = performance.now() - rpc0;
    const par0 = performance.now(); await Promise.all(Array.from({ length: 200 }, () => stub.invoke(op, input))); const par = performance.now() - par0;
    const a = await obj.again(500); const d = await obj.digest(500); const j = await obj.stringify(500);
    console.log(`[p795] ${name}: rpc ${per(rpc, 300)}; 200 parallel rpc ${par.toFixed(0)} ms; inside ${per(a.ms, 500)} (${a.bytes} B); sha256 ${per(d.ms, 500)}; stringify ${per(j.ms, 500)}`);
  }
  let w0 = performance.now(); for (let i = 0; i < 200; i++) await stub.invoke('todo/add-item', { listId: empty, text: 'x' + i }); console.log('[p795] write add-item rpc', per(performance.now() - w0, 200));
});
it('sockets', async () => {
  const o = e.SOCK.get(e.SOCK.idFromName('a')); const ws: WebSocket[] = []; let got = 0;
  for (let i = 0; i < 200; i++) { const r = await o.fetch('https://x/', { headers: { Upgrade: 'websocket' } }); r.webSocket!.accept(); r.webSocket!.addEventListener('message', () => { got++; }); ws.push(r.webSocket!); }
  for (const b of [2048, 16384, 16385, 20000]) console.log('[p795] attachment', b, await o.attach(b));
  for (const [b, r] of [[200, 20], [10000, 20], [50000, 10]] as const) { const x = await o.cast(b, r); console.log(`[p795] cast ${b} B to ${x.n}: ${per(x.ms, r)} per round`); }
  console.log('got', got); for (const w of ws) w.close();
});

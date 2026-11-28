// The probe sequence on local workerd, through Miniflare. No account, no network.
//   pnpm install --ignore-workspace && node run-local.mjs [--idle=15000]
import { readFileSync } from 'node:fs';
import { runProbes } from './probes.mjs';

const arg = (k, d) => process.argv.find((a) => a.startsWith(`--${k}=`))?.split('=')[1] ?? d;
const which = '4'; // Miniflare 5 changed its options; the newer runtime runs through `wrangler dev` + probe.mjs
const { Miniflare } = await import('miniflare');
const src = (p) => new URL(`./src/${p}`, import.meta.url);
const token = 'local-spike-token';
const mod = (type, p) => ({ type, path: src(p).pathname, contents: readFileSync(src(p), 'utf8') });

const worker = {
  name: 'spike',
  modules: [mod('ESModule', 'supervisor.mjs'), mod('Text', 'loaded/scope.js'), mod('Text', 'loaded/app.js')],
  modulesRoot: src('').pathname,
  compatibilityDate: '2026-03-01',
  bindings: { SPIKE_TOKEN: token },
  durableObjects: { SUPERVISOR: { className: 'Supervisor', useSQLite: true }, SINK: { className: 'Sink', useSQLite: true } },
  workerLoaders: { LOADER: {} },
};
const mf = new Miniflare(worker);

const http = async (path, params, method = 'POST') => {
  const res = await mf.dispatchFetch(`https://spike${path}?${new URLSearchParams(params)}`, { method, headers: { 'x-spike-token': token } });
  const text = await res.text();
  try {
    return JSON.parse(text);
  } catch {
    return { status: res.status, text };
  }
};

const socket = async (params) => {
  const res = await mf.dispatchFetch(`https://spike/ws?${new URLSearchParams(params)}`, { headers: { upgrade: 'websocket', 'x-spike-token': token } });
  const ws = res.webSocket;
  if (!ws) throw new Error(`no socket: ${res.status} ${await res.text()}`);
  ws.accept();
  const messages = [];
  let closed = false;
  let code;
  ws.addEventListener('message', (e) => {
    const d = typeof e.data === 'string' ? e.data : String(e.data);
    try {
      messages.push(JSON.parse(d));
    } catch {
      messages.push(d);
    }
  });
  ws.addEventListener('close', (e) => {
    closed = true;
    code = e.code;
  });
  ws.addEventListener('error', () => {
    closed = true;
  });
  return {
    messages,
    send: (m) => ws.send(typeof m === 'string' ? m : JSON.stringify(m)),
    next: async (pred, ms) => {
      const end = Date.now() + ms;
      while (Date.now() < end && !pred(messages)) await new Promise((r) => setTimeout(r, 25));
      return messages;
    },
    closed: () => closed,
    closeCode: () => code,
    close: () => {
      try {
        ws.close(1000, 'done');
      } catch {}
    },
  };
};

try {
  await mf.ready;
  const result = await runProbes({ http, socket, idleMs: Number(arg('idle', '15000')) });
  console.log(`\n---- result (local workerd, miniflare ${which}) ----`);
  console.log(JSON.stringify({ where: `local-mf${which}`, ...result }, null, 2));
  process.exitCode = result.failed ? 1 : 0;
} catch (e) {
  console.error(`FAIL  the run stopped: ${e?.stack ?? e}`);
  process.exitCode = 1;
} finally {
  await mf.dispose();
}

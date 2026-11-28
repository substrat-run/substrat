// The probe sequence against a running script: `wrangler dev` locally, or a deployed one.
//   node probe.mjs --url <url> --token <token> [--idle=15000] [--label <name>]
import { runProbes } from './probes.mjs';

const args = process.argv.slice(2);
const opt = (k, d) => {
  const i = args.indexOf(`--${k}`);
  if (i >= 0) return args[i + 1];
  return args.find((a) => a.startsWith(`--${k}=`))?.split('=')[1] ?? d;
};
const base = opt('url').replace(/\/$/, '');
const token = opt('token');
const label = opt('label', 'run');

const http = async (path, params, method = 'POST') => {
  const res = await fetch(`${base}${path}?${new URLSearchParams(params)}`, { method, headers: { 'x-spike-token': token }, signal: AbortSignal.timeout(60_000) });
  const text = await res.text();
  try {
    return JSON.parse(text);
  } catch {
    return { status: res.status, text: text.slice(0, 300) };
  }
};

const socket = (params) =>
  new Promise((resolve, reject) => {
    const ws = new WebSocket(`${base.replace(/^http/, 'ws')}/ws?${new URLSearchParams({ ...params, token })}`);
    const messages = [];
    let closed = false;
    let code;
    ws.addEventListener('message', (e) => {
      try {
        messages.push(JSON.parse(e.data));
      } catch {
        messages.push(String(e.data));
      }
    });
    ws.addEventListener('close', (e) => {
      closed = true;
      code = e.code;
    });
    ws.addEventListener('error', (e) => {
      closed = true;
      reject(new Error(`socket error ${e.message ?? ''}`));
    });
    ws.addEventListener('open', () =>
      resolve({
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
      }),
    );
  });

const result = await runProbes({ http, socket, idleMs: Number(opt('idle', '15000')) });
console.log('==== PASTE BACK FROM HERE ====');
console.log(JSON.stringify({ label, url: 'redacted', at: new Date().toISOString(), ...result }, null, 2));
console.log('==== PASTE BACK TO HERE ====');
process.exitCode = result.failed ? 1 : 0;

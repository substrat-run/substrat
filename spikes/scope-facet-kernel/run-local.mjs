// The probe sequence on local workerd through Miniflare. No account. `node run-local.mjs --label x`
import { Miniflare } from 'miniflare';
import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { runProbes } from './probes.mjs';

const label = process.argv.includes('--label') ? process.argv[process.argv.indexOf('--label') + 1] : 'local';
const TOKEN = crypto.randomUUID();
const mf = new Miniflare({
  modules: [
    { type: 'ESModule', path: 'dist/supervisor.js', contents: readFileSync('dist/supervisor.js', 'utf8') },
    { type: 'Text', path: 'dist/scope-bundle.txt', contents: readFileSync('dist/scope-bundle.txt', 'utf8') },
  ],
  compatibilityDate: '2026-07-01',
  compatibilityFlags: ['nodejs_compat'],
  durableObjects: { SUPERVISOR: { className: 'Supervisor', useSQLite: true } },
  workerLoaders: { LOADER: {} },
  bindings: { SPIKE_TOKEN: TOKEN },
});
const base = await mf.ready;

const call = async (path, query, body) => {
  const url = new URL(path, base);
  for (const [k, v] of Object.entries(query ?? {})) url.searchParams.set(k, String(v));
  const res = await mf.dispatchFetch(url, { method: 'POST', headers: { 'x-spike-token': TOKEN, 'content-type': 'application/json' }, body: JSON.stringify(body ?? {}) });
  const text = await res.text();
  try { return JSON.parse(text); } catch { throw new Error(`${path} ${res.status}: ${text.slice(0, 600)}`); }
};
// workerd is a child of this node process; its RSS in MB.
const rss = async () => {
  const pids = execFileSync('pgrep', ['-P', String(process.pid)]).toString().trim().split('\n');
  let kb = 0;
  for (const pid of pids) {
    const cmd = execFileSync('ps', ['-o', 'comm=', '-p', pid]).toString();
    if (cmd.includes('workerd')) kb += Number(execFileSync('ps', ['-o', 'rss=', '-p', pid]).toString().trim());
  }
  return Math.round(kb / 1024);
};

let out;
try {
  out = await runProbes({ call, label, hooks: { rss } });
} finally {
  await mf.dispose();
}
mkdirSync('/tmp/scope-facet-kernel', { recursive: true });
writeFileSync(`/tmp/scope-facet-kernel/${label}.json`, JSON.stringify(out, null, 2));
console.log(`${out.passed}/${out.total} PASS — /tmp/scope-facet-kernel/${label}.json`);

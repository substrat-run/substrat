// The probe sequence against the deployed spike. Needs no Cloudflare credential: the dispatcher's
// URL and the spike's token only. node probe.mjs --url <url> --token <token> --label <text>
import { parseArgs } from 'node:util';
import { writeFileSync, mkdirSync } from 'node:fs';
import { runProbes } from './probes.mjs';

const { values } = parseArgs({ options: { url: { type: 'string' }, token: { type: 'string' }, label: { type: 'string' }, sharing: { type: 'string' } } });
if (!values.url || !values.token) {
  console.error('usage: node probe.mjs --url <dispatcher url> --token <token> --label <text>');
  process.exit(2);
}
const call = async (path, query, body) => {
  const url = new URL(path, values.url);
  for (const [k, v] of Object.entries(query ?? {})) url.searchParams.set(k, String(v));
  const res = await fetch(url, { method: 'POST', headers: { 'x-spike-token': values.token, 'content-type': 'application/json' }, body: JSON.stringify(body ?? {}), signal: AbortSignal.timeout(120_000) });
  const text = await res.text();
  try { return JSON.parse(text); } catch { throw new Error(`${path} ${res.status}: ${text.slice(0, 600)}`); }
};
const label = values.label ?? 'deployed';
const out = await runProbes({ call, label, sharing: Number(values.sharing ?? 12) });
mkdirSync('/tmp/scope-facet-kernel', { recursive: true });
writeFileSync(`/tmp/scope-facet-kernel/${label}.json`, JSON.stringify(out, null, 2));
console.log('\n==== PASTE BACK FROM HERE ====');
console.log(JSON.stringify(out, null, 2));
console.log('==== PASTE BACK TO HERE ====');

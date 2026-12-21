#!/usr/bin/env node
/**
 * K-68 step A1 (c): after turning on a directory-split switch, read what each Durable Object namespace
 * read per hour and apply the stop rule (`tools/switch-watch.mjs`; the runbook is
 * `docs/architecture/directory-switch-watch.md`).
 *
 *   node scripts/directory-switch-watch.mjs --switch DIRECTORY_MIRROR --at 2026-12-22T09:20:00Z
 *   node scripts/directory-switch-watch.mjs --switch DIRECTORY_MIRROR --at 2026-12-22T09:20:00Z --env test
 *   node scripts/directory-switch-watch.mjs --at … --from-file rows.json     # offline: [{ namespace, hour, rowsRead }]
 *
 * Reads only. It turns nothing off and calls nothing of ours: it asks Cloudflare's analytics, through
 * the account's GraphQL API, for `durableObjectsPeriodicGroups` summed per namespace and hour over the
 * four classes of the split (ControlPlaneDO, TenantDirectoryDO, DirectoryRegistryDO, AppInstallIndexDO),
 * for the switch's own hour up to now. Exit 0 within the rule, 3 STOP (turn off the switch just turned on),
 * 2 a usage or credential error. Run it every hour for the first day after each switch.
 *
 * Credentials, never argv: `CLOUDFLARE_API_TOKEN` and `CLOUDFLARE_ACCOUNT_ID` in the environment, else
 * `CF_API_TOKEN` and `CF_ACCOUNT_ID` in the secrets file of `--env` (default `secrets/platform.<env>.env`).
 * The token needs Account Analytics: Read, and Workers Scripts: Read to name the namespaces.
 *
 * `--env` picks which control-plane script's namespaces are read (`substrat-control-plane`, or
 * `…-test`). It names no control plane and never touches the CLI's stored logins: every call that does
 * (`substrat … --cp <url>`) is the runbook's, one per call.
 */
import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { hourOf, judge, report, WATCHED_CLASSES, DEFAULT_RULE } from '../tools/switch-watch.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const argv = process.argv.slice(2);
const flag = (n) => {
  const eq = argv.find((a) => a.startsWith(`--${n}=`));
  if (eq) return eq.slice(n.length + 3);
  const i = argv.indexOf(`--${n}`);
  return i >= 0 ? argv[i + 1] : undefined;
};
const has = (n) => argv.includes(`--${n}`);
const fail = (msg) => {
  console.error(`✗ ${msg}`);
  process.exit(2);
};

const switchName = flag('switch') ?? '(unnamed switch)';
const at = flag('at');
if (!at || !Number.isFinite(Date.parse(at))) fail('--at <ISO time> is required: when the switch was turned on, e.g. 2026-12-22T09:20:00Z.');
const env = flag('env') ?? 'prod';
if (env !== 'prod' && env !== 'test') fail('--env is prod or test.');
const script = env === 'prod' ? 'substrat-control-plane' : 'substrat-control-plane-test';
const rule = {
  ...(flag('factor') ? { factor: Number(flag('factor')) } : {}),
  ...(flag('ceiling') ? { ceiling: Number(flag('ceiling')) } : {}),
  ...(flag('floor') ? { floor: Number(flag('floor')) } : {}),
};
for (const [k, v] of Object.entries(rule)) if (!Number.isFinite(v) || v < 0) fail(`--${k} is not a number.`);

function secret(key) {
  if (process.env[key]) return process.env[key];
  const file = resolve(ROOT, flag('file') ?? `secrets/platform.${env}.env`);
  let text;
  try {
    text = readFileSync(file, 'utf8');
  } catch {
    return undefined;
  }
  for (const raw of text.split('\n')) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    const eq = line.indexOf('=');
    if (eq < 0 || line.slice(0, eq).trim() !== key) continue;
    let v = line.slice(eq + 1).trim();
    if (v.startsWith('"') && v.endsWith('"') && v.length >= 2) v = v.slice(1, -1);
    return v;
  }
  return undefined;
}

async function cloudflare(token, path, init) {
  const res = await fetch(`https://api.cloudflare.com/client/v4${path}`, { ...init, headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' } });
  const body = await res.json().catch(() => null);
  if (!res.ok || !body || body.success === false || body.errors?.length) {
    fail(`Cloudflare ${path.split('?')[0]} answered ${res.status}: ${JSON.stringify(body?.errors ?? body)?.slice(0, 300)}`);
  }
  return body;
}

/** The namespaces of the split: id → class, for this environment's control-plane script. */
async function namespaces(token, account) {
  const all = [];
  for (let page = 1; ; page++) {
    const body = await cloudflare(token, `/accounts/${account}/workers/durable_objects/namespaces?per_page=100&page=${page}`);
    all.push(...body.result);
    if (page >= (body.result_info?.total_pages ?? 1)) break;
  }
  const found = all.filter((n) => n.script === script && WATCHED_CLASSES.includes(n.class)).map((n) => ({ id: n.id, class: n.class }));
  // A class the environment does not deploy yet reads nothing: said, not failed.
  for (const c of WATCHED_CLASSES) if (!found.some((n) => n.class === c)) console.error(`note: no ${c} namespace for ${script}; it is judged as reading nothing.`);
  return found;
}

const QUERY = `query ($account: String!, $from: Time!, $to: Time!, $ids: [String!]) {
  viewer { accounts(filter: { accountTag: $account }) {
    durableObjectsPeriodicGroups(limit: 10000, filter: { datetimeHour_geq: $from, datetimeHour_leq: $to, namespaceId_in: $ids }) {
      dimensions { datetimeHour namespaceId }
      sum { rowsRead rowsWritten }
    }
  } }
}`;

async function fetchRows() {
  const token = secret('CLOUDFLARE_API_TOKEN') ?? secret('CF_API_TOKEN');
  const account = secret('CLOUDFLARE_ACCOUNT_ID') ?? secret('CF_ACCOUNT_ID');
  if (!token || !account) fail('no Cloudflare credentials: set CLOUDFLARE_API_TOKEN and CLOUDFLARE_ACCOUNT_ID, or CF_API_TOKEN and CF_ACCOUNT_ID in the secrets file (never on the command line).');
  const watched = await namespaces(token, account);
  if (watched.length === 0) fail(`no namespace of ${WATCHED_CLASSES.join(', ')} found for the script ${script}.`);
  const from = new Date(Date.parse(hourOf(at)) - 3_600_000).toISOString(); // the baseline hour too
  const to = new Date().toISOString();
  const body = await cloudflare(token, '/graphql', { method: 'POST', body: JSON.stringify({ query: QUERY, variables: { account, from, to, ids: watched.map((n) => n.id) } }) });
  if (body.errors?.length) fail(`Cloudflare GraphQL: ${JSON.stringify(body.errors).slice(0, 300)}`);
  const classOf = new Map(watched.map((n) => [n.id, n.class]));
  return (body.data?.viewer?.accounts?.[0]?.durableObjectsPeriodicGroups ?? []).map((g) => ({
    namespace: classOf.get(g.dimensions.namespaceId) ?? g.dimensions.namespaceId,
    hour: g.dimensions.datetimeHour,
    rowsRead: g.sum.rowsRead,
  }));
}

const rows = flag('from-file') ? JSON.parse(readFileSync(resolve(flag('from-file')), 'utf8')) : await fetchRows();
// A namespace with no row at all in the window still has to be judged (as reading nothing), so each watched class is present.
const present = new Set(rows.map((r) => r.namespace));
for (const c of WATCHED_CLASSES) if (!present.has(c)) rows.push({ namespace: c, hour: hourOf(at), rowsRead: 0 });
const verdict = judge({ rows, switchedAt: at, now: flag('now'), rule });
if (has('json')) console.log(JSON.stringify(verdict, null, 2));
else {
  console.log(`${switchName} (${env}, ${script})`);
  console.log(report(verdict).join('\n'));
  console.log(`\n(the owner's rule: ${DEFAULT_RULE.factor}× the hour before, or ${DEFAULT_RULE.ceiling.toLocaleString('en-US')} rows an hour; cut the floor with --floor 0)`);
}
process.exit(verdict.stop ? 3 : 0);

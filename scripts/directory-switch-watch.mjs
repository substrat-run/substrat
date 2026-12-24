#!/usr/bin/env node
/**
 * K-68 step A1 (c): after turning on a directory-split switch, read what each Durable Object namespace
 * read per hour and apply the stop rule (`tools/switch-watch.mjs`; the runbook is
 * `docs/architecture/directory-switch-watch.md`).
 *
 *   node scripts/directory-switch-watch.mjs --switch DIRECTORY_MIRROR --at 2026-12-22T09:20:00Z
 *   node scripts/directory-switch-watch.mjs --switch DIRECTORY_MIRROR --at 2026-12-22T09:20:00Z --env test
 *   node scripts/directory-switch-watch.mjs --at … --from-file rows.json     # offline: [{ namespace, hour, rowsRead, rowsWritten?, durationGbS?, requests?, cpuTimeUs?, memoryP999? }]
 *
 * Reads only. It turns nothing off and calls nothing of ours: it asks Cloudflare's analytics, through
 * the account's GraphQL API, for `durableObjectsPeriodicGroups` summed per namespace and hour over the
 * four classes of the split (ControlPlaneDO, TenantDirectoryDO, DirectoryRegistryDO, AppInstallIndexDO),
 * for the switch's own hour up to now. Exit 0 within the rule, 3 STOP (turn off the switch just turned on),
 * 2 a usage or credential error. Run it every hour for the first day after each switch.
 *
 * Beside the rule it prints, per hour, the rows written, the calls (`durableObjectsInvocationsAdaptiveGroups`,
 * sampled), rows read and CPU per call, the most memory an object held (p99.9), and the hour in US dollars,
 * with what the switch adds a day. None of these decides the exit code. The calls, CPU and memory are read in
 * queries of their own: one Cloudflare refuses is printed as not read, and the rule is still judged.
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
import { hourOf, judge, report, WATCHED_CLASSES, REQUIRED_CLASSES, DEFAULT_RULE } from '../tools/switch-watch.mjs';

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

/** `--namespace Class=id`, repeatable: an id given by hand, for a class the list does not return. */
const givenIds = argv.flatMap((a, i) => (a === '--namespace' ? [argv[i + 1]] : a.startsWith('--namespace=') ? [a.slice(12)] : [])).map((v) => {
  const [cls, id] = String(v).split('=');
  if (!WATCHED_CLASSES.includes(cls) || !/^[0-9a-f]{32}$/.test(id ?? '')) fail(`--namespace takes <class>=<32 hex id>, one of ${WATCHED_CLASSES.join(', ')}: ${v}`);
  return { id, class: cls };
});

const PER_PAGE = 100;
const PASSES = 3;

/**
 * The namespaces of the split: id → class, for this environment's control-plane script. The account's list
 * is paged, and its `total_pages` is not to be trusted (in December 2026 it said one page where there were
 * several, and the pages it served differed between calls), so each pass reads pages until one comes back
 * short, and passes repeat until every required class is found. A required class still missing is exit 2.
 */
async function namespaces(token, account) {
  const byId = new Map(givenIds.map((n) => [n.id, n]));
  const missing = () => REQUIRED_CLASSES.filter((c) => ![...byId.values()].some((n) => n.class === c));
  for (let pass = 0; pass < PASSES && missing().length > 0; pass++) {
    for (let page = 1; page <= 1000; page++) {
      const body = await cloudflare(token, `/accounts/${account}/workers/durable_objects/namespaces?per_page=${PER_PAGE}&page=${page}`);
      const result = Array.isArray(body.result) ? body.result : [];
      for (const n of result) if (n.script === script && WATCHED_CLASSES.includes(n.class) && !byId.has(n.id)) byId.set(n.id, { id: n.id, class: n.class });
      if (result.length < PER_PAGE) break;
    }
  }
  const found = [...byId.values()];
  if (missing().length > 0) fail(`no ${missing().join(', ')} namespace for ${script} after ${PASSES} passes over the account's list; a namespace not found would be judged as reading nothing. Pass its id with --namespace <class>=<id>.`);
  for (const c of WATCHED_CLASSES) if (!found.some((n) => n.class === c)) console.error(`note: no ${c} namespace for ${script}; it is judged as reading nothing.`);
  console.error(`namespaces: ${found.map((n) => `${n.class}=${n.id}`).join(', ')}`);
  return found;
}

const QUERY = `query ($account: String!, $from: Time!, $to: Time!, $ids: [String!]) {
  viewer { accounts(filter: { accountTag: $account }) {
    durableObjectsPeriodicGroups(limit: 10000, filter: { datetimeHour_geq: $from, datetimeHour_leq: $to, namespaceId_in: $ids }) {
      dimensions { datetimeHour namespaceId }
      sum { rowsRead rowsWritten duration }
    }
  } }
}`;

const EXTRA_QUERY = `query ($account: String!, $from: Time!, $to: Time!, $ids: [String!]) {
  viewer { accounts(filter: { accountTag: $account }) {
    durableObjectsPeriodicGroups(limit: 10000, filter: { datetimeHour_geq: $from, datetimeHour_leq: $to, namespaceId_in: $ids }) {
      dimensions { datetimeHour namespaceId }
      sum { cpuTime }
      quantiles { memoryUsageBytesP999 }
    }
  } }
}`;

const CALLS_QUERY = `query ($account: String!, $from: Time!, $to: Time!, $ids: [String!]) {
  viewer { accounts(filter: { accountTag: $account }) {
    durableObjectsInvocationsAdaptiveGroups(limit: 10000, filter: { datetimeHour_geq: $from, datetimeHour_leq: $to, namespaceId_in: $ids }) {
      dimensions { datetimeHour namespaceId }
      sum { requests }
    }
  } }
}`;

/** A query whose answer only informs: a refusal is printed and answers nothing, never exit 2. */
async function optional(what, token, query, variables, dataset) {
  try {
    const res = await fetch('https://api.cloudflare.com/client/v4/graphql', {
      method: 'POST',
      headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
      body: JSON.stringify({ query, variables }),
    });
    const body = await res.json().catch(() => null);
    if (!res.ok || !body || body.errors?.length) throw new Error(`${res.status} ${JSON.stringify(body?.errors ?? body)?.slice(0, 200)}`);
    return body.data?.viewer?.accounts?.[0]?.[dataset] ?? [];
  } catch (err) {
    console.error(`note: ${what} not read (${err instanceof Error ? err.message : String(err)}); the rule is judged without it.`);
    return [];
  }
}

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
  const nsOf = (g) => classOf.get(g.dimensions.namespaceId) ?? g.dimensions.namespaceId;
  const variables = { account, from, to, ids: watched.map((n) => n.id) };
  const extra = await optional('CPU and memory', token, EXTRA_QUERY, variables, 'durableObjectsPeriodicGroups');
  const calls = await optional('calls', token, CALLS_QUERY, variables, 'durableObjectsInvocationsAdaptiveGroups');
  // Every source in one list: the judge sums by (namespace, hour), and a figure no row carries is "not read".
  return [
    ...(body.data?.viewer?.accounts?.[0]?.durableObjectsPeriodicGroups ?? []).map((g) => ({
      namespace: nsOf(g),
      hour: g.dimensions.datetimeHour,
      rowsRead: g.sum.rowsRead,
      rowsWritten: g.sum.rowsWritten,
      durationGbS: g.sum.duration,
    })),
    ...extra.map((g) => ({ namespace: nsOf(g), hour: g.dimensions.datetimeHour, rowsRead: 0, cpuTimeUs: g.sum?.cpuTime, memoryP999: g.quantiles?.memoryUsageBytesP999 })),
    ...calls.map((g) => ({ namespace: nsOf(g), hour: g.dimensions.datetimeHour, rowsRead: 0, requests: g.sum?.requests })),
  ];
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
  console.log(`\n(the owner's rule: ${DEFAULT_RULE.factor}× the hour before, or ${DEFAULT_RULE.ceiling.toLocaleString('en-US')} rows an hour, above the hour before for ${DEFAULT_RULE.aboveBaseline.join(', ')}; cut the floor with --floor 0)`);
}
process.exit(verdict.stop ? 3 : 0);

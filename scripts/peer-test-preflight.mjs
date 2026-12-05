#!/usr/bin/env node
/**
 * K-72's peer row, the TEST leg (#3707): the read-only preflight for a `PEER_READ_MODEL=compare`
 * window over the one in-repo pair that declares peer calls both ways, `todo` and `notes`. It says
 * whether the environment's directory publishes to its routing namespace, whether one tenant holds
 * one live primary, unpinned install of each with a hostname, whether each install's version
 * declares the call to the other, and whether any router has asked for a peer answer yet. Then it
 * prints the owner's steps, in order: what is still owed, then the window itself (the switch, the
 * collection, the calls, the judge). The rules are `scripts/routing/peer-test-preflight.mjs`; the
 * judge of the window is `apps/router/scripts/peer-read-evidence.mjs`.
 *
 *   node scripts/peer-test-preflight.mjs --tenant <id | team slug>
 *     [--env test|prod]      the environment (default test). Its steps name that environment's own
 *                            workers: production is the top-level config (`substrat-router`, no `--env`)
 *     [--cp <url>]           the control plane (default: the environment's console)
 *     [--json]               print the verdict as JSON
 *
 * **Read-only.** GETs of existing staff reads with the `substrat login` session (the tenant, its
 * scopes and hostnames, the app registry and each app's versions), and the routing read model's status through its
 * existing dry run (`POST /api/route-read-model/publish` with no body: it publishes nothing, marks
 * nothing and writes no admin-log entry; the control plane logs the read). It changes no switch,
 * calls no app and reads no Cloudflare credential. The session is sent only to the control plane it
 * was stored for, so a session for another environment is refused rather than sent.
 *
 * What it cannot read is the router's `PEER_READ_MODEL`: a secret's value cannot be read back, so
 * the switch is always printed as the owner's step.
 *
 * Exit 0: ready for the window. 1: a step is owed (the output names it). 2: only reads are missing.
 * 3: a usage or credential error.
 */
import { readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { judgePeerTestPreflight, peerPreflightExitCode, registeredNameOf } from './routing/peer-test-preflight.mjs';

const CONSOLES = { prod: 'https://console.substrat.net', test: 'https://console-test.substrat.net' };
const APPS = ['todo', 'notes'];

const argv = process.argv.slice(2);
const has = (n) => argv.includes(`--${n}`);
/** An option's value; undefined only when the option is absent, so a default never stands in for a missing value. */
const flag = (n) => {
  const eq = argv.find((a) => a.startsWith(`--${n}=`));
  const i = argv.indexOf(`--${n}`);
  if (!eq && i < 0) return undefined;
  const value = eq ? eq.slice(n.length + 3) : argv[i + 1];
  if (!value || value.startsWith('--')) usage(`--${n} needs a value`);
  return value;
};
function usage(msg) {
  console.error(`✗ ${msg}\nusage: node scripts/peer-test-preflight.mjs --tenant <id | team slug> [--env test|prod] [--cp <url>] [--json]`);
  process.exit(3);
}

const env = flag('env') ?? 'test';
if (!(env in CONSOLES)) usage(`--env is test or prod, not '${env}'`);
const tenantArg = flag('tenant');
if (!tenantArg) usage('--tenant is required: the team both apps are (or will be) installed in');
const cpUrl = (flag('cp') ?? CONSOLES[env]).replace(/\/$/, '').replace(/\/api$/, '');

let cli = {};
try {
  cli = JSON.parse(readFileSync(`${homedir()}/.substrat/config.json`, 'utf8'));
} catch {
  /* no stored session */
}
if (!cli.bearerToken) usage(`no staff session: run \`substrat login --cp ${cpUrl}/api\``);
const stored = (cli.controlPlaneUrl ?? '').replace(/\/$/, '').replace(/\/api$/, '');
if (stored !== cpUrl) {
  usage(`the stored session is for ${stored || 'no control plane'}, not ${cpUrl}: run \`substrat login --cp ${cpUrl}/api\` (a session is never sent to another control plane)`);
}

const call = async (method, path, params = {}) => {
  const url = new URL(`${cpUrl}/api${path}`);
  for (const [k, v] of Object.entries(params)) if (v !== undefined) url.searchParams.set(k, v);
  const res = await fetch(url, {
    method,
    redirect: 'error',
    headers: { authorization: `Bearer ${cli.bearerToken}`, ...(method === 'POST' ? { 'content-type': 'application/json' } : {}) },
    // The dry run: no `apply`, so the directory publishes nothing.
    ...(method === 'POST' ? { body: '{}' } : {}),
  });
  if (res.status === 404 && method === 'GET') return null;
  if (!res.ok) throw new Error(`${method} ${url.pathname} answered ${res.status}: ${(await res.text().catch(() => '')).slice(0, 300)}`);
  return res.json();
};
const errors = [];
const attempt = async (label, run) => {
  try {
    return await run();
  } catch (err) {
    errors.push(`${label}: ${(err && err.message) || String(err)}`);
    return undefined;
  }
};
/** Every page of a paged list read (`{ entries, nextCursor }`), bounded. */
const all = async (path, params) => {
  const out = [];
  let cursor;
  for (let page = 0; page < 50; page++) {
    const r = await call('GET', path, { ...params, limit: '100', cursor });
    if (!r) return out;
    out.push(...(r.entries ?? []));
    cursor = r.nextCursor ?? undefined;
    if (!cursor) return out;
  }
  throw new Error(`${path} has more than 50 pages`);
};

// A team slug is the tenant's own: page the tenant list for it.
let tenantId = tenantArg;
let tenant;
if (!/^[0-9A-HJKMNP-TV-Z]{26}$/.test(tenantArg)) {
  const tenants = await attempt('the tenant list', () => all('/tenants', {}));
  tenant = tenants?.find((t) => t.slug === tenantArg) ?? (tenants ? null : undefined);
  if (tenant === null) usage(`no tenant has the slug '${tenantArg}'`);
  if (tenant) tenantId = tenant.id;
} else {
  tenant = await attempt('the tenant', () => call('GET', `/tenants/${tenantId}`));
}

const status = await attempt('the read model status', async () => (await call('POST', '/route-read-model/publish')).status);
const scopes = await attempt('the tenant’s scopes', () => all('/scopes', { tenantId }));
const hostnames = await attempt('the tenant’s hostnames', () => all('/hostnames', { tenantId }));
// The registry, as staff read it (whoever owns each app, listed or not): each app's serving version.
const catalog = await attempt('the apps', () => all('/verticals', {}));
// Each app's versions, under the name its live install is registered as (bare, or pinned to the team).
const versions = {};
const verticals = {};
for (const app of APPS) {
  const registered = registeredNameOf(scopes, app, tenant?.slug ?? null);
  versions[app] = await attempt(`${app}'s versions`, async () => (await all(`/verticals/${encodeURIComponent(registered)}/versions`, {})) ?? []);
  verticals[app] = catalog ? (catalog.find((v) => v.slug === registered) ?? null) : undefined;
}

const verdict = judgePeerTestPreflight({ env, cpUrl, tenantId, apps: APPS, tenant, status, scopes, hostnames, versions, verticals });

if (has('json')) {
  console.log(JSON.stringify({ ...verdict, errors }, null, 2));
} else {
  console.log(`K-72 peer window preflight  (${env}, tenant ${tenantId}, ${APPS.join(' ↔ ')})\n`);
  const p = verdict.facts.publisher;
  if (p) {
    console.log(`  read model     published ${p.published}, queued ${p.outbox}; a complete one holds ${p.routable} route(s), ${p.refused} refusal(s), ${p.verticals} polic(ies); ${p.pinned} pinned left to the directory; ${p.peerCalls} peer answer(s)`);
  }
  const mark = { met: '✓', owed: '✗', unread: '?' };
  console.log('');
  for (const i of verdict.items) console.log(`  ${mark[i.state]} ${i.id}: ${i.says}`);
  for (const e of errors) console.log(`  ! ${e}`);
  console.log('\n  Steps, in order (all the owner’s):');
  verdict.steps.forEach((s, n) => console.log(`    ${n + 1}. ${s.id}: ${s.says}`));
  console.log(`\n${verdict.outcome.toUpperCase()}`);
}
process.exit(peerPreflightExitCode(verdict.outcome));

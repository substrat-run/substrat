#!/usr/bin/env node
/**
 * #3472: the read-only preflight for the broker-to-lake pilot. For one tenant and app it names the
 * scope to run the controlled event in, that scope's `servingRef` and serving version, whether the
 * broker is live for it and whose the lake is, whether the serving script can carry the broker's
 * delivery-events binding, how quiet the scope is, and the steps still owed, each with who owes it.
 * The protocol it precedes is `docs/architecture/broker-lake-pilot.md`; its rules are
 * `scripts/lake/pilot-preflight.mjs`; the check after the event is `scripts/lake-pilot-check.mjs`.
 *
 *   node scripts/lake-pilot-preflight.mjs --tenant <id | team slug> --app <team>/<slug>
 *     [--scope <id>]          judge this scope instead of the quietest primary one
 *     [--event-type <type>]   the controlled event's type, checked against the serving version
 *     [--bindings <path>]     the owner's read of the serving script's bindings (§2, precondition 5)
 *     [--stream-since <ISO>]  when production first carried the stream setting (default below)
 *     [--window-days <n>]     how far back quietness is read (default 7)
 *     [--cp <url>]            the control plane (default: SUBSTRAT_CP_URL, then the CLI's stored URL)
 *     [--json]                print the verdict as JSON
 *
 * **Read-only.** GETs of existing staff reads on the control plane with the `substrat login` session:
 * the tenant list (only when a team slug is given), the readiness read, and for each primary scope its
 * directory record and comparison, then the serving version's flow. It writes nothing, changes no
 * switch, serves nothing and calls no app. It reads no secrets file and no Cloudflare credential: the
 * bindings read is the owner's, handed in as a file. A directory record read is an access-log entry,
 * as for any staff read of a scope.
 *
 * Exit 0: ready for the controlled event. 1: a step is owed (the output names it and who). 2: only
 * reads are missing. 3: a usage or credential error.
 */
import { readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { judgePreflight, parseBindings, preflightExitCode } from './lake/pilot-preflight.mjs';

/**
 * The first production control-plane deploy that carried `BROKER_DELIVERY_LAKE_STREAM` and
 * `BROKER_DELIVERY_LAKE_APPS` (#3830, released by Version PR #3839). An app version uploaded before
 * it cannot hold the delivery-events binding.
 */
const STREAM_SINCE_DEFAULT = '2026-12-03T17:48:46.000Z';

const argv = process.argv.slice(2);
const has = (n) => argv.includes(`--${n}`);
const flag = (n) => {
  const eq = argv.find((a) => a.startsWith(`--${n}=`));
  if (eq) return eq.slice(n.length + 3);
  const i = argv.indexOf(`--${n}`);
  return i >= 0 ? argv[i + 1] : undefined;
};
function usage(msg) {
  console.error(`✗ ${msg}\nusage: node scripts/lake-pilot-preflight.mjs --tenant <id | team slug> --app <team>/<slug> [--scope <id>] [--event-type <type>] [--bindings <path>] [--stream-since <ISO>] [--window-days <n>] [--json]`);
  process.exit(3);
}

const tenantArg = flag('tenant');
const app = flag('app');
if (!tenantArg || !app) usage('--tenant and --app are required');
if (!/^[a-z0-9-]+\/[a-z0-9-]+$/.test(app)) usage(`--app is the registry app id, <team>/<slug>, not '${app}'`);
const streamSince = flag('stream-since') ?? STREAM_SINCE_DEFAULT;
if (Number.isNaN(Date.parse(streamSince))) usage(`--stream-since is not an instant: '${streamSince}'`);
const windowDays = Number(flag('window-days') ?? '7');
if (!Number.isFinite(windowDays) || windowDays <= 0 || windowDays > 30) usage('--window-days is a number of days from 1 to 30');
const windowMs = windowDays * 86_400_000;

let bindings;
const bindingsPath = flag('bindings');
if (bindingsPath) {
  let text;
  try {
    text = readFileSync(bindingsPath, 'utf8');
  } catch (err) {
    usage(`--bindings ${bindingsPath} is not readable: ${err.message}`);
  }
  bindings = parseBindings(text);
  if (!bindings) usage(`--bindings ${bindingsPath} holds no bindings: expected precondition 5's jq output (one {name, type} per line, or empty), Cloudflare's envelope, or an array`);
}

let cli = {};
try {
  cli = JSON.parse(readFileSync(`${homedir()}/.substrat/config.json`, 'utf8'));
} catch {
  /* no stored session */
}
const cpUrl = (flag('cp') ?? process.env.SUBSTRAT_CP_URL ?? cli.controlPlaneUrl)?.replace(/\/$/, '').replace(/\/api$/, '');
if (!cpUrl) usage('no control-plane URL: pass --cp, set SUBSTRAT_CP_URL, or run `substrat login`');
// A staff person's session only: the readiness and comparison reads refuse the service token.
if (!cli.bearerToken) usage('no staff session: run `substrat login`');
const staffGet = async (path, params = {}) => {
  const url = new URL(`${cpUrl}/api${path}`);
  for (const [k, v] of Object.entries(params)) if (v !== undefined) url.searchParams.set(k, v);
  const res = await fetch(url, { headers: { authorization: `Bearer ${cli.bearerToken}` } });
  if (!res.ok) throw new Error(`GET ${url.pathname} answered ${res.status}: ${(await res.text().catch(() => '')).slice(0, 300)}`);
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

// A team slug is the tenant's own: page the tenant list for it.
let tenantId = tenantArg;
if (!/^[0-9A-HJKMNP-TV-Z]{26}$/.test(tenantArg)) {
  tenantId = undefined;
  let cursor;
  for (let page = 0; page < 100 && tenantId === undefined; page++) {
    const list = await attempt('the tenant list', () => staffGet('/tenants', { limit: '100', cursor }));
    if (!list) break;
    tenantId = list.entries?.find((t) => t.slug === tenantArg)?.id;
    cursor = list.nextCursor ?? undefined;
    if (!cursor) break;
  }
  if (tenantId === undefined) usage(`no tenant has the slug '${tenantArg}'${errors.length ? ` (${errors.join('; ')})` : ''}`);
}

const scopeArg = flag('scope');
// A named scope is asked for by id, so one past the read's first 25 still resolves.
const readiness = await attempt('the readiness read', () => staffGet('/delivery-broker/retirement-readiness', { tenantId, app, ...(scopeArg ? { scopeId: scopeArg } : { limit: '25' }) }));
const primary = (readiness?.scopes ?? []).filter((s) => (scopeArg ? s.scopeId === scopeArg : s.primary === true && s.status === 'active'));
const since = new Date(Date.now() - windowMs).toISOString();
const records = {};
const comparisons = {};
await Promise.all(
  primary.map(async (s) => {
    records[s.scopeId] = await attempt(`scope ${s.scopeId}'s record`, () => staffGet(`/tenants/${tenantId}/scopes/${s.scopeId}`));
    comparisons[s.scopeId] = await attempt(`scope ${s.scopeId}'s comparison`, () =>
      staffGet('/delivery-broker/comparison', { tenantId, vertical: app, scopeId: s.scopeId, since }),
    );
  }),
);

const input = { tenantId, app, readiness, records, comparisons, bindings, streamSince, windowMs, eventType: flag('event-type'), scopeId: scopeArg };
let verdict = judgePreflight(input);
const versionId = verdict.facts.versionId;
if (versionId) {
  const flow = await attempt('the serving version’s flow', () => staffGet(`/verticals/${encodeURIComponent(app)}/versions/${versionId}/flow`));
  verdict = judgePreflight({ ...input, flow });
}

if (has('json')) {
  console.log(JSON.stringify({ ...verdict, windowDays, streamSince, errors }, null, 2));
} else {
  const f = verdict.facts;
  console.log(`Broker-to-lake pilot preflight  (tenant ${f.tenantId}, app ${f.app})\n`);
  if (f.scopeId) {
    console.log(`  scope          ${f.scopeId}  (${f.considered} primary scope(s) considered, ${f.skipped} other(s) skipped)`);
    console.log(`  servingRef     ${f.servingRef ?? '?'}`);
    console.log(`  version        ${f.versionId ?? '?'}, uploaded ${f.versionUploadedAt ?? '?'}`);
    console.log(`  broker         mode ${f.broker.mode}, platformBroker ${f.broker.platformBroker}, intents ${f.broker.intents?.path ?? '?'}, lake ${f.broker.lake?.path ?? '?'}${f.broker.lake?.why ? ` (${f.broker.lake.why})` : ''}`);
    console.log(`  binding        ${f.binding} (pipelines), stream setting in production since ${streamSince}`);
    if (f.quiet) console.log(`  quiet          ${f.quiet.events} event(s), ${f.quiet.intents ?? '?'} intent(s) in ${windowDays} day(s)`);
  }
  const mark = { met: '✓', owed: '✗', unread: '?' };
  console.log('');
  for (const i of verdict.items) console.log(`  ${mark[i.state]} ${i.id}${i.forEvent === false ? ' (for the delivery-events claim)' : ''}: ${i.says}`);
  for (const e of errors) console.log(`  ! ${e}`);
  if (verdict.steps.length) {
    console.log('\n  Owed, in order:');
    verdict.steps.forEach((s, n) => console.log(`    ${n + 1}. [${s.who}] ${s.id}: ${s.says}`));
  }
  console.log(`\n${verdict.outcome.toUpperCase()}`);
}
process.exit(preflightExitCode(verdict.outcome));

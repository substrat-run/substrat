#!/usr/bin/env node
/**
 * #3472: the read-only check for the broker-to-lake pilot — whether ONE controlled event of the
 * pilot app reached the lake once, sealed, within seconds of commit, with the broker as its only
 * shipper. The protocol around it, and who does each step, is
 * `docs/architecture/broker-lake-pilot.md`; the rules are `scripts/lake/pilot-judge.mjs`.
 *
 *   pnpm --filter @substrat-run/control-plane-api build     # the R2 SQL client is run from dist
 *   node scripts/lake-pilot-check.mjs --tenant <id> --app <team>/<slug> --scope <id> --since <ISO instant>
 *     [--event <id>]        the controlled event; omitted, the scope's only event since --since
 *     [--committed-at <ISO>] the commit time, when the lake has no row to read it from
 *     [--file <path>]       the secrets file (default secrets/platform.prod.env)
 *     [--cp <url>]          the control plane (default: SUBSTRAT_CP_URL, then the CLI's stored URL)
 *     [--json]              print the verdicts as JSON
 *     [--print-sql]         print the lake queries and exit, reading nothing
 *
 * **Read-only.** Four SELECTs against the lake through R2 SQL, with the lake's query token, and two
 * GETs of staff reads on the control plane, with the `substrat login` session. It writes nothing,
 * changes no setting and calls no app. It prints verdicts, counts, ids, types and times; never a
 * payload, a subject or a token. Reading the payload's SHAPE (sealed or not) needs the column, which
 * is held in memory and dropped. A person's read outside the control plane, so it is not in the
 * access log: run it for the pilot only.
 *
 * Exit 0: every required check passed. 1: one failed. 2: too early or not decidable from here (the
 * output says which, and when to run again). 3: a usage or credential error.
 */
import { existsSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { LAKES } from './lake/lakes.mjs';
import { exitCodeOf, judgePilot, pickEvent, pilotQueries } from './lake/pilot-judge.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const argv = process.argv.slice(2);
const has = (n) => argv.includes(`--${n}`);
const flag = (n) => {
  const eq = argv.find((a) => a.startsWith(`--${n}=`));
  if (eq) return eq.slice(n.length + 3);
  const i = argv.indexOf(`--${n}`);
  return i >= 0 ? argv[i + 1] : undefined;
};
function usage(msg) {
  console.error(`✗ ${msg}\nusage: node scripts/lake-pilot-check.mjs --tenant <id> --app <team>/<slug> --scope <id> --since <ISO instant> [--event <id>] [--committed-at <ISO>] [--json] [--print-sql]`);
  process.exit(3);
}

const tenantId = flag('tenant');
const app = flag('app');
const scopeId = flag('scope');
const sinceRaw = flag('since');
const eventArg = flag('event');
const committedArg = flag('committed-at');
if (!tenantId || !app || !scopeId || !sinceRaw) usage('--tenant, --app, --scope and --since are required');
const sinceMs = Date.parse(sinceRaw);
if (!/[zZ]|[+-]\d{2}:\d{2}$/.test(sinceRaw) || Number.isNaN(sinceMs)) usage(`--since must be an ISO 8601 instant with a zone, not '${sinceRaw}'`);
const since = new Date(sinceMs).toISOString();
if (committedArg !== undefined && Number.isNaN(Date.parse(committedArg))) usage(`--committed-at is not an instant: '${committedArg}'`);
const now = Date.now();

let queries;
try {
  queries = pilotQueries({ tenantId, scopeId, app, eventId: eventArg, since, now });
} catch (err) {
  usage(err.message);
}
if (has('print-sql')) {
  for (const [name, sql] of Object.entries(queries)) console.log(`-- ${name}\n${sql};\n`);
  process.exit(0);
}

// -- credentials: the lake's query token from the secrets file, the CLI session for staff reads --------
const secretsFile = flag('file') ?? 'secrets/platform.prod.env';
function readSecret(key) {
  let text;
  try {
    text = readFileSync(resolve(ROOT, secretsFile), 'utf8');
  } catch {
    usage(`secrets file not found: ${secretsFile}`);
  }
  for (const raw of text.split('\n')) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    const eq = line.indexOf('=');
    if (eq < 0 || line.slice(0, eq).trim() !== key) continue;
    let v = line.slice(eq + 1).trim();
    if (v.startsWith('"') && v.endsWith('"') && v.length >= 2) v = v.slice(1, -1);
    return v === '' ? undefined : v;
  }
  return undefined;
}
// The same two keys `scripts/lake-sql-smoke.mjs` reads: the account, and the read-only lake query token.
const account = readSecret('CF_ACCOUNT_ID');
const lakeToken = readSecret('R2_LAKE_SQL_TOKEN');
if (!account || !lakeToken) usage(`the lake's account or query token is blank in ${secretsFile} (see scripts/lake-sql-smoke.mjs)`);

let cli = {};
try {
  cli = JSON.parse(readFileSync(join(homedir(), '.substrat', 'config.json'), 'utf8'));
} catch {
  /* no stored session */
}
const cpUrl = (flag('cp') ?? process.env.SUBSTRAT_CP_URL ?? cli.controlPlaneUrl)?.replace(/\/$/, '').replace(/\/api$/, '');
if (!cpUrl) usage('no control-plane URL: pass --cp, set SUBSTRAT_CP_URL, or run `substrat login`');
// A staff person's session only: both reads refuse the service token.
if (!cli.bearerToken) usage('no staff session: run `substrat login` (the staff reads refuse a service token)');
const staffGet = async (path, params) => {
  const url = new URL(`${cpUrl}/api${path}`);
  for (const [k, v] of Object.entries(params)) if (v !== undefined) url.searchParams.set(k, v);
  const res = await fetch(url, { headers: { authorization: `Bearer ${cli.bearerToken}` } });
  if (!res.ok) throw new Error(`GET ${url.pathname} answered ${res.status}: ${(await res.text().catch(() => '')).slice(0, 300)}`);
  return res.json();
};

const dist = join(ROOT, 'packages/control-plane-api/dist/r2-sql-engine.js');
if (!existsSync(dist)) usage(`${dist} not built: run pnpm --filter @substrat-run/control-plane-api build`);
const { createR2SqlEngine } = await import(pathToFileURL(dist).href);
const buckets = new Set([LAKES.events.bucket, LAKES.delivery.bucket]);
if (buckets.size !== 1) usage('the events and delivery lakes are in different buckets; this check reads one');
const engine = createR2SqlEngine({ accountId: account, bucket: [...buckets][0], token: lakeToken });

// -- the reads, each failure kept apart so the rest still answer ------------------------------------------
const errors = [];
const attempt = async (label, run) => {
  try {
    return await run();
  } catch (err) {
    errors.push(`${label}: ${(err && err.message) || String(err)}`);
    return undefined;
  }
};

const scopeEvents = (await attempt('the scope’s events since --since', () => engine.query(pilotQueries({ tenantId, scopeId, app, since, now }).scopeEvents))) ?? [];
const picked = pickEvent(scopeEvents, eventArg);
const eventId = picked.eventId;
const lake = eventId === undefined ? {} : pilotQueries({ tenantId, scopeId, app, eventId, since, now });
const [eventRows, messageDeliveryEvents, appDeliveryEvents, readiness, comparison] = await Promise.all([
  lake.eventRows ? attempt('the event in kernel.events', () => engine.query(lake.eventRows)) : undefined,
  lake.messageDeliveryEvents ? attempt('its delivery events', () => engine.query(lake.messageDeliveryEvents)) : undefined,
  attempt('the app’s delivery events', () => engine.query(queries.appDeliveryEvents)),
  attempt('the readiness read', () => staffGet('/delivery-broker/retirement-readiness', { tenantId, app, scopeId })),
  attempt('the comparison read', () => staffGet('/delivery-broker/comparison', { tenantId, vertical: app, scopeId, since })),
]);
const committedAt = eventRows?.length === 1 ? eventRows[0].occurred_at : committedArg ?? scopeEvents.find((r) => r.id === eventId)?.occurred_at;
const verdict = judgePilot({ scopeId, eventId, since, now, committedAt, readiness, comparison, eventRows, messageDeliveryEvents, appDeliveryEvents });

if (has('json')) {
  console.log(JSON.stringify({ tenantId, app, scopeId, eventId: eventId ?? null, committedAt: committedAt ?? null, ...verdict, errors }, null, 2));
} else {
  console.log(`Broker-to-lake pilot check  (tenant ${tenantId}, app ${app}, scope ${scopeId}, since ${since})\n`);
  if (eventId === undefined) {
    console.log(`  The scope holds ${picked.others} event(s) since --since; name the controlled one with --event:`);
    for (const r of scopeEvents) console.log(`    ${r.id}  ${r.type}  ${r.occurred_at}`);
  } else {
    console.log(`  event ${eventId}${committedAt ? `, committed ${new Date(committedAt).toISOString()}` : ''}${picked.others ? `  (${picked.others} other event(s) in the scope since --since)` : ''}`);
  }
  const mark = { pass: '✓', fail: '✗', pending: '…', unproven: '?' };
  console.log('');
  for (const c of verdict.checks) console.log(`  ${mark[c.verdict]} ${c.id}${c.required ? '' : ' (informational)'}: ${c.says}`);
  for (const e of errors) console.log(`  ! ${e}`);
  console.log(`\n${verdict.outcome.toUpperCase()}`);
}
process.exit(exitCodeOf(verdict.outcome));

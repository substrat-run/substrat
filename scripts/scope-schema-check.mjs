#!/usr/bin/env node
/**
 * Do a control plane's scopes hold every table, index, trigger and view their applied migrations made?
 *
 * For each scope it replays the migrations of the version the scope runs, those its journal says are
 * applied, in an empty in-memory database on this machine, and compares names and definitions with
 * the scope's own (`compareAppliedSchema` in the kernel). A second answer comes from the admin log
 * and the journal: what the last load from before dumps carried indexes should have removed. It
 * prints both, and says so when they differ. It changes nothing in a scope and reads no row of an
 * app's tables. The control plane writes its usual access-log rows for the reads.
 *
 * NOT SEEN: an index an app's own later migration dropped with its table, by rebuilding the table and
 * not making the index again. The replay loses it the same way, so such a scope reads as healthy.
 *
 * From a plain checkout, with Node 22.13 or later, one build command:
 *
 *   pnpm install --frozen-lockfile && pnpm --filter "@substrat-run/adapter-sqlite..." build
 *
 * and a staff sign-in to the control plane in question, as a person:
 *
 *   substrat login --cp <url>
 *
 * It prints names and counts, never SQL and never the credential, and it writes one file: beside a
 * list, which scopes are done, with ids and counts only. Usage: `--help`.
 */
import { appendFileSync, existsSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { SCOPE_SPINE_DDL } from '../packages/adapter-sqlite/dist/index.js';
import { appliedSchemaObjects, compareAppliedSchema } from '../packages/kernel/dist/index.js';
import { lakeArgsOrExit } from './lake/args.mjs';
import { answersAgree, checkScopeSchema, outcomeOf, schemaReport, scopesOf, staffSessionOf } from './scope-schema/check.mjs';

const TIMEOUT_MS = 30_000;
/** After this many scopes in a row whose requests failed, something else is wrong. */
const STOP_AFTER = 3;

const HELP = `node scripts/scope-schema-check.mjs --cp <url> --tenant <id> --scope <id>
node scripts/scope-schema-check.mjs --cp <url> --list <file>

Compares scopes' tables, indexes, triggers and views with what their applied migrations make.
Prints names and counts, unique indexes and guard triggers before plain ones. Changes nothing.
Does not see an index that an app's own later migration lost by rebuilding its table.

  --cp <url>                   the control plane, always named: there is no default
  --tenant <id> --scope <id>   one scope
  --list <file>                a tenant id and a scope id per line, checked one at a time.
                               <file>.done keeps what is done, so the same command goes on where
                               it stopped. Delete it to start over.
  --loads-before <time>        a load before this ISO time carried no indexes (default: when dumps
                               began to carry them)

Signs in with the session \`substrat login --cp <url>\` stored, and never with a service token.
Exit 0: all healthy. 1: at least one lacks something. 2: bad command. 3: at least one was not
checked, and none lacks anything. 4: stopped after ${STOP_AFTER} scopes in a row whose requests failed.`;

const { value } = lakeArgsOrExit(process.argv.slice(2), { flags: ['help'], values: ['cp', 'tenant', 'scope', 'list', 'loads-before'] }, HELP);

function refuse(message) {
  console.error(`✗ ${message}. Nothing was read or changed.`);
  process.exit(2);
}

if (!value.cp) refuse('--cp is needed: name the control plane');
let origin;
try {
  const url = new URL(value.cp);
  if (url.protocol !== 'https:' && !['localhost', '127.0.0.1'].includes(url.hostname)) refuse('--cp must be an https URL');
  origin = url.origin;
} catch {
  refuse('--cp is not a URL');
}
if (value.list ? value.tenant || value.scope : !value.tenant || !value.scope) refuse('give --tenant and --scope, or --list');
const loadsBefore = value['loads-before'] && new Date(value['loads-before']);
if (loadsBefore && Number.isNaN(loadsBefore.getTime())) refuse('--loads-before is not a time');

let scopes = [{ tenant: value.tenant, scope: value.scope }];
if (value.list) {
  try {
    scopes = scopesOf(readFileSync(value.list, 'utf8'));
  } catch (e) {
    refuse(`${value.list}: ${e.code ?? e.message}`);
  }
  if (scopes.length === 0) refuse(`${value.list} names no scope`);
}

let token = null;
try {
  token = staffSessionOf(JSON.parse(readFileSync(join(homedir(), '.substrat', 'config.json'), 'utf8')), origin);
} catch {
  // No file, or not one a login wrote: the same answer as no login.
}
if (!token) refuse(`no sign-in stored for ${origin}: run \`substrat login --cp ${origin}\``);

async function request(method, path, body) {
  try {
    const res = await fetch(`${origin}/api${path}`, {
      method,
      headers: { authorization: `Bearer ${token}`, ...(body ? { 'content-type': 'application/json' } : {}) },
      ...(body ? { body: JSON.stringify(body) } : {}),
      redirect: 'manual',
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    const answer = await res.json().catch(() => null);
    // What the plane says is printed, so an answer that quoted the request never shows the credential.
    if (typeof answer?.detail === 'string') answer.detail = answer.detail.replaceAll(token, '[credential]');
    return { status: res.status, body: answer };
  } catch {
    return { status: null, body: null };
  }
}

// As a scope's own SQLite reads a double-quoted string.
function openDatabase() {
  const db = new DatabaseSync(':memory:', { enableDoubleQuotedStringLiterals: true });
  return { exec: (sql) => db.exec(sql), query: (sql) => db.prepare(sql).all(), close: () => db.close() };
}

const nameOf = ({ tenant, scope }) => `${tenant} ${scope}`;
const doneFile = value.list && `${value.list}.done`;
/** By scope, for this control plane only: a list may name the same ids on another. */
const done = new Map();
if (doneFile && existsSync(doneFile)) {
  for (const line of readFileSync(doneFile, 'utf8').split('\n').filter(Boolean)) {
    let row;
    try {
      row = JSON.parse(line);
    } catch {
      continue; // cut off when the last run was stopped: that scope is checked again
    }
    if (row.cp === origin) done.set(nameOf(row), row);
  }
}
const already = scopes.filter((s) => done.has(nameOf(s))).length;
console.log(`${origin}: ${scopes.length} scopes${already > 0 ? `, ${already} done before (${doneFile})` : ''}`);

let failedInARow = 0;
const failed = new Set();
for (const at of scopes) {
  if (done.has(nameOf(at))) continue;
  let result;
  try {
    result = await checkScopeSchema({
      ...at, request, openDatabase, compareAppliedSchema, appliedSchemaObjects, spineDdl: SCOPE_SPINE_DDL,
      ...(loadsBefore ? { loadsBefore: loadsBefore.toISOString() } : {}),
    });
  } catch (e) {
    // Not the message: it may quote what was read.
    result = { checked: false, failed: true, why: `an answer could not be read (${e?.name ?? 'error'})` };
  }
  console.log(`\n${nameOf(at)}\n${schemaReport(result)}`);
  const outcome = outcomeOf(result);
  if (outcome === 'failed') {
    failed.add(nameOf(at));
    failedInARow += 1;
    if (failedInARow === STOP_AFTER) break;
    continue;
  }
  failedInARow = 0;
  const row = {
    cp: origin, ...at, outcome,
    ...(result.checked ? { missing: result.missing.length, different: result.different.length, agree: answersAgree(result) } : {}),
  };
  done.set(nameOf(at), row);
  if (doneFile) appendFileSync(doneFile, `${JSON.stringify(row)}\n`, { mode: 0o600 });
}

const rows = scopes.flatMap((s) => done.get(nameOf(s)) ?? []);
const count = (outcome) => rows.filter((r) => r.outcome === outcome).length;
const [lacking, notChecked] = [count('lacking'), count('not checked') + failed.size];
const notReached = scopes.filter((s) => !done.has(nameOf(s)) && !failed.has(nameOf(s))).length;
console.log(`
Healthy: ${count('healthy')}
Lacking: ${lacking}
NOT CHECKED: ${notChecked}${failed.size > 0 ? `, of which ${failed.size} because a request failed` : ''}
Not reached: ${notReached}
The two answers differ for: ${rows.filter((r) => r.agree === false).length}`);
if (failedInARow === STOP_AFTER) {
  console.error(`✗ stopped: the requests of ${STOP_AFTER} scopes in a row failed`);
  process.exitCode = 4;
} else process.exitCode = lacking > 0 ? 1 : notChecked > 0 ? 3 : 0;

#!/usr/bin/env node
/**
 * Does one scope hold every index and trigger its applied migrations made?
 *
 * It replays the migrations of the version the scope runs, those its journal says are applied, in an
 * empty in-memory database on this machine, and compares names and definitions with the scope's own
 * (`compareAppliedSchema` in the kernel). It changes nothing in the scope and reads no row of the
 * app's tables. The control plane writes its usual access-log rows for the reads.
 *
 * Needs the build (`pnpm build`) and Node 22.13. Usage: `--help`.
 */
import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import { SCOPE_SPINE_DDL } from '../packages/adapter-sqlite/dist/index.js';
import { compareAppliedSchema } from '../packages/kernel/dist/index.js';
import { lakeArgsOrExit } from './lake/args.mjs';
import { checkScopeSchema, schemaReport } from './scope-schema/check.mjs';
import { parseEnvText } from './secrets.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const TIMEOUT_MS = 30_000;

const HELP = `node scripts/scope-schema-check.mjs --tenant <id> --scope <id> [options]

Compares one scope's indexes and triggers with what its applied migrations make.
Prints names and counts, unique indexes and guard triggers first. Changes nothing.

  --tenant <id> --scope <id>     the scope, one per run
  --file <env file> --cp <url>   the environment, both or neither (default: PROD)

Exit 0: none is missing or different. 1: at least one is. 2: bad command. 3: could not be checked.
SERVICE_TOKEN is read from the env file, never from the command line.`;

const { value } = lakeArgsOrExit(process.argv.slice(2), { flags: ['help'], values: ['tenant', 'scope', 'file', 'cp'] }, HELP);

function refuse(message) {
  console.error(`✗ ${message}. Nothing was read or changed.`);
  process.exit(2);
}

if (!value.tenant || !value.scope) refuse('--tenant and --scope are both needed');
// One without the other would send one environment's token to the other.
if ((value.file === undefined) !== (value.cp === undefined)) refuse('--file and --cp are given together or not at all');
const secretsFile = value.file ?? 'secrets/platform.prod.env';
const cpUrl = (value.cp ?? 'https://console.substrat.net').replace(/\/$/, '').replace(/\/api$/, '');

let env;
try {
  env = parseEnvText(readFileSync(resolve(ROOT, secretsFile), 'utf8'));
} catch {
  refuse(`secrets file not found: ${secretsFile}`);
}
const token = env.SERVICE_TOKEN;
if (!token) refuse(`SERVICE_TOKEN blank in ${secretsFile}`);

async function request(method, path, body) {
  try {
    const res = await fetch(`${cpUrl}/api${path}`, {
      method,
      headers: { 'x-service-token': token, ...(body ? { 'content-type': 'application/json' } : {}) },
      ...(body ? { body: JSON.stringify(body) } : {}),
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

const result = await checkScopeSchema({
  tenant: value.tenant,
  scope: value.scope,
  request,
  // As a scope's own SQLite reads a double-quoted string.
  openDatabase: () => {
    const db = new DatabaseSync(':memory:', { enableDoubleQuotedStringLiterals: true });
    return { exec: (sql) => db.exec(sql), query: (sql) => db.prepare(sql).all(), close: () => db.close() };
  },
  compareAppliedSchema,
  spineDdl: SCOPE_SPINE_DDL,
});
console.log(schemaReport(result));
process.exitCode = !result.checked ? 3 : result.missing.length + result.different.length > 0 ? 1 : 0;

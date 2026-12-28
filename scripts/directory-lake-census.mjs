#!/usr/bin/env node
/**
 * The directory lake's census for every data set, in one command (K-70, tenants × time data leaves
 * the objects): how many rows the directory holds before the cut that the lake does not. It walks
 * `GET /api/directory-lake/census` page by page (`packages/control-plane-api/src/directory-lake-census.ts`)
 * and prints a table of counts. It sends nothing but GETs: the control plane writes the access rows
 * of each page and nothing else, and nothing is pruned.
 *
 * Usage and options: `--help`.
 */
import { existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join, resolve } from 'node:path';
import { lakeArgsOrExit } from './lake/args.mjs';
import { directoryLakeDatasetNames } from './lake/directory-datasets.mjs';
import {
  CENSUS_PAGE_MAX,
  censusComplete,
  censusReport,
  censusStateMismatch,
  newCensusState,
  runCensus,
} from './lake/directory-census.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const PAGE_TIMEOUT_MS = 120_000;
const NEWEST_CUT_MS = 3_600_000;

const HELP = `node scripts/directory-lake-census.mjs [options]

Counts, for every directory data set, the rows before the cut that the lake does not hold.
Reads only; prints counts. A run that was stopped goes on where it left off.

  --file <env file> --cp <url>   the environment, both or neither (default: PROD)
  --dataset a,b                  only these data sets
  --before <ISO instant>         cut there instead of at each data set's window start
                                 (at least an hour ago)
  --limit <1-${CENSUS_PAGE_MAX}>                rows a page checks (default ${CENSUS_PAGE_MAX})
  --max-pages <n>                stop after this many pages; run again to go on
  --state <file>                 where progress is kept (default: .directory-lake-census.json)
  --fresh                        forget the kept progress and count from the start

Exit 0: every walk reached its end (whatever it counted). 1: one did not. 2: bad command.
SERVICE_TOKEN is read from the env file, never from the command line.`;

const { on, value } = lakeArgsOrExit(
  process.argv.slice(2),
  { flags: ['help', 'fresh'], values: ['file', 'cp', 'dataset', 'before', 'limit', 'max-pages', 'state'] },
  HELP,
);

function refuse(message) {
  console.error(`✗ ${message}. Nothing was read or changed.`);
  process.exit(2);
}

// One without the other would send one environment's token to the other.
if ((value.file === undefined) !== (value.cp === undefined)) refuse('--file and --cp are given together or not at all');
const secretsFile = value.file ?? 'secrets/platform.prod.env';
const cpUrl = (value.cp ?? 'https://console.substrat.net').replace(/\/$/, '').replace(/\/api$/, '');

const known = directoryLakeDatasetNames();
const datasets = value.dataset?.split(',').map((d) => d.trim()).filter(Boolean) ?? known;
const unknown = datasets.filter((d) => !known.includes(d));
if (unknown.length > 0) refuse(`--dataset ${unknown.join(', ')}: must be one or more of ${known.join(', ')}`);

const whole = (name, fallback, max) => {
  if (value[name] === undefined) return fallback;
  const n = Number(value[name]);
  if (!Number.isInteger(n) || n < 1 || n > max) refuse(`--${name} must be a whole number from 1${max < Infinity ? ` to ${max}` : ''}`);
  return n;
};
const limit = whole('limit', CENSUS_PAGE_MAX, CENSUS_PAGE_MAX);
const maxPages = whole('max-pages', Infinity, Infinity);

const before = value.before ?? null;
if (before !== null && !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?Z$/.test(before)) {
  refuse('--before is an ISO instant in UTC, such as 2026-01-31T00:00:00.000Z');
}
// Newer rows may still be on their way to the lake, the walk's own access rows among them.
if (before !== null && !(Date.parse(before) <= Date.now() - NEWEST_CUT_MS)) {
  refuse('--before is at least an hour ago: newer rows may still be on their way to the lake');
}

/** Same flat-env parse as scripts/secrets.mjs — KEY=VALUE, `#` comments, optional quotes. */
function readSecret(key) {
  let text;
  try {
    text = readFileSync(resolve(ROOT, secretsFile), 'utf8');
  } catch {
    refuse(`secrets file not found: ${secretsFile}`);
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

const token = readSecret('SERVICE_TOKEN');
if (!token) refuse(`SERVICE_TOKEN blank in ${secretsFile}`);

const statePath = resolve(value.state ?? join(ROOT, '.directory-lake-census.json'));
let state = newCensusState(cpUrl, before);
if (!on.has('fresh') && existsSync(statePath)) {
  try {
    state = JSON.parse(readFileSync(statePath, 'utf8'));
  } catch {
    refuse(`${statePath} is not readable progress; give --fresh to count from the start`);
  }
  const mismatch = censusStateMismatch(state, cpUrl, before);
  if (mismatch) refuse(`${statePath}: ${mismatch}; give --fresh to count from the start, or --state another file`);
}
/** Written beside and renamed over, so a run killed mid-write leaves the last whole progress. */
const save = () => {
  writeFileSync(`${statePath}.tmp`, `${JSON.stringify(state, null, 2)}\n`);
  renameSync(`${statePath}.tmp`, statePath);
};

async function fetchPage(query) {
  const url = `${cpUrl}/api/directory-lake/census?${new URLSearchParams(Object.entries(query).map(([k, v]) => [k, String(v)]))}`;
  try {
    const res = await fetch(url, { headers: { 'x-service-token': token }, signal: AbortSignal.timeout(PAGE_TIMEOUT_MS) });
    const body = await res.json().catch(() => null);
    return { status: res.status, body };
  } catch {
    return { status: null, body: null };
  }
}

console.log(`Directory lake census  (${cpUrl})  progress: ${statePath}\n`);
const started = Date.now();
let pages = 0;
const result = await runCensus({
  state, datasets, fetchPage, save, limit, maxPages,
  onPage: (dataset, p) => {
    if (++pages % 25 !== 0 && !p.done) return;
    console.log(`  ${dataset}  ${p.checked} checked, ${p.missing} lacking${p.done ? ', done' : ''}  [${pages} pages, ${Math.round((Date.now() - started) / 1000)} s]`);
  },
});

console.log(`\n${censusReport(state, datasets)}`);
if (result.fatal) console.log(`\nStopped everything: ${result.fatal}`);
if (result.bounded) console.log(`\n--max-pages ${maxPages} reached. Run the same command again to go on.`);
process.exitCode = censusComplete(state, datasets) ? 0 : 1;

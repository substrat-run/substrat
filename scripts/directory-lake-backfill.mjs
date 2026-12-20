#!/usr/bin/env node
/**
 * Backfill the lake's directory table with the rows each directory data set held before its
 * capture was switched on (K-70, tenants × time data leaves the objects; docs/rfc/tenant-scale.md
 * §12 step 2). The control plane reads one page per call and, on a real run, ships it to the
 * directory lake stream and records it in the directory, so a later prune can rely on the walk
 * having no gap (`packages/control-plane-api/src/directory-lake-backfill.ts`).
 *
 *   node scripts/directory-lake-backfill.mjs                       # dry run, every data set
 *   node scripts/directory-lake-backfill.mjs --dataset admin_log   # dry run, one
 *   node scripts/directory-lake-backfill.mjs --dataset ops_failures,sweep_runs --apply   # ship two
 *   node scripts/directory-lake-backfill.mjs --archive             # dry run of the admin archive's walk
 *
 * A DRY RUN BY DEFAULT: it walks each data set and prints how many rows a real run would ship,
 * the span of their times, and whether its walk has already ended (`backfilled at …`); it ships and
 * records nothing. `--apply` ships. A real run needs the
 * data set to be capturing (the control plane's DIRECTORY_LAKE_CAPTURE_DEFAULT, or its
 * DIRECTORY_LAKE_CAPTURE override, applied by its next pass) and refuses otherwise, because rows
 * written after the walk passed would reach the lake only through the outbox. A data set outside
 * the default is captured by ADDING it, `DIRECTORY_LAKE_CAPTURE=+ops_failures,+sweep_runs`: a plain
 * list replaces the default, and one that leaves a default out stops its capture and resets its
 * backfill mark.
 *
 * Resumable and idempotent: a real run starts where the directory says the last recorded page
 * ended, so an interrupted run is finished by running it again; a data set already backfilled is
 * reported and skipped.
 *
 * `--archive` walks the admin log's whole archive instead (K-70, `DIRECTORY_LAKE_ADMIN_ARCHIVE`):
 * every admin row up to where the archive began, re-shipped with its whole copy sealed under its
 * owner's archive key, under the archive's own mark. Refused, dry run included, until the archive is
 * on and a pass has recorded it. It moves nothing out of the directory; the runbook is
 * docs/architecture/directory-lake-archive.md.
 *
 * PROD BY DEFAULT: `--file` and `--cp` name another environment, both or neither
 * (`--file secrets/platform.test.env --cp https://console-test.substrat.net` for TEST).
 *
 * Credentials from the secrets file, never argv: `SERVICE_TOKEN`. The route is staff/service
 * only (on neither the builder nor the tenant-credential allowlist).
 */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join, resolve } from 'node:path';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');

/** `DIRECTORY_LAKE_DATASET_NAMES` in packages/kernel/src/directory-lake.ts. The route refuses any other. */
const DATASETS = [
  'admin_log', 'access_log', 'ops_failures', 'sweep_runs', 'model_usage', 'build_usage',
  'request_days', 'cost_days', 'meter_days',
];

const argv = process.argv.slice(2);
const has = (n) => argv.includes(`--${n}`);
const flag = (n) => {
  const eq = argv.find((a) => a.startsWith(`--${n}=`));
  if (eq) return eq.slice(n.length + 3);
  const i = argv.indexOf(`--${n}`);
  return i >= 0 ? argv[i + 1] : undefined;
};

const apply = has('apply');
const secretsFile = flag('file') ?? 'secrets/platform.prod.env';
const cpUrl = (flag('cp') ?? 'https://console.substrat.net').replace(/\/$/, '').replace(/\/api$/, '');
const limit = Number(flag('limit') ?? 500);
const archive = has('archive');
const only = archive ? ['admin_log'] : flag('dataset')?.split(',').map((d) => d.trim()).filter(Boolean);
if (archive && flag('dataset') !== undefined) fail('--archive walks the admin log only; leave out --dataset.');

function fail(msg) {
  console.error(`✗ ${msg}`);
  process.exit(1);
}

/** Same flat-env parse as scripts/secrets.mjs — KEY=VALUE, `#` comments, optional quotes. */
function readSecret(key) {
  let text;
  try {
    text = readFileSync(resolve(ROOT, secretsFile), 'utf8');
  } catch {
    fail(`secrets file not found: ${secretsFile}`);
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

if (!Number.isInteger(limit) || limit < 1 || limit > 1000) fail('--limit must be an integer from 1 to 1000.');
const unknown = (only ?? []).filter((d) => !DATASETS.includes(d));
if (unknown.length > 0) fail(`--dataset ${unknown.join(', ')}: must be one or more of ${DATASETS.join(', ')}`);
const token = readSecret('SERVICE_TOKEN');
if (!token) fail(`SERVICE_TOKEN blank in ${secretsFile} — the control-plane route needs it.`);

async function page(dataset, after, dryRun = !apply) {
  const res = await fetch(`${cpUrl}/api/directory-lake/backfill`, {
    method: 'POST',
    headers: { 'x-service-token': token, 'content-type': 'application/json' },
    body: JSON.stringify({ dataset, dryRun, after, limit, ...(archive ? { archive: true } : {}) }),
  });
  const text = await res.text();
  let json = null;
  try {
    json = JSON.parse(text);
  } catch {
    // Left null: reported as the raw text, which is what a proxy error page is.
  }
  if (!res.ok || !json) fail(`POST /directory-lake/backfill (${dataset}, after ${after}) → ${res.status}: ${text.slice(0, 300)}`);
  return json;
}

console.log(`Directory lake backfill${archive ? ', admin archive' : ''}  (${cpUrl})${apply ? '' : '  [dry-run]'}\n`);

let total = 0;
const notCapturing = [];
for (const dataset of only ?? DATASETS) {
  // A dry first page answers whether the data set captures and where a real walk resumes.
  const probe = await page(dataset, 0, true);
  let out = probe;
  if (apply) {
    if (probe.backfilledAt) {
      console.log(`  = ${dataset}  already backfilled at ${probe.backfilledAt}`);
      continue;
    }
    if (!probe.capturing) {
      console.log(`  – ${dataset}  not capturing; switch its capture on first`);
      notCapturing.push(dataset);
      continue;
    }
    out = await page(dataset, probe.resumeAfter);
  }
  let rows = out.rows;
  let from = out.from;
  let to = out.to;
  while (!out.done && out.next !== null) {
    out = await page(dataset, out.next);
    rows += out.rows;
    from ??= out.from;
    to = out.to ?? to;
  }
  total += rows;
  const span = rows > 0 ? `  ${from} … ${to}` : '';
  // A dry run says whether the walk it would resume already ended, which the runbook's preconditions read.
  const walked = apply || !out.capturing ? '' : probe.backfilledAt ? `  (backfilled at ${probe.backfilledAt})` : '  (not backfilled)';
  console.log(`  ${apply ? '✓' : '·'} ${dataset}  ${rows} row(s)${span}${out.capturing ? '' : '  (not capturing)'}${walked}`);
}
console.log(apply ? `\n${total} row(s) shipped.` : `\n${total} row(s) would be shipped. Run with --apply to ship.`);
if (notCapturing.length > 0) {
  console.log(
    `\nNot capturing: ${notCapturing.join(', ')}. Add them to the control plane's capture with a reviewed\n` +
      `DIRECTORY_LAKE_CAPTURE=${notCapturing.map((d) => `+${d}`).join(',')}, let one pass apply it, then run this again.`,
  );
}

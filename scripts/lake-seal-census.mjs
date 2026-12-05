#!/usr/bin/env node
/**
 * #3464 (K-74): the lake seal census, offline. It prints the aggregate queries for a window, and it
 * judges a reviewed aggregate export of their answer. The rules, and what a pass does and does not
 * prove, are `scripts/lake/seal-census.mjs`.
 *
 *   node scripts/lake-seal-census.mjs --print-sql --since <ISO> --cutover <ISO> --until <ISO> [--tenant <id>]
 *       the census queries (EXPERIMENTAL shape predicate), their hashes, and an export skeleton
 *   node scripts/lake-seal-census.mjs --print-calibration-sql --tenant <id> --ids <id,id,…> --since <ISO> --until <ISO>
 *       the predicate's bucket for hand-picked ids (synthetic fixtures, or rows the one-event
 *       pilot check has judged), to set beside what `payloadShape` read for each
 *   node scripts/lake-seal-census.mjs --export <file> [--json]
 *       the verdict on a filled-in export
 *
 * **Offline.** It connects to nothing and reads no credential. Running the printed SQL is a
 * person's step, through a reviewed path, and is outside this tool. The cutover is the instant a
 * person asserts from rollout evidence. Nothing in the lake records it, so the export carries it as
 * `basis: "asserted"` and the verdict never shows it as verified. The verdict prints counts only.
 *
 * Exit 0: pass. 1: fail. 2: unproven (the output says why). 3: a usage error.
 */
import { readFileSync } from 'node:fs';
import { exitCodeOf } from './lake/pilot-judge.mjs';
import { CENSUS_FORMAT, SHAPE_PREDICATE, calibrationQuery, censusQueries, judgeCensus, sha256 } from './lake/seal-census.mjs';

const argv = process.argv.slice(2);
const has = (n) => argv.includes(`--${n}`);
const flag = (n) => {
  const eq = argv.find((a) => a.startsWith(`--${n}=`));
  if (eq) return eq.slice(n.length + 3);
  const i = argv.indexOf(`--${n}`);
  return i >= 0 ? argv[i + 1] : undefined;
};
function usage(msg) {
  console.error(
    `✗ ${msg}\nusage: node scripts/lake-seal-census.mjs --print-sql --since <ISO> --cutover <ISO> --until <ISO> [--tenant <id>]\n` +
      '       node scripts/lake-seal-census.mjs --print-calibration-sql --tenant <id> --ids <id,…> --since <ISO> --until <ISO>\n' +
      '       node scripts/lake-seal-census.mjs --export <file> [--json]',
  );
  process.exit(3);
}

const EXPERIMENTAL =
  '-- EXPERIMENTAL: the payload shape predicate has not been run against R2 SQL. Its answer is\n' +
  '-- uncalibrated until a calibration agrees with payloadShape on rows of known shape, and an\n' +
  '-- uncalibrated census is never a pass or a fail.\n';

if (has('print-sql')) {
  let q;
  try {
    q = censusQueries({ since: flag('since'), cutover: flag('cutover'), until: flag('until'), tenantId: flag('tenant') });
  } catch (err) {
    usage(err.message);
  }
  console.log(`${EXPERIMENTAL}\n-- copies: physical rows per cell\n${q.copies};\n`);
  console.log(`-- distinct: (tenant, scope, id) events per cell, optional; it may be refused at scale\n${q.distinct};\n`);
  const skeleton = {
    format: CENSUS_FORMAT,
    window: {
      since: q.window.since,
      until: q.window.until,
      ...(q.window.tenantId === null ? {} : { tenantId: q.window.tenantId }),
      cutover: { at: q.window.cutover, basis: 'asserted', evidence: '<the rollout evidence this instant comes from>' },
    },
    querySha256: await sha256(q.copies),
    distinctQuerySha256: await sha256(q.distinct),
    ranAt: '<when the queries ran, ISO>',
    complete: '<true only if the copies query answered in full, with no error or timeout>',
    rows: '<the copies answer: [{ cohort, pii, subject, shape, copies }]>',
    distinctComplete: '<true only if the distinct query answered in full; anything else leaves distinctRows unread>',
    distinctRows: '<the distinct answer, or remove this key if the query was refused>',
    calibration: { predicateSha256: await sha256(SHAPE_PREDICATE), method: '<fixture | one-event-tool>', pairs: '<[{ expected, sql }], ids dropped>' },
  };
  console.log(`-- export skeleton\n${JSON.stringify(skeleton, null, 2)}`);
  process.exit(0);
}

if (has('print-calibration-sql')) {
  try {
    const ids = (flag('ids') ?? '').split(',').filter(Boolean);
    console.log(`${EXPERIMENTAL}\n${calibrationQuery({ tenantId: flag('tenant'), ids, since: flag('since'), until: flag('until') })};`);
  } catch (err) {
    usage(err.message);
  }
  process.exit(0);
}

const file = flag('export');
if (!file) usage('pass --print-sql, --print-calibration-sql or --export <file>');
let doc;
try {
  doc = JSON.parse(readFileSync(file, 'utf8'));
} catch (err) {
  usage(`cannot read the export ${file}: ${err.message}`);
}
const v = await judgeCensus(doc);
if (has('json')) {
  console.log(JSON.stringify(v, null, 2));
} else {
  const mark = { pass: '✓ PASS', fail: '✗ FAIL', unproven: '? UNPROVEN' }[v.outcome];
  console.log(`Lake seal census  ${mark}\n`);
  if (v.cutover) console.log(`  cutover  ${v.cutover.at}  (ASSERTED by a person, not verified: ${v.cutover.evidence})`);
  if (v.window) console.log(`  window   [${v.window.since}, ${v.window.until})${v.window.tenantId ? '  one tenant' : '  every tenant'}`);
  if (v.ranAt !== undefined) console.log(`  ran at   ${v.ranAt ?? '?'}   calibrated: ${v.calibrated ? 'yes' : 'NO'}   complete: ${v.complete ? 'yes' : 'NO'}`);
  if (v.counts) {
    console.log('\n  classified copies    sealed      null     clear');
    for (const cohort of ['before', 'after']) {
      const c = v.counts[cohort].classified;
      console.log(`  ${cohort === 'before' ? 'before cutover (not judged)' : 'at/after cutover           '} ${String(c.sealed).padStart(8)} ${String(c.null).padStart(9)} ${String(c.clear).padStart(9)}`);
    }
    const l = v.legacyPlaintext;
    console.log(
      `\n  plaintext in the window: ${l.copies} copies (${l.copiesWithSubject} with a subject), ` +
        `${l.distinctEvents === null ? 'distinct events not reported (see the notes)' : `${l.distinctEvents} distinct events`}` +
        `${l.calibrated ? '' : '  (uncalibrated)'}`,
    );
  }
  console.log('');
  for (const r of v.reasons) console.log(`  · ${r}`);
  for (const n of v.notes ?? []) console.log(`  (note) ${n}`);
}
process.exit(exitCodeOf(v.outcome));

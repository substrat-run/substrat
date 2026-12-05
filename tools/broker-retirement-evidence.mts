#!/usr/bin/env tsx
/**
 * #3473 (K-74): the evidence for retiring the drain, aggregated offline. The rules are
 * `apps/control-plane/src/delivery-readiness-evidence.ts`; this reads files and prints.
 *
 *   pnpm exec tsx tools/broker-retirement-evidence.mts --inventory <file> <report.json>... [--json]
 *
 * - `--inventory`: the tenant/app pairs a person expects, from a source independent of the reports:
 *   `{ "format": "broker-retirement-inventory/1", "source", "asOf", "complete": true|false,
 *   "entries": [{ "tenantId", "app" }] }`.
 * - each report: one saved answer of `GET /api/delivery-broker/retirement-readiness`, as
 *   `{ "fetchedAt", "query": { "tenantId", "app" }, "status", "body" }`. A failed read is saved too,
 *   with its status: it is reported, never dropped.
 *
 * **Offline.** It reads the files named and nothing else: no network, no credential, no setting. The
 * output names tenant ids and apps, so keep it where the reports are kept, never in the repository.
 *
 * Exit 0: the intents are consistent with retirement within the reports' observed receipt windows. 1: blocked, the drain is still
 * a path somewhere. 2: unproven. 3: a usage error. The lake is never more than unproven from these
 * inputs, so it does not move the exit code below 2 on its own; it is printed beside.
 */
import { readFileSync } from 'node:fs';
import { retirementEvidence, type ReadinessReportFile } from '../apps/control-plane/src/delivery-readiness-evidence.ts';

const argv = process.argv.slice(2);
const usage = (msg: string): never => {
  console.error(`✗ ${msg}\nusage: tsx tools/broker-retirement-evidence.mts --inventory <file> <report.json>... [--json]`);
  process.exit(3);
};
const json = argv.includes('--json');
const at = argv.indexOf('--inventory');
const inventoryPath = at >= 0 ? argv[at + 1] : undefined;
if (!inventoryPath) usage('--inventory <file> is required');
const reportPaths = argv.filter((a, i) => a !== '--json' && a !== '--inventory' && i !== at + 1);
if (reportPaths.length === 0) usage('name at least one saved report');

const readJson = (path: string): unknown => {
  try {
    return JSON.parse(readFileSync(path, 'utf8'));
  } catch (e) {
    return usage(`cannot read ${path}: ${(e as Error).message}`);
  }
};
const inventory = readJson(inventoryPath!);
const files = reportPaths.map((p) => {
  const f = readJson(p) as Partial<ReadinessReportFile>;
  if (typeof f?.fetchedAt !== 'string' || typeof f.query?.tenantId !== 'string' || typeof f.query?.app !== 'string' || typeof f.status !== 'number') {
    usage(`${p} is not a saved report ({ fetchedAt, query: { tenantId, app }, status, body })`);
  }
  return f as ReadinessReportFile;
});

const e = retirementEvidence(inventory, files);
if (json) {
  console.log(JSON.stringify(e, null, 2));
} else {
  const word = { consistent: 'CONSISTENT', blocked: 'BLOCKED', unproven: 'UNPROVEN' } as const;
  console.log(`Broker retirement evidence (#3473)   intents ${word[e.intents]}   lake ${word[e.lake]}`);
  console.log(`  reports fetched ${e.window.from ?? '?'} … ${e.window.to ?? '?'}; inventory: ${e.inventory.pairs} pairs from ${e.inventory.source ?? '?'}${e.inventory.complete ? '' : ' (NOT vouched complete)'}`);
  if (e.claim) console.log(`  ${e.claim}`);
  for (const r of e.reasons) console.log(`  · ${r}`);
  for (const p of e.pairs) {
    console.log(`\n  ${p.tenantId} ${p.app}  [${p.report}]  intents ${word[p.intents.verdict]}  lake ${word[p.lake.verdict]}${p.issuer ? '  (team issuer)' : ''}`);
    const rc = p.intents.receipts;
    console.log(`    configured intents ${JSON.stringify(p.intents.configured)}  lake ${JSON.stringify(p.lake.configured)}`);
    if (rc) console.log(`    receipts: broker-kick ${rc.brokerKick}, drain ${rc.drain}, unattributed ${rc.unattributed}, unreadable ${rc.unreadable}`);
    console.log(`    coverage: ${p.coverage.scopesRead}/${p.coverage.scopesListed} scopes, ${p.coverage.copies} copies (not evidence, not a gap)${p.coverage.gaps.length ? `, ${p.coverage.gaps.length} gaps` : ''}`);
    for (const r of p.intents.reasons) console.log(`    · ${r}`);
    for (const g of p.coverage.gaps) console.log(`    gap: ${g}`);
    for (const l of p.limits) console.log(`    limit: ${l}`);
  }
}
process.exit(e.intents === 'consistent' ? 0 : e.intents === 'blocked' ? 1 : 2);

#!/usr/bin/env node
/**
 * #3707: judge the router's own datapoints for the route read model's mode, from a person's shell.
 * It sends nothing: `--sql` prints the bounded query, which a person runs against the Analytics
 * Engine SQL API with their own credential; the answer (`FORMAT JSON`) piped back in is judged by
 * `routeReadEvidence` (`../src/route-read-evidence.ts`, which says what each field means).
 *
 *   node apps/router/scripts/route-read-evidence.mjs --sql --dataset substrat_router \
 *     --from 2026-12-03T10:00:00Z --to 2026-12-03T11:00:00Z > query.sql
 *   node apps/router/scripts/route-read-evidence.mjs < answer.json
 *
 * Exit 0: `on` is established. Exit 1: it is not (the printed evidence says why). Exit 2: usage or
 * an answer that is not one. Needs a Node that strips types (22.18+) and contracts' `dist`.
 */
import { parseArgs } from 'node:util';
import { routeReadEvidence, routeReadEvidenceQuery } from '../src/route-read-evidence.ts';

try {
  const { values } = parseArgs({
    options: { sql: { type: 'boolean' }, dataset: { type: 'string' }, from: { type: 'string' }, to: { type: 'string' } },
  });
  if (values.sql) {
    if (!values.dataset || !values.from || !values.to) throw new Error('--sql needs --dataset, --from and --to');
    console.log(routeReadEvidenceQuery({ dataset: values.dataset, from: new Date(values.from), to: new Date(values.to) }));
    process.exit(0);
  }
  let input = '';
  for await (const chunk of process.stdin) input += chunk;
  const answer = JSON.parse(input);
  const rows = Array.isArray(answer) ? answer : answer?.data;
  if (!Array.isArray(rows)) throw new Error('expected the query\'s FORMAT JSON answer, or its `data` array');
  const evidence = routeReadEvidence(rows);
  console.log(JSON.stringify(evidence, null, 2));
  process.exit(evidence.established ? 0 : 1);
} catch (e) {
  console.error(`route-read-evidence: ${e instanceof Error ? e.message : String(e)}`);
  process.exit(2);
}

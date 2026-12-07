// tsx --test tools/broker-dataset-preflight.test.mts
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { brokerDatasetFindings, CONTROL_PLANE, readAppConfigs } from './broker-dataset-preflight.mts';
import { repoRoot } from './repo-path.mjs';

const ROOT = repoRoot(import.meta.url);

/** The repo's own configs, with the control plane's broker var set per environment as given. */
function withBroker(production: unknown, test?: unknown) {
  const configs = structuredClone(readAppConfigs(ROOT));
  const cp = configs[CONTROL_PLANE] as { vars: Record<string, unknown>; env: { test: { vars: Record<string, unknown> } } };
  if (production !== undefined) cp.vars['BROKER_ANALYTICS_DATASET'] = production;
  if (test !== undefined) cp.env.test.vars['BROKER_ANALYTICS_DATASET'] = test;
  return brokerDatasetFindings(configs);
}

test('the committed configs pass, each environment naming its own dataset (§11)', () => {
  const { findings, report } = brokerDatasetFindings(readAppConfigs(ROOT));
  assert.deepEqual(findings, []);
  assert.deepEqual(report.map((l) => l.split(':')[0]), ['production', 'test']);
  assert.match(report[0]!, /^production: substrat_broker /);
  assert.match(report[1]!, /^test: substrat_broker_test /);
});

test('a blank name is unset: a pass, reported as not configured', () => {
  const { findings, report } = withBroker('  ');
  assert.deepEqual(findings, []);
  assert.match(report[0]!, /^production: not configured/);
});

test('refuses a name the reader could not splice, and a value that is not a string', () => {
  assert.match(withBroker('substrat-broker').findings.join('\n'), /^production: .* is refused: the name is not a bare Analytics Engine dataset name/);
  assert.match(withBroker(undefined, 7).findings.join('\n'), /^test: BROKER_ANALYTICS_DATASET is 7, not a string/);
});

test("refuses another writer's dataset: a control-plane setting, or a binding in any app and environment", () => {
  assert.match(withBroker('substrat_router').findings.join('\n'), /already written by ROUTER_ANALYTICS_DATASET \(production\)/);
  assert.match(withBroker(undefined, 'SUBSTRAT_SCOPE_WORK_TEST').findings.join('\n'), /already written by SCOPE_WORK_DATASET \(test\)/);
  // The egress worker's test dataset, named in production's setting: across apps and environments.
  assert.match(withBroker('substrat_egress_test').findings.join('\n'), /already written by apps\/vertical-egress's ANALYTICS binding \(test\)/);
});

test('refuses two environments naming one dataset', () => {
  assert.match(withBroker('substrat_broker', 'substrat_broker').findings.join('\n'), /^test: .* is also production's/);
});

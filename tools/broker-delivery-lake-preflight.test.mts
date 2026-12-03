// tsx --test tools/broker-delivery-lake-preflight.test.mts
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { BROKER_DELIVERY_LAKE_APPS_SETTING, BROKER_DELIVERY_STREAM_SCHEMA_ID } from '../packages/control-plane-api/src/broker-delivery-lake.ts';
import { streamSchemaIdentity } from '../scripts/lake/schema-identity.mjs';
import { CONTROL_PLANE, readAppConfigs } from './broker-dataset-preflight.mts';
import { brokerDeliveryLakeFindings, SETTING, STREAM_ID_PLACEHOLDER } from './broker-delivery-lake-preflight.mts';
import { repoRoot } from './repo-path.mjs';

const ROOT = repoRoot(import.meta.url);
const STREAM = 'a1b2c3d4e5f60718293a4b5c6d7e8f90';

/** A minimal control-plane config with independently configurable environments. */
function withSetting(production: unknown, test?: unknown, productionApps?: unknown, testApps?: unknown) {
  const cp = {
    vars: {} as Record<string, unknown>,
    env: { test: { vars: {} as Record<string, unknown> } },
  };
  if (production !== undefined) cp.vars[SETTING] = production;
  if (test !== undefined) cp.env.test.vars[SETTING] = test;
  if (productionApps !== undefined) cp.vars[BROKER_DELIVERY_LAKE_APPS_SETTING] = productionApps;
  if (testApps !== undefined) cp.env.test.vars[BROKER_DELIVERY_LAKE_APPS_SETTING] = testApps;
  return brokerDeliveryLakeFindings(cp);
}

test('the build carries the identity of the generated schema file, as lake-provision computes it', () => {
  const text = readFileSync(join(ROOT, 'scripts/lake/broker-delivery-stream-schema.generated.json'), 'utf8');
  assert.equal(BROKER_DELIVERY_STREAM_SCHEMA_ID, streamSchemaIdentity(text));
});

test('the committed config passes in every environment', () => {
  const { findings, report } = brokerDeliveryLakeFindings(readAppConfigs(ROOT)[CONTROL_PLANE]!);
  assert.deepEqual(findings, []);
  assert.deepEqual(report.map((l) => l.split(':')[0]), ['production', 'test']);
});

test('absent and blank settings leave the stream off', () => {
  for (const result of [withSetting(undefined), withSetting('  ', '')]) {
    assert.deepEqual(result.findings, []);
    assert.equal(result.report.length, 2);
    assert.ok(result.report.every((line) => line.includes('not configured')));
  }
});

test("production's stream with this build's identity passes", () => {
  const { findings, report } = withSetting(`${STREAM}@${BROKER_DELIVERY_STREAM_SCHEMA_ID}`);
  assert.deepEqual(findings, []);
  assert.match(report[0]!, new RegExp(`^production: stream ${STREAM}, schema ${BROKER_DELIVERY_STREAM_SCHEMA_ID} `));
});

test('the id spliced from the repository variable at deploy passes; any other placeholder does not', () => {
  const { findings, report } = withSetting(`${STREAM_ID_PLACEHOLDER}@${BROKER_DELIVERY_STREAM_SCHEMA_ID}`);
  assert.deepEqual(findings, []);
  assert.ok(report[0]!.startsWith(`production: stream ${STREAM_ID_PLACEHOLDER}, schema ${BROKER_DELIVERY_STREAM_SCHEMA_ID} `));
  assert.match(withSetting(`${STREAM_ID_PLACEHOLDER}@sha256:0000000000000000`).findings.join('\n'), /provisioned for schema/);
  assert.match(withSetting('${CF_PIPELINE_OUTBOX_STREAM_ID}@' + BROKER_DELIVERY_STREAM_SCHEMA_ID).findings.join('\n'), /not a Pipelines stream id/);
});

test('refuses another schema, no identity, a malformed id and a value that is not a string', () => {
  assert.match(withSetting(`${STREAM}@sha256:0000000000000000`).findings.join('\n'), /^production: .* provisioned for schema sha256:0{16}, and this build ships/);
  assert.match(withSetting(STREAM).findings.join('\n'), /names no schema identity/);
  assert.match(withSetting(`substrat_broker_delivery_stream@${BROKER_DELIVERY_STREAM_SCHEMA_ID}`).findings.join('\n'), /not a Pipelines stream id/);
  assert.match(withSetting(7).findings.join('\n'), /^production: BROKER_DELIVERY_LAKE_STREAM is 7, not a string/);
});

test('refuses the setting in any environment but production, even a ready value', () => {
  const { findings } = withSetting(undefined, `${STREAM}@${BROKER_DELIVERY_STREAM_SCHEMA_ID}`);
  assert.deepEqual(findings.length, 1);
  assert.match(findings[0]!, /^test: .* only production may set it/);
});

test('preflight reports a deduplicated app selection and refuses incomplete selections', () => {
  const ready = `${STREAM}@${BROKER_DELIVERY_STREAM_SCHEMA_ID}`;
  const selected = withSetting(ready, undefined, ' acme/todo, meridian, acme/todo ');
  assert.deepEqual(selected.findings, []);
  assert.match(selected.report[0]!, /bound for acme\/todo, meridian at next upload/);
  for (const invalid of ['acme/todo,*', 'acme/todo,', 'all,acme/todo', 2]) {
    assert.match(withSetting(ready, undefined, invalid).findings[0]!, /BROKER_DELIVERY_LAKE_APPS is refused/);
  }
  assert.match(withSetting(undefined, undefined, 'acme/todo').findings[0]!, /requires .* in production/);
  assert.match(withSetting(undefined, ready, undefined, 'acme/todo').findings[0]!, /^test: .* requires .* in production/);
});

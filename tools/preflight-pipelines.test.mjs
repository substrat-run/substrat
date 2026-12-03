import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { LAKES } from '../scripts/lake/lakes.mjs';
import { streamSchemaIdentity } from '../scripts/lake/schema-identity.mjs';
import { declareLakeStream } from '../scripts/lake/stream-drift.mjs';

const tool = fileURLToPath(new URL('./preflight-pipelines.mjs', import.meta.url));
const schema = readFileSync(new URL(`../${LAKES.delivery.schemaFile}`, import.meta.url), 'utf8');
const streamId = 'c'.repeat(32);
const ordinaryId = 'd'.repeat(32);
const brokerVars = { BROKER_DELIVERY_LAKE_STREAM: `${streamId}@${streamSchemaIdentity(schema)}` };
const matchingStream = { id: streamId, ...declareLakeStream(LAKES.delivery.stream, JSON.parse(schema)) };

function preflight(t, config, replies, args = []) {
  const dir = mkdtempSync(join(tmpdir(), 'pipelines-preflight-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  writeFileSync(join(dir, 'wrangler.generated.jsonc'), JSON.stringify(config));
  const fake = `#!/usr/bin/env node
const fixtures = JSON.parse(process.env.PIPELINES_PREFLIGHT_FIXTURES);
const reply = fixtures[process.argv[6]];
if (!reply || (reply.json && !process.argv.includes('--json'))) process.exit(2);
if (reply.error) {
  console.error(reply.error);
  process.exit(1);
}
console.log(reply.json ? JSON.stringify(reply.json) : 'Stream found');
`;
  writeFileSync(join(dir, 'npx'), fake, { mode: 0o755 });
  return spawnSync(process.execPath, [tool, '--config', 'wrangler.generated.jsonc', ...args, dir], {
    encoding: 'utf8',
    env: { ...process.env, PATH: `${dir}${delimiter}${process.env.PATH}`, CLOUDFLARE_ACCOUNT_ID: 'test-account', PIPELINES_PREFLIGHT_FIXTURES: JSON.stringify(replies) },
  });
}

test('checks a broker delivery stream even before it appears in any Worker bindings', (t) => {
  const result = preflight(t, { vars: brokerVars }, { [streamId]: { json: matchingStream } });
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /1 pipelines stream\(s\) verified/);
});

test('refuses confirmed schema drift and a disabled binding even with a valid configured identity', (t) => {
  const drifted = { ...matchingStream, schema: { fields: matchingStream.schema.fields.slice(1) }, worker_binding: { enabled: false } };
  const result = preflight(t, { vars: brokerVars }, { [streamId]: { json: drifted } });
  assert.equal(result.status, 1, result.stderr);
  assert.match(result.stderr, /worker_binding\.enabled: declared true, live false/);
  assert.match(result.stderr, /schema: declared field missing live/);
});

test('identifies the release variable when the configured broker stream is missing', (t) => {
  const result = preflight(t, { vars: brokerVars }, { [streamId]: { error: `Stream "${streamId}" not found.` } });
  assert.equal(result.status, 1, result.stderr);
  assert.match(result.stderr, /CF_PIPELINE_BROKER_DELIVERY_STREAM_ID/);
});

test('keeps test isolated from the production broker setting', (t) => {
  const result = preflight(t, { vars: brokerVars, env: { test: {} } }, {}, ['--env', 'test']);
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /nothing to check/);
  assert.equal(result.stderr, '');
});

test('reports an unavailable ordinary lookup and still checks the broker stream', (t) => {
  const result = preflight(t, { vars: brokerVars, pipelines: [{ binding: 'LAKE_STREAM', stream: ordinaryId }] }, {
    [ordinaryId]: { error: '403 Pipelines Read required' },
    [streamId]: { error: `Stream "${streamId}" not found.` },
  });
  assert.equal(result.status, 1, result.stderr);
  assert.match(result.stderr, /not checked — LAKE_STREAM/);
  assert.match(result.stderr, /CF_PIPELINE_BROKER_DELIVERY_STREAM_ID/);
});

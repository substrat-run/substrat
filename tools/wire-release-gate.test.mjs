import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { bundleMissing, environmentState, gateVerdict, scriptMissing, scriptName, signFlag, SIGNER_MARKS } from './wire-release-gate.mjs';

const read = (path) => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');

test('an environment may be signed-only while its control plane holds the setting, and is unknown when unread', () => {
  assert.equal(environmentState(new Set(['WIRE_SIGN'])), 'dual');
  assert.equal(environmentState(new Set(['WIRE_DOWN_CHANNEL'])), 'may-be-signed-only');
  assert.equal(environmentState(null), 'unknown');
  assert.equal(environmentState('absent'), 'dual');
  assert.equal(signFlag(new Set(['WIRE_SIGN'])), 'set');
  assert.equal(signFlag(new Set()), 'off');
  assert.equal(signFlag('absent'), 'off');
  assert.equal(signFlag(null), 'unknown');
});

test('only Cloudflare’s own answer reads as a missing script; a missing wrangler is not evidence', () => {
  assert.equal(scriptMissing('✘ [ERROR] This Worker does not exist on your account. [code: 10007]'), true);
  assert.equal(scriptMissing('sh: wrangler: command not found'), false);
  assert.equal(scriptMissing('Authentication error [code: 10000]'), false);
});

test('a script’s name in an environment is its own, else wrangler’s default', () => {
  const config = { name: 'substrat-router', env: { test: {}, staging: { name: 'other' } } };
  assert.equal(scriptName(config), 'substrat-router');
  assert.equal(scriptName(config, 'test'), 'substrat-router-test');
  assert.equal(scriptName(config, 'staging'), 'other');
});

test('the gate refuses nothing while every environment is dual', () => {
  const v = gateVerdict({ signer: 'router', environments: [{ name: 'prod', state: 'dual' }], sign: 'off' });
  assert.deepEqual(v, { held: [], refusals: [] });
});

test('held, it refuses a signer that stops signing, and anything it could not read', () => {
  const environments = [
    { name: 'prod', state: 'may-be-signed-only' },
    { name: 'test', state: 'dual' },
  ];
  assert.deepEqual(gateVerdict({ signer: 'router', environments, sign: 'set', bundle: { missing: [] } }).refusals, []);
  const off = gateVerdict({ signer: 'router', environments, sign: 'off', bundle: { missing: [SIGNER_MARKS[1].what] } });
  assert.equal(off.held.length, 1);
  assert.equal(off.refusals.length, 2);
  assert.match(off.refusals[0], /WIRE_SIGN is not set/);
  assert.match(off.refusals[1], /would not sign/);
  // An environment that could not be read holds the gate as one that may be signed-only does.
  const unknown = gateVerdict({ signer: 'control-plane', environments: [{ name: 'prod', state: 'unknown' }], sign: 'unknown', bundle: { unread: 'x' } });
  assert.equal(unknown.refusals.length, 2);
  assert.equal(gateVerdict({ signer: 'router', environments, sign: 'set' }).refusals.length, 1);
});

test('the marks are in both signers’ sources today, so renaming one reddens here first', () => {
  assert.deepEqual(bundleMissing([read('apps/router/src/worker.ts'), read('apps/router/src/wire-version.ts')]), []);
  assert.deepEqual(bundleMissing([read('apps/control-plane/src/worker.ts'), read('packages/control-plane-api/src/platform-wire.ts')]), []);
  assert.deepEqual(bundleMissing(['export default { fetch() {} }']), SIGNER_MARKS.map((m) => m.what));
  // `SUBSTRAT_WIRE_SIGN`-shaped names and `wire-signing` are not the marks.
  assert.equal(bundleMissing(['SUBSTRAT_WIRE_SIGN "wire-signing"']).length, 2);
});

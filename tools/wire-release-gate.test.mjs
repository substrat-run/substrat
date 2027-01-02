import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { bundleMissing, gateVerdict, scriptMissing, scriptName, signingKey, SIGNER_MARKS } from './wire-release-gate.mjs';

const read = (path) => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');

test('a signer’s key is its own secret, unknown when unread', () => {
  assert.equal(signingKey(new Set(['WIRE_ROUTER_KEY']), 'router'), 'set');
  assert.equal(signingKey(new Set(['WIRE_PLATFORM_KEY']), 'control-plane'), 'set');
  // Each signer's own key: the other signer's, or a stale switch, is not it.
  assert.equal(signingKey(new Set(['WIRE_PLATFORM_KEY', 'WIRE_SIGN']), 'router'), 'off');
  assert.equal(signingKey(new Set(['WIRE_ROUTER_KEYS']), 'router'), 'off');
  assert.equal(signingKey(new Set(), 'control-plane'), 'off');
  assert.equal(signingKey('absent', 'router'), 'off');
  assert.equal(signingKey(null, 'router'), 'unknown');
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

test('every deploy reads the build: it refuses a signer that stops signing, one with no key or an unread one, and a build it could not read', () => {
  // No environment is read: any of them may hold signed-only deployments (K-58 (c)).
  assert.deepEqual(gateVerdict({ signer: 'router', sign: 'set', bundle: { missing: [] } }), { refusals: [] });
  const off = gateVerdict({ signer: 'control-plane', sign: 'off', bundle: { missing: [] } });
  assert.equal(off.refusals.length, 1);
  assert.match(off.refusals[0], /WIRE_PLATFORM_KEY is not set: signing has no switch/);
  assert.match(gateVerdict({ signer: 'router', sign: 'unknown', bundle: { missing: [] } }).refusals[0], /could not be read/);
  // The refusal names the mark the build lacks.
  const stops = gateVerdict({ signer: 'router', sign: 'set', bundle: { missing: [SIGNER_MARKS[1].what] } });
  assert.deepEqual(stops.refusals, [`router's build lacks ${SIGNER_MARKS[1].what}: it would not sign`]);
  assert.match(gateVerdict({ signer: 'router', sign: 'set', bundle: { unread: 'x' } }).refusals[0], /could not be bundled/);
  assert.match(gateVerdict({ signer: 'router', sign: 'set' }).refusals[0], /was not read/);
});

test('the marks are in both signers’ sources today, so renaming one reddens here first', () => {
  assert.deepEqual(bundleMissing([read('apps/router/src/worker.ts'), read('apps/router/src/wire-version.ts')]), []);
  assert.deepEqual(bundleMissing([read('apps/control-plane/src/worker.ts'), read('packages/control-plane-api/src/platform-wire.ts')]), []);
  assert.deepEqual(bundleMissing(['export default { fetch() {} }']), SIGNER_MARKS.map((m) => m.what));
  // The verifiers' list names, a stale switch and `wire-signing` are not the marks.
  assert.equal(bundleMissing(['WIRE_ROUTER_KEYS WIRE_PLATFORM_KEYS WIRE_SIGN "wire-signing"']).length, 2);
});

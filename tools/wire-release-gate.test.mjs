import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { bundleMissing, environmentState, gateVerdict, scriptMissing, scriptName, signingKey, SIGNER_MARKS } from './wire-release-gate.mjs';

const read = (path) => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');

test('an environment may be signed-only while its control plane holds the setting, and is unknown when unread', () => {
  assert.equal(environmentState(new Set(['WIRE_PLATFORM_KEY'])), 'dual');
  assert.equal(environmentState(new Set(['WIRE_DOWN_CHANNEL'])), 'may-be-signed-only');
  assert.equal(environmentState(null), 'unknown');
  assert.equal(environmentState('absent'), 'dual');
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

test('every environment dual, it refuses a signer with no key or an unread one, and reads no build', () => {
  const dual = [{ name: 'prod', state: 'dual' }, { name: 'test', state: 'dual' }];
  assert.deepEqual(gateVerdict({ signer: 'router', environments: dual, sign: 'set' }), { held: [], refusals: [] });
  const off = gateVerdict({ signer: 'control-plane', environments: dual, sign: 'off' });
  assert.deepEqual(off.held, []);
  assert.equal(off.refusals.length, 1);
  assert.match(off.refusals[0], /WIRE_PLATFORM_KEY is not set: signing has no switch/);
  assert.match(gateVerdict({ signer: 'router', environments: dual, sign: 'unknown' }).refusals[0], /could not be read/);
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
  assert.match(off.refusals[0], /WIRE_ROUTER_KEY is not set/);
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
  // The verifiers' list names, a stale switch and `wire-signing` are not the marks.
  assert.equal(bundleMissing(['WIRE_ROUTER_KEYS WIRE_PLATFORM_KEYS WIRE_SIGN "wire-signing"']).length, 2);
});

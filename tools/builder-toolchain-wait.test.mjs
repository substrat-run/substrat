// node --test tools/builder-toolchain-wait.test.mjs
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { FEATURE, judge } from './builder-toolchain-wait.mjs';

const needed = { cli: '0.63.0', contracts: '0.215.0' };
const answer = (status, body, features = ['source-builds', FEATURE]) => judge({ status, features, body }, needed);

test('a release commit waits for the builder it ships, not the previous one (#3503)', () => {
  // The 2026-11-29 shape: the builder still runs the release before, on one package or both.
  assert.equal(answer(200, { cli: '0.62.4', contracts: '0.215.0' }).kind, 'wait');
  assert.match(answer(200, { cli: '0.63.0', contracts: '0.214.9' }).detail, /contracts 0\.214\.9; this commit carries contracts 0\.215\.0/);
  // Numeric, not lexical: 0.100.0 is ahead of 0.99.0.
  assert.equal(judge({ status: 200, features: [FEATURE], body: { cli: '0.100.0', contracts: '0.215.0' } }, { ...needed, cli: '0.99.0' }).kind, 'ready');
});

test('proceeds once the builder has caught up, or is a later release', () => {
  assert.equal(answer(200, needed).kind, 'ready');
  assert.equal(answer(200, { cli: '0.64.0', contracts: '1.0.0' }).kind, 'ready');
});

test('a plane that cannot answer proceeds; a builder that cannot say waits; a refused token fails', () => {
  // A control plane from before the route refuses a push token it (403): the transition, not a
  // builder that is behind, and not a bad credential.
  assert.equal(answer(403, null, ['source-builds']).kind, 'unsupported');
  assert.equal(answer(403, null).kind, 'fail');
  assert.equal(answer(401, null, ['source-builds']).kind, 'fail');
  assert.equal(answer(404, null).kind, 'wait');
  assert.equal(answer(502, null).kind, 'wait');
  assert.equal(answer(200, { cli: 'garbled', contracts: '0.215.0' }).kind, 'wait');
});

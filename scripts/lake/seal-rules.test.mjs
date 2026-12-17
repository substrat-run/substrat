// #3472: the rules a lake row's payload is judged by (`seal-rules.mjs`).
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { exitCodeOf, payloadShape } from './seal-rules.mjs';

test('a payload shape is read without its content, and a malformed sealed cell is clear', () => {
  assert.equal(payloadShape(JSON.stringify({ __sealed: { keyId: 'k1', ciphertext: 'zz' } })), 'sealed');
  assert.equal(payloadShape({ __sealed: { keyId: 'k', ciphertext: 'c' }, extra: 1 }), 'clear');
  assert.equal(payloadShape({ __sealed: { keyId: 'k', ciphertext: 'c', iv: 'x' } }), 'clear');
  assert.equal(payloadShape({ __sealed: { keyId: '', ciphertext: 'c' } }), 'clear');
  assert.equal(payloadShape({ __sealed: { keyId: 'k', ciphertext: '' } }), 'clear');
  assert.equal(payloadShape({ note: 'hello' }), 'clear');
  assert.equal(payloadShape(null), 'null');
});

test('an outcome is an exit code: 0 pass, 1 fail, 2 otherwise', () => {
  assert.deepEqual(['pass', 'fail', 'pending', 'inconclusive'].map(exitCodeOf), [0, 1, 2, 2]);
});

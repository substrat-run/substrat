import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const TOOL = fileURLToPath(new URL('./ci-parallel.mjs', import.meta.url));
const run = (input) => spawnSync(process.execPath, [TOOL, '--jobs', '2'], { input, encoding: 'utf8' });

test('a failure fails the run without stopping the other commands, and comments are not run', () => {
  const r = run(['# exit 7 would fail if a comment ran', 'echo first-ran', '', 'exit 3', 'echo last-ran'].join('\n'));
  assert.equal(r.status, 1);
  assert.match(r.stdout, /first-ran/);
  assert.match(r.stdout, /last-ran/);
  assert.match(r.stdout, /FAILED \(exit 3\)/);
  assert.match(r.stdout, /2\/3 passed/);
});

test('an empty command list is refused, not passed', () => {
  const r = run('# only a comment\n\n');
  assert.equal(r.status, 2);
});

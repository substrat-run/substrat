// tools/registry-login.mjs: the password is masked before anything else is written, reaches
// docker on stdin alone, and never appears in its output, whatever the input or docker do.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const script = new URL('./registry-login.mjs', import.meta.url).pathname;
const password = 'pw-0f9e8d7c6b5a';
const registry = 'registry.example.test';

// A docker that records its arguments and stdin, and on a failure says the password back on
// both streams, as the worst login output would.
const run = (input, { dockerExit = 0 } = {}) => {
  const dir = mkdtempSync(join(tmpdir(), 'registry-login-'));
  try {
    writeFileSync(join(dir, 'docker'), `#!/bin/sh
printf '%s\\n' "$@" > "${dir}/args"
cat > "${dir}/stdin"
if [ "${dockerExit}" != 0 ]; then cat "${dir}/stdin"; cat "${dir}/stdin" >&2; fi
exit ${dockerExit}
`);
    chmodSync(join(dir, 'docker'), 0o755);
    const r = spawnSync(process.execPath, [script, registry], {
      input,
      encoding: 'utf8',
      env: { ...process.env, PATH: `${dir}:${process.env.PATH}` },
    });
    const read = (f) => (existsSync(join(dir, f)) ? readFileSync(join(dir, f), 'utf8') : null);
    return { status: r.status, stdout: r.stdout, stderr: r.stderr, args: read('args'), stdin: read('stdin') };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
};

const mask = `\n::add-mask::${password}\n`;
// The password appears in no line but the mask, which the runner itself hides.
const leaks = (r) => (r.stdout.replace(mask, '') + r.stderr).includes(password);

test('signs in with the password on stdin alone, after masking it first', () => {
  const r = run(JSON.stringify({ username: 'v1', password }));
  assert.equal(r.status, 0);
  assert.ok(r.stdout.startsWith(mask));
  assert.equal(r.stdin, password);
  assert.deepEqual(r.args.trim().split('\n'), ['login', '--username', 'v1', '--password-stdin', registry]);
  assert.equal(leaks(r), false);
});

for (const [name, input] of [
  ['malformed JSON', `{"username":"v1","password":"${password}"`],
  ['text after the JSON', `${JSON.stringify({ username: 'v1', password })}\nWARNING ${password}`],
  ['a missing username', JSON.stringify({ password })],
  ['a missing password', JSON.stringify({ username: 'v1' })],
  ['a password over two lines', JSON.stringify({ username: 'v1', password: `${password}\nmore` })],
]) {
  test(`${name}: refused before docker runs, with nothing it read written`, () => {
    const r = run(input);
    assert.equal(r.status, 1);
    assert.equal(r.args, null);
    assert.equal(r.stdout, '');
    assert.equal(r.stderr.includes(password), false);
    assert.match(r.stderr, /^registry-login: /);
  });
}

test('a password holding % is masked as itself, the runner decoding %25 back to %', () => {
  const pct = 'pw%25-%0A-x';
  const r = run(JSON.stringify({ username: 'v1', password: pct }));
  assert.equal(r.status, 0);
  assert.ok(r.stdout.startsWith('\n::add-mask::pw%2525-%250A-x\n'));
  assert.equal(r.stdin, pct);
});

test('a failed login: a fixed line, and none of docker\'s output', () => {
  const r = run(JSON.stringify({ username: 'v1', password }), { dockerExit: 1 });
  assert.equal(r.status, 1);
  assert.ok(r.stdout.startsWith(mask));
  assert.equal(leaks(r), false);
  assert.match(r.stderr, /docker login to registry\.example\.test failed \(exit 1\)/);
});

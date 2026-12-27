import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync, existsSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { assertHome, childEnv, isOurs, MARKER, positive, writeMarker } from './safety.mjs';
// The node-binds cases run in this file's process: the root test:local-env line names two files, and a change to the root
// package.json deploys two apps, so the line stays as it is and this file carries the third.
import './node-binds.test.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const CLI = join(here, 'local-env.mjs');
const base = realpathSync(mkdtempSync(join(tmpdir(), 'local-env-test-')));
const repo = join(base, 'repo');
const user = join(base, 'user');
mkdirSync(repo, { recursive: true });
mkdirSync(user, { recursive: true });
const fresh = (name) => join(base, name);
const where = { repo, user };
process.on('exit', () => rmSync(base, { recursive: true, force: true }));

// Every command-line case below names a folder made inside this test's own temporary directory.

test('a data folder must be absolute, and an empty value is no folder', () => {
  for (const bad of ['', '   ', 'relative/dir', '.', undefined]) assert.throws(() => assertHome(bad, where), /absolute/);
});

test('never /, the user home, the repository, a parent of either, or a place inside the repository', () => {
  for (const bad of ['/', user, repo, base, dirname(base), join(repo, 'data')]) assert.throws(() => assertHome(bad, where), /refusing/, bad);
});

test("a folder this tool did not make is refused, whether it is empty (for reset) or holds a stranger's files", () => {
  const decoy = fresh('decoy');
  mkdirSync(decoy);
  writeFileSync(join(decoy, 'precious.txt'), 'x');
  assert.throws(() => assertHome(decoy, { ...where, mayCreate: true }), /did not make it/);
  const empty = fresh('empty');
  mkdirSync(empty);
  assert.throws(() => assertHome(empty, where), /did not make it/);
  assert.equal(assertHome(empty, { ...where, mayCreate: true }), empty); // `start` may take an empty one
});

test('an absent folder and one holding the marker are accepted; a symlink is not', () => {
  assert.equal(assertHome(fresh('absent'), where), fresh('absent'));
  const made = fresh('made');
  mkdirSync(made);
  writeMarker(made);
  assert.equal(assertHome(made, where), made);
  const link = fresh('link');
  symlinkSync(made, link);
  assert.throws(() => assertHome(link, where), /symbolic link/);
  const stranger = fresh('stranger');
  mkdirSync(stranger);
  writeFileSync(join(stranger, MARKER), 'something else');
  assert.throws(() => assertHome(stranger, where), /did not make it/);
});

test('reset leaves a decoy folder and its files alone, and exits non-zero', () => {
  const decoy = fresh('decoy2');
  mkdirSync(decoy);
  writeFileSync(join(decoy, 'precious.txt'), 'x');
  const r = spawnSync(process.execPath, [CLI, 'reset'], { encoding: 'utf8', env: { ...process.env, LOCAL_ENV_DIR: decoy } });
  assert.notEqual(r.status, 0);
  assert.match(r.stderr, /did not make it/);
  assert.ok(existsSync(join(decoy, 'precious.txt')));
});

test('reset removes a folder it made', () => {
  const made = fresh('made2');
  mkdirSync(made);
  writeMarker(made);
  const r = spawnSync(process.execPath, [CLI, 'reset'], { encoding: 'utf8', env: { ...process.env, LOCAL_ENV_DIR: made } });
  assert.equal(r.status, 0, r.stderr);
  assert.ok(!existsSync(made));
});

test('stop and node kill never signal a process that only reuses a recorded pid', async () => {
  const bystander = spawn('sleep', ['600'], { stdio: 'ignore' });
  try {
    const home = fresh('stale');
    mkdirSync(home);
    writeMarker(home);
    writeFileSync(
      join(home, 'state.json'),
      JSON.stringify({ keeper: bystander.pid, nodes: { a: { pid: bystander.pid }, b: { pid: bystander.pid } }, s3: { pid: bystander.pid } }),
    );
    const env = { ...process.env, LOCAL_ENV_DIR: home };
    assert.equal(spawnSync(process.execPath, [CLI, 'stop'], { encoding: 'utf8', env }).status, 0);
    for (const verb of ['stop', 'kill']) spawnSync(process.execPath, [CLI, 'node', 'a', verb], { encoding: 'utf8', env });
    await new Promise((r) => setTimeout(r, 300));
    assert.equal(bystander.exitCode, null, 'the bystander is still running');
    assert.equal(bystander.signalCode, null);
    assert.equal(isOurs(bystander.pid, 'workerd'), false);
    assert.equal(isOurs(bystander.pid, 'sleep'), true);
  } finally {
    bystander.kill('SIGKILL');
  }
});

test('ceilings must be positive numbers, and a child gets no credentials from the shell', () => {
  assert.equal(positive('X', 5, {}), 5);
  assert.equal(positive('X', 5, { X: '7' }), 7);
  for (const bad of ['abc', '0', '-1', 'NaN']) assert.throws(() => positive('X', 5, { X: bad }), /positive number/);
  const env = childEnv({ A: '1' }, { PATH: '/bin', AWS_SESSION_TOKEN: 't', AWS_PROFILE: 'p', HOME: '/h' });
  assert.deepEqual(env, { PATH: '/bin', HOME: '/h', A: '1' });
});

test('a pid is ours only if its command names this very folder, not a longer one that starts the same', async () => {
  const { holds } = await import('./safety.mjs');
  assert.equal(holds('node x.mjs keeper /tmp/env', 'keeper /tmp/env'), true);
  assert.equal(holds('node x.mjs keeper /tmp/env2', 'keeper /tmp/env'), false);
  assert.equal(holds('workerd serve -d do-storage=/tmp/env/nodes/a -s http=1', 'do-storage=/tmp/env/nodes/a'), true);
  assert.equal(holds('workerd serve -d do-storage=/tmp/env/nodes/ab -s http=1', 'do-storage=/tmp/env/nodes/a'), false);
});

test('an alias of the repository or the home is the repository or the home', () => {
  const alias = fresh('alias');
  symlinkSync(repo, alias);
  assert.throws(() => assertHome(join(alias, 'data'), where), /refusing/);
});

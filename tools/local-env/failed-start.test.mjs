/**
 * A start that fails after it has spawned things takes them down again. Needs the pinned workerd, the
 * built CLI and the pinned MinIO; without them it skips (CI has none of them). The failure is a port
 * the second node's public router needs, held by this test, so the keeper throws after both workerd
 * nodes and the bucket store are up.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, realpathSync, rmSync } from 'node:fs';
import { createServer } from 'node:net';
import { homedir, tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
const minio = join(homedir(), '.substrat-local', 'bin', 'minio');
const ready = existsSync(join(root, 'packages', 'cli', 'dist', 'serve.js')) && existsSync(minio) && existsSync(join(root, 'demos', 'todo', 'node_modules', '.bin', 'tsx'));

test('a failed start leaves no workerd, no store and no keeper behind', { skip: !ready && 'needs the built workspace and the pinned MinIO', timeout: 240_000 }, async () => {
  const home = join(realpathSync(mkdtempSync(join(tmpdir(), 'local-env-fail-'))), 'data');
  const run = (...args) => spawnSync(process.execPath, [join(root, 'tools', 'local-env', 'local-env.mjs'), ...args], {
    encoding: 'utf8',
    timeout: 200_000,
    env: { ...process.env, LOCAL_ENV_DIR: home, LOCAL_ENV_PORT_B: '18942', LOCAL_ENV_PORT_A: '18941', LOCAL_ENV_INNER_A: '18943', LOCAL_ENV_INNER_B: '18944',
      LOCAL_ENV_CLUSTER_A: '18945', LOCAL_ENV_CLUSTER_B: '18946', LOCAL_ENV_S3_PORT: '18947', LOCAL_ENV_ISSUER_PORT: '18940' },
  });
  const blocker = createServer();
  await new Promise((r) => blocker.listen(18942, '127.0.0.1', r));
  try {
    const r = run('start', '--cluster');
    assert.notEqual(r.status, 0, 'the start failed');
    // ... because of the held port, after both nodes and the store were up: not for an earlier reason.
    assert.match(readFileSync(join(home, 'keeper.log'), 'utf8'), /node b started[\s\S]*(EADDRINUSE|already in use)/);
    await new Promise((res) => setTimeout(res, 1500));
    const left = spawnSync('ps', ['-axo', 'pid=,command='], { encoding: 'utf8' }).stdout.split('\n').filter((l) => l.includes(home));
    assert.deepEqual(left, [], `still running:\n${left.join('\n')}`);
  } finally {
    blocker.close();
    run('reset'); // takes down anything left, then removes the folder this test made
    rmSync(dirname(home), { recursive: true, force: true });
  }
});

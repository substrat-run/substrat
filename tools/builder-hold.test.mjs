// tools/builder-hold.mjs: the builder's deploy is held only while the variable names this exact version,
// and tools/builder-toolchain-wait.mjs stops at once under the same hold.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { heldFor, releaseVersion } from './builder-hold.mjs';

const root = fileURLToPath(new URL('..', import.meta.url));

test('held only for the exact version, spaces aside', () => {
  for (const [variable, held] of [
    ['0.302.0', true],
    [' 0.302.0 \n', true],
    [undefined, false],
    ['', false],
    ['   ', false],
    ['0.301.0', false],
    ['0.302.00', false],
    ['v0.302.0', false],
  ]) {
    assert.equal(heldFor(variable, '0.302.0'), held, JSON.stringify(variable));
  }
});

const run = (script, variable, extra = {}) => {
  const dir = mkdtempSync(join(tmpdir(), 'builder-hold-'));
  try {
    const output = join(dir, 'output');
    const summary = join(dir, 'summary');
    writeFileSync(output, '');
    writeFileSync(summary, '');
    const env = { ...process.env, GITHUB_OUTPUT: output, GITHUB_STEP_SUMMARY: summary, ...extra };
    delete env.BUILDER_DEPLOY_HELD_FOR;
    if (variable !== undefined) env.BUILDER_DEPLOY_HELD_FOR = variable;
    // A bound, so a wait that ignores the hold fails here instead of waiting out its attempts.
    const r = spawnSync(process.execPath, [join(root, 'tools', script)], { cwd: root, env, encoding: 'utf8', timeout: 10_000 });
    return { ...r, output: readFileSync(output, 'utf8'), summary: readFileSync(summary, 'utf8') };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
};

test('a held run skips the builder and says so in a warning and the summary', () => {
  const version = releaseVersion(root);
  const r = run('builder-hold.mjs', version);
  assert.equal(r.status, 0);
  assert.equal(r.output, 'held=true\n');
  const line = `the builder stays at its earlier version; held for ${version}; clear BUILDER_DEPLOY_HELD_FOR and re-run to deploy it, and clear it once the release has gone out`;
  assert.match(r.stdout, new RegExp(`^::warning::${line.replace(/[.;]/g, '\\$&')}`));
  assert.equal(r.summary, `${line}\n`);
});

test('a hold for another version deploys the builder as always', () => {
  const r = run('builder-hold.mjs', '0.0.1');
  assert.equal(r.status, 0);
  assert.equal(r.output, 'held=false\n');
  assert.equal(r.summary, '');
});

test('the toolchain wait stops at once under a hold, without asking the control plane', () => {
  const r = run('builder-toolchain-wait.mjs', releaseVersion(root), {
    SUBSTRAT_SERVICE_TOKEN: 'unused',
    SUBSTRAT_CP_URL: 'http://127.0.0.1:9',
  });
  assert.equal(r.status, 1);
  assert.match(r.stderr, /::error::the builder stays at its earlier version; held for /);
  assert.doesNotMatch(r.stdout, /attempt/);
});

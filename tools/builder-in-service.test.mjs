// tools/builder-in-service.mjs: which run deployed the builder in service, and the paths it compares.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { INTERFACE, MARKER, deployedIn } from './builder-in-service.mjs';

const job = (steps) => [{ name: 'deploy-test', head_sha: 'abc123', steps }];

test('a run whose builder deploy went out names its commit', () => {
  assert.equal(deployedIn(job([{ name: 'Deploy builder studio', conclusion: 'success' }, { name: MARKER, conclusion: 'success' }]), 'deploy-test'), 'abc123');
});

test('a run that went on without the builder did not deploy it, though its deploy step passed', () => {
  assert.equal(deployedIn(job([{ name: 'Deploy builder studio', conclusion: 'success' }, { name: MARKER, conclusion: 'skipped' }]), 'deploy-test'), null);
});

test('a run from before the marker is read from its builder deploy step', () => {
  const step = (conclusion) => [{ name: 'Run pnpm build', conclusion: 'success' }, { name: 'Run bash tools/deploy-try-twice.sh 480 pnpm --filter @substrat-run/builder cf:deploy:test', conclusion }];
  assert.equal(deployedIn(job(step('success')), 'deploy-test'), 'abc123');
  assert.equal(deployedIn(job(step('failure')), 'deploy-test'), null);
});

test('a run without the job, or one that skipped it, decides nothing', () => {
  assert.equal(deployedIn(job([]), 'release'), undefined);
  assert.equal(deployedIn(job([]), 'deploy-test'), undefined);
});

test('every path compared exists, so a rename cannot drop one from the comparison', () => {
  const root = fileURLToPath(new URL('..', import.meta.url));
  assert.deepEqual(INTERFACE.filter((p) => !existsSync(root + p)), []);
});

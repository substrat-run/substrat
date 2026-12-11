// node --test: what tools/turbo-run.mjs hands to `turbo run`, and the client file it reads.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { clientEnvFile, parseEnvFile, turboArgs } from './turbo-run.mjs';

test('no scratch projects: no exclusion, since turbo refuses a filter naming a missing directory', () => {
  const root = mkdtempSync(join(tmpdir(), 'turbo-run-'));
  assert.deepEqual(turboArgs('build', ['--filter=x...'], root), ['run', 'build', '--filter=x...']);
  mkdirSync(join(root, '.builder', 'projects'), { recursive: true });
  assert.deepEqual(turboArgs('build', [], root), ['run', 'build']);
});

test('a scratch project present: both of its member globs are excluded', () => {
  const root = mkdtempSync(join(tmpdir(), 'turbo-run-'));
  mkdirSync(join(root, '.builder', 'projects', 'crm'), { recursive: true });
  assert.deepEqual(turboArgs('typecheck', ['--dry-run'], root), [
    'run', 'typecheck', '--filter=!./.builder/projects/*', '--filter=!./.builder/projects/*/app', '--dry-run',
  ]);
});

test('the client file is read as KEY=value lines, comments skipped', () => {
  assert.deepEqual(parseEnvFile('# c\nTURBO_API=https://x.test\n\n TURBO_CACHE = local:rw,remote:r \nnot a line\n'), {
    TURBO_API: 'https://x.test',
    TURBO_CACHE: 'local:rw,remote:r',
  });
  assert.equal(clientEnvFile({ XDG_CONFIG_HOME: '/cfg' }), join('/cfg', 'substrat', 'turbo.env'));
  assert.equal(clientEnvFile({ HOME: '/home/a' }), join('/home/a', '.config', 'substrat', 'turbo.env'));
});

import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, expect, it } from 'vitest';
// @ts-expect-error plain node with no types: the image runs it before install.
import { installInputs } from '../src/install-inputs.mjs';

const root = mkdtempSync(join(tmpdir(), 'install-inputs-'));
afterAll(() => rmSync(root, { recursive: true, force: true }));

it('copies what pnpm install reads: the lockfile, the workspace file, every manifest and the bins checked in as files', () => {
  const files: Record<string, string> = {
    'package.json': '{"name":"root","private":true}',
    'pnpm-lock.yaml': 'lockfileVersion: 9\n',
    'pnpm-workspace.yaml': 'packages:\n  - "packages/*"\n',
    // A bin that is a checked-in file is linked by pnpm only if it exists when pnpm runs.
    'packages/lint/package.json': '{"name":"lint","bin":{"lint":"./bin/lint.mjs"}}',
    'packages/lint/bin/lint.mjs': '#!/usr/bin/env node\n',
    'packages/lint/src/index.ts': 'export {};\n',
    // A bin under build output does not exist before the build, in the image as before.
    'packages/cli/package.json': '{"name":"cli","bin":"dist/cli.js"}',
    'packages/cli/src/cli.ts': 'export {};\n',
    'packages/lint/node_modules/dep/package.json': '{"name":"dep"}',
  };
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(join(root, path, '..'), { recursive: true });
    writeFileSync(join(root, path), text);
  }
  expect(installInputs(root)).toEqual([
    'package.json',
    'packages/cli/package.json',
    'packages/lint/bin/lint.mjs',
    'packages/lint/package.json',
    'pnpm-lock.yaml',
    'pnpm-workspace.yaml',
  ]);
});

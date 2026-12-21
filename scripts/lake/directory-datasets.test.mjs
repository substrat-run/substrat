import assert from 'node:assert/strict';
import { existsSync, readdirSync, statSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { directoryLakeDatasetNames } from './directory-datasets.mjs';

const KERNEL = join(dirname(fileURLToPath(import.meta.url)), '../../packages/kernel');
const DIST = join(KERNEL, 'dist/index.js');

/** The built kernel, refused when absent or older than its source: a stale build compares against old names. */
function builtKernel() {
  const build = 'build it first: pnpm --filter @substrat-run/kernel build';
  if (!existsSync(DIST)) assert.fail(`packages/kernel/dist is missing; ${build}`);
  const src = join(KERNEL, 'src');
  const newest = Math.max(...readdirSync(src).map((f) => statSync(join(src, f)).mtimeMs));
  if (statSync(DIST).mtimeMs < newest) assert.fail(`packages/kernel/dist is older than its source; ${build}`);
  return import(pathToFileURL(DIST).href);
}

test('the backfill walks exactly the data sets the kernel declares', async () => {
  const { DIRECTORY_LAKE_DATASET_NAMES } = await builtKernel();
  assert.deepEqual(directoryLakeDatasetNames(), [...DIRECTORY_LAKE_DATASET_NAMES]);
});

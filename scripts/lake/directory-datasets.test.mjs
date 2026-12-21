import assert from 'node:assert/strict';
import { test } from 'node:test';
import { DIRECTORY_LAKE_DATASET_NAMES } from '../../packages/kernel/dist/index.js';
import { directoryLakeDatasetNames } from './directory-datasets.mjs';

test('the backfill walks exactly the data sets the kernel declares', () => {
  assert.deepEqual(directoryLakeDatasetNames(), [...DIRECTORY_LAKE_DATASET_NAMES]);
});

/**
 * The directory lake's data set names, read from the kernel's own declaration
 * (`DIRECTORY_LAKE_DATASETS` in packages/kernel/src/directory-lake.ts), so a script that walks
 * them needs no build and cannot fall behind a data set the kernel adds. A copied list once left
 * three data sets out of the backfill, and the prune that waits on their walk could never run.
 * `directory-datasets.test.mjs` holds this reading to the built kernel's `DIRECTORY_LAKE_DATASET_NAMES`.
 */
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const SOURCE = join(dirname(fileURLToPath(import.meta.url)), '../../packages/kernel/src/directory-lake.ts');

export function directoryLakeDatasetNames(source = readFileSync(SOURCE, 'utf8')) {
  const start = source.indexOf('export const DIRECTORY_LAKE_DATASETS = {');
  const end = start < 0 ? -1 : source.indexOf('\n} as const', start);
  if (start < 0 || end < 0) throw new Error(`DIRECTORY_LAKE_DATASETS not found in ${SOURCE}`);
  const names = [...source.slice(start, end).matchAll(/^ {2}([a-z_]+): \{/gm)].map((m) => m[1]);
  if (names.length === 0) throw new Error(`no data set read from DIRECTORY_LAKE_DATASETS in ${SOURCE}`);
  return names;
}

/**
 * The checked-in DAI fixtures as a bucket, for the suites that read them (#3712).
 *
 * `test/fixtures/dai` is laid out as the producer writes one:
 * `<tenantId>/logs/<yyyy>/<mm>/<dd>/<hh>/<batch>.ndjson`.
 */
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { ObjectSource } from '../src/measurement-source.js';

const FIXTURES = fileURLToPath(new URL('./fixtures/dai', import.meta.url));

function filesUnder(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    return statSync(path).isDirectory() ? filesUnder(path) : [path];
  });
}

/** Every fixture file, by its key in the bucket. */
export const fixtureObjects = (): Map<string, Uint8Array> =>
  new Map(filesUnder(FIXTURES).map((p) => [relative(FIXTURES, p), new Uint8Array(readFileSync(p))]));

/**
 * A bucket over a map of key → bytes, listing in key order `pageSize` at a time as R2 does,
 * and counting the objects it was asked for. The map is live: a key added later is listed.
 */
export function bucket(objects: Map<string, Uint8Array>, pageSize = 2) {
  const fetched: string[] = [];
  const source: ObjectSource = {
    async list({ prefix, cursor, limit }) {
      const keys = [...objects.keys()].filter((k) => k.startsWith(prefix)).sort();
      const start = cursor ? Number(cursor) : 0;
      const end = start + Math.min(pageSize, limit ?? pageSize);
      return {
        objects: keys.slice(start, end).map((key) => ({ key, size: objects.get(key)!.byteLength })),
        truncated: end < keys.length,
        cursor: end < keys.length ? String(end) : undefined,
      };
    },
    async get(key) {
      fetched.push(key);
      const bytes = objects.get(key);
      return bytes ? { arrayBuffer: async () => bytes.slice().buffer } : null;
    },
  };
  return { source, fetched, objects };
}

export const fixtureBucket = (pageSize?: number) => bucket(fixtureObjects(), pageSize);

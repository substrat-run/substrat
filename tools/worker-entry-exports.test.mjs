import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { entryExports, offendingExports } from './worker-entry-exports.mjs';

/** The offences of a worker made of `files`, entered at `worker.js`. */
async function offences(files) {
  const dir = mkdtempSync(join(tmpdir(), 'worker-entry-exports-'));
  try {
    for (const [name, source] of Object.entries(files)) writeFileSync(join(dir, name), source);
    return offendingExports(await entryExports(join(dir, 'worker.js'))).sort(([a], [b]) => a.localeCompare(b));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

test('a value exported from the entry is named, however it got there', async () => {
  const found = await offences({
    'worker.js': `
      export const WINDOW_MS = 2_000;
      export const PARTS = ['intents'];
      export { REFUSAL } from './constants.js';
      export * from './more.js';
      export default { fetch: () => new Response('ok') };
    `,
    'constants.js': `export const REFUSAL = 'no';`,
    'more.js': `export const PROVIDERS = Object.keys({ a: 1 }); export const OPTIONS = { a: 1 };`,
  });
  assert.deepEqual(found, [
    ['OPTIONS', 'object'],
    ['PARTS', 'array'],
    ['PROVIDERS', 'array'],
    ['REFUSAL', 'string'],
    ['WINDOW_MS', 'number'],
  ]);
});

test('classes, functions and a default handler pass, with the values imported rather than exported', async () => {
  const found = await offences({
    'worker.js': `
      import { DurableObject } from 'cloudflare:workers';
      import { WINDOW_MS } from './constants.js';
      export class Timer extends DurableObject { window() { return WINDOW_MS; } }
      export const helper = () => WINDOW_MS;
      export default { fetch: () => new Response('ok') };
    `,
    'constants.js': `export const WINDOW_MS = 2_000;`,
  });
  assert.deepEqual(found, []);
});

test('an entry workerd cannot load is a refusal that says why, not a pass', async () => {
  await assert.rejects(offences({ 'worker.js': `throw new Error('boom at startup'); export default {};` }), /boom at startup/);
});

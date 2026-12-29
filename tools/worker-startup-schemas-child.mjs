/**
 * The process `tools/worker-startup.mjs` starts to count the zod schemas a bundle's module scope
 * leaves alive: `packages/cli`'s startup-heap child (same stubs for `cloudflare:*`), then a heap
 * snapshot, counting the objects that carry zod's own `_zod` property. The count goes to descriptor 3.
 * Printed by the lint, never judged: it is the number a startup budget moves with.
 */
import { writeSync } from 'node:fs';
import { register } from 'node:module';
import { pathToFileURL, fileURLToPath } from 'node:url';
import { getHeapSnapshot } from 'node:v8';

register(pathToFileURL(fileURLToPath(new URL('../packages/cli/dist/startup-heap-hooks.js', import.meta.url))).href);
const gc = globalThis.gc;
const exit = process.exit.bind(process);
const fromChunks = (stream) => new Promise((resolve, reject) => {
  const parts = [];
  stream.on('data', (c) => parts.push(c));
  stream.on('end', () => resolve(Buffer.concat(parts).toString('utf8')));
  stream.on('error', reject);
});
await import(pathToFileURL(process.argv[2]).href);
gc();
const snap = JSON.parse(await fromChunks(getHeapSnapshot()));
const nodeFields = snap.snapshot.meta.node_fields;
const edgeFields = snap.snapshot.meta.edge_fields;
const edgeTypes = snap.snapshot.meta.edge_types[0];
const countAt = nodeFields.indexOf('edge_count');
const typeAt = nodeFields.indexOf('type');
const objectType = snap.snapshot.meta.node_types[0].indexOf('object');
const edgeTypeAt = edgeFields.indexOf('type');
const edgeNameAt = edgeFields.indexOf('name_or_index');
const property = edgeTypes.indexOf('property');
// Every schema instance carries its internals as an own property named `_zod`, whatever its class is
// called after minifying; no other object in a bundle does.
let count = 0;
let edge = 0;
for (let i = 0; i < snap.nodes.length; i += nodeFields.length) {
  const n = snap.nodes[i + countAt];
  if (snap.nodes[i + typeAt] === objectType) {
    for (let e = 0; e < n; e++) {
      const at = (edge + e) * edgeFields.length;
      if (snap.edges[at + edgeTypeAt] === property && snap.strings[snap.edges[at + edgeNameAt]] === '_zod') { count++; break; }
    }
  }
  edge += n;
}
writeSync(3, String(count));
exit(0);

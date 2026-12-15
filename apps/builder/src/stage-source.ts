/** Trusted file materializer, invoked before any submitted code is executed. */
import { readFileSync } from 'node:fs';
import { sourceSnapshot } from '@substrat-run/contracts';
import { stageTree } from './stage-tree.js';

try {
  // A snapshot streamed in for an accepted build is judged by the contract here first (kept-source.ts).
  const snapshot = sourceSnapshot.safeParse(JSON.parse(readFileSync(process.argv[3]!, 'utf8')));
  if (!snapshot.success) {
    throw new Error(`the submitted source is not one the platform builds: ${[...new Set(snapshot.error.issues.map((i) => `${i.path.join('.') || 'snapshot'}: ${i.message}`))].slice(0, 5).join('; ')}`);
  }
  stageTree(process.argv[2]!, snapshot.data);
} catch (error) {
  // The sentence alone, so the build's failure reads as it, not as a stack.
  console.error(error instanceof Error ? error.message : String(error));
  process.exit(1);
}

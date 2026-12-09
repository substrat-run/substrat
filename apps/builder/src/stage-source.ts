/** Trusted file materializer, invoked before any submitted code is executed. */
import { readFileSync } from 'node:fs';
import { sourceSnapshot } from '@substrat-run/contracts';
import { stageTree } from './stage-tree.js';

const snapshot = sourceSnapshot.parse(JSON.parse(readFileSync(process.argv[3]!, 'utf8')));
try {
  stageTree(process.argv[2]!, snapshot);
} catch (error) {
  // The sentence alone, so the build's failure reads as it, not as a stack.
  console.error(error instanceof Error ? error.message : String(error));
  process.exit(1);
}

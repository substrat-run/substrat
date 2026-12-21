/**
 * The process `measureStartupHeapMB` starts: imports the bundle named in argv and writes the heap its
 * module scope left allocated, in MB, to descriptor 3. Everything it needs afterwards is taken BEFORE
 * the import: a bundle built with `nodejs_compat` installs its own `process` on the global.
 */
import { writeSync } from 'node:fs';
import { register } from 'node:module';
import { pathToFileURL } from 'node:url';

register('./startup-heap-hooks.js', import.meta.url);
const gc = globalThis.gc!;
const memory = process.memoryUsage.bind(process);
const exit = process.exit.bind(process);
gc();
const before = memory().heapUsed;
await import(pathToFileURL(process.argv[2]!).href);
gc();
writeSync(3, String((memory().heapUsed - before) / 1_048_576));
// The bundle may have left a timer running.
exit(0);

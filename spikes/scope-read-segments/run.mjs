/**
 * Segments (Track C): a read waiting outside the scope's queue, on local workerd through miniflare.
 * Every check runs inside workerd (src/scope.mjs's default fetch); this prints the JSON and exits
 * non-zero on a failed check. Re-run from this directory after `npm install`.
 *
 *   node run.mjs                 every check
 *   node run.mjs <check-name>    one check
 */
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Miniflare } from 'miniflare';

const root = dirname(fileURLToPath(import.meta.url));
const mf = new Miniflare({
  modules: true,
  scriptPath: join(root, 'src', 'scope.mjs'),
  compatibilityDate: '2026-06-01',
  durableObjects: {
    SCOPE: { className: 'ScopeDO', useSQLite: true },
    REMOTE: { className: 'RemoteDO', useSQLite: true },
  },
});

try {
  const only = process.argv[2];
  const res = await mf.dispatchFetch(`http://spike/run${only ? `?check=${only}` : ''}`);
  const results = await res.json();
  console.log(JSON.stringify(results, null, 2));
  const failed = Object.entries(results).filter(([, r]) => !r.pass).map(([n]) => n);
  console.log(failed.length ? `FAILED: ${failed.join(', ')}` : `all ${Object.keys(results).length} checks passed`);
  process.exitCode = failed.length ? 1 : 0;
} finally {
  await mf.dispose();
}

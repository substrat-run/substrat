// Bundles the bridge (run by workerd on the region nodes) and the throwaway trial backend.
// Deterministic: no timestamps, no minification, so a node's copy can be compared by digest.
import { build } from 'esbuild';

const common = { bundle: true, format: 'esm', target: 'es2023', platform: 'neutral', legalComments: 'none', logLevel: 'warning' };
await build({ ...common, entryPoints: ['src/bridge.ts'], outfile: 'dist/bridge.js' });
await build({ ...common, entryPoints: ['trial-backend/src/index.ts'], outfile: 'dist/trial-backend.js', external: ['cloudflare:workers'] });

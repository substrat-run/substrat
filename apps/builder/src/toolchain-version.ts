/**
 * The package versions this builder builds with (#3503). A source build runs the CLI and the
 * contracts bundled into this deploy — `build-runner.ts` imports `buildRelease` from the CLI —
 * so the compatibility date, the platform entry and the push gates a build applies are these
 * versions' decisions, not the pushed commit's. The worker and the build container come from
 * the same `wrangler deploy` of the same checkout, so the worker's copy is the one to report.
 */
import cli from '@substrat-run/cli/package.json' with { type: 'json' };
// Contracts' exports list only zero-import subpaths the platform entry bundles (kernel's
// subpaths.test.ts holds that), so its package.json is read from the workspace instead.
import contracts from '../../../packages/contracts/package.json' with { type: 'json' };
import type { SourceBuilderToolchain } from '@substrat-run/contracts';

export const BUILDER_TOOLCHAIN: SourceBuilderToolchain = { cli: cli.version, contracts: contracts.version };

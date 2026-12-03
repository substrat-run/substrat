/**
 * D-85 (#3752): the jobs a vertical places in a container, bundled into the release.
 *
 * A package declares where a job's passes run beside the job itself:
 *
 * ```json
 * "substrat": {
 *   "jobs": {
 *     "encode-episode": {
 *       "placement": "container",
 *       "runtime": "node24-ffmpeg",
 *       "instance": "standard-1",
 *       "passDeadline": "PT1H",
 *       "entry": "jobs/encode-episode.ts"
 *     }
 *   }
 * }
 * ```
 *
 * The job is still the module's (`jobs` on its registration, started with `ctx.jobs.start`); this only
 * says that its passes run in the named runtime, from `entry`, whose default export is
 * `containerPass(handler)` from `@substrat-run/kernel/container-pass`. `substrat push` bundles each
 * entry for Node 24 into one module, `substrat-passes.js`, which the platform's entry imports and its
 * pass box serves to the container at start. No image carries the app's code, so a release is a
 * script upload as it always was.
 */
import { existsSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { build } from 'esbuild';
import { PLATFORM_PASS_JOBS_KEY, PLATFORM_PASSES_MODULE, containerPlacementOf, type ContainerPlacement } from '@substrat-run/contracts';

/** One pass bundle's ceiling. Every byte travels in the script upload, whose own limit is the hard one. */
export const CONTAINER_PASS_BUNDLE_MAX_BYTES = 5 * 1024 * 1024;

export interface ContainerPassJob {
  readonly placement: ContainerPlacement;
  readonly entry: string;
}

/** The container-placed jobs `package.json` declares; empty when it declares none. Throws on a bad declaration. */
export function declaredContainerJobs(dir: string): Record<string, ContainerPassJob> {
  const pkg = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8')) as { substrat?: { jobs?: unknown } };
  const jobs = pkg.substrat?.jobs;
  if (jobs === undefined) return {};
  if (typeof jobs !== 'object' || jobs === null || Array.isArray(jobs)) throw new Error('substrat.jobs is an object of job name to placement');
  const out: Record<string, ContainerPassJob> = {};
  for (const [job, raw] of Object.entries(jobs as Record<string, unknown>)) {
    const placement = containerPlacementOf(job, raw);
    const entry = (raw as { entry?: unknown }).entry;
    if (typeof entry !== 'string' || !entry) throw new Error(`job '${job}': entry names the module whose default export is containerPass(...)`);
    if (!existsSync(resolve(dir, entry))) throw new Error(`job '${job}': its entry ${entry} does not exist`);
    out[job] = { placement, entry };
  }
  return out;
}

/** Bundle one pass's entry for the container: Node 24, ESM, everything it imports inlined. */
async function bundlePass(dir: string, job: string, entry: string): Promise<string> {
  const result = await build({
    entryPoints: [resolve(dir, entry)],
    absWorkingDir: resolve(dir),
    bundle: true,
    platform: 'node',
    format: 'esm',
    target: 'node24',
    write: false,
    legalComments: 'none',
    logLevel: 'silent',
    // A CommonJS dependency's `require` needs one in an ES module.
    banner: { js: "import { createRequire as __substratRequire } from 'node:module'; const require = __substratRequire(import.meta.url);" },
  });
  const text = result.outputFiles[0]!.text;
  if (text.length > CONTAINER_PASS_BUNDLE_MAX_BYTES) {
    throw new Error(
      `job '${job}': its pass bundles to ${(text.length / 1_048_576).toFixed(1)} MB, past the ${CONTAINER_PASS_BUNDLE_MAX_BYTES / 1_048_576} MB ` +
        `a pass may carry. A large tool belongs in the runtime image, not the bundle`,
    );
  }
  return text;
}

/**
 * The `substrat-passes.js` module a release carries, or null when the package places no job in a
 * container. It publishes `{ [job]: { placement, source } }` under `PLATFORM_PASS_JOBS_KEY`; the
 * platform's pass box reads it there.
 */
export async function containerPassesModule(dir: string): Promise<{ name: string; content: Buffer<ArrayBuffer>; jobs: string[] } | null> {
  const jobs = declaredContainerJobs(dir);
  const names = Object.keys(jobs).sort();
  if (names.length === 0) return null;
  const published: Record<string, { placement: ContainerPlacement; source: string }> = {};
  for (const job of names) published[job] = { placement: jobs[job]!.placement, source: await bundlePass(dir, job, jobs[job]!.entry) };
  const text =
    `// substrat push: the jobs this release places in a container (D-85), each with its bundled pass.\n` +
    `globalThis[Symbol.for(${JSON.stringify(PLATFORM_PASS_JOBS_KEY)})] = ${JSON.stringify(published)};\n`;
  return { name: PLATFORM_PASSES_MODULE, content: Buffer.from(text, 'utf8'), jobs: names };
}

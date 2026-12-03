import { afterEach, describe, expect, it } from 'vitest';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { PLATFORM_PASS_JOBS_KEY, PLATFORM_PASSES_MODULE } from '@substrat-run/contracts';
import { CONTAINER_PASS_BUNDLE_MAX_BYTES, containerPassesModule, declaredContainerJobs } from '../src/container-passes.js';
import { built, vertical } from './push-harness.js';

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

/**
 * The pass entries a fixture's jobs name: one that fits, one past the cap, one that does not bundle.
 * The 5 MB the large one carries is written only for a fixture whose job names it.
 */
function writeJobs(dir: string, jobs: unknown): void {
  mkdirSync(join(dir, 'jobs'));
  writeFileSync(join(dir, 'jobs/shout.ts'), "export const shout = (s: string): string => s.toUpperCase();\n");
  writeFileSync(join(dir, 'jobs/encode.ts'), "import { shout } from './shout.js';\nexport default async () => { shout('x'); };\n");
  // Past the cap once bundled: a string the pass carries whole.
  if (JSON.stringify(jobs ?? null).includes('jobs/large.ts')) writeFileSync(join(dir, 'jobs/blob.ts'), `export const blob = '${'x'.repeat(CONTAINER_PASS_BUNDLE_MAX_BYTES + 64 * 1024)}';\n`);
  writeFileSync(join(dir, 'jobs/large.ts'), "import { blob } from './blob.js';\nexport default async () => blob.length;\n");
  writeFileSync(join(dir, 'jobs/broken.ts'), "import { nothing } from 'no-such-package';\nexport default async () => nothing;\n");
}

/** A package directory with `substrat.jobs` as given and the pass entries of {@link writeJobs}. */
function pkg(jobs: unknown): string {
  const dir = mkdtempSync(join(tmpdir(), 'container-passes-'));
  dirs.push(dir);
  writeFileSync(join(dir, 'package.json'), JSON.stringify({ name: 'demo', type: 'module', substrat: { jobs } }));
  writeJobs(dir, jobs);
  return dir;
}

const job = (entry: string) => ({ encode: { placement: 'container', runtime: 'node24', entry } });
/** What the push throws for the pass, in its own words: the message `--check` must give too. */
const pushRefusal = async (dir: string): Promise<string> =>
  containerPassesModule(dir).then(
    () => 'bundled',
    (err: Error) => err.message,
  );

describe('container-placed jobs in a release (D-85, #3752)', () => {
  it('bundles each pass into the one module the pass box reads, with its parsed placement', async () => {
    const dir = pkg({ encode: { placement: 'container', runtime: 'node24-ffmpeg', instance: 'standard-1', passDeadline: 'PT1H', entry: 'jobs/encode.ts' } });
    const out = await containerPassesModule(dir);
    expect(out?.name).toBe(PLATFORM_PASSES_MODULE);
    expect(out?.jobs).toEqual(['encode']);
    const scriptGlobal: Record<symbol, unknown> = {};
    new Function('globalThis', out!.content.toString('utf8'))(scriptGlobal);
    const published = scriptGlobal[Symbol.for(PLATFORM_PASS_JOBS_KEY)] as Record<string, { placement: unknown; source: string }>;
    expect(published['encode']!.placement).toEqual({ runtime: 'node24-ffmpeg', instance: 'standard-1', passDeadlineMs: 3_600_000 });
    // The helper is inlined: the container fetches one module and imports nothing of the app's.
    expect(published['encode']!.source).toContain('toUpperCase');
    expect(published['encode']!.source).not.toMatch(/from ["']\.\/shout/);
  });

  it('carries nothing for a package that places no job in a container', async () => {
    expect(await containerPassesModule(pkg(undefined))).toBeNull();
  });

  it('refuses a declaration the platform cannot run, naming the job', () => {
    for (const [jobs, why] of [
      [{ encode: { placement: 'container', runtime: 'python3', entry: 'jobs/encode.ts' } }, /job 'encode': runtime must be one of/],
      [{ encode: { placement: 'container', runtime: 'node24', passDeadline: 'PT9H', entry: 'jobs/encode.ts' } }, /passDeadline/],
      [{ encode: { placement: 'container', runtime: 'node24' } }, /entry names the module/],
      [{ encode: { placement: 'container', runtime: 'node24', entry: 'jobs/missing.ts' } }, /does not exist/],
    ] as const) {
      expect(() => declaredContainerJobs(pkg(jobs))).toThrow(why);
    }
  });

  it('refuses a pass over the cap, and one that does not bundle, naming the job (#3824)', async () => {
    expect(await pushRefusal(pkg(job('jobs/large.ts')))).toMatch(/^job 'encode': its pass bundles to 5\.1 MB, past the 5 MB a pass may carry/);
    expect(await pushRefusal(pkg(job('jobs/broken.ts')))).toMatch(
      /^job 'encode': its pass does not bundle from jobs\/broken\.ts: .*jobs\/broken\.ts:1:\d+: Could not resolve "no-such-package"/,
    );
  });
});

/**
 * `substrat push --check` bundles each declared pass as the push does (#3824), so a pass the push would
 * refuse is refused before anyone pushes. Three spawns of the built CLI, about a second together, so
 * the explicit timeout.
 */
describe.runIf(built)('push --check bundles the container passes (#3824)', () => {
  const cli = fileURLToPath(new URL('../dist/cli.js', import.meta.url));
  /** A vertical `--check` accepts, placing `encode` in a container from `entry`. */
  const withJob = (entry: string): string => {
    const dir = vertical([{ id: 'helpdesk' }]);
    dirs.push(dir);
    const manifest = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8')) as { substrat: Record<string, unknown> };
    manifest.substrat.jobs = job(entry);
    writeFileSync(join(dir, 'package.json'), JSON.stringify(manifest));
    writeJobs(dir, manifest.substrat.jobs);
    return dir;
  };
  const check = (dir: string) => {
    const home = mkdtempSync(join(tmpdir(), 'substrat-cli-home-'));
    dirs.push(home);
    const r = spawnSync(process.execPath, [cli, 'push', dir, '--check', '--skip-lint'], {
      env: { ...process.env, HOME: home, USERPROFILE: home, SUBSTRAT_CP_URL: '' },
      encoding: 'utf8',
    });
    return { status: r.status, stdout: r.stdout ?? '', stderr: r.stderr ?? '' };
  };

  it("reports a pass that fits, and refuses the two the push refuses, in the push's words", async () => {
    const fits = check(withJob('jobs/encode.ts'));
    expect(fits.status, fits.stderr).toBe(0);
    expect(fits.stdout).toMatch(/bundled 1 container pass\(es\): encode \(\d+\.\d KB, cap 5 MB\)/);
    for (const entry of ['jobs/large.ts', 'jobs/broken.ts']) {
      const dir = withJob(entry);
      const refusal = await pushRefusal(dir);
      expect(refusal).toMatch(/^job 'encode': its pass (bundles to|does not bundle)/);
      const r = check(dir);
      expect(r.status).not.toBe(0);
      expect(r.stderr).toContain(refusal);
    }
  }, 10_000);
});

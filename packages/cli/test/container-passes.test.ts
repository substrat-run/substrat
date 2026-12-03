import { afterEach, describe, expect, it } from 'vitest';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PLATFORM_PASS_JOBS_KEY, PLATFORM_PASSES_MODULE } from '@substrat-run/contracts';
import { containerPassesModule, declaredContainerJobs } from '../src/container-passes.js';

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

/** A package directory with `substrat.jobs` as given and a pass entry that imports a helper of its own. */
function pkg(jobs: unknown): string {
  const dir = mkdtempSync(join(tmpdir(), 'container-passes-'));
  dirs.push(dir);
  writeFileSync(join(dir, 'package.json'), JSON.stringify({ name: 'demo', type: 'module', substrat: { jobs } }));
  mkdirSync(join(dir, 'jobs'));
  writeFileSync(join(dir, 'jobs/shout.ts'), "export const shout = (s: string): string => s.toUpperCase();\n");
  writeFileSync(join(dir, 'jobs/encode.ts'), "import { shout } from './shout.js';\nexport default async () => { shout('x'); };\n");
  return dir;
}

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
});

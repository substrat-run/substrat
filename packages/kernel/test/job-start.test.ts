import { describe, expect, it } from 'vitest';
import { z } from '@substrat-run/contracts';
import { declaredJobsOf, type JobDeclarations } from '../src/job-start.js';

/**
 * What a host refuses to register (D-85): each would make a `ctx.jobs.start` ambiguous or unanswerable.
 * The start itself, its check, its coalescing and its rollback are held on both adapters by
 * `jobStartContractSuite`.
 */
const job = (over: Partial<{ version: number; permission: string }> = {}) => ({
  version: over.version ?? 1,
  start: { permission: (over.permission ?? 'a:start') as never },
  payload: z.object({}),
});
const mod = (id: string, jobs: JobDeclarations) => ({ manifest: { id, permissions: [{ key: 'a:start' }] }, jobs });

describe('declaredJobsOf', () => {
  it.each([
    ['a name that is not a slug', [mod('@a/one', { Encode: job() })], /lowercase slug/],
    ['a name two modules declare', [mod('@a/one', { encode: job() }), mod('@a/two', { encode: job() })], /already declares/],
    ['a version that is not a positive integer', [mod('@a/one', { encode: job({ version: 0 }) })], /positive integer/],
    ['a start key the manifest does not declare', [mod('@a/one', { encode: job({ permission: 'a:other' }) })], /does not declare/],
  ])('refuses %s', (_, modules, message) => {
    expect(() => declaredJobsOf(modules)).toThrow(message);
  });

  it('keys each declared job by name with the module that declared it', () => {
    const jobs = declaredJobsOf([mod('@a/one', { encode: job({ version: 3 }) }), { manifest: { id: '@a/two', permissions: [] } }]);
    expect([...jobs.values()].map((j) => [j.name, j.moduleId, j.declaration.version])).toEqual([['encode', '@a/one', 3]]);
  });
});

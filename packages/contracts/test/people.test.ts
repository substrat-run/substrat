/**
 * K-63's bound on how long a dependent keeps the master's answer: declared at most 300 seconds,
 * which the control plane refuses through the same `deployManifest` parse the CLI runs before upload.
 */
import { describe, expect, it } from 'vitest';
import { PEOPLE_TTL_SECONDS, deployManifest, keptPeopleSeconds } from '../src/index.js';

const baseManifest = {
  version: '1.0.0',
  entry: 'index.js',
  compatibilityDate: '2026-07-01',
  registry: { permissions: [], roles: [], entityGrants: [] },
  digests: { manifest: 'm', permission: 'p', migration: 'g' },
  calls: ['todo'],
};

describe('a dependency may shorten the kept time and never lengthen it (K-63)', () => {
  it.each([
    [{ master: 'todo' }, true],
    [{ master: 'todo', ttlSeconds: 60 }, true],
    [{ master: 'todo', ttlSeconds: PEOPLE_TTL_SECONDS }, true],
    [{ master: 'todo', ttlSeconds: 600 }, false],
    [{ master: 'todo', ttlSeconds: 1.5 }, false],
    [{ master: 'todo', other: 1 }, false],
  ])('a manifest declaring people %j parses: %s', (people, ok) => {
    expect(deployManifest.safeParse({ ...baseManifest, people }).success).toBe(ok);
  });

  it.each([
    [undefined, PEOPLE_TTL_SECONDS],
    [60, 60],
    [600, PEOPLE_TTL_SECONDS],
    [-5, 0],
    [Number.NaN, PEOPLE_TTL_SECONDS],
  ])('a door wired with %s keeps an answer %s seconds', (asked, kept) => {
    expect(keptPeopleSeconds(asked)).toBe(kept);
  });
});

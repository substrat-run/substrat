/** RFC §6.4: what a deployment says of a host build, by its digest. Only a trusted one carries the mark. */
import { describe, expect, it } from 'vitest';
import { PLATFORM_HOST_BUILDS, platformHostBuildState, type PlatformHostBuild } from '../src/platform-host-builds.js';

const BUILDS: PlatformHostBuild[] = [
  { digest: 'a'.repeat(64), version: '0.1.0', state: 'trusted' },
  { digest: 'b'.repeat(64), version: '0.1.1', state: 'revoked', revoked: { on: '2026-12-24', reason: 'a hole in the door handle' } },
];

describe('platformHostBuildState', () => {
  it.each([
    ['a'.repeat(64), 'trusted'],
    ['b'.repeat(64), 'revoked'],
    ['c'.repeat(64), 'unknown'],
    ['A'.repeat(64), 'unknown'],
    ['a'.repeat(63), 'unknown'],
    [undefined, 'unknown'],
    [42, 'unknown'],
  ])('%s is %s', (digest, state) => {
    expect(platformHostBuildState(digest, BUILDS)).toBe(state);
  });

  it("reads the deployment's own table by default, which trusts no build it has no row for", () => {
    expect(platformHostBuildState('a'.repeat(64))).toBe(PLATFORM_HOST_BUILDS.find((b) => b.digest === 'a'.repeat(64))?.state ?? 'unknown');
  });
});

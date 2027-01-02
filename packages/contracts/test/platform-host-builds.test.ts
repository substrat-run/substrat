/** RFC §6.4: what a deployment says of a host build, by its digest. Only a trusted one carries the mark. */
import { describe, expect, it } from 'vitest';
import { EGRESS_GATE_HOST_FLOOR, gateHostState, MOVED_APP_HOST_FLOOR, movedAppHostState, PLATFORM_HOST_BUILDS, platformHostBuildState, type PlatformHostBuild } from '../src/platform-host-builds.js';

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

describe('gateHostState', () => {
  const digest = 'd'.repeat(64);
  it.each([
    [EGRESS_GATE_HOST_FLOOR, 'trusted'],
    ['0.313.1', 'trusted'],
    ['1.0.0', 'trusted'],
    ['0.312.9', 'too-old'],
    ['0.99.0', 'too-old'],
    [`${EGRESS_GATE_HOST_FLOOR}-rc.1`, 'too-old'],
  ])('a trusted %s is %s', (version, state) => {
    expect(gateHostState(digest, [{ digest, version, state: 'trusted' }])).toBe(state);
  });

  it('keeps revoked and unknown as they are', () => {
    expect([gateHostState('b'.repeat(64), BUILDS), gateHostState(digest, BUILDS)]).toEqual(['revoked', 'unknown']);
  });
});

it('a moved app\'s script takes a trusted host from its own floor on, which is not the gate\'s', () => {
  const digest = 'd'.repeat(64);
  const at = (version: string) => movedAppHostState(digest, [{ digest, version, state: 'trusted' }]);
  expect([at(MOVED_APP_HOST_FLOOR), at(EGRESS_GATE_HOST_FLOOR), movedAppHostState('b'.repeat(64), BUILDS), movedAppHostState(digest, BUILDS)]).toEqual(['trusted', 'too-old', 'revoked', 'unknown']);
});

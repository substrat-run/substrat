import { describe, expect, it } from 'vitest';
import { isPrereleaseVersion } from '../src/release-version.js';

describe('isPrereleaseVersion', () => {
  it.each([
    ['0.23.1-pr-1048.2', true],
    ['1.4.0-test.12', true],
    ['0.0.0-studio.01jabc', true],
    ['0.0.0-git-3e7b91c0d5a4f6289173645aabbccdd001122ff', true],
    ['0.4.0-beta.7', true],
    ['0.23.0', false],
    ['1.0.0+3e7b91c', false],
    ['3e7b91c0d5a4', false],
    ['1.2.3-0', true],
    ['1.2.3-x-y.1', true],
    ['1.2.3-beta+build.1', true],
    ['1.2.3-pr-1.2', true],
    ['1.2.3-rc.1+b', true],
    ['1.2.3+build', false],
    // Only a complete SemVer label counts: these start like a prerelease and are not one.
    ['1.2.3-', false],
    ['1.2.3-beta.', false],
    ['1.2.3-be..ta', false],
    ['1.2.3-01', false],
    ['1.2.3-beta+', false],
    ['1.2.3-beta_1', false],
    ['01.2.3-beta', false],
  ])('%s → %s', (label, prerelease) => {
    expect(isPrereleaseVersion(label)).toBe(prerelease);
  });
});

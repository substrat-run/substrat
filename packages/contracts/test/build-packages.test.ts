import { describe, expect, it } from 'vitest';
import { buildPackagesLabel, versionOrigin } from '../src/index.js';

describe('versionOrigin.packages', () => {
  it('keeps listed names with a version shape', () => {
    const packages = [{ name: '@substrat-run/kernel', version: '0.3.1' }, { name: '@substrat-run/vertical-host', version: '1.2.3-rc.1' }];
    expect(versionOrigin.parse({ source: 'cli', packages }).packages).toEqual(packages);
  });

  it.each([
    ['a range', [{ name: '@substrat-run/contracts', version: '^0.3.1' }]],
    ['a name off the list', [{ name: 'left-pad', version: '1.0.0' }]],
    ['an empty list', []],
    ['a package named twice', [{ name: '@substrat-run/kernel', version: '0.3.1' }, { name: '@substrat-run/kernel', version: '0.3.2' }]],
    ['not a list', { '@substrat-run/kernel': '0.3.1' }],
  ])('reads %s as absent without failing the origin', (_why, packages) => {
    expect(versionOrigin.parse({ source: 'cli', gate: 'passed', packages })).toEqual({ source: 'cli', gate: 'passed' });
  });

  it('labels what was recorded and says unknown otherwise', () => {
    expect(buildPackagesLabel([{ name: '@substrat-run/kernel', version: '0.3.1' }])).toBe('kernel 0.3.1');
    expect(buildPackagesLabel(undefined)).toBe('unknown');
  });
});

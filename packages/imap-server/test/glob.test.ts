import { describe, expect, it } from 'vitest';
import { collapseWildcards, matchGlob, wildcardCount, type Meter } from '../src/index.js';

describe('matchGlob', () => {
  it.each([
    ['*', 'a/b', true],
    ['%', 'a/b', false],
    ['%', 'ab', true],
    ['a/%', 'a/b', true],
    ['a/%', 'a/b/c', false],
    ['a/*', 'a/b/c', true],
    ['*b', 'ab', true],
    ['*b', 'ba', false],
    ['a%c', 'abc', true],
    ['a%c', 'a/c', false],
    ['INBOX', 'INBOX', true],
    ['INBOX', 'INBOX2', false],
    ['%/%', 'a/b', true],
    ['*/%', 'a/b/c', true],
    ['', '', true],
    ['', 'a', false],
  ])('%j against %j is %s', (p, n, want) => expect(matchGlob(p, n)).toBe(want));

  it('collapses runs of wildcards', () => {
    expect(collapseWildcards('a**%*b%%')).toBe('a*b%');
    expect(wildcardCount('***a%%')).toBe(2);
  });

  it('takes steps in proportion to pattern times name, whatever the pattern', () => {
    const name = 'a'.repeat(1024);
    const pattern = '*a'.repeat(15) + 'b';
    const meter: Meter = { steps: 0 };
    expect(matchGlob(pattern, name, meter)).toBe(false);
    expect(meter.steps).toBeLessThanOrEqual(name.length * pattern.length);
  });
});

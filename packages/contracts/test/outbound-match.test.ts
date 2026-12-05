import { describe, expect, it } from 'vitest';
import { matchesOutboundHost } from '../src/outbound-host.js';
import { matchesOutboundHost as moved } from '../src/outbound-match.js';
import { matchesOutboundHost as fromIndex } from '../src/index.js';

/**
 * The outbound matcher moved into a module that imports nothing (#3476 M3), so the egress gate
 * bundles without zod. Its original path and the package root still hand out the same function,
 * and what it matches is what it matched before the move.
 */
describe('matchesOutboundHost, moved (#3476 M3)', () => {
  it('is the same function at its original path, its new one and the package root', () => {
    expect(matchesOutboundHost).toBe(moved);
    expect(fromIndex).toBe(moved);
  });

  it.each([
    ['an exact entry', 'api.example.com', ['api.example.com'], true],
    ['a wildcard, one label deep', 'oauth2.googleapis.com', ['*.googleapis.com'], true],
    ['a wildcard, any depth', 'a.b.googleapis.com', ['*.googleapis.com'], true],
    ['a wildcard never matches its apex', 'googleapis.com', ['*.googleapis.com'], false],
    ['a lookalike is not a subdomain', 'evil-example.com', ['*.example.com'], false],
    ['the hostname side is case-insensitive', 'API.Example.COM', ['api.example.com'], true],
    ['the declared side is taken as written', 'api.example.com', ['API.example.com'], false],
    ['a trailing dot is not normalised here', 'api.example.com.', ['api.example.com'], false],
    ['nothing declared matches nothing', 'api.example.com', [], false],
  ])('%s', (_what, host, declared, expected) => {
    expect(matchesOutboundHost(host, declared)).toBe(expected);
  });
});

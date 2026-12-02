import { describe, expect, it } from 'vitest';
import { EMPTY_ROUTED_GEO, routedGeoHeaders } from '@substrat-run/contracts';
import { readRoutedGeo } from '../src/routed-geo.js';

/**
 * The vertical's read of the router's geo (#3708): trusted exactly when the node beside it is,
 * and set locally by writing the router's own headers.
 */
const SECRET = 'router-sekret';
const GEO = routedGeoHeaders({ country: 'SE', region: 'AB', continent: 'EU' });
const SE = { country: 'SE', region: 'SE-AB', continent: 'EU' };

describe('readRoutedGeo', () => {
  it.each([
    ['the router signed it', { ...GEO, 'x-substrat-router': SECRET }, { expectedSecret: SECRET }, SE],
    ['a caller guessed the secret', { ...GEO, 'x-substrat-router': 'guess' }, { expectedSecret: SECRET }, EMPTY_ROUTED_GEO],
    ['no secret is configured and the host did not opt in', GEO, {}, EMPTY_ROUTED_GEO],
    ['a secret is configured, even with allowUnsigned', GEO, { expectedSecret: SECRET, allowUnsigned: true }, EMPTY_ROUTED_GEO],
    // Local runs: no router, ALLOW_DEV_NODE, and the test sets the router's own headers.
    ['a local host opted into unsigned assertions', GEO, { allowUnsigned: true }, SE],
    ['a local request sets no geo', {}, { allowUnsigned: true }, EMPTY_ROUTED_GEO],
  ])('when %s', (_why, headers, options, expected) => {
    expect(readRoutedGeo(new Headers(headers), options)).toEqual(expected);
  });
});

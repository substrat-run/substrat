/**
 * The router's geo assertion (#3708): one normaliser for what is written and what is read, so a
 * value the router would never write is never read either.
 */
import { describe, expect, it } from 'vitest';
import {
  EMPTY_ROUTED_GEO,
  GEO_CONTINENT_HEADER,
  GEO_COUNTRY_HEADER,
  GEO_REGION_HEADER,
  routedGeo,
  routedGeoFromHeaders,
  routedGeoHeaders,
} from '../src/index.js';

describe('routedGeo', () => {
  it('keeps codes, joins a bare subdivision to its country and upper-cases', () => {
    expect(routedGeo({ country: 'se', region: 'ab', continent: 'eu' })).toEqual({ country: 'SE', region: 'SE-AB', continent: 'EU' });
    expect(routedGeo({ country: 'US', region: 'US-TX', continent: 'NA' })).toEqual({ country: 'US', region: 'US-TX', continent: 'NA' });
  });

  it.each([
    ['a sentinel country, which also takes the region with it', { country: 'T1', region: 'AB', continent: 'T1' }, EMPTY_ROUTED_GEO],
    ['an unknown country', { country: 'XX', continent: 'EU' }, { country: null, region: null, continent: 'EU' }],
    ['a region without a country', { region: 'SE-AB', continent: 'EU' }, { country: null, region: null, continent: 'EU' }],
    ["a region naming another country's code", { country: 'SE', region: 'NO-03' }, { country: 'SE', region: null, continent: null }],
    ['a region name instead of a code', { country: 'SE', region: 'Stockholm County' }, { country: 'SE', region: null, continent: null }],
    ['a joined duplicate header', { country: 'SE, US', region: 'SE-AB', continent: 'EU, NA' }, EMPTY_ROUTED_GEO],
    ['non-strings', { country: 46, region: {}, continent: true }, EMPTY_ROUTED_GEO],
  ])('drops %s', (_why, input, expected) => {
    expect(routedGeo(input)).toEqual(expected);
  });
});

describe('the headers', () => {
  it('writes only what normalises, and reads back exactly what it wrote', () => {
    const written = routedGeoHeaders({ country: 'SE', region: 'AB', continent: 'EU' });
    expect(written).toEqual({ [GEO_COUNTRY_HEADER]: 'SE', [GEO_REGION_HEADER]: 'SE-AB', [GEO_CONTINENT_HEADER]: 'EU' });
    expect(routedGeoFromHeaders(new Headers(written))).toEqual({ country: 'SE', region: 'SE-AB', continent: 'EU' });
    expect(routedGeoHeaders({ country: 'XX', continent: 'EU' })).toEqual({ [GEO_CONTINENT_HEADER]: 'EU' });
    expect(routedGeoHeaders(undefined)).toEqual({});
  });

  it('reads a header sent twice as no code at all', () => {
    const headers = new Headers();
    headers.append(GEO_COUNTRY_HEADER, 'SE');
    headers.append(GEO_COUNTRY_HEADER, 'US');
    expect(routedGeoFromHeaders(headers).country).toBeNull();
  });
});

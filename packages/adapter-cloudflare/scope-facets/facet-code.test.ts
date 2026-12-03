/**
 * #3466: where a supervised script's scope code comes from. A local run binds it as `SCOPE_FACET`;
 * a deployed script carries it as a Text module the platform entry publishes under the contracts
 * key, since a deployed var holds 5 KB. Neither is a loud failure, never an empty scope.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { PLATFORM_SCOPE_FACET_KEY } from '@substrat-run/contracts';
import { scopeFacetCodeFrom, SCOPE_FACET_COMPATIBILITY_DATE } from '../src/scope-supervisor-do.js';

const key = Symbol.for(PLATFORM_SCOPE_FACET_KEY);
const registry = globalThis as Record<symbol, unknown>;

describe('the facet code a supervisor loads (#3466)', () => {
  afterEach(() => {
    delete registry[key];
  });

  it('reads the local var first, then the text the platform entry published, and refuses neither', () => {
    registry[key] = 'export const published = 1;';
    const code = scopeFacetCodeFrom({} as never);
    expect(Object.values(code.modules)).toEqual(['export const published = 1;']);
    expect(code.mainModule in code.modules).toBe(true);
    expect(code.compatibilityDate).toBe(SCOPE_FACET_COMPATIBILITY_DATE);
    expect(Object.values(scopeFacetCodeFrom({ SCOPE_FACET: 'export const local = 1;' } as never).modules)).toEqual(['export const local = 1;']);
    delete registry[key];
    expect(() => scopeFacetCodeFrom({} as never)).toThrow(/neither SCOPE_FACET nor the platform entry holds a facet bundle/);
  });
});

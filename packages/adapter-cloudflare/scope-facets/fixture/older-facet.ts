/**
 * A facet whose code predates the held transfer routes: the fixture's own facet, without the methods
 * those routes reach it by. What a supervisor of a newer release meets when it loads an older scope code.
 */
import { PLATFORM_HELD_SCOPE_METHODS } from '../../src/supervisor-identity.js';
import { ScopeFacet as Current } from './facet.js';

export class ScopeFacet extends Current {
  constructor(...args: ConstructorParameters<typeof Current>) {
    super(...args);
    for (const method of PLATFORM_HELD_SCOPE_METHODS) (this as unknown as Record<string, unknown>)[method] = undefined;
  }
}

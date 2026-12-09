/**
 * Track B (`scope-facet-move.ts`): the facet's code for the typed twin of the fixture app, a home type
 * with a `room` child type, bundled by the suite's config into one text module `TypedScopeDO` loads.
 */
import { defineScopeFacet } from '../../src/scope-do.js';
import { MODULES, typedPermissions } from './module.js';

export class ScopeFacet extends defineScopeFacet(MODULES, {}, { permissions: typedPermissions }) {}

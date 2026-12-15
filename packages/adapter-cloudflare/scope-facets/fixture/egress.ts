/**
 * #3476: the egress fixture's static facts, read both by the suite's wrangler config, which binds the
 * gate with them as its props the way an upload would, and by the fixture and the suite. No imports,
 * so the config can load it.
 */

/** The app whose release the gate is bound for. */
export const EGRESS_APP = 'facets-egress';
/** Its release. */
export const EGRESS_VERSION = '01JTESTFACETEGRESS00000000A';
/** The one host that release declares. */
export const EGRESS_DECLARED_HOST = 'api.declared.test';
/** The platform's own domain, on the fixture gate's deny list. */
export const EGRESS_PLATFORM_HOST = 'platform.facets.test';

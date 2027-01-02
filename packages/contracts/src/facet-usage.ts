import { z } from 'zod';
import { scopeId, verticalSlug } from './ids.js';

/**
 * `GET /facet-usage`: per app, whether the versions it serves and its installs are on run their scopes, and
 * their delivery broker, in facets, and how many scopes stand on each. Staff only, and a read of the
 * directory alone: no scope, script or provider is asked.
 *
 * Paging. The walk lists the apps, then every scope in id order, and follows one cursor through both, so a
 * page reads a bounded number of rows however many installs an app has (`scopes` carries no index by app).
 * An app can therefore be on several pages: follow `nextCursor` until it is null, and for one app and version
 * add up the counts. Every other field is the same on each page that names them, unless a promote lands in
 * between. Nothing may be concluded about an app, or about all of them, before `nextCursor` is null.
 *
 * What it does not say:
 * - Which scopes stand in a facet. The directory does not know: the scope's own object keeps that record
 *   (`GET /tenants/:tenantId/scopes/:scopeId/facet-move`, and `GET /facet-moves/progress` for one app). On a
 *   `supervised` version the supervisor serves no scope anywhere else; on a `new-supervised` one a scope may be
 *   in either form, and this read does not guess which.
 * - A named environment no scope stands on. Its version is here only through a scope on its script, so one that
 *   serves a facet and has no scope left is not in the answer.
 * - Anything of a version only pushed, which nothing serves and no install is on.
 */
export const FACET_USAGE_PAGE_MAX = 100;

export const facetUsageCursor = z.union([
  z.string().regex(/^app:.+$/).refine((c) => verticalSlug.safeParse(c.slice('app:'.length)).success),
  z.string().regex(/^scope:/).refine((c) => c === 'scope:' || scopeId.safeParse(c.slice('scope:'.length)).success),
]);

export const facetUsageQuery = z
  .object({
    cursor: facetUsageCursor.optional(),
    /** Apps and scopes listed for one page. */
    limit: z.coerce.number().int().min(1).max(FACET_USAGE_PAGE_MAX).default(FACET_USAGE_PAGE_MAX),
  })
  .strict();
export type FacetUsageQuery = z.infer<typeof facetUsageQuery>;

/**
 * How a form is known, or why it is not:
 * - `recorded`: the version's push recorded which facets it ships (`platformScopeFacet`, `platformBrokerFacet`).
 * - `classes`: its stored manifest declares both scope classes.
 * - `pushed-before`: pushed before any control plane could take such a facet, so it ships none.
 * - `not-recorded`: pushed since, by a control plane that did not record it. Only its bundle says.
 * - `unreadable`: its stored manifest does not read.
 * - `no-version`: the directory places these scopes on no version.
 * The last three always go with `unknown`.
 */
export const facetFormFrom = z.enum(['recorded', 'classes', 'pushed-before', 'not-recorded', 'unreadable', 'no-version']);
export type FacetFormFrom = z.infer<typeof facetFormFrom>;

/** `object`: no scope in a facet. `supervised`: every scope. `new-supervised`: both forms. `unknown` is never a no. */
export const scopeFacetForm = z.enum(['object', 'supervised', 'new-supervised', 'unknown']);
export type ScopeFacetForm = z.infer<typeof scopeFacetForm>;
/** `no-facet` covers a version whose broker is an object and one with no broker. `unknown` is never a no. */
export const brokerFacetForm = z.enum(['facet', 'no-facet', 'unknown']);
export type BrokerFacetForm = z.infer<typeof brokerFacetForm>;

/**
 * `running`: the scopes this version's code answers for: on a serving script, the version that script serves.
 * `bound`: the scopes whose record names this version. The two differ where a script was served a newer version
 * and the record was not moved. One scope can count in both.
 */
export const facetUsageCount = z.object({ running: z.number().int().nonnegative(), bound: z.number().int().nonnegative() });
export type FacetUsageCount = z.infer<typeof facetUsageCount>;

export const facetUsageVersion = z.object({
  /** Null for scopes on no version the directory can place. */
  versionId: z.string().min(1).nullable(),
  /** Whether the app's own script, or an earlier major's, serves it now. */
  serves: z.enum(['app', 'earlier-major']).nullable(),
  scopes: z.object({ form: scopeFacetForm, from: facetFormFrom }),
  broker: z.object({ form: brokerFacetForm, from: facetFormFrom }),
  /** The app's script that serves it, or an earlier major's, binds the supervisor class alone: no scope there is in the object form, whatever the version declares. */
  supervisorAlone: z.literal(true).optional(),
  /** Active scopes of every kind: installs, previews and named environments. */
  active: facetUsageCount,
  /** Scopes in any other status that still hold data; one restored runs this version's form again. */
  inactive: facetUsageCount,
});
export type FacetUsageVersion = z.infer<typeof facetUsageVersion>;

export const facetUsageApp = z.object({
  vertical: verticalSlug,
  /** Empty for an app that serves no version and has no scope on this page. */
  versions: z.array(facetUsageVersion),
});
export type FacetUsageApp = z.infer<typeof facetUsageApp>;

export const facetUsagePage = z.object({ apps: z.array(facetUsageApp), nextCursor: facetUsageCursor.nullable() });
export type FacetUsagePage = z.infer<typeof facetUsagePage>;

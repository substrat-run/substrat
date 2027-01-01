/**
 * Which of the fixture's versions this tree is. Written by `pick-version.mjs` together with
 * `substrat.entry.scopes` in package.json; the README says what each version is for.
 *
 * `a`   objects only                  the version a scope is installed on
 * `b`   both object forms             the version that can hold a scope in a facet
 * `b2`  `b` with a second migration   the version a moved scope is migrated by
 * `c`   `b2` without the facet class  the version a promote must refuse while a scope is in a facet
 */
export type Release = 'a' | 'b' | 'b2' | 'c';

export const RELEASE: Release = 'a';

/**
 * The builder's two Track B switches (#3466), kept apart (owner decision 2026-12-21).
 *
 * - `SCOPE_FACETS=on` lets this builder BUILD a release whose entry declares supervised scopes, its
 *   facet packaged beside it. It answers for what the platform can run, so it is set together with the
 *   control plane's switch of the same name.
 * - `STUDIO_SUPERVISED_SCOPES=on` makes the studio write `scopes: "new-supervised"` into a new app's
 *   entry declaration, so the app's new scopes start in facets. It is a default for every new studio
 *   app in the environment, so it is a decision of its own: production can build a supervised release
 *   for one pilot app without every new app it builds starting its scopes in facets.
 *
 * The studio's default needs both: an app declared supervised by a builder that cannot build one would
 * be refused at its first build.
 */
export interface ScopeFacetSwitches {
	SCOPE_FACETS?: string;
	STUDIO_SUPERVISED_SCOPES?: string;
}

/** May this builder build a release whose entry declares supervised scopes? */
export function buildsScopeFacets(env: ScopeFacetSwitches): boolean {
	return env.SCOPE_FACETS === 'on';
}

/** Does the studio declare a new app's scopes supervised (`new-supervised`)? */
export function studioDeclaresSupervisedScopes(env: ScopeFacetSwitches): boolean {
	return buildsScopeFacets(env) && env.STUDIO_SUPERVISED_SCOPES === 'on';
}

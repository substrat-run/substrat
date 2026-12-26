import { platformSwitchesDisagreement } from '@substrat-run/contracts';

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
 *
 * Two more, for RFC §6.4 (scope-facets.md §9), each answering for what the platform can run as the control
 * plane's switch of the same name does, and set in no environment:
 *
 * - `ROUTES_FACETS=on` lets this builder build a release whose routes run in their facet
 *   (`substrat.entry.routesFacet`). Only with `SCOPE_FACETS`, since such an entry's scopes are supervised.
 * - `PLATFORM_HOST=on` lets it build one that runs on the platform's own host
 *   (`substrat.entry.platformHost`). Only with both, since the host serves only an app whose scopes and
 *   routes run in their facets.
 *
 * Whatever a build says, the control plane judges the release again at upload behind its own switches.
 */
export interface ScopeFacetSwitches {
	SCOPE_FACETS?: string;
	STUDIO_SUPERVISED_SCOPES?: string;
	ROUTES_FACETS?: string;
	PLATFORM_HOST?: string;
}

/** May this builder build a release whose entry declares supervised scopes? */
export function buildsScopeFacets(env: ScopeFacetSwitches): boolean {
	return env.SCOPE_FACETS === 'on';
}

/** Does the studio declare a new app's scopes supervised (`new-supervised`)? */
export function studioDeclaresSupervisedScopes(env: ScopeFacetSwitches): boolean {
	return buildsScopeFacets(env) && env.STUDIO_SUPERVISED_SCOPES === 'on';
}

/** May this builder build a release whose routes run in their facet? */
export function buildsRoutesFacets(env: ScopeFacetSwitches): boolean {
	return buildsScopeFacets(env) && env.ROUTES_FACETS === 'on';
}

/** May this builder build a release that runs on the platform's own host? */
export function buildsPlatformHost(env: ScopeFacetSwitches): boolean {
	return buildsRoutesFacets(env) && env.PLATFORM_HOST === 'on';
}

/**
 * Do the control plane's switches (what it sent with a build request) and this builder's part company?
 * The sentence names the platform's setting, or `undefined`: they agree, or the request carries none
 * (a control plane from before the header).
 */
export function switchesDisagree(env: ScopeFacetSwitches, sent: string | null | undefined): string | undefined {
	if (sent === null || sent === undefined) return undefined;
	return platformSwitchesDisagreement(
		sent,
		{ SCOPE_FACETS: buildsScopeFacets(env), ROUTES_FACETS: buildsRoutesFacets(env), PLATFORM_HOST: buildsPlatformHost(env) },
		{ SCOPE_FACETS: env.SCOPE_FACETS === 'on', ROUTES_FACETS: env.ROUTES_FACETS === 'on', PLATFORM_HOST: env.PLATFORM_HOST === 'on' },
	);
}

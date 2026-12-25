import { describe, expect, it } from 'vitest';
import { buildsPlatformHost, buildsRoutesFacets, buildsScopeFacets, studioDeclaresSupervisedScopes } from '../src/scope-facets-switch.js';

describe("the builder's two Track B switches (#3466)", () => {
	it.each([
		[{}, false, false],
		// Production's pilot: the builder builds a supervised release, and the studio's default stays off.
		[{ SCOPE_FACETS: 'on' }, true, false],
		[{ SCOPE_FACETS: 'on', STUDIO_SUPERVISED_SCOPES: 'on' }, true, true],
		// The default alone declares nothing a builder without the build switch could build.
		[{ STUDIO_SUPERVISED_SCOPES: 'on' }, false, false],
		[{ SCOPE_FACETS: 'true', STUDIO_SUPERVISED_SCOPES: 'on' }, false, false],
	])('%o builds: %s, studio default: %s', (env, builds, declares) => {
		expect(buildsScopeFacets(env)).toBe(builds);
		expect(studioDeclaresSupervisedScopes(env)).toBe(declares);
	});
});

describe("the builder's switches for an app's routes and the platform's host (RFC §6.4)", () => {
	it.each([
		[{}, false, false],
		[{ SCOPE_FACETS: 'on' }, false, false],
		// A routes facet runs only beside scopes in their facets, so its switch alone builds nothing.
		[{ ROUTES_FACETS: 'on' }, false, false],
		[{ SCOPE_FACETS: 'on', ROUTES_FACETS: 'on' }, true, false],
		// The host serves only an app whose scopes and routes both run in their facets.
		[{ SCOPE_FACETS: 'on', PLATFORM_HOST: 'on' }, false, false],
		[{ SCOPE_FACETS: 'on', ROUTES_FACETS: 'on', PLATFORM_HOST: 'on' }, true, true],
		[{ SCOPE_FACETS: 'on', ROUTES_FACETS: 'true', PLATFORM_HOST: 'on' }, false, false],
	])('%o builds routes facets: %s, the host: %s', (env, routes, host) => {
		expect(buildsRoutesFacets(env)).toBe(routes);
		expect(buildsPlatformHost(env)).toBe(host);
	});
});

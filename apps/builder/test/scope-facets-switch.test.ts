import { describe, expect, it } from 'vitest';
import { buildsPlatformHost, buildsRoutesFacets, buildsScopeFacets, studioDeclaresSupervisedScopes, switchesDisagree } from '../src/scope-facets-switch.js';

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

describe("the control plane's switches and the builder's must agree, and a build is refused before it starts when they do not", () => {
	const ALL = 'SCOPE_FACETS,ROUTES_FACETS,PLATFORM_HOST';
	const ON = { SCOPE_FACETS: 'on', ROUTES_FACETS: 'on', PLATFORM_HOST: 'on' };

	it('names the platform setting the builder lacks, whichever of the three it is', () => {
		expect(switchesDisagree({ SCOPE_FACETS: 'on', ROUTES_FACETS: 'on' }, ALL)).toMatch(/has PLATFORM_HOST on and this build service does not[^]*not a fault in the app/);
		expect(switchesDisagree({ SCOPE_FACETS: 'on', PLATFORM_HOST: 'on' }, ALL)).toMatch(/has ROUTES_FACETS on and this build service does not/);
		// The routes facet needs the scopes' switch, so a builder without it builds neither, and says which one is missing.
		expect(switchesDisagree({ ROUTES_FACETS: 'on', PLATFORM_HOST: 'on' }, ALL)).toMatch(/has SCOPE_FACETS on and this build service does not/);
	});

	it("names the setting the control plane lacks when the builder has one on that it has off", () => {
		expect(switchesDisagree(ON, 'SCOPE_FACETS')).toMatch(/this build service has ROUTES_FACETS on and the control plane does not[^]*not a fault in the app/);
		expect(switchesDisagree(ON, 'SCOPE_FACETS,ROUTES_FACETS')).toMatch(/has PLATFORM_HOST on and the control plane does not/);
	});

	it('says nothing when they agree, with both off, with the scopes switch alone, or with no header at all', () => {
		expect(switchesDisagree(ON, ALL)).toBeUndefined();
		expect(switchesDisagree({}, '')).toBeUndefined();
		// A builder has long been set for the scopes beside a plane that is not: judged one way only.
		expect(switchesDisagree({ SCOPE_FACETS: 'on' }, '')).toBeUndefined();
		// A control plane from before the header sends none: nothing changes.
		expect(switchesDisagree({}, null)).toBeUndefined();
		expect(switchesDisagree(ON, undefined)).toBeUndefined();
	});
});

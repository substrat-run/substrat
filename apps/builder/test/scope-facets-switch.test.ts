import { readFileSync } from 'node:fs';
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

describe("the control plane's switches and the builder's, switch by switch", () => {
	const ALL = 'SCOPE_FACETS,ROUTES_FACETS,PLATFORM_HOST';
	const ON = { SCOPE_FACETS: 'on', ROUTES_FACETS: 'on', PLATFORM_HOST: 'on' };

	it('names each switch the builder lacks, on its own', () => {
		expect(Object.keys(switchesDisagree({ SCOPE_FACETS: 'on', ROUTES_FACETS: 'on' }, ALL))).toEqual(['PLATFORM_HOST']);
		expect(Object.keys(switchesDisagree({ SCOPE_FACETS: 'on', PLATFORM_HOST: 'on' }, ALL))).toEqual(['ROUTES_FACETS']);
		expect(Object.keys(switchesDisagree({ ROUTES_FACETS: 'on', PLATFORM_HOST: 'on' }, ALL))).toEqual(['SCOPE_FACETS']);
		expect(switchesDisagree({ SCOPE_FACETS: 'on' }, ALL).ROUTES_FACETS).toBe('ROUTES_FACETS is on in the control plane and not in the build service: set it in both, or turn it off in both.');
	});

	it('names the routes facet and the host the builder has on and the control plane has off, and never the scopes switch', () => {
		expect(Object.keys(switchesDisagree(ON, 'SCOPE_FACETS'))).toEqual(['ROUTES_FACETS', 'PLATFORM_HOST']);
		expect(switchesDisagree(ON, 'SCOPE_FACETS,ROUTES_FACETS').PLATFORM_HOST).toMatch(/is on in the build service and not in the control plane/);
		// A builder has long been set for the scopes beside a plane that is not.
		expect(switchesDisagree({ SCOPE_FACETS: 'on' }, '')).toEqual({});
	});

	it('says nothing when they agree, with both off, or with no header at all', () => {
		expect(switchesDisagree(ON, ALL)).toEqual({});
		expect(switchesDisagree({}, '')).toEqual({});
		// A control plane from before the header sends none: nothing changes.
		expect(switchesDisagree({}, null)).toEqual({});
		expect(switchesDisagree(ON, undefined)).toEqual({});
	});
});

describe('the wiring, held by what the source says (a mutation here stays green in every other suite)', () => {
	const agent = readFileSync(new URL('../src/agent.ts', import.meta.url), 'utf8');
	const runner = readFileSync(new URL('../src/build-runner.ts', import.meta.url), 'utf8');

	it('reads the header on both routes and carries it to the build, whether waited for or accepted', () => {
		// The waited-for route.
		expect(agent).toMatch(/req\.headers\.has\(KEEPS_PLACE_HEADER\), req\.headers\.get\(PLATFORM_SWITCHES_HEADER\) \?\? undefined\)/);
		// The accepted route stores it with the build, and the alarm hands the stored value on.
		expect(agent).toMatch(/const planeSwitches = req\.headers\.get\(PLATFORM_SWITCHES_HEADER\) \?\? undefined;/);
		expect(agent).toMatch(/\.\.\.\(planeSwitches !== undefined \? \{ planeSwitches \} : \{\}\), \.\.\.build \}/);
		expect(agent).toMatch(/login: build\.login \}, undefined, false, build\.planeSwitches\);/);
	});

	it('hands the disagreements to the runner, which hands them to the entry check', () => {
		expect(agent).toMatch(/\{ platformSettings: switchesDisagree\(this\.env, planeSwitches\) \}/);
		expect(runner).toMatch(/platformSettings: input\.platformSettings/);
	});
});

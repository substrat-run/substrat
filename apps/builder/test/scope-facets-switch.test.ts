import { describe, expect, it } from 'vitest';
import { buildsScopeFacets, studioDeclaresSupervisedScopes } from '../src/scope-facets-switch.js';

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

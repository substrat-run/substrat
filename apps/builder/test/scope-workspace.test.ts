import { describe, expect, it } from 'vitest';
import { studioAgentName } from '../src/scope-workspace.js';

describe('which workspace holds a project (D-94)', () => {
	it('a scope has one of its own, apart from its tenant’s and every other scope’s', () => {
		expect(studioAgentName('t1')).toBe('t1');
		const names = [studioAgentName('t1'), studioAgentName('t1', 's1'), studioAgentName('t1', 's2'), studioAgentName('t2', 's1')];
		expect(new Set(names).size).toBe(4);
	});
});

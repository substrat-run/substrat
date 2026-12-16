import { describe, expect, it } from 'vitest';
import { associationPlan, cloneRepository, repositoryStatus } from '../src/project-repository.js';

const wanted = { owner: 'acme-org', repo: 'garden', branch: 'main', directory: 'apps/garden' };
const github = { id: 'P1', repository: { kind: 'github' as const, ...wanted } };
const hosted = { id: 'P2', repository: { kind: 'artifacts' as const, name: 'project-p2', remote: 'https://x.artifacts.cloudflare.net/r', branch: 'main' } };

describe('a vertical’s project repository (#2953)', () => {
	it('does not request access for a connected or missing project', async () => {
		const unavailable = async (): Promise<never> => { throw new Error('unexpected provider call'); };
		for (const project of [undefined, github]) {
			const result = await cloneRepository({ create: unavailable, get: unavailable }, project);
			expect(await result.json()).toEqual({ status: repositoryStatus(project) });
		}
	});

	it('reports none, a GitHub repository with its branch and directory, or a hosted one without its remote', () => {
		expect(repositoryStatus(undefined)).toEqual({ state: 'none' });
		expect(repositoryStatus(github)).toEqual({ state: 'github', projectId: 'P1', ...wanted });
		expect(repositoryStatus(hosted)).toEqual({ state: 'artifacts', projectId: 'P2', branch: 'main' });
	});

	it('creates a github project for a vertical with none, and is unchanged for the same repository in another case', () => {
		expect(associationPlan(undefined, wanted)).toEqual({ create: { kind: 'github', ...wanted } });
		expect(associationPlan(github, { ...wanted, owner: 'Acme-Org', repo: 'Garden' })).toEqual({ outcome: 'unchanged' });
	});

	it.each([
		['a hosted project', hosted, wanted, /hosted repository/],
		['another repository', github, { ...wanted, repo: 'orchard' }, /acme-org\/garden \(branch main, directory apps\/garden\)/],
		['another branch', github, { ...wanted, branch: 'release' }, /branch main/],
		['another directory', github, { ...wanted, directory: '.' }, /directory apps\/garden/],
	])('keeps %s as it is and says which repository it builds from', (_, project, asked, reason) => {
		const plan = associationPlan(project, asked);
		expect(plan).toMatchObject({ outcome: 'refused', reason: expect.stringMatching(reason) });
	});
});

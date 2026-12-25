import type { ProjectRepository } from '@substrat-run/contracts';
import { describe, expect, it } from 'vitest';
import { deleteWorkspace, RemovalGate, studioAgentName, workspaceContents } from '../src/scope-workspace.js';

describe('which workspace holds a project (D-94)', () => {
	it('a scope has one of its own, apart from its tenant’s and every other scope’s', () => {
		expect(studioAgentName('t1')).toBe('t1');
		const names = [studioAgentName('t1'), studioAgentName('t1', 's1'), studioAgentName('t1', 's2'), studioAgentName('t2', 's1')];
		expect(new Set(names).size).toBe(4);
	});
});

describe('deleting the workspace of a reaped scope (D-94)', () => {
	const hosted = (id: string) => ({ id, repository: { kind: 'artifacts', name: `project-${id}` } as ProjectRepository });
	const world = (projects: ReturnType<typeof hosted>[]) => {
		const did: string[] = [];
		let refuse: string | undefined;
		let refuseMark = false;
		return {
			did,
			projects,
			refuseRepository: (name?: string) => { refuse = name; },
			refuseMark: (on: boolean) => { refuseMark = on; },
			run: () => deleteWorkspace([...projects], {
				repositories: { delete: async (name) => { if (name === refuse) throw new Error(`${name} was not deleted`); did.push(name); } },
				destroySandbox: async (p) => { did.push(`sandbox ${p.id}`); throw new Error('no such container'); },
				markRemoved: async (p) => { if (refuseMark) throw new Error('the studio scope did not answer'); did.push(`mark ${p.id}`); },
				forget: async (p) => { did.push(`forget ${p.id}`); projects.splice(projects.indexOf(p), 1); },
			}, {
				deleteAlarm: async () => { did.push('alarm'); },
				deleteAll: async () => { did.push('storage'); },
			}),
		};
	};

	it('takes every project’s repositories, sandbox and entry, and then all the agent stores', async () => {
		const w = world([hosted('a'), hosted('b')]);
		await w.run();
		expect(w.did).toEqual([
			'project-a', 'snapshots-a', 'sandbox a', 'mark a', 'forget a',
			'project-b', 'snapshots-b', 'sandbox b', 'mark b', 'forget b',
			'alarm', 'storage',
		]);
	});

	it('a repository that is not deleted keeps its project listed, and a repeat finishes', async () => {
		const w = world([hosted('a'), hosted('b')]);
		w.refuseRepository('project-b');
		await expect(w.run()).rejects.toThrow(/project-b was not deleted/);
		expect(w.projects.map((p) => p.id)).toEqual(['b']);
		expect(w.did).not.toContain('storage');
		w.refuseRepository();
		await w.run();
		expect(w.projects).toEqual([]);
		expect(w.did.at(-1)).toBe('storage');
	});

	it('a record that cannot be marked for deletion keeps its project listed, and a repeat finishes (#4379)', async () => {
		const w = world([hosted('a')]);
		w.refuseMark(true);
		await expect(w.run()).rejects.toThrow(/did not answer/);
		expect(w.projects.map((p) => p.id)).toEqual(['a']);
		w.refuseMark(false);
		await w.run();
		expect(w.projects).toEqual([]);
		expect(w.did).toContain('mark a');
	});

	it('leaves a team’s own GitHub repository alone', async () => {
		const w = world([{ id: 'a', repository: { kind: 'github', owner: 'acme', name: 'desk', branch: 'main' } as unknown as ProjectRepository } as never]);
		await w.run();
		expect(w.did).toEqual(['snapshots-a', 'sandbox a', 'mark a', 'forget a', 'alarm', 'storage']);
	});

	it('never runs beside a build, whichever came first, and lets builds in again after one that failed', async () => {
		const gate = new RemovalGate();
		let end!: () => void;
		const held = () => new Promise<void>((resolve) => { end = resolve; });
		const build = gate.build(held);
		expect(await gate.remove(async () => { throw new Error('ran beside a build'); })).toBe(false);
		expect(gate.building).toBe(true);
		end();
		await build;
		expect(gate.building).toBe(false);
		const removal = gate.remove(async () => { await held(); throw new Error('a repository was not deleted'); });
		expect(await gate.build(async () => 'built')).toBeNull();
		end();
		await expect(removal).rejects.toThrow(/not deleted/);
		expect(await gate.build(async () => 'built')).toBe('built');
	});
});

describe('what a removal would take, read and nothing else (#4379)', () => {
	it('names every repository it deletes, and a GitHub repository as kept', () => {
		expect(workspaceContents([
			{ id: 'a', slug: 'desk', chats: [{ id: 'c1' }, { id: 'c2' }], repository: { kind: 'artifacts', name: 'project-a' } as ProjectRepository, hostedBefore: { name: 'project-a0' } },
			{ id: 'b', slug: 'crm', repository: { kind: 'github', owner: 'acme', repo: 'crm', branch: 'main', directory: '.' } },
		])).toEqual([
			{ projectId: 'a', slug: 'desk', chats: 2, deleted: ['project-a', 'project-a0', 'snapshots-a'], kept: null },
			{ projectId: 'b', slug: 'crm', chats: 0, deleted: ['snapshots-b'], kept: 'acme/crm' },
		]);
	});
});

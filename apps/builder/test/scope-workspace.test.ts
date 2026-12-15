import type { ProjectRepository } from '@substrat-run/contracts';
import { describe, expect, it } from 'vitest';
import { deleteWorkspace, RemovalGate, studioAgentName } from '../src/scope-workspace.js';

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
		return {
			did,
			projects,
			refuseRepository: (name?: string) => { refuse = name; },
			run: () => deleteWorkspace([...projects], {
				repositories: { delete: async (name) => { if (name === refuse) throw new Error(`${name} was not deleted`); did.push(name); } },
				destroySandbox: async (p) => { did.push(`sandbox ${p.id}`); throw new Error('no such container'); },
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
		expect(w.did).toEqual(['project-a', 'snapshots-a', 'sandbox a', 'forget a', 'project-b', 'snapshots-b', 'sandbox b', 'forget b', 'alarm', 'storage']);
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

	it('leaves a team’s own GitHub repository alone', async () => {
		const w = world([{ id: 'a', repository: { kind: 'github', owner: 'acme', name: 'desk', branch: 'main' } as unknown as ProjectRepository } as never]);
		await w.run();
		expect(w.did).toEqual(['snapshots-a', 'sandbox a', 'forget a', 'alarm', 'storage']);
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

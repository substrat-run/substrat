import { afterEach, expect, it, vi } from 'vitest';
import type { Workspace } from '@substrat-run/builder-workspace/edge';
import { BuilderAgent } from '../src/agent.js';

// Drive the agent's real waitUntil task and turn loop. Pause each external
// operation in turn until the access timer has observed denial.
const fixture = vi.hoisted(() => ({
	hit: async (_stage: string) => {},
	sandbox: {} as unknown,
	repair: false,
	parking: false,
	meter: vi.fn(),
}));
vi.mock('cloudflare:workers', () => ({
	DurableObject: class { constructor(readonly ctx: unknown, readonly env: unknown) {} },
	RpcTarget: class {}, WorkerEntrypoint: class {}, env: {},
}));
vi.mock('@cloudflare/sandbox', () => ({ getSandbox: () => fixture.sandbox, Sandbox: class {} }));
vi.mock('../src/metering.js', () => ({ reportTurnUsage: fixture.meter }));
vi.mock('../src/providers-worker.js', () => ({ resolveModelHosted: () => ({}) }));
vi.mock('../src/record.js', () => ({
	TurnRecord: { open: async () => { await fixture.hit('record'); return null; } },
	digestOf: async () => 'digest',
}));
vi.mock('../src/phase.js', async (original) => ({
	...await original<typeof import('../src/phase.js')>(),
	SKILL_MANIFEST: [{ file: 'skill' }], skillsForPhase: () => [],
	detectPhase: async () => { await fixture.hit('phase'); return 'scaffold'; },
	buildContext: async () => { await fixture.hit('context'); return ''; },
}));
vi.mock('../src/setup.js', () => ({
	layProject: async (ws: Workspace) => {
		await fixture.hit('template');
		await ws.writeFile('file', 'content');
		await ws.exec('install');
		await ws.exec('generate');
		return true;
	},
}));
vi.mock('@substrat-run/builder-generator', async (original) => ({
	...await original<typeof import('@substrat-run/builder-generator')>(),
	AiSdkGenerator: class {
		passes = 0;
		async *run({ signal }: { signal: AbortSignal }) {
			await fixture.hit(this.passes++ ? (fixture.repair ? 'repair' : 'continuation') : 'model');
			if (signal.aborted) {
				yield { type: 'project-named', name: 'discarded' };
				yield { type: 'usage', inputTokens: 7, outputTokens: 3 };
				return;
			}
			await fixture.hit('retry delay');
			if (signal.aborted) return;
			if (!fixture.repair) yield { type: 'truncated' };
		}
	},
}));
vi.mock('@substrat-run/builder-workspace/edge', async (original) => ({
	...await original<typeof import('@substrat-run/builder-workspace/edge')>(),
	workspaceBrief: async () => { await fixture.hit('brief'); return ''; },
	snapshotWorkspace: async () => {
		await fixture.hit('snapshot');
		return { files: fixture.parking ? { edited: 'saved' } : {}, skipped: [] };
	},
	runTurn: async (ws: Workspace) => {
		await ws.exec('gate');
		await ws.exec('commit');
		return { model: { status: 'absent' }, gates: { ok: !fixture.repair, results: fixture.repair ? [{ name: 'typecheck', status: 'failed', output: 'failure' }] : [] }, commit: 'tip', changedFiles: ['file'] };
	},
}));

afterEach(() => { vi.useRealTimers(); });
it.each([
	'record', 'repository', 'fresh clone', 'restore', 'read', 'checkout', 'phase', 'template', 'write', 'install', 'generate',
	'skill', 'context', 'brief', 'model', 'retry delay', 'repair', 'snapshot', 'continuation', 'gate', 'commit',
	'write-access', 'credential', 'push', 'commit snapshot', 'final state', 'after reset', 'parking failure', 'stop',
])('stops new work when access is lost during %s', async (stage) => {
	vi.useFakeTimers();
	fixture.meter.mockReset().mockResolvedValue(undefined);
	fixture.repair = stage === 'repair';
	fixture.parking = stage === 'after reset' || stage === 'parking failure';
	const events: string[] = [];
	const headers = { 'x-substrat-tenant': 'team', 'x-substrat-actor': 'login' };
	const request = (path: string) => new Request('https://agent/api/' + path, {
		method: 'POST', headers, body: JSON.stringify({ message: 'build' }),
	});
	let interrupted = false;
	fixture.hit = async (name) => {
		events.push(name);
		if (interrupted || name !== (stage === 'stop' ? 'model' : stage)) return;
		interrupted = true;
		if (stage === 'stop') await agent.fetch(request('abort'));
		else await vi.advanceTimersByTimeAsync(30_000);
		if (name === 'brief' || name === 'template') throw new Error('interrupted');
	};
	const kept = new Map<string, unknown>();
	const outgoing = { id: 'outgoing', branch: 'builder/outgoing', title: 'Outgoing' };
	const chat = { id: 'chat', branch: 'builder/chat', title: 'Chat' };
	kept.set('source-registry', { currentId: 'p', projects: [{
		id: 'p', slug: 'team/app', name: 'App', directory: '.', dir: 'app',
		repository: { kind: 'artifacts', name: 'repo', branch: 'main' }, currentChatId: chat.id, chats: [chat, outgoing],
	}] });
	const tree = new Map([['deleted', 'old']]);
	if (fixture.parking) tree.set('edited', 'saved');
	let fresh = stage === 'fresh clone' || stage === 'restore';
	if (stage === 'restore') kept.set('snapshot:chat', JSON.stringify({ work: true, files: { first: 'one', second: 'two' } }));
	const storage = {
		get: async (key: string) => structuredClone(kept.get(key)),
		put: async (key: string, value: unknown) => {
			if (key.startsWith('state:')) await fixture.hit('final state');
			if (key.startsWith('source-registry') && events.includes('final state')) events.push('registry write');
			if (stage === 'parking failure' && key === 'snapshot:outgoing') {
				interrupted = true;
				throw new Error('storage unavailable');
			}
			if (key.startsWith('snapshot:')) events.push('snapshot write');
			kept.set(key, structuredClone(value));
		},
		delete: async (key: string) => kept.delete(key),
	};
	let pushed = false;
	let credentials = 0;
	fixture.sandbox = {
		exec: async (cmd: string) => {
			if (fixture.parking && cmd.includes('symbolic-ref')) return { exitCode: 0, stdout: outgoing.branch, stderr: '' };
			if (fixture.parking && cmd.includes('status --porcelain')) return { exitCode: 0, stdout: tree.has('edited') ? 'dirty' : '', stderr: '' };
			if (cmd.includes('reset -q --hard')) { events.push('reset'); tree.delete('edited'); }
			if (fixture.parking && !interrupted && cmd.includes("'ls-remote'")) await fixture.hit('after reset');
			if (cmd.startsWith('test -d') && fresh) return { exitCode: 1, stdout: '', stderr: '' };
			if (cmd.includes("'clone'")) { fresh = false; await fixture.hit('fresh clone'); }
			if (cmd.includes('git ls-files')) return { exitCode: 0, stdout: 'deleted', stderr: '' };
			if (cmd.includes("rm -f -- 'deleted'")) tree.delete('deleted');
			if (cmd.startsWith('rm -f ')) credentials--;
			if (cmd.startsWith('git check-ref-format')) await fixture.hit('checkout');
			if (['install', 'generate', 'gate', 'commit'].includes(cmd)) await fixture.hit(cmd);
			if (cmd.includes("'push'")) { await fixture.hit('push'); pushed = true; }
			return { exitCode: 0, stdout: cmd.includes('symbolic-ref') ? chat.branch : cmd.includes('rev-parse') ? 'tip' : '', stderr: '' };
		},
		mkdir: async () => {},
		readFile: async (path: string) => {
			if (path.endsWith('/skill')) await fixture.hit('skill');
			return tree.get(path.split('/').at(-1)!) ?? 'skill';
		},
		writeFile: async (path: string, value: string) => {
			if (!path.startsWith('/tmp/')) {
				tree.set(path.split('/').at(-1)!, value);
				await fixture.hit(stage === 'restore' ? 'restore' : 'write');
			} else {
				credentials++;
				if (events.includes('write-access')) await fixture.hit('credential');
			}
		},
	};
	const tasks: Promise<unknown>[] = [];
	const agent = new BuilderAgent({ storage, waitUntil: (task: Promise<unknown>) => tasks.push(task) } as never, {
		STUDIO_ACCESS: { allowed: async () => false },
		ARTIFACTS: { get: async () => {
			await fixture.hit('repository');
			return {
				info: async () => ({ remote: 'https://test.artifacts.cloudflare.net/repo' }),
				createToken: async (scope: string) => { await fixture.hit(scope === 'write' ? 'write-access' : 'read'); return { plaintext: 'fixture' }; },
				[Symbol.dispose]: () => {},
			};
		} },
	} as never);
	const hit = fixture.hit;
	fixture.hit = (name) => hit(pushed && name === 'snapshot' ? 'commit snapshot' : name);
	const response = await agent.fetch(request('turn'));
	const drain = response.text().catch(() => '');
	await Promise.all(tasks);
	await drain;
	expect(interrupted, events.join(', ')).toBe(true);
	expect(credentials).toBe(0);
	expect(vi.getTimerCount()).toBe(0);
	if (stage === 'parking failure') {
		expect(events).not.toContain('reset');
		expect(tree.get('edited')).toBe('saved');
		expect(kept.has('recovering:outgoing')).toBe(false);
		return;
	}
	if (stage === 'model') {
		expect(fixture.meter).toHaveBeenCalledExactlyOnceWith(expect.anything(), expect.objectContaining({ inputTokens: 7, outputTokens: 3 }));
		expect(kept.get('source-registry')).toMatchObject({ projects: [{ name: 'App' }] });
	}
	if (stage === 'stop') {
		expect(events).toContain('push');
		expect(events).not.toContain('continuation');
	} else {
		expect(events.slice(events.indexOf(stage) + 1)).toEqual([]);
		if (stage === 'push' || stage === 'commit snapshot') expect(kept.has('snapshot:chat')).toBe(false);
	}
	if (stage === 'after reset') {
		expect(events).toContain('reset');
		expect(tree.has('edited')).toBe(false);
		expect(kept.get('recovering:outgoing')).toBe(true);
		const registry = kept.get('source-registry') as { projects: { currentChatId: string }[] };
		registry.projects[0]!.currentChatId = outgoing.id;
		const next = await agent.fetch(request('turn'));
		const body = next.text();
		await Promise.all(tasks);
		await body;
		expect(tree.get('edited')).toBe('saved');
		expect(kept.has('recovering:outgoing')).toBe(false);
	}
	if (stage === 'restore') {
		expect(events).not.toContain('phase');
		expect(tree).toEqual(new Map([['deleted', 'old'], ['first', 'one']]));
		expect(kept.get('recovering:chat')).toBe(true);
		// Reopen on the same sandbox and branch without another clone.
		const next = await agent.fetch(request('turn'));
		const body = next.text();
		await Promise.all(tasks);
		await body;
		expect(events.filter((e) => e === 'fresh clone')).toHaveLength(1);
		expect(tree.get('first')).toBe('one');
		expect(tree.get('second')).toBe('two');
		expect(tree.has('deleted')).toBe(false);
		expect(kept.has('recovering:chat')).toBe(false);
	}
});

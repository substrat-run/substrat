import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, it, onTestFinished, vi } from 'vitest';
import { BUILD_COMMAND_TIMEOUT_MS } from '../src/build-queue.js';
import { BuilderAgent } from '../src/agent.js';

const fixture = vi.hoisted(() => ({ sandbox: {} as unknown, next: vi.fn() }));
vi.mock('cloudflare:workers', () => ({
	DurableObject: class { constructor(readonly ctx: unknown, readonly env: unknown) {} },
	RpcTarget: class {}, WorkerEntrypoint: class {}, env: {},
}));
vi.mock('@cloudflare/sandbox', () => ({ getSandbox: () => fixture.sandbox, Sandbox: class {} }));
vi.mock('../src/providers-worker.js', () => ({ resolveModelHosted: () => ({}) }));
vi.mock('../src/record.js', () => ({ TurnRecord: { open: async () => null } }));
vi.mock('../src/phase.js', async (original) => ({
	...await original<typeof import('../src/phase.js')>(), detectPhase: fixture.next,
}));
afterEach(() => { vi.useRealTimers(); });

const scenarios = [
	{ name: 'existing chat', stages: ['clone', 'fetch', 'checkout', 'restore', 'deletion'] },
	{ name: 'empty base', stages: ['lookup', 'orphan', 'restore'] },
	{ name: 'dirty switch', stages: ['park', 'reset', 'lookup', 'fetch', 'checkout', 'restore', 'deletion'] },
];
const cases = scenarios.flatMap(({ name, stages }) => stages.flatMap(stage =>
	['deny', 'crash'].map(failure => ({ name, stage, failure }))));
cases.push({ name: 'dirty switch', stage: 'rejected park', failure: 'crash' });
cases.push({ name: 'existing chat', stage: 'timeout', failure: 'crash' });
cases.push(...['before', 'after'].map(stage => ({ name: 'dirty switch', stage, failure: 'deny' })));

function workspace({ name, stage, failure }: typeof cases[number]) {
	vi.useFakeTimers();
	fixture.next.mockReset();
	const dir = mkdtempSync(join(tmpdir(), 'studio-prepare-'));
	onTestFinished(() => rmSync(dir, { recursive: true, force: true }));
	const remote = join(dir, 'remote.git');
	const root = join(dir, 'work');
	const local = (path: string) => path.replace('/workspace/projects/p', root).replace('/tmp/substrat-git-', dir + '/git-');
	const git = (...args: string[]) => execFileSync('git', args, { cwd: dir, stdio: 'pipe' });
	git('init', '-q', '--bare', '--initial-branch=main', remote);
	const dirty = name === 'dirty switch';
	const empty = name === 'empty base';
	for (const id of empty ? ['a'] : ['a', 'b']) {
		const seed = join(dir, id);
		git('init', '-q', '--initial-branch=builder/' + id, seed);
		writeFileSync(join(seed, id), 'original');
		writeFileSync(join(seed, 'deleted'), 'original');
		git('-C', seed, 'add', '.');
		git('-C', seed, '-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.test', 'commit', '-qm', 'seed');
		git('-C', seed, 'push', remote, 'HEAD');
	}
	if (name !== 'existing chat') git('clone', '-q', '-b', name === 'editor' ? 'builder/b' : 'builder/a', remote, root);
	if (dirty) {
		writeFileSync(join(root, 'a'), 'saved');
		rmSync(join(root, 'deleted'));
	}

	const kept = new Map<string, unknown>();
	const project = { id: 'p', dir: 'projects/p', directory: '.', name: 'Demo', slug: 'team/app',
		repository: { kind: 'artifacts', name: 'repo', branch: 'main' }, currentChatId: 'b',
		chats: ['a', 'b'].map(id => ({ id, branch: 'builder/' + id, title: id })) };
	kept.set('source-registry', { currentId: 'p', projects: [project] });
	const newChat = empty && stage !== 'restore';
	kept.set('snapshot:a', JSON.stringify({ work: true, files: { a: dirty ? 'older' : 'saved' } }));
	if (!newChat) kept.set('snapshot:b', JSON.stringify({ work: true, files: { b: 'saved' } }));

	let failed = false;
	let denied = false;
	let checks = 0;
	let rebuilds = 0;
	const interrupt = async (point: string) => {
		if (failed || point !== stage) return;
		failed = true;
		if (failure === 'crash') throw new Error('simulated container loss');
		denied = true;
		await vi.advanceTimersByTimeAsync(30_000);
	};
	const storage = {
		get: async (key: string) => structuredClone(kept.get(key)),
		put: async (key: string, value: unknown) => {
			if (key === 'snapshot:a') await interrupt('rejected park');
			kept.set(key, structuredClone(value));
			if (key === 'snapshot:a') await interrupt('park');
		},
		delete: async (key: string) => kept.delete(key),
	};
	const tasks: Promise<unknown>[] = [];
	const writes: string[] = [];
	fixture.sandbox = {
		exec: async (command: string, options: { cwd?: string }) => {
			if (/\b(commit|push|install|generate)\b/.test(command)) writes.push(command);
			const cmd = local(command).replace('https://fixture.artifacts.cloudflare.net/repo', remote);
			if (command.includes("'clone'") && stage === 'timeout' && !failed) {
				vi.setSystemTime(Date.now() + BUILD_COMMAND_TIMEOUT_MS + 1);
				await interrupt('timeout');
			}
			if (name === 'editor' && command.includes("'push'")) {
				if (stage === 'diverged') {
					const seed = join(dir, 'b');
					writeFileSync(join(seed, 'b'), 'concurrent');
					git('-C', seed, '-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.test', 'commit', '-qam', 'other writer');
					git('-C', seed, 'push', remote, 'HEAD');
				} else return { stdout: '', stderr: '', exitCode: 1 };
			}
			const result = spawnSync('/bin/sh', ['-c', cmd], { cwd: options.cwd ? local(options.cwd) : dir, encoding: 'utf8' });
			if (command.startsWith('rm -rf --')) rebuilds++;
			for (const [part, point] of [
				["'clone'", 'clone'], ["'fetch'", 'fetch'], ["'ls-remote'", 'lookup'],
				['reset -q', 'reset'], ['checkout -B', 'checkout'], ['--orphan', 'orphan'], ["rm -f -- 'deleted'", 'deletion'],
			] as const) if (command.includes(part)) await interrupt(point);
			return { stdout: result.stdout, stderr: result.stderr, exitCode: result.status };
		},
		listFiles: async (path: string) => readdirSync(local(path)),
		mkdir: async (path: string) => mkdirSync(local(path), { recursive: true }),
		readFile: async (path: string) => readFileSync(local(path), 'utf8'),
		writeFile: async (path: string, content: string) => {
			writeFileSync(local(path), content);
			if (path.endsWith('/b')) await interrupt('restore');
		},
	};
	const agent = new BuilderAgent({ storage, waitUntil: (p: Promise<unknown>) => tasks.push(p) } as never, {
		STUDIO_ACCESS: { allowed: async () => {
			checks++;
			if ((checks === 1 && stage === 'before') || (checks === 2 && stage === 'after')) failed = denied = true;
			return !denied;
		} },
		ARTIFACTS: { get: async () => ({
			info: async () => ({ remote: 'https://fixture.artifacts.cloudflare.net/repo' }),
			createToken: async (scope: string) => { if (scope !== 'read') writes.push(scope); return { plaintext: 'fixture' }; },
			[Symbol.dispose]: () => {},
		}) },
	} as never);
	const headers = { 'x-substrat-tenant': 'team', 'x-substrat-actor': 'login' };
	return { agent, headers, tasks, writes, dir, root, kept, project, newChat, git,
		get failed() { return failed; }, get rebuilds() { return rebuilds; }, allow: () => { denied = false; } };
}

it.each(['diverged', 'ahead'])('two file reads preserve an unpushed editor commit when the branch is %s', async stage => {
	const state = workspace({ name: 'editor', stage, failure: 'push' });
	const { agent, headers, root, git, kept } = state;
	const save = await agent.fetch(new Request('https://agent/api/file', {
		method: 'PUT', headers, body: JSON.stringify({ path: 'projects/p/b', content: 'unsent' }),
	}));
	expect(save.ok).toBe(false);
	const head = () => git('-C', root, 'rev-parse', 'HEAD').toString().trim();
	const commit = head();
	expect(git('-C', root, 'show', 'HEAD:b').toString()).toBe('unsent');
	for (let i = 0; i < 2; i++) {
		const read = await agent.fetch(new Request('https://agent/api/files', { headers }));
		expect(read.ok).toBe(stage === 'ahead');
		expect(head()).toBe(commit);
		expect(readFileSync(join(root, 'b'), 'utf8')).toBe('unsent');
		expect(kept.has('preparing:p')).toBe(false);
		expect(state.rebuilds).toBe(0);
	}
});

it.each(cases)('$failure during $stage of $name preserves both chats on retry', async ({ name, stage, failure }) => {
	const state = workspace({ name, stage, failure });
	const { agent, headers, tasks, writes, dir, root, kept, project, newChat } = state;
	const response = await agent.fetch(new Request('https://agent/api/turn', {
		method: 'POST', headers, body: JSON.stringify({ message: 'build' }),
	}));
	const drain = response.text().catch(() => '');
	await Promise.all(tasks);
	await drain;
	expect(state.failed).toBe(true);
	expect(fixture.next).not.toHaveBeenCalled();
	expect(writes).toEqual([]);
	const rebuild = failure === 'crash' && !stage.includes('park');
	expect(kept.has('preparing:p')).toBe(rebuild);
	expect(readdirSync(dir).filter(f => f.startsWith('git-'))).toEqual([]);
	if (stage === 'rejected park') {
		expect(readFileSync(join(root, 'a'), 'utf8')).toBe('saved');
		expect(kept.get('snapshot:a')).toContain('older');
	}
	if (rebuild) {
		mkdirSync(root, { recursive: true });
		writeFileSync(join(root, 'partial'), 'must never be parked');
	}
	state.allow();
	for (const id of ['b', 'a', 'b']) {
		const registry = kept.get('source-registry') as { projects: typeof project[] };
		registry.projects[0]!.currentChatId = id;
		const read = await agent.fetch(new Request('https://agent/api/files', { headers }));
		expect(read.status).toBe(200);
		expect(kept.has('preparing:p')).toBe(false);
		const files = readdirSync(root).filter(f => f !== '.git');
		if (newChat && id === 'b') {
			expect(files).toEqual([]);
		} else {
			expect(files).toEqual([id]);
			expect(readFileSync(join(root, id), 'utf8')).toBe('saved');
		}
	}
	expect(state.rebuilds).toBe(rebuild ? 1 : 0);
}, 30_000);

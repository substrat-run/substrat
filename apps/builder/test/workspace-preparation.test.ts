import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, it, onTestFinished, vi } from 'vitest';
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
	{ name: 'empty base', stages: ['lookup', 'orphan', 'clean'] },
	{ name: 'dirty switch', stages: ['park', 'reset', 'lookup', 'fetch', 'checkout', 'restore', 'deletion'] },
];
const cases = scenarios.flatMap(({ name, stages }) => stages.map(stage => ({ name, stage })));
cases.push(...['before', 'after'].map(stage => ({ name: 'dirty switch', stage })));
cases.push({ name: 'refresh', stage: 'fast-forward' });

async function prepare(name: string, stage?: string) {
	vi.useFakeTimers();
	fixture.next.mockReset();
	const dir = mkdtempSync(join(tmpdir(), 'studio-prepare-'));
	onTestFinished(() => rmSync(dir, { recursive: true, force: true }));
	const remote = join(dir, 'remote.git');
	const root = join(dir, 'work');
	const local = (path: string) => path.replaceAll('/workspace/projects/p', root).replaceAll('/tmp/substrat-git-', dir + '/git-');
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
	if (name !== 'existing chat') git('clone', '-q', '-b', name === 'refresh' ? 'builder/b' : 'builder/a', remote, root);
	if (name === 'refresh') {
		const seed = join(dir, 'b');
		writeFileSync(join(seed, 'b'), 'updated');
		git('-C', seed, '-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.test', 'commit', '-qam', 'update');
		git('-C', seed, 'push', remote, 'HEAD');
	}
	if (dirty) {
		writeFileSync(join(root, 'a'), 'saved');
		writeFileSync(join(root, 'extra'), 'local');
	}

	const kept = new Map<string, unknown>();
	const project = { id: 'p', dir: 'projects/p', directory: '.', name: 'Demo', slug: 'team/app',
		repository: { kind: 'artifacts', name: 'repo', branch: 'main' }, currentChatId: 'b',
		chats: ['a', 'b'].map(id => ({ id, branch: 'builder/' + id, title: id })) };
	kept.set('source-registry', { currentId: 'p', projects: [project] });
	const newChat = empty;
	kept.set('snapshot:a', JSON.stringify({ work: true, files: { a: dirty ? 'older' : 'saved' } }));
	if (!newChat) kept.set('snapshot:b', JSON.stringify({ work: true, files: { b: 'saved' } }));

	let denied = false;
	let checks = 0;
	const interrupt = async (point: string) => {
		if (denied || point !== stage) return;
		denied = true;
		await vi.advanceTimersByTimeAsync(30_000);
	};
	const storage = {
		get: async (key: string) => structuredClone(kept.get(key)),
		put: async (key: string, value: unknown) => {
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
			const result = spawnSync('/bin/sh', ['-c', cmd], { cwd: options.cwd ? local(options.cwd) : dir, encoding: 'utf8' });
			for (const [part, point] of [
				["'clone'", 'clone'], ["'fetch'", 'fetch'], ["'ls-remote'", 'lookup'],
				['merge --ff-only', 'fast-forward'], ['reset -q', 'reset'], ['checkout -B', 'checkout'], ['symbolic-ref HEAD', 'orphan'], ['read-tree --empty', 'clean'], ["rm -f -- 'deleted'", 'deletion'],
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
			if ((checks === 1 && stage === 'before') || (checks === 2 && stage === 'after')) denied = true;
			return !denied;
		} },
		ARTIFACTS: { get: async () => ({
			info: async () => ({ remote: 'https://fixture.artifacts.cloudflare.net/repo' }),
			createToken: async (scope: string) => { if (scope !== 'read') writes.push(scope); return { plaintext: 'fixture' }; },
			[Symbol.dispose]: () => {},
		}) },
	} as never);
	const headers = { 'x-substrat-tenant': 'team', 'x-substrat-actor': 'login' };
	if (stage) {
		const response = await agent.fetch(new Request('https://agent/api/turn', {
			method: 'POST', headers, body: JSON.stringify({ message: 'build' }),
		}));
		const drain = response.text().catch(() => '');
		await Promise.all(tasks);
		await drain;
		expect(denied).toBe(true);
		expect(fixture.next).not.toHaveBeenCalled();
		expect(writes).toEqual([]);
	} else {
		// The file list runs the same preparation without a turn or its watcher.
		expect((await agent.fetch(new Request('https://agent/api/files', { headers }))).status).toBe(200);
	}
	expect(readdirSync(dir).filter(f => f.startsWith('git-'))).toEqual([]);
	const files = Object.fromEntries(readdirSync(root).filter(f => f !== '.git').map(f => [f, readFileSync(join(root, f), 'utf8')]));
	return {
		branch: git('-C', root, 'symbolic-ref', '--short', 'HEAD').toString().trim(),
		status: git('-C', root, 'status', '--porcelain').toString(),
		files,
		parked: JSON.parse(kept.get('snapshot:a') as string).files,
	};
}

it.each(cases)('denial during $stage of $name stops the turn without interrupting preparation', async ({ name, stage }) => {
	const tree = await prepare(name, stage);
	if (stage === 'before') {
		expect(tree.branch).toBe('builder/a');
		expect(tree.files).toMatchObject({ a: 'saved', extra: 'local' });
		expect(tree.parked).toEqual({ a: 'older' });
		return;
	}
	expect(tree).toEqual(await prepare(name));
	expect(tree.branch).toBe('builder/b');
	if (name === 'dirty switch') expect(tree.parked).toMatchObject({ a: 'saved', extra: 'local' });
	if (name === 'empty base') expect(tree.files).toEqual({});
	if (name === 'refresh') expect(tree.files.b).toBe('updated');
}, 30_000);

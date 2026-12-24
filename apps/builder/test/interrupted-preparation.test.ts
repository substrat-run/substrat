import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it, onTestFinished, vi } from 'vitest';
import { BuilderAgent } from '../src/agent.js';

// #4693: the process preparing a chat's branch can stop at any step while the sandbox's disk
// survives. Whatever the step, the next process must finish the switch: a chat's unsaved edits
// are never discarded, and opening a chat gives the same tree as an uninterrupted preparation.

const fixture = vi.hoisted(() => ({ sandbox: {} as unknown }));
vi.mock('cloudflare:workers', () => ({
	DurableObject: class { constructor(readonly ctx: unknown, readonly env: unknown) {} },
	RpcTarget: class {}, WorkerEntrypoint: class {}, env: {},
}));
vi.mock('@cloudflare/sandbox', () => ({ getSandbox: () => fixture.sandbox, Sandbox: class {} }));
vi.mock('../src/providers-worker.js', () => ({ resolveModelHosted: () => ({}) }));
vi.mock('../src/record.js', () => ({ TurnRecord: { open: async () => null } }));

/** Where a step is in a command, matched before the command runs. */
const STEPS = [
	["'clone'", 'clone'], ["'ls-remote'", 'lookup'], ["'fetch'", 'fetch'], ['reset -q', 'reset'],
	['checkout -B', 'checkout'], ['symbolic-ref HEAD', 'orphan'], ['read-tree --empty', 'clean'], ["rm -f -- 'deleted'", 'deletion'],
] as const;

const scenarios = {
	// On chat a with unsaved edits (one edit, one new file, one deletion), open a new chat b over
	// an empty base. `park-failed` is a parking write that fails while the process lives on.
	'dirty switch': ['park', 'park-failed', 'reset', 'lookup', 'orphan', 'clean'],
	// On chat b, open chat a, whose unsaved work is parked in its snapshot.
	reopen: ['lookup', 'fetch', 'checkout', 'restore', 'deletion'],
	// The same, on a sandbox whose disk went away.
	'fresh sandbox': ['clone', 'lookup', 'fetch', 'checkout', 'restore', 'deletion'],
	// On the base, which no chat owns, with a new file: open chat a, which carries it over.
	carried: ['lookup', 'fetch', 'checkout', 'restore', 'deletion'],
} as const;
type Scenario = keyof typeof scenarios;
const cases = Object.entries(scenarios).flatMap(([name, steps]) => steps.map((step) => ({ name: name as Scenario, step })));

const SAVED = { a: 'saved', extra: 'local' };

function world(name: Scenario | 'unpushed' | 'rejected push') {
	const dir = mkdtempSync(join(tmpdir(), 'studio-interrupted-'));
	onTestFinished(() => rmSync(dir, { recursive: true, force: true }));
	const remote = join(dir, 'remote.git');
	const root = join(dir, 'work');
	const git = (...args: string[]) => execFileSync('git', args, { cwd: dir, stdio: 'pipe', encoding: 'utf8' });
	const commit = (at: string, file: string, content: string) => {
		writeFileSync(join(at, file), content);
		git('-C', at, 'add', '.');
		git('-C', at, '-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.test', 'commit', '-qm', file);
	};
	git('init', '-q', '--bare', '--initial-branch=main', remote);
	// The base stays empty; each chat already pushed is seeded with two files.
	for (const id of name === 'dirty switch' ? ['a'] : ['a', 'b']) {
		const seed = join(dir, id);
		git('init', '-q', '--initial-branch=builder/' + id, seed);
		writeFileSync(join(seed, 'deleted'), 'original');
		commit(seed, id, 'original');
		git('-C', seed, 'push', '-q', remote, 'HEAD');
	}
	const kept = new Map<string, unknown>();
	const project = { id: 'p', dir: 'projects/p', directory: '.', name: 'Demo', slug: 'team/app',
		repository: { kind: 'artifacts', name: 'repo', branch: 'main' }, currentChatId: 'a',
		chats: ['a', 'b'].map((id) => ({ id, branch: 'builder/' + id, title: id })) };
	kept.set('source-registry', { currentId: 'p', projects: [project] });
	if (name === 'dirty switch') {
		git('clone', '-q', '-b', 'builder/a', remote, root);
		writeFileSync(join(root, 'a'), 'saved');
		writeFileSync(join(root, 'extra'), 'local');
		rmSync(join(root, 'deleted'));
		// An older park of a, which the unsaved edits on disk are newer than.
		kept.set('snapshot:a', JSON.stringify({ work: true, files: { a: 'older' } }));
	} else if (name === 'unpushed' || name === 'rejected push') {
		git('clone', '-q', '-b', 'builder/a', remote, root);
		// The turn's last mid-turn read, on the commit before its own and older than it.
		kept.set('snapshot:a', JSON.stringify({ work: true, head: git('-C', root, 'rev-parse', 'HEAD').trim(), files: { a: 'mid-turn', deleted: 'original' } }));
		writeFileSync(join(root, 'late'), 'late');
		commit(root, 'a', 'committed here');
		if (name === 'rejected push') {
			// Another writer moved the branch, so this commit's push was refused.
			commit(join(dir, 'a'), 'a', 'pushed elsewhere');
			git('-C', join(dir, 'a'), 'push', '-q', remote, 'HEAD');
		}
	} else {
		if (name === 'reopen') git('clone', '-q', '-b', 'builder/b', remote, root);
		if (name === 'carried') {
			git('-C', join(dir, 'a'), 'push', '-q', remote, 'HEAD:main');
			git('clone', '-q', '-b', 'main', remote, root);
			writeFileSync(join(root, 'notes'), 'mine');
		}
		kept.set('snapshot:a', JSON.stringify({ work: true, files: SAVED }));
	}
	const storage = {
		get: async (key: string) => structuredClone(kept.get(key)),
		put: async (key: string, value: unknown) => { kept.set(key, structuredClone(value)); },
		delete: async (key: string | string[]) => { for (const k of [key].flat()) kept.delete(k); },
	};

	/** A process that stops (every later call throws) before `step`, or fails only `park-failed`. */
	const process = (step?: string) => {
		let stopped = false;
		let reached = false;
		const at = async (point: string) => {
			if (stopped) throw new Error('process stopped');
			if (point !== step || reached) return;
			reached = true;
			if (point === 'park-failed') throw new Error('storage write failed');
			stopped = true;
			throw new Error('process stopped');
		};
		const local = (path: string) => path.replaceAll('/workspace/projects/p', root).replaceAll('/tmp/substrat-git-', dir + '/git-');
		let restoring = 0;
		fixture.sandbox = {
			exec: async (command: string, options?: { cwd?: string }) => {
				await at('');
				for (const [part, point] of STEPS) if (command.includes(part)) await at(point);
				const cmd = local(command).replace('https://fixture.artifacts.cloudflare.net/repo', remote);
				const r = spawnSync('/bin/sh', ['-c', cmd], { cwd: options?.cwd ? local(options.cwd) : dir, encoding: 'utf8' });
				return { stdout: r.stdout, stderr: r.stderr, exitCode: r.status };
			},
			listFiles: async (path: string) => readdirSync(local(path)),
			mkdir: async (path: string) => mkdirSync(local(path), { recursive: true }),
			readFile: async (path: string) => readFileSync(local(path), 'utf8'),
			writeFile: async (path: string, content: string) => {
				await at('');
				// The restore writes the parked files one by one: stop between the first and the second.
				if (!path.startsWith('/tmp/') && ++restoring === 2) await at('restore');
				writeFileSync(local(path), content);
			},
		};
		const agent = new BuilderAgent({ storage: {
			get: storage.get,
			put: async (key: string, value: unknown) => {
				await at('');
				if (key === 'snapshot:a') { await at('park'); await at('park-failed'); }
				await storage.put(key, value);
			},
			delete: async (key: string | string[]) => { await at(''); await storage.delete(key); },
		}, waitUntil: () => {} } as never, {
			STUDIO_ACCESS: { allowed: async () => true },
			ARTIFACTS: { get: async () => ({
				info: async () => ({ remote: 'https://fixture.artifacts.cloudflare.net/repo' }),
				createToken: async () => ({ plaintext: 'fixture' }),
				[Symbol.dispose]: () => {},
			}) },
		} as never);
		/** Select chat `id` and prepare it, as the file pane does; the status, or the throw. */
		const open = async (id: string): Promise<number | string> => {
			const registry = kept.get('source-registry') as { projects: { currentChatId: string }[] };
			registry.projects[0]!.currentChatId = id;
			const headers = { 'x-substrat-tenant': 'team', 'x-substrat-actor': 'login' };
			restoring = 0;
			return await agent.fetch(new Request('https://agent/api/files', { headers })).then((r) => r.status, (e: Error) => e.message);
		};
		return { open, reached: () => reached };
	};

	const tree = () => ({
		branch: git('-C', root, 'symbolic-ref', '--short', 'HEAD').trim(),
		files: Object.fromEntries(readdirSync(root).filter((f) => f !== '.git').map((f) => [f, readFileSync(join(root, f), 'utf8')])),
		staged: git('-C', root, 'diff', '--cached', '--name-only'),
	});
	return { process, tree, git, root, kept, remote };
}

it.each(cases)('a process stopped at $step of $name leaves a preparation the next one completes', async ({ name, step }) => {
	const w = world(name);
	const first = w.process(step);
	expect(await first.open(name === 'dirty switch' ? 'b' : 'a')).not.toBe(200);
	expect(first.reached()).toBe(true);

	// The next process, on the same disk and storage, opens a, then b, then a again.
	const next = w.process();
	const a = { branch: 'builder/a', files: name === 'carried' ? { ...SAVED, notes: 'mine' } : SAVED, staged: '' };
	const b = { branch: 'builder/b', files: name === 'dirty switch' ? {} : { b: 'original', deleted: 'original' }, staged: '' };
	expect(await next.open('a')).toBe(200);
	expect(w.tree()).toEqual(a);
	expect(await next.open('b')).toBe(200);
	expect(w.tree()).toEqual(b);
	expect(await next.open('a')).toBe(200);
	expect(w.tree()).toEqual(a);
}, 15_000);

const COMMITTED = { a: 'committed here', deleted: 'original', late: 'late' };

it.each(['unpushed', 'rejected push'] as const)('keeps a chat’s %s local commit, and its older mid-turn work off it, when the chat is opened again', async (name) => {
	const w = world(name);
	const local = w.git('-C', w.root, 'rev-parse', 'HEAD').trim();
	const p = w.process();
	expect(await p.open('b')).toBe(200);
	expect(await p.open('a')).toBe(200);
	expect(w.git('-C', w.root, 'rev-parse', 'HEAD').trim()).toBe(local);
	expect(w.tree()).toEqual({ branch: 'builder/a', files: COMMITTED, staged: '' });
	if (name === 'rejected push') return; // the next request on a diverged branch: not settled here
	expect(await p.open('a')).toBe(200);
	expect(w.tree()).toEqual({ branch: 'builder/a', files: COMMITTED, staged: '' });
}, 15_000);

it('puts a commit that went with a lost container back as work, from the snapshot saved before its push', async () => {
	const w = world('unpushed');
	const commit = w.git('-C', w.root, 'rev-parse', 'HEAD').trim();
	w.kept.set('snapshot:a', JSON.stringify({ work: true, head: commit, files: COMMITTED }));
	rmSync(w.root, { recursive: true, force: true });
	expect(await w.process().open('a')).toBe(200);
	expect(w.git('-C', w.root, 'rev-parse', 'HEAD').trim()).toBe(w.git('--git-dir', w.remote, 'rev-parse', 'builder/a').trim());
	expect(w.tree()).toEqual({ branch: 'builder/a', files: COMMITTED, staged: '' });
}, 15_000);

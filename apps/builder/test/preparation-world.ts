import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { onTestFinished } from 'vitest';
import { BuilderAgent } from '../src/agent.js';

/**
 * A project of two chats over a real bare remote, and agent processes that can stop at a named
 * step (#4693). A process is a new BuilderAgent on the same storage and disk, its sandbox the one
 * the test file's `@cloudflare/sandbox` mock reads from `globalThis.studioSandbox`.
 */

export /** Where a step is in a command, matched before the command runs. */
const STEPS = [
	["'clone'", 'clone'], ["'ls-remote'", 'lookup'], ["'fetch'", 'fetch'], ['reset -q', 'reset'],
	['checkout -B', 'checkout'], ['symbolic-ref HEAD', 'orphan'], ['read-tree --empty', 'clean'], ["rm -f -- 'deleted'", 'deletion'],
	['Merge the remote', 'merge'], [':refs/heads/builder/a-kept-', 'set-aside'], [":refs/heads/builder/a'", 'publish'],
] as const;

export const SAVED = { a: 'saved', extra: 'local' };
export const COMMITTED = { a: 'committed here', deleted: 'original', late: 'late' };

export type World = 'dirty switch' | 'reopen' | 'fresh sandbox' | 'carried' | 'unpushed' | 'rejected push' | 'pushed apart' | 'clean' | 'base moved';

export function world(name: World) {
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
	// The base stays empty; each chat already pushed is seeded with two files. With 'base moved',
	// only the base is, and neither chat has a branch of its own yet.
	for (const id of name === 'dirty switch' || name === 'base moved' ? ['a'] : ['a', 'b']) {
		const seed = join(dir, id);
		git('init', '-q', '--initial-branch=builder/' + id, seed);
		writeFileSync(join(seed, 'deleted'), 'original');
		commit(seed, id, 'original');
		git('-C', seed, 'push', '-q', remote, name === 'base moved' ? 'HEAD:main' : 'HEAD');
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
	} else if (name === 'clean') {
		git('clone', '-q', '-b', 'builder/a', remote, root);
	} else if (name === 'base moved') {
		// Nothing on disk and nothing stored: the chats start from the base when opened.
	} else if (name === 'unpushed' || name === 'rejected push' || name === 'pushed apart') {
		git('clone', '-q', '-b', 'builder/a', remote, root);
		// The turn's last mid-turn read, on the commit before its own and older than it.
		kept.set('snapshot:a', JSON.stringify({ work: true, head: git('-C', root, 'rev-parse', 'HEAD').trim(), files: { a: 'mid-turn', deleted: 'original' } }));
		writeFileSync(join(root, 'late'), 'late');
		commit(root, 'a', 'committed here');
		if (name !== 'unpushed') {
			// Another writer moved the branch, so this commit's push was refused: on the same
			// file, or apart from it.
			commit(join(dir, 'a'), name === 'rejected push' ? 'a' : 'other', 'pushed elsewhere');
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

	/**
	 * A process that stops (every later call throws) before `step`, or fails only `park-failed`.
	 * `<step>:refused` fails that step every time, as a refused push does, and the process lives on.
	 */
	const process = (step?: string) => {
		let stopped = false;
		let reached = false;
		const at = async (point: string) => {
			if (stopped) throw new Error('process stopped');
			if (point && step === `${point}:refused`) { reached = true; throw new Error('refused'); }
			if (point !== step || reached) return;
			reached = true;
			if (point === 'park-failed') throw new Error('storage write failed');
			stopped = true;
			throw new Error('process stopped');
		};
		const local = (path: string) => path.replaceAll('/workspace/projects/p', root).replaceAll('/tmp/substrat-git-', dir + '/git-');
		let restoring = 0;
		(globalThis as { studioSandbox?: unknown }).studioSandbox = {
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
				if (key === 'state:a') await at('notice');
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
		/** The current chat's whole tree as the editor loads it. */
		const snapshot = async (): Promise<Record<string, string>> => {
			const headers = { 'x-substrat-tenant': 'team', 'x-substrat-actor': 'login' };
			const r = await agent.fetch(new Request('https://agent/api/snapshot', { headers }));
			return ((await r.json()) as { files: Record<string, string> }).files;
		};
		return { open, snapshot, reached: () => reached };
	};

	const tree = () => ({
		branch: git('-C', root, 'symbolic-ref', '--short', 'HEAD').trim(),
		files: Object.fromEntries(readdirSync(root).filter((f) => f !== '.git').map((f) => [f, readFileSync(join(root, f), 'utf8')])),
		staged: git('-C', root, 'diff', '--cached', '--name-only'),
	});
	return { process, tree, git, root, kept, remote, dir, commit };
}

export function history(w: ReturnType<typeof world>): { role: string; text: string }[] {
	return (w.kept.get('state:a') as { history: { role: string; text: string }[] } | undefined)?.history ?? [];
}

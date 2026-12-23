/**
 * An accepted build whose container fails under it is started again by the platform, and one that
 * fails for its own reasons is not. The agent's real routes and alarm, over a stubbed container and
 * control plane: a release of the builder replaces the containers for minutes after its worker is
 * live, and a build started then met a container that could not take its source.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { BuilderAgent } from '../src/agent.js';
import { ACCEPTED_ATTEMPTS, ACCEPTED_HEARTBEAT_MS, ACCEPTED_PREFIX, ACCEPTED_RETRY_MS } from '../src/accepted-builds.js';
import { RECORD_PREFIX, type BuildRecord } from '../src/build-log.js';
import { BUILD_COMMAND_TIMEOUT_MS } from '../src/build-queue.js';

vi.mock('cloudflare:workers', () => ({
	DurableObject: class { constructor(readonly ctx: unknown, readonly env: unknown) {} },
	RpcTarget: class {}, WorkerEntrypoint: class {}, env: {},
}));
const containers = vi.hoisted(() => ({ exec: async (_name: string, _command: string): Promise<{ stdout: string; stderr: string; exitCode: number } | undefined> => undefined }));
vi.mock('@cloudflare/sandbox', () => ({
	Sandbox: class {},
	getSandbox: (_ns: unknown, name: string) => ({
		exec: async (command: string) => {
			const answer = await containers.exec(name, command);
			if (answer) return answer;
			// The runner left no refusal, and the checkout is a clean repository.
			if (command.includes('surface-refusal')) return { stdout: '', stderr: '', exitCode: 1 };
			return { stdout: command.includes('package.json') ? '{}' : command.includes('rev-parse') ? 'a'.repeat(40) : '', stderr: '', exitCode: 0 };
		},
		writeFile: async () => undefined,
		destroy: async () => undefined,
		readFile: async (path: string) => path.endsWith('index.json')
			? JSON.stringify({ parts: ['origin', 'manifest'].map((name) => ({ name, bytes: 2, chunks: 1 })), dataLoss: null })
			: btoa('{}'),
	}),
}));

const TENANT = '01J0000000000000000000000T';
const id = (n: number) => `01J000000000000000000000B${n}`;
const staging = (command: string) => command.startsWith('mkdir -p /build');
const lost = () => new Error('Network connection lost.');

function world(project?: object) {
	const kept = new Map<string, unknown>();
	if (project) kept.set('source-registry', { currentId: null, projects: [project] });
	let alarm: { at: number; timer: ReturnType<typeof setTimeout> } | null = null;
	let ringing: Promise<void> = Promise.resolve();
	const storage = {
		get: async (key: string) => structuredClone(kept.get(key)),
		put: async (key: string | Record<string, unknown>, value?: unknown) => {
			for (const [k, v] of typeof key === 'string' ? [[key, value] as const] : Object.entries(key)) kept.set(k, structuredClone(v));
		},
		delete: async (keys: string | string[]) => [keys].flat().filter((k) => kept.delete(k)).length,
		list: async ({ prefix }: { prefix: string }) => new Map([...kept].filter(([k]) => k.startsWith(prefix)).sort(([a], [b]) => (a < b ? -1 : 1)).map(([k, v]) => [k, structuredClone(v)])),
		sync: async () => undefined,
		getAlarm: async () => alarm?.at ?? null,
		// One alarm at a time, the last one set, rung when it is due and never while it is being handled.
		setAlarm: async (at: number) => {
			clearTimeout(alarm?.timer);
			alarm = { at, timer: setTimeout(() => { alarm = null; ringing = ringing.then(() => agent.alarm()); }, Math.max(0, at - Date.now())) };
		},
	};
	const repository = { name: 'project-1', remote: 'https://acct.artifacts.cloudflare.net/project-1.git' };
	const published: string[] = [];
	const env = {
		Sandbox: {},
		ARTIFACTS: { create: async () => repository, get: async () => ({ info: async () => repository, createToken: async () => ({ plaintext: 'token' }), [Symbol.dispose]: () => undefined }) },
		CONTROL_PLANE_SVC: { fetch: async (url: string) => {
			const release = /\/builds\/([^/]+)\/release$/.exec(url);
			if (url.endsWith('/api/source/github-access')) return Response.json({ remote: 'https://github.com/acme/todo.git', token: 'token' });
			if (!release) return new Response(null, { status: 404 });
			published.push(release[1]!);
			return Response.json({ id: `version-of-${release[1]}`, admission: 'admitted' });
		} },
	};
	const agent: BuilderAgent = new BuilderAgent({ storage } as never, env as never);
	return {
		published,
		record: (n: number) => kept.get(`${RECORD_PREFIX}${id(n)}`) as BuildRecord,
		stored: () => [...kept.keys()].filter((k) => k.startsWith(ACCEPTED_PREFIX)).length,
		accept: async (n: number) => {
			const answer = await agent.fetch(new Request('https://builder/internal/builds', {
				method: 'POST', headers: { 'content-type': 'application/json', 'x-substrat-tenant': TENANT, 'x-substrat-build-id': id(n) },
				body: JSON.stringify({ slug: 'todo', request: { version: '1.0.0', snapshot: { directory: '.', files: [{ path: 'package.json', base64: btoa('{}') }] } } }),
			}));
			expect(answer.status).toBe(202);
		},
		waitedFor: (n: number) => agent.fetch(new Request('https://builder/internal/build', {
			method: 'POST', headers: { 'content-type': 'application/json', 'x-substrat-tenant': TENANT, 'x-substrat-build-id': id(n) },
			body: JSON.stringify({ slug: 'todo', request: { version: '1.0.0', revision: 'a'.repeat(40) } }),
		})),
		/** Lets `ms` pass, the object's alarm ringing in it. */
		pass: (ms: number) => vi.advanceTimersByTimeAsync(ms),
	};
}

/** Every wait between starts, with room for the alarm that notices each. */
const ALL_WAITS = ACCEPTED_RETRY_MS.reduce((a, b) => a + b, 0) + 4 * ACCEPTED_HEARTBEAT_MS;

describe('an accepted build whose container fails under it', () => {
	beforeEach(() => {
		vi.useFakeTimers();
		for (const level of ['error', 'log', 'warn'] as const) vi.spyOn(console, level).mockImplementation(() => {});
	});
	afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });

	it('is started again when it stops while its source is staged, and is published once', async () => {
		let starts = 0;
		containers.exec = async (_name, command) => {
			if (staging(command) && ++starts === 1) throw lost();
			return undefined;
		};
		const w = world();
		await w.accept(1);
		await w.pass(1);
		// Its pusher reads a build that is still going on, and staff read what stopped it.
		expect(w.record(1)).toMatchObject({ outcome: 'building', interruption: 'Error: Network connection lost.' });
		await w.pass(ALL_WAITS);
		expect(w.record(1)).toMatchObject({ outcome: 'built', published: { versionId: `version-of-${id(1)}` } });
		expect(w.record(1).steps.map((s) => s.step)).toContain(`start again after the build stopped (attempt 2 of ${ACCEPTED_ATTEMPTS})`);
		expect(w.published).toEqual([id(1)]);
		expect(w.stored()).toBe(0);
	});

	it('is started again after its source was saved, for a project on GitHub too', async () => {
		let installs = 0;
		const saved = new Set<string>();
		containers.exec = async (_name, command) => {
			if (command.includes('pnpm install') && ++installs === 1) throw lost();
			const push = /'(\+?)HEAD:(refs\/heads\/builds\/\w+)'/.exec(command);
			// As Git does: the next start's commit is not a descendant of the one the lost start pushed.
			if (push && !push[1] && saved.has(push[2]!)) return { stdout: '', stderr: 'non-fast-forward', exitCode: 1 };
			if (push) saved.add(push[2]!);
			return undefined;
		};
		const w = world({ id: 'project-1', name: 'Todo', slug: 'todo', directory: '.', dir: '', repository: { kind: 'github', owner: 'acme', repo: 'todo', branch: 'main', directory: '.' } });
		await w.accept(1);
		await w.pass(ALL_WAITS);
		expect(w.record(1)).toMatchObject({ outcome: 'built' });
		expect([installs, [...saved], w.published]).toEqual([2, [`refs/heads/builds/${id(1)}`], [id(1)]]);
	});

	it('is given up after its last start, minutes after the first, with what stopped it kept for staff', async () => {
		const starts: number[] = [];
		containers.exec = async (_name, command) => {
			if (!staging(command)) return undefined;
			starts.push(Date.now());
			throw lost();
		};
		const w = world();
		await w.accept(1);
		await w.pass(60 * 60_000);
		expect(starts).toHaveLength(ACCEPTED_ATTEMPTS);
		// A rollout of the containers was seen to last over three minutes: three quick starts would all meet it.
		expect(starts.at(-1)! - starts[0]!).toBeGreaterThan(5 * 60_000);
		expect(w.record(1)).toMatchObject({ outcome: 'interrupted', interruption: expect.stringMatching(/stopped before it finished, 3 times.*Network connection lost/) });
		expect(w.published).toEqual([]);
		expect(w.stored()).toBe(0);
	});

	it.each([
		['a command that fails', async () => ({ stdout: '', stderr: 'error TS2322: not assignable', exitCode: 2 }), /TS2322/],
		['a command that runs out of time', async () => {
			await new Promise((resolve) => setTimeout(resolve, BUILD_COMMAND_TIMEOUT_MS));
			throw new Error('Command timeout');
		}, /ran past its 10-minute limit/],
	])('fails at once, in its own words, on %s', async (_what, install, sentence) => {
		let installs = 0;
		containers.exec = async (_name, command) => (command.includes('pnpm install') ? (installs++, install()) : undefined);
		const w = world();
		await w.accept(1);
		await w.pass(BUILD_COMMAND_TIMEOUT_MS + 1);
		expect(w.record(1)).toMatchObject({ outcome: 'failed', detail: expect.stringMatching(sentence) });
		await w.pass(60 * 60_000);
		expect(installs).toBe(1);
	});

	it('keeps its place: a newer push of the same app, accepted or waited for, is not built before it', async () => {
		let starts = 0;
		containers.exec = async (name, command) => {
			if (name === `build:${id(1)}` && staging(command) && ++starts === 1) throw lost();
			return undefined;
		};
		const w = world();
		await w.accept(1);
		await w.accept(2);
		await w.pass(1);
		const waited = w.waitedFor(3).then(() => w.published.push(id(3)));
		await w.pass(ALL_WAITS);
		await waited;
		expect(w.published).toEqual([id(1), id(2), id(3)]);
	});

	it('and those behind it build in the order they came, whichever way each was asked for', async () => {
		containers.exec = async (name, command) => {
			if (name === `build:${id(1)}` && command.includes('pnpm install')) await new Promise((resolve) => setTimeout(resolve, 10_950));
			return undefined;
		};
		const w = world();
		await w.accept(1);
		await w.pass(1);
		const waited: Promise<unknown>[] = [];
		// Told apart by when each looks again: the later one does first after build 1 ends, and the alarm before both.
		await w.pass(899);
		waited.push(w.waitedFor(2).then(() => w.published.push(id(2))));
		await w.pass(100);
		waited.push(w.waitedFor(3).then(() => w.published.push(id(3))));
		await w.pass(100);
		await w.accept(4);
		await w.pass(60_000);
		await Promise.all(waited);
		expect(w.published).toEqual([id(1), id(2), id(3), id(4)]);
		// The last is started as its turn comes, not when the alarm next happens to ring.
		expect(Date.parse(w.record(4).steps.at(-1)!.startedAt) - Date.parse(w.record(1).steps[0]!.startedAt)).toBeLessThan(15_000);
	});
});

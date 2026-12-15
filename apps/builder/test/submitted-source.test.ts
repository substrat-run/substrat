/** What overlapping pushes of one tenant cost its one builder agent in memory (submitted-source.ts). */
import { setFlagsFromString } from 'node:v8';
import { runInNewContext } from 'node:vm';
import { sourceBuildRequest } from '@substrat-run/contracts';
import { describe, expect, it, onTestFinished, vi } from 'vitest';
import { BuilderAgent } from '../src/agent.js';
import { RECORD_PREFIX, type BuildRecord } from '../src/build-log.js';
import { MemoryTurns, MEMORY_TURN_MS, stageSnapshot } from '../src/submitted-source.js';

vi.mock('cloudflare:workers', () => ({
	DurableObject: class { constructor(readonly ctx: unknown, readonly env: unknown) {} },
	RpcTarget: class {}, WorkerEntrypoint: class {}, env: {},
}));
/** The build containers, by the name the agent gives them. */
const containers = vi.hoisted(() => ({ open: (_name: string): unknown => undefined }));
vi.mock('@cloudflare/sandbox', () => ({ getSandbox: (_ns: unknown, name: string) => containers.open(name), Sandbox: class {} }));

const TENANT = '01J0000000000000000000000T';
const REVISION = 'a'.repeat(40);
const buildId = (n: number) => `01J000000000000000000000B${n}`;
const ok = { stdout: '', stderr: '', exitCode: 0 };

function agent(artifacts: unknown) {
	const kept = new Map<string, unknown>();
	const storage = {
		get: async (key: string) => kept.get(key),
		put: async (key: string, value: unknown) => void kept.set(key, value),
		delete: async (keys: string | string[]) => [keys].flat().filter((k) => kept.delete(k)).length,
		list: async () => new Map(), getAlarm: async () => null, setAlarm: async () => undefined,
	};
	return { builder: new BuilderAgent({ storage } as never, { ARTIFACTS: artifacts, Sandbox: {} } as never), kept };
}

it('reads repository metadata from the registry without opening a project or requesting access', async () => {
	const { builder, kept } = agent({});
	const registry = {
		currentId: null,
		projects: [
			{ slug: 'acme/todo', id: 'one', repository: { kind: 'artifacts', remote: 'private', name: 'internal', branch: 'published' }, chats: [{ title: 'private' }] },
			{ slug: 'acme/demo', id: 'two', repository: { kind: 'github', owner: 'acme', repo: 'demo', branch: 'main', directory: 'app' } },
		],
	};
	kept.set('source-registry', registry);
	const result = await builder.fetch(new Request('https://builder/internal/project-repository?list=1', {
		headers: { 'x-substrat-tenant': TENANT },
	}));
	expect(await result.json()).toEqual([
		{ slug: 'acme/todo', status: { state: 'artifacts', projectId: 'one', branch: 'published' } },
		{ slug: 'acme/demo', status: { state: 'github', projectId: 'two', owner: 'acme', repo: 'demo', branch: 'main', directory: 'app' } },
	]);
	expect(registry.currentId).toBeNull();
});

/** An agent whose builds run to the end; `index` is called as a release's index is read. */
function buildsToTheEnd(index: () => Promise<void>) {
	const release: Record<string, string> = { 'index.json': JSON.stringify({ parts: ['origin', 'manifest'].map((name) => ({ name, bytes: 2, chunks: 1 })), dataLoss: null }) };
	containers.open = () => ({
		exec: async (cmd: string) => {
			// The runner left no refusal, and the checkout is a clean repository at REVISION.
			if (cmd.includes('surface-refusal')) return { ...ok, exitCode: 1 };
			return { ...ok, stdout: cmd.includes('package.json') ? '{}' : cmd.includes('rev-parse') ? REVISION : '' };
		},
		writeFile: async () => undefined, destroy: async () => undefined,
		readFile: async (path: string) => {
			if (path.endsWith('index.json')) await index();
			return release[path.split('/').at(-1)!] ?? btoa('{}');
		},
	});
	const repository = { name: 'project-1', remote: 'https://acct.artifacts.cloudflare.net/project-1.git' };
	return agent({
		create: async () => repository,
		get: async () => ({ info: async () => repository, createToken: async () => ({ plaintext: 'token' }), [Symbol.dispose]: () => undefined }),
	});
}

/** A build request whose body says when it is first read. */
function push(n: number, build: object, read: () => void | Promise<void>): Request {
	let body: Uint8Array | undefined = new TextEncoder().encode(JSON.stringify({ slug: 'todo', request: { version: '1.0.0', ...build } }));
	const request = new Request('https://builder/internal/build', {
		method: 'POST',
		headers: { 'x-substrat-tenant': TENANT, 'x-substrat-build-id': buildId(n) },
		body: new ReadableStream({
			pull: async (c) => { await read(); c.enqueue(body); body = undefined; c.close(); },
		}, { highWaterMark: 0 }),
		duplex: 'half',
	} as RequestInit);
	const json = request.json.bind(request);
	return Object.assign(request, {
		json: async () => {
			const asked = await json() as { request: { snapshot?: object } };
			copied(asked.request.snapshot);
			return asked;
		},
	});
}

const source = (n: number) => ({ snapshot: { directory: '.', files: [{ path: 'package.json', base64: btoa('{}') }, { path: `push ${n}`, base64: '' }] } });

setFlagsFromString('--expose-gc');
const gc = runInNewContext('gc') as () => void;

/** Every copy of a push's source the agent was handed, as it was read and as it was parsed, by push. */
const copies = new Map<number, WeakRef<object>[]>();
const copied = (snapshot?: object) => {
	const n = Number(/push (\d)/.exec(JSON.stringify(snapshot ?? ''))?.[1]);
	if (snapshot && n) copies.set(n, [...(copies.get(n) ?? []), new WeakRef(snapshot)]);
};
/** The pushes whose source something still holds. A weak reference made or read in this job counts as held until the next. */
const alive = async () => {
	await new Promise((resolve) => setTimeout(resolve, 0));
	gc();
	return [...copies].filter(([, refs]) => refs.some((ref) => ref.deref())).map(([n]) => n);
};

describe('overlapping pushes of one tenant', () => {
	it('keep one source alive, not three: each is read in its turn and let go once it is on its container', async () => {
		const events: string[] = [];
		containers.open = (name) => ({
			exec: async (cmd: string) => {
				if (cmd.startsWith('cat ')) events.push(`staged ${name.at(-1)}, alive ${await alive()}`);
				return ok;
			},
			writeFile: async () => undefined, readFile: async () => '', destroy: async () => undefined,
		});
		// No build gets past the first one's checkout, so every other waits in the queue behind it.
		const { builder } = agent({ create: () => new Promise(() => undefined), get: () => new Promise(() => undefined) });
		// Wrapped by hand: a vitest spy keeps every result it returned, and so every source.
		const parse = sourceBuildRequest.safeParse;
		onTestFinished(() => { sourceBuildRequest.safeParse = parse; });
		sourceBuildRequest.safeParse = (value) => {
			const parsed = parse(value);
			copied(parsed.data?.snapshot);
			return parsed;
		};
		// The first to ask builds a pinned revision: it has no source to hand over, so its turn ends as it queues.
		void builder.fetch(push(0, { revision: REVISION }, () => events.push('read 0')));
		for (const n of [1, 2, 3]) void builder.fetch(push(n, source(n), () => events.push(`read ${n}`)));
		await vi.waitFor(() => expect(events).toHaveLength(7), 20_000);
		expect(events).toEqual(['read 0', 'read 1', 'staged 1, alive 1', 'read 2', 'staged 2, alive 2', 'read 3', 'staged 3, alive 3']);
		expect([...copies.values()].map((refs) => refs.length)).toEqual([2, 2, 2]);
		// All three now wait for the build queue, and none of them holds its source there.
		expect(await alive()).toEqual([]);
	}, 60_000);

	it('are not read while a release is collected', async () => {
		const events: string[] = [];
		let collected!: () => void;
		const reading = new Promise<void>((resolve) => { collected = resolve; });
		const { builder } = buildsToTheEnd(async () => {
			events.push('collecting');
			await reading;
			events.push('collected');
		});
		const built = builder.fetch(push(1, source(1), () => events.push('read 1')));
		await vi.waitFor(() => expect(events).toContain('collecting'), 20_000);
		const next = builder.fetch(push(2, source(2), () => events.push('read 2')));
		await new Promise((resolve) => setTimeout(resolve, 20));
		collected();
		expect((await built).status).toBe(200);
		await next;
		expect(events.slice(0, 4)).toEqual(['read 1', 'collecting', 'collected', 'read 2']);
	}, 60_000);

	it('do not add the wait for them to the time a build is metered for', async () => {
		let later = 0;
		const now = Date.now;
		const clock = vi.spyOn(Date, 'now').mockImplementation(() => now() + later);
		onTestFinished(() => clock.mockRestore());
		const { builder, kept } = buildsToTheEnd(async () => undefined);
		const step = () => (kept.get(`${RECORD_PREFIX}${buildId(1)}`) as BuildRecord | undefined)?.steps.at(-1)?.step;
		let sent!: () => void;
		const sending = new Promise<void>((resolve) => { sent = resolve; });
		const built = builder.fetch(push(1, source(1), () => undefined));
		// The second push has the turn and is still sending when the first comes to collect its release.
		const next = builder.fetch(push(2, source(2), () => sending));
		await vi.waitFor(() => expect(step()).toBe('collect the release'), 20_000);
		await new Promise((resolve) => setTimeout(resolve, 20));
		later = 600_000;
		sent();
		const result = JSON.parse((await (await built).formData()).get('buildResult') as string);
		expect(result.usage.ms).toBeLessThan(later / 2);
		await next;
	}, 60_000);
});

describe('a turn', () => {
	it('that is never given back ends by itself, and the order asked is kept', async () => {
		expect(MEMORY_TURN_MS).toBe(60_000);
		const turns = new MemoryTurns(20);
		const order: number[] = [];
		await turns.take(); // never ended: a client that stopped sending
		await Promise.all([1, 2].map(async (n) => { const end = await turns.take(); order.push(n); end(); end(); }));
		expect(order).toEqual([1, 2]);
	});
});

describe('a staged snapshot', () => {
	it('is the exact JSON of the tree, in bounded parts that never split a surrogate pair', async () => {
		const files = new Map<string, string>();
		const longest: number[] = [];
		// A sandbox's disk holds UTF-8, where half a surrogate pair becomes U+FFFD.
		const asWritten = (text: string) => new TextDecoder().decode(new TextEncoder().encode(text));
		const sandbox = {
			writeFile: async (path: string, content: string) => { longest.push(content.length); files.set(path, asWritten(content)); },
			exec: async (cmd: string) => {
				const [, from, to] = /^cat (.+) > '([^']+)' && rm -f /.exec(cmd)!;
				const parts = [...from!.matchAll(/'([^']*)'/g)].map((m) => m[1]!);
				files.set(to!, parts.map((p) => files.get(p)!).join(''));
				for (const p of parts) files.delete(p);
				return ok;
			},
		};
		const snapshot = {
			files: Array.from({ length: 40 }, (_, i) => ({ path: `src/𝔣"${i}.ts`, base64: btoa(`export const v${i} = ${i};`), executable: i % 2 === 0, sha256: undefined })),
			directory: '.',
		};
		for (const part of [7, 8, 500, 1_000_000]) {
			longest.length = 0;
			await stageSnapshot(sandbox as never, '/build/snapshot.json', snapshot, part);
			expect(files).toEqual(new Map([['/build/snapshot.json', JSON.stringify(snapshot)]]));
			expect(Math.max(...longest)).toBeLessThanOrEqual(part);
		}
	});
});

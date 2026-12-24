/**
 * Both ways in to a build share one count of a team's running builds, and one answer when every
 * build container is taken (#2954). The agent's real routes over a stubbed container: a waited-for
 * build (`POST /internal/build`) and an accepted one (`POST /internal/builds`, started by the alarm).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { BuilderAgent } from '../src/agent.js';
import { ACCEPTED_PREFIX } from '../src/accepted-builds.js';
import { RECORD_PREFIX, type BuildRecord } from '../src/build-log.js';
import { BUILD_BUSY } from '../src/build-queue.js';
import { TENANT_BUILD_LIMIT } from '../src/build-capacity.js';

vi.mock('cloudflare:workers', () => ({
	DurableObject: class { constructor(readonly ctx: unknown, readonly env: unknown) {} },
	RpcTarget: class {}, WorkerEntrypoint: class {}, env: {},
}));
const containers = vi.hoisted(() => ({ exec: async (_command: string, _name: string): Promise<{ stdout: string; stderr: string; exitCode: number }> => ({ stdout: '', stderr: '', exitCode: 0 }) }));
vi.mock('@cloudflare/sandbox', () => ({
	Sandbox: class {},
	getSandbox: (_ns: unknown, name: string) => ({ exec: (command: string) => containers.exec(command, name), writeFile: async () => undefined, destroy: async () => undefined }),
}));

const TENANT = '01J0000000000000000000000T';
const id = (n: number) => `01J000000000000000000000B${n}`;
const snapshot = { directory: '.', files: [{ path: 'package.json', base64: btoa('{}') }] };
const FULL = 'Maximum number of running container instances exceeded';

function world() {
	const kept = new Map<string, unknown>();
	const storage = {
		get: async (key: string) => structuredClone(kept.get(key)),
		put: async (key: string | Record<string, unknown>, value?: unknown) => {
			for (const [k, v] of typeof key === 'string' ? [[key, value] as const] : Object.entries(key)) kept.set(k, structuredClone(v));
		},
		delete: async (keys: string | string[]) => [keys].flat().filter((k) => kept.delete(k)).length,
		list: async ({ prefix }: { prefix: string }) => new Map([...kept].filter(([k]) => k.startsWith(prefix)).sort(([a], [b]) => (a < b ? -1 : 1)).map(([k, v]) => [k, structuredClone(v)])),
		sync: async () => undefined,
		getAlarm: async () => null,
		setAlarm: async () => undefined,
	};
	const repository = { name: 'project-1', remote: 'https://acct.artifacts.cloudflare.net/project-1.git' };
	const env = { Sandbox: {}, BuildSandbox: {}, ARTIFACTS: { create: async () => repository, get: async () => ({ info: async () => repository, createToken: async () => ({ plaintext: 'token' }), [Symbol.dispose]: () => undefined }) }, CONTROL_PLANE_SVC: { fetch: async () => new Response(null, { status: 404 }) } };
	const agent = new BuilderAgent({ storage } as never, env as never);
	const headers = (n: number) => ({ 'content-type': 'application/json', 'x-substrat-tenant': TENANT, 'x-substrat-build-id': id(n) });
	const body = JSON.stringify({ slug: 'todo', request: { version: '1.0.0', snapshot } });
	return {
		record: (n: number) => kept.get(`${RECORD_PREFIX}${id(n)}`) as BuildRecord,
		stored: (n: number) => kept.get(`${ACCEPTED_PREFIX}${id(n)}`) as { attempts: number } | undefined,
		waitedFor: (n: number) => agent.fetch(new Request('https://builder/internal/build', { method: 'POST', headers: headers(n), body: body.replace('todo', `acme/app-${n}`) })),
		accept: async (n: number) => expect((await agent.fetch(new Request('https://builder/internal/builds', { method: 'POST', headers: headers(n), body: body.replace('todo', `acme/app-${n}`) }))).status).toBe(202),
		alarm: () => agent.alarm(),
	};
}

/**
 * Containers whose build stops at the second `mkdir -p /build`, the one inside the queue, until
 * `release()`. The first stages the source, and builds take turns at that.
 */
function hang() {
	let release!: () => void;
	const open = new Promise<void>((resolve) => { release = resolve; });
	const seen = new Map<string, number>();
	containers.exec = async (command, name) => {
		if (command.startsWith('mkdir -p /build') && seen.set(name, (seen.get(name) ?? 0) + 1).get(name)! > 1) await open;
		return { stdout: '', stderr: '', exitCode: 0 };
	};
	return release;
}
const settle = () => new Promise((r) => setTimeout(r, 0));

describe('a team\'s builds, whichever route they came by (#2954)', () => {
	beforeEach(() => { for (const level of ['error', 'log', 'warn'] as const) vi.spyOn(console, level).mockImplementation(() => {}); });
	afterEach(() => { vi.restoreAllMocks(); containers.exec = async () => ({ stdout: '', stderr: '', exitCode: 0 }); });

	it('refuses a waited-for build past the limit with the busy words the CLI retries on, and takes it once one ends', async () => {
		const release = hang();
		const w = world();
		const running = Array.from({ length: TENANT_BUILD_LIMIT }, (_, i) => w.waitedFor(i + 1));
		await settle();
		const refused = await w.waitedFor(9);
		expect(refused.status).toBe(409);
		expect(((await refused.json()) as { detail: string }).detail).toContain(BUILD_BUSY.split(':')[0]);
		release();
		await Promise.all(running);
		expect((await w.waitedFor(10)).status).not.toBe(409);
	});

	it('holds an accepted build behind waited-for ones, saying so, and starts it when one ends', async () => {
		const release = hang();
		const w = world();
		const running = Array.from({ length: TENANT_BUILD_LIMIT }, (_, i) => w.waitedFor(i + 1));
		await settle();
		await w.accept(9);
		await w.alarm();
		await settle();
		expect(w.stored(9)).toMatchObject({ attempts: 0 });
		expect(w.record(9).steps.map((s) => s.step)).toContainEqual(expect.stringContaining('waiting for a build slot'));
		release();
		await Promise.all(running);
		await w.alarm();
		await settle();
		expect(w.stored(9)?.attempts ?? 1).toBeGreaterThan(0);
	});

	it('holds a waited-for build behind accepted ones: one count for both routes', async () => {
		const release = hang();
		const w = world();
		for (let n = 1; n <= TENANT_BUILD_LIMIT; n++) await w.accept(n);
		await w.alarm();
		await settle();
		expect((await w.waitedFor(9)).status).toBe(409);
		release();
	});

	it('answers a waited-for build that meets a full class as busy, never as a failure of the build', async () => {
		containers.exec = async () => { throw new Error(FULL); };
		const w = world();
		const answer = await w.waitedFor(1);
		expect(answer.status).toBe(409);
		expect(((await answer.json()) as { detail: string }).detail).toContain('every container for builds');
		expect(w.record(1).outcome).toBe('failed');
	});

	it('gives an accepted build that meets a full class its start back and says it waits', async () => {
		containers.exec = async () => { throw new Error(FULL); };
		const w = world();
		await w.accept(1);
		await w.alarm();
		await settle();
		expect(w.stored(1)).toMatchObject({ attempts: 0 });
		expect(w.record(1).steps.map((s) => s.step)).toContainEqual(expect.stringContaining('waiting for a build container'));
	});
});

/**
 * Source builds have a container class of their own, a cap per team, and say so when they queue (#2954).
 *
 * The queue rules run over in-memory storage as accepted-builds.test.ts does; the wrangler entries
 * are read as wrangler reads them, and the agent's wiring is pinned off the source.
 */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it, vi } from 'vitest';
import { unstable_readConfig } from 'wrangler';
import { abandonedRecord, ACCEPTED_PREFIX, AcceptedBuilds, type AcceptedBuild, type AcceptedBuildsOptions, type AcceptedRunOutcome, type AcceptedStorage } from '../src/accepted-builds.js';
import { BUILD_CONTAINER_MAX, CAPACITY_RETRY_MS, isNoCapacity, NoBuildCapacity, TENANT_BUILD_LIMIT } from '../src/build-capacity.js';
import { BUILD_LIFETIME_MS } from '../src/build-queue.js';

const revision = 'a'.repeat(40);
const request = { version: '1.0.0', revision, allowFork: false, allowUnservedUi: false, allowUnsweptSchedules: false, requireDataLossCheck: false };

function memory(): AcceptedStorage & { data: Map<string, unknown>; alarms: number[] } {
	const data = new Map<string, unknown>();
	const alarms: number[] = [];
	return {
		data, alarms,
		get: async <T>(key: string) => structuredClone(data.get(key)) as T | undefined,
		put: async (key: string | Record<string, unknown>, value?: unknown) => {
			for (const [k, v] of typeof key === 'string' ? [[key, value] as const] : Object.entries(key)) data.set(k, structuredClone(v));
		},
		delete: async (key) => data.delete(key),
		list: async <T>({ prefix }: { prefix: string }) => new Map([...data].filter(([k]) => k.startsWith(prefix)).map(([k, v]) => [k, structuredClone(v) as T])),
		getAlarm: async () => alarms.at(-1) ?? null,
		setAlarm: async (at) => { alarms.push(at); },
	};
}

const settle = () => new Promise((r) => setTimeout(r, 0));
const entry = (storage: ReturnType<typeof memory>, id: string) => storage.data.get(`${ACCEPTED_PREFIX}${id}`) as AcceptedBuild | undefined;

function setup(opts: Partial<AcceptedBuildsOptions> = {}) {
	const storage = memory();
	const starts: Array<{ build: AcceptedBuild; end: (o: AcceptedRunOutcome | Error) => void }> = [];
	const run = (build: AcceptedBuild) => new Promise<AcceptedRunOutcome>((resolve, reject) => {
		starts.push({ build, end: (o) => (o instanceof Error ? reject(o) : resolve(o)) });
	});
	const queued = vi.fn<NonNullable<AcceptedBuildsOptions['queued']>>(async () => {});
	let now = 1_000;
	const builds = new AcceptedBuilds(storage, { run, deliver: async () => 'finished', abandon: async () => {}, queued, heartbeatMs: 30, tenantLimit: 2, now: () => now, ...opts });
	// Distinct verticals, so only the team's limit holds a build back.
	const accept = (id: string) => builds.accept({ buildId: id, tenant: 't1', slug: `acme/app-${id}`, request });
	return { storage, starts, queued, builds, accept, advance: (ms: number) => { now += ms; } };
}

describe("a team's concurrent source builds (#2954)", () => {
	it('starts as many as the limit and holds the rest, saying so, without spending a start', async () => {
		const { storage, starts, queued, builds, accept } = setup();
		for (const id of ['b1', 'b2', 'b3']) await accept(id);
		await builds.tick();
		expect(starts.map((s) => s.build.buildId)).toEqual(['b1', 'b2']);
		expect(entry(storage, 'b3')).toMatchObject({ attempts: 0, queued: expect.stringContaining('2 of 2') });
		expect(queued).toHaveBeenCalledTimes(1);
		expect(queued).toHaveBeenCalledWith(expect.objectContaining({ buildId: 'b3' }), expect.stringContaining('2 of 2'));
		// Asked again: the record is written once, not at every alarm.
		await builds.tick();
		expect(queued).toHaveBeenCalledTimes(1);
		expect(storage.alarms.at(-1)).toBe(1_030);
	});

	it('starts the held build when one ends, and clears what it said', async () => {
		const { storage, starts, builds, accept } = setup();
		for (const id of ['b1', 'b2', 'b3']) await accept(id);
		await builds.tick();
		starts[0]!.end('finished');
		await settle();
		await builds.tick();
		expect(starts.map((s) => s.build.buildId)).toEqual(['b1', 'b2', 'b3']);
		expect(entry(storage, 'b3')).toMatchObject({ attempts: 1 });
		expect(entry(storage, 'b3')?.queued).toBeUndefined();
	});

	it('does not count a hand-over against the limit: a built release is no container', async () => {
		const { starts, builds, accept } = setup({ deliver: () => new Promise(() => {}) });
		for (const id of ['b1', 'b2', 'b3']) await accept(id);
		await builds.tick();
		starts[0]!.end('built');
		await settle();
		await builds.tick();
		expect(starts.map((s) => s.build.buildId)).toEqual(['b1', 'b2', 'b3']);
	});

	it('ends a build held past its window saying what it waited for', () => {
		const build: AcceptedBuild = { buildId: 'b3', tenant: 't1', slug: 'acme/crm', request, acceptedAt: 0, attempts: 0, queued: 'waiting for a build slot: 2 of 2' };
		const record = abandonedRecord(undefined, build, 'expired');
		expect(record).toMatchObject({ outcome: 'failed', detail: expect.stringContaining('waiting for a build slot') });
	});
});

describe('a build that meets a full container class (#2954)', () => {
	const full = new Error('Maximum number of running container instances exceeded');

	it('recognises the refusal, and nothing else', () => {
		expect(isNoCapacity(full)).toBe(true);
		expect(isNoCapacity(new Error('the container exited with code 1'))).toBe(false);
		expect(isNoCapacity('maximum number of running container instances')).toBe(false);
	});

	it('waits and starts again without spending a start, saying so', async () => {
		const { storage, starts, queued, builds, accept, advance } = setup({ attempts: 1 });
		await accept('b1');
		await builds.tick();
		starts[0]!.end(new NoBuildCapacity(full));
		await settle();
		expect(entry(storage, 'b1')).toMatchObject({ attempts: 0, retryAt: 1_000 + CAPACITY_RETRY_MS, queued: expect.stringContaining('container') });
		expect(queued).toHaveBeenCalledTimes(1);
		// Not before the wait is over.
		await builds.tick();
		expect(starts).toHaveLength(1);
		advance(CAPACITY_RETRY_MS);
		await builds.tick();
		// Attempts allowed was one, and it still starts: the capacity wait did not use it.
		expect(starts).toHaveLength(2);
		// A second wait is told again; the agent's record keeps one line for a wait that repeats.
		starts[1]!.end(new NoBuildCapacity(full));
		await settle();
		expect(queued).toHaveBeenCalledTimes(2);
		expect(entry(storage, 'b1')).toMatchObject({ attempts: 0 });
	});
});

describe('the build container class (#2954)', () => {
	const config = fileURLToPath(new URL('../wrangler.jsonc', import.meta.url).href);
	type Container = { class_name: string; image: string; instance_type?: string; max_instances: number; rollout_active_grace_period?: number };
	type Read = { containers: Container[]; migrations: Array<{ tag: string; new_sqlite_classes?: string[] }>; durable_objects: { bindings: Array<{ name: string; class_name: string }> } };

	it.each([undefined, 'test'])('is its own class on the same image, capped apart from the studio (env %s)', (env) => {
		const { containers, durable_objects } = unstable_readConfig({ config, env }) as unknown as Read;
		const studio = containers.find((c) => c.class_name === 'Sandbox')!;
		const build = containers.find((c) => c.class_name === 'BuildSandbox')!;
		expect(build.image).toBe(studio.image);
		expect(build.instance_type).toBe(studio.instance_type);
		expect(build.max_instances).toBe(BUILD_CONTAINER_MAX);
		// The studio's own cap is not lowered to make room: no session loses its container.
		expect(studio.max_instances).toBe(50);
		// A build in flight at a release keeps its container through it, as before (#3259).
		expect(build.rollout_active_grace_period).toBeGreaterThan(BUILD_LIFETIME_MS / 1000);
		expect(durable_objects.bindings).toContainEqual({ name: 'BuildSandbox', class_name: 'BuildSandbox' });
	});

	it('is added by a new migration, the shipped ones untouched', () => {
		const { migrations } = unstable_readConfig({ config }) as unknown as Read;
		expect(migrations).toEqual([
			{ tag: 'v1', new_sqlite_classes: ['BuilderAgent'] },
			{ tag: 'v2', new_sqlite_classes: ['Sandbox'] },
			{ tag: 'v3', new_sqlite_classes: ['ScopeDO'] },
			{ tag: 'v4', new_sqlite_classes: ['BuildSandbox'] },
		]);
	});

	it('is the class a source build starts, and the studio never does', () => {
		const agent = readFileSync(fileURLToPath(new URL('../src/agent.ts', import.meta.url)), 'utf8');
		const worker = readFileSync(fileURLToPath(new URL('../src/worker.ts', import.meta.url)), 'utf8');
		expect(agent).toMatch(/getSandbox\(this\.env\.BuildSandbox, `build:\$\{buildId\}`/);
		expect(agent).not.toMatch(/getSandbox\(this\.env\.Sandbox, `build:\$\{buildId\}`, \{/);
		// A build begun before this class existed ran as `Sandbox`; a start again clears that one too.
		expect(agent).toMatch(/getSandbox\(this\.env\.Sandbox, `build:\$\{buildId\}`\)\.destroy\(\)/);
		expect(agent).toMatch(/objectOf\(`build:\$\{b\}`, this\.env\.BuildSandbox\)/);
		expect(worker).toMatch(/export class BuildSandbox extends Sandbox \{\}/);
		expect(TENANT_BUILD_LIMIT).toBeGreaterThan(0);
	});
});

/**
 * A build accepted without a waiting client runs through to an outcome (#2951).
 *
 * A reset is a new `AcceptedBuilds` over the same storage: what an isolate held in memory is
 * gone, what it stored is not. The agent's wiring to its storage and `#build` is pinned off the
 * source, for the reason file-write-containment.test.ts gives.
 */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it, vi } from 'vitest';
import { abandonedRecord, ACCEPTED_PREFIX, AcceptedBuilds, handedOverRecord, type AcceptedBuild, type AcceptedBuildsOptions, type AcceptedRunOutcome, type AcceptedStorage, type DeliveryOutcome } from '../src/accepted-builds.js';
import type { BuildRecord } from '../src/build-log.js';

const revision = 'a'.repeat(40);
const request = { version: '1.0.0', revision, allowFork: false, allowUnservedUi: false, allowUnsweptSchedules: false, requireDataLossCheck: false };

function memory(): AcceptedStorage & { alarms: number[]; data: Map<string, unknown> } {
	const data = new Map<string, unknown>();
	const alarms: number[] = [];
	return {
		data, alarms,
		get: async <T>(key: string) => structuredClone(data.get(key)) as T | undefined,
		put: async (key, value) => { data.set(key, structuredClone(value)); },
		delete: async (key) => data.delete(key),
		list: async <T>({ prefix }: { prefix: string }) => new Map([...data].filter(([k]) => k.startsWith(prefix)).map(([k, v]) => [k, structuredClone(v) as T])),
		setAlarm: async (at) => { alarms.push(at); },
	};
}

/** A run that does not end until it is told how. */
function held() {
	const starts: Array<{ build: AcceptedBuild; end: (o: AcceptedRunOutcome | Error) => void }> = [];
	const run = (build: AcceptedBuild) => new Promise<AcceptedRunOutcome>((resolve, reject) => {
		starts.push({ build, end: (o) => (o instanceof Error ? reject(o) : resolve(o)) });
	});
	return { run, starts };
}

const stored = (storage: ReturnType<typeof memory>) => storage.data.get(`${ACCEPTED_PREFIX}b1`) as AcceptedBuild | undefined;
const settle = () => new Promise((r) => setTimeout(r, 0));

describe('a build accepted without a waiting client', () => {
	function setup(opts: Partial<AcceptedBuildsOptions> = {}) {
		const storage = memory();
		const runs = held();
		const abandon = vi.fn<AcceptedBuildsOptions['abandon']>(async () => {});
		const deliver = vi.fn<AcceptedBuildsOptions['deliver']>(async () => 'finished');
		let now = 1_000;
		const isolate = () => new AcceptedBuilds(storage, { run: runs.run, deliver, abandon, heartbeatMs: 30, now: () => now, ...opts });
		return { storage, runs, deliver, abandon, isolate, advance: (ms: number) => { now += ms; } };
	}

	it('is stored and alarmed before anything runs, then runs once and is forgotten when it finishes', async () => {
		const { storage, runs, isolate } = setup();
		const builds = isolate();
		await builds.accept({ buildId: 'b1', tenant: 't1', slug: 'acme/crm', request });
		expect(runs.starts).toHaveLength(0);
		expect(stored(storage)).toMatchObject({ buildId: 'b1', tenant: 't1', attempts: 0 });
		expect(storage.alarms).toEqual([1_000]);

		await builds.tick();
		expect(runs.starts.map((s) => s.build.attempts)).toEqual([1]);
		// The alarm comes back while the build runs, and a second alarm does not start it twice.
		expect(storage.alarms.at(-1)).toBe(1_030);
		await builds.tick();
		expect(runs.starts).toHaveLength(1);

		runs.starts[0]!.end('finished');
		await settle();
		expect(stored(storage)).toBeUndefined();
		const alarms = storage.alarms.length;
		await builds.tick();
		expect(storage.alarms).toHaveLength(alarms);
	});

	it('starts again after a reset, and ends interrupted once its starts run out', async () => {
		const { storage, runs, abandon, isolate } = setup({ attempts: 2 });
		await isolate().accept({ buildId: 'b1', tenant: 't1', slug: 'acme/crm', request });
		await isolate().tick();
		// Reset: the next isolate finds the build stored and not running, and starts it again.
		await isolate().tick();
		expect(runs.starts.map((s) => s.build.attempts)).toEqual([1, 2]);
		expect(abandon).not.toHaveBeenCalled();
		await isolate().tick();
		expect(abandon).toHaveBeenCalledWith(expect.objectContaining({ buildId: 'b1', attempts: 2 }), 'interrupted');
		expect(stored(storage)).toBeUndefined();
		expect(runs.starts).toHaveLength(2);
	});

	it('queues again after waiting out its vertical, without spending a start, until it expires', async () => {
		const { storage, runs, abandon, isolate, advance } = setup({ attempts: 1, expiryMs: 10_000 });
		const builds = isolate();
		await builds.accept({ buildId: 'b1', tenant: 't1', slug: 'acme/crm', request });
		await builds.tick();
		runs.starts[0]!.end('requeue');
		await settle();
		expect(stored(storage)).toMatchObject({ attempts: 0 });

		await builds.tick();
		expect(runs.starts.map((s) => s.build.attempts)).toEqual([1, 1]);
		runs.starts[1]!.end('requeue');
		await settle();
		advance(10_001);
		await builds.tick();
		expect(abandon).toHaveBeenCalledWith(expect.objectContaining({ buildId: 'b1' }), 'expired');
		expect(runs.starts).toHaveLength(2);
		expect(stored(storage)).toBeUndefined();
	});

	it('keeps a build whose run threw, and counts the throw as a start', async () => {
		const log = vi.spyOn(console, 'error').mockImplementation(() => {});
		const { storage, runs, isolate } = setup();
		const builds = isolate();
		await builds.accept({ buildId: 'b1', tenant: 't1', slug: 'acme/crm', request });
		await builds.tick();
		runs.starts[0]!.end(new Error('storage reset'));
		await settle();
		expect(stored(storage)).toMatchObject({ attempts: 1 });
		await builds.tick();
		expect(runs.starts.map((s) => s.build.attempts)).toEqual([1, 2]);
		expect(log).toHaveBeenCalledWith('source.build.accepted.run_threw', { buildId: 'b1', attempt: 1, stage: 'build' }, expect.any(Error));
		log.mockRestore();
	});

	it('hands a built release over at once, and again from the kept release until it is taken, never building twice', async () => {
		const log = vi.spyOn(console, 'error').mockImplementation(() => {});
		const answers: Array<DeliveryOutcome | Error> = [{ retry: 'the control plane answered 503' }, new Error('reset mid-call'), 'finished'];
		const { storage, runs, deliver, isolate } = setup();
		deliver.mockImplementation(async () => {
			const answer = answers.shift()!;
			if (answer instanceof Error) throw answer;
			return answer;
		});
		await isolate().accept({ buildId: 'b1', tenant: 't1', slug: 'acme/crm', request });
		const first = isolate();
		await first.tick();
		runs.starts[0]!.end('built');
		await settle();
		expect(deliver).toHaveBeenCalledTimes(1);
		expect(stored(storage)).toMatchObject({ stage: 'deliver', deliveries: 1, attempts: 1, lastDelivery: 'the control plane answered 503' });

		// A reset: the next isolate hands the kept release over again rather than building it.
		await isolate().tick();
		await settle();
		expect(stored(storage)).toMatchObject({ stage: 'deliver', deliveries: 2 });
		await isolate().tick();
		await settle();
		expect(deliver.mock.calls.map(([b]) => b.deliveries)).toEqual([1, 2, 3]);
		expect(runs.starts).toHaveLength(1);
		expect(stored(storage)).toBeUndefined();
		expect(log).toHaveBeenCalledWith('source.build.accepted.run_threw', { buildId: 'b1', attempt: 1, stage: 'deliver' }, expect.any(Error));
		log.mockRestore();
	});

	it('ends undelivered once its hand-overs run out, however long ago it was accepted', async () => {
		const { storage, runs, deliver, abandon, isolate, advance } = setup({ deliveries: 2, expiryMs: 10 });
		deliver.mockResolvedValue({ retry: 'the control plane answered 502' });
		const builds = isolate();
		await builds.accept({ buildId: 'b1', tenant: 't1', slug: 'acme/crm', request });
		await builds.tick();
		runs.starts[0]!.end('built');
		await settle();
		advance(1_000);
		await builds.tick();
		await settle();
		expect(abandon).not.toHaveBeenCalled();
		await builds.tick();
		expect(abandon).toHaveBeenCalledWith(expect.objectContaining({ buildId: 'b1', deliveries: 2, lastDelivery: 'the control plane answered 502' }), 'undelivered');
		expect(deliver).toHaveBeenCalledTimes(2);
		expect(stored(storage)).toBeUndefined();
	});

	it('pins a revision: submitted source is built while its caller waits', async () => {
		const { isolate } = setup();
		const snapshot = { files: [{ path: 'package.json', base64: 'e30=', executable: false }], directory: '.' };
		await expect(isolate().accept({ buildId: 'b1', tenant: 't1', slug: 'acme/crm', request: { ...request, revision: undefined, snapshot } })).rejects.toThrow(/pins a revision/);
	});
});

describe('the record of an accepted build given up', () => {
	const build: AcceptedBuild = { buildId: 'b1', tenant: 't1', slug: 'acme/crm', request, acceptedAt: 0, attempts: 3 };
	const kept: BuildRecord = { buildId: 'b1', slug: 'acme/crm', outcome: 'building', steps: [{ step: 'install and build', startedAt: 'x', commands: [] }] };

	it('keeps the steps the lost starts reached, and never rewrites an outcome it already has', () => {
		expect(abandonedRecord(kept, build, 'interrupted')).toEqual({ ...kept, outcome: 'interrupted', interruption: 'the build stopped before it finished, 3 times; it was not started again' });
		expect(abandonedRecord(kept, build, 'expired', 60_000)).toMatchObject({ outcome: 'failed', steps: kept.steps, detail: expect.stringContaining('1 minutes after it was accepted') });
		const ended = { ...kept, outcome: 'built' as const };
		expect(abandonedRecord(ended, build, 'interrupted')).toEqual(ended);
		expect(abandonedRecord(kept, { ...build, deliveries: 5, lastDelivery: 'the control plane answered 503' }, 'undelivered')).toMatchObject({
			outcome: 'failed', steps: kept.steps,
			detail: 'the build finished, but the control plane did not take its release in 5 tries, so it was not published (build b1): the control plane answered 503',
		});
	});

	it('ends with the control plane\'s answer to the hand-over: the version it published, or its refusal', () => {
		vi.spyOn(console, 'log').mockImplementationOnce(() => {}).mockImplementationOnce(() => {});
		expect(handedOverRecord(kept, build, { published: { versionId: 'v1', admission: 'admitted' } })).toEqual({ ...kept, outcome: 'built', published: { versionId: 'v1', admission: 'admitted' } });
		expect(handedOverRecord(kept, build, { refused: 'entry module is not among the uploaded files' })).toEqual({
			...kept, outcome: 'failed', detail: 'the control plane refused the release: entry module is not among the uploaded files (build b1)',
		});
	});
});

describe('the agent runs accepted builds from its alarm', () => {
	const agent = readFileSync(fileURLToPath(new URL('../src/agent.ts', import.meta.url)), 'utf8');

	it('queues a build that waited out its vertical again rather than failing it', () => {
		expect(agent).toMatch(/if \(error instanceof BuildWaitExpired && accepted\?\.requeueOnWait\) throw error;/);
		expect(agent).toMatch(/if \(error instanceof BuildWaitExpired\) return 'requeue';/);
		expect(agent).toMatch(/override async alarm\(\): Promise<void> \{\s*await this\.#accepted\.tick\(\);/);
	});

	it('keeps a built release and leaves the record building until the control plane answers', () => {
		expect(agent).toMatch(/if \(!release\.ok\) return 'finished';\s*await keepRelease\(this\.ctx\.storage, build\.buildId, release\);\s*return 'built';/);
		expect(agent).toMatch(/if \(accepted\) \{[\s\S]*?await log\.begin\('hand the release to the control plane'\);\s*\} else \{\s*await log\.finish\('built'\);/);
		// A given-up build drops what it kept.
		expect(agent).toMatch(/async #abandonAccepted\(build: AcceptedBuild, reason: AbandonReason\): Promise<void> \{\s*await dropRelease\(this\.ctx\.storage, build\.buildId\);/);
	});
});

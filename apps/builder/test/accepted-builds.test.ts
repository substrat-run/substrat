/**
 * A build accepted without a waiting client runs through to an outcome (#2951).
 *
 * A reset is a new `AcceptedBuilds` over the same storage: what an isolate held in memory is
 * gone, what it stored is not. The agent's wiring to its storage and `#build` is pinned off the
 * source, for the reason file-write-containment.test.ts gives.
 */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { BUILD_ID_REUSE_MS } from '@substrat-run/contracts';
import { describe, expect, it, vi } from 'vitest';
import { abandonedRecord, ACCEPTED_EXPIRY_MS, ACCEPTED_ID_KEPT_MS, ACCEPTED_ID_PREFIX, ACCEPTED_PREFIX, ACCEPTED_RETRY_MS, ACCEPTED_SCOPE_EXPIRY_MS, AcceptedBuilds, handedOverRecord, publishedOf, queueWaitMs, refusedForGood, startWindowMs, type AcceptedBuild, type AcceptedBuildsOptions, type AcceptedRunOutcome, type AcceptedStorage, type DeliveryOutcome } from '../src/accepted-builds.js';
import { RECORD_PREFIX, type BuildRecord } from '../src/build-log.js';
import { BUILD_WAIT_MS } from '../src/build-queue.js';

const revision = 'a'.repeat(40);
const request = { version: '1.0.0', revision, allowFork: false, allowUnservedUi: false, allowUnsweptSchedules: false, requireDataLossCheck: false };

function memory(): AcceptedStorage & { alarms: number[]; data: Map<string, unknown> } {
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

	it('accepts an id once: a repeat starts nothing while its build waits, and after it ended with its record cleared (D-66)', async () => {
		const { storage, runs, isolate, advance } = setup();
		const again = (buildId = 'b1') => isolate().accept({ buildId, tenant: 't1', slug: 'acme/crm', request });
		expect(await again()).toBe(true);
		// An alarm is set, so the repeat leaves it: a busy caller cannot use up the build's starts.
		expect(await again()).toBe(false);
		expect(storage.alarms).toEqual([1_000]);

		await isolate().tick();
		runs.starts[0]!.end('finished');
		await settle();
		// No record is kept here at all, which is what a newer build's pushing it out leaves.
		expect(stored(storage)).toBeUndefined();
		advance(BUILD_ID_REUSE_MS);
		expect([await again(), await again('b2')]).toEqual([false, true]);
		expect(stored(storage)).toBeUndefined();
		// Remembered past the time its id may be sent in, then forgotten when a later build is accepted.
		expect(ACCEPTED_ID_KEPT_MS).toBeGreaterThan(BUILD_ID_REUSE_MS);
		advance(ACCEPTED_ID_KEPT_MS - BUILD_ID_REUSE_MS + 1);
		await again('b3');
		expect([...storage.data.keys()].filter((k) => k.startsWith(ACCEPTED_ID_PREFIX))).toEqual([`${ACCEPTED_ID_PREFIX}b2`, `${ACCEPTED_ID_PREFIX}b3`]);
	});

	it('sets the alarm for a build stored by an accept that failed to, when its id comes again (D-66)', async () => {
		const { storage, runs, isolate } = setup();
		const set = storage.setAlarm;
		storage.setAlarm = async () => { throw new Error('no alarm'); };
		await expect(isolate().accept({ buildId: 'b1', tenant: 't1', slug: 'acme/crm', request })).rejects.toThrow('no alarm');
		// Still failing: the repeat is refused too, never answered as a build that will run.
		await expect(isolate().accept({ buildId: 'b1', tenant: 't1', slug: 'acme/crm', request })).rejects.toThrow('no alarm');
		storage.setAlarm = set;
		expect(await isolate().accept({ buildId: 'b1', tenant: 't1', slug: 'acme/crm', request })).toBe(false);
		expect(storage.alarms).toEqual([1_000]);
		await isolate().tick();
		expect(runs.starts.map((s) => s.build.buildId)).toEqual(['b1']);
	});

	it('accepts one of several at once under an id, and the next when the first stored nothing (D-66)', async () => {
		let failing = 1;
		const keep = vi.fn(async () => { await settle(); if (failing-- > 0) throw new Error('not kept'); });
		const { storage, isolate } = setup({ source: { keep, drop: async () => {} } });
		const builds = isolate();
		const snapshot = { files: [{ path: 'package.json', base64: 'e30=' }], directory: '.' };
		const answers = await Promise.allSettled(Array.from({ length: 5 }, () => builds.accept({ buildId: 'b1', tenant: 't1', slug: 'acme/crm', request: { ...request, revision: undefined, snapshot } })));
		expect(answers.map((a) => (a.status === 'fulfilled' ? a.value : 'failed'))).toEqual(['failed', true, false, false, false]);
		expect(keep).toHaveBeenCalledTimes(2);
		expect(storage.alarms).toEqual([1_000]);
	});

	it('answers a repeat with its build in the agent, before it writes a record (D-66)', () => {
		const source = (file: string) => readFileSync(fileURLToPath(new URL(`../src/${file}`, import.meta.url)), 'utf8');
		expect(source('agent.ts')).toMatch(/const fresh = await this\.#accepted\.accept\(\{ buildId,[\s\S]*?if \(!fresh\) return json\(202, \{ buildId \}\);[\s\S]*?await this\.#keepBuildRecord\(buildId\);/);
		expect(source('worker.ts')).toContain('const acceptId = buildIdFrom(c.req.header(BUILD_ID_HEADER) ?? null);');
	});

	it('is stored and alarmed before anything runs, then runs once and is forgotten when it finishes', async () => {
		const { storage, runs, isolate } = setup();
		const builds = isolate();
		await builds.accept({ buildId: 'b1', tenant: 't1', slug: 'acme/crm', request });
		expect(runs.starts).toHaveLength(0);
		expect(stored(storage)).toMatchObject({ buildId: 'b1', tenant: 't1', attempts: 0 });
		expect(storage.alarms).toEqual([1_000]);
		// The removal of a whole workspace asks this, before the build starts and until it has ended (D-94).
		expect((await builds.first())?.slug).toBe('acme/crm');

		await builds.tick();
		expect(runs.starts.map((s) => s.build.attempts)).toEqual([1]);
		// The alarm comes back while the build runs, and a second alarm does not start it twice.
		expect(storage.alarms.at(-1)).toBe(1_030);
		await builds.tick();
		expect(runs.starts).toHaveLength(1);

		runs.starts[0]!.end('finished');
		await settle();
		expect(stored(storage)).toBeUndefined();
		expect(await builds.first()).toBeUndefined();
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

	it('starts a build for one scope no later than a waited-for one may wait, a lost start included (D-94)', async () => {
		expect(ACCEPTED_SCOPE_EXPIRY_MS).toBe(BUILD_WAIT_MS);
		expect([startWindowMs({ builtForScope: 'scp_1' }), startWindowMs({})]).toEqual([ACCEPTED_SCOPE_EXPIRY_MS, ACCEPTED_EXPIRY_MS]);
		// What is left of the window is all a start may wait for its vertical.
		expect([queueWaitMs(500_000, 0), queueWaitMs(500_000, 470_000), queueWaitMs(500_000, 500_001)]).toEqual([BUILD_WAIT_MS, 30_000, 0]);

		const { storage, runs, abandon, isolate, advance } = setup();
		const builds = isolate();
		for (const [buildId, builtForScope] of [['waited', 'scp_1'], ['lost', 'scp_1'], ['team', undefined]] as const) {
			await builds.accept({ buildId, tenant: 't1', slug: `acme/${buildId}`, ...(builtForScope ? { builtForScope } : {}), request });
		}
		advance(ACCEPTED_SCOPE_EXPIRY_MS - 1);
		await builds.tick();
		expect(runs.starts.map((s) => s.build.buildId)).toEqual(['waited', 'lost', 'team']);
		runs.starts[0]!.end('requeue');
		await settle();
		advance(1);
		// A reset: nothing is running in the next isolate, and only the team's build is started again.
		await isolate().tick();
		expect(abandon.mock.calls.map(([b, reason]) => [b.buildId, b.attempts, reason])).toEqual([['waited', 0, 'expired'], ['lost', 1, 'expired']]);
		expect(runs.starts.slice(3).map((s) => s.build.buildId)).toEqual(['team']);
		expect([...storage.data.keys()].filter((k) => k.startsWith(ACCEPTED_PREFIX))).toEqual([`${ACCEPTED_PREFIX}team`]);
	});

	describe("while its team's changes are paused (D-88)", () => {
		const pause = 'this team has used $5.20 of its $5.00 free allowance for 2026-12 and has no card on file, so changes are paused: add a card in Billing to make changes again.';

		it('holds the build without spending a start, asks again later, and starts it once changes are allowed', async () => {
			const standing: Array<string | null> = [pause, pause, null];
			const paused = vi.fn<NonNullable<AcceptedBuildsOptions['paused']>>(async () => standing.shift() ?? null);
			const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
			const { storage, runs, isolate } = setup({ paused, attempts: 1, holdRecheckMs: 60 });
			await isolate().accept({ buildId: 'b1', tenant: 't1', slug: 'acme/crm', request });
			await isolate().tick();
			expect(paused).toHaveBeenCalledWith(expect.objectContaining({ buildId: 'b1', tenant: 't1' }));
			expect(runs.starts).toHaveLength(0);
			expect(stored(storage)).toMatchObject({ attempts: 0, held: pause });
			expect(storage.alarms.at(-1)).toBe(1_060);
			// Held again by a new isolate: still no start spent, so one start is all it needs.
			await isolate().tick();
			expect(runs.starts).toHaveLength(0);
			await isolate().tick();
			expect(runs.starts.map((s) => s.build.attempts)).toEqual([1]);
			expect(runs.starts[0]!.build.held).toBeUndefined();
			expect(stored(storage)?.held).toBeUndefined();
			expect(warn).toHaveBeenCalledTimes(1);
			warn.mockRestore();
		});

		it('starts the build when its standing cannot be read', async () => {
			const log = vi.spyOn(console, 'error').mockImplementation(() => {});
			const { runs, isolate } = setup({ paused: async () => { throw new Error('unreachable'); } });
			await isolate().accept({ buildId: 'b1', tenant: 't1', slug: 'acme/crm', request });
			await isolate().tick();
			expect(runs.starts).toHaveLength(1);
			log.mockRestore();
		});

		it('ends a build still held when its window closes as having waited out the pause, and never asks before a hand-over', async () => {
			const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
			const { storage, runs, abandon, deliver, isolate, advance } = setup({ paused: async () => pause, expiryMs: 10_000 });
			await isolate().accept({ buildId: 'b1', tenant: 't1', slug: 'acme/crm', request });
			await isolate().tick();
			advance(10_000);
			await isolate().tick();
			expect(abandon).toHaveBeenCalledWith(expect.objectContaining({ buildId: 'b1', attempts: 0, held: pause }), 'paused');
			expect(stored(storage)).toBeUndefined();
			expect(runs.starts).toHaveLength(0);

			// A built release is handed over whatever the standing: its push was let in, and its build has run.
			const built = { buildId: 'b2', tenant: 't1', slug: 'acme/crm', request, acceptedAt: 0, attempts: 1, stage: 'deliver' as const, deliveries: 1 };
			await storage.put(`${ACCEPTED_PREFIX}b2`, built);
			await isolate().tick();
			expect(runs.starts).toHaveLength(0);
			expect(deliver).toHaveBeenCalledWith(expect.objectContaining({ buildId: 'b2', deliveries: 2 }));
			warn.mockRestore();
		});
	});

	it('keeps a build whose run threw, and starts it again as its next attempt once its wait is over', async () => {
		const log = vi.spyOn(console, 'error').mockImplementation(() => {});
		const { storage, runs, isolate, advance } = setup();
		const builds = isolate();
		await builds.accept({ buildId: 'b1', tenant: 't1', slug: 'acme/crm', request });
		await builds.tick();
		runs.starts[0]!.end(new Error('storage reset'));
		await settle();
		expect(stored(storage)).toMatchObject({ attempts: 1 });
		advance(ACCEPTED_RETRY_MS[0] - 1);
		await builds.tick();
		expect(runs.starts).toHaveLength(1);
		advance(1);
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

	it.each([
		['published or refused', async (): Promise<DeliveryOutcome> => 'finished', 1],
		['given up, the app never having answered', async (): Promise<DeliveryOutcome> => ({ retry: 'the app could not say' }), 5],
	])('keeps the login of a scope builder for every hand-over, and nothing of it once the build is %s (#4443)', async (_end, deliver, handOvers) => {
		const login = { issuer: 'https://login.acme.test', sub: 'owner-1', verifiedEmail: 'owner@corner.test' };
		const handed: unknown[] = [];
		const { storage, runs, isolate } = setup({ deliver: async (build) => { handed.push(build.login); return deliver(); } });
		const builds = isolate();
		await builds.accept({ buildId: 'b1', tenant: 't1', slug: 'acme/crm', builtForScope: 's1', login, request });
		await builds.tick();
		runs.starts[0]!.end('built');
		await settle();
		for (let i = 0; i < 6; i++) { await builds.tick(); await settle(); }
		expect(handed).toEqual(Array(handOvers).fill(login));
		expect(stored(storage)).toBeUndefined();
		const left = JSON.stringify([...storage.data]);
		for (const named of Object.values(login)) expect(left).not.toContain(named);
	});

	it('keeps a build it could not give up whole, and gives it up at a later alarm, so nothing it kept is left behind (#4443)', async () => {
		const { storage, runs, abandon, isolate, advance } = setup({ attempts: 1 });
		const builds = isolate();
		await builds.accept({ buildId: 'b1', tenant: 't1', slug: 'acme/crm', request });
		await builds.tick();
		runs.starts[0]!.end(new Error('lost'));
		await settle();
		abandon.mockRejectedValueOnce(new Error('the kept release could not be deleted'));
		advance(30);
		await builds.tick();
		expect(stored(storage)).toBeDefined();
		expect(storage.alarms.at(-1)).toBe(1_060);
		await builds.tick();
		expect(abandon).toHaveBeenCalledTimes(2);
		expect(stored(storage)).toBeUndefined();
		expect(runs.starts).toHaveLength(1);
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

	describe('of submitted source', () => {
		const snapshot = { files: [{ path: 'package.json', base64: 'e30=', executable: false }], directory: 'app' };
		const submitted = { ...request, revision: undefined, snapshot };

		/** The kept snapshots, by build id, as the agent's kept-source store would hold them. */
		function kept() {
			const sources = new Map<string, unknown>();
			return {
				sources,
				keep: vi.fn(async (buildId: string, tree: unknown) => { sources.set(buildId, structuredClone(tree)); }),
				drop: vi.fn(async (buildId: string) => { sources.delete(buildId); }),
			};
		}

		it('keeps the snapshot before the build is stored, and stores the build without it', async () => {
			const source = kept();
			const { storage, runs, isolate, advance } = setup({ source });
			source.keep.mockImplementation(async (buildId, tree) => { advance(60_000); source.sources.set(buildId, structuredClone(tree)); });
			await isolate().accept({ buildId: 'b1', tenant: 't1', slug: 'acme/crm', request: submitted });
			expect(source.sources.get('b1')).toEqual(snapshot);
			// Accepted once the source is here: what its arrival took is not taken from the build.
			expect(stored(storage)).toMatchObject({ submitted: { directory: 'app' }, acceptedAt: 61_000, attempts: 0 });
			expect(stored(storage)!.request).not.toHaveProperty('snapshot');
			expect(runs.starts).toHaveLength(0);
		});

		it('keeps one that streams in to its end before the build is stored, and stores nothing of one cut short', async () => {
			const source = kept();
			const { storage, runs, isolate } = setup({ source });
			async function* arriving(...pieces: string[]) {
				for (const piece of pieces) {
					expect(stored(storage)).toBeUndefined();
					yield piece;
				}
			}
			const collect = async (buildId: string, tree: unknown) => {
				let text = '';
				for await (const piece of tree as AsyncIterable<string>) source.sources.set(buildId, text += piece);
			};
			source.keep.mockImplementation(collect);
			const scalars = { ...request, revision: undefined };
			const build = { buildId: 'b1', tenant: 't1', slug: 'acme/crm', request: scalars };
			await isolate().accept(build, arriving('{"files":', '[]}'));
			expect(source.sources.get('b1')).toBe('{"files":[]}');
			// A submitted build whose directory nobody here has read: the start reads it once staged.
			expect(stored(storage)!.submitted).toEqual({ directory: undefined });
			await isolate().tick();
			expect(runs.starts[0]!.build.submitted).toBeDefined();

			const cut = setup({ source });
			async function* ended() {
				yield '{"files":';
				throw new Error('ended before it was whole');
			}
			await expect(cut.isolate().accept({ ...build, buildId: 'b2' }, ended())).rejects.toThrow(/before it was whole/);
			expect(source.sources.has('b2')).toBe(false);
			expect(cut.storage.data.size).toBe(0);
		});

		it('keeps the snapshot through a reset and a queue wait, and drops it once the build has built', async () => {
			const source = kept();
			const { storage, runs, deliver, isolate } = setup({ source });
			deliver.mockResolvedValueOnce({ retry: 'the control plane answered 503' });
			await isolate().accept({ buildId: 'b1', tenant: 't1', slug: 'acme/crm', request: submitted });
			await isolate().tick();
			// Reset mid-build: the next isolate starts it again, and the tree is still there to stage.
			const after = isolate();
			await after.tick();
			expect(runs.starts.map((s) => [s.build.attempts, s.build.submitted])).toEqual([[1, { directory: 'app' }], [2, { directory: 'app' }]]);
			runs.starts[1]!.end('requeue');
			await settle();
			expect(source.sources.has('b1')).toBe(true);
			await after.tick();
			runs.starts[2]!.end('built');
			await settle();
			// Built: the release is kept from here, so the tree goes even before the hand-over is taken.
			expect(stored(storage)).toMatchObject({ stage: 'deliver', lastDelivery: 'the control plane answered 503' });
			expect(source.sources.has('b1')).toBe(false);
			await after.tick();
			await settle();
			expect(stored(storage)).toBeUndefined();
			expect(runs.starts).toHaveLength(3);
		});

		it('drops the snapshot of a build that failed, and of one given up', async () => {
			const source = kept();
			const { storage, runs, abandon, isolate } = setup({ source, attempts: 1 });
			const builds = isolate();
			await builds.accept({ buildId: 'b1', tenant: 't1', slug: 'acme/crm', request: submitted });
			await builds.tick();
			runs.starts[0]!.end('finished');
			await settle();
			expect(source.sources.size).toBe(0);

			await isolate().accept({ buildId: 'b2', tenant: 't1', slug: 'acme/crm', request: submitted });
			await isolate().tick();
			await isolate().tick();
			expect(abandon).toHaveBeenCalledWith(expect.objectContaining({ buildId: 'b2' }), 'interrupted');
			expect(source.sources.size).toBe(0);
			expect([...storage.data.keys()]).toEqual([`${ACCEPTED_ID_PREFIX}b1`, `${ACCEPTED_ID_PREFIX}b2`]);
		});

		it('never starts an ended build again when forgetting it fails part way', async () => {
			const log = vi.spyOn(console, 'error').mockImplementation(() => {});
			const source = { ...kept(), drop: async () => { throw new Error('storage reset'); } };
			const { storage, runs, isolate, advance } = setup({ source });
			const builds = isolate();
			await builds.accept({ buildId: 'b1', tenant: 't1', slug: 'acme/crm', request: submitted });
			await builds.tick();
			runs.starts[0]!.end('finished');
			await settle();
			expect(stored(storage)).toBeUndefined();
			advance(ACCEPTED_RETRY_MS[0]);
			await builds.tick();
			expect(runs.starts).toHaveLength(1);
			log.mockRestore();
		});

		it('stores nothing when the snapshot cannot be kept, and refuses one with nowhere to keep it', async () => {
			const source = kept();
			source.keep.mockImplementationOnce(async (buildId: string) => {
				source.sources.set(buildId, 'part of it');
				throw new Error('too large');
			});
			const { storage, isolate } = setup({ source });
			await expect(isolate().accept({ buildId: 'b1', tenant: 't1', slug: 'acme/crm', request: submitted })).rejects.toThrow(/too large/);
			expect(source.sources.size).toBe(0);
			expect(storage.data.size).toBe(0);
			expect(storage.alarms).toEqual([]);

			// Kept, but the build could not be stored: the snapshot has no owner, so it goes too.
			const unstored = setup({ source });
			unstored.storage.put = async () => { throw new Error('storage reset'); };
			await expect(unstored.isolate().accept({ buildId: 'b2', tenant: 't1', slug: 'acme/crm', request: submitted })).rejects.toThrow(/storage reset/);
			expect(source.keep).toHaveBeenLastCalledWith('b2', snapshot);
			expect(source.sources.size).toBe(0);

			await expect(setup().isolate().accept({ buildId: 'b1', tenant: 't1', slug: 'acme/crm', request: submitted })).rejects.toThrow(/pins a revision/);
		});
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

	it('tells the pusher of a build for one scope to push again, and keeps an outcome it already has', () => {
		const scoped = { ...build, builtForScope: 'scp_1' };
		expect(abandonedRecord(kept, { ...scoped, attempts: 0 }, 'expired')).toEqual({
			...kept, outcome: 'failed',
			detail: 'the build could not start within 2 minutes of the push, because something else was being done on the same app; push again (build b1)',
		});
		expect(abandonedRecord(kept, { ...scoped, attempts: 1 }, 'expired')).toEqual({
			...kept, outcome: 'failed',
			detail: 'the build stopped before it finished, and was not started again because more than 2 minutes had passed since the push; push again (build b1)',
		});
		const ended = { ...kept, outcome: 'failed' as const, detail: 'install and build failed' };
		expect(abandonedRecord(ended, { ...scoped, attempts: 1 }, 'expired')).toEqual(ended);
	});

	it('tells the person a build held past its window waited out its team\'s pause (D-88), and keeps an outcome it already has', () => {
		const held = { ...build, attempts: 0, held: 'changes are paused: add a card in Billing to make changes again.' };
		expect(abandonedRecord(kept, held, 'paused', 60_000)).toEqual({
			...kept, outcome: 'failed',
			detail: 'the build was held for 1 minutes after it was accepted, because its team\'s changes are paused, and was not started: changes are paused: add a card in Billing to make changes again. Push again once changes are allowed (build b1)',
		});
		const ended = { ...kept, outcome: 'failed' as const, detail: 'install and build failed' };
		expect(abandonedRecord(ended, held, 'paused')).toEqual(ended);
	});

	it('ends with the control plane\'s answer to the hand-over: the version it published, or its refusal', () => {
		vi.spyOn(console, 'log').mockImplementationOnce(() => {}).mockImplementationOnce(() => {});
		expect(handedOverRecord(kept, build, { published: { versionId: 'v1', admission: 'admitted' } })).toEqual({ ...kept, outcome: 'built', published: { versionId: 'v1', admission: 'admitted' } });
		expect(handedOverRecord(kept, build, { refused: 'entry module is not among the uploaded files' })).toEqual({
			...kept, outcome: 'failed', detail: 'the control plane refused the release: entry module is not among the uploaded files (build b1)',
		});
	});

	it('keeps what a push prints from the hand-over\'s answer, and never retries over it (#2951)', () => {
		const dataLoss = { status: 'passed', authored: 2 };
		expect(publishedOf({ id: 'v1', admission: 'admitted', dataLoss, warnings: ['surface gone'], revision: 'r' }))
			.toEqual({ versionId: 'v1', admission: 'admitted', dataLoss, warnings: ['surface gone'] });
		// A replayed hand-over carries no warnings; a shape the record cannot hold is left out, not retried.
		expect(publishedOf({ id: 'v1', admission: 'pending', dataLoss: { status: 'odd' }, warnings: 'x' })).toEqual({ versionId: 'v1', admission: 'pending' });
		expect(publishedOf({ id: 'v1', admission: 'admitted', warnings: [] })).toEqual({ versionId: 'v1', admission: 'admitted' });
		expect(publishedOf({ admission: 'admitted' })).toBeNull();
		expect(publishedOf(null)).toBeNull();
	});

	it('ends on a refusal the control plane decided, and hands over again what was only held', () => {
		const held = { type: 'about:blank', detail: 'scope store driver is being rolled out; try again in a few minutes' };
		expect([
			refusedForGood(400, { code: 'validation_failed' }),
			refusedForGood(422, { type: 'about:blank' }),
			refusedForGood(409, { code: 'conflict', detail: 'this push would CREATE a new app' }),
		]).toEqual([true, true, true]);
		expect([refusedForGood(409, held), refusedForGood(409, null), refusedForGood(429, null), refusedForGood(503, { code: 'unavailable' })])
			.toEqual([false, false, false, false]);
	});
});

describe('the agent runs accepted builds from its alarm', () => {
	const agent = readFileSync(fileURLToPath(new URL('../src/agent.ts', import.meta.url)), 'utf8');

	it("holds a build on its team's standing, asked of the control plane as the platform (D-88)", () => {
		expect(agent).toMatch(/paused: \(build\) => paymentPause\(\(path, init\) => \{\s*const headers = new Headers\(init\?\.headers\);\s*headers\.set\('x-service-token', this\.env\.CP_SERVICE_TOKEN \?\? ''\);\s*return this\.env\.CONTROL_PLANE_SVC\.fetch\(`https:\/\/control-plane\/api\$\{path\}`, \{ \.\.\.init, headers \}\);\s*\}, build\.tenant\),/);
	});

	it('queues a build that waited out its vertical again rather than failing it', () => {
		expect(agent).toMatch(/if \(error instanceof BuildWaitExpired && accepted\?\.requeueOnWait\) throw error;/);
		expect(agent).toMatch(/if \(error instanceof BuildWaitExpired\) return 'requeue';/);
		// Its wait ends with the time it may still be started in, which is short for one scope's build (D-94).
		expect(agent).toMatch(/startBy: build\.acceptedAt \+ startWindowMs\(build\),/);
		expect(agent).toMatch(/let waitMs = accepted \? queueWaitMs\(accepted\.startBy, Date\.now\(\)\) : BUILD_WAIT_MS;[\s\S]*?\}, waitMs\);/);
		expect(agent).toMatch(/override async alarm\(\): Promise<void> \{\s*await this\.#accepted\.tick\(\);/);
	});

	it('stages an accepted build\'s kept snapshot on every start, and keeps it before answering', () => {
		expect(agent).toMatch(/\} else if \(accepted\?\.submitted !== undefined\) \{[\s\S]*?if \(!await stageKeptSource\(this\.ctx\.storage, buildId, sb, '\/build\/snapshot\.json'\)\) \{\s*throw new SourceBuildError\(/);
		// Staged: one that streamed in unread names where it builds from only there.
		expect(agent).toMatch(/submittedDirectory \?\?= await stagedDirectory\(sb, '\/build\/snapshot\.json'\);/);
		expect(agent).toMatch(/source: \{\s*keep: async \(buildId, snapshot\) => \{[\s\S]*?await dropUnfinished\(this\.ctx\.storage, this\.#keeping\);\s*this\.#keeping\.add\(buildId\);\s*try \{\s*await keepSource\(this\.ctx\.storage, buildId, snapshot\);\s*\} finally \{\s*this\.#keeping\.delete\(buildId\);/);
		expect(agent).toMatch(/drop: \(buildId\) => dropSource\(this\.ctx\.storage, buildId\),/);
		// Kept before the 202, so the answer means the tree is durable.
		expect(agent).toMatch(/await this\.#accepted\.accept\(\{ buildId[\s\S]{0,1300}return json\(202, \{ buildId \}\);/);
	});

	it('keeps whose push a build is, and its scope, and names both at the hand-over, where they are judged and recorded (D-94)', () => {
		expect(agent).toMatch(/const builtForScope = req\.headers\.get\(BUILT_FOR_SCOPE_HEADER\) \?\? undefined;\s*const pushedBy = req\.headers\.get\(PUSHED_BY_HEADER\) \?\? undefined;\s*const planeSwitches = req\.headers\.get\(PLATFORM_SWITCHES_HEADER\) \?\? undefined;\s*const fresh = await this\.#accepted\.accept\(\{ buildId, tenant: this\.#tenant, \.\.\.\(builtForScope \? \{ builtForScope \} : \{\}\), \.\.\.\(pushedBy \? \{ pushedBy \} : \{\}\), \.\.\.\(planeSwitches !== undefined \? \{ planeSwitches \} : \{\}\), \.\.\.build \}, streamed\);/);
		expect(agent).toMatch(/\.\.\.\(build\.builtForScope \? \{ \[BUILT_FOR_SCOPE_HEADER\]: build\.builtForScope \} : \{\}\),\s*\.\.\.\(build\.pushedBy \? \{ \[PUSHED_BY_HEADER\]: build\.pushedBy \} : \{\}\),/);
	});

	it('hands the login over in the kept release alone, whose copy ends with it, and never in a header (#4443)', () => {
		expect(agent).toMatch(/if \(accepted\.login\) form\.set\(BUILDER_LOGIN_FIELD, JSON\.stringify\(accepted\.login\)\);/);
		expect(agent).toMatch(/submitted: build\.submitted, login: build\.login \}/);
		expect(agent).toMatch(/build = \{ slug: source\.slug, request: source\.scalars, login: source\.login \};/);
		expect(agent).toMatch(/build = \{ slug, request: parsed\.data, login: login\.data \};/);
		expect(agent.match(/BUILDER_LOGIN_FIELD/g)).toHaveLength(2);
	});

	it('keeps a built release and leaves the record building until the control plane answers', () => {
		expect(agent).toMatch(/if \(!release\.ok\) \{\s*void this\.#flushCheckRuns\(\);\s*return 'finished';\s*\}\s*await keepRelease\(this\.ctx\.storage, build\.buildId, release\);\s*return 'built';/);
		expect(agent).toMatch(/if \(accepted\) \{[\s\S]*?await log\.begin\('hand the release to the control plane'\);\s*\} else \{\s*\/\/[^\n]*\s*if \(keepsPlace\) await place\?\.keep\(buildId\);\s*await log\.finish\('built'\);/);
		// A given-up build drops what it kept.
		expect(agent).toMatch(/async #abandonAccepted\(build: AcceptedBuild, reason: AbandonReason\): Promise<void> \{\s*await dropRelease\(this\.ctx\.storage, build\.buildId\);/);
	});

	it('reports an eligible build as check runs at its start and at each end, never failing the build (#2957)', () => {
		// Queued before the build starts, read from the switch and the project's repository.
		expect(agent).toMatch(/this\.#tenant \|\|= build\.tenant;\s*await this\.#queueCheckRuns\(build\);\s*try \{/);
		expect(agent).toMatch(/enabled: this\.env\.GITHUB_CHECK_RUNS,/);
		expect(agent).toMatch(/async #queueCheckRuns\(build: AcceptedBuild\): Promise<void> \{\s*try \{[\s\S]*?\} catch \(error\) \{\s*\/\/ A report must not stop a build\./);
		// Sent again at a hand-over's end, at a give-up, and from the alarm.
		expect(agent).toMatch(/if \(outcome === 'finished'\) void this\.#flushCheckRuns\(\);/);
		expect(agent).toMatch(/await this\.#abandonAccepted\(build, reason\);\s*\} finally \{\s*void this\.#flushCheckRuns\(\);/);
		expect(agent).toMatch(/await this\.#accepted\.tick\(\);\s*await this\.#flushCheckRuns\(\);/);
	});
});

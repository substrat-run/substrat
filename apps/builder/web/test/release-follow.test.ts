/**
 * The studio follows a release the plane accepted to the version it published, at the CLI's
 * cadence and within its bounds. Driven with an injected clock: no real waits.
 */
import { describe, expect, it } from 'vitest';
import { ApiError } from '../src/api.js';
import { RELEASE_FOLLOW_MS, RELEASE_READ_FAILURES, followRelease, type ReleaseProgress } from '../src/release-follow.js';

const ID = '01JC8M3T6Q9V5W7X2Y4Z6A8B0C';

function clock() {
	let t = 0;
	const slept: number[] = [];
	return { now: () => t, sleep: async (ms: number) => { slept.push(ms); t += ms; }, slept };
}

/** Reads answered in order; an Error entry is thrown. */
function reads(...answers: Array<ReleaseProgress | Error>) {
	let n = 0;
	return {
		read: async (): Promise<ReleaseProgress> => {
			const a = answers[Math.min(n++, answers.length - 1)]!;
			if (a instanceof Error) throw a;
			return a;
		},
		count: () => n,
	};
}

const building: ReleaseProgress = { state: 'building', buildId: ID };
const publishing: ReleaseProgress = { state: 'publishing', buildId: ID };
const published: ReleaseProgress = { state: 'published', buildId: ID, release: { id: 'ver_1', admission: 'admitted' } };

describe('followRelease', () => {
	it('reads until the build is published, quick at first, saying each time it moves on', async () => {
		const c = clock();
		const states: string[] = [];
		const r = reads(building, building, building, publishing, publishing, published);
		expect(await followRelease(ID, { read: r.read, ...c, onState: (s) => states.push(s) })).toEqual({ id: 'ver_1', admission: 'admitted' });
		expect(c.slept).toEqual([2_000, 5_000, 10_000, 15_000, 15_000, 15_000]);
		expect(states).toEqual(['building', 'publishing']);
	});

	it('keeps reading while a copy runs, telling each read the last answer and waiting its Retry-After', async () => {
		const copying: ReleaseProgress<string> = { state: 'copying', buildId: ID, versionId: 'ver_1', progress: { pages: 1, rows: 10, attempt: 1 }, retryAfter: 5 };
		const seen: Array<string | null> = [];
		const answers: Array<ReleaseProgress<string>> = [copying, copying, { state: 'published', buildId: ID, release: 'slot' }];
		const states: string[] = [];
		const c = clock();
		const out = await followRelease<string>(ID, { read: async (last) => { seen.push(last?.state ?? null); return answers.shift()!; }, ...c, onState: (s) => states.push(s) });
		expect(out).toBe('slot');
		expect(seen).toEqual([null, 'copying', 'copying']);
		// After a copying answer, its Retry-After (5 s) is the wait, not the build's cadence.
		expect(c.slept).toEqual([2_000, 5_000, 5_000]);
		expect(states).toEqual(['building', 'copying']);
	});

	it("ends with the plane's sentence when the build failed", async () => {
		const r = reads(building, { state: 'failed', buildId: ID, detail: "the project's `test` script failed in the platform build (exit 1)" });
		await expect(followRelease(ID, { read: r.read, ...clock() })).rejects.toThrow("the project's `test` script failed");
	});

	it('rides out the network, a 5xx and a 429 in a row up to the bound, and stops at once on a refusal', async () => {
		const flaky = reads(new TypeError('Failed to fetch'), new ApiError('down', 503, {}), new ApiError('busy', 429, {}), building, published);
		expect(await followRelease(ID, { read: flaky.read, ...clock() })).toMatchObject({ id: 'ver_1' });
		const down = reads(new ApiError('down', 502, {}));
		await expect(followRelease(ID, { read: down.read, ...clock() })).rejects.toThrow('down');
		expect(down.count()).toBe(RELEASE_READ_FAILURES);
		const refused = reads(new ApiError('no such build', 404, {}));
		await expect(followRelease(ID, { read: refused.read, ...clock() })).rejects.toThrow('no such build');
		expect(refused.count()).toBe(1);
	});

	it('stops before the next read once aborted, as the pane going away does', async () => {
		const abort = new AbortController();
		const r = reads(building);
		const c = clock();
		const following = followRelease(ID, { read: r.read, now: c.now, sleep: async (ms) => { await c.sleep(ms); if (r.count() === 2) abort.abort(new Error('stopped')); }, signal: abort.signal });
		await expect(following).rejects.toThrow('stopped');
		expect(r.count()).toBe(2);
	});

	it('gives up following once the bound has passed, and says the platform may still finish it', async () => {
		const c = clock();
		const r = reads(building);
		await expect(followRelease(ID, { read: r.read, ...c, followMs: 120_000 })).rejects.toThrow(`build ${ID} was not published within 2 minutes`);
		expect(RELEASE_FOLLOW_MS).toBe(150 * 60_000);
	});
});

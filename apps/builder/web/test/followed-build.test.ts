/**
 * A studio page remembers the accepted build it follows, so a reload picks it up (D-66). Driven with
 * a map for the browser's storage and an injected clock: no real waits.
 */
import { describe, expect, it } from 'vitest';
import { ApiError } from '../src/api.js';
import { followedBuild, followRemembered, rememberFollowed, type FollowedAt, type KeyStore } from '../src/followed-build.js';
import { RELEASE_FOLLOW_MS, type ReleaseProgress } from '../src/release-follow.js';

function store(): KeyStore & { map: Map<string, string> } {
	const map = new Map<string, string>();
	return { map, getItem: (k) => map.get(k) ?? null, setItem: (k, v) => void map.set(k, v), removeItem: (k) => void map.delete(k) };
}

function clock(start = 0) {
	let t = start;
	return { now: () => t, sleep: async (ms: number) => { t += ms; } };
}

/** Reads answered in order, the last repeating; an Error entry is thrown. */
const reads = (...answers: Array<ReleaseProgress | Error>) => {
	let n = 0;
	return async (): Promise<ReleaseProgress> => {
		const a = answers[Math.min(n++, answers.length - 1)]!;
		if (a instanceof Error) throw a;
		return a;
	};
};

const build = { buildId: 'b1', slug: 'acme/crm', acceptedAt: 0 };
const building: ReleaseProgress = { state: 'building', buildId: 'b1' };
const published: ReleaseProgress = { state: 'published', buildId: 'b1', release: { id: 'ver_1', admission: 'admitted' } };

describe('the build a studio page follows', () => {
	it('is remembered while followed, and forgotten once it has an outcome or the plane refuses it', async () => {
		const s = store();
		const at: FollowedAt = { store: s, project: 'p1', kind: 'release' };
		let seen: unknown = null;
		const read = reads(building, published);
		const followed = followRemembered(at, build, { ...clock(), read: async () => { seen = followedBuild(at, 0); return read(); } });
		await expect(followed).resolves.toEqual({ id: 'ver_1', admission: 'admitted' });
		expect(seen).toEqual(build);
		expect(s.map.size).toBe(0);

		for (const outcome of [{ state: 'failed', buildId: 'b1', detail: 'install failed' } as const, new ApiError('no such build', 404, null)]) {
			await expect(followRemembered(at, build, { ...clock(), read: reads(outcome) })).rejects.toThrow();
			expect(followedBuild(at, 0)).toBeNull();
		}
	});

	it('is kept when the follow is cut short, and picked up again counting from when it was accepted', async () => {
		const s = store();
		const at: FollowedAt = { store: s, project: 'p1', kind: 'run-production' };
		const abort = new AbortController();
		const cut = followRemembered(at, build, { ...clock(), read: async () => { abort.abort(); return building; }, signal: abort.signal });
		await expect(cut).rejects.toThrow();
		await expect(followRemembered(at, build, { ...clock(), read: reads(new ApiError('busy', 503, null)) })).rejects.toThrow(/busy/);
		expect(followedBuild(at, 0)).toEqual(build);
		// Another project, or the other slot, remembers nothing of it.
		expect(followedBuild({ ...at, project: 'p2' }, 0)).toBeNull();
		expect(followedBuild({ ...at, kind: 'run-sample' }, 0)).toBeNull();

		// Reloaded near the bound: followed only to the bound set when the plane accepted it, then forgotten.
		const late = clock(RELEASE_FOLLOW_MS - 20_000);
		await expect(followRemembered(at, build, { ...late, read: reads(building) })).rejects.toThrow(/within 150 minutes of being accepted/);
		expect(late.now()).toBeLessThan(RELEASE_FOLLOW_MS + 20_000);
		expect(s.map.size).toBe(0);
	});

	it('answers none for a stale or malformed entry, and drops it', () => {
		const s = store();
		const at: FollowedAt = { store: s, project: 'p1', kind: 'release' };
		rememberFollowed(at, build);
		expect(followedBuild(at, RELEASE_FOLLOW_MS + 1)).toBeNull();
		expect(s.map.size).toBe(0);
		s.setItem('substrat.studio.following:p1:release', '{"buildId":"b1"}');
		expect(followedBuild(at, 0)).toBeNull();
		expect(s.map.size).toBe(0);
		expect(followedBuild({ ...at, store: null }, 0)).toBeNull();
	});
});

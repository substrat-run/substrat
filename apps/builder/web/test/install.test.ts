import { describe, expect, it } from 'vitest';
import { followedBuild, type FollowedAt } from '../src/followed-build.js';
import { buildForPlace, installedText, missingText, rememberBuilt, rememberedBuilt, resumeBuild, type BuildCalls } from '../src/install.js';
import type { ReleaseProgress } from '../src/release-follow.js';

describe('the studio’s install of a plugin (D-94)', () => {
	it('says where the installed plugin is, and when nobody can sign in there', () => {
		const done = { outcome: 'installed' as const, scopeId: 's', versionId: 'v2', seated: 'reconciled' as const, hostname: 'board.acme.test', signsIn: true };
		expect(installedText(done)).toBe('It is at board.acme.test. Sign in there as you did here.');
		expect(installedText({ ...done, signsIn: false })).toContain('no sign-in');
		expect(installedText({ ...done, hostname: null, signsIn: false })).toContain('no address');
		expect(installedText({ ...done, seated: 'pending' })).toContain('within a few minutes');
	});

	it('says what the team lacks and who adds it, and nothing when it has it all', () => {
		expect(missingText([])).toBeNull();
		expect(missingText(['invoicing', 'stickers'])).toMatch(/does not have invoicing, stickers yet.*Ask the workspace’s owner/);
	});

	it('remembers a built version per project until it is installed, and reads nothing from a broken entry', () => {
		const kept = new Map<string, string>();
		const store = { getItem: (k: string) => kept.get(k) ?? null, setItem: (k: string, v: string) => void kept.set(k, v), removeItem: (k: string) => void kept.delete(k) };
		rememberBuilt(store, 'p1', { id: 'v2', version: '1.1.0' });
		expect(rememberedBuilt(store, 'p1')).toEqual({ id: 'v2', version: '1.1.0' });
		expect(rememberedBuilt(store, 'p2')).toBeNull();
		rememberBuilt(store, 'p1', null);
		expect(rememberedBuilt(store, 'p1')).toBeNull();
		for (const key of ['{', '{"id":1}']) {
			kept.set('substrat.studio.built:p1', key);
			expect(rememberedBuilt(store, 'p1')).toBeNull();
		}
		expect(rememberedBuilt(null, 'p1')).toBeNull();
	});
});

describe('the studio’s build for one place follows the build the plane accepted (D-66)', () => {
	const kept = new Map<string, string>();
	const store = { getItem: (k: string) => kept.get(k) ?? null, setItem: (k: string, v: string) => void kept.set(k, v), removeItem: (k: string) => void kept.delete(k) };
	const at: FollowedAt = { store, project: 'p1', kind: 'release' };
	let t = 0;
	const tools = { now: () => t, sleep: async (ms: number) => { t += ms; } };
	const accepted = { accepted: { buildId: 'b1', slug: 'acme/orders' } };
	const calls = (started: Awaited<ReturnType<BuildCalls['buildRelease']>>, ...answers: ReleaseProgress[]): BuildCalls & { reads: number } => {
		const c = { reads: 0, buildRelease: async () => started, releaseProgress: async () => answers[Math.min(c.reads++, answers.length - 1)]! };
		return c;
	};
	const published: ReleaseProgress = { state: 'published', buildId: 'b1', release: { id: 'ver_1', admission: 'admitted', version: '1.0.0' } };

	it('is built once the accepted build is published, and forgets it', async () => {
		kept.clear();
		const states: string[] = [];
		const c = calls(accepted, { state: 'building', buildId: 'b1' }, { state: 'publishing', buildId: 'b1' }, published);
		expect(await buildForPlace(c, at, '1.0.0', { ...tools, onState: (s) => states.push(s) })).toEqual({ id: 'ver_1', version: '1.0.0' });
		expect(states).toEqual(['building', 'publishing']);
		expect(followedBuild(at, t)).toBeNull();
	});

	it('says the plane’s sentence when the accepted build failed, and takes a finished release as it comes', async () => {
		kept.clear();
		await expect(buildForPlace(calls(accepted, { state: 'failed', buildId: 'b1', detail: 'the manifest names no entry' }), at, '1.0.0', tools)).rejects.toThrow('the manifest names no entry');
		expect(followedBuild(at, t)).toBeNull();
		expect(await buildForPlace(calls({ release: { id: 'ver_2', admission: 'admitted' } }), at, '1.1.0', tools)).toEqual({ id: 'ver_2', version: '1.1.0' });
	});

	it('is picked up again when the page is opened mid-build, and has nothing to resume otherwise', async () => {
		kept.clear();
		expect(await resumeBuild(calls(accepted, published), at, tools)).toBeNull();
		// The page went away while the build ran: the entry is kept when a follow is cut short.
		const gone = new AbortController();
		const cut = calls(accepted, { state: 'building', buildId: 'b1' });
		cut.releaseProgress = async () => { gone.abort(); return { state: 'building', buildId: 'b1' }; };
		await expect(buildForPlace(cut, at, '1.0.0', { ...tools, signal: gone.signal })).rejects.toThrow();
		expect(followedBuild(at, t)).toMatchObject({ buildId: 'b1', slug: 'acme/orders' });
		const again = calls(accepted, { state: 'building', buildId: 'b1' }, published);
		expect(await resumeBuild(again, at, tools)).toEqual({ id: 'ver_1', version: '1.0.0' });
		expect(again.reads).toBe(2);
		expect(followedBuild(at, t)).toBeNull();
	});
});

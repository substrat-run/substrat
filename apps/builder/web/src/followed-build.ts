/**
 * The build a studio page is following, remembered so a page reloaded or reopened while the
 * platform builds picks it up again (D-66), as `substrat push --follow` does for the CLI. The
 * platform keeps the build's record whoever follows it; without this, the page held the build's id
 * only while it was open, and a reload lost it.
 *
 * One entry per project and per kind of follow, in the browser's own storage: **Build release**, and
 * Run on each of the two preview slots. An entry is dropped once its build has an outcome (published,
 * failed, or refused by the plane), and once it is older than the studio would follow a build at all;
 * a page that went away, or a network that went quiet, leaves it for the next load. The follow routes
 * still decide what an id may read, so an entry naming another app's build reads nothing.
 */
import { ApiError } from './api.js';
import { RELEASE_FOLLOW_MS, followRelease, type FollowReleaseOptions, type ReleaseProgress } from './release-follow.js';

/** Which follow an entry is for: **Build release**, or Run on the sample or the production-data slot. */
export type FollowedKind = 'release' | 'run-sample' | 'run-production';

/** A build the plane accepted, as a page remembers it. `acceptedAt` is the page's clock, in ms. */
export interface FollowedBuild {
	buildId: string;
	slug: string;
	acceptedAt: number;
}

/** The part of `Storage` this needs, so a test can hand it a map. */
export interface KeyStore {
	getItem(key: string): string | null;
	setItem(key: string, value: string): void;
	removeItem(key: string): void;
}

/** Where one follow is remembered: the store (none when the browser refuses one), the project, the kind. */
export interface FollowedAt {
	store: KeyStore | null;
	project: string;
	kind: FollowedKind;
}

/** The browser's local storage, or none where it is refused (a private window, a blocked origin). */
export function browserStore(): KeyStore | null {
	try {
		const store = globalThis.localStorage;
		return store ?? null;
	} catch {
		return null;
	}
}

const keyOf = (at: FollowedAt): string => `substrat.studio.following:${at.project}:${at.kind}`;

/** Remember `build` for this project and kind, in place of any build it remembered before. */
export function rememberFollowed(at: FollowedAt, build: FollowedBuild): void {
	try {
		at.store?.setItem(keyOf(at), JSON.stringify(build));
	} catch {
		// A full or refused store remembers nothing: the page follows as it would have anyway.
	}
}

/** Forget the build this project and kind remember, but only if it is `buildId`: a later one stays. */
export function forgetFollowed(at: FollowedAt, buildId: string): void {
	try {
		if (followedRaw(at)?.buildId === buildId) at.store?.removeItem(keyOf(at));
	} catch {
		// Nothing to forget in a store that cannot be read.
	}
}

function followedRaw(at: FollowedAt): FollowedBuild | null {
	const raw = at.store?.getItem(keyOf(at));
	if (!raw) return null;
	try {
		const v = JSON.parse(raw) as Partial<FollowedBuild>;
		return typeof v.buildId === 'string' && v.buildId && typeof v.slug === 'string' && v.slug && typeof v.acceptedAt === 'number' && Number.isFinite(v.acceptedAt)
			? { buildId: v.buildId, slug: v.slug, acceptedAt: v.acceptedAt }
			: null;
	} catch {
		return null;
	}
}

/**
 * The build this project and kind still follow, if any: one the page remembered and that is young
 * enough to follow. A malformed or stale entry is dropped and answered as none.
 */
export function followedBuild(at: FollowedAt, now: number = Date.now()): FollowedBuild | null {
	let build: FollowedBuild | null;
	try {
		build = followedRaw(at);
		if (!build && at.store?.getItem(keyOf(at))) at.store.removeItem(keyOf(at));
	} catch {
		return null;
	}
	if (build && now - build.acceptedAt > RELEASE_FOLLOW_MS) {
		forgetFollowed(at, build.buildId);
		return null;
	}
	return build;
}

/**
 * Follow `build` as `followRelease` does, remembering it while it is followed: the bound counts from
 * when the plane accepted it, not from this page's load, and the entry is forgotten once the build has
 * an outcome or the bound has passed. A follow cut short (the page aborting it, the network) keeps it.
 */
export async function followRemembered<T>(at: FollowedAt, build: FollowedBuild, opts: FollowReleaseOptions<T>): Promise<T> {
	rememberFollowed(at, build);
	const now = opts.now ?? Date.now;
	let settled = false;
	const read = async (last: ReleaseProgress<T> | null): Promise<ReleaseProgress<T>> => {
		try {
			const progress = await opts.read(last);
			if (progress.state === 'published' || progress.state === 'failed') settled = true;
			return progress;
		} catch (e) {
			// A refusal (no such build, not this app's) is an answer; a 5xx, a 429 or the network is not.
			if (e instanceof ApiError && e.status < 500 && e.status !== 429) settled = true;
			throw e;
		}
	};
	try {
		return await followRelease<T>(build.buildId, { ...opts, read, acceptedAt: build.acceptedAt });
	} finally {
		if (settled || now() - build.acceptedAt > (opts.followMs ?? RELEASE_FOLLOW_MS)) forgetFollowed(at, build.buildId);
	}
}

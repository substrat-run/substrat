/**
 * Following a release the plane accepted (#2951, D-66). With the builder's `STUDIO_ASYNC_BUILD` on,
 * **Build release** is answered 202 with the build's id as soon as the build is accepted, and the
 * studio reads its progress until it is published or refused, rather than holding one request open
 * for the whole build. The cadence and bounds are the CLI's (`substrat push --async-build`), and the
 * answer is the one a waited-for release gives: the version, or the sentence it was refused with.
 */
import { ApiError } from './api.js';

/**
 * Where an accepted build has got to, as the studio's follow routes answer it. `release` is what a
 * published build became: the version, for **Build release**; the slot the worker bound it to, for
 * Run (`POST /api/preview/follow/:buildId`).
 */
export type ReleaseProgress<T = { id: string; admission: string }> =
	| { state: 'building'; buildId: string }
	| { state: 'publishing'; buildId: string }
	/** A production-data Run's copy is still running (#2450): the next read continues it. */
	| { state: 'copying'; buildId: string; versionId: string; progress: { pages: number; rows: number; attempt: number }; retryAfter: number }
	| { state: 'published'; buildId: string; release: T }
	| { state: 'failed'; buildId: string; detail: string };

/** The waits before each read, the last repeating: a build refused at once is refused in seconds. */
export const RELEASE_POLL_MS = [2_000, 5_000, 10_000, 15_000] as const;
/** How long a release is followed: past the two hours the builder gives an accepted build. */
export const RELEASE_FOLLOW_MS = 150 * 60_000;
/** Reads in a row that may fail (the network, a 5xx, a 429) before the studio stops following. */
export const RELEASE_READ_FAILURES = 10;

export interface FollowReleaseOptions<T> {
	/** One read of the build's progress, told the last answer read; a refusal is an `ApiError`. */
	read: (last: ReleaseProgress<T> | null) => Promise<ReleaseProgress<T>>;
	/** Told each time the build moves on, so the dialog can say where it is. */
	onState?: (state: 'building' | 'publishing' | 'copying') => void;
	now?: () => number;
	sleep?: (ms: number) => Promise<void>;
	followMs?: number;
	/** When the plane accepted the build, on `now`'s clock: the bound counts from it. Absent, from now. */
	acceptedAt?: number;
	/** Aborting it stops following before the next read: the build itself goes on, on the platform. */
	signal?: AbortSignal;
}

/** A read worth trying again: the network, or a plane that is briefly down or busy. */
const transient = (e: unknown): boolean => !(e instanceof ApiError) || e.status >= 500 || e.status === 429;

/**
 * Follow build `buildId` to the version it published. Throws with the plane's sentence when the
 * build failed, with the refusal when a read is refused, and with a sentence of its own when the
 * build is not published within the bound or the plane cannot be read.
 */
export async function followRelease<T = { id: string; admission: string }>(buildId: string, opts: FollowReleaseOptions<T>): Promise<T> {
	const now = opts.now ?? Date.now;
	const sleep = opts.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
	const deadline = (opts.acceptedAt ?? now()) + (opts.followMs ?? RELEASE_FOLLOW_MS);
	let seen: ReleaseProgress<T>['state'] = 'building';
	let failures = 0;
	let last: ReleaseProgress<T> | null = null;
	opts.onState?.('building');
	for (let read = 0; ; read++) {
		// A copy running says when to call again (its Retry-After); otherwise the build's own cadence.
		await sleep(last?.state === 'copying' ? Math.max(1, last.retryAfter) * 1000 : RELEASE_POLL_MS[Math.min(read, RELEASE_POLL_MS.length - 1)]!);
		opts.signal?.throwIfAborted();
		if (now() > deadline) {
			throw new Error(
				`build ${buildId} was not published within ${Math.round((opts.followMs ?? RELEASE_FOLLOW_MS) / 60_000)} minutes of being accepted; ` +
					'the platform may still finish it, and the dashboard lists what it published',
			);
		}
		let progress: ReleaseProgress<T>;
		try {
			progress = await opts.read(last);
		} catch (e) {
			if (!transient(e) || ++failures >= RELEASE_READ_FAILURES) throw e;
			continue;
		}
		failures = 0;
		last = progress;
		if (progress.state === 'failed') throw new Error(progress.detail);
		if (progress.state === 'published') return progress.release;
		if (progress.state !== seen) opts.onState?.(progress.state);
		seen = progress.state;
	}
}

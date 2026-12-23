/**
 * Who may build a vertical right now (#2795).
 *
 * A source build runs in a sandbox of its own (`build:<buildId>`), so two builds have
 * nothing to fight over unless they build the SAME vertical: then they write the same
 * project entry and, for a hosted repository, push to the same branch. So builds are
 * serialized per vertical and nowhere else, and a build that finds its vertical taken
 * WAITS for it rather than being refused. The refusal is what turned every overlap in a
 * workspace — another vertical's deploy, a preview, a studio turn — into a red merge
 * nobody re-ran, since nothing between the builder and a CI job retried it.
 *
 * The wait is bounded, and running out of it is the one refusal left: the caller reads
 * it as the 409 it always was, which the CLI retries.
 */
import { PROBLEM_CONTENT_TYPE } from '@substrat-run/contracts';
import { refusalProblem, SourceBuildError } from './problem.js';

/**
 * How long a build waits for its vertical before it is refused. Short on purpose: the wait
 * and the build both happen before the caller sees a response header, and Node's `fetch`
 * (which the CLI submits with) gives up on a response with no headers after five minutes.
 * Longer contention is the CLI's to ride out, by retrying the refusal.
 */
export const BUILD_WAIT_MS = 2 * 60_000;
/** How long one sandbox command of a source build may run, at most. */
export const BUILD_COMMAND_TIMEOUT_MS = 10 * 60_000;

/**
 * How long a source build may hold its sandbox, from the moment it is claimed: queue wait,
 * every command and every file read and write. A build starts a sandbox of its own and
 * destroys it when it ends, so this bounds the sandbox's age, which the container's
 * `rollout_active_grace_period` in wrangler.jsonc has to outlast (#3259). A per-command cap
 * alone bounds nothing: a build runs a dozen commands, and each may take the whole cap.
 */
export const BUILD_LIFETIME_MS = 45 * 60_000;

/** A build that ran past `BUILD_LIFETIME_MS`. */
export class BuildLifetimeExpired extends SourceBuildError {
	constructor() {
		super(`the build ran past its ${BUILD_LIFETIME_MS / 60_000}-minute limit`);
	}
}

/** A command that ran for all the time it may: the build's own doing, so it is not started again. */
export class CommandTimedOut extends SourceBuildError {
	constructor() {
		super(`a command of the build ran past its ${BUILD_COMMAND_TIMEOUT_MS / 60_000}-minute limit`);
	}
}

/** The timeout one command gets: the per-command cap, or what is left of the build's lifetime. */
export function commandBudget(deadline: number, now: number): number {
	const left = deadline - now;
	if (left <= 0) throw new BuildLifetimeExpired();
	return Math.min(BUILD_COMMAND_TIMEOUT_MS, left);
}

/** `work`, refused once the build's lifetime runs out (a sandbox file read has no timeout of its own). */
export async function beforeDeadline<T>(deadline: number, work: () => Promise<T>, now = Date.now()): Promise<T> {
	const left = deadline - now;
	if (left <= 0) throw new BuildLifetimeExpired();
	let timer: ReturnType<typeof setTimeout> | undefined;
	try {
		return await Promise.race([
			work(),
			new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new BuildLifetimeExpired()), left); }),
		]);
	} finally {
		if (timer !== undefined) clearTimeout(timer);
	}
}
/** How often a waiting build looks again at a studio operation holding its project. */
export const BUILD_POLL_MS = 1_000;

/** The refusal's first words, whoever is refused — the words the CLI retries on. */
export const BUILD_BUSY = 'project operation already in progress';

/** What holds a project, in words a person reads, and since when (epoch ms) when that is known. */
export interface Occupant {
	what: string;
	since?: number;
}

/**
 * The busy refusal's sentence: the CLI's words first (or another route's own), then who holds
 * the project and for how long.
 */
export function busyDetail(occupant: Occupant | null, now: number, prefix: string = BUILD_BUSY): string {
	if (!occupant) return `${prefix}: another operation`;
	if (occupant.since === undefined) return `${prefix}: ${occupant.what}`;
	return `${prefix}: ${occupant.what}, started ${Math.max(0, Math.round((now - occupant.since) / 1000))} s ago`;
}

/**
 * The 409 itself. The occupant is also a member of its own, so the studio can say what it is
 * waiting for without parsing the sentence; like `diagnostic`, a private member of this hop.
 */
export function busyRefusal(occupant: Occupant | null, now: number, prefix: string = BUILD_BUSY): Response {
	const problem = refusalProblem(409, busyDetail(occupant, now, prefix));
	const member = {
		what: occupant?.what ?? 'another operation',
		...(occupant?.since === undefined ? {} : { startedAt: new Date(occupant.since).toISOString() }),
	};
	return new Response(JSON.stringify({ ...problem, occupant: member }), {
		status: problem.status,
		headers: { 'content-type': PROBLEM_CONTENT_TYPE },
	});
}

/**
 * The wait ran out; the vertical is still being built, or worked on in the studio. An earlier
 * build is named here; a studio operation is not the queue's to name, so the caller does.
 */
export class BuildWaitExpired extends Error {
	constructor(readonly occupant: Occupant | null = null) {
		super(busyDetail(occupant, Date.now()));
	}
}

export class BuildQueue {
	#tails = new Map<string, Promise<void>>();
	/** Each vertical being built, and when its build began. */
	readonly #building = new Map<string, number>();

	constructor(private readonly opts: { waitMs: number; pollMs: number } = { waitMs: BUILD_WAIT_MS, pollMs: BUILD_POLL_MS }) {}

	/** Whether a build of this vertical is running (not merely waiting). */
	building(key: string): boolean {
		return this.#building.has(key);
	}

	/** The running build of this vertical as an occupant a busy refusal names; null when none runs. */
	occupant(key: string): Occupant | null {
		const since = this.#building.get(key);
		return since === undefined ? null : { what: `a build of ${key}`, since };
	}

	/**
	 * Run `fn` once every earlier build of `key` has ended and `blocked()` is false — a
	 * studio operation on the same project, which is not a build and so is not queued here.
	 * `waitMs` shortens the wait for a build that may not start that late; a free vertical is
	 * taken even when nothing is left of it.
	 */
	async run<T>(key: string, blocked: () => boolean, fn: () => Promise<T>, waitMs = this.opts.waitMs): Promise<T> {
		const prev = this.#tails.get(key) ?? Promise.resolve();
		let release!: () => void;
		const mine = new Promise<void>((resolve) => { release = resolve; });
		// The next build waits for this one AND everything before it: a build that gives up
		// waiting releases its own place, never the place of the build it was waiting on.
		const tail = prev.then(() => mine);
		this.#tails.set(key, tail);
		// Forgotten once the whole chain has run, not when this build stops waiting: a build
		// that gives up while an earlier one runs must leave that one queued in front.
		void tail.then(() => { if (this.#tails.get(key) === tail) this.#tails.delete(key); });
		const deadline = Date.now() + waitMs;
		try {
			if (!(await before(prev, waitMs))) throw new BuildWaitExpired(this.occupant(key) ?? { what: `a build of ${key}` });
			while (blocked()) {
				if (Date.now() >= deadline) throw new BuildWaitExpired();
				await new Promise((resolve) => setTimeout(resolve, this.opts.pollMs));
			}
			this.#building.set(key, Date.now());
			try {
				return await fn();
			} finally {
				this.#building.delete(key);
			}
		} finally {
			release();
		}
	}
}

/** Whether `p` settled within `ms`; the timer is cleared either way. */
async function before(p: Promise<void>, ms: number): Promise<boolean> {
	let timer: ReturnType<typeof setTimeout> | undefined;
	try {
		return await Promise.race([
			p.then(() => true),
			new Promise<boolean>((resolve) => { timer = setTimeout(() => resolve(false), ms); }),
		]);
	} finally {
		if (timer !== undefined) clearTimeout(timer);
	}
}

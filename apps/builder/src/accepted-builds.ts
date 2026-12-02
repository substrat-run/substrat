/**
 * A source build that runs without a client holding the request (#2951).
 *
 * `POST /internal/build` answers once the build has finished, so whoever asked has to wait for
 * it and retry a busy builder. A build started by an event has nobody to do either. An accepted
 * build is answered at once with its id, and the agent carries it through to an outcome on the
 * same record a waited-for build keeps (`build-log.ts`, `GET /internal/builds/:id`).
 *
 * What makes it durable is the agent's storage and its alarm, not the request:
 *
 * - The build is stored before the answer, and the alarm is set to now.
 * - The alarm starts every stored build this isolate is not already running, then comes back
 *   while any is left. That is how a reset is noticed: the running set lives in memory and a
 *   reset empties it, so the next alarm finds the build stored and not running, and starts it
 *   again in a new sandbox. #2931 shows a build can lose its agent mid-run.
 * - A restart counts as an attempt, and after `ACCEPTED_ATTEMPTS` the build ends `interrupted`.
 * - A build that waited out its vertical's queue is not failed, as a waited-for build is (that
 *   caller retries the 409): it stays stored, the wait does not count as an attempt, and the next
 *   alarm queues it again, until `ACCEPTED_EXPIRY_MS` after it was accepted.
 *
 * Why not Cloudflare Workflows: a step's durability is only worth having if the work between two
 * steps survives, and a build's work lives in its container, which a reset loses. A Workflow step
 * would re-run the whole build on a retry, as the alarm does, while holding a service call open
 * for up to `BUILD_LIFETIME_MS` and leaving the queue per vertical and the studio's occupancy in
 * the agent anyway. Per-step retries become worth a Workflow once a build's steps keep their
 * results outside the container, which project gates (#2956) may bring.
 *
 * The storage, the run and the clock are passed in, so the rules above are tested in node; the
 * agent wires them to its Durable Object storage and to `#build`.
 */
import type { SourceBuildRequest } from '@substrat-run/contracts';
import type { BuildRecord } from './build-log.js';
import { interruptedRecord } from './build-log.js';

/** Storage key of one accepted build. Listed by prefix: entries hold a pinned revision, never a snapshot. */
export const ACCEPTED_PREFIX = 'accepted-build:';
/** Starts of one accepted build, the first included, before it ends `interrupted`. */
export const ACCEPTED_ATTEMPTS = 3;
/** How often the alarm comes back while an accepted build is stored. */
export const ACCEPTED_HEARTBEAT_MS = 30_000;
/** How long after acceptance a build may still be started, queue waits included. */
export const ACCEPTED_EXPIRY_MS = 2 * 60 * 60_000;

export interface AcceptedBuild {
	buildId: string;
	/**
	 * The tenant the agent builds for. The agent is named by it, but it learns it from a request's
	 * header, and an alarm after a reset arrives with none.
	 */
	tenant: string;
	slug: string;
	/** Always a pinned revision: a snapshot is tens of MB and is built while its caller waits. */
	request: SourceBuildRequest;
	/** Epoch ms. */
	acceptedAt: number;
	/** Starts so far, the running one included. */
	attempts: number;
}

/** What a run of an accepted build came to. `requeue`: it waited out its vertical's queue. */
export type AcceptedRunOutcome = 'finished' | 'requeue';

/** Why an accepted build was given up without an outcome of its own. */
export type AbandonReason = 'interrupted' | 'expired';

/** The slice of Durable Object storage this needs. */
export interface AcceptedStorage {
	get<T>(key: string): Promise<T | undefined>;
	put(key: string, value: unknown): Promise<void>;
	delete(key: string): Promise<boolean>;
	list<T>(options: { prefix: string }): Promise<Map<string, T>>;
	setAlarm(scheduledTime: number): Promise<void>;
}

export interface AcceptedBuildsOptions {
	/** Runs one start of the build. `build.attempts` above 1 means an earlier start was lost to a reset. */
	run(build: AcceptedBuild): Promise<AcceptedRunOutcome>;
	/** Records a build given up without an outcome of its own (`abandonedRecord`). */
	abandon(build: AcceptedBuild, reason: AbandonReason): Promise<void>;
	attempts?: number;
	heartbeatMs?: number;
	expiryMs?: number;
	now?: () => number;
}

export class AcceptedBuilds {
	/** The builds this isolate is running. A reset empties it, which is how the alarm tells. */
	readonly #running = new Set<string>();
	readonly #attempts: number;
	readonly #heartbeatMs: number;
	readonly #expiryMs: number;
	readonly #now: () => number;

	constructor(private readonly storage: AcceptedStorage, private readonly opts: AcceptedBuildsOptions) {
		this.#attempts = opts.attempts ?? ACCEPTED_ATTEMPTS;
		this.#heartbeatMs = opts.heartbeatMs ?? ACCEPTED_HEARTBEAT_MS;
		this.#expiryMs = opts.expiryMs ?? ACCEPTED_EXPIRY_MS;
		this.#now = opts.now ?? Date.now;
	}

	/** Stores the build and sets the alarm to now. Nothing runs before the caller has its answer. */
	async accept(build: { buildId: string; tenant: string; slug: string; request: SourceBuildRequest }): Promise<void> {
		if (!build.request.revision || build.request.snapshot) throw new Error('an accepted build pins a revision');
		const entry: AcceptedBuild = { ...build, acceptedAt: this.#now(), attempts: 0 };
		await this.storage.put(`${ACCEPTED_PREFIX}${build.buildId}`, entry);
		await this.storage.setAlarm(this.#now());
	}

	/** The alarm: start what is stored and not running here, then come back while anything is left. */
	async tick(): Promise<void> {
		const stored = await this.storage.list<AcceptedBuild>({ prefix: ACCEPTED_PREFIX });
		let left = 0;
		for (const build of stored.values()) {
			if (this.#running.has(build.buildId)) {
				left++;
				continue;
			}
			if (this.#now() - build.acceptedAt > this.#expiryMs) {
				await this.#giveUp(build, 'expired');
				continue;
			}
			if (build.attempts >= this.#attempts) {
				await this.#giveUp(build, 'interrupted');
				continue;
			}
			const started = { ...build, attempts: build.attempts + 1 };
			// Stored before the run starts, so a reset during it is counted.
			await this.storage.put(`${ACCEPTED_PREFIX}${build.buildId}`, started);
			this.#start(started);
			left++;
		}
		if (left > 0) await this.storage.setAlarm(this.#now() + this.#heartbeatMs);
	}

	#start(build: AcceptedBuild): void {
		this.#running.add(build.buildId);
		const key = `${ACCEPTED_PREFIX}${build.buildId}`;
		void (async () => {
			try {
				const outcome = await this.opts.run(build);
				if (outcome === 'finished') await this.storage.delete(key);
				// A queue wait is not a lost start: the next alarm queues the build again.
				else await this.storage.put(key, { ...build, attempts: build.attempts - 1 });
			} catch (error) {
				// The run records its own failures, so a throw that gets out is the agent's, not the
				// build's. The build stays stored, and the next alarm starts it again as an attempt.
				console.error('source.build.accepted.run_threw', { buildId: build.buildId, attempt: build.attempts }, error);
			} finally {
				this.#running.delete(build.buildId);
			}
		})();
	}

	async #giveUp(build: AcceptedBuild, reason: AbandonReason): Promise<void> {
		try {
			await this.opts.abandon(build, reason);
		} finally {
			await this.storage.delete(`${ACCEPTED_PREFIX}${build.buildId}`);
		}
	}
}

/** The record of an accepted build given up without an outcome of its own. */
export function abandonedRecord(kept: BuildRecord | undefined, build: AcceptedBuild, reason: AbandonReason, expiryMs = ACCEPTED_EXPIRY_MS): BuildRecord {
	if (reason === 'interrupted') {
		const sentence = `the build stopped before it finished, ${build.attempts} times; it was not started again`;
		// A record that already ended is the truer account, and is kept as it is.
		return interruptedRecord(kept, build.buildId, sentence) ?? kept!;
	}
	return {
		...(kept ?? { buildId: build.buildId, slug: build.slug, steps: [] }),
		outcome: 'failed',
		detail: `the build had not finished ${expiryMs / 60_000} minutes after it was accepted, waiting for its vertical included, and was not started again (build ${build.buildId})`,
	};
}

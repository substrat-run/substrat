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
 * - The build is stored before the answer, and the alarm is set to now. A build of submitted
 *   source keeps its snapshot first (kept-source.ts), so every start, a restart after a reset
 *   included, stages the same tree; the snapshot is dropped once the build has built, has failed or
 *   was given up, never while it may still have to start again.
 * - The alarm starts every stored build this isolate is not already running, then comes back
 *   while any is left. That is how a reset is noticed: the running set lives in memory and a
 *   reset empties it, so the next alarm finds the build stored and not running, and starts it
 *   again in a new sandbox. #2931 shows a build can lose its agent mid-run.
 * - A start is also lost when only its container fails under it, the agent living on: the run
 *   throws, and the build is started again after `ACCEPTED_RETRY_MS`. A build that failed for its
 *   own reasons does not throw: the run records it `failed`, and it is over.
 * - A restart counts as an attempt, and after `ACCEPTED_ATTEMPTS` the build ends `interrupted`.
 * - Builds of one vertical start in the order they were accepted, each once the one before it is
 *   over, its hand-over included. A waited-for build has its place in that order too (`arrive`). So a build started again never lands after a newer push of its app.
 * - A build that waited out its vertical's queue is not failed, as a waited-for build is (that
 *   caller retries the 409): it stays stored, the wait does not count as an attempt, and the next
 *   alarm queues it again, until `ACCEPTED_EXPIRY_MS` after it was accepted.
 * - A build pushed for one scope (D-94) may be started for `ACCEPTED_SCOPE_EXPIRY_MS` only, what a
 *   waited-for build may wait. Its pusher's right to build there was asked when the push arrived, and
 *   the control plane asks it again when the release is handed over, however often the build started
 *   (#4443). For that the build keeps their login, a person's data: in its entry and its kept release,
 *   both deleted when the build ends, and never on its record, in a log line or in an error.
 * - A build whose team's changes are paused (D-88: past its month's free allowance with no card on
 *   file) is not started. It is held as a queue wait is: it stays stored, the hold does not count as
 *   an attempt, and the alarm asks again every `ACCEPTED_HOLD_RECHECK_MS`, until the build's own
 *   window closes, when it ends saying it waited out the pause. Accepting the build does not make the
 *   window longer, for the reason the window above gives. A standing that cannot be read starts the
 *   build, as the plane's gate lets a change through on a usage read that failed.
 * - At most `TENANT_BUILD_LIMIT` builds of the team run at once (#2954, build-capacity.ts). The rest stay
 *   stored, as a held build does: no start is spent, the alarm asks again, and the build's record says
 *   once that it waits for a slot. A start refused because every build container is taken
 *   (`NoBuildCapacity`) is the same wait, `CAPACITY_RETRY_MS` long. A hand-over is no container, and
 *   is not counted.
 * - A build that built keeps its release (kept-release.ts) and moves to its second stage: the
 *   release is handed to the control plane, which publishes it as the deploy route does and meters
 *   its minutes. A hand-over the control plane did not answer is tried again by the next alarm
 *   from the kept release, never by building again, `ACCEPTED_DELIVERIES` times at most. The
 *   control plane answers a repeat with the version the first one published, so a hand-over whose
 *   answer was lost to a reset is safe to repeat.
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
import { BUILD_ID_REUSE_MS, problemCodeOf, sourceBuildPublished, sourceDataLossCheck, type SourceBuildPublished, type SourceBuildRequest, type StudioBuilderLogin } from '@substrat-run/contracts';
import { z } from 'zod';
import type { BuildRecord } from './build-log.js';
import { interruptedRecord } from './build-log.js';
import { BUILD_WAIT_MS } from './build-queue.js';
import { STANDING_TTL_MS } from './billing-standing.js';
import { CAPACITY_QUEUE_REASON, CAPACITY_RETRY_MS, NoBuildCapacity, TENANT_BUILD_LIMIT, tenantQueueReason } from './build-capacity.js';

/** Storage key of one accepted build. Listed by prefix: entries never hold a snapshot, which is kept apart. */
export const ACCEPTED_PREFIX = 'accepted-build:';

/**
 * Storage key of the mark that an id was accepted, holding when (D-66). Written with the build and
 * kept after it ends, apart from the build records: those are counted, so a busy tenant's newer
 * builds could push one out while the credential naming it still works.
 */
export const ACCEPTED_ID_PREFIX = 'accepted-id:';

/** How long a mark is kept: a day past the time an id may still be sent in. */
export const ACCEPTED_ID_KEPT_MS = BUILD_ID_REUSE_MS + 24 * 60 * 60_000;
/** Starts of one accepted build, the first included, before it ends `interrupted`. */
export const ACCEPTED_ATTEMPTS = 3;
/**
 * How long after each lost start the next one waits. A release of the builder replaces the containers
 * for minutes after its worker is live, and a start in that time can meet one that is going away: the
 * first wait is for a single lost container, the second outlasts a rollout.
 */
export const ACCEPTED_RETRY_MS = [30_000, 5 * 60_000] as const;
/** How often the alarm comes back while an accepted build is stored. */
export const ACCEPTED_HEARTBEAT_MS = 30_000;
/** How long after acceptance a build may still be started, queue waits included. */
export const ACCEPTED_EXPIRY_MS = 2 * 60 * 60_000;
/** The same for a build pushed for one scope (D-94): a waited-for build's queue wait, and no longer. */
export const ACCEPTED_SCOPE_EXPIRY_MS = BUILD_WAIT_MS;
/**
 * How often the alarm asks again whether a held build's team may make changes (D-88): as long as the
 * studio holds a team's standing, so a card added in Billing starts the build within about that.
 */
export const ACCEPTED_HOLD_RECHECK_MS = STANDING_TTL_MS;
/** Storage key of the place a waited-for build keeps after its answer (`arrive`), by build. */
export const KEPT_PLACE_PREFIX = 'kept-place:';
/**
 * How long such a place is kept when nobody says the build is over: longer than the control plane may
 * ask the app before a publish (five asks of up to a minute, 30 s apart), and the publish after it.
 */
export const PLACE_KEPT_MS = 10 * 60_000;
/** Hand-overs of a kept release, the first included, before the build ends without being published. */
export const ACCEPTED_DELIVERIES = 5;

/** The place in its vertical's order of a waited-for build that has built and is not over. */
interface KeptPlace {
	slug: string;
	/** When the build arrived (epoch ms). */
	at: number;
	until: number;
}

export interface AcceptedBuild {
	buildId: string;
	/**
	 * The tenant the agent builds for. The agent is named by it, but it learns it from a request's
	 * header, and an alarm after a reset arrives with none.
	 */
	tenant: string;
	slug: string;
	/** The scope it was pushed for (D-94), named at the hand-over so its release is judged within that scope's bounds. */
	builtForScope?: string;
	/** With `builtForScope`: the login the app is asked about again before the release is published (#4443). */
	login?: StudioBuilderLogin;
	/** The audited actor whose push it is, named at the hand-over so the release is recorded as theirs. */
	pushedBy?: string;
	/** The control plane's platform switches as it sent them with the request (`PLATFORM_SWITCHES_HEADER`), judged when the build runs. */
	planeSwitches?: string;
	/**
	 * A pinned revision, or, for submitted source, the request with its snapshot taken out: the
	 * snapshot is tens of MB and is kept in chunks of its own (`submitted`).
	 */
	request: SourceBuildRequest;
	/**
	 * Set when the build is of a submitted snapshot, kept apart under the build's id: where it builds
	 * from, absent for one that streamed in unread, which names it itself.
	 */
	submitted?: { directory?: string };
	/** Epoch ms. */
	acceptedAt: number;
	/** Starts so far, the running one included. */
	attempts: number;
	/** Set after a lost start: when the next may begin (epoch ms). Cleared when it does. */
	retryAt?: number;
	/** `deliver` once the build has built and kept its release: from then on only the hand-over runs. */
	stage?: 'build' | 'deliver';
	/** Hand-overs of the kept release so far, the running one included. */
	deliveries?: number;
	/** Why the last hand-over was not taken, for the record a build given up keeps. */
	lastDelivery?: string;
	/**
	 * Set while the build is held because its team's changes are paused (D-88): the control plane's
	 * sentence saying why, for the record of a build that waits out its window. Cleared when it starts.
	 */
	held?: string;
	/**
	 * Set while the build waits for a container (#2954): the sentence its record says, so it is said
	 * once. Cleared when it starts.
	 */
	queued?: string;
}

/** A build as it is sent to be accepted. */
export type BuildToAccept = Pick<AcceptedBuild, 'buildId' | 'tenant' | 'slug' | 'builtForScope' | 'login' | 'pushedBy' | 'planeSwitches' | 'request'>;

/**
 * What a run of an accepted build came to. `finished`: it ended with an outcome on its record (a
 * failed build). `requeue`: it waited out its vertical's queue. `built`: it built and kept its
 * release, which is to be handed over.
 */
export type AcceptedRunOutcome = 'finished' | 'requeue' | 'built';

/** What a hand-over came to: `finished` with the control plane's answer recorded, or to be tried again, and why. */
export type DeliveryOutcome = 'finished' | { retry: string };

/** Why an accepted build was given up without an outcome of its own. `paused`: it expired held (D-88). */
export type AbandonReason = 'interrupted' | 'expired' | 'undelivered' | 'paused';

/** How long after its acceptance this build may be started. */
export function startWindowMs(build: Pick<AcceptedBuild, 'builtForScope'>, expiryMs = ACCEPTED_EXPIRY_MS): number {
	return build.builtForScope ? Math.min(expiryMs, ACCEPTED_SCOPE_EXPIRY_MS) : expiryMs;
}

/** How long a start may wait for its vertical: a build's queue wait, or what is left of its window. */
export function queueWaitMs(startBy: number, now: number): number {
	return Math.max(0, Math.min(BUILD_WAIT_MS, startBy - now));
}

/** The slice of Durable Object storage this needs. */
export interface AcceptedStorage {
	get<T>(key: string): Promise<T | undefined>;
	put(key: string, value: unknown): Promise<void>;
	/** Several keys in one write: all of them, or none. */
	put(entries: Record<string, unknown>): Promise<void>;
	delete(key: string): Promise<boolean>;
	list<T>(options: { prefix: string }): Promise<Map<string, T>>;
	getAlarm(): Promise<number | null>;
	setAlarm(scheduledTime: number): Promise<void>;
}

/** A snapshot to keep: parsed, or its JSON in the pieces it streams in as (streamed-source.ts). */
export type SubmittedSnapshot = NonNullable<SourceBuildRequest['snapshot']> | AsyncIterable<string>;

export interface AcceptedBuildsOptions {
	/**
	 * Runs one start of the build. `build.attempts` above 1 means an earlier start was lost. A throw
	 * is a start lost now: the build is started again, until its attempts run out.
	 */
	run(build: AcceptedBuild): Promise<AcceptedRunOutcome>;
	/**
	 * Hands the kept release to the control plane once and records its answer. A throw is tried
	 * again, as `{ retry }` is: the release stays kept until a hand-over is `finished`.
	 */
	deliver(build: AcceptedBuild): Promise<DeliveryOutcome>;
	/** Records a build given up without an outcome of its own (`abandonedRecord`). */
	abandon(build: AcceptedBuild, reason: AbandonReason): Promise<void>;
	/**
	 * Where a submitted snapshot is kept between acceptance and the build no longer needing it
	 * (kept-source.ts). Without it, only a pinned revision is accepted.
	 */
	source?: {
		keep(buildId: string, snapshot: SubmittedSnapshot): Promise<void>;
		drop(buildId: string): Promise<void>;
	};
	/**
	 * Why the build's team may not make changes now (D-88), as the control plane says it, or null to
	 * start it. Asked before each start of a build, never before a hand-over. A throw starts the build.
	 */
	paused?(build: AcceptedBuild): Promise<string | null>;
	/**
	 * Says on the build's record why it waits for a container (#2954), called when the reason changes.
	 * A throw is logged: a record that could not be written never keeps a build from starting.
	 */
	queued?(build: AcceptedBuild, reason: string): Promise<void>;
	/** Builds that may run at once. Defaults to `TENANT_BUILD_LIMIT`. */
	tenantLimit?: number;
	attempts?: number;
	deliveries?: number;
	heartbeatMs?: number;
	holdRecheckMs?: number;
	expiryMs?: number;
	now?: () => number;
}

export class AcceptedBuilds {
	/** The builds this isolate is running. A reset empties it, which is how the alarm tells. */
	readonly #running = new Set<string>();
	/** Of those, the ones building: a hand-over holds no container. */
	readonly #building = new Set<string>();
	/** The waited-for builds not yet in the build queue, by vertical, in the order they arrived. A reset ends them. */
	readonly #waiting = new Map<string, Array<{ at: number }>>();
	/** The accept of each id under way, which the next one of the same id waits for. */
	readonly #accepting = new Map<string, Promise<boolean>>();
	readonly #attempts: number;
	readonly #deliveries: number;
	readonly #heartbeatMs: number;
	readonly #holdRecheckMs: number;
	readonly #expiryMs: number;
	readonly #now: () => number;
	readonly #tenantLimit: number;

	constructor(private readonly storage: AcceptedStorage, private readonly opts: AcceptedBuildsOptions) {
		this.#attempts = opts.attempts ?? ACCEPTED_ATTEMPTS;
		this.#deliveries = opts.deliveries ?? ACCEPTED_DELIVERIES;
		this.#heartbeatMs = opts.heartbeatMs ?? ACCEPTED_HEARTBEAT_MS;
		this.#holdRecheckMs = opts.holdRecheckMs ?? ACCEPTED_HOLD_RECHECK_MS;
		this.#expiryMs = opts.expiryMs ?? ACCEPTED_EXPIRY_MS;
		this.#now = opts.now ?? Date.now;
		this.#tenantLimit = opts.tenantLimit ?? TENANT_BUILD_LIMIT;
	}

	/**
	 * Stores the build and sets the alarm to now. Nothing runs before the caller has its answer. A
	 * submitted snapshot is kept before the build is stored, so a stored build always has its source:
	 * the request's own, or `streamed`, its JSON as it arrives, which is kept to its end first.
	 *
	 * An id is accepted once (D-66): false says it was before, and nothing new is stored. A repeat of
	 * a build still stored sees to it that an alarm is set, since the accept it repeats may have failed
	 * between the two. Accepts of one id run one at a time.
	 */
	async accept(build: BuildToAccept, streamed?: AsyncIterable<string>): Promise<boolean> {
		const { buildId } = build;
		const before = this.#accepting.get(buildId)?.catch(() => false);
		const turn = (async () => {
			await before;
			return await this.#known(buildId) ? false : await this.#acceptNew(build, streamed);
		})();
		this.#accepting.set(buildId, turn);
		try {
			return await turn;
		} finally {
			if (this.#accepting.get(buildId) === turn) this.#accepting.delete(buildId);
		}
	}

	/** Whether the id was accepted before; one whose build is still stored is left with an alarm set. */
	async #known(buildId: string): Promise<boolean> {
		if (await this.storage.get(`${ACCEPTED_PREFIX}${buildId}`)) {
			if (await this.storage.getAlarm() === null) await this.storage.setAlarm(this.#now());
			return true;
		}
		return await this.storage.get(`${ACCEPTED_ID_PREFIX}${buildId}`) !== undefined;
	}

	/** Stores the build and the mark of its id in one write, so a mark never stands for a build that was not stored. */
	async #store(build: AcceptedBuild): Promise<void> {
		await this.storage.put({
			[`${ACCEPTED_PREFIX}${build.buildId}`]: build,
			[`${ACCEPTED_ID_PREFIX}${build.buildId}`]: build.acceptedAt,
		});
	}

	async #acceptNew(build: BuildToAccept, streamed?: AsyncIterable<string>): Promise<boolean> {
		const { snapshot: parsed, ...request } = build.request;
		const snapshot = streamed ?? parsed;
		if (snapshot) {
			if (!this.opts.source) throw new Error('an accepted build pins a revision');
			// Until the entry is stored, nothing owns the kept snapshot: a failure up to then drops it.
			try {
				await this.opts.source.keep(build.buildId, snapshot);
				// Accepted once the source is here: the time it took to arrive is not the build's to lose.
				await this.#store({ ...build, request, submitted: { directory: streamed ? undefined : parsed?.directory }, acceptedAt: this.#now(), attempts: 0 });
			} catch (error) {
				await this.opts.source.drop(build.buildId);
				throw error;
			}
		} else {
			if (!request.revision) throw new Error('an accepted build pins a revision or submits source');
			await this.#store({ ...build, request, acceptedAt: this.#now(), attempts: 0 });
		}
		// Outside the try: a stored entry keeps its snapshot even if setting the alarm fails.
		await this.storage.setAlarm(this.#now());
		for (const [mark, at] of await this.storage.list<number>({ prefix: ACCEPTED_ID_PREFIX })) {
			if (this.#now() - at > ACCEPTED_ID_KEPT_MS) await this.storage.delete(mark);
		}
		return true;
	}

	/** An accepted build that has not ended, whether it waits, builds or is being handed over. */
	async first(): Promise<AcceptedBuild | undefined> {
		return (await this.storage.list<AcceptedBuild>({ prefix: ACCEPTED_PREFIX })).values().next().value;
	}

	/**
	 * Takes the place in `slug`'s order of a waited-for build arriving now: it builds after every build
	 * accepted or arrived before it, and an accepted build that comes later is not started before it has
	 * left. `inFront` answers when the build ahead of it came, or undefined once it is first; it leaves
	 * as it joins the build queue, which keeps the order from there, or when it gives up.
	 *
	 * One whose control plane says when it is over (#4443) does not leave as it joins: it calls `keep`
	 * once built, and its place is then stored, so a reset does not lose it, until `over`.
	 */
	arrive(slug: string): { inFront(): Promise<number | undefined>; leave(): void; keep(buildId: string): Promise<void> } {
		const place = { at: this.#now() };
		const places = this.#waiting.get(slug) ?? [];
		this.#waiting.set(slug, [...places, place]);
		return {
			inFront: async () => {
				const accepted = [...(await this.storage.list<AcceptedBuild>({ prefix: ACCEPTED_PREFIX })).values()].find((b) => b.slug === slug && b.acceptedAt <= place.at);
				const first = this.#waiting.get(slug)?.[0];
				return accepted?.acceptedAt ?? (first === place ? undefined : first?.at) ?? await this.#keptPlace(slug, place.at);
			},
			keep: (buildId) => this.storage.put(`${KEPT_PLACE_PREFIX}${buildId}`, { slug, at: place.at, until: this.#now() + PLACE_KEPT_MS } satisfies KeptPlace),
			leave: () => {
				const now = this.#waiting.get(slug) ?? [];
				if (!now.includes(place)) return;
				const left = now.filter((p) => p !== place);
				if (left.length) this.#waiting.set(slug, left);
				else this.#waiting.delete(slug);
				// What was held behind it may start. A ring that fails leaves the alarm's own next one.
				void this.#ring().catch((error) => console.error('source.build.accepted.ring_failed', { slug }, error));
			},
		};
	}

	/** Ends the place a waited-for build kept: its release is published, or never will be. */
	async over(buildId: string): Promise<void> {
		await this.storage.delete(`${KEPT_PLACE_PREFIX}${buildId}`);
		await this.#ring();
	}

	/** When the build of `slug` that keeps a place up to `at` arrived, if any does. Places past their time go. */
	async #keptPlace(slug: string, at: number): Promise<number | undefined> {
		let found: number | undefined;
		for (const [key, place] of await this.storage.list<KeptPlace>({ prefix: KEPT_PLACE_PREFIX })) {
			if (place.until <= this.#now()) await this.storage.delete(key);
			else if (place.slug === slug && place.at <= at) found ??= place.at;
		}
		return found;
	}

	/** The alarm: start what is stored and not running here, then come back while anything is left. */
	async tick(): Promise<void> {
		const stored = await this.storage.list<AcceptedBuild>({ prefix: ACCEPTED_PREFIX });
		let left = 0;
		let holding = 0;
		/** Each vertical with a build in front that is not over, and the pause that one is held on, if it is. */
		const inFront = new Map<string, string | undefined>();
		for (const { buildId, slug } of [...stored.values()].sort((a, b) => a.acceptedAt - b.acceptedAt)) {
			if (this.#running.has(buildId)) {
				inFront.set(slug, undefined);
				left++;
				continue;
			}
			// Read again: a build running when the list was read may have ended since.
			const build = await this.storage.get<AcceptedBuild>(`${ACCEPTED_PREFIX}${buildId}`);
			if (!build) continue;
			if (build.stage === 'deliver') {
				// Built and kept: the hand-over has its own count, and no expiry, since the build is done.
				if ((build.deliveries ?? 0) >= this.#deliveries) {
					await this.#giveUp(build, 'undelivered');
					continue;
				}
				const handing = { ...build, deliveries: (build.deliveries ?? 0) + 1 };
				await this.storage.put(`${ACCEPTED_PREFIX}${build.buildId}`, handing);
				this.#start(handing);
				inFront.set(slug, undefined);
				left++;
				continue;
			}
			if (this.#now() - build.acceptedAt >= startWindowMs(build, this.#expiryMs)) {
				await this.#giveUp(build, build.held ? 'paused' : 'expired');
				continue;
			}
			if (build.attempts >= this.#attempts) {
				await this.#giveUp(build, 'interrupted');
				continue;
			}
			const behind = inFront.has(slug);
			const heldInFront = inFront.get(slug);
			const behindWaiting = this.#waiting.get(slug)?.some((place) => place.at < build.acceptedAt)
				|| await this.#keptPlace(slug, build.acceptedAt) !== undefined;
			if (behindWaiting || (behind && !heldInFront) || (build.retryAt ?? 0) > this.#now()) {
				if (!behind) inFront.set(slug, undefined);
				left++;
				continue;
			}
			if (this.#building.size >= this.#tenantLimit) {
				// Held as a pause is, and cheaper to know: no call to the control plane, no start spent.
				inFront.set(slug, undefined);
				await this.#queue(build, tenantQueueReason(this.#building.size, this.#tenantLimit));
				left++;
				continue;
			}
			const paused = heldInFront ?? await this.#paused(build);
			inFront.set(slug, paused ?? undefined);
			if (paused) {
				// Held as a queue wait is: no start is spent, and the alarm asks again.
				if (paused !== build.held) {
					console.warn('source.build.accepted.held', { buildId: build.buildId, attempts: build.attempts });
					await this.storage.put(`${ACCEPTED_PREFIX}${build.buildId}`, { ...build, held: paused });
				}
				holding++;
				continue;
			}
			const { held: _held, retryAt: _retryAt, queued: _queued, ...waiting } = build;
			const started = { ...waiting, attempts: build.attempts + 1 };
			// Stored before the run starts, so a reset during it is counted.
			await this.storage.put(`${ACCEPTED_PREFIX}${build.buildId}`, started);
			this.#start(started);
			left++;
		}
		const back = [...(left > 0 ? [this.#heartbeatMs] : []), ...(holding > 0 ? [this.#holdRecheckMs] : [])];
		if (back.length) await this.storage.setAlarm(this.#now() + Math.min(...back));
	}

	/**
	 * A slot of the team's count for a waited-for build (#2954): the same count the accepted builds are
	 * held to, so the two routes share one limit. Null when the team's builds fill it; otherwise the
	 * release, to be called when the build ends. A reset empties the count, as it does the build.
	 */
	claimSlot(buildId: string): (() => void) | null {
		if (this.#building.size >= this.#tenantLimit) return null;
		this.#building.add(buildId);
		return () => {
			if (!this.#building.delete(buildId)) return;
			// What was held behind it may start. A ring that fails leaves the alarm's own next one.
			void this.#ring().catch((error) => console.error('source.build.accepted.ring_failed', { buildId }, error));
		};
	}

	/** Builds of one team that may run at once, whichever route they came by. */
	get tenantLimit(): number {
		return this.#tenantLimit;
	}

	/** Keeps and says why a build waits for a container, once per reason. */
	async #queue(build: AcceptedBuild, reason: string): Promise<void> {
		if (build.queued === reason) return;
		console.warn('source.build.accepted.queued', { buildId: build.buildId, reason });
		await this.storage.put(`${ACCEPTED_PREFIX}${build.buildId}`, { ...build, queued: reason });
		try {
			await this.opts.queued?.(build, reason);
		} catch (error) {
			console.error('source.build.accepted.queued_unrecorded', { buildId: build.buildId }, error);
		}
	}

	/** The pause the build's team is under, or null: a standing that cannot be read starts the build. */
	async #paused(build: AcceptedBuild): Promise<string | null> {
		try {
			return (await this.opts.paused?.(build)) ?? null;
		} catch (error) {
			console.error('source.build.accepted.standing_failed', { buildId: build.buildId }, error);
			return null;
		}
	}

	#start(build: AcceptedBuild): void {
		this.#running.add(build.buildId);
		if (build.stage !== 'deliver') this.#building.add(build.buildId);
		const key = `${ACCEPTED_PREFIX}${build.buildId}`;
		void (async () => {
			let current = build;
			/** Whether the run gave its answer: what throws after that is this queue's own storage, not a lost start. */
			let answered = false;
			try {
				if (current.stage !== 'deliver') {
					const outcome = await this.opts.run(current);
					answered = true;
					if (outcome === 'finished') return void (await this.#over(current));
					// A queue wait is not a lost start: the next alarm queues the build again.
					if (outcome === 'requeue') return void (await this.storage.put(key, { ...current, attempts: current.attempts - 1 }));
					// Built, and its release kept: from here a retry hands it over again, never builds again.
					current = { ...current, stage: 'deliver', deliveries: 1 };
					// Its container is gone with the build: a hand-over holds none (#2954).
					this.#building.delete(build.buildId);
					await this.storage.put(key, current);
					if (current.submitted) await this.opts.source?.drop(current.buildId);
				}
				const delivered = await this.opts.deliver(current);
				if (delivered === 'finished') await this.#over(current);
				else await this.storage.put(key, { ...current, lastDelivery: delivered.retry });
			} catch (error) {
				if (error instanceof NoBuildCapacity && !answered && current.stage !== 'deliver') {
					// Every build container is taken: a wait, not a lost start. The start is given back.
					console.warn('source.build.accepted.no_capacity', { buildId: build.buildId });
					try {
						const waiting = { ...current, attempts: current.attempts - 1, retryAt: this.#now() + CAPACITY_RETRY_MS };
						await this.storage.put(key, waiting);
						await this.#queue(waiting, CAPACITY_QUEUE_REASON);
					} catch (unstored) {
						console.error('source.build.accepted.wait_unstored', { buildId: build.buildId }, unstored);
					}
					return;
				}
				// The run records its own failures, so a throw that gets out is the platform's, not the
				// build's. The build stays stored, and a later alarm starts it again: as an attempt
				// while it builds, after a wait, and as a hand-over once its release is kept.
				console.error('source.build.accepted.run_threw', { buildId: build.buildId, attempt: current.attempts, stage: current.stage ?? 'build' }, error);
				const wait = ACCEPTED_RETRY_MS[Math.min(current.attempts, ACCEPTED_RETRY_MS.length) - 1];
				// Never once the run answered: its entry may be deleted by now, and storing it would build an ended build again.
				if (!answered && current.stage !== 'deliver' && current.attempts < this.#attempts && wait !== undefined) {
					// Not stored, it is started again without the wait.
					try {
						await this.storage.put(key, { ...current, retryAt: this.#now() + wait });
					} catch (unstored) {
						console.error('source.build.accepted.wait_unstored', { buildId: build.buildId }, unstored);
					}
				}
			} finally {
				this.#running.delete(build.buildId);
				this.#building.delete(build.buildId);
			}
		})();
	}

	async #giveUp(build: AcceptedBuild, reason: AbandonReason): Promise<void> {
		try {
			await this.opts.abandon(build, reason);
		} catch (error) {
			// Its entry is what a later alarm finds it by, so it stays until what the build kept is deleted.
			console.error('source.build.accepted.abandon_failed', { buildId: build.buildId, reason }, error);
			return void (await this.storage.setAlarm(this.#now() + this.#heartbeatMs));
		}
		await this.#forget(build);
	}

	/** Forgets a build that has ended, and rings the alarm at once for one that waited behind it. */
	async #over(build: AcceptedBuild): Promise<void> {
		await this.#forget(build);
		await this.#ring();
	}

	/** Sets the alarm to now when a build is stored. */
	async #ring(): Promise<void> {
		if (await this.first()) await this.storage.setAlarm(this.#now());
	}

	/** Deletes a build that has ended, and the snapshot it kept, if any. */
	async #forget(build: AcceptedBuild): Promise<void> {
		await this.storage.delete(`${ACCEPTED_PREFIX}${build.buildId}`);
		if (build.submitted) await this.opts.source?.drop(build.buildId);
	}
}

/** The record of an accepted build given up without an outcome of its own. */
export function abandonedRecord(kept: BuildRecord | undefined, build: AcceptedBuild, reason: AbandonReason, expiryMs = ACCEPTED_EXPIRY_MS): BuildRecord {
	if (reason === 'undelivered') {
		return {
			...(kept ?? { buildId: build.buildId, slug: build.slug, steps: [] }),
			outcome: 'failed',
			detail: `the build finished, but the control plane did not take its release in ${build.deliveries ?? 0} tries, so it was not published (build ${build.buildId})${build.lastDelivery ? `: ${build.lastDelivery}` : ''}`,
		};
	}
	if (reason === 'interrupted') {
		const sentence = `the build stopped before it finished, ${build.attempts} times; it was not started again${kept?.interruption ? `. What stopped it last: ${kept.interruption}` : ''}`;
		// A record that already ended is the truer account, and is kept as it is.
		return interruptedRecord(kept, build.buildId, sentence) ?? kept!;
	}
	if (reason === 'paused') {
		// A lost start may have ended before the build was held: that record is the truer account.
		if (kept && kept.outcome !== 'building') return kept;
		return {
			...(kept ?? { buildId: build.buildId, slug: build.slug, steps: [] }),
			outcome: 'failed',
			detail: `the build was held for ${startWindowMs(build, expiryMs) / 60_000} minutes after it was accepted, because its team's changes are paused, and was not started: ${build.held ?? 'changes are paused.'} Push again once changes are allowed (build ${build.buildId})`,
		};
	}
	if (build.builtForScope) {
		// A lost start may have ended before its build was forgotten: that record is the truer account.
		if (kept && kept.outcome !== 'building') return kept;
		const limit = `${startWindowMs(build, expiryMs) / 60_000} minutes`;
		// `failed`, a lost start too: its pusher is shown this sentence, and never an interruption's.
		return {
			...(kept ?? { buildId: build.buildId, slug: build.slug, steps: [] }),
			outcome: 'failed',
			detail: build.attempts > 0
				? `the build stopped before it finished, and was not started again because more than ${limit} had passed since the push; push again (build ${build.buildId})`
				: `the build could not start within ${limit} of the push, because something else was being done on the same app; push again (build ${build.buildId})`,
		};
	}
	if (build.queued) {
		return {
			...(kept ?? { buildId: build.buildId, slug: build.slug, steps: [] }),
			outcome: 'failed',
			detail: `the build was not started in the ${expiryMs / 60_000} minutes after it was accepted, because it was ${build.queued.replace(/, and this one starts when .*$/, '')}; push again (build ${build.buildId})`,
		};
	}
	return {
		...(kept ?? { buildId: build.buildId, slug: build.slug, steps: [] }),
		outcome: 'failed',
		detail: `the build had not finished ${expiryMs / 60_000} minutes after it was accepted, waiting for its vertical included, and was not started again (build ${build.buildId})`,
	};
}

/**
 * The record of an accepted build once the control plane answered its hand-over: `built` and naming
 * the version it published, or `failed` with the control plane's own sentence when it refused the
 * release. One `source.build.log` line, as a waited-for build writes when it ends.
 */
export function handedOverRecord(kept: BuildRecord | undefined, build: AcceptedBuild, answer: { published: SourceBuildPublished } | { refused: string }): BuildRecord {
	const base = kept ?? { buildId: build.buildId, slug: build.slug, steps: [] };
	const record: BuildRecord = 'published' in answer
		? { ...base, outcome: 'built', published: answer.published }
		: { ...base, outcome: 'failed', detail: `the control plane refused the release: ${answer.refused} (build ${build.buildId})` };
	console.log('source.build.log', JSON.stringify(record));
	return record;
}

/**
 * Whether the control plane's refusal of a hand-over is its decision on this release, which handing
 * it over again cannot change. A 429 is not, nor is a 409 that names no code: that one is a hold
 * somebody else has for a moment. A 409 whose problem says `conflict` is one, such as a push that
 * would start a second app of the same name.
 */
export function refusedForGood(status: number, answer: unknown): boolean {
	if (status < 400 || status >= 500 || status === 429) return false;
	return status !== 409 || problemCodeOf(answer) === 'conflict';
}

/**
 * The version the control plane's answer to a hand-over names, or null when the answer is in a
 * shape this builder does not know. The data-loss check and the warnings a waited-for deploy's
 * answer carries are kept beside it, so a push following the build prints what it would have
 * printed waiting (#2951); each only when it is in the shape the record holds, since neither is
 * ever a reason to hand the release over again.
 */
export function publishedOf(answer: unknown): SourceBuildPublished | null {
	const a = (answer ?? {}) as { id?: unknown; admission?: unknown; dataLoss?: unknown; warnings?: unknown };
	const published = sourceBuildPublished.safeParse({ versionId: a.id, admission: a.admission });
	if (!published.success) return null;
	const dataLoss = sourceDataLossCheck.safeParse(a.dataLoss);
	const warnings = z.array(z.string()).safeParse(a.warnings);
	return {
		...published.data,
		...(dataLoss.success ? { dataLoss: dataLoss.data } : {}),
		...(warnings.success && warnings.data.length ? { warnings: warnings.data } : {}),
	};
}

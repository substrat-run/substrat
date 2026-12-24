/**
 * What a source build may take of the builder's containers (#2954).
 *
 * A build runs in a container of its own class, `BuildSandbox`, apart from the studio's `Sandbox`
 * (wrangler.jsonc), on the same image so `.toolchain-id` means the same in both. Two limits keep a
 * burst of builds from taking more than its share:
 *
 * - the class's own cap, `BUILD_CONTAINER_MAX`, which Cloudflare enforces across every team: a start
 *   past it is refused, and the build waits for a free container instead of being started again as
 *   a lost start (`NoBuildCapacity`);
 * - `TENANT_BUILD_LIMIT`, builds of one team running at once, which the team's agent enforces
 *   (accepted-builds.ts): the rest stay stored and say so on their record.
 *
 * Neither fails a build. Both end where every accepted build's window ends (`ACCEPTED_EXPIRY_MS`).
 */

/**
 * `max_instances` of the `BuildSandbox` container in wrangler.jsonc, which test/build-capacity.test.ts
 * holds the file to. At most this many builds run in the whole builder, whoever asked. The studio's
 * `Sandbox` keeps its own 50, so a burst of builds cannot take a studio session's container.
 */
export const BUILD_CONTAINER_MAX = 10;

/** Builds of one team that run at once. One busy repository cannot take more than this of `BUILD_CONTAINER_MAX`. */
export const TENANT_BUILD_LIMIT = 3;

/** How long a build that met a full class waits before it asks for a container again. */
export const CAPACITY_RETRY_MS = 30_000;

/** The sentence a build says while its team's builds fill its limit. */
export function tenantQueueReason(running: number, limit: number): string {
	return `waiting for a build slot: ${running} of ${limit} builds of this team are running, and this one starts when one ends`;
}

/** The sentence a build says while every build container is taken. */
export const CAPACITY_QUEUE_REASON = 'waiting for a build container: every container for builds is in use, and this one starts when one is free';

/** A start Cloudflare refused because the build class is at its cap. Not a lost start: it spends none. */
export class NoBuildCapacity extends Error {
	constructor(readonly cause: unknown) {
		super('every container for builds is in use');
	}
}

/**
 * Whether a runtime's refusal says the container class is at `max_instances`. Read off the text the
 * runtime gives, which is the only thing it gives; anything it does not match is a lost start as before.
 */
export function isNoCapacity(error: unknown): boolean {
	if (!(error instanceof Error)) return false;
	return /max(imum)?[ _-]*(number of )?(running )?(container )?instances|instance limit|too many (running )?containers/i.test(error.message);
}

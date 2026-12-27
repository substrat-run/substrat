/**
 * The studio's install of a plugin built for one place (D-94): the plane's answer, and the version
 * built and not yet installed. What the review says is `@substrat-run/ui`'s (`install-review.ts`).
 */
import type { ShownReview } from '@substrat-run/ui/wa';
import { followedBuild, followRemembered, type FollowedAt, type FollowedBuild } from './followed-build.js';
import type { FollowReleaseOptions, ReleaseProgress } from './release-follow.js';

/** The plane's answer to an install. `confirm` is sent back as it came once the person agrees. */
export type InstallAnswer =
	| { outcome: 'review'; review: ShownReview; replaces: ShownReview | null; confirm: { digest: string; promote: { base: string | null; digest: string }; entitlements: string[] } }
	| { outcome: 'installed'; scopeId: string; versionId: string; seated: 'reconciled' | 'pending'; hostname: string | null; signsIn: boolean };

/** What an install ended in, as the person reads it. */
export function installedText(answer: Extract<InstallAnswer, { outcome: 'installed' }>): string {
	const where = answer.hostname
		? answer.signsIn
			? `It is at ${answer.hostname}. Sign in there as you did here.`
			: `It is at ${answer.hostname}, but no sign-in was set up for it. Ask whoever runs the app.`
		: 'It has no address of its own yet. Ask whoever runs the app.';
	return answer.seated === 'pending' ? `${where} The app it adds to takes it in within a few minutes.` : where;
}

/** What the team has to have before this can be installed, as the person reads it; null when it has it all. */
export function missingText(entitlements: readonly string[]): string | null {
	if (entitlements.length === 0) return null;
	return `The workspace does not have ${entitlements.join(', ')} yet, and you cannot add it. Ask the workspace’s owner to allow it in the dashboard, under Apps. Then check again.`;
}

/** The last version this page built of a project and did not install, so a reload can still offer it. */
export interface BuiltVersion {
	id: string;
	version: string;
}

interface KeyStore {
	getItem(key: string): string | null;
	setItem(key: string, value: string): void;
	removeItem(key: string): void;
}

const builtKey = (project: string): string => `substrat.studio.built:${project}`;

export function rememberBuilt(store: KeyStore | null, project: string, built: BuiltVersion | null): void {
	try {
		if (built) store?.setItem(builtKey(project), JSON.stringify(built));
		else store?.removeItem(builtKey(project));
	} catch {
		// A full or refused store remembers nothing: the person builds again after a reload.
	}
}

export function rememberedBuilt(store: KeyStore | null, project: string): BuiltVersion | null {
	try {
		const v = JSON.parse(store?.getItem(builtKey(project)) ?? 'null') as Partial<BuiltVersion> | null;
		return typeof v?.id === 'string' && typeof v.version === 'string' ? { id: v.id, version: v.version } : null;
	} catch {
		return null;
	}
}

/** What a build for one place needs of the studio's API: the press, and the read of an accepted build. */
export interface BuildCalls {
	buildRelease(version: string): Promise<
		| { release: { id: string; admission: string; version?: string } }
		| { accepted: { buildId: string; slug: string } }
	>;
	releaseProgress(buildId: string, slug: string): Promise<ReleaseProgress>;
}

/** Told where the build is, and the follow's own clock and waits (a test hands it small ones). */
export type FollowTools = Pick<FollowReleaseOptions<unknown>, 'onState' | 'now' | 'sleep' | 'followMs' | 'signal'>;

/**
 * Build `version` of the base and wait for it: the build the plane accepted is followed to its
 * version and remembered while it is, so a page opened again picks it up (`resumeBuild`). A refused
 * or failed build throws with the plane's sentence.
 */
export async function buildForPlace(calls: BuildCalls, at: FollowedAt, version: string, tools: FollowTools = {}): Promise<BuiltVersion> {
	const started = await calls.buildRelease(version);
	if ('release' in started) return { id: started.release.id, version };
	const now = tools.now ?? Date.now;
	return builtOf(await followAccepted(calls, at, { ...started.accepted, acceptedAt: now() }, tools), version);
}

/** The build this page was following when it went away, followed on to its version; null when there is none. */
export async function resumeBuild(calls: BuildCalls, at: FollowedAt, tools: FollowTools = {}): Promise<BuiltVersion | null> {
	const build = followedBuild(at, (tools.now ?? Date.now)());
	return build ? builtOf(await followAccepted(calls, at, build, tools), '') : null;
}

const followAccepted = (calls: BuildCalls, at: FollowedAt, build: FollowedBuild, tools: FollowTools) =>
	followRemembered(at, build, { ...tools, read: () => calls.releaseProgress(build.buildId, build.slug), acceptedAt: build.acceptedAt } as FollowReleaseOptions<{ id: string; admission: string; version?: string }>);

/** The version the person named, or, for a build followed after a reload, the one the plane published. */
const builtOf = (release: { id: string; version?: string }, named: string): BuiltVersion => ({ id: release.id, version: named || release.version || release.id });

/**
 * Hosted Run (#2895): the studio's preview is a PREVIEW SLOT, not a dev server.
 *
 * Run releases the project's saved revision (`POST /verticals/:slug/deploy`, the same call
 * `/api/release` makes) and binds that version to one reserved preview tag
 * (`POST /verticals/:slug/previews`). The slot is the platform's own (preview-and-snapshots.md),
 * so the app runs on the stack it ships on — router, workerd, OIDC login, migrations — and
 * nothing in the sandbox has to stay awake or be exposed. The build fetches the revision
 * through `repositoryAccess`, so a GitHub project and an Artifacts project take the same path.
 *
 * Always CLEAN-ROOM (`empty: true`): a fork would copy the tenant's live data into a page
 * anyone on the team can open, and team membership in the studio is not a data
 * permission. A tag's reuse keeps the scope it has, so every Run after the first rebinds
 * the same URL and refreshes its TTL.
 *
 * And SEEDED (`seed: true`, #3108): the project's sample world (`src/world.ts`) is seated in the
 * slot, and anyone on the team signs in by picking one of its people, as they do locally. A
 * project whose worker names no world gets a slot nobody can sign in to, and the plane's note
 * says so.
 *
 * Or, on request, PRODUCTION DATA (#3108): a fork of the installed app under its own tag
 * (`studio-data`), signed in through the app's real login. That copy is read by code the
 * studio just built, so the plane admits it only for the app's owner, judged in the app's own
 * scope. The studio therefore makes that call AS the signed-in person — a tenant token the plane
 * mints naming them — and never with the builder's own credential, which names nobody.
 *
 * In the studio's frame (#3145), the seeded slot is signed into from the studio's own "Sign in
 * as…": the plane's persona issuer mints a one-time ticket for the person the studio vouches for,
 * and the frame redeems it, since a cross-site frame carries no Substrat session to pick with.
 *
 * Not a PR either: a per-PR preview is a GitHub Actions flow and exists only for GitHub
 * projects. That stays the separate "Create preview PR" step.
 */
import { DEPLOY_CLIENT_HEADER, RESPOND_ASYNC, deployClientHeader, sourceDeployAccepted, sourceDeployProgress, verticalSlug } from '@substrat-run/contracts';
import { FLOW_COOKIE } from '@substrat-run/oidc-rp';
import { z } from 'zod';
import { isBuildId } from './build-log.js';
import { refuse } from './problem.js';

/** The one tag the studio's slot lives under — never a `pr-<n>`, which CI owns. */
export const STUDIO_PREVIEW_TAG = 'studio';

/** The production-data slot's tag: apart from the seeded one, since a tag keeps the kind it began as. */
export const STUDIO_DATA_PREVIEW_TAG = 'studio-data';

/** The control plane over the service binding: a path under its `/api`, and the request. */
export type ControlPlaneCall = (path: string, init?: RequestInit) => Promise<Response>;

export interface StudioProject {
	readonly slug: string;
	readonly revision?: string;
}

const releasedVersion = z.object({ id: z.string().min(1) });

/** The fields of a created preview the studio shows; the rest passes through untouched. */
const createdPreview = z.object({
	url: z.string().url(),
	versionId: z.string().min(1),
	reused: z.boolean(),
	auth: z.object({ status: z.string(), note: z.string() }).optional(),
});

const previewRow = z.object({
	scopeId: z.string(),
	tag: z.string().nullable(),
	versionId: z.string().nullable(),
	url: z.string().nullable(),
	expiresAt: z.string().nullable(),
});

/**
 * `reused` is the slot's (an existing tag rebound); `built` is the version's: false when Run bound a
 * version already built from the same revision (`versionToRun`) and built nothing.
 */
export type StudioPreview = { state: 'ready'; url: string; versionId: string; reused: boolean; built?: boolean; authNote?: string };

/** Whether a production-data preview would be admitted, and the studio's sentence when not. */
export type ForkAvailability = { ok: true } | { ok: false; reason: string };

const forkCheck = z.union([
	z.object({ ok: z.literal(true), sourceScopeId: z.string() }),
	z.object({ ok: z.literal(false), reason: z.string(), code: z.string().optional() }),
]);

/** The plane's reasons, in the studio's words where it has better ones. */
const FORK_REASONS: Record<string, string> = {
	'not-installed': 'not installed yet: production data comes from an installed app',
	'several-installs': 'installed several times: pick the install to copy from the dashboard',
	'not-owner': "only the app's owner can copy its production data",
};

const json = (status: number, body: unknown): Response =>
	new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

/**
 * Build `revision` into a version of the project's vertical — the one deploy call both
 * `/api/release` and Run make. The tenant pin is what proves the slug is this team's: deploy
 * refuses a vertical the pinned workspace does not own.
 *
 * With `async` (the release only, behind `STUDIO_ASYNC_BUILD`), the call asks for an accepted
 * build (#2951, D-66): the plane answers 202 with the build's id and the registry slug at once, and
 * the studio follows it (`followRelease`) instead of holding this request open for the whole build.
 * A plane that cannot accept ignores the preference and answers once built, as without it.
 */
export async function releaseRevision(
	cp: ControlPlaneCall,
	project: StudioProject & { revision: string },
	tenantId: string,
	version: string | undefined,
	opts: { async?: boolean } = {},
): Promise<Response> {
	return await cp(`/verticals/${encodeURIComponent(project.slug)}/deploy`, {
		method: 'POST',
		headers: { 'content-type': 'application/json', [DEPLOY_CLIENT_HEADER]: deployClientHeader('studio'), ...(opts.async ? { prefer: RESPOND_ASYNC } : {}) },
		body: JSON.stringify({ version, revision: project.revision, tenant: tenantId }),
	});
}

/** The builder's switch for the studio's release following an accepted build: on only at this value. */
export const STUDIO_ASYNC_BUILD_ON = 'on';

/** Whether the studio's release asks for an accepted build. Off by default. */
export const studioAsyncBuild = (value: string | undefined): boolean => value === STUDIO_ASYNC_BUILD_ON;

/**
 * Where an accepted release has got to: the plane's progress read (`GET /verticals/:slug/deploy/
 * :buildId`), answered as it comes. The tenant is the team the studio acts for and never the
 * browser's: the plane looks the build up in that tenant's builder, so a build of another team
 * reads as none whatever the browser names. The slug is the one the 202 answered, which only
 * narrows the read: a build of another vertical of the team reads as none too.
 */
export async function followRelease(cp: ControlPlaneCall, tenantId: string, slug: string | null, buildId: string): Promise<Response> {
	if (!slug || !verticalSlug.safeParse(slug).success) return refuse(400, 'slug names no vertical');
	// A build id is a ulid (build-log.ts), so no path or query can ride in on one.
	if (!isBuildId(buildId)) return refuse(400, 'build id is malformed');
	return await cp(`/verticals/${encodeURIComponent(slug)}/deploy/${encodeURIComponent(buildId)}?tenantId=${encodeURIComponent(tenantId)}`);
}

/**
 * The version a Run binds: one already built from the project's revision when the plane has it,
 * else a release of the revision built now. A commit is its tree, so a version built from the same
 * commit is the same code, and the build Run would make is minutes spent producing it again — the
 * common case is a Run before any edit, at the commit prod was released from, or a second Run with
 * nothing changed.
 *
 * The lookup carries the tenant pin the deploy does, so a reused version is proven this team's as a
 * released one is. Any answer but a version (none in the plane's window, a plane without the route,
 * a refusal) falls through to the build, which is what Run always did.
 */
export async function versionToRun(
	cp: ControlPlaneCall,
	project: StudioProject & { revision: string },
	tenantId: string,
	versionLabel: string,
): Promise<{ versionId: string; built: boolean } | Response>;
/** With `async`, a build the plane accepted is answered as `accepted`, for the caller to follow. */
export async function versionToRun(
	cp: ControlPlaneCall,
	project: StudioProject & { revision: string },
	tenantId: string,
	versionLabel: string,
	opts: { async?: boolean },
): Promise<{ versionId: string; built: boolean } | { accepted: { buildId: string; slug: string } } | Response>;
export async function versionToRun(
	cp: ControlPlaneCall,
	project: StudioProject & { revision: string },
	tenantId: string,
	versionLabel: string,
	opts: { async?: boolean } = {},
): Promise<{ versionId: string; built: boolean } | { accepted: { buildId: string; slug: string } } | Response> {
	const lookup = await cp(
		`/verticals/${encodeURIComponent(project.slug)}/builds/${encodeURIComponent(project.revision)}?tenant=${encodeURIComponent(tenantId)}`,
	).catch(() => null);
	if (lookup?.ok) {
		const found = releasedVersion.safeParse(await lookup.json().catch(() => null));
		if (found.success) return { versionId: found.data.id, built: false };
	}
	const released = await releaseRevision(cp, project, tenantId, versionLabel, opts);
	if (!released.ok) return released;
	if (opts.async && released.status === 202) {
		const { buildId, slug } = sourceDeployAccepted.parse(await released.json());
		return { accepted: { buildId, slug } };
	}
	return { versionId: releasedVersion.parse(await released.json()).id, built: true };
}

/**
 * Release the project's revision (or reuse its build, `versionToRun`) and bind it to the studio's
 * slot. A refusal from either call is relayed as it came — its sentence is the plane's (a busy
 * build queue, a failed build, a bad manifest), and the studio shows it rather than a red badge
 * with nothing under it.
 *
 * A clean-room create copies nothing, so it never answers the 202 a data copy can (#2450):
 * that one is only for a caller that asks with `async: true`, which this one does not.
 */
export async function runStudioPreview(
	cp: ControlPlaneCall,
	project: StudioProject,
	tenantId: string,
	versionLabel: string,
	opts: { async?: boolean } = {},
): Promise<Response> {
	if (!project.revision) return refuse(409, 'save source before running a preview');
	const run = await versionToRun(cp, { ...project, revision: project.revision }, tenantId, versionLabel, opts);
	if (run instanceof Response) return run;
	// Accepted (STUDIO_ASYNC_BUILD): nothing is bound yet. The page follows the build at
	// `followStudioPreview`, which binds it once a pinned read finds it published.
	if ('accepted' in run) return json(202, { state: 'building', ...run.accepted } satisfies StudioPreviewBuilding);
	// Only after the pinned lookup or deploy succeeded, so the slug is proven this team's.
	return await bindStudioPreview(cp, project.slug, run.versionId, run.built);
}

/** Run's answer while an accepted build of it runs: the build to follow, and the slug its 202 named. */
export type StudioPreviewBuilding = { state: 'building'; buildId: string; slug: string };

/** Bind `versionId` to the studio's seeded clean-room slot, and answer the slot as the page shows it. */
async function bindStudioPreview(cp: ControlPlaneCall, slug: string, versionId: string, built: boolean): Promise<Response> {
	const created = await cp(`/verticals/${encodeURIComponent(slug)}/previews`, {
		method: 'POST',
		headers: { 'content-type': 'application/json' },
		body: JSON.stringify({ tag: STUDIO_PREVIEW_TAG, versionId, empty: true, seed: true }),
	});
	if (!created.ok) return created;
	const ready = createdPreview.parse(await created.json());
	return json(200, {
		state: 'ready',
		url: ready.url,
		versionId: ready.versionId,
		reused: ready.reused,
		built,
		...(ready.auth ? { authNote: ready.auth.note } : {}),
	} satisfies StudioPreview);
}

/**
 * Where a Run's accepted build has got to, and once it is published, the slot it is bound to. The
 * progress is read in the team's own tenant (`followRelease`), and the version bound is the one
 * that read answers, never one the page names: the slot's create carries no tenant pin, so the
 * pinned read is what proves the version is this team's, as the pinned deploy does for a waited-for
 * Run. A release of any vertical but the project's is refused and nothing is bound: the project's
 * slug as it stands, or under the team's prefix, which is how the deploy route registers a bare
 * slug the team does not already own.
 *
 * A `POST` (`/api/preview/follow/:buildId`), since it binds: a repeat, or two at once, rebinds the
 * same `studio` tag, which the plane's create converges on (#1920), so no second slot is made.
 *
 * Answers the progress shape the page's follow loop reads (release-follow.ts): `building` and
 * `publishing` as they come, `failed` with the platform's sentence, and `published` with the bound
 * slot as its `release`.
 */
export async function followStudioPreview(
	cp: ControlPlaneCall,
	project: StudioProject,
	team: { id: string; slug: string },
	slug: string | null,
	buildId: string,
	opts: { async?: boolean } = {},
): Promise<Response> {
	if (!opts.async) return refuse(404, FOLLOW_OFF);
	const published = await publishedVersion(cp, project, team, slug, buildId);
	if (published instanceof Response) return published;
	const bound = await bindStudioPreview(cp, project.slug, published.versionId, true);
	if (!bound.ok) return bound;
	return json(200, { state: 'published', buildId, release: await bound.json() });
}

/**
 * Following a Run binds or copies, so it answers only while the studio asks for accepted builds:
 * with `STUDIO_ASYNC_BUILD` off, no Run is ever answered with a build to follow, and a published
 * build reached another way is not bound through this door.
 */
const FOLLOW_OFF = 'following an accepted build is switched off in this studio';

/**
 * The pinned read both follows stand on: the version a published build of the project's own
 * vertical became, or the answer to give instead (the build still running or failed, as the plane
 * answers it; a refusal; a release of another vertical, refused with nothing bound).
 */
async function publishedVersion(
	cp: ControlPlaneCall,
	project: StudioProject,
	team: { id: string; slug: string },
	slug: string | null,
	buildId: string,
): Promise<{ versionId: string } | Response> {
	const read = await followRelease(cp, team.id, slug, buildId);
	if (!read.ok) return read;
	const progress = sourceDeployProgress.safeParse(await read.json().catch(() => null));
	if (!progress.success) return refuse(502, `the control plane answered build ${buildId}'s progress in a shape the studio does not know`);
	const now = progress.data;
	if (now.state !== 'published') return json(200, now);
	const released = now.release.verticalSlug;
	if (released !== project.slug && released !== `${team.slug}/${project.slug}`) {
		return refuse(409, `build ${buildId} published a version of '${released}', not of this project's '${project.slug}', so nothing was bound`);
	}
	return { versionId: now.release.id };
}

/**
 * The studio's slot as it stands, or `{ state: 'none' }` — what the preview tab opens on. A slot
 * past its TTL is none: the sweep may already have reaped it, and its URL serves nothing.
 */
export async function readStudioPreview(
	cp: ControlPlaneCall,
	project: StudioProject,
	now: Date,
	tag: string = STUDIO_PREVIEW_TAG,
): Promise<Response> {
	const slot = await liveSlot(cp, project, now, tag);
	if (slot instanceof Response) return slot;
	if (!slot) return json(200, { state: 'none' });
	return json(200, { state: 'ready', url: slot.url, versionId: slot.versionId, reused: true } satisfies StudioPreview);
}

/** The slot under `tag` while it serves, or null: none, never released, or past its TTL. A refused read is relayed. */
async function liveSlot(
	cp: ControlPlaneCall,
	project: StudioProject,
	now: Date,
	tag: string,
): Promise<{ scopeId: string; url: string; versionId: string } | Response | null> {
	const listed = await cp(`/verticals/${encodeURIComponent(project.slug)}/previews`);
	// A project that was never released has no vertical yet: no slot, not an error.
	if (listed.status === 404) return null;
	if (!listed.ok) return listed;
	const slot = z.array(previewRow).parse(await listed.json()).find((p) => p.tag === tag);
	if (!slot?.url || !slot.versionId) return null;
	if (slot.expiresAt && Date.parse(slot.expiresAt) <= now.getTime()) return null;
	return { scopeId: slot.scopeId, url: slot.url, versionId: slot.versionId };
}

/** Where the plane's persona issuer answers the studio (`STUDIO_PERSONA_PATH` in the control plane). */
const personaPath = (scopeId: string, leaf: 'personas' | 'ticket'): string =>
	`/internal/builder/persona/${encodeURIComponent(scopeId)}/${leaf}`;

/** A plain HTTP fetch of the preview's own URL, from outside the platform. */
export type PreviewFetch = (url: string, init: RequestInit) => Promise<Response>;

/** What the pane shows in place of "Sign in as…" when the preview's cookies cannot live in a frame. */
export const STALE_AUTH_NOTE =
	"This preview's login sets cookies the studio's frame drops, so a sign-in here would land signed out. " +
	'An app that signs in through @substrat-run/vertical-auth is fixed by updating it — ask the agent: ' +
	'`pnpm update @substrat-run/vertical-host @substrat-run/vertical-auth --latest`, then Run again. ' +
	'Open in new tab works meanwhile.';

const PROBE_TIMEOUT_MS = 5000;

/**
 * Whether the preview's login sets its flow cookie `Partitioned` — what vertical-auth 0.35.2 does
 * for a persona issuer, so the cookie survives the studio's cross-site frame. Asked of the preview
 * itself rather than of a version label, since a project's lockfile may pin an older one. `false`
 * only on a flow cookie seen without it; anything the probe cannot read is `null`, undecided.
 */
async function holdsFramedSignIn(fetchPreview: PreviewFetch, url: string): Promise<boolean | null> {
	try {
		const res = await fetchPreview(new URL('/api/auth/login', url).href, {
			redirect: 'manual',
			signal: AbortSignal.timeout(PROBE_TIMEOUT_MS),
		});
		const flow = res.headers.getSetCookie().find((c) => c.startsWith(`${FLOW_COOKIE}=`));
		if (!flow) return null;
		return flow.split(';').some((attr) => attr.trim().toLowerCase() === 'partitioned');
	} catch {
		return null;
	}
}

/**
 * Each deployed version's probe answer. A version's code never changes, so a decided answer
 * stands for as long as the version does; an undecided one is asked again. The worker keeps one
 * per isolate, so the pane's repeated reads cost one probe per Run, not one per read.
 */
export class FramedSignInCache {
	readonly #answers = new Map<string, boolean>();
	constructor(private readonly max = 256) {}

	async holds(versionId: string, probe: () => Promise<boolean | null>): Promise<boolean | null> {
		const known = this.#answers.get(versionId);
		if (known !== undefined) return known;
		const answer = await probe();
		if (answer === null) return null;
		// Oldest first: a Map iterates in insertion order.
		if (this.#answers.size >= this.max) this.#answers.delete(this.#answers.keys().next().value!);
		this.#answers.set(versionId, answer);
		return answer;
	}
}

/**
 * Who the seeded slot can be signed in as (#3145), for the studio's "Sign in as…". Asked of the
 * plane's persona issuer for `person` — the OIDC subject the studio's own session verified — over
 * `internal`, the builder's credential, which the plane takes as the studio vouching for them. It
 * applies the picker's checks: on the preview's team, and the preview an active clean room. A slot
 * that is not seeded (made before #3108) has nobody to offer.
 *
 * A slot whose app sets its login cookies unpartitioned offers nobody either, and says why: inside
 * the frame the browser drops them, so a sign-in would land signed out with nothing said.
 */
export async function readStudioPersonas(
	cp: ControlPlaneCall,
	internal: ControlPlaneCall,
	fetchPreview: PreviewFetch,
	project: StudioProject,
	person: string,
	now: Date,
	framed: FramedSignInCache = new FramedSignInCache(),
): Promise<Response> {
	const slot = await liveSlot(cp, project, now, STUDIO_PREVIEW_TAG);
	if (slot instanceof Response) return slot;
	if (!slot) return json(200, { personas: [] });
	const res = await internal(personaPath(slot.scopeId, 'personas'), {
		method: 'POST',
		headers: { 'content-type': 'application/json' },
		body: JSON.stringify({ externalId: person }),
	});
	if (res.status === 404) return json(200, { personas: [] });
	if (!res.ok) return res;
	const offered = z.object({ personas: z.array(z.unknown()).min(1) }).safeParse(await res.clone().json().catch(() => null));
	if (!offered.success) return res;
	if ((await framed.holds(slot.versionId, () => holdsFramedSignIn(fetchPreview, slot.url))) === false) return json(200, { personas: [], note: STALE_AUTH_NOTE });
	return res;
}

/**
 * Sign the frame in as one persona (#3145): a one-time ticket for `person` to be `sub` in the
 * seeded slot, answered as the URL the frame opens. The plane's refusal is relayed as it came.
 */
export async function studioSignIn(
	cp: ControlPlaneCall,
	internal: ControlPlaneCall,
	project: StudioProject,
	person: string,
	sub: string,
	now: Date,
): Promise<Response> {
	const slot = await liveSlot(cp, project, now, STUDIO_PREVIEW_TAG);
	if (slot instanceof Response) return slot;
	if (!slot) return refuse(409, 'no sample-data preview is running: Run it first');
	return await internal(personaPath(slot.scopeId, 'ticket'), {
		method: 'POST',
		headers: { 'content-type': 'application/json' },
		body: JSON.stringify({ externalId: person, sub }),
	});
}

/**
 * The person tokens this isolate minted, by tenant and principal: tenant tokens carry no expiry,
 * so one serves every later call for that person, as the dashboard's `tenantTokens` does. A
 * failed mint is dropped, so the next call asks again.
 */
const personTokens = new Map<string, Promise<string | MintRefusal>>();

type MintRefusal = { status: number; sentence: string };

/** A refusal's sentence: the problem's `detail`, or, for a 500 that carries none, `internal error`, or the status alone. */
async function planeSentence(res: Response): Promise<string> {
	const body = (await res.json().catch(() => null)) as { detail?: unknown } | null;
	const said = typeof body?.detail === 'string' ? body.detail : null;
	return said ?? (res.status === 500 ? 'internal error' : `the control plane answered ${res.status}`);
}

/**
 * The plane as the signed-in person (#3108): a tenant token for `tenantId` naming `principal`,
 * minted by the plane over the builder's own credential, as the dashboard mints its own. Every
 * call made with it is judged as that person, never as the builder. A 401 mints once more, so a
 * rotated `TENANT_TOKEN_SECRET` is a blip; a refused mint answers each call with its refusal.
 */
export function personPlane(
	cp: ControlPlaneCall,
	callWith: (token: string) => ControlPlaneCall,
	tenantId: string,
	principal: string,
): ControlPlaneCall {
	const key = `${tenantId}/${principal}`;
	const mint = async (): Promise<string | MintRefusal> => {
		const res = await cp('/tenant-tokens', {
			method: 'POST',
			headers: { 'content-type': 'application/json' },
			body: JSON.stringify({ tenantId, principal }),
		});
		if (!res.ok) return { status: res.status, sentence: `the control plane refused a credential for this person: ${await planeSentence(res)}` };
		return z.object({ token: z.string().min(1) }).parse(await res.json()).token;
	};
	const token = (fresh: boolean): Promise<string | MintRefusal> => {
		if (fresh) personTokens.delete(key);
		const cached = personTokens.get(key);
		if (cached) return cached;
		const pending = mint().then(
			(t) => {
				if (typeof t !== 'string') personTokens.delete(key);
				return t;
			},
			(e: unknown) => {
				personTokens.delete(key);
				throw e;
			},
		);
		personTokens.set(key, pending);
		return pending;
	};
	return async (path, init) => {
		const once = async (fresh: boolean): Promise<Response> => {
			const t = await token(fresh);
			return typeof t === 'string' ? await callWith(t)(path, init) : refuse(t.status, t.sentence);
		};
		const res = await once(false);
		return res.status === 401 ? await once(true) : res;
	};
}

/** The production-data slot as it stands, and whether Run with production data would be admitted. */
export async function readStudioDataPreview(asPerson: ControlPlaneCall, project: StudioProject, now: Date): Promise<Response> {
	const slot = await readStudioPreview(asPerson, project, now, STUDIO_DATA_PREVIEW_TAG);
	// The tab still opens on sample data; the reason is what the production option shows.
	if (!slot.ok) return json(200, { state: 'none', fork: { ok: false, reason: await planeSentence(slot) } });
	return json(200, { ...((await slot.json()) as object), fork: await forkAvailability(asPerson, project) });
}

async function forkAvailability(asPerson: ControlPlaneCall, project: StudioProject): Promise<ForkAvailability> {
	const res = await asPerson(`/verticals/${encodeURIComponent(project.slug)}/previews/fork-check`);
	// Never released: no vertical yet, so nothing installed to copy.
	if (res.status === 404) return { ok: false, reason: FORK_REASONS['not-installed']! };
	if (!res.ok) return { ok: false, reason: await planeSentence(res) };
	const check = forkCheck.parse(await res.json());
	if (check.ok) return { ok: true };
	return { ok: false, reason: (check.code && FORK_REASONS[check.code]) || check.reason };
}

/**
 * Release the project's revision (or reuse its build, `versionToRun`) and fork the installed app's
 * data into the studio's production-data slot, as the signed-in person. The release is the
 * builder's own act, as in `runStudioPreview`; the fork is the person's, so the plane judges them
 * and relays its refusal.
 */
export async function runStudioDataPreview(
	cp: ControlPlaneCall,
	asPerson: ControlPlaneCall,
	project: StudioProject,
	tenantId: string,
	versionLabel: string,
	opts: { async?: boolean } = {},
): Promise<Response> {
	if (!project.revision) return refuse(409, 'save source before running a preview');
	// Asked before the build, which takes minutes: a person the plane would refuse learns it now,
	// and leaves no released version behind. The create below still judges them.
	const fork = await forkAvailability(asPerson, project);
	if (!fork.ok) return refuse(403, `production data: ${fork.reason}`);
	const run = await versionToRun(cp, { ...project, revision: project.revision }, tenantId, versionLabel, opts);
	if (run instanceof Response) return run;
	// Accepted (STUDIO_ASYNC_BUILD): nothing is copied yet; `followStudioDataPreview` does it as
	// the person once a pinned read finds the build published.
	if ('accepted' in run) return json(202, { state: 'building', ...run.accepted } satisfies StudioPreviewBuilding);
	return await createDataPreview(asPerson, project.slug, run.versionId, run.built);
}

/**
 * Fork the installed app's data into the studio's production-data slot at `versionId`, as the
 * person. With `copy` (the follow only), the create takes a copy too large for one request in the
 * background (#2450): the plane answers 202 with how far it got, and the same call repeated, with
 * `poll` once a 202 named this version, continues that copy and never starts another. Without it
 * the create is answered as before, once the copy is done.
 */
async function createDataPreview(
	asPerson: ControlPlaneCall,
	slug: string,
	versionId: string,
	built: boolean,
	copy?: { poll: boolean },
): Promise<Response> {
	const created = await asPerson(`/verticals/${encodeURIComponent(slug)}/previews`, {
		method: 'POST',
		headers: { 'content-type': 'application/json' },
		body: JSON.stringify({ tag: STUDIO_DATA_PREVIEW_TAG, versionId, ...(copy ? { async: true, ...(copy.poll ? { poll: true } : {}) } : {}) }),
	});
	if (!created.ok) return created;
	if (copy && created.status === 202) {
		const copying = copyingPreview.parse(await created.json());
		return json(202, copying);
	}
	const ready = createdPreview.parse(await created.json());
	return json(200, {
		state: 'ready',
		url: ready.url,
		versionId: ready.versionId,
		reused: ready.reused,
		built,
		...(ready.auth ? { authNote: ready.auth.note } : {}),
	} satisfies StudioPreview);
}

/** The plane's 202 while a job copies a preview's data (#2450): how far it got, and when to call again. */
const copyingPreview = z.object({
	copying: z.literal(true),
	versionId: z.string().min(1),
	progress: z.object({ pages: z.number(), rows: z.number(), attempt: z.number() }),
	retryAfter: z.number(),
});

/**
 * Where a production-data Run's accepted build has got to, and once it is published, the slot its
 * version was forked into. The version is the one the team-pinned read found published, of the
 * project's own vertical (`publishedVersion`), never one the page names. Whether the person may copy
 * the installed app's data is asked again before the copy, since the build took minutes and they
 * may have stopped being its owner meanwhile; and the copy is made as them, so the plane judges them
 * once more. A person refused is answered 403 and nothing is copied.
 *
 * A `POST` (`/api/preview/data/follow/:buildId`), answered only while the switch is on. The copy
 * may outlast one request: the plane's 202 is answered as `copying`, naming the version it copies,
 * and the page's next follow echoes it; only when it is this build's version does the create say
 * `poll`, continuing that copy and never starting another. Another version's copy is waited out. Every call names the one
 * `studio-data` tag, which the plane's create converges on, so a repeat or two at once make no
 * second slot.
 */
export async function followStudioDataPreview(
	cp: ControlPlaneCall,
	asPerson: ControlPlaneCall,
	project: StudioProject,
	team: { id: string; slug: string },
	slug: string | null,
	buildId: string,
	opts: { async?: boolean; copying?: string | null } = {},
): Promise<Response> {
	if (!opts.async) return refuse(404, FOLLOW_OFF);
	const published = await publishedVersion(cp, project, team, slug, buildId);
	if (published instanceof Response) return published;
	const fork = await forkAvailability(asPerson, project);
	if (!fork.ok) return refuse(403, `production data: ${fork.reason}`);
	// A poll only continues the copy of THIS build's version, the one the pinned read found: what the
	// page says the last 202 named decides nothing else. A 202 that named another version (another
	// push's copy, being finished in the same slot) leaves this call free to start this one's own,
	// as the CLI's create does (#2450).
	const poll = opts.copying === published.versionId;
	const created = await createDataPreview(asPerson, project.slug, published.versionId, true, { poll });
	if (!created.ok) return created;
	if (created.status === 202) {
		const { versionId, progress, retryAfter } = copyingPreview.parse(await created.json());
		return json(200, { state: 'copying', buildId, versionId, progress, retryAfter });
	}
	const slot = (await created.json()) as StudioPreview & { versionId?: string };
	// The create named this build's version, so the slot it answers serves it; one serving any other
	// is never shown as this build's.
	if (slot.versionId !== published.versionId) {
		return refuse(409, `the production-data slot answered version ${slot.versionId ?? 'none'}, not build ${buildId}'s ${published.versionId}, so it is not shown`);
	}
	return json(200, { state: 'published', buildId, release: slot });
}

/**
 * The studio of a person who builds for one scope of an app (D-94).
 *
 * They signed in at the issuer the scope signs in at (tenant-sign-in.ts), and the app holding the
 * scope let them build for it. They are a member of no team, so nothing the studio does for a team is
 * theirs by default: this file names each thing they may do, and the worker hands them to it before
 * any of its own routes.
 *
 * - **Their workspace is the scope's own.** A `BuilderAgent` per scope (`studioAgentName`, scope-workspace.ts), never the
 *   tenant's: that one holds every project the team has, the host app's source among them. The people
 *   an app lets build for one scope share its workspace, as a team shares its own. The control plane
 *   asks that same object for a build of a plugin built there (`BUILT_FOR_SCOPE_HEADER`).
 * - **A release is pushed with their own credential**, the one that came with the app's answer, so the
 *   control plane holds D-94's bounds over it: only a plugin, only the contracts the scope's app
 *   offers, no other app named. The studio's own credential would carry none of them. Such a build is
 *   accepted and followed with that credential too (`GET /api/release/:buildId`), read for their scope's own workspace.
 * - **An install is the control plane's** (`studioInstallFor`), which asks the app again and answers a
 *   review first. The plugin is the open project's, never one the browser names.
 * - **Nothing else of the plane's is reachable**: no preview, no copy of production data, no list of the
 *   tenant's apps, no GitHub repository of the team's.
 *
 * Apart from the worker, whose module graph a node test cannot import.
 */
import { BUILT_FOR_SCOPE_HEADER, problemDetail, studioInstallReview, verticalSlug, type ScopeId, type StudioInstallRequest, type TenantId } from '@substrat-run/contracts';
import { ControlPlaneError, type StudioBuilderResponse, type StudioInstallResponse } from '@substrat-run/control-plane-api';
import { z } from 'zod';
import { paymentRefusal } from './billing-standing.js';
import { refuse } from './problem.js';
import { followRelease, releaseRevision, type ControlPlaneCall, type StudioProject } from './studio-preview.js';
import { verifiedEmailOf, type TenantPerson } from './tenant-sign-in.js';

/** What a person builds for: the tenant, the app serving the scope and the contracts it offers. */
export type StudioPlace = NonNullable<StudioBuilderResponse['place']>;

export interface ScopeStudioDeps {
	/** The scope's own `BuilderAgent` (`studioAgentName`). */
	agent: (request: Request) => Promise<Response>;
	/** The control plane under the given credential, or under the studio's own without one. */
	plane: (credential?: string) => ControlPlaneCall;
	install: (tenantId: TenantId, request: StudioInstallRequest) => Promise<StudioInstallResponse>;
	assets: (request: Request) => Promise<Response>;
}

/** What the scope's `BuilderAgent` answers such a person as it answers a team. Anything absent is not theirs. */
const AGENT_ROUTES: ReadonlySet<string> = new Set([
	'GET /api/session', 'GET /api/record', 'GET /api/history', 'POST /api/turn', 'POST /api/abort',
	'POST /api/gates', 'GET /api/snapshot', 'GET /api/files', 'GET /api/file', 'PUT /api/file',
	'GET /api/providers', 'GET /api/models', 'POST /api/model',
	'GET /api/projects', 'POST /api/projects', 'POST /api/projects/select', 'POST /api/projects/remove', 'PUT /api/project',
	'GET /api/chats', 'POST /api/chats', 'POST /api/chats/select', 'POST /api/chats/remove', 'POST /api/chats/merge',
]);

/** The changes D-88's gate judges, as `STUDIO_CHANGES` in worker.ts names a team's. An install is judged by the plane. */
const CHANGES: ReadonlySet<string> = new Set(['POST /api/turn', 'POST /api/projects', 'POST /api/release']);

const NO_PREVIEW = 'a plugin built for one place has no preview yet; build a release and install it';

const json = (status: number, body: unknown): Response =>
	new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

const openProjects = z.object({ current: z.string(), projects: z.array(z.object({ id: z.string(), slug: z.string() })) });
const projectSource = z.object({ slug: z.string(), baseRevision: z.string().nullish(), repository: z.object({ branch: z.string() }).optional() });
const installBody = z.object({ versionId: z.string().min(1), review: studioInstallReview.optional() });

/** The registry's name for a new project: the tenant's prefix, the person's words, and the scope's tail. */
export function scopeProjectSlug(tenantSlug: string, scopeId: ScopeId, name: string): string {
	// The scope's tail keeps two stores that both build "orders" apart: an app built for another
	// scope refuses this one's push (`scope-build.ts`), and would only do it after the whole build.
	const words = name.toLowerCase().replace(/[^a-z0-9]+/g, '-').slice(0, 30).replace(/^-+|-+$/g, '');
	return verticalSlug.parse(`${tenantSlug}/${words || 'plugin'}-${scopeId.slice(-8).toLowerCase()}`);
}

/**
 * Answer one request of a person the app let build for the scope. `pushToken` is the plane's
 * credential for their pushes; it goes to the plane and never into an answer.
 */
export async function scopeStudio(
	deps: ScopeStudioDeps,
	person: TenantPerson,
	admitted: { place: StudioPlace; pushToken: string },
	request: Request,
): Promise<Response> {
	const url = new URL(request.url);
	if (!url.pathname.startsWith('/api/')) return deps.assets(request);
	const route = `${request.method} ${url.pathname}`;
	const { place, pushToken } = admitted;

	const headers = new Headers(request.headers);
	headers.set('x-substrat-tenant', person.tenantId);
	headers.set('x-substrat-tenant-slug', place.tenant.slug);
	headers.set('x-substrat-actor', person.sub);
	headers.set(BUILT_FOR_SCOPE_HEADER, person.scopeId);
	headers.delete('x-service-token');
	headers.delete('cookie');
	const agent = (path: string, init?: { method: string; body: unknown }): Promise<Response> => {
		const sent = new Headers(headers);
		sent.delete('content-length');
		if (init) sent.set('content-type', 'application/json');
		return deps.agent(new Request(`https://agent${path}`, { headers: sent, ...(init ? { method: init.method, body: JSON.stringify(init.body) } : {}) }));
	};

	// What the studio opens with: their place, shown where a team's name is.
	if (route === 'GET /api/me') {
		return json(200, {
			email: person.email ?? null,
			staff: false,
			teams: [{ id: person.tenantId, slug: place.tenant.slug, name: place.tenant.name }],
			place: { scopeId: person.scopeId, app: place.app },
		});
	}
	if (CHANGES.has(route)) {
		const paused = await paymentRefusal(deps.plane(), person.tenantId);
		if (paused) return paused;
	}
	// Following the build the plane accepted: read in the scope's own workspace, whatever the browser names.
	const following = request.method === 'GET' ? /^\/api\/release\/([^/]+)$/.exec(url.pathname) : null;
	if (following) {
		const followed = await followRelease(deps.plane(pushToken), person.tenantId, url.searchParams.get('slug'), following[1]!);
		return followed.status === 401 ? refuse(503, 'your right to build was being asked again; follow the build again') : followed;
	}
	switch (route) {
		case 'POST /api/turn': {
			const body = (await request.json().catch(() => ({}))) as { message?: unknown };
			return agent('/api/turn', { method: 'POST', body: { message: body.message, place } });
		}
		case 'POST /api/projects': {
			const body = (await request.json().catch(() => ({}))) as { name?: unknown };
			const name = typeof body.name === 'string' && body.name.trim() ? body.name.trim() : 'Untitled';
			// The agent names an untitled project itself, after its own id. A repository is never passed
			// on: it would be read through the team's GitHub connection.
			const slug = name === 'Untitled' ? {} : { slug: scopeProjectSlug(place.tenant.slug, person.scopeId, name) };
			return agent('/api/projects', { method: 'POST', body: { name, ...slug } });
		}
		case 'POST /api/release': {
			const answered = await agent('/api/project-source?for=release');
			if (!answered.ok) return answered;
			const project = projectSource.parse(await answered.json());
			const base = project.repository?.branch ?? 'main';
			if (!project.baseRevision) return refuse(409, `nothing is on ${base} yet; merge a chat into ${base} first`);
			const body = (await request.json().catch(() => ({}))) as { version?: unknown };
			const released: StudioProject & { revision: string } = { slug: project.slug, revision: project.baseRevision };
			const pushed = await releaseRevision(deps.plane(pushToken), released, person.tenantId, typeof body.version === 'string' ? body.version : undefined, { async: true });
			// The credential lives as long as the app's answer. One that ended on the way is asked for
			// again by the next request, and is no sign-out, which is what a 401 says to the browser.
			return pushed.status === 401 ? refuse(503, 'your right to build was being asked again; build the release again') : pushed;
		}
		case 'POST /api/studio/install': {
			const body = installBody.safeParse(await request.json().catch(() => null));
			if (!body.success) return refuse(400, 'versionId is required, and review only as the answer before it gave it');
			const listed = await agent('/api/projects');
			if (!listed.ok) return listed;
			const { current, projects } = openProjects.parse(await listed.json());
			const project = projects.find((p) => p.id === current);
			if (!project) return refuse(409, 'no project open');
			try {
				return json(200, await deps.install(person.tenantId, {
					scopeId: person.scopeId,
					issuer: person.issuer,
					sub: person.sub,
					verifiedEmail: verifiedEmailOf(person),
					vertical: project.slug,
					versionId: body.data.versionId,
					...(body.data.review ? { review: body.data.review } : {}),
				}));
			} catch (error) {
				if (error instanceof ControlPlaneError) return refuse(error.status >= 400 && error.status < 500 ? error.status : 502, problemDetail(error.body) ?? error.message);
				throw error;
			}
		}
		// What the studio's panes read on opening: nothing here, rather than an error.
		case 'GET /api/preview':
			return json(200, { state: 'none' });
		case 'GET /api/preview/data':
			return json(200, { state: 'none', fork: { ok: false, reason: NO_PREVIEW } });
		case 'GET /api/preview/personas':
			return json(200, { personas: [] });
		case 'GET /api/verticals':
			return json(200, { entries: [] });
	}
	if (url.pathname.startsWith('/api/preview')) return refuse(403, NO_PREVIEW);
	if (!AGENT_ROUTES.has(route)) return refuse(404, 'not part of the studio of a person building for one place');
	return deps.agent(new Request(request, { headers }));
}

/** The most of an app's offers a turn is given in full. Past it, the contracts are named without their shapes. */
export const PLACE_OFFERS_CHARS_MAX = 40_000;

/**
 * What a turn is told about the place its project is for: that it is a plugin, of which app, and the
 * contracts it may use, with the shapes the push will judge it by (`scope-build.ts`). Without it the
 * model would design an app of its own, and the push refuses that.
 */
export function placeContext(place: StudioPlace): string {
	const host = place.app;
	const contracts = Object.keys(place.offers).sort();
	const whole = JSON.stringify(place.offers, null, 1);
	const offers = whole.length <= PLACE_OFFERS_CHARS_MAX
		? whole
		: `${JSON.stringify(Object.fromEntries(contracts.map((c) => [c, { operations: Object.keys(place.offers[c]!.operations ?? {}), events: Object.keys(place.offers[c]!.events ?? {}) }])), null, 1)}\n(the shapes are left out: the app offers too many to show)`;
	return [
		`--- This project is a PLUGIN of the app \`${place.app}\`, for one place in it ---`,
		'',
		`It adds to \`${place.app}\` for the one place its builder runs there, and is installed beside it. It never replaces or changes that app.`,
		'The platform refuses a push that breaks any of these:',
		`- \`spec/model.ts\` passes \`appContracts: appContractsOf(operations, { plugin: true, uses: { … } })\` to \`emitModel\` (both from \`@substrat-run/contracts\`), and \`uses\` names at least one contract from the list below, with the input and output schemas of each member it relies on. Each has to fit the shape listed.`,
		`- It names no other app: \`substrat.dependencies\` in package.json is \`[{ "app": "${host}" }]\`, written whole, with \`"people": {}\` in that entry if the plugin takes its people from \`${host}\`. It writes no \`substrat.calls\` or \`substrat.people\`: the dependency replaces them.`,
		'- It takes no event from an app by name (no `imports`).',
		`A member that changes something in \`${host}\` is queued, never called directly (D-90): an operation of the plugin's own module asks for it in its own transaction with \`ctx.requestPlatform({ kind: PEER_INVOKE_KIND, payload: { vertical: '${host}', operation: '<operation>', input } })\` and keeps the id it returns, and reads what came of it with \`peerInvokeAnswerOf\` (both from \`@substrat-run/contracts\`): accepted while it waits, done with the result, or refused with a code.`,
		`A member that only reads is called from the plugin's own routes as \`peerClient('${host}').invoke('<operation>', input)\` (\`@substrat-run/vertical-host\`), never from module code. A direct call that writes is refused once the platform holds direct calls to reads.`,
		`In both, \`<operation>\` is the \`operation\` the list gives for that member.`,
		'',
		contracts.length === 0
			? `\`${place.app}\` offers no contract a plugin may use, so no plugin can be built for it yet. Say so, and build nothing.`
			: `The contracts \`${place.app}\` offers:\n\n${offers}`,
		'',
		'--- end of the plugin\'s place ---',
	].join('\n');
}

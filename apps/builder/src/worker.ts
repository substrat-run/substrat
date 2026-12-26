/**
 * The hosted builder studio worker — builder.substrat.net (#625).
 *
 * AUTH IS THE POINT OF THIS FILE. Two gates, both fail closed:
 *
 * 1. OIDC (via @substrat-run/oidc-rp) + ACCESS: platform staff
 *    (`staff_actor` in the CP's auth D1, read-only here — builder-studio.md
 *    §1.1) or membership in ANY team (resolved by the identity-tenants lookup
 *    below). For non-staff the dashboard also checks current app-management access.
 * 2. Team membership (builder-studio.md §14): every studio URL and API call is
 *    scoped to a TEAM (= tenant, dashboard-teams.md), and each team gets its
 *    own BuilderAgent DO — `idFromName(tenantId)`, mirroring the per-tenant
 *    IdentityDO pattern. Membership is resolved from the shared control-plane
 *    directory (the identity links the dashboard mirrors in) via the
 *    service-binding call below; the `x-substrat-tenant` header names which
 *    membership a request acts in. The pre-teams shared instance
 *    (`idFromName('studio')`) is deliberately abandoned, not migrated —
 *    nothing in it was worth saving (2026-08-15).
 *
 * EVERYTHING routes through the worker (`run_worker_first: true`): the SPA
 * shell itself is gated, so even assets are behind auth. The only anonymous
 * surface is the OIDC login flow.
 *
 * Scope of the shell (#625): auth + SPA + the BuilderAgent DO carrying the
 * durable session state (projects, history, names). Endpoints that need a
 * workspace — turns, gates, files, run, provider resolution — return 503
 * naming #626 (ContainerWorkspace): the hosted studio is honest about not
 * being able to execute yet, rather than pretending with a broken loop.
 */
import { Hono, type Context } from 'hono';
import { defineScopeDO } from '@substrat-run/adapter-cloudflare';
import { fetchMarkupSchedule, studioUsage } from './metering.js';
import { listTurns, readTurn } from './record.js';
import { backfillAgents, backfillCandidates, backfillRemovedProjects, dropRemovalMark, everyAgentListing, purgeRemovedRecords } from './record-retention.js';
import { recordBackfillBody, recordBackfillKeep, recordBackfillPage, recordBackfillRefusal } from './record-backfill-input.js';
import { agentDoors, eraseStudioSender } from './sender-erasure.js';
import { listTurnsQuery, turnIdOfSegment, turnQueryRefusal } from './turns.js';
import { STUDIO_MODULES } from './studio.js';
import { acceptInterrupted, BUILD_ID_HEADER, buildIdFrom, interruptionOf, isBuildId, ulid } from './build-log.js';
import { pruneLegacySnapshots } from './build-snapshots.js';
import { BUILDER_TOOLCHAIN } from './toolchain-version.js';
import { heldFilesAnswer } from './held-files.js';
import { interruptedResponse, refuse, unhandledResponse } from './problem.js';
import {
	FramedSignInCache,
	personPlane,
	readStudioDataPreview,
	readStudioPersonas,
	readStudioPreview,
	followRelease,
	followStudioDataPreview,
	followStudioPreview,
	releaseRevision,
	studioAsyncBuild,
	runStudioDataPreview,
	runStudioPreview,
	studioSignIn,
	type ControlPlaneCall,
	type StudioProject,
} from './studio-preview.js';
// The membership read and its per-isolate cache — parsed against the schema the
// control plane's directory answer is declared as (teams.ts, part of #971).
import { allowed, STUDIO_DENIED, type StudioAccessEnv } from './studio-access.js';
import { studioPlaneClient, teamsFor, type Team } from './teams.js';
import { scopeStudio, type ScopeStudioDeps } from './scope-studio.js';
import { studioAgentName } from './scope-workspace.js';
import { tenantWorkspace } from './tenant-workspace.js';
import { paymentRefusal } from './billing-standing.js';
export type { Team } from './teams.js';
import {
	beginLogin,
	completeLogin,
	FLOW_COOKIE,
	FLOW_MAXAGE,
	keepsSignedOutMarker,
	mountOidcRoutes,
	safePath,
	SESSION_COOKIE,
	SIGNED_OUT_COOKIE,
	verifySession,
	type OidcEnv,
	type SessionUser,
} from '@substrat-run/oidc-rp';
import { deleteCookie, getCookie, setCookie } from 'hono/cookie';
import { switchesDisagree, type ScopeFacetSwitches } from './scope-facets-switch.js';
import { BUILT_FOR_SCOPE_HEADER, PLATFORM_SWITCHES_HEADER, scopeId as scopeIdSchema, tenantId as tenantIdSchema, type TenantId } from '@substrat-run/contracts';
import {
	clientRefused,
	reasonOf,
	mintTenantFlow,
	mintTenantPerson,
	readTenantFlow,
	tenantOidcEnv,
	TENANT_FLOW_COOKIE,
	TENANT_FLOW_MAXAGE,
	TENANT_PERSON_COOKIE,
	TENANT_PERSON_MAXAGE,
	verifyTenantPerson,
	verifiedEmailOf,
	type BuilderAnswer,
	type TenantPerson,
	type HeldSignIn,
	type SignInScope,
} from './tenant-sign-in.js';
import { deniedDetail, staffAccessOf, type StaffEnv } from './staff.js';

export { BuilderAgent } from './agent.js';
// The execution container's DO class (#626) — wrangler requires the export here.
import { Sandbox } from '@cloudflare/sandbox';
export { Sandbox };
// Source builds' own container class (#2954): the same image and SDK, its own cap in wrangler.jsonc, so a
// burst of builds cannot take a studio session's container and the reverse (build-capacity.ts).
export class BuildSandbox extends Sandbox {}
// The studio's kernel scope (#646): one CP-less ScopeDO bundling the metering
// engine (src/metering.ts) and the assistant engine, which keeps each project's
// conversation (src/record.ts). The module list is src/studio.ts's.
export const ScopeDO = defineScopeDO(STUDIO_MODULES, {});

export interface Env extends OidcEnv, StaffEnv, StudioAccessEnv, ScopeFacetSwitches {
	BUILDER_AGENT: DurableObjectNamespace;
	/** The studio's own kernel scope (#646) — usage metering and the conversation record live here. */
	SCOPE: DurableObjectNamespace;
	ASSETS: Fetcher;
	/** The shared control plane — membership lookups over the service binding. */
	CONTROL_PLANE_SVC: Fetcher;
	/** The namespace project and snapshot repositories live in (D-66). */
	ARTIFACTS: Artifacts;
	/** The control plane's SERVICE_TOKEN, under the studio's name for it (the
	 * dashboard precedent: CP_SERVICE_TOKEN in secrets.mjs). */
	CP_SERVICE_TOKEN?: string;
	/**
	 * `on` has the studio's **Build release** ask for an accepted build and follow it (#2951,
	 * D-66) instead of holding its request open for the whole build. Off by default.
	 */
	STUDIO_ASYNC_BUILD?: string;
	/**
	 * D-94: `on` lets a person sign in to the studio at the issuer a scope of an app signs in at
	 * (`/api/auth/tenant/:tenantId/scope/:scopeId/login`, tenant-sign-in.ts). Unset, or anything else, that route is
	 * a 404. Turned on only with the control plane's `STUDIO_TENANT_SIGN_IN`, which answers the issuer.
	 */
	STUDIO_TENANT_SIGN_IN?: string;
}

/**
 * The list query, as `studio/list-turns` takes it. The operation's own schema
 * judges every value; this only turns strings into the types it expects.
 */
function turnQuery(params: URLSearchParams): Record<string, unknown> {
	const query: Record<string, unknown> = {};
	for (const key of ['tenantId', 'projectId', 'outcome', 'redGate', 'since', 'cursor']) {
		const value = params.get(key);
		if (value) query[key] = value;
	}
	const limit = params.get('limit');
	if (limit) query.limit = Number(limit);
	if (params.get('troubled') === 'true') query.troubled = true;
	return query;
}

/** Whether each preview version's login holds inside the studio's frame, probed once per version. */
const framedSignIn = new FramedSignInCache();

/** The tenant-selection header — same name, same meaning as the CP API's. */
const TENANT_HEADER = 'x-substrat-tenant';

function readCookie(header: string | null, name: string): string | undefined {
	if (!header) return undefined;
	for (const part of header.split(';')) {
		const [k, ...v] = part.trim().split('=');
		if (k === name) return v.join('=');
	}
	return undefined;
}

function escapeHtml(s: string): string {
	return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

/**
 * The denied page — what a browser sees on a roster 403 (or a failed login).
 * Self-contained (the SPA and its assets sit BEHIND the gate, so nothing from
 * it can be referenced here). The switch-account link is federated: a plain
 * logout leaves the IdP's SSO cookie alive and the same account signs straight
 * back in, so "use a different account" would never work without it.
 */
function deniedPage(detail: string): string {
	return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<meta name="color-scheme" content="light dark" />
<title>Builder Studio — access</title>
<style>
	body { margin: 0; display: grid; place-items: center; min-height: 100dvh;
		font-family: ui-sans-serif, system-ui, sans-serif;
		background: #fafafa; color: #18181b; }
	main { max-width: 26rem; padding: 2rem; text-align: center; }
	h1 { font-size: 1.1rem; font-weight: 600; margin: 0 0 0.75rem; }
	p { margin: 0 0 1.5rem; font-size: 0.9rem; line-height: 1.5; color: #52525b; }
	a { display: inline-block; padding: 0.5rem 1rem; border: 1px solid #d4d4d8;
		border-radius: 0.5rem; font-size: 0.85rem; color: inherit; text-decoration: none; }
	a:hover { background: #f4f4f5; }
	@media (prefers-color-scheme: dark) {
		body { background: #111113; color: #e4e4e7; }
		p { color: #a1a1aa; }
		a { border-color: #3f3f46; }
		a:hover { background: #1c1c1f; }
	}
</style>
</head>
<body>
<main>
<h1>Builder Studio</h1>
<p>${escapeHtml(detail)}</p>
<a href="/api/auth/logout?federated&amp;returnTo=/">Sign in with a different account</a>
</main>
</body>
</html>`;
}

const app = new Hono<{ Bindings: Env }>();

// Private source service. Runs before browser auth and accepts only the platform token.
// The forwarded tenant comes from the control plane's ownership check, never browser input.
app.all('/internal/*', async (c) => {
	const supplied = c.req.header('x-service-token');
	if (!c.env.CP_SERVICE_TOKEN || supplied !== c.env.CP_SERVICE_TOKEN) return refuse(403, 'forbidden');
	const path = new URL(c.req.url).pathname;
	// Turn summaries and the turns behind them are studio-wide (turns.ts): the
	// console reads them across every team, so no team's agent answers them.
	if (c.req.method === 'GET' && path === '/internal/turns') {
		// Judged here so a malformed filter is the caller's 400, not the scope's 500.
		const query = listTurnsQuery.safeParse(turnQuery(new URL(c.req.url).searchParams));
		if (!query.success) return refuse(400, turnQueryRefusal(query.error));
		return c.json(await listTurns(c.env, query.data));
	}
	const turnPath = /^\/internal\/turns\/([^/]+)$/.exec(path);
	if (c.req.method === 'GET' && turnPath) {
		const id = turnIdOfSegment(turnPath[1]!);
		if (id === 'malformed') return refuse(400, 'invalid turn id');
		const turn = id === null ? null : await readTurn(c.env, id);
		return turn ? c.json(turn) : refuse(404, 'no such turn');
	}
	// Erasing one person's messages from the studio's record (#4379, sender-erasure.ts), at staff's
	// request through the control plane, which names the staff actor. A dry run unless the body says
	// `{ "apply": true }`; erases a bounded share per call and answers `more` while some are left.
	if (c.req.method === 'POST' && path === '/internal/sender-erasure') {
		const body = (await c.req.json().catch(() => ({}))) as { subject?: unknown; apply?: unknown; agentsAfter?: unknown };
		if (typeof body.subject !== 'string' || !body.subject.length || body.subject.length > 512) return refuse(400, 'subject is required');
		if (body.agentsAfter !== undefined && (typeof body.agentsAfter !== 'string' || !/^[0-9a-f]{1,128}$/.test(body.agentsAfter))) {
			return refuse(400, 'agentsAfter is the agentsNext a previous run answered');
		}
		const apply = body.apply === true;
		const requestedBy = c.req.header('x-substrat-actor');
		if (apply && !requestedBy) return refuse(400, 'x-substrat-actor is required to erase');
		const run = await eraseStudioSender(
			c.env,
			{ subject: body.subject, apply, ...(requestedBy ? { requestedBy } : {}), ...(body.agentsAfter ? { agentsAfter: body.agentsAfter as string } : {}) },
			agentDoors(c.env.BUILDER_AGENT),
		);
		// Counts and who asked, never whom: the subject is not logged.
		console.log(JSON.stringify({ msg: 'studio.sender-erasure', runId: run.runId, dryRun: run.dryRun, requestedBy: requestedBy ?? null, projects: run.projects.length, erased: run.erased, unattributed: run.unattributed, agents: run.agents, more: run.more }));
		return c.json(run);
	}
	// The per-build `snapshot-<buildId>` repositories from before #2952, namespace-wide: an
	// operator's cleanup. A dry run unless the body says `{ "apply": true }`; deletes a bounded
	// batch per call and answers `more` while any are left.
	if (c.req.method === 'POST' && path === '/internal/legacy-snapshots') {
		const body = await c.req.json().catch(() => ({})) as { apply?: unknown };
		return c.json(await pruneLegacySnapshots(c.env.ARTIFACTS, { apply: body.apply === true }));
	}
	// #4379: the one-off backfill of projects removed before removals were marked, which the control
	// plane's staff door drives (record-retention.ts): a page of candidates, then a page judged, a dry
	// run unless the body says `"dryRun": false`. Ids and counts only.
	if (path === '/internal/record-backfill' || path === '/internal/record-backfill/keep') {
		if (c.req.method === 'GET') {
			const page = recordBackfillPage.safeParse(Object.fromEntries(new URL(c.req.url).searchParams));
			if (!page.success) return refuse(400, 'invalid backfill page: after and limit (1 to 20)');
			return c.json(await backfillCandidates(c.env, page.data));
		}
		if (c.req.method === 'POST' && path === '/internal/record-backfill/keep') {
			const body = recordBackfillKeep.safeParse(await c.req.json().catch(() => null));
			if (!body.success) return refuse(400, recordBackfillRefusal(body.error));
			return c.json(await dropRemovalMark(c.env, body.data.projectId));
		}
		if (c.req.method === 'POST' && path === '/internal/record-backfill') {
			const body = recordBackfillBody.safeParse(await c.req.json().catch(() => null));
			if (!body.success) return refuse(400, recordBackfillRefusal(body.error));
			return c.json(await backfillRemovedProjects(c.env, backfillAgents(c.env.BUILDER_AGENT), body.data));
		}
	}
	// What this deploy builds with (#3503), so a deploy can wait for the builder its release ships.
	if (c.req.method === 'GET' && path === '/internal/toolchain') return c.json(BUILDER_TOOLCHAIN);
	// What this deploy's image holds by content (#4196), so a push sends only the rest.
	if (c.req.method === 'GET' && path === '/internal/held-files') return heldFilesAnswer(c.env);
	// #4379: a reaped tenant's own workspace, removed (DELETE) or listed (GET, the dry run). The builder
	// asks the control plane itself whether the tenant is reaped (tenant-workspace.ts).
	if ((c.req.method === 'GET' || c.req.method === 'DELETE') && path === '/internal/tenant-workspace') {
		return tenantWorkspace({
			tenantStatus: (id) => studioPlaneClient(c.env).studioTenantStatus(id as TenantId),
			agent: (request) => c.env.BUILDER_AGENT.get(c.env.BUILDER_AGENT.idFromName(studioAgentName(request.headers.get('x-substrat-tenant')!))).fetch(request),
		}, c.req.method, c.req.header('x-substrat-tenant') ?? '');
	}
	const tenant = c.req.header('x-substrat-tenant');
	if (!tenant) return refuse(400, 'tenant context is required');
	const buildRead = c.req.method === 'GET' ? /^\/internal\/builds\/([^/]+)$/.exec(path) : null;
	if (buildRead && !isBuildId(buildRead[1]!)) return refuse(400, 'invalid build id');
	// The open chat branches of one of this tenant's projects (`GET /verticals/:slug/changes`).
	const changesRead = c.req.method === 'GET' && path === '/internal/changes';
	// The team's Sandbox objects, for the cost rollup's container backfill (#3316).
	const sandboxObjectsRead = c.req.method === 'GET' && path === '/internal/sandbox-objects';
	// A build accepted without a waiting client (#2951): the agent answers once it is stored.
	// One for a scope (D-94) has a path of its own, so a builder that would lose the scope answers 404.
	const acceptScopeBuild = c.req.method === 'POST' && path === '/internal/scope-builds';
	const acceptBuild = acceptScopeBuild || (c.req.method === 'POST' && path === '/internal/builds');
	// A vertical's project repository, read or named by the dashboard's CI setup (#2953).
	const projectRepository = ['GET', 'PUT', 'POST'].includes(c.req.method) && path === '/internal/project-repository';
	// D-94: the scope a workspace was for is reaped, so everything in it goes. Asked first whether anything runs there.
	const reapedWorkspace = (c.req.method === 'GET' || c.req.method === 'DELETE') && path === '/internal/workspace';
	// A waited-for build that keeps its place is published or ended (#4443).
	const buildOver = c.req.method === 'POST' && path === '/internal/build-over';
	if (path !== '/internal/build' && !buildOver && path !== '/internal/projects' && !reapedWorkspace && !changesRead && !buildRead && !sandboxObjectsRead && !acceptBuild && !projectRepository) return refuse(404, 'not found');
	// A build the control plane asks for is refused, before anything is built, when its switches and this builder's
	// part company: the control plane would refuse the release at upload, or this builder the entry at build.
	if (path === '/internal/build' || acceptBuild) {
		const disagrees = switchesDisagree(c.env, c.req.header(PLATFORM_SWITCHES_HEADER));
		if (disagrees) return refuse(409, disagrees);
	}
	// D-94: a build of a plugin made for one scope keeps its source in that scope's own workspace.
	const named = c.req.header(BUILT_FOR_SCOPE_HEADER);
	const builtFor = named === undefined ? undefined : scopeIdSchema.safeParse(named);
	if (builtFor && !builtFor.success) return refuse(400, `${BUILT_FOR_SCOPE_HEADER} names no scope`);
	// A reap, too: a tenant's own workspace is named by leaving the scope out, and is never removed here.
	if ((acceptScopeBuild || reapedWorkspace) && !builtFor) return refuse(400, `${BUILT_FOR_SCOPE_HEADER} is required`);
	const agentName = studioAgentName(tenant, builtFor?.data);
	const url = new URL(c.req.url);
	if (path === '/internal/projects') url.pathname = '/api/projects';
	if (acceptScopeBuild) url.pathname = '/internal/builds';
	const request = new Request(url, c.req.raw);
	const agent = c.env.BUILDER_AGENT.get(c.env.BUILDER_AGENT.idFromName(agentName));
	if (acceptBuild) {
		// The control plane's own id when the push's credential names the build (D-66), else a new one.
		const acceptId = buildIdFrom(c.req.header(BUILD_ID_HEADER) ?? null);
		request.headers.set(BUILD_ID_HEADER, acceptId);
		try {
			return await agent.fetch(request);
		} catch (error) {
			// The stub rejected, so the agent's own answer is lost: without this the throw reached
			// `app.onError`, a 500 with nothing staff could read (#2931).
			return acceptInterrupted(502, acceptId, error);
		}
	}
	if (path !== '/internal/build') return agent.fetch(request);
	// A build is named here, so a build the agent never answers for still has an id the
	// caller can quote and the agent's stored record can be found by (build-log.ts).
	const buildId = ulid();
	request.headers.set(BUILD_ID_HEADER, buildId);
	try {
		return await agent.fetch(request);
	} catch (error) {
		// The agent's isolate reset or its stub threw mid-build. Without this the throw
		// reached `app.onError`, and the caller got a 500 with no sentence at all.
		const interruption = interruptionOf(error);
		console.error('source.build.interrupted', { tenant, buildId, interruption }, error);
		// A new stub, since the one that threw stays broken. The answer does not wait on it: the
		// caller's failure row carries the same text if the agent is still down (#2931).
		c.executionCtx.waitUntil(
			c.env.BUILDER_AGENT.get(c.env.BUILDER_AGENT.idFromName(agentName))
				.fetch(new Request('https://builder/internal/build-interrupted', {
					method: 'POST',
					headers: { 'content-type': 'application/json', 'x-substrat-tenant': tenant },
					body: JSON.stringify({ buildId, interruption }),
				}))
				.catch((unrecorded) => console.error('source.build.interrupted.unrecorded', { tenant, buildId }, unrecorded)),
		);
		return interruptedResponse(`platform build failed: the build service stopped before it answered (build ${buildId}); retry the push`, interruption);
	}
});

// A throw no route caught — the agent DO's included, since the dispatch below awaits
// the stub — answers the same problem document the node server does, not Hono's
// text/plain default.
app.onError(unhandledResponse);

// D-94: the studio's sign-in for a scope, held by its tenant's own BuilderAgent (tenant-sign-in.ts).
async function heldSignInOf(env: Env, { tenantId, scopeId }: SignInScope): Promise<HeldSignIn> {
	const res = await env.BUILDER_AGENT.get(env.BUILDER_AGENT.idFromName(tenantId)).fetch(
		new Request(`https://agent/internal/studio-sign-in?scope=${scopeId}`, { headers: { [TENANT_HEADER]: tenantId } }),
	);
	if (!res.ok) throw new Error(`the studio holds no sign-in for this scope (${res.status})`);
	return (await res.json()) as HeldSignIn;
}

// D-94: the app's answer to whether a person may build for the scope they signed in for, asked and
// kept by their tenant's own BuilderAgent (tenant-sign-in.ts). Null when it could not be had: the
// caller lets nobody in on it.
async function builderAnswerOf(env: Env, person: TenantPerson): Promise<BuilderAnswer | null> {
	const res = await env.BUILDER_AGENT.get(env.BUILDER_AGENT.idFromName(person.tenantId)).fetch(
		new Request('https://agent/internal/studio-builder', {
			method: 'POST',
			headers: { [TENANT_HEADER]: person.tenantId, 'content-type': 'application/json' },
			body: JSON.stringify({ scopeId: person.scopeId, issuer: person.issuer, sub: person.sub, verifiedEmail: verifiedEmailOf(person) }),
		}),
	);
	if (!res.ok) return null;
	return (await res.json()) as BuilderAnswer;
}

/** What the scope's studio acts through (scope-studio.ts): its own agent, and the plane. */
function scopeStudioDeps(env: Env, person: TenantPerson): ScopeStudioDeps {
	return {
		agent: (request) => env.BUILDER_AGENT.get(env.BUILDER_AGENT.idFromName(studioAgentName(person.tenantId, person.scopeId))).fetch(request),
		plane: (credential = env.CP_SERVICE_TOKEN ?? '') => (path, init) => {
			const headers = new Headers(init?.headers);
			headers.set('x-service-token', credential);
			return env.CONTROL_PLANE_SVC.fetch(`https://control-plane/api${path}`, { ...init, headers });
		},
		install: (tenant, request) => studioPlaneClient(env).studioInstall(tenant, request),
		assets: (request) => env.ASSETS.fetch(request),
	};
}

/** Where a person signed in at a scope's issuer reads the app's answer about them, let in or not. */
const SCOPE_ACCESS_PATH = '/api/studio/scope-access';

const flowCookie = (origin: string, maxAge: number) => ({ httpOnly: true, secure: origin.startsWith('https:'), sameSite: 'Lax' as const, path: '/', maxAge });

/**
 * D-94: sign in at the issuer a scope of an app signs in at, to build for that scope. Anonymous, like
 * `/api/auth/login`: it names a tenant and a scope and sends the browser to that scope's issuer, with
 * the client the platform registered there for the studio. Who may build is not decided here.
 */
app.get('/api/auth/tenant/:tenantId/scope/:scopeId/login', async (c) => {
	if (c.env.STUDIO_TENANT_SIGN_IN !== 'on') return refuse(404, 'not found');
	const tenant = tenantIdSchema.safeParse(c.req.param('tenantId'));
	const scope = scopeIdSchema.safeParse(c.req.param('scopeId'));
	if (!tenant.success || !scope.success) return refuse(400, 'a tenant id and a scope id are required');
	const target: SignInScope = { tenantId: tenant.data, scopeId: scope.data };
	const origin = new URL(c.req.url).origin;
	let held: HeldSignIn;
	try {
		held = await heldSignInOf(c.env, target);
	} catch (error) {
		console.error('studio.tenant_sign_in.unavailable', { ...target, reason: reasonOf(error) });
		return c.html(deniedPage('This place cannot sign in to the studio with its own sign-in.'), 404);
	}
	const { location, flow } = await beginLogin(tenantOidcEnv(c.env, held), origin, {
		returnTo: safePath(c.req.query('returnTo')),
		// Right after a sign-out the issuer is asked which account, as `/api/auth/login` does.
		signedOut: getCookie(c, SIGNED_OUT_COOKIE) !== undefined,
	});
	setCookie(c, FLOW_COOKIE, flow, flowCookie(origin, FLOW_MAXAGE));
	setCookie(c, TENANT_FLOW_COOKIE, await mintTenantFlow(c.env, target, flow), flowCookie(origin, TENANT_FLOW_MAXAGE));
	return c.redirect(location);
});

/**
 * D-94: the issuer sends a scope's round back to the same callback a platform sign-in uses. A round
 * is the scope's only when its own cookie names the `state` the issuer sent back; anything else
 * goes on to the platform's callback below. The round ends in a person cookie, never a platform
 * session.
 */
app.get('/api/auth/callback', async (c, next) => {
	if (c.env.STUDIO_TENANT_SIGN_IN !== 'on') return next();
	const url = new URL(c.req.url);
	const target = await readTenantFlow(c.env, getCookie(c, TENANT_FLOW_COOKIE), url.searchParams.get('state'));
	if (!target) return next();
	const origin = url.origin;
	const flow = getCookie(c, FLOW_COOKIE);
	deleteCookie(c, FLOW_COOKIE, { path: '/' });
	deleteCookie(c, TENANT_FLOW_COOKIE, { path: '/' });
	if (getCookie(c, SIGNED_OUT_COOKIE) !== undefined && !keepsSignedOutMarker(url)) deleteCookie(c, SIGNED_OUT_COOKIE, { path: '/' });
	let held: HeldSignIn | undefined;
	try {
		held = await heldSignInOf(c.env, target);
		const { user, returnTo } = await completeLogin(tenantOidcEnv(c.env, held), origin, url, flow);
		const person = await mintTenantPerson(c.env, {
			...target,
			issuer: held.issuer,
			sub: user.id,
			...(user.email ? { email: user.email } : {}),
			...(user.emailVerified !== undefined ? { emailVerified: user.emailVerified } : {}),
		});
		setCookie(c, TENANT_PERSON_COOKIE, person, flowCookie(origin, TENANT_PERSON_MAXAGE));
		// The last sign-in is who they are here: the gate reads a platform session first, and one left
		// from before would open their teams' studio instead of the place they just signed in for.
		deleteCookie(c, SESSION_COOKIE, { path: '/' });
		return c.redirect(safePath(returnTo) ?? '/');
	} catch (error) {
		// The issuer refused the held secret (another ask ended it, or the client went with a reap
		// during this round): the next sign-in asks for a new one. A client gone before the round
		// began never gets here; its held answer ends with its age (`HELD_SIGN_IN_TTL_MS`).
		if (held && clientRefused(error)) {
			await c.env.BUILDER_AGENT.get(c.env.BUILDER_AGENT.idFromName(target.tenantId)).fetch(
				new Request('https://agent/internal/studio-sign-in', {
					method: 'POST',
					headers: { [TENANT_HEADER]: target.tenantId, 'content-type': 'application/json' },
					body: JSON.stringify({ issuer: held.issuer, clientSecret: held.clientSecret }),
				}),
			);
		}
		console.error('studio.tenant_sign_in.failed', { ...target, reason: reasonOf(error) });
		return c.redirect('/api/auth/denied');
	}
});

// A sign-out ends a tenant person's sign-in too.
app.get('/api/auth/logout', async (c, next) => {
	deleteCookie(c, TENANT_PERSON_COOKIE, { path: '/' });
	await next();
});

// Login/callback/logout — the one anonymous surface.
mountOidcRoutes(app, { onSuccess: '/', onError: '/api/auth/denied' });

app.get('/api/auth/denied', (c) =>
	c.html(deniedPage('Login failed. The builder studio needs a Substrat account with access.'), 403),
);

/**
 * The gate. Order matters: OIDC session first, then access — platform staff
 * (one D1 read, and the decision is made: no directory walk on a staff asset
 * request) or membership in any team (the directory lookup, stashed on the
 * context so /api/me and the per-team dispatch reuse it). For a NON-staff user this is one directory lookup per
 * request, assets included — acceptable at studio scale (the alternative, an
 * ungated shell, would leak the app to any authenticated account); lookups go
 * through the TEAMS_TTL_MS cache in teams.ts, so the CP subrequest is paid once
 * per isolate per TTL, traded against revocation lag of the same TTL.
 */
app.use('*', async (c, next) => {
	const token = readCookie(c.req.header('cookie') ?? null, SESSION_COOKIE);
	const user: SessionUser | null = await verifySession(c.env, token);
	if (!user) {
		// D-94: a person signed in at a scope's issuer is no platform login. Whether they may build for
		// the scope is the app's answer to `@substrat/studio.builder@1`, asked here and kept at most 300
		// seconds; no answer lets nobody in. Let in, they reach the scope's own studio and nothing of
		// the tenant's (scope-studio.ts); otherwise their own answer (`SCOPE_ACCESS_PATH`) alone.
		const person = c.env.STUDIO_TENANT_SIGN_IN === 'on'
			? await verifyTenantPerson(c.env, readCookie(c.req.header('cookie') ?? null, TENANT_PERSON_COOKIE))
			: null;
		if (person) {
			const answer = await builderAnswerOf(c.env, person);
			if (new URL(c.req.url).pathname === SCOPE_ACCESS_PATH && c.req.method === 'GET') {
				if (!answer) return refuse(503, 'the app could not say whether you may build here; try again in a moment');
				// Named field by field: the answer also carries the studio's push credential, which stays here.
				return c.json({ tenantId: person.tenantId, scopeId: person.scopeId, allowed: answer.allowed, ...(answer.reason ? { reason: answer.reason } : {}) });
			}
			if (answer?.allowed && answer.place && answer.pushToken) {
				return scopeStudio(scopeStudioDeps(c.env, person), person, { place: answer.place, pushToken: answer.pushToken }, c.req.raw);
			}
			const detail = !answer
				? 'The app could not say whether you may build here. Try again in a moment.'
				: answer.allowed
					? 'Your app lets you build for this place. Building for it in the studio is not open yet.'
					: 'Your app does not let you build for this place.';
			if (c.req.header('accept')?.includes('text/html')) return c.html(deniedPage(detail), answer ? 403 : 503);
			return refuse(answer ? 403 : 503, detail);
		}
		// Browsers get sent to login; API callers get the 401 they can parse.
		if (c.req.header('accept')?.includes('text/html')) {
			// `?idp=alt` on the page URL is carried to the login route (which accepts only that value).
			const idp = c.req.query('idp') === 'alt' ? '&idp=alt' : '';
			return c.redirect(`/api/auth/login?returnTo=${encodeURIComponent(new URL(c.req.url).pathname)}${idp}`);
		}
		return refuse(401, 'not signed in');
	}
	const { staff, refused } = await staffAccessOf(c.env, user);
	// Staff are decided by the one D1 read above — no directory walk on their
	// asset requests. Only non-staff need teams at the gate; the walk is deferred for staff until a route that
	// actually needs teams (usableTeams below).
	let usable: Team[] | null = null;
	if (!staff) {
		const memberships = await teamsFor(c.env, user.id);
		usable = memberships;
		// Filter the picker and page loads. Team API calls check just the addressed team below.
		if (c.req.path === '/api/me' || c.req.header('accept')?.includes('text/html')) {
			const verdicts = await Promise.all(memberships.map((t) => allowed(c.env, t.id, user.id)));
			usable = memberships.filter((_, i) => verdicts[i]);
		}
		if (usable.length === 0) {
			// Same split as the 401 above: a page for browsers, JSON for API callers.
			const detail = memberships.length ? STUDIO_DENIED : deniedDetail(user, refused);
			if (c.req.header('accept')?.includes('text/html')) {
				return c.html(deniedPage(detail), 403);
			}
			return refuse(403, detail);
		}
	}
	c.set('user' as never, user as never);
	c.set('staff' as never, staff as never);
	c.set('teams' as never, usable as never);
	await next();
});

/** The teams the caller may act in: every membership.
 * Non-staff: the gate already resolved them. Staff: resolved here, on the
 * routes that need them. */
async function usableTeams(c: Context<{ Bindings: Env }>): Promise<Team[]> {
	const cached = c.get('teams' as never) as Team[] | null;
	if (cached) return cached;
	const user = c.get('user' as never) as SessionUser;
	return await teamsFor(c.env, user.id);
}

/** The studio's usage rollup (#646) — served by the worker, not the agent DO:
 * the ledger lives in the SCOPE DO and the worker holds that binding. Still
 * STUDIO-WIDE (the fixed metering node, src/metering.ts): per-team ledgers are
 * the follow-up that retires that node — until then the reading is cross-team,
 * so it is STAFF-ONLY: a team's builder must not see other teams' spend. */
app.get('/api/usage', async (c) => {
	if (!(c.get('staff' as never) as boolean)) {
		return refuse(403, 'usage is staff-only until it is per-team');
	}
	return c.json(await studioUsage(c.env, await fetchMarkupSchedule(c.env)));
});

/** Who am I, and which teams can I build for. The SPA calls this first; a 404
 * from the local server (mode A) is its cue that there are no teams to pick.
 * The teams are the caller's memberships; `staff`
 * drives what the SPA offers (the studio-wide usage tab), never what the
 * worker enforces — the /api/usage gate above is the enforcement. */
app.get('/api/me', async (c) => {
	const user = c.get('user' as never) as SessionUser;
	return c.json({
		email: user.email ?? null,
		staff: c.get('staff' as never) as boolean,
		teams: await usableTeams(c),
	});
});

/** The studio's changes D-88's gate judges: an agent turn, a preview run (empty or of production
 * data), a release and a new project. Following a run the plane already accepted is not a change. */
const STUDIO_CHANGES = new Set(['/api/turn', '/api/preview', '/api/preview/data', '/api/release', '/api/projects']);

/**
 * Session/state endpoints live on the DO — ONE PER TEAM (`idFromName(tenantId)`),
 * so projects, history, and names partition by tenant. The header names which
 * membership the call acts in; anything not in the caller's own list is refused
 * before the DO is ever addressed. Fail closed: no header, no dispatch.
 */
app.all('/api/*', async (c) => {
	const selected = c.req.header(TENANT_HEADER)?.trim();
	if (!selected) return refuse(400, `${TENANT_HEADER} header (a team id) is required`);
	const teams = await usableTeams(c);
	const team = teams.find((t) => t.id === selected);
	if (!team) return refuse(403, `not a member of team '${selected}'`);
	const user = c.get('user' as never) as SessionUser;
	const staff = c.get('staff' as never) as boolean;
	if (!staff && !(await allowed(c.env, team.id, user.id))) return refuse(403, STUDIO_DENIED);
	const id = c.env.BUILDER_AGENT.idFromName(team.id);
	const headers = new Headers(c.req.raw.headers);
	headers.set(TENANT_HEADER, team.id);
	headers.set('x-substrat-tenant-slug', team.slug);
	// Who is acting, for the conversation record (record.ts). Always overwritten,
	// so a browser cannot name somebody else.
	headers.set('x-substrat-actor', user.id);
	headers.set('x-substrat-studio-staff', staff ? '1' : '0');
	headers.delete('x-service-token');
	// Names a scope's own builder, which a team's request never is (scope-studio.ts).
	headers.delete(BUILT_FOR_SCOPE_HEADER);
	// `purpose` names this read in the 409 another studio operation gets meanwhile.
	const projectSource = async (purpose: 'preview' | 'data-preview' | 'release'): Promise<Response> =>
		await c.env.BUILDER_AGENT.get(id).fetch(new Request(`https://agent/api/project-source?for=${purpose}`, { headers }));
	// The control plane over the service binding: the `/api` prefix and the service credential,
	// written once for every call this handler makes on the team's behalf.
	const cpWith = (token: string): ControlPlaneCall => (path, init) => {
		const cpHeaders = new Headers(init?.headers);
		cpHeaders.set('x-service-token', token);
		return c.env.CONTROL_PLANE_SVC.fetch(`https://control-plane/api${path}`, { ...init, headers: cpHeaders });
	};
	const cp = cpWith(c.env.CP_SERVICE_TOKEN ?? '');
	// D-88 (#3186): a change the studio makes for the team is asked of the plane first, since the
	// studio reaches the plane's change routes as the platform, which its gate does not judge.
	if (c.req.method === 'POST' && STUDIO_CHANGES.has(c.req.path)) {
		const paused = await paymentRefusal(cp, team.id);
		if (paused) return paused;
	}
	// The plane's routes outside `/api` that take the builder's credential as the studio vouching
	// for its signed-in person (#3145), as the membership read in teams.ts does.
	const internal: ControlPlaneCall = (path, init) => {
		const cpHeaders = new Headers(init?.headers);
		cpHeaders.set('x-service-token', c.env.CP_SERVICE_TOKEN ?? '');
		return c.env.CONTROL_PLANE_SVC.fetch(`https://control-plane${path}`, { ...init, headers: cpHeaders });
	};
	const person = (c.get('user' as never) as SessionUser).id;
	// The plane as the signed-in person (#3108), for the calls it must judge as them: a fork of
	// production data. A login linked to no principal in the team has nobody to be judged as.
	const noPerson = `your login has no member record in team '${team.slug}', so production data cannot be copied for you`;
	const asPerson = (): ControlPlaneCall | null => (team.principal ? personPlane(cp, cpWith, team.id, team.principal) : null);
	// The registry read, not project-source: opening the tab must not boot the sandbox.
	const currentProject = async (): Promise<StudioProject | Response | null> => {
		const listed = await c.env.BUILDER_AGENT.get(id).fetch(new Request('https://agent/api/projects', { headers }));
		if (!listed.ok) return listed;
		const { current, projects } = await listed.json() as { current: string; projects: Array<StudioProject & { id: string }> };
		return projects.find((p) => p.id === current) ?? null;
	};
	if (c.req.path === '/api/preview' && c.req.method === 'GET') {
		const project = await currentProject();
		if (project instanceof Response) return project;
		return project ? readStudioPreview(cp, project, new Date()) : c.json({ state: 'none' });
	}
	if (c.req.path === '/api/preview/personas' && c.req.method === 'GET') {
		const project = await currentProject();
		if (project instanceof Response) return project;
		return project ? readStudioPersonas(cp, internal, (url, init) => fetch(url, init), project, person, new Date(), framedSignIn) : c.json({ personas: [] });
	}
	if (c.req.path === '/api/preview/sign-in' && c.req.method === 'POST') {
		const project = await currentProject();
		if (project instanceof Response) return project;
		if (!project) return refuse(409, 'no project open');
		const body = (await c.req.json().catch(() => null)) as { sub?: unknown } | null;
		if (typeof body?.sub !== 'string' || body.sub === '') return refuse(400, 'sub (the persona to sign in as) is required');
		return studioSignIn(cp, internal, project, person, body.sub, new Date());
	}
	if (c.req.path === '/api/preview/data' && c.req.method === 'GET') {
		const project = await currentProject();
		if (project instanceof Response) return project;
		if (!project) return c.json({ state: 'none', fork: { ok: false, reason: 'no project open' } });
		const person = asPerson();
		return person ? readStudioDataPreview(person, project, new Date()) : c.json({ state: 'none', fork: { ok: false, reason: noPerson } });
	}
	if (c.req.path === '/api/preview/data' && c.req.method === 'POST') {
		const person = asPerson();
		if (!person) return refuse(403, noPerson);
		const projectResponse = await projectSource('data-preview');
		if (!projectResponse.ok) return projectResponse;
		const project = await projectResponse.json() as StudioProject;
		return runStudioDataPreview(cp, person, project, team.id, `0.0.0-studio.${ulid().toLowerCase()}`, { async: studioAsyncBuild(c.env.STUDIO_ASYNC_BUILD) });
	}
	// Following a production-data Run the plane accepted: as `/api/preview/follow` below (a POST,
	// answered only while the switch is on), and the copy is made as the signed-in person, whose
	// right to it is asked again first.
	const followingData = /^\/api\/preview\/data\/follow\/([^/]+)$/.exec(c.req.path);
	if (followingData && c.req.method === 'POST') {
		const person = asPerson();
		if (!person) return refuse(403, noPerson);
		const project = await currentProject();
		if (project instanceof Response) return project;
		if (!project?.slug) return refuse(409, 'no project with a vertical is open');
		// A body that is not JSON, or is JSON `null`, names neither rather than throwing (as the Run follow below).
		const body = (await c.req.json().catch(() => null)) as { slug?: unknown; copying?: unknown } | null;
		return followStudioDataPreview(cp, person, project, team, typeof body?.slug === 'string' ? body.slug : null, followingData[1]!, { async: studioAsyncBuild(c.env.STUDIO_ASYNC_BUILD), copying: typeof body?.copying === 'string' ? body.copying : null });
	}
	if (c.req.path === '/api/preview' && c.req.method === 'POST') {
		const projectResponse = await projectSource('preview');
		if (!projectResponse.ok) return projectResponse;
		const project = await projectResponse.json() as StudioProject;
		// The whole id, never a slice of it: (slug, version) is unique, and a suffix collides.
		return runStudioPreview(cp, project, team.id, `0.0.0-studio.${ulid().toLowerCase()}`, { async: studioAsyncBuild(c.env.STUDIO_ASYNC_BUILD) });
	}
	// Following a Run the plane accepted (202 above): the worker reads the build in the team's own
	// tenant and binds what it published, only a version of the current project's vertical. A POST,
	// since it binds; answered only while the switch is on.
	const followingRun = /^\/api\/preview\/follow\/([^/]+)$/.exec(c.req.path);
	if (followingRun && c.req.method === 'POST') {
		const project = await currentProject();
		if (project instanceof Response) return project;
		if (!project?.slug) return refuse(409, 'no project with a vertical is open');
		// A body that is not JSON, or is JSON `null`, names no slug rather than throwing.
		const body = (await c.req.json().catch(() => null)) as { slug?: unknown } | null;
		return followStudioPreview(cp, project, team, typeof body?.slug === 'string' ? body.slug : null, followingRun[1]!, { async: studioAsyncBuild(c.env.STUDIO_ASYNC_BUILD) });
	}
	if (c.req.path === '/api/release' && c.req.method === 'POST') {
		const projectResponse = await projectSource('release');
		if (!projectResponse.ok) return projectResponse;
		const project = await projectResponse.json() as StudioProject & { baseRevision?: string | null; repository?: { branch?: string } };
		// A release builds the base branch, which a chat reaches only by being merged (chats.ts).
		const base = project.repository?.branch ?? 'main';
		if (!project.baseRevision) return refuse(409, `nothing is on ${base} yet; merge a chat into ${base} first`);
		const { version } = await c.req.json() as { version?: string };
		return releaseRevision(cp, { ...project, revision: project.baseRevision }, team.id, version, { async: studioAsyncBuild(c.env.STUDIO_ASYNC_BUILD) });
	}
	// Following a release the plane accepted (202 above): for this team's builds only, whatever the
	// browser names, since the tenant is the selected team's.
	const following = /^\/api\/release\/([^/]+)$/.exec(c.req.path);
	if (following && c.req.method === 'GET') {
		return followRelease(cp, team.id, c.req.query('slug') ?? null, following[1]!);
	}
	if (c.req.path === '/api/verticals' && c.req.method === 'GET') {
		return cp(`/verticals?ownerTenant=${encodeURIComponent(team.id)}&limit=200`);
	}
	if (c.req.path === '/api/projects' && c.req.method === 'POST') {
		const body = await c.req.json() as { slug?: string; name?: string; [key: string]: unknown };
		body.name = body.name?.trim() || 'Untitled';
		body.slug ??= body.name === 'Untitled' ? `draft-${crypto.randomUUID()}` : body.name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || `draft-${crypto.randomUUID()}`;
		return cp(`/projects?tenant=${encodeURIComponent(team.id)}`, {
			method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
		});
	}
	return await c.env.BUILDER_AGENT.get(id).fetch(new Request(c.req.raw, { headers }));
});

/** Everything else is the SPA — already behind the gate above. */
app.all('*', async (c) => await c.env.ASSETS.fetch(c.req.raw));

/**
 * The app above, and once a day the purge of what removed projects left in the studio's record
 * (#4379, record-retention.ts): one bounded pass, the rest the next day. A pass that throws is
 * logged and changes nothing it did not finish; the next one repeats it.
 */
export default {
	fetch: app.fetch,
	async scheduled(_controller: ScheduledController, env: Env, ctx: ExecutionContext): Promise<void> {
		ctx.waitUntil(
			// Before deleting, every place the backfill asks is asked again: the mark's agent, the team's, and
			// each scope's with a studio admission on record, as the control plane names them now.
			purgeRemovedRecords(
				env,
				everyAgentListing(backfillAgents(env.BUILDER_AGENT), (tenantId) => studioPlaneClient(env).studioAdmittedScopes(tenantId as TenantId)),
			).then(
				(pass) => {
					console.log(JSON.stringify({ msg: 'studio.record.purged', ...pass }));
					if (pass.skipped.length) console.error(JSON.stringify({ msg: 'studio.record.purge-skipped', stuck: pass.skipped.length, skipped: pass.skipped }));
				},
				(e: unknown) => console.error(JSON.stringify({ msg: 'studio.record.purge-failed', reason: reasonOf(e) })),
			),
		);
	},
};

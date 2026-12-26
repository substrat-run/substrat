/**
 * Hosted Run (src/studio-preview.ts, #2895): release the saved revision, bind it to the
 * studio's one preview tag, and relay any refusal in the plane's own words.
 */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
	FramedSignInCache,
	STALE_AUTH_NOTE,
	followRelease,
	followStudioDataPreview,
	followStudioPreview,
	releaseRevision,
	studioAsyncBuild,
	STUDIO_DATA_PREVIEW_TAG,
	STUDIO_PREVIEW_TAG,
	personPlane,
	readStudioDataPreview,
	readStudioPersonas,
	readStudioPreview,
	runStudioDataPreview,
	runStudioPreview,
	studioSignIn,
	type ControlPlaneCall,
	type PreviewFetch,
} from '../src/studio-preview.js';

interface Call { path: string; method: string; body: unknown }

/** A scripted control plane: one answer per path, every call recorded. */
function plane(answers: Record<string, { status?: number; body: unknown }>): { cp: ControlPlaneCall; calls: Call[] } {
	const calls: Call[] = [];
	const cp: ControlPlaneCall = async (path, init) => {
		calls.push({ path, method: init?.method ?? 'GET', body: init?.body ? JSON.parse(String(init.body)) : undefined });
		const answer = answers[path];
		if (!answer) return new Response('{}', { status: 599 });
		return new Response(JSON.stringify(answer.body), { status: answer.status ?? 200, headers: { 'content-type': 'application/json' } });
	};
	return { cp, calls };
}

const project = { slug: 'acme/todo', revision: 'a'.repeat(40) };
const deploy = '/verticals/acme%2Ftodo/deploy';
const previews = '/verticals/acme%2Ftodo/previews';
/** The plane's answer to "what is already built from this revision", pinned to the team. */
const built = `/verticals/acme%2Ftodo/builds/${'a'.repeat(40)}?tenant=ten_a`;
const lookup = { path: built, method: 'GET', body: undefined };
const ready = { url: 'https://todo--studio.acme.substrat.run', scopeId: 'scp_1', versionId: 'ver_1', reused: false, auth: { status: 'unregistered', note: 'no login yet' } };

describe('runStudioPreview', () => {
	it('releases a revision nothing was built from, pinned to the team, then binds it to the studio tag as a seeded clean-room slot', async () => {
		// The lookup is unanswered (599): any answer but a version builds, as Run always did.
		const { cp, calls } = plane({ [deploy]: { status: 201, body: { id: 'ver_1' } }, [previews]: { status: 201, body: ready } });
		const res = await runStudioPreview(cp, project, 'ten_a', '0.0.0-studio.x');
		expect(calls).toEqual([
			lookup,
			{ path: deploy, method: 'POST', body: { version: '0.0.0-studio.x', revision: project.revision, tenant: 'ten_a' } },
			{ path: previews, method: 'POST', body: { tag: STUDIO_PREVIEW_TAG, versionId: 'ver_1', empty: true, seed: true } },
		]);
		expect(res.status).toBe(200);
		expect(await res.json()).toEqual({ state: 'ready', url: ready.url, versionId: 'ver_1', reused: false, built: true, authNote: 'no login yet' });
	});

	it('binds the version already built from the revision, and builds nothing', async () => {
		const { cp, calls } = plane({ [built]: { body: { id: 'ver_0' } }, [previews]: { status: 200, body: { ...ready, versionId: 'ver_0', reused: true } } });
		const res = await runStudioPreview(cp, project, 'ten_a', '0.0.0-studio.x');
		expect(calls).toEqual([
			lookup,
			{ path: previews, method: 'POST', body: { tag: STUDIO_PREVIEW_TAG, versionId: 'ver_0', empty: true, seed: true } },
		]);
		expect(await res.json()).toMatchObject({ state: 'ready', versionId: 'ver_0', built: false });
	});

	it('relays a refused release as it came and never asks for a slot', async () => {
		const refusal = { error: 'a build of this vertical is already running', detail: 'a build of this vertical is already running' };
		const { cp, calls } = plane({ [deploy]: { status: 409, body: refusal } });
		const res = await runStudioPreview(cp, project, 'ten_a', 'v');
		expect(res.status).toBe(409);
		expect(await res.json()).toEqual(refusal);
		expect(calls.map((c) => c.path)).toEqual([built, deploy]);
	});

	it('refuses a project with no saved revision before calling the plane', async () => {
		const { cp, calls } = plane({});
		const res = await runStudioPreview(cp, { slug: 'acme/todo' }, 'ten_a', 'v');
		expect(res.status).toBe(409);
		expect(calls).toEqual([]);
	});
});

describe('readStudioPreview', () => {
	const now = new Date('2026-11-05T12:00:00Z');
	const ci = { scopeId: 'scp_0', tag: 'pr-7', versionId: 'ver_0', url: 'https://x', expiresAt: null };
	it.each([
		['the studio slot', { status: 200, body: [ci, { scopeId: 'scp_1', tag: 'studio', versionId: 'ver_1', url: ready.url, expiresAt: '2026-11-06T00:00:00Z' }] }, { state: 'ready', url: ready.url, versionId: 'ver_1', reused: true }],
		['none when only CI slots exist', { status: 200, body: [ci] }, { state: 'none' }],
		['none for a slot past its TTL', { status: 200, body: [{ scopeId: 'scp_1', tag: 'studio', versionId: 'ver_1', url: ready.url, expiresAt: '2026-11-05T11:59:59Z' }] }, { state: 'none' }],
		['none for a project never released', { status: 404, body: { error: "unknown vertical 'acme/todo'" } }, { state: 'none' }],
	])('reads %s', async (_name, answer, expected) => {
		const { cp } = plane({ [previews]: answer });
		const res = await readStudioPreview(cp, project, now);
		expect(res.status).toBe(200);
		expect(await res.json()).toEqual(expected);
	});
});

describe('production data (#3108): the fork is made as the signed-in person', () => {
	// The token cache lives as long as the isolate, so each case names its own person.
	it('mints one tenant token naming the person, makes every call with it, and mints again on a 401', async () => {
		const { cp, calls } = plane({ '/tenant-tokens': { status: 201, body: { token: 'stt1.x' } } });
		const used: string[] = [];
		const statuses = [200, 200, 401, 200];
		const asPerson = personPlane(cp, (token) => async () => {
			used.push(token);
			return new Response('{}', { status: statuses.shift() });
		}, 'ten_a', 'prn_ann');
		await asPerson('/anything');
		await asPerson('/anything');
		expect((await asPerson('/anything')).status).toBe(200);
		const mint = { path: '/tenant-tokens', method: 'POST', body: { tenantId: 'ten_a', principal: 'prn_ann' } };
		expect(calls).toEqual([mint, mint]);
		expect(used).toHaveLength(4);
	});

	it('answers a call with the refused mint, and asks again next time', async () => {
		const { cp, calls } = plane({ '/tenant-tokens': { status: 501, body: { detail: 'tenant tokens are not configured on this control plane' } } });
		const asPerson = personPlane(cp, () => async () => new Response('{}'), 'ten_a', 'prn_bo');
		const res = await asPerson('/anything');
		expect(res.status).toBe(501);
		expect(await res.json()).toMatchObject({ detail: expect.stringMatching(/not configured on this control plane$/) });
		await asPerson('/anything');
		expect(calls).toHaveLength(2);
	});

	it("says a refused mint with the problem's detail, and ignores the deprecated `error` twin", async () => {
		const { cp } = plane({ '/tenant-tokens': { status: 501, body: { error: 'only the twin' } } });
		const res = await personPlane(cp, () => async () => new Response('{}'), 'ten_a', 'prn_bo')('/anything');
		expect(await res.json()).toMatchObject({ detail: expect.stringMatching(/: the control plane answered 501$/) });
	});

	const check = `${previews}/fork-check`;
	const admitted = { body: { ok: true, sourceScopeId: 'scp_1' } };

	it('asks first, releases with the builder credential, then forks into the data slot as the person', async () => {
		const builder = plane({ [deploy]: { status: 201, body: { id: 'ver_1' } } });
		const person = plane({ [check]: admitted, [previews]: { status: 201, body: ready } });
		const res = await runStudioDataPreview(builder.cp, person.cp, project, 'ten_a', 'v');
		expect(builder.calls.map((c) => c.path)).toEqual([built, deploy]);
		expect(person.calls).toEqual([
			{ path: check, method: 'GET', body: undefined },
			{ path: previews, method: 'POST', body: { tag: STUDIO_DATA_PREVIEW_TAG, versionId: 'ver_1' } },
		]);
		expect(res.status).toBe(200);
	});

	it('refuses a person the plane would refuse before building anything', async () => {
		const builder = plane({ [deploy]: { status: 201, body: { id: 'ver_1' } } });
		const person = plane({ [check]: { body: { ok: false, code: 'not-owner', reason: 'plane words' } } });
		const res = await runStudioDataPreview(builder.cp, person.cp, project, 'ten_a', 'v');
		expect(res.status).toBe(403);
		expect(builder.calls).toEqual([]);
	});

	it("relays the plane's refusal of the person as it came", async () => {
		const builder = plane({ [deploy]: { status: 201, body: { id: 'ver_1' } } });
		const refusal = { detail: "copying scp_1's data takes its owner, or every role its owner holds there" };
		const person = plane({ [check]: admitted, [previews]: { status: 403, body: refusal } });
		const res = await runStudioDataPreview(builder.cp, person.cp, project, 'ten_a', 'v');
		expect(res.status).toBe(403);
		expect(await res.json()).toEqual(refusal);
	});

	it.each([
		['admitted', admitted, { ok: true }],
		['a project never released', { status: 404, body: {} }, { ok: false, reason: expect.stringMatching(/^not installed yet/) }],
		["a refusal it words itself", { body: { ok: false, code: 'not-owner', reason: 'plane words' } }, { ok: false, reason: "only the app's owner can copy its production data" }],
		["a refusal it has no words for", { body: { ok: false, code: 'new-code', reason: 'plane words' } }, { ok: false, reason: 'plane words' }],
	])('reads whether Run may fork: %s', async (_name, answer, fork) => {
		const { cp } = plane({ [previews]: { body: [] }, [check]: answer });
		const res = await readStudioDataPreview(cp, project, new Date('2026-11-05T12:00:00Z'));
		expect(await res.json()).toEqual({ state: 'none', fork });
	});
});

describe("sign in as… (#3145): the seeded slot's personas, and a ticket for one", () => {
	const now = new Date('2026-11-05T12:00:00Z');
	const slot = { body: [{ scopeId: 'scp_1', tag: 'studio', versionId: 'ver_1', url: ready.url, expiresAt: null }] };
	const ada = { sub: 'dev|ada', name: 'Ada', email: 'ada@example.test' };
	const offering = { '/internal/builder/persona/scp_1/personas': { body: { personas: [ada] } } };
	/** The preview's login answering with this flow cookie, every probe recorded. */
	const login = (flowCookie: string): { fetchPreview: PreviewFetch; probed: Array<{ url: string; redirect?: string }> } => {
		const probed: Array<{ url: string; redirect?: string }> = [];
		const fetchPreview: PreviewFetch = async (url, init) => {
			probed.push({ url, redirect: init.redirect });
			const headers = new Headers({ location: 'https://issuer.test/authorize' });
			headers.append('set-cookie', flowCookie);
			return new Response(null, { status: 302, headers });
		};
		return { fetchPreview, probed };
	};
	const partitioned = 'sb_oidc_flow=f; Path=/; Max-Age=600; HttpOnly; SameSite=None; Secure; Partitioned';

	it("asks the slot's own issuer, for the person the studio vouches for, and relays its answer", async () => {
		const builder = plane({ [previews]: slot });
		const internal = plane({
			...offering,
			'/internal/builder/persona/scp_1/ticket': { status: 403, body: { detail: "only a member of the preview's team can sign in to it" } },
		});
		const { fetchPreview, probed } = login(partitioned);
		const personas = await readStudioPersonas(builder.cp, internal.cp, fetchPreview, project, 'user-1', now);
		expect(((await personas.json()) as { personas: unknown[] }).personas).toHaveLength(1);
		const ticket = await studioSignIn(builder.cp, internal.cp, project, 'user-1', 'dev|ada', now);
		expect(ticket.status).toBe(403);
		expect(internal.calls).toEqual([
			{ path: '/internal/builder/persona/scp_1/personas', method: 'POST', body: { externalId: 'user-1' } },
			{ path: '/internal/builder/persona/scp_1/ticket', method: 'POST', body: { externalId: 'user-1', sub: 'dev|ada' } },
		]);
		expect(probed).toEqual([{ url: `${ready.url}/api/auth/login`, redirect: 'manual' }]);
	});

	it.each<[string, PreviewFetch, unknown]>([
		[
			'offers nobody, and says why, when the login sets its cookies unpartitioned',
			login('sb_oidc_flow=f; Path=/; Max-Age=600; HttpOnly; SameSite=Lax; Secure').fetchPreview,
			{ personas: [], note: STALE_AUTH_NOTE },
		],
		[
			'still offers its people when the probe cannot reach the preview',
			async () => { throw new TypeError('network connection lost'); },
			{ personas: [ada] },
		],
		[
			'still offers its people when the preview answers with no flow cookie to judge',
			async () => new Response('upstream unavailable', { status: 503 }),
			{ personas: [ada] },
		],
	])('%s', async (_name, fetchPreview, expected) => {
		const builder = plane({ [previews]: slot });
		const internal = plane(offering);
		const res = await readStudioPersonas(builder.cp, internal.cp, fetchPreview, project, 'user-1', now);
		expect(await res.json()).toEqual(expected);
	});

	it('probes a version once, and asks again only while the answer is undecided', async () => {
		const builder = plane({ [previews]: slot });
		const internal = plane(offering);
		const framed = new FramedSignInCache();
		const unreachable: PreviewFetch = async () => { throw new TypeError('network connection lost'); };
		await readStudioPersonas(builder.cp, internal.cp, unreachable, project, 'user-1', now, framed);
		const { fetchPreview, probed } = login(partitioned);
		for (let i = 0; i < 2; i++) await readStudioPersonas(builder.cp, internal.cp, fetchPreview, project, 'user-1', now, framed);
		expect(probed).toHaveLength(1);
	});

	it('offers nobody, and mints nothing, with no slot running', async () => {
		const builder = plane({ [previews]: { body: [] } });
		const internal = plane({});
		expect(await (await readStudioPersonas(builder.cp, internal.cp, login(partitioned).fetchPreview, project, 'user-1', now)).json()).toEqual({ personas: [] });
		expect((await studioSignIn(builder.cp, internal.cp, project, 'user-1', 'dev|ada', now)).status).toBe(409);
		expect(internal.calls).toEqual([]);
	});
});

describe('a studio release that follows an accepted build (STUDIO_ASYNC_BUILD)', () => {
	const BUILD = '01JC8M3T6Q9V5W7X2Y4Z6A8B0C';
	/** A plane that records each request's path and headers and answers one response. */
	function recorder(status: number, body: unknown) {
		const seen: Array<{ path: string; prefer: string | null; client?: string | null }> = [];
		const cp: ControlPlaneCall = async (path, init) => {
			const headers = new Headers(init?.headers);
			seen.push({ path, prefer: headers.get('prefer'), ...(path.endsWith('/deploy') ? { client: headers.get('x-substrat-deploy-client') } : {}) });
			return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
		};
		return { cp, seen };
	}

	it('is off unless set to on, and only then asks the plane for an accepted build, passing its 202 through', async () => {
		expect([undefined, '', 'true', '1', 'ON'].map(studioAsyncBuild)).toEqual([false, false, false, false, false]);
		expect(studioAsyncBuild('on')).toBe(true);
		const waited = recorder(201, { id: 'ver_1' });
		await releaseRevision(waited.cp, project, 'ten_a', '1.0.0');
		expect(waited.seen).toEqual([{ path: deploy, prefer: null, client: 'studio' }]);
		const accepted = { buildId: BUILD, slug: 'acme/todo', status: `/verticals/acme%2Ftodo/deploy/${BUILD}?tenantId=ten_a` };
		const asked = recorder(202, accepted);
		const res = await releaseRevision(asked.cp, project, 'ten_a', '1.0.0', { async: true });
		expect(asked.seen).toEqual([{ path: deploy, prefer: 'respond-async', client: 'studio' }]);
		expect(res.status).toBe(202);
		expect(await res.json()).toEqual(accepted);
	});

	it("reads the build's progress in the team's own tenant, whatever the browser names", async () => {
		const { cp, seen } = recorder(200, { state: 'building', buildId: BUILD });
		const res = await followRelease(cp, 'ten_a', 'acme/todo', BUILD);
		expect(seen).toEqual([{ path: `/verticals/acme%2Ftodo/deploy/${BUILD}?tenantId=ten_a`, prefer: null }]);
		expect(await res.json()).toEqual({ state: 'building', buildId: BUILD });
	});

	it('refuses a slug or build id that is not one before the plane is asked', async () => {
		const { cp, seen } = recorder(200, {});
		for (const [slug, id] of [[null, BUILD], ['acme/todo?tenantId=ten_b', BUILD], ['acme/todo', '../../tenants'], ['acme/todo', `${BUILD}?tenantId=ten_b`]] as const) {
			expect((await followRelease(cp, 'ten_a', slug, id)).status).toBe(400);
		}
		expect(seen).toEqual([]);
	});

	it('is asked for by the release, Run, the production-data Run and both follows', () => {
		const worker = readFileSync(new URL('../src/worker.ts', import.meta.url), 'utf8');
		expect(worker.match(/\{ async: studioAsyncBuild\(c\.env\.STUDIO_ASYNC_BUILD\)[ ,]/g)).toHaveLength(5);
		expect(worker).toMatch(/releaseRevision\(cp, \{ \.\.\.project, revision: project\.baseRevision \}, team\.id, version, \{ async: studioAsyncBuild/);
		expect(worker).toMatch(/runStudioPreview\(cp, project, team\.id, `0\.0\.0-studio\.\$\{ulid\(\)\.toLowerCase\(\)\}`, \{ async: studioAsyncBuild/);
		expect(worker).toMatch(/runStudioDataPreview\(cp, person, project, team\.id, `0\.0\.0-studio\.\$\{ulid\(\)\.toLowerCase\(\)\}`, \{ async: studioAsyncBuild/);
		expect(worker).toMatch(/followStudioPreview\(cp, project, team, [^\n]*, \{ async: studioAsyncBuild/);
		expect(worker).toMatch(/followStudioDataPreview\(cp, person, project, team, [^\n]*, \{ async: studioAsyncBuild/);
	});
});

describe('a studio Run that follows an accepted build (STUDIO_ASYNC_BUILD)', () => {
	const BUILD = '01JC8M3T6Q9V5W7X2Y4Z6A8B0C';
	const progress = `/verticals/acme%2Ftodo/deploy/${BUILD}?tenantId=ten_a`;
	const team = { id: 'ten_a', slug: 'acme' };
	const on = { async: true };
	const published = (verticalSlug: string) => ({
		state: 'published', buildId: BUILD,
		release: { id: 'ver_9', verticalSlug, version: '0.0.0-studio.x', admission: 'admitted', deploymentRef: null },
	});

	it('answers the build to follow and binds nothing; a version already built is still bound at once', async () => {
		const accepted = { buildId: BUILD, slug: 'acme/todo', status: progress };
		const { cp, calls } = plane({ [deploy]: { status: 202, body: accepted } });
		const res = await runStudioPreview(cp, project, 'ten_a', '0.0.0-studio.x', { async: true });
		expect(res.status).toBe(202);
		expect(await res.json()).toEqual({ state: 'building', buildId: BUILD, slug: 'acme/todo' });
		expect(calls.map((c) => c.path)).toEqual([built, deploy]);
		const reuse = plane({ [built]: { body: { id: 'ver_0' } }, [previews]: { status: 200, body: { ...ready, versionId: 'ver_0', reused: true } } });
		expect(await (await runStudioPreview(reuse.cp, project, 'ten_a', '0.0.0-studio.x', { async: true })).json()).toMatchObject({ state: 'ready', versionId: 'ver_0', built: false });
	});

	it('passes a build still running, or failed, through as it came, and binds nothing', async () => {
		for (const body of [{ state: 'publishing', buildId: BUILD }, { state: 'failed', buildId: BUILD, detail: 'the build failed (build x)' }]) {
			const { cp, calls } = plane({ [progress]: { body } });
			expect(await (await followStudioPreview(cp, project, team, 'acme/todo', BUILD, on)).json()).toEqual(body);
			expect(calls.map((c) => c.path)).toEqual([progress]);
		}
	});

	it('binds the version the pinned read found published, for the project or under the team prefix', async () => {
		const { cp, calls } = plane({ [progress]: { body: published('acme/todo') }, [previews]: { status: 201, body: { ...ready, versionId: 'ver_9' } } });
		const res = await followStudioPreview(cp, project, team, 'acme/todo', BUILD, on);
		expect(await res.json()).toEqual({ state: 'published', buildId: BUILD, release: { state: 'ready', url: ready.url, versionId: 'ver_9', reused: false, built: true, authNote: 'no login yet' } });
		expect(calls.at(-1)).toEqual({ path: previews, method: 'POST', body: { tag: STUDIO_PREVIEW_TAG, versionId: 'ver_9', empty: true, seed: true } });
		// A bare project slug the deploy registered under the team's prefix.
		const bare = plane({ [progress]: { body: published('acme/todo') }, ['/verticals/todo/previews']: { status: 201, body: ready } });
		expect((await followStudioPreview(bare.cp, { slug: 'todo' }, team, 'acme/todo', BUILD, on)).status).toBe(200);
	});

	it('binds nothing with the switch off, a published build of the project included', async () => {
		const { cp, calls } = plane({ [progress]: { body: published('acme/todo') }, [previews]: { status: 201, body: ready } });
		for (const opts of [{}, { async: false }]) {
			expect((await followStudioPreview(cp, project, team, 'acme/todo', BUILD, opts)).status).toBe(404);
		}
		expect(calls).toEqual([]);
	});

	it('a repeated or concurrent follow rebinds the one studio tag, never another slot', async () => {
		const { cp, calls } = plane({ [progress]: { body: published('acme/todo') }, [previews]: { status: 200, body: { ...ready, versionId: 'ver_9', reused: true } } });
		await Promise.all([followStudioPreview(cp, project, team, 'acme/todo', BUILD, on), followStudioPreview(cp, project, team, 'acme/todo', BUILD, on)]);
		await followStudioPreview(cp, project, team, 'acme/todo', BUILD, on);
		const creates = calls.filter((c) => c.method === 'POST');
		expect(creates).toHaveLength(3);
		for (const create of creates) expect(create).toEqual({ path: previews, method: 'POST', body: { tag: STUDIO_PREVIEW_TAG, versionId: 'ver_9', empty: true, seed: true } });
	});

	it("refuses a published release of any vertical but the project's, and binds nothing", async () => {
		for (const other of ['acme/other', 'evil/todo', 'todo-2']) {
			const { cp, calls } = plane({ [progress]: { body: published(other) }, [previews]: { status: 201, body: ready } });
			const res = await followStudioPreview(cp, project, team, 'acme/todo', BUILD, on);
			expect(res.status).toBe(409);
			expect(calls.map((c) => c.path)).toEqual([progress]);
		}
	});
});

describe('a production-data Run that follows an accepted build (STUDIO_ASYNC_BUILD)', () => {
	const BUILD = '01JC8M3T6Q9V5W7X2Y4Z6A8B0C';
	const progress = `/verticals/acme%2Ftodo/deploy/${BUILD}?tenantId=ten_a`;
	const check = `${previews}/fork-check`;
	const admitted = { body: { ok: true, sourceScopeId: 'scp_1' } };
	const team = { id: 'ten_a', slug: 'acme' };
	const on = { async: true };
	const published = (verticalSlug: string) => ({
		body: { state: 'published', buildId: BUILD, release: { id: 'ver_9', verticalSlug, version: 'v', admission: 'admitted', deploymentRef: null } },
	});

	it('asks the person first, then answers the build to follow and copies nothing', async () => {
		const builder = plane({ [deploy]: { status: 202, body: { buildId: BUILD, slug: 'acme/todo', status: progress } } });
		const person = plane({ [check]: admitted });
		const res = await runStudioDataPreview(builder.cp, person.cp, project, 'ten_a', 'v', { async: true });
		expect(res.status).toBe(202);
		expect(await res.json()).toEqual({ state: 'building', buildId: BUILD, slug: 'acme/todo' });
		expect(person.calls.map((c) => c.path)).toEqual([check]);
	});

	it('asks the person again once published, and copies the version the pinned read found, as them', async () => {
		const builder = plane({ [progress]: published('acme/todo') });
		const person = plane({ [check]: admitted, [previews]: { status: 201, body: { ...ready, versionId: 'ver_9' } } });
		const res = await followStudioDataPreview(builder.cp, person.cp, project, team, 'acme/todo', BUILD, on);
		expect(await res.json()).toMatchObject({ state: 'published', buildId: BUILD, release: { state: 'ready', versionId: 'ver_9', built: true } });
		expect(person.calls).toEqual([
			{ path: check, method: 'GET', body: undefined },
			{ path: previews, method: 'POST', body: { tag: STUDIO_DATA_PREVIEW_TAG, versionId: 'ver_9', async: true } },
		]);
		expect(builder.calls.map((c) => c.path)).toEqual([progress]);
	});

	it("refuses a published release of any vertical but the project's, and copies nothing", async () => {
		const builder = plane({ [progress]: published('acme/other') });
		const person = plane({ [check]: admitted, [previews]: { status: 201, body: ready } });
		expect((await followStudioDataPreview(builder.cp, person.cp, project, team, 'acme/todo', BUILD, on)).status).toBe(409);
		expect(person.calls).toEqual([]);
	});

	it('refuses a person who stopped being the owner while it built, and copies nothing', async () => {
		const builder = plane({ [progress]: published('acme/todo') });
		const person = plane({ [check]: { body: { ok: false, code: 'not-owner', reason: 'plane words' } }, [previews]: { status: 201, body: ready } });
		const res = await followStudioDataPreview(builder.cp, person.cp, project, team, 'acme/todo', BUILD, on);
		expect(res.status).toBe(403);
		expect(person.calls.map((c) => c.path)).toEqual([check]);
	});

	it('copies nothing with the switch off, a published build of the project included', async () => {
		const builder = plane({ [progress]: published('acme/todo') });
		const person = plane({ [check]: admitted, [previews]: { status: 201, body: ready } });
		for (const opts of [{}, { async: false, copying: 'ver_9' }]) {
			expect((await followStudioDataPreview(builder.cp, person.cp, project, team, 'acme/todo', BUILD, opts)).status).toBe(404);
		}
		expect([...builder.calls, ...person.calls]).toEqual([]);
	});

	it('answers a copy still running as copying, and the repeat naming this build\'s version continues it to the slot', async () => {
		const builder = plane({ [progress]: published('acme/todo') });
		const copying = { copying: true, scopeId: 'scp_9', versionId: 'ver_9', progress: { pages: 3, rows: 900, attempt: 1 }, retryAfter: 5 };
		const creates: unknown[] = [];
		const answers = [{ status: 202, body: copying }, { status: 201, body: { ...ready, versionId: 'ver_9' } }];
		const person: ControlPlaneCall = async (path, init) => {
			if (path === check) return new Response(JSON.stringify(admitted.body), { status: 200 });
			creates.push(JSON.parse(String(init?.body)));
			const { status, body } = answers.shift()!;
			return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
		};
		const first = await followStudioDataPreview(builder.cp, person, project, team, 'acme/todo', BUILD, on);
		expect(await first.json()).toEqual({ state: 'copying', buildId: BUILD, versionId: 'ver_9', progress: copying.progress, retryAfter: 5 });
		const second = await followStudioDataPreview(builder.cp, person, project, team, 'acme/todo', BUILD, { ...on, copying: 'ver_9' });
		expect(await second.json()).toMatchObject({ state: 'published', buildId: BUILD, release: { state: 'ready', versionId: 'ver_9' } });
		expect(creates).toEqual([
			{ tag: STUDIO_DATA_PREVIEW_TAG, versionId: 'ver_9', async: true },
			{ tag: STUDIO_DATA_PREVIEW_TAG, versionId: 'ver_9', async: true, poll: true },
		]);
	});

	it("waits out another version's copy in the slot: it never polls it, and a page naming it starts no poll", async () => {
		const builder = plane({ [progress]: published('acme/todo') });
		const other = { copying: true, scopeId: 'scp_9', versionId: 'ver_other', progress: { pages: 7, rows: 70, attempt: 1 }, retryAfter: 9 };
		const creates: unknown[] = [];
		const person: ControlPlaneCall = async (path, init) => {
			if (path === check) return new Response(JSON.stringify(admitted.body), { status: 200 });
			creates.push(JSON.parse(String(init?.body)));
			return new Response(JSON.stringify(other), { status: 202, headers: { 'content-type': 'application/json' } });
		};
		// The page echoes what the last 202 named, and once names a version of its own choosing.
		for (const copying of [null, 'ver_other', 'ver_anything']) {
			const res = await followStudioDataPreview(builder.cp, person, project, team, 'acme/todo', BUILD, { ...on, copying });
			expect(await res.json()).toEqual({ state: 'copying', buildId: BUILD, versionId: 'ver_other', progress: other.progress, retryAfter: 9 });
		}
		expect(creates).toEqual(Array(3).fill({ tag: STUDIO_DATA_PREVIEW_TAG, versionId: 'ver_9', async: true }));
	});

	it("never shows a slot answered for another version as this build's", async () => {
		const builder = plane({ [progress]: published('acme/todo') });
		const person = plane({ [check]: admitted, [previews]: { status: 200, body: { ...ready, versionId: 'ver_other', reused: true } } });
		expect((await followStudioDataPreview(builder.cp, person.cp, project, team, 'acme/todo', BUILD, on)).status).toBe(409);
	});

	it('a repeated or concurrent follow names the one studio-data tag, never another slot', async () => {
		const builder = plane({ [progress]: published('acme/todo') });
		const person = plane({ [check]: admitted, [previews]: { status: 200, body: { ...ready, versionId: 'ver_9', reused: true } } });
		await Promise.all([1, 2, 3].map(() => followStudioDataPreview(builder.cp, person.cp, project, team, 'acme/todo', BUILD, on)));
		const creates = person.calls.filter((c) => c.method === 'POST');
		expect(creates).toHaveLength(3);
		for (const create of creates) expect(create).toEqual({ path: previews, method: 'POST', body: { tag: STUDIO_DATA_PREVIEW_TAG, versionId: 'ver_9', async: true } });
	});
});

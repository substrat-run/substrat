import { beforeEach, describe, expect, it, vi } from 'vitest';
import { BUILT_FOR_SCOPE_HEADER, scopeId, tenantId, verticalSlug } from '@substrat-run/contracts';
import { ControlPlaneError } from '@substrat-run/control-plane-api';
import { PLACE_OFFERS_CHARS_MAX, placeContext, scopeProjectSlug, scopeStudio, studioAgentName, type ScopeStudioDeps, type StudioPlace } from '../src/scope-studio.js';
import { resetStandingCache } from '../src/billing-standing.js';
import type { TenantPerson } from '../src/tenant-sign-in.js';

/**
 * D-94: the studio of a person who builds for one scope. What a mistake here would cost is such a
 * person reaching the team's own projects or the plane with the studio's credential, or their push
 * credential reaching the browser.
 */

const tenant = tenantId.parse('01JZ0000000000000000000T01');
const store = scopeId.parse('01JZ0000000000000000000S01');
const other = scopeId.parse('01JZ0000000000000000000S02');
const person: TenantPerson = { tenantId: tenant, scopeId: store, issuer: 'https://login.acme.test', sub: 'owner-1', email: 'owner@corner.test', emailVerified: true };
const place: StudioPlace = {
	tenant: { slug: 'acme', name: 'Acme' },
	app: 'acme/shop',
	offers: { '@acme/shop.hooks@1': { operations: { onOrder: { operation: 'shop/on-order', input: { type: 'object' }, output: { type: 'object' } } } } },
};
const PUSH = 'ssb1.push-credential';
const revision = 'a'.repeat(40);

let agentAnswers: Record<string, () => Response>;
let planeAnswer: (path: string) => Response;
const agent = vi.fn<ScopeStudioDeps['agent']>(async (r) => (agentAnswers[new URL(r.url).pathname] ?? (() => Response.json({ ok: true })))());
const plane = vi.fn<(credential: string | undefined, path: string, init?: RequestInit) => Promise<Response>>(async (_credential, path) => planeAnswer(path));
const install = vi.fn<ScopeStudioDeps['install']>();
const deps: ScopeStudioDeps = {
	agent,
	plane: (credential) => (path, init) => plane(credential, path, init),
	install,
	assets: async () => new Response('the app'),
};
const send = (route: string, body?: unknown, headers: Record<string, string> = {}): Promise<Response> => {
	const [method, path] = route.split(' ') as [string, string];
	return scopeStudio(deps, person, { place, pushToken: PUSH }, new Request(`https://studio.test${path}`, {
		method, headers: { 'content-type': 'application/json', ...headers }, ...(body === undefined ? {} : { body: JSON.stringify(body) }),
	}));
};

beforeEach(() => {
	resetStandingCache();
	agent.mockClear(); plane.mockClear(); install.mockReset();
	agentAnswers = {
		'/api/projects': () => Response.json({ current: 'p1', projects: [{ id: 'p0', slug: 'acme/other' }, { id: 'p1', slug: 'acme/orders' }] }),
		'/api/project-source': () => Response.json({ slug: 'acme/orders', revision: 'b'.repeat(40), baseRevision: revision, repository: { branch: 'main' } }),
	};
	planeAnswer = (path) => path.endsWith('/change-standing') ? Response.json({ standing: 'ok' }) : Response.json({ id: 'v1' }, { status: 201 });
});

describe('the studio of a person building for one scope (D-94)', () => {
	it('is a workspace of the scope’s own, apart from the tenant’s and from every other scope’s', () => {
		const names = [studioAgentName(tenant), studioAgentName(tenant, store), studioAgentName(tenant, other), studioAgentName(tenantId.parse('01JZ0000000000000000000T02'), store)];
		expect(names[0]).toBe(tenant);
		expect(new Set(names).size).toBe(4);
	});

	it('asks the scope’s agent as the person, whatever the browser names, and passes on neither its cookies nor a credential', async () => {
		await send('GET /api/snapshot', undefined, {
			'x-substrat-tenant': 'another', 'x-substrat-actor': 'another', [BUILT_FOR_SCOPE_HEADER]: other, 'x-service-token': 'guess', cookie: 'sb_studio_person=x',
		});
		const sent = agent.mock.calls[0]![0].headers;
		expect([sent.get('x-substrat-tenant'), sent.get('x-substrat-tenant-slug'), sent.get('x-substrat-actor'), sent.get(BUILT_FOR_SCOPE_HEADER)]).toEqual([tenant, 'acme', 'owner-1', store]);
		expect(sent.has('x-service-token') || sent.has('cookie')).toBe(false);
	});

	it('opens on the place, as the one place there is, and serves the app itself', async () => {
		expect(await (await send('GET /api/me')).json()).toEqual({
			email: 'owner@corner.test', staff: false, teams: [{ id: tenant, slug: 'acme', name: 'Acme' }], place: { scopeId: store, app: 'acme/shop' },
		});
		expect(await (await send('GET /acme')).text()).toBe('the app');
	});

	it.each([
		['POST /api/preview', 403], ['POST /api/preview/data', 403], ['POST /api/preview/sign-in', 403],
		['GET /api/usage', 404], ['GET /api/project-source', 404], ['GET /api/release/01JZ0000000000000000000B01', 404], ['DELETE /api/projects', 404],
	])('refuses %s, asking neither the agent nor the plane', async (route, status) => {
		expect((await send(route)).status).toBe(status);
		expect(agent).not.toHaveBeenCalled();
		expect(plane).not.toHaveBeenCalled();
	});

	it('pushes a release of the base with the person’s own credential, which no answer carries', async () => {
		const released = await send('POST /api/release', { version: '1.0.0' });
		expect(released.status).toBe(201);
		expect(await released.text()).not.toContain(PUSH);
		const pushes = plane.mock.calls.filter(([, path]) => path.includes('/deploy'));
		expect(pushes).toHaveLength(1);
		const [credential, path, init] = pushes[0]!;
		expect([credential, path]).toEqual([PUSH, '/verticals/acme%2Forders/deploy']);
		expect(JSON.parse(init!.body as string)).toEqual({ version: '1.0.0', revision, tenant });
		expect(new Headers(init!.headers).has('prefer')).toBe(false);

		// The credential ended on the way: no sign-out, which a 401 would say to the browser.
		planeAnswer = (p) => p.endsWith('/change-standing') ? Response.json({}) : new Response(null, { status: 401 });
		expect((await send('POST /api/release', { version: '1.0.1' })).status).toBe(503);
		agentAnswers['/api/project-source'] = () => Response.json({ slug: 'acme/orders', baseRevision: null });
		expect((await send('POST /api/release', { version: '1.0.1' })).status).toBe(409);
	});

	it('creates a project under a name of this scope’s own, and never from a repository of the team’s', async () => {
		await send('POST /api/projects', { name: 'Order board!', slug: 'acme/shop', repository: { kind: 'github', owner: 'acme', repo: 'private' } });
		expect(await agent.mock.calls[0]![0].json()).toEqual({ name: 'Order board!', slug: 'acme/order-board-00000s01' });
		await send('POST /api/projects', {});
		expect(await agent.mock.calls[1]![0].json()).toEqual({ name: 'Untitled' });
		for (const name of ['…', '-'.repeat(60), 'a'.repeat(200), `${'a'.repeat(29)} b`]) {
			const slug = scopeProjectSlug('acme', store, name);
			expect(verticalSlug.parse(slug)).toBe(slug);
			expect(scopeProjectSlug('acme', other, name)).not.toBe(slug);
		}
	});

	it('tells a turn the place the plane named, not one the browser sends, and starts none past a payment refusal', async () => {
		await send('POST /api/turn', { message: 'build it', place: { app: 'acme/other' } });
		expect(await agent.mock.calls[0]![0].json()).toEqual({ message: 'build it', place });
		resetStandingCache();
		agent.mockClear();
		planeAnswer = () => Response.json({ detail: 'add a card', reason: 'payment_required' }, { status: 403 });
		expect((await send('POST /api/turn', { message: 'build it' })).status).toBe(403);
		expect(agent).not.toHaveBeenCalled();
	});

	it('installs a version of the open project for the signed-in login, and relays the plane’s refusal', async () => {
		const review = { digest: 'a'.repeat(64), promote: { base: null, digest: 'b'.repeat(64) } };
		install.mockResolvedValueOnce({ outcome: 'installed', scopeId: other, versionId: 'v1', seated: 'reconciled', hostname: null, signsIn: false });
		const answered = await send('POST /api/studio/install', { versionId: 'v1', vertical: 'acme/shop', scopeId: other, sub: 'owner-2', review });
		expect(answered.status, await answered.clone().text()).toBe(200);
		expect(install).toHaveBeenCalledWith(tenant, {
			scopeId: store, issuer: person.issuer, sub: 'owner-1', verifiedEmail: 'owner@corner.test', vertical: 'acme/orders', versionId: 'v1', review,
		});
		install.mockRejectedValueOnce(new ControlPlaneError(403, 'the app does not let this person build'));
		expect((await send('POST /api/studio/install', { versionId: 'v1' })).status).toBe(403);
		expect((await send('POST /api/studio/install', { versionId: 'v1', review: { digest: 'x' } })).status).toBe(400);
		expect(install).toHaveBeenCalledTimes(2);
	});
});

describe('what a turn is told about the place (D-94)', () => {
	it('names the app whole and the contracts with their shapes, without the shapes past the bound, and says when there are none', () => {
		const told = placeContext(place);
		expect(told).toContain('`["acme/shop"]`');
		expect(told).toContain("peerClient('acme/shop')");
		expect(told).toContain('"operation": "shop/on-order"');
		const large = { type: 'object', description: 'x'.repeat(PLACE_OFFERS_CHARS_MAX) };
		const bounded = placeContext({ ...place, offers: { '@acme/shop.hooks@1': { operations: { onOrder: { operation: 'shop/on-order', input: large, output: large } } } } });
		expect(bounded.length).toBeLessThan(PLACE_OFFERS_CHARS_MAX);
		expect(bounded).toContain('onOrder');
		expect(placeContext({ ...place, offers: {} })).toContain('offers no contract a plugin may use');
	});
});

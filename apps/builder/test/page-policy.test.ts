import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { beforeEach, expect, it, vi } from 'vitest';
import { EDITOR_SOURCE, PAGE_POLICY } from '../src/page-policy.js';
import worker from '../src/worker.js';

vi.mock('cloudflare:workers', () => ({
	DurableObject: class {}, WorkerEntrypoint: class {}, RpcTarget: class {}, env: {},
}));
vi.mock('@cloudflare/sandbox', () => ({ Sandbox: class {}, getSandbox: vi.fn() }));
const who = vi.hoisted(() => ({ session: null as { id: string } | null, person: null as object | null, teams: [] as object[] }));
vi.mock('@substrat-run/oidc-rp', async (original) => ({
	...await original<typeof import('@substrat-run/oidc-rp')>(),
	verifySession: async () => who.session,
}));
vi.mock('../src/tenant-sign-in.js', async (original) => ({
	...await original<typeof import('../src/tenant-sign-in.js')>(),
	verifyTenantPerson: async () => who.person,
}));
vi.mock('../src/staff.js', () => ({ staffAccessOf: async () => ({ staff: false }), deniedDetail: () => 'not on a team' }));
vi.mock('../src/teams.js', () => ({ teamsFor: async () => who.teams }));

const TEAM = { id: 'team', slug: 'acme' };
const PLACE = { tenant: { slug: 'acme', name: 'Acme' }, app: 'todo', offers: {} };
const agent = vi.fn<(request: Request) => Promise<Response>>();
const assets = vi.fn<(request: Request) => Promise<Response>>();
const env = {
	STUDIO_TENANT_SIGN_IN: 'on',
	STUDIO_ACCESS: { allowed: async () => true },
	BUILDER_AGENT: { idFromName: () => 'id', get: () => ({ fetch: agent }) },
	ASSETS: { fetch: assets },
};
const send = (path: string, init: RequestInit = {}) => worker.fetch(new Request(`https://builder.example${path}`, init), env as never, {} as never);
const page = { headers: { accept: 'text/html' } };
const inTeam = { headers: { 'x-substrat-tenant': 'team' } };
/** An answer whose headers cannot be changed in place, as one from a binding is. */
const fetched = async () => {
	const answer = await fetch('data:text/html,studio');
	expect(() => answer.headers.set('x', 'y')).toThrow();
	return answer;
};

beforeEach(() => {
	Object.assign(who, { session: { id: 'login' }, person: null, teams: [TEAM] });
	agent.mockReset();
	assets.mockReset();
});

it.each<[string, number, () => Promise<Response>]>([
	['the redirect to sign in', 302, () => {
		who.session = null;
		return send('/acme', page);
	}],
	['a refusal of a call that is not signed in', 401, () => {
		who.session = null;
		return send('/api/me');
	}],
	['the failed sign-in page', 403, () => send('/api/auth/denied')],
	['the denied page', 403, () => {
		who.teams = [];
		return send('/', page);
	}],
	['a thrown error', 500, () => {
		vi.spyOn(console, 'error').mockImplementationOnce(() => undefined);
		agent.mockRejectedValue(new Error('reset'));
		return send('/api/session', inTeam);
	}],
	['an answer from the agent', 200, () => {
		agent.mockImplementation(fetched);
		return send('/api/session', inTeam);
	}],
	['an asset', 200, () => {
		assets.mockImplementation(fetched);
		return send('/', page);
	}],
	['an asset the browser already has', 304, () => {
		assets.mockResolvedValue(new Response(null, { status: 304, headers: { etag: '"a"' } }));
		return send('/', page);
	}],
	['the studio of a person building for one scope', 200, () => {
		Object.assign(who, { session: null, person: { tenantId: 'team', scopeId: 'scope', sub: 'p' } });
		agent.mockResolvedValue(Response.json({ allowed: true, place: PLACE, pushToken: 't' }));
		return send('/api/me');
	}],
])('%s carries the policy, its status kept', async (_what, status, ask) => {
	const answer = await ask();
	expect(answer.status).toBe(status);
	expect(answer.headers.get('content-security-policy')).toBe(PAGE_POLICY);
});

it('keeps a policy the answer already has, beside its own', async () => {
	assets.mockResolvedValue(new Response('x', { headers: { 'content-security-policy': "default-src 'none'" } }));
	expect((await send('/', page)).headers.get('content-security-policy')).toBe(`default-src 'none', ${PAGE_POLICY}`);
});

it('hands a streamed turn on piece by piece, its other headers and a cancel with it', async () => {
	let turn!: ReadableStreamDefaultController<Uint8Array>;
	const cancelled = vi.fn();
	agent.mockResolvedValue(new Response(new ReadableStream<Uint8Array>({ start: (c) => { turn = c; }, cancel: cancelled }), { headers: { 'content-type': 'application/x-ndjson' } }));
	const answer = await send('/api/turn', { method: 'POST', ...inTeam });
	expect(answer.headers.get('content-security-policy')).toBe(PAGE_POLICY);
	expect(answer.headers.get('content-type')).toBe('application/x-ndjson');
	const reader = answer.body!.getReader();
	// Each piece is read before the next is written, so an answer gathered whole would hang here.
	for (const piece of ['one\n', 'two\n']) {
		turn.enqueue(new TextEncoder().encode(piece));
		expect(new TextDecoder().decode((await reader.read()).value)).toBe(piece);
	}
	await reader.cancel();
	expect(cancelled).toHaveBeenCalled();
});

it('names the address the code tab’s editor is loaded from', () => {
	const web = createRequire(new URL('../web/package.json', import.meta.url));
	const loader = createRequire(web.resolve('@monaco-editor/react')).resolve('@monaco-editor/loader');
	expect(readFileSync(join(dirname(loader), 'config/index.js'), 'utf8')).toContain(`'${EDITOR_SOURCE.slice(0, -1)}'`);
});

it('neither the preview frame nor a popup it opens may move the studio’s window', () => {
	const frame = readFileSync(fileURLToPath(new URL('../web/src/PreviewFrame.tsx', import.meta.url)), 'utf8');
	const tokens = /PREVIEW_SANDBOX = '([^']*)'/.exec(frame)![1]!.split(' ');
	expect(tokens.filter((t) => t.startsWith('allow-top-navigation') || t === 'allow-popups-to-escape-sandbox')).toEqual([]);
	expect(frame).toContain('sandbox={PREVIEW_SANDBOX}');
});

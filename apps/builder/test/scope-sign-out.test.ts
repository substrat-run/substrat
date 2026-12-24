import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { FLOW_COOKIE, SIGNED_OUT_COOKIE } from '@substrat-run/oidc-rp';
import worker from '../src/worker.js';

/** The worker as a test addresses it: a path, the request's init and the env. */
const app = {
	request: (path: string, init: RequestInit, env: unknown) =>
		worker.fetch(new Request(new URL(path, 'http://localhost'), init), env as never),
};
import { TENANT_FLOW_COOKIE } from '../src/tenant-sign-in.js';

vi.mock('cloudflare:workers', () => ({
	DurableObject: class {}, WorkerEntrypoint: class {}, RpcTarget: class {}, env: {},
}));
vi.mock('@cloudflare/sandbox', () => ({ Sandbox: class {}, getSandbox: vi.fn() }));

/** D-94: a sign-in for a scope right after a sign-out asks which account, as the platform's own does. */

const ISSUER = 'https://login.manager.test';
const LOGIN = '/api/auth/tenant/01JZ0000000000000000000T01/scope/01JZ0000000000000000000S01/login';
const env = {
	STUDIO_TENANT_SIGN_IN: 'on',
	SESSION_SECRET: 'test-session-secret-0123456789abcdef',
	OIDC_ISSUER: 'https://auth.test', OIDC_CLIENT_ID: 'studio', OIDC_CLIENT_SECRET: 's',
	BUILDER_AGENT: {
		idFromName: vi.fn(),
		get: () => ({ fetch: async () => Response.json({ issuer: ISSUER, clientId: 'studio', clientSecret: 's' }) }),
	},
};
const visit = (path: string, cookie: string) => app.request(path, { headers: { cookie } }, env);
/** The cookies a response sets, by name; a cleared one is the empty string. */
const cookiesOf = (res: Response) =>
	Object.fromEntries(res.headers.getSetCookie().map((line) => [line.slice(0, line.indexOf('=')), line.slice(line.indexOf('=') + 1).split(';')[0]!]));
const promptOf = (res: Response) => new URL(res.headers.get('location')!).searchParams.get('prompt');

beforeEach(() => {
	vi.stubGlobal('fetch', async () => Response.json({
		issuer: ISSUER, authorization_endpoint: `${ISSUER}/authorize`, token_endpoint: `${ISSUER}/token`, jwks_uri: `${ISSUER}/jwks`,
	}));
	vi.spyOn(console, 'error').mockImplementation(() => undefined);
});
afterEach(() => {
	vi.unstubAllGlobals();
	vi.restoreAllMocks();
});

it('asks which account after a sign-out, and not at a first sign-in', async () => {
	const out = cookiesOf(await visit('/api/auth/logout', ''));
	expect(out[SIGNED_OUT_COOKIE]).toBe('1');
	expect(promptOf(await visit(LOGIN, `${SIGNED_OUT_COOKIE}=${out[SIGNED_OUT_COOKIE]}`))).toBe('select_account');
	expect(promptOf(await visit(LOGIN, ''))).toBeNull();
});

it.each([
	['clears the marker when the round ends any other way', 'invalid_request', ''],
	['keeps the marker when the person backed out', 'access_denied', undefined],
])('%s', async (_name, error, after) => {
	const login = await visit(LOGIN, `${SIGNED_OUT_COOKIE}=1`);
	const set = cookiesOf(login);
	const state = new URL(login.headers.get('location')!).searchParams.get('state');
	const back = await visit(
		`/api/auth/callback?error=${error}&state=${state}`,
		`${SIGNED_OUT_COOKIE}=1; ${FLOW_COOKIE}=${set[FLOW_COOKIE]}; ${TENANT_FLOW_COOKIE}=${set[TENANT_FLOW_COOKIE]}`,
	);
	// The scope's own callback took the round, not the platform's behind it.
	expect(cookiesOf(back)[TENANT_FLOW_COOKIE]).toBe('');
	expect(cookiesOf(back)[SIGNED_OUT_COOKIE]).toBe(after);
});

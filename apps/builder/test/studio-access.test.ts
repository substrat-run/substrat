import { afterEach, expect, it, vi } from 'vitest';
import type { SandboxLike } from '@substrat-run/builder-workspace/edge';
import { saveRepository } from '../src/repositories.js';
import { turnSandbox, watchTurnAccess, watchTurnStream } from '../src/studio-access.js';
import worker from '../src/worker.js';

/** The worker as a test addresses it: a path, the request's init and the env. */
const app = {
	request: (path: string, init: RequestInit, env: unknown) =>
		worker.fetch(new Request(new URL(path, 'http://localhost'), init), env as never),
};

vi.mock('cloudflare:workers', () => ({
	DurableObject: class {}, WorkerEntrypoint: class {}, RpcTarget: class {}, env: {},
}));
vi.mock('@cloudflare/sandbox', () => ({ Sandbox: class {}, getSandbox: vi.fn() }));
vi.mock('@substrat-run/oidc-rp', async (original) => ({
	...await original<typeof import('@substrat-run/oidc-rp')>(),
	mountOidcRoutes: () => undefined,
	verifySession: async () => ({ id: 'login' }),
}));
const staff = vi.hoisted(() => ({ value: false }));
vi.mock('../src/staff.js', () => ({ staffAccessOf: async () => ({ staff: staff.value }) }));
vi.mock('../src/teams.js', () => ({ teamsFor: async () => [{ id: 'team', slug: 'acme' }, { id: 'other', slug: 'other' }] }));

const allowed = vi.fn(async (_team: string, _subject: string) => false);
const dispatch = vi.fn(async (request: Request) => new Response(request.headers.get('x-substrat-studio-staff')));
const env = {
	STUDIO_ACCESS: { allowed },
	BUILDER_AGENT: { idFromName: vi.fn(), get: () => ({ fetch: dispatch }) },
};
const send = (method: string, path: string) => app.request('/api/' + path, {
	method, headers: { 'x-substrat-tenant': 'team', 'x-substrat-actor': 'someone-else', 'x-substrat-studio-staff': '1' },
}, env);
afterEach(() => {
	staff.value = false;
	allowed.mockReset();
	dispatch.mockClear();
	vi.useRealTimers();
});

it.each([
	'GET me', 'GET session', 'GET project-source', 'GET record', 'GET history', 'GET snapshot',
	'GET projects', 'POST projects', 'POST projects/select', 'POST projects/remove', 'PUT project',
	'GET files', 'GET file', 'PUT file', 'GET chats', 'POST chats', 'POST chats/select',
	'POST chats/remove', 'POST chats/merge', 'POST turn', 'POST abort', 'POST gates',
	'GET preview', 'POST preview', 'GET preview/personas', 'POST preview/sign-in', 'GET preview/data',
	'POST preview/data', 'POST preview/data/follow/run', 'POST preview/follow/run', 'POST release', 'GET verticals', 'GET providers', 'GET models', 'POST model',
])('refuses a viewer before dispatch on %s', async (route) => {
	const [method, path] = route.split(' ');
	const response = await send(method!, path!);
	expect(response.status).toBe(403);
	expect(await response.text()).toContain('manage apps');
	expect(allowed).toHaveBeenCalledWith('team', 'login');
	expect(dispatch).not.toHaveBeenCalled();
});

it('checks again on the same session and fails closed on a lost binding', async () => {
	allowed.mockResolvedValueOnce(true).mockResolvedValueOnce(false).mockRejectedValueOnce(new Error('offline'));
	expect(await (await send('POST', 'projects/select')).text()).toBe('0');
	expect((await send('GET', 'files')).status).toBe(403);
	expect((await send('GET', 'chats')).status).toBe(403);
	expect(dispatch).toHaveBeenCalledTimes(1);
});

it('retains the existing staff path for a team membership', async () => {
	staff.value = true;
	expect(await (await send('GET', 'files')).text()).toBe('1');
	expect(allowed).not.toHaveBeenCalled();
});

it('stops a running turn when permission disappears and releases the timer', async () => {
	vi.useFakeTimers();
	allowed.mockResolvedValueOnce(true).mockResolvedValueOnce(false);
	const revoke = vi.fn();
	watchTurnAccess(env, 'team', 'login', revoke);
	await vi.advanceTimersByTimeAsync(30000);
	expect(revoke).not.toHaveBeenCalled();
	await vi.advanceTimersByTimeAsync(30000);
	expect(revoke).toHaveBeenCalledTimes(1);
	expect(vi.getTimerCount()).toBe(0);
});

it('shows only teams where this login can manage apps', async () => {
	allowed.mockImplementation(async (team: string) => team === 'other');
	expect(await (await send('GET', 'me')).json()).toMatchObject({ teams: [{ id: 'other', slug: 'other' }] });
	expect((await send('GET', 'session')).status).toBe(403);
});

it('does not revoke a finished turn when a slow check comes back', async () => {
	vi.useFakeTimers();
	let finish!: (ok: boolean) => void;
	allowed.mockImplementation(() => new Promise<boolean>((resolve) => { finish = resolve; }));
	const revoke = vi.fn();
	const stop = watchTurnAccess(env, 'team', 'login', revoke);
	await vi.advanceTimersByTimeAsync(30000);
	stop();
	finish(false);
	await vi.advanceTimersByTimeAsync(30000);
	expect(revoke).not.toHaveBeenCalled();
});

it('renders an explanation to a viewer and refuses an upgrade before dispatch', async () => {
	const page = await app.request('/', { headers: { accept: 'text/html' } }, env);
	expect(page.status).toBe(403);
	expect(await page.text()).toContain('Ask a team administrator');
	const socket = await app.request('/api/turn', { headers: { upgrade: 'websocket', 'x-substrat-tenant': 'team' } }, env);
	expect(socket.status).toBe(403);
	expect(dispatch).not.toHaveBeenCalled();
});

it('passes an authorized login through selection, source, chats and turns without the staff flag', async () => {
	allowed.mockResolvedValue(true);
	for (const [method, path] of [['POST', 'projects/select'], ['GET', 'files'], ['GET', 'chats'], ['POST', 'turn']] as const) {
		expect(await (await send(method, path)).text()).toBe('0');
	}
});

it('resets the outage counter on recovery and stops on the third consecutive failure', async () => {
	vi.useFakeTimers();
	const offline = new Error('offline');
	allowed.mockRejectedValue(offline).mockRejectedValueOnce(offline).mockRejectedValueOnce(offline).mockResolvedValueOnce(true);
	const revoke = vi.fn();
	watchTurnAccess(env, 'team', 'login', revoke, 100);
	await vi.advanceTimersByTimeAsync(500);
	expect(revoke).not.toHaveBeenCalled();
	await vi.advanceTimersByTimeAsync(100);
	expect(revoke).toHaveBeenCalledTimes(1);
	expect(vi.getTimerCount()).toBe(0);
});

it('refuses a new request on timeout', async () => {
	vi.useFakeTimers();
	allowed.mockImplementation(() => new Promise<boolean>(() => {}));
	const pending = send('GET', 'files');
	await vi.advanceTimersByTimeAsync(5000);
	expect((await pending).status).toBe(403);
	expect(dispatch).not.toHaveBeenCalled();
});

it('aborts the running turn and closes the stream on the first definite denial', async () => {
	vi.useFakeTimers();
	const running = new AbortController();
	const stream = new TransformStream<Uint8Array>();
	const reader = stream.readable.getReader();
	const closed = expect(reader.read()).rejects.toThrow('manage apps');
	watchTurnStream(env, 'team', 'login', running, stream.writable.getWriter(), new AbortController());
	await vi.advanceTimersByTimeAsync(29_999);
	expect(allowed).not.toHaveBeenCalled();
	await vi.advanceTimersByTimeAsync(1);
	expect(running.signal.aborted).toBe(true);
	await closed;
	expect(vi.getTimerCount()).toBe(0);
});

const access = { remote: 'https://example.test/repo', authorization: 'fixture' };
const success = { stdout: 'tip', stderr: '', exitCode: 0 };

it('cannot commit or push when a gate completes after access was revoked', async () => {
	vi.useFakeTimers();
	let finish!: () => void;
	const exec = vi.fn(async (cmd: string) => {
		if (cmd === 'gate') await new Promise<void>((resolve) => { finish = resolve; });
		return success;
	});
	const sb = { exec, writeFile: vi.fn() } as unknown as SandboxLike;
	const revoked = new AbortController();
	const running = new AbortController();
	const writer = new TransformStream<Uint8Array>().writable.getWriter();
	watchTurnStream(env, 'team', 'login', running, writer, revoked);
	const guarded = turnSandbox(sb, revoked.signal);
	const pending = guarded.exec('gate');
	await vi.advanceTimersByTimeAsync(30_000);
	finish();
	await expect(pending).rejects.toThrow('manage apps');
	await expect(guarded.exec('git commit')).rejects.toThrow('manage apps');
	await expect(saveRepository(sb, access, '/repo', 'chat', revoked.signal)).rejects.toThrow('manage apps');
	expect(exec.mock.calls).toEqual([['gate']]);
});

it('cleans up without pushing if access is lost while preparing the push', async () => {
	const revoked = new AbortController();
	const exec = vi.fn(async (_cmd: string) => success);
	const sb = { exec, writeFile: async () => revoked.abort() } as unknown as SandboxLike;
	await expect(saveRepository(sb, access, '/repo', 'chat', revoked.signal)).rejects.toThrow();
	expect(exec.mock.calls.map(([cmd]) => cmd)).toEqual(['git rev-parse HEAD', expect.stringMatching(/^rm -f /)]);
});

it('stops scaffold writes and installation after revocation during setup', async () => {
	const revoked = new AbortController();
	const writeFile = vi.fn(async () => revoked.abort());
	const exec = vi.fn();
	const setup = turnSandbox({ writeFile, exec } as unknown as SandboxLike, revoked.signal);
	await expect(setup.writeFile('first', 'saved')).rejects.toThrow();
	await expect(setup.writeFile('second', 'later')).rejects.toThrow();
	await expect(setup.exec('pnpm install')).rejects.toThrow();
	expect(writeFile).toHaveBeenCalledTimes(1);
	expect(exec).not.toHaveBeenCalled();
});

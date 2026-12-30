/** Whether a project was worked on in the builder, as the agent records it and tells the control plane. */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { BuilderAgent } from '../src/agent.js';

vi.mock('cloudflare:workers', () => ({
	DurableObject: class { constructor(readonly ctx: unknown, readonly env: unknown) {} },
	RpcTarget: class {}, WorkerEntrypoint: class {}, env: {},
}));
const sandbox = vi.hoisted(() => ({ exec: async (): Promise<never> => { throw new Error('no container in this test'); } }));
vi.mock('@cloudflare/sandbox', () => ({ getSandbox: () => sandbox, Sandbox: class {} }));
vi.mock('../src/providers-worker.js', () => ({ resolveModelHosted: () => ({}) }));
vi.mock('../src/record.js', () => ({ TurnRecord: { open: async () => null } }));

const TENANT = '01J0000000000000000000000T';
const HOSTED = { kind: 'artifacts', name: 'project-p1', remote: 'https://x.artifacts.cloudflare.net/r', branch: 'main' };
const chat = { id: 'C1', title: 'Add a form', titleSource: 'auto', branch: 'builder/c1', createdAt: 'T0', updatedAt: 'T0' };

describe('whether a project was made in the builder', () => {
	let kept: Map<string, unknown>;
	let builder: BuilderAgent;
	const project = () => (kept.get('source-registry') as { projects: Record<string, unknown>[] }).projects[0]!;
	const store = (over: object = {}) => kept.set('source-registry', {
		currentId: 'P1',
		projects: [{ id: 'P1', name: 'Todo', nameSource: 'user', slug: 'acme/todo', repository: HOSTED, directory: '.', dir: 'projects/P1', createdAt: 'T0', updatedAt: 'T0', chats: [chat], currentChatId: 'C1', ...over }],
	});
	const send = async (method: string, path: string, body?: object) => {
		const response = await builder.fetch(new Request(`https://builder${path}`, {
			method, headers: { 'x-substrat-tenant': TENANT, 'x-substrat-actor': 'person-1', 'content-type': 'application/json' },
			...(body ? { body: JSON.stringify(body) } : {}),
		}));
		return response.text();
	};
	const status = async () => (JSON.parse(await send('GET', '/internal/project-repository?slug=acme%2Ftodo')) as { status: object }).status;

	beforeEach(() => {
		vi.spyOn(console, 'error').mockImplementation(() => {});
		kept = new Map();
		const storage = {
			get: async (key: string) => structuredClone(kept.get(key)),
			put: async (key: string, value: unknown) => void kept.set(key, structuredClone(value)),
			delete: async (keys: string | string[]) => [keys].flat().filter((k) => kept.delete(k)).length,
			list: async () => new Map(), getAlarm: async () => null, setAlarm: async () => undefined,
		};
		builder = new BuilderAgent({ storage, waitUntil: () => {} } as never, { Sandbox: {}, STUDIO_ACCESS: { allowed: async () => true } } as never);
		store();
	});

	it('is no for one a push made, and yes for one from before the mark that had a turn', async () => {
		expect(await status()).toEqual({ state: 'artifacts', projectId: 'P1', branch: 'main', madeInBuilder: false });
		kept.set('state:C1', { history: [], turnNo: 1 });
		expect(await status()).toMatchObject({ madeInBuilder: true });
		// One from before chats keeps its turns under its own id.
		kept.delete('state:C1');
		store({ chats: undefined, currentChatId: undefined });
		kept.set('state:P1', { history: [], turnNo: 2 });
		expect(await status()).toMatchObject({ madeInBuilder: true });
		// Reading it wrote nothing into the project.
		expect(project()).not.toHaveProperty('madeHere');
	});

	it('is not asked of a project that builds from the team’s own repository', async () => {
		store({ madeHere: true, repository: { kind: 'github', owner: 'acme', repo: 'todo', branch: 'main', directory: '.' } });
		expect(await status()).not.toHaveProperty('madeInBuilder');
	});

	it.each([
		['a turn', 'POST', '/api/turn', { message: 'add a list' }],
		['a file saved in the editor', 'PUT', '/api/file', { path: 'projects/P1/src/module.ts', content: 'x' }],
	])('is yes from %s on, and stays so once its chat is gone', async (_what, method, path, body) => {
		await send(method, path, body).catch(() => '');
		expect(await status()).toMatchObject({ madeInBuilder: true });
		await kept.delete('state:C1');
		expect(await status()).toMatchObject({ madeInBuilder: true });
	});

	it('is not taken back by a build that read the project before', async () => {
		const read = structuredClone(project());
		await send('PUT', '/api/file', { path: 'projects/P1/src/module.ts', content: 'x' }).catch(() => '');
		// The rename writes the whole entry, as every other step does; the older copy is put in its place first.
		const get = (builder as unknown as { ctx: { storage: { get: (key: string) => Promise<unknown> } } }).ctx.storage;
		const real = get.get;
		let stale = true;
		get.get = async (key) => (key === 'source-registry' && stale ? ((stale = false), { currentId: 'P1', projects: [read] }) : real(key));
		await send('PUT', '/api/project', { name: 'Lists' });
		expect(project()).toMatchObject({ name: 'Lists', madeHere: true });
	});
});

/** Whether a project was worked on in the builder, as the agent records it and tells the control plane. */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { BuilderAgent } from '../src/agent.js';

vi.mock('cloudflare:workers', () => ({
	DurableObject: class { constructor(readonly ctx: unknown, readonly env: unknown) {} },
	RpcTarget: class {}, WorkerEntrypoint: class {}, env: {},
}));
const sandbox = vi.hoisted(() => ({ exec: async (): Promise<never> => { throw new Error('no container in this test'); }, destroy: async () => undefined }));
vi.mock('@cloudflare/sandbox', () => ({ getSandbox: () => sandbox, Sandbox: class {} }));
vi.mock('../src/providers-worker.js', () => ({ resolveModelHosted: () => ({}) }));
vi.mock('../src/record-retention.js', async (original) => ({ ...await original<object>(), markProjectRemoved: async () => undefined }));
vi.mock('../src/record.js', () => ({ TurnRecord: { open: async () => null } }));

const TENANT = '01J0000000000000000000000T';
const HOSTED = { kind: 'artifacts', name: 'project-p1', remote: 'https://x.artifacts.cloudflare.net/r', branch: 'main' };
const chat = { id: 'C1', title: 'Add a form', titleSource: 'auto', branch: 'builder/c1', createdAt: 'T0', updatedAt: 'T0' };

describe('whether a project was made in the builder', () => {
	let kept: Map<string, unknown>;
	let builder: BuilderAgent;
	let failDelete: boolean;
	const deleteRepository = vi.fn(async () => true);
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
	const status = async (asked = '&made=1') => (JSON.parse(await send('GET', `/internal/project-repository?slug=acme%2Ftodo${asked}`)) as { status: object }).status;

	beforeEach(() => {
		vi.spyOn(console, 'error').mockImplementation(() => {});
		kept = new Map();
		failDelete = false;
		const storage = {
			get: async (key: string | string[]) => (Array.isArray(key) ? new Map(key.filter((k) => kept.has(k)).map((k) => [k, structuredClone(kept.get(k))])) : structuredClone(kept.get(key))),
			put: async (key: string, value: unknown) => void kept.set(key, structuredClone(value)),
			delete: async (keys: string | string[]) => { if (failDelete) throw new Error('storage'); return [keys].flat().filter((k) => kept.delete(k)).length; },
			list: async () => new Map(), getAlarm: async () => null, setAlarm: async () => undefined,
		};
		builder = new BuilderAgent({ id: 'agent-1', storage, waitUntil: () => {} } as never, { Sandbox: {}, STUDIO_ACCESS: { allowed: async () => true }, ARTIFACTS: { delete: deleteRepository, create: async (name: string) => ({ name, remote: HOSTED.remote }) } } as never);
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

	it('is answered, and its chats are read, only when asked for', async () => {
		kept.set('state:C1', { history: [], turnNo: 7 });
		const read = vi.spyOn((builder as unknown as { ctx: { storage: { get(key: string): Promise<unknown> } } }).ctx.storage, 'get');
		expect(await status('')).toEqual({ state: 'artifacts', projectId: 'P1', branch: 'main' });
		expect(read.mock.calls.map(([key]) => key)).not.toContain('state:C1');
	});

	it('stays yes once the only chat with turns is removed, kept in the write that removes it', async () => {
		kept.set('state:C1', { history: [], turnNo: 7 });
		await send('POST', '/api/chats');
		const { currentChatId } = project() as { currentChatId: string };
		// Its state outlives a removal that stops half way, and the project says it either way.
		failDelete = true;
		await send('POST', '/api/chats/remove', { id: 'C1' }).catch(() => '');
		expect(project()).toMatchObject({ madeHere: true, chats: [{ id: currentChatId }] });
		kept.delete('state:C1');
		expect(await status()).toMatchObject({ madeInBuilder: true });
	});

	it('says nothing of a project whose removed chat had no turn', async () => {
		await send('POST', '/api/chats');
		await send('POST', '/api/chats/remove', { id: 'C1' });
		expect(project()).not.toHaveProperty('madeHere');
		expect(await status()).toMatchObject({ madeInBuilder: false });
	});

	it('stays yes for the app once the project is removed, whatever project it gets next', async () => {
		kept.set('state:C1', { history: [], turnNo: 7 });
		await send('POST', '/api/projects/remove', { id: 'P1' });
		expect(await status()).toEqual({ state: 'none', madeInBuilder: true });
		await send('POST', '/api/projects', { name: 'Todo', slug: 'acme/todo' });
		expect(await status()).toMatchObject({ state: 'artifacts', madeInBuilder: true });
		expect(project()).not.toHaveProperty('madeHere');
		// Another app's removal keeps it, and says nothing of that app.
		await send('POST', '/api/projects', { name: 'Notes', slug: 'acme/notes' });
		const notes = (kept.get('source-registry') as { projects: { id: string; slug: string }[] }).projects.find((p) => p.slug === 'acme/notes')!;
		await send('POST', '/api/projects/remove', { id: notes.id });
		expect(kept.get('source-registry')).toMatchObject({ removedMadeHere: ['acme/todo'] });
	});

	it('is remembered by a removal that is repeated after it stopped with the chats gone', async () => {
		kept.set('state:C1', { history: [], turnNo: 7 });
		failDelete = true;
		await send('POST', '/api/projects/remove', { id: 'P1' }).catch(() => '');
		failDelete = false;
		kept.delete('state:C1');
		await send('POST', '/api/projects/remove', { id: 'P1' });
		expect(await status()).toEqual({ state: 'none', madeInBuilder: true });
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

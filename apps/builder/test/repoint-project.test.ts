/** The owner's move of a hosted project to the team's GitHub repository (#2953), through the agent. */
import type { RepositoryAssociationRequest } from '@substrat-run/contracts';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { BuilderAgent } from '../src/agent.js';
import { deleteProject } from '../src/scope-workspace.js';

vi.mock('cloudflare:workers', () => ({
	DurableObject: class { constructor(readonly ctx: unknown, readonly env: unknown) {} },
	RpcTarget: class {}, WorkerEntrypoint: class {}, env: {},
}));
const container = vi.hoisted(() => ({ destroy: async (): Promise<void> => undefined }));
vi.mock('@cloudflare/sandbox', () => ({ getSandbox: () => ({ destroy: () => container.destroy() }), Sandbox: class {} }));

const HOSTED = { kind: 'artifacts', name: 'project-p1', remote: 'https://x.artifacts.cloudflare.net/r', branch: 'main' };
const wanted = { owner: 'acme', repo: 'helpdesk', branch: 'release', directory: 'apps/desk' };
const merged = { id: 'C1', title: 'Add a form', titleSource: 'auto', branch: 'builder/c1', createdAt: 'T0', updatedAt: 'T0', revision: 'b', startRevision: 'a', mergedRevision: 'b' };

describe('moving a hosted project to GitHub', () => {
	let kept: Map<string, unknown>;
	let destroyed: unknown[];
	let access: () => Response;
	let builder: BuilderAgent;
	const project = () => (kept.get('source-registry') as { projects: Record<string, unknown>[] }).projects[0]!;
	const store = (over: object = {}) => kept.set('source-registry', {
		currentId: 'P1',
		projects: [{ id: 'P1', name: 'Helpdesk', nameSource: 'user', slug: 'acme/helpdesk', repository: HOSTED, directory: '.', dir: 'projects/P1', revision: 'b', createdAt: 'T0', updatedAt: 'T0', chats: [merged], currentChatId: 'C1', ...over }],
	});
	const ask = async (over: Partial<RepositoryAssociationRequest> = {}) => {
		const response = await builder.fetch(new Request('https://builder/internal/project-repository', {
			method: 'PUT', headers: { 'x-substrat-tenant': '01J0000000000000000000000T', 'content-type': 'application/json' },
			body: JSON.stringify({ slug: 'acme/helpdesk', association: { ...wanted, replaces: 'P1', ...over } }),
		}));
		return { status: response.status, body: await response.json() as { outcome?: string; reason?: string; detail?: string } };
	};

	beforeEach(() => {
		kept = new Map();
		destroyed = [];
		// What the project is at the moment its sandbox goes: still hosted the first time.
		container.destroy = async () => void destroyed.push((project().repository as { kind: string }).kind);
		access = () => Response.json({ remote: 'https://github.com/acme/helpdesk.git', token: 't' });
		const storage = {
			get: async (key: string) => kept.get(key),
			put: async (key: string, value: unknown) => void kept.set(key, value),
			delete: async (keys: string | string[]) => [keys].flat().filter((k) => kept.delete(k)).length,
			list: async () => new Map(), getAlarm: async () => null, setAlarm: async () => undefined,
		};
		builder = new BuilderAgent({ storage } as never, { Sandbox: {}, CONTROL_PLANE_SVC: { fetch: async () => access() } } as never);
		store();
	});

	it('builds from GitHub afterwards, keeps the conversations, and remembers the hosted repository', async () => {
		kept.set('snapshot:C1', JSON.stringify({ work: false, files: {} }));
		kept.set('state:C1', { history: ['hello'], turnNo: 1 });
		expect(await ask()).toMatchObject({ status: 200, body: { outcome: 'repointed', status: { state: 'github', projectId: 'P1', ...wanted } } });
		expect(project()).toMatchObject({
			repository: { kind: 'github', ...wanted }, directory: 'apps/desk', dir: 'projects/P1/apps/desk',
			hostedBefore: { name: 'project-p1', branch: 'main' },
		});
		// None of the hosted repository's commits is on GitHub, so nothing may still name one.
		expect(project()).not.toHaveProperty('revision');
		expect((project().chats as object[])[0]).toEqual({ id: 'C1', title: 'Add a form', titleSource: 'auto', branch: 'builder/c1', createdAt: 'T0', updatedAt: 'T0' });
		expect(kept.has('snapshot:C1')).toBe(false);
		expect(kept.get('state:C1')).toEqual({ history: ['hello'], turnNo: 1 });
		expect(destroyed).toEqual(['artifacts', 'github']);
		expect(await ask()).toMatchObject({ body: { outcome: 'unchanged' } });
	});

	it('tells the retention purge whether it still lists a project its removal marked (#4379)', async () => {
		const listed = async (id: string) => (await (await builder.fetch(new Request(`https://builder/internal/project-listed?id=${id}`, {
			headers: { 'x-substrat-tenant': '01J0000000000000000000000T' },
		}))).json()) as { listed: boolean };
		expect(await listed('P1')).toEqual({ listed: true });
		expect(await listed('P9')).toEqual({ listed: false });
	});

	it.each<[string, () => unknown, Partial<RepositoryAssociationRequest>, number, RegExp]>([
		['without the owner naming the project', () => undefined, { replaces: undefined }, 200, /hosted repository/],
		['for a project made after the one they saw', () => undefined, { replaces: 'P0' }, 200, /changed meanwhile/],
		['with a chat not merged', () => store({ chats: [{ ...merged, mergedRevision: 'a' }] }), {}, 200, /“Add a form”\. Merge or remove that chat/],
		['with a chat whose work is not committed', () => kept.set('snapshot:C1', JSON.stringify({ work: true, files: { 'a.ts': 'x' } })), {}, 200, /Add a form/],
		['with uncommitted work from before a project had chats', () => { store({ chats: undefined }); kept.set('snapshot:P1', JSON.stringify({ work: true, files: {} })); }, {}, 200, /First chat/],
		['for a repository the team’s connection cannot read', () => { access = () => new Response(null, { status: 404 }); }, {}, 409, /access refused \(404\)/],
		['while the sandbox with the hosted checkout will not stop', () => { container.destroy = async () => { throw new Error('down'); }; }, {}, 502, /nothing was changed/],
	])('changes nothing %s', async (_, arrange, over, status, why) => {
		arrange();
		const before = structuredClone([...kept]);
		const answer = await ask(over);
		expect(answer.status).toBe(status);
		expect(answer.body.reason ?? answer.body.detail).toMatch(why);
		if (status === 200) expect(answer.body.outcome).toBe('refused');
		expect([...kept]).toEqual(before);
		expect(destroyed).toEqual([]);
	});

	it('holds the studio while it moves, so a second one is told to wait', async () => {
		let stop!: () => void;
		container.destroy = () => new Promise((resolve) => { stop = resolve; });
		const first = ask();
		await vi.waitFor(() => expect(stop).toBeDefined());
		expect((await ask()).status).toBe(409);
		container.destroy = async () => undefined;
		stop();
		expect((await first).body.outcome).toBe('repointed');
	});

	it('is not undone by a save of the project as it was read before', async () => {
		const request = (path: string, body: object) => builder.fetch(new Request(`https://builder${path}`, {
			method: 'PUT', headers: { 'x-substrat-tenant': '01J0000000000000000000000T', 'content-type': 'application/json' }, body: JSON.stringify(body),
		}));
		// A project from before chats is written back by the first read of it, from the copy that read holds.
		store({ chats: undefined });
		const registry = structuredClone(kept.get('source-registry'));
		const storage = (builder as unknown as { ctx: { storage: { get: (key: string) => Promise<unknown> } } }).ctx.storage;
		const get = storage.get;
		expect((await ask()).body.outcome).toBe('repointed');
		let stale = true;
		storage.get = async (key) => {
			if (key !== 'source-registry' || !stale) return get(key);
			stale = false;
			return registry;
		};
		await request('/api/project', { name: 'Renamed' });
		expect(project()).toMatchObject({ repository: { kind: 'github' } });
	});
});

it('deleting a moved project deletes the hosted repository it came from, never the GitHub one', async () => {
	const deleted: string[] = [];
	await deleteProject(
		{ id: 'P1', repository: { kind: 'github', ...wanted }, hostedBefore: { name: 'project-p1' } },
		{
			repositories: { delete: async (name) => deleted.push(name) },
			destroySandbox: async () => undefined,
			markRemoved: async () => undefined,
			forget: async () => undefined,
		},
	);
	expect(deleted).toEqual(['project-p1', 'snapshots-p1']);
});

/** One sender's words in a team agent's chats (#4379): the door the worker's erasure pass calls. */
import { beforeEach, expect, it, vi } from 'vitest';
import { BuilderAgent } from '../src/agent.js';
import { ERASED_MESSAGE } from '../src/history-erasure.js';

vi.mock('cloudflare:workers', () => ({
	DurableObject: class { constructor(readonly ctx: unknown, readonly env: unknown) {} },
	RpcTarget: class {}, WorkerEntrypoint: class {}, env: {},
}));
vi.mock('@cloudflare/sandbox', () => ({ getSandbox: () => ({}), Sandbox: class {} }));

const ANNA = '01JZANNA000000000000000001';
const BEN = '01JZBEN0000000000000000001';
const chat = (id: string, title: string, titleSource: 'auto' | 'user', titleSender?: string) => ({
	id, title, titleSource, ...(titleSender ? { titleSender } : {}), branch: `builder/${id.toLowerCase()}`, createdAt: 'T0', updatedAt: 'T0',
});

let kept: Map<string, unknown>;
let builder: BuilderAgent;
const ask = async (body: object) => {
	const res = await builder.fetch(new Request('https://agent/internal/sender-erasure', {
		method: 'POST', headers: { 'x-substrat-tenant': '01J0000000000000000000000T', 'content-type': 'application/json' }, body: JSON.stringify(body),
	}));
	return { status: res.status, body: await res.json() as Record<string, unknown> };
};
const registry = () => kept.get('source-registry') as { projects: { chats: { id: string; title: string; titleSender?: string }[] }[] };

beforeEach(() => {
	kept = new Map();
	const storage = {
		get: async (key: string) => kept.get(key),
		put: async (key: string, value: unknown) => void kept.set(key, value),
		delete: async (keys: string | string[]) => [keys].flat().filter((k) => kept.delete(k)).length,
		list: async () => new Map(), getAlarm: async () => null, setAlarm: async () => undefined,
	};
	builder = new BuilderAgent({ storage, id: { toString: () => 'agent' } } as never, { Sandbox: {} } as never);
	kept.set('source-registry', {
		currentId: 'P1',
		projects: [
			{
				id: 'P1', name: 'Helpdesk', nameSource: 'user', slug: 'acme/helpdesk', repository: { kind: 'artifacts', name: 'p', remote: 'r', branch: 'main' },
				directory: '.', dir: 'projects/P1', createdAt: 'T0', updatedAt: 'T0', currentChatId: 'C1',
				// Her first message named C1; she renamed C2 herself; C3's title predates senders.
				chats: [chat('C1', 'Add a form for my clinic', 'auto', ANNA), chat('C2', 'Intake', 'user', ANNA), chat('C3', 'Old work', 'auto')],
			},
			{
				id: 'P2', name: 'Other', nameSource: 'user', slug: 'acme/other', repository: { kind: 'artifacts', name: 'q', remote: 'r', branch: 'main' },
				directory: '.', dir: 'projects/P2', createdAt: 'T0', updatedAt: 'T0', currentChatId: 'C4', chats: [chat('C4', 'New chat', 'auto')],
			},
		],
	});
	kept.set('state:C1', {
		turnNo: 2,
		history: [
			{ role: 'user', text: 'Add a form for my clinic', sender: ANNA },
			{ role: 'assistant', text: 'Done.' },
			{ role: 'user', text: 'Continue where you stopped', studio: true },
			{ role: 'user', text: 'Ben here', sender: BEN },
			{ role: 'user', text: 'From before senders' },
		],
	});
	kept.set('state:C2', { turnNo: 1, history: [{ role: 'user', text: 'Her patients', sender: ANNA }, { role: 'assistant', text: 'Ok.' }] });
	kept.set('state:C4', { turnNo: 1, history: [{ role: 'user', text: 'Ben elsewhere', sender: BEN }] });
});

it('counts her entries and automatic titles, erases them, keeps the rest, and a repeat erases nothing', async () => {
	const before = structuredClone([...kept]);
	expect(await ask({ sender: ANNA, apply: false })).toEqual({
		status: 200,
		body: { projects: [{ projectId: 'P1', entries: 2, titles: 1 }], unattributedEntries: 1, unattributedTitles: 1 },
	});
	expect([...kept]).toEqual(before);

	expect((await ask({ sender: ANNA, apply: true })).body).toMatchObject({ projects: [{ projectId: 'P1', entries: 2, titles: 1 }] });
	expect((kept.get('state:C1') as { history: object[] }).history).toEqual([
		{ role: 'user', text: ERASED_MESSAGE, erased: true },
		{ role: 'assistant', text: 'Done.' },
		{ role: 'user', text: 'Continue where you stopped', studio: true },
		{ role: 'user', text: 'Ben here', sender: BEN },
		{ role: 'user', text: 'From before senders' },
	]);
	expect((kept.get('state:C2') as { history: object[] }).history[0]).toEqual({ role: 'user', text: ERASED_MESSAGE, erased: true });
	// The automatic title cut from her message goes; the one she typed stays, no longer naming her.
	expect(registry().projects[0]!.chats.map(({ id, title, titleSender }) => ({ id, title, titleSender }))).toEqual([
		{ id: 'C1', title: 'New chat', titleSender: undefined },
		{ id: 'C2', title: 'Intake', titleSender: undefined },
		{ id: 'C3', title: 'Old work', titleSender: undefined },
	]);
	expect(JSON.stringify([...kept])).not.toContain(ANNA);
	expect(JSON.stringify([...kept])).not.toContain('clinic');

	expect((await ask({ sender: ANNA, apply: true })).body).toEqual({ projects: [], unattributedEntries: 1, unattributedTitles: 1 });
});

it('refuses a sender that is not a studio sender id', async () => {
	expect((await ask({ sender: 'auth0|anna', apply: false })).status).toBe(400);
});

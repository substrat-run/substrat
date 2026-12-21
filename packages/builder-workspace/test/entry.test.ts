/**
 * The host declares a build's generated entry once the build has decided what it names (#3591).
 */
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { declareProjectEntry } from '../src/entry.js';
import { LocalWorkspace } from '../src/local.js';

const DIR = 'app';
const LAID = { name: 'acme', substrat: { permissions: 'src/provision.ts', runtimeNeeds: { entry: 'src/worker.generated.ts', stores: [] } } };
const MODEL = [
	'// export const notThis = defineOperations({})',
	'export const todoOperations = defineOperations({',
	"  'todo/join': { permission: 'todo:join', input: z.object({ displayName: z.string() }) },",
	"  'todo/add': { permission: 'todo:add', input: z.object({ title: z.string() }) },",
	'});',
	'export const todoEngineRoutes = defineOperations({});',
].join('\n');
const PROVISION = "export const ROLES = [{ key: 'member' }, { key: 'owner' }];\nexport const OWNER_ROLE_KEY = 'owner';\n";

async function project(files: Record<string, string>): Promise<LocalWorkspace> {
	const ws = new LocalWorkspace({ root: await mkdtemp(join(tmpdir(), 'builder-entry-')) });
	for (const [path, text] of Object.entries({ 'package.json': JSON.stringify(LAID), ...files })) await ws.writeFile(`${DIR}/${path}`, text);
	return ws;
}

const entryOf = async (ws: LocalWorkspace) =>
	(JSON.parse(await ws.readFile(`${DIR}/package.json`)) as { substrat: { entry?: unknown; runtimeNeeds: unknown } }).substrat;

describe('declareProjectEntry', () => {
	it('declares what the model and the provision module decided, once, and leaves the rest of package.json', async () => {
		const ws = await project({
			'spec/model.ts': MODEL,
			'src/provision.ts': PROVISION,
			'src/world.ts': 'export const WORLD = {};',
			'src/entry-routes.ts': 'export function mountRoutes() {}',
			'src/door.ts': 'export const DOOR = {};',
		});
		expect(await declareProjectEntry(ws, DIR)).toBe(true);
		expect(await entryOf(ws)).toEqual({
			permissions: 'src/provision.ts',
			entry: {
				out: 'src/worker.generated.ts',
				model: 'spec/model.ts',
				operations: ['todoOperations', 'todoEngineRoutes'],
				ownerRole: 'owner',
				join: 'todo/join',
				world: 'src/world.ts',
				attachments: true,
				routes: 'src/entry-routes.ts',
				door: 'src/door.ts',
			},
			runtimeNeeds: { entry: 'src/worker.generated.ts', stores: [] },
		});
		// The declaration is the build's from now on: a later change is not written over.
		await ws.writeFile(`${DIR}/src/provision.ts`, PROVISION.replace("= 'owner'", "= 'member'"));
		expect(await declareProjectEntry(ws, DIR)).toBe(false);
	});

	it('waits for an owner role, declares no join the door cannot run, and leaves a hand-written worker alone', async () => {
		const ws = await project({ 'spec/model.ts': MODEL.replace('displayName', 'email') });
		expect(await declareProjectEntry(ws, DIR)).toBe(false);

		await ws.writeFile(`${DIR}/src/provision.ts`, "export const ROLES: RoleDefinition[] = [\n  { key: 'admin', permissions: [] },\n];\n");
		await ws.writeFile(`${DIR}/src/worker.ts`, 'export default app;');
		expect(await declareProjectEntry(ws, DIR)).toBe(false);

		await ws.exec(`rm ${DIR}/src/worker.ts`);
		expect(await declareProjectEntry(ws, DIR)).toBe(true);
		const { entry } = (await entryOf(ws)) as { entry: Record<string, unknown> };
		expect(entry.ownerRole).toBe('admin');
		expect(entry).not.toHaveProperty('join');
		expect(entry).not.toHaveProperty('routes');
	});

	it('declares a join only when its whole input is { displayName }', async () => {
		const joinWith = async (input: string) => {
			const ws = await project({ 'spec/model.ts': MODEL.replace('z.object({ displayName: z.string() })', input), 'src/provision.ts': PROVISION });
			await declareProjectEntry(ws, DIR);
			return ((await entryOf(ws)) as { entry: { join?: string } }).entry.join;
		};
		expect(await joinWith("z.object({ displayName: z.string().min(1, { message: 'a name' }) })")).toBe('todo/join');
		expect(await joinWith('z.object({ displayName: z.string(), teamName: z.string() })')).toBeUndefined();
		expect(await joinWith('z.object({ teamName: z.string(), displayName: z.string().optional() })')).toBeUndefined();
	});

	it("writes the environment's default for new scopes into the declaration, once, with the app's slug", async () => {
		const ws = await project({ 'spec/model.ts': MODEL, 'src/provision.ts': PROVISION });
		expect(await declareProjectEntry(ws, DIR, { supervisedScopes: true, slug: 'draft-01abc' })).toBe(true);
		const declared = (await entryOf(ws)) as { slug?: string; entry: { scopes?: string } };
		expect(declared.entry.scopes).toBe('new-supervised');
		expect(declared.slug).toBe('draft-01abc');

		// A slug the project declares wins; without any, or with one `substrat entry` refuses, no default.
		const own = await project({ 'spec/model.ts': MODEL, 'src/provision.ts': PROVISION });
		await own.writeFile(`${DIR}/package.json`, JSON.stringify({ ...LAID, substrat: { ...LAID.substrat, slug: 'acme' } }));
		await declareProjectEntry(own, DIR, { supervisedScopes: true, slug: 'draft-01abc' });
		expect(await entryOf(own)).toMatchObject({ slug: 'acme', entry: { scopes: 'new-supervised' } });
		for (const slug of [undefined, 'Not A Slug']) {
			const none = await project({ 'spec/model.ts': MODEL, 'src/provision.ts': PROVISION });
			expect(await declareProjectEntry(none, DIR, { supervisedScopes: true, ...(slug ? { slug } : {}) })).toBe(true);
			expect(await entryOf(none)).not.toHaveProperty('entry.scopes');
			expect(await entryOf(none)).not.toHaveProperty('slug');
		}

		// An app declared without the default keeps its scopes as objects when the switch turns on later.
		const before = await project({ 'spec/model.ts': MODEL, 'src/provision.ts': PROVISION });
		await declareProjectEntry(before, DIR);
		expect(await declareProjectEntry(before, DIR, { supervisedScopes: true, slug: 'acme' })).toBe(false);
		expect(await entryOf(before)).not.toHaveProperty('entry.scopes');
	});
});

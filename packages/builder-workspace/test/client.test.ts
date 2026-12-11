/**
 * The host declares a build's browser client once the model and the app exist (#4361 step 6).
 */
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { declareProjectClient, emitProjectClient } from '../src/client.js';
import { LocalWorkspace } from '../src/local.js';

const DIR = 'project';
const LAID = { name: 'acme', substrat: { permissions: 'src/provision.ts' } };
const APP = '{"dependencies":{"@substrat-run/app-client":"latest"}}';
const MODEL = [
	'// export const notThis = defineOperations({})',
	'export const shopEntities = defineEntities({});',
	'export const shopOperations = defineOperations(shopEntities, PERMISSIONS)({});',
	'export const shopRoutes = defineOperations(shopEntities, PERMISSIONS)({});',
].join('\n');

async function project(files: Record<string, string>): Promise<LocalWorkspace> {
	const ws = new LocalWorkspace({ root: await mkdtemp(join(tmpdir(), 'builder-client-')) });
	for (const [path, text] of Object.entries({ 'package.json': JSON.stringify(LAID), ...files })) await ws.writeFile(`${DIR}/${path}`, text);
	return ws;
}

const substratOf = async (ws: LocalWorkspace) =>
	(JSON.parse(await ws.readFile(`${DIR}/package.json`)) as { substrat: Record<string, unknown> }).substrat;

describe('declareProjectClient', () => {
	it('waits for an app that reads through app-client, then declares what the model exports, once, and leaves the rest of package.json', async () => {
		const ws = await project({ 'spec/model.ts': MODEL });
		expect(await declareProjectClient(ws, DIR)).toBe(false);
		expect(await emitProjectClient(ws, DIR)).toEqual({ status: 'absent', output: '' });

		// An app laid from the starter before it read through app-client keeps its own calls.
		await ws.writeFile(`${DIR}/app/package.json`, '{"dependencies":{"lit":"latest"}}');
		expect(await declareProjectClient(ws, DIR)).toBe(false);

		await ws.writeFile(`${DIR}/app/package.json`, APP);
		expect(await declareProjectClient(ws, DIR)).toBe(true);
		expect(await substratOf(ws)).toEqual({
			permissions: 'src/provision.ts',
			client: {
				model: 'spec/model.ts',
				entities: 'shopEntities',
				operations: ['shopOperations', 'shopRoutes'],
				out: 'app/src/api.generated.ts',
				name: 'App',
			},
		});
		// The declaration is the build's from now on: a later change is not written over.
		await ws.writeFile(`${DIR}/spec/model.ts`, MODEL.replace(/shop/g, 'store'));
		expect(await declareProjectClient(ws, DIR)).toBe(false);
		expect(((await substratOf(ws)).client as { entities: string }).entities).toBe('shopEntities');
	});

	it('declares nothing for a model with no operation bag', async () => {
		const ws = await project({ 'spec/model.ts': 'export const entities = defineEntities({});', 'app/package.json': APP });
		expect(await declareProjectClient(ws, DIR)).toBe(false);
	});
});

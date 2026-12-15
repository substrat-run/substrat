/**
 * The project a build starts from (setup.ts), laid down by the host. A hosted build and an eval
 * have to start from the same files, or the scaffold skill says something false on one of them:
 * told to copy them when they were laid, a build copied every file again. The agent is a Durable
 * Object over a sandbox, so its wiring is pinned off the source, as build-queue.test.ts does.
 */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import type { Workspace } from '@substrat-run/builder-workspace/edge';
import { layProject } from '../src/setup.js';

/** A workspace in memory: `listFiles` answers one level, with a trailing `/` on a directory. */
function memory(files: Record<string, string>) {
	const store = new Map(Object.entries(files));
	const ran: string[] = [];
	// `./app/x` is `app/x`, as a real workspace resolves it.
	const at = (path: string) => path.replace(/^\.\//, '');
	const ws = {
		exists: async (path: string) => store.has(at(path)),
		readFile: async (path: string) => {
			const text = store.get(at(path));
			if (text === undefined) throw new Error(`no ${path}`);
			return text;
		},
		writeFile: async (path: string, text: string) => {
			store.set(at(path), text);
		},
		listFiles: async (dir: string) => {
			const prefix = dir === '.' ? '' : `${dir}/`;
			const names = [...store.keys()].filter((k) => k.startsWith(prefix)).map((k) => k.slice(prefix.length));
			return [...new Set(names.map((n) => (n.includes('/') ? `${n.split('/')[0]}/` : n)))];
		},
		exec: async (command: string) => {
			ran.push(command);
			return { exitCode: 0, stdout: '', stderr: '' };
		},
		hasTool: async () => true,
	};
	return { ws: ws as unknown as Workspace, store, ran };
}

const template = () =>
	memory({
		'package.json': '{ "name": "template" }',
		'tsconfig.json': '{}',
		'tsconfig.worker.json': '{}',
		'vitest.config.ts': 'export default {};',
		'test/setup.ts': '',
		'pnpm-workspace.yaml': 'allowBuilds:\n  esbuild: false\n',
	}).ws;
const portal = () => memory({ 'package.json': '{}', 'src/screens.ts': 'screens' }).ws;

describe('layProject', () => {
	it('lays the project files and the app shell, and no worker entry, and installs once', async () => {
		const project = memory({});
		expect(await layProject(project.ws, { template: template(), portal: portal() })).toBe(true);
		expect([...project.store.keys()].sort()).toEqual([
			'app/package.json',
			'app/src/screens.ts',
			'package.json',
			'pnpm-workspace.yaml',
			'test/setup.ts',
			'tsconfig.json',
			'tsconfig.worker.json',
			'vitest.config.ts',
		]);
		expect(project.ran).toEqual(['pnpm install --no-frozen-lockfile']);
	});

	it('leaves a project that already has a package.json alone', async () => {
		const project = memory({ 'package.json': '{ "name": "mine" }' });
		expect(await layProject(project.ws, { template: template(), portal: portal() })).toBe(false);
		expect([...project.store.keys()]).toEqual(['package.json']);
		expect(project.ran).toEqual([]);
	});

	it('settles the routes and the email flag from what the earlier stages decided, and leaves the join to the entry', async () => {
		const golden = (f: string) => readFileSync(fileURLToPath(new URL(`../evals/todo/golden/${f}`, import.meta.url)), 'utf8');
		const tpl = template();
		const laid = '{ "name": "template", "substrat": { "runtimeNeeds": { "entry": "src/worker.generated.ts" } } }';
		await tpl.writeFile('package.json', laid);
		const project = memory({ 'spec/model.ts': golden('spec/model.ts'), 'spec/concept.md': golden('spec/concept.md') });
		await layProject(project.ws, { template: tpl, portal: portal() });
		expect(project.store.get('src/routes.ts')).toContain("app.post('/api/invoke'");
		expect(project.store.get('src/routes.ts')).toContain('export function mountInvoke(');
		// The app's generated client reads through POST /api/reads, on the dev server as on the deployed entry.
		expect(project.store.get('src/routes.ts')).toContain('mountOperations(app, operations, resolveStub, { reads: true })');
		// The routes module the generated entry mounts: the same /api/invoke, behind sign-in.
		expect(project.store.get('src/entry-routes.ts')).toContain("import { mountInvoke } from './routes.js';");
		expect(project.store.has('src/worker.ts')).toBe(false);
		// The join is the entry's declaration, written by the host once src/provision.ts exists.
		expect(JSON.parse(project.store.get('package.json')!).substrat).toMatchObject({ runtimeNeeds: { entry: 'src/worker.generated.ts' }, sendsEmail: true });
		expect(JSON.parse(project.store.get('package.json')!).substrat).not.toHaveProperty('entry');

		// With an app laid down, push needs it built and served.
		const withApp = memory({ 'spec/model.ts': golden('spec/model.ts') });
		const tpl3 = template();
		await tpl3.writeFile('package.json', laid);
		await layProject(withApp.ws, { template: tpl3, portal: memory({ 'package.json': '{}', 'index.html': '<div id="app"></div>' }).ws });
		expect(JSON.parse(withApp.store.get('package.json')!).substrat.runtimeNeeds).toEqual({
			entry: 'src/worker.generated.ts',
			build: 'pnpm --dir app build',
			assets: { directory: 'app/dist', notFoundHandling: 'single-page-application', runWorkerFirst: ['/api/*', '/internal/*'] },
		});

		const named = memory({ 'spec/model.ts': "export const todoOperations = defineOperations(e, P)({ 'todo/join': { input: z.object({}), output } });" });
		await layProject(named.ws, { template: template(), portal: portal() });
		expect(named.store.get('src/routes.ts')).toContain("import { todoOperations as operations } from '../spec/model.js';");
		expect(JSON.parse(named.store.get('package.json')!).substrat).toBeUndefined();
	});

	it("lays the starter without its sample model, and generates the app's client from the build's model", async () => {
		const tpl = template();
		await tpl.writeFile('package.json', '{ "name": "template", "substrat": {} }');
		const starter = memory({
			'package.json': JSON.stringify({
				dependencies: { '@substrat-run/app-client': 'workspace:*' },
				devDependencies: { '@substrat-run/contracts': 'workspace:*', vite: 'catalog:' },
				substrat: { client: { model: 'sample/model.ts' } },
			}),
			'sample/model.ts': 'the starter model',
			'src/api.generated.ts': 'the starter client',
		}).ws;
		const project = memory({ 'spec/model.ts': 'export const entities = defineEntities({});\nexport const operations = defineOperations(entities, P)({});' });
		await layProject(project.ws, { template: tpl, portal: starter });
		expect(project.store.has('app/sample/model.ts')).toBe(false);
		expect(JSON.parse(project.store.get('app/package.json')!)).toEqual({
			dependencies: { '@substrat-run/app-client': 'latest' },
			devDependencies: { vite: 'latest' },
		});
		expect(JSON.parse(project.store.get('package.json')!).substrat.client).toEqual({
			model: 'spec/model.ts',
			entities: 'entities',
			operations: ['operations'],
			out: 'app/src/api.generated.ts',
			name: 'App',
		});
		expect(project.ran).toEqual(['pnpm install --no-frozen-lockfile', 'node packages/cli/dist/cli.js client "."']);
	});

	it('is laid on the hosted path too, before a scaffold pass, for a fresh studio project', () => {
		const agent = readFileSync(fileURLToPath(new URL('../src/agent.ts', import.meta.url)), 'utf8');
		expect(agent).toMatch(/if \(phase === 'scaffold' && entry\.directory === '\.'\) \{[\s\S]{0,400}?await step\(\(\) => layProject\(projectWs, references\)\)/);
	});
});

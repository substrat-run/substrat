/**
 * The project a build starts from, laid down by the host before the first scaffold pass.
 *
 * Every build made the same copies, which cost it about 30 tool calls and steps it then
 * re-read on every later step. None of it needs judgement, so none of it is the model's.
 */
import { standalonePackageJson } from '@substrat-run/builder-generator';
import { declareProjectClient, emitProjectClient, type Workspace } from '@substrat-run/builder-workspace/edge';

/**
 * No worker entry among them: a build's is generated (`src/worker.generated.ts`), from the
 * `substrat.entry` the host declares once the model and the provision module exist (#3591).
 */
const PROJECT_FILES = ['package.json', 'tsconfig.json', 'tsconfig.worker.json', 'vitest.config.ts', 'test/setup.ts'];

/**
 * The routes every project mounts: each declared operation at its `http`, and `POST /api/invoke`,
 * which the app's `invoke` calls. Nothing in it is the vertical's, so no build should write it.
 * The dev server mounts `mountApi`; the generated entry mounts the declared operations itself and
 * `mountInvoke` through `src/entry-routes.ts`, the routes module its declaration names.
 */
// Lines rather than one template literal: tools/declared-deps.mjs reads source text, so an import
// line at the start of a template's line would count as one of the builder's own imports.
const routes = (ops: string): string =>
	[
		"import type { Context, Hono } from 'hono';",
		"import { externalInput, externalJson, mountOperations, problemResponse, type ResolveStub } from '@substrat-run/vertical-host';",
		`import { ${ops === 'operations' ? ops : `${ops} as operations`} } from '../spec/model.js';`,
		'',
		'export type { ResolveStub };',
		'',
		'/** The HTTP API, derived from the declared operations; both entrypoints mount it. */',
		'export function mountApi(',
		'  // eslint-disable-next-line @typescript-eslint/no-explicit-any',
		'  app: Hono<any, any, any>,',
		'  resolveStub: ResolveStub,',
		'): { operation: string; method: string; path: string }[] {',
		'  app.onError((err, c: Context) => problemResponse(c, err));',
		'  mountInvoke(app, resolveStub);',
		"  // `reads`: POST /api/reads, the many-reads-at-once route the app's generated client keeps its pages current through.",
		'  return mountOperations(app, operations, resolveStub, { reads: true });',
		'}',
		'',
		"/** The route the app's `invoke` calls: a thin wrapper over one operation. */",
		'export function mountInvoke(',
		'  // eslint-disable-next-line @typescript-eslint/no-explicit-any',
		'  app: Hono<any, any, any>,',
		'  resolveStub: ResolveStub,',
		'): void {',
		"  app.post('/api/invoke', async (c) => {",
		'    const { op, input } = await c.req.json<{ op: string; input?: unknown }>();',
		'    return externalJson(c, (await (await resolveStub(c)).invoke(op, externalInput(input))) ?? null);',
		'  });',
		'}',
		'',
	].join('\n');

/** The routes module `substrat.entry.routes` names: `POST /api/invoke`, behind sign-in. */
const ENTRY_ROUTES_MODULE = [
	'/**',
	" * This app's HTTP routes of its own, outside its declared operations: the module",
	' * `substrat.entry.routes` names in package.json, which the generated worker entry',
	' * (`src/worker.generated.ts`) mounts behind sign-in and ahead of the declared operations.',
	' * A route here runs as the person signed in: `stub` is their scope, 401 for nobody.',
	' *',
	' * Written against the `Env` and `EntryRoutes` the generated entry exports, so this file is',
	' * compiled with the worker (`tsconfig.worker.json`) and left out of the node program.',
	' */',
	"import type { Hono } from 'hono';",
	"import type { EntryRoutes, Env } from './worker.generated.js';",
	"import { mountInvoke } from './routes.js';",
	'',
	'export function mountRoutes(app: Hono<{ Bindings: Env }>, { stub }: EntryRoutes): void {',
	'  mountInvoke(app, stub);',
	'}',
	'',
].join('\n');

const withoutComments = (src: string): string => src.replace(/\/\*[\s\S]*?\*\/|\/\/.*$/gm, '');

/**
 * What the gates sent back to nearly every build's second turn, settled before its first: the
 * routes, the email an invitation sends, and the app served from the edge. Each is read off what
 * the earlier stages decided, `spec/model.ts` and the approved `spec/concept.md`. The join a hosted
 * first sign-in runs is the entry's declaration, written by the host once the provision module
 * exists (`declareProjectEntry`, #3591).
 */
async function wire(ws: Workspace): Promise<void> {
	const model = withoutComments(await ws.readFile('spec/model.ts').catch(() => ''));
	const ops = /export\s+const\s+(\w+)\s*=\s*defineOperations\b/.exec(model)?.[1];
	if (ops && !(await ws.exists('src/routes.ts'))) await ws.writeFile('src/routes.ts', routes(ops));
	if (ops && !(await ws.exists('src/entry-routes.ts'))) await ws.writeFile('src/entry-routes.ts', ENTRY_ROUTES_MODULE);
	const concept = await ws.readFile('spec/concept.md').catch(() => '');
	const sendsEmail = /invit/i.test(concept) && /e-?mail/i.test(concept);
	// The app is served from the edge, as push requires of a project with app/index.html: built by
	// the declared command, its own routes left to the worker, and a deep link answered by the app.
	const hasApp = await ws.exists('app/index.html');
	if (sendsEmail || hasApp) {
		const pkg = JSON.parse(await ws.readFile('package.json')) as { substrat?: { runtimeNeeds?: Record<string, unknown> } & Record<string, unknown> };
		const substrat = { ...pkg.substrat, ...(sendsEmail ? { sendsEmail: true } : {}) };
		if (hasApp && substrat.runtimeNeeds && !substrat.runtimeNeeds.assets) {
			substrat.runtimeNeeds = {
				...substrat.runtimeNeeds,
				build: 'pnpm --dir app build',
				assets: { directory: 'app/dist', notFoundHandling: 'single-page-application', runWorkerFirst: ['/api/*', '/internal/*'] },
			};
		}
		pkg.substrat = substrat;
		await ws.writeFile('package.json', `${JSON.stringify(pkg, null, 2)}\n`);
	}
}

/** The root and the app install as one, and the template's build policy still holds. */
const WORKSPACE_MEMBERS = 'packages:\n  - "."\n  - app\n';

/**
 * The starter's `sample/` is the model its own client is generated from, so that client compiles in
 * this repository. A build has a model of its own, and the host generates the app's client from it.
 */
const STARTER_ONLY = new Set(['node_modules', 'dist', 'CHANGELOG.md', 'sample']);

/** The starter's package.json as the app's: standalone, and without what only the sample model needs. */
function appPackageJson(text: string): string {
	const pkg = JSON.parse(standalonePackageJson(text)) as { substrat?: unknown; devDependencies?: Record<string, string> };
	delete pkg.substrat;
	if (pkg.devDependencies) delete pkg.devDependencies['@substrat-run/contracts'];
	return `${JSON.stringify(pkg, null, 2)}\n`;
}

const copyTree = async (source: Workspace, dir: string, ws: Workspace, dest: string): Promise<void> => {
	for (const entry of await source.listFiles(dir)) {
		const name = entry.replace(/\/$/, '');
		if (STARTER_ONLY.has(name)) continue;
		const from = dir === '.' ? name : `${dir}/${name}`;
		if (entry.endsWith('/')) await copyTree(source, from, ws, `${dest}/${name}`);
		else {
			const text = await source.readFile(from);
			await ws.writeFile(`${dest}/${name}`, from === 'package.json' ? appPackageJson(text) : text);
		}
	}
};

/** Lays the project down once, and installs it. A project that has a package.json is left alone. */
export async function layProject(
	ws: Workspace,
	references: Readonly<Record<string, Workspace>>,
	/** Extra `pnpm-workspace.yaml` lines: an eval's overrides, to build against unreleased packages. */
	workspaceExtra = '',
): Promise<boolean> {
	const { template, portal } = references;
	if (!template || !portal || (await ws.exists('package.json'))) return false;
	for (const file of PROJECT_FILES) await ws.writeFile(file, await template.readFile(file));
	await ws.writeFile('pnpm-workspace.yaml', `${WORKSPACE_MEMBERS}${await template.readFile('pnpm-workspace.yaml')}${workspaceExtra}`);
	await copyTree(portal, '.', ws, 'app');
	await wire(ws);
	const install = await ws.exec('pnpm install --no-frozen-lockfile');
	if (install.exitCode !== 0) throw new Error(`the project did not install: ${install.stderr || install.stdout}`);
	// The app's client, from the model already written, so the first screens are written against it
	// (#4361 step 6). A failure here is the client gate's to report, after the turn re-emits it.
	if (await declareProjectClient(ws, '.')) await emitProjectClient(ws, '.');
	return true;
}

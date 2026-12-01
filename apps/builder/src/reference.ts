import type { Workspace } from '@substrat-run/builder-workspace/edge';
import { TSCONFIG, VITEST_CONFIG, packageJson } from 'create-substrat/project-files.js';

/**
 * The reference verticals every host hands the generator (`GeneratorInput.references`),
 * relative to the platform checkout. Both are compiled against the workspace on
 * every PR — the template by #878's template-check, todo as a workspace member —
 * so copying from them cannot teach an API that no longer exists: the failure
 * skill prose has, and the reason these are code and not a skill.
 *
 * - `template` — the create-substrat template: the harness (host, seed,
 *   provisioning, server, routes, personas), and the project files a scaffold computes.
 * - `todo` — the model-first reference vertical: concept → model → module, with
 *   per-list sharing (join, ctx.link to the owner, ctx.grant/ctx.revoke).
 * - `portal` — the app shell a generated `app/` starts from: elements, themes, user menu,
 *   hash routing and one entity table, copied whole with `copy_reference`.
 */
export const REFERENCE_DIRS = {
	template: 'packages/create-substrat/template',
	todo: 'demos/todo',
	portal: 'packages/portal-starter',
} as const;

/**
 * Where a build's project departs from a scaffold's (`apps/builder/project/README.md`): a build
 * keeps the template's previous, generic worker entry, `src/worker.ts`, because the scaffold's is
 * generated from operation bags and an owner role a build has not decided when it is laid down.
 * So the package.json deploys `src/worker.ts` and declares no `substrat.entry`, and the node
 * program leaves that file out instead of the generated one. It keeps the scaffold's
 * `@substrat-run/model-emit` pin all the same: that is the renderer the platform's build re-emits
 * the project's PERMISSIONS.md with, and a project pinning none is refused (D-76, #3623).
 */
export const BUILDER_PROJECT_DIR = 'apps/builder/project';
/**
 * Served from `BUILDER_PROJECT_DIR` in place of the template's own. `src/server.ts` is the node dev
 * server a build runs locally: a scaffold runs its generated entry with `substrat serve` instead and
 * has none, which a build cannot do without a generated entry (#3591).
 */
const FROM_BUILDER_PROJECT = new Set(['src/worker.ts', 'src/server.ts', 'tsconfig.worker.json']);

/** What a build's package.json runs locally, in place of the scaffold's `substrat serve`. */
export const BUILDER_DEV_SCRIPTS = {
	dev: 'concurrently -n issuer,api -c magenta,blue "pnpm run issuer" "tsx watch src/server.ts"',
	server: 'tsx src/server.ts',
} as const;

/** Both ports a build's `src/server.ts` binds, as the scaffold's dev servers bound them before #3378. */
const BUILDER_DEV_SERVERS = [
	{ name: 'issuer', run: 'issuer', portEnv: 'ISSUER_PORT', portFrom: 'src/server.ts' },
	{ name: 'api', run: 'server', portEnv: 'PORT', portFrom: 'src/server.ts' },
];
/**
 * What a build never sees: the template's generated entry and the routes typed against it, and the
 * scaffold's instruction layer, whose workflow (re-emit the entry with `substrat entry`, never edit
 * a worker) is not a build's. A build's instructions are the builder's own skills. Restored when
 * builds move onto a generated entry (#3591).
 */
export const HIDDEN_FROM_A_BUILD = {
	files: ['src/worker.generated.ts', 'src/entry-routes.ts', 'AGENTS.md', 'CLAUDE.md'],
	dirs: ['.substrat', '.claude', '.cursor', '.opencode'],
} as const;
const HIDDEN = new Set<string>(HIDDEN_FROM_A_BUILD.files);
const HIDDEN_DIRS: readonly string[] = HIDDEN_FROM_A_BUILD.dirs;

function builderPackageJson(): string {
	const pkg = JSON.parse(packageJson('my-app')) as {
		substrat: { entry?: unknown; runtimeNeeds: { entry: string }; devServers: Array<{ name: string }> };
		scripts: Record<string, string>;
		dependencies: Record<string, string>;
	};
	delete pkg.substrat.entry;
	pkg.substrat.runtimeNeeds.entry = 'src/worker.ts';
	// The node dev server, which a scaffold no longer has: its scripts, its ports and its one dependency.
	Object.assign(pkg.scripts, BUILDER_DEV_SCRIPTS);
	pkg.substrat.devServers = [...BUILDER_DEV_SERVERS, ...pkg.substrat.devServers.filter((s) => s.name !== 'issuer' && s.name !== 'api')];
	pkg.dependencies['@hono/node-server'] = '^1.13.0';
	return `${JSON.stringify(pkg, null, 2)}\n`;
}

function builderTsconfig(): string {
	const config = JSON.parse(TSCONFIG) as { exclude: string[] };
	config.exclude = ['src/worker.ts'];
	return `${JSON.stringify(config, null, 2)}\n`;
}

/** What `npm create substrat` computes rather than copies, so the template directory lacks them. */
const PROJECT_FILES: Readonly<Record<string, string>> = {
	'package.json': builderPackageJson(),
	'tsconfig.json': builderTsconfig(),
	'vitest.config.ts': VITEST_CONFIG,
};

/**
 * The template as a scaffold receives it. Without these a build wrote its own package.json,
 * looking versions up or recalling them, and pinned nothing the platform had compiled against.
 */
function withProjectFiles(ws: Workspace, project: Workspace): Workspace {
	const norm = (path: string): string => path.replace(/^\.\//, '');
	const generated = (path: string): string | undefined => PROJECT_FILES[norm(path)];
	const hidden = (path: string): boolean => {
		const p = norm(path).replace(/\/$/, '');
		return HIDDEN.has(p) || HIDDEN_DIRS.some((d) => p === d || p.startsWith(`${d}/`));
	};
	const own = (path: string): boolean => FROM_BUILDER_PROJECT.has(norm(path));
	return {
		id: ws.id,
		exec: (cmd, opts) => ws.exec(cmd, opts),
		readFile: async (path) => {
			if (hidden(path)) throw new Error(`${path} does not exist`);
			return generated(path) ?? (own(path) ? project.readFile(norm(path)) : ws.readFile(path));
		},
		writeFile: (path, content) => ws.writeFile(path, content),
		mkdir: (path, opts) => ws.mkdir(path, opts),
		listFiles: async (path) => {
			// `copy_reference` tells a file from a directory by whether listing it throws.
			if (generated(path) !== undefined || own(path)) throw new Error(`${path} is a file`);
			if (hidden(path)) throw new Error(`${path} does not exist`);
			const dir = norm(path).replace(/\/$/, '');
			const prefix = dir === '.' || dir === '' ? '' : `${dir}/`;
			const entries = (await ws.listFiles(path)).filter((e) => !hidden(`${prefix}${e}`));
			const added = [...FROM_BUILDER_PROJECT].filter((f) => f.startsWith(prefix) && !f.slice(prefix.length).includes('/'));
			const extra = [...(prefix === '' ? Object.keys(PROJECT_FILES) : []), ...added.map((f) => f.slice(prefix.length))];
			return [...entries, ...extra.filter((e) => !entries.includes(e))];
		},
		exists: async (path) => !hidden(path) && (generated(path) !== undefined || own(path) || ws.exists(path)),
		hasTool: (path) => ws.hasTool(path),
		exposePort: (port) => ws.exposePort(port),
		dispose: () => ws.dispose(),
	};
}

/** Every reference, each opened by the host on its own kind of workspace. */
export function openReferences(open: (dir: string, id: string) => Workspace): Record<string, Workspace> {
	return Object.fromEntries(
		Object.entries(REFERENCE_DIRS).map(([name, dir]) => {
			const ws = open(dir, `reference:${name}`);
			return [name, name === 'template' ? withProjectFiles(ws, open(BUILDER_PROJECT_DIR, 'reference:template-project')) : ws];
		}),
	);
}

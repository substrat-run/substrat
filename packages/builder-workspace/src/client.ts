/**
 * A build's browser client, generated from its model (#4361 step 6).
 *
 * The app a build makes calls its API through `app/src/api.generated.ts`, which `substrat client`
 * renders from `spec/model.ts`: one typed method per operation and a named read per `GET`, which
 * `@substrat-run/app-client` keeps current. So a page in the studio's preview stays current the way
 * a deployed one does, and the build writes no fetch, cache or polling code of its own.
 *
 * The host declares `substrat.client` once the model exports its operations and the project has an
 * app that reads through `@substrat-run/app-client`, as it declares `substrat.entry` (entry.ts). From then on the declaration
 * is the build's, and the host re-emits the client from it after every turn. The `client` gate is
 * `--check`, so a client edited by hand is red.
 */
import type { Workspace } from './workspace.js';
import { ENTRY_EMITTER_PATH } from './entry.js';

/** The emitted client, relative to the vertical. */
export const CLIENT_OUT = 'app/src/api.generated.ts';
/** The type names the client is rendered under: `AppClient`. The starter's screens use the same. */
export const CLIENT_NAME = 'App';

/** The fields `substrat client` reads (`substrat.client` in package.json). */
export interface ClientDeclaration {
	model: string;
	entities?: string;
	operations: string[];
	out: string;
	name: string;
}

const withoutComments = (src: string): string => src.replace(/\/\*[\s\S]*?\*\/|(^|[^:])\/\/.*$/gm, '$1');

/** Whether the app reads through `@substrat-run/app-client`, as one laid from the starter since #4361 does. */
async function appReadsLive(ws: Workspace, dir: string): Promise<boolean> {
	try {
		const app = JSON.parse(await ws.readFile(`${dir}/app/package.json`)) as { dependencies?: Record<string, unknown> };
		return app.dependencies?.['@substrat-run/app-client'] !== undefined;
	} catch {
		return false;
	}
}

/**
 * The declaration this build's files bear out, or null while they do not: no app that reads through
 * `@substrat-run/app-client`, or a model that exports no operation bag. An app laid from the starter
 * before it did keeps its own calls, and gets no client it does not use. Read off the source text;
 * `substrat client` judges the modules.
 */
export async function deriveClientDeclaration(ws: Workspace, dir: string): Promise<ClientDeclaration | null> {
	if (!(await appReadsLive(ws, dir))) return null;
	const model = withoutComments(await ws.readFile(`${dir}/spec/model.ts`).catch(() => ''));
	const operations = [...model.matchAll(/export\s+const\s+(\w+)\s*=\s*defineOperations\b/g)].map((m) => m[1]!);
	if (operations.length === 0) return null;
	const entities = /export\s+const\s+(\w+)\s*=\s*defineEntities\b/.exec(model)?.[1];
	return {
		model: 'spec/model.ts',
		...(entities ? { entities } : {}),
		operations,
		out: CLIENT_OUT,
		name: CLIENT_NAME,
	};
}

type Pkg = { substrat?: { client?: unknown } & Record<string, unknown> } & Record<string, unknown>;

async function readPkg(ws: Workspace, dir: string): Promise<Pkg | null> {
	try {
		return JSON.parse(await ws.readFile(`${dir}/package.json`)) as Pkg;
	} catch {
		return null;
	}
}

/** Whether the build's package.json declares `substrat.client`. */
export async function declaresClient(ws: Workspace, dir: string): Promise<boolean> {
	return Boolean((await readPkg(ws, dir))?.substrat?.client);
}

/**
 * Write `substrat.client` once, when the model and the app exist. True when it wrote. A project
 * that already declares one keeps its own.
 */
export async function declareProjectClient(ws: Workspace, dir: string): Promise<boolean> {
	const pkg = await readPkg(ws, dir);
	if (!pkg?.substrat || pkg.substrat.client !== undefined) return false;
	const client = await deriveClientDeclaration(ws, dir);
	if (!client) return false;
	pkg.substrat = { ...pkg.substrat, client };
	await ws.writeFile(`${dir}/package.json`, `${JSON.stringify(pkg, null, 2)}\n`);
	return true;
}

export type ClientEmitStatus = 'emitted' | 'absent' | 'failed' | 'unavailable';

/**
 * Run `substrat client` over the build: write the client, or with `check` say whether it is
 * current. `absent` when the project declares none. Never throws: a failure is the gate's.
 */
export async function emitProjectClient(
	ws: Workspace,
	dir: string,
	opts: { readonly check?: boolean } = {},
): Promise<{ status: ClientEmitStatus; output: string }> {
	try {
		if (!(await declaresClient(ws, dir))) return { status: 'absent', output: '' };
		if (!(await ws.hasTool(ENTRY_EMITTER_PATH))) return { status: 'unavailable', output: '' };
		const r = await ws.exec(clientCommand(dir, opts.check));
		const output = [r.stdout.trimEnd(), r.stderr.trimEnd()].filter(Boolean).join('\n').slice(-4_000);
		return { status: r.exitCode === 0 ? 'emitted' : 'failed', output };
	} catch (e) {
		return { status: 'failed', output: e instanceof Error ? e.message : String(e) };
	}
}

/** The bare tool call, so a ContainerWorkspace re-points it at the toolchain. */
export const clientCommand = (dir: string, check = false): string =>
	`node ${ENTRY_EMITTER_PATH} client ${JSON.stringify(dir)}${check ? ' --check' : ''}`;

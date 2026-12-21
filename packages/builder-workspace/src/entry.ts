/**
 * A build's worker entry, generated from what the build decided (#3591, D-76).
 *
 * A scaffold's entry is `src/worker.generated.ts`, emitted by `substrat entry` from the
 * `substrat.entry` declaration in its package.json. A build cannot carry the scaffold's
 * declaration, because it names the scaffold's own operation bags and owner role. So the host
 * writes one once the build has decided them: after a turn leaves `spec/model.ts` and
 * `src/provision.ts`, it declares the bags the model exports, the role `OWNER_ROLE_KEY` names,
 * the join when the model has a `{ displayName }` one, the world, the routes module the lay
 * wrote, and the door module when there is one. From then on the declaration is the build's:
 * the host never writes it again, and re-emits the entry from it after every turn, so a change
 * to the declaration is re-emitted rather than hand-edited. The `entry` gate is `--check`.
 *
 * The emitter is the CLI in the toolchain (`substrat entry`), which renders with the
 * `@substrat-run/model-emit` the project pins, as it does for any vertical outside this repo.
 */
import type { Workspace } from './workspace.js';

/** The emitted entry, relative to the vertical: what `runtimeNeeds.entry` deploys. */
export const ENTRY_OUT = 'src/worker.generated.ts';
/** The routes module the lay writes: `POST /api/invoke`, mounted by the entry behind sign-in. */
export const ENTRY_ROUTES = 'src/entry-routes.ts';
/** The build's own door options (`DOOR`), such as its member invites; declared when it exists. */
export const ENTRY_DOOR = 'src/door.ts';
/** The CLI, relative to the workspace root it runs from. */
export const ENTRY_EMITTER_PATH = 'packages/cli/dist/cli.js';

/** The fields `substrat entry` reads; `docs/architecture/generated-entry.md` says what each does. */
export interface EntryDeclaration {
	out: string;
	model: string;
	operations: string[];
	ownerRole: string;
	join?: string;
	world?: string;
	attachments?: boolean;
	routes?: string;
	door?: string;
	/** Track B (#3466): `new-supervised` starts each new scope in a facet; written only by the host's default. */
	scopes?: 'new-supervised';
}

/** What the host's environment decides for a build it declares, beside what the build's files decide. */
export interface DeclareEntryOptions {
	/**
	 * Start the new app's scopes in facets (`substrat.entry.scopes: "new-supervised"`, Track B, #3466).
	 * The builder sets it where its `SCOPE_FACETS` switch is on, the same switch that lets it build such
	 * a release, so the default holds only where the environment can push one. It is written into the
	 * declaration, so the source says what runs; and only once, with the rest of it, so an app the
	 * studio declared before the switch keeps its scopes as objects.
	 */
	readonly supervisedScopes?: boolean;
	/**
	 * The app's slug, written as `substrat.slug` beside the default when the project declares none: a
	 * supervised entry names its facet's isolate by the app (`substrat entry` refuses one without it).
	 * A deployed supervisor reads the app the platform binds (`SUBSTRAT_VERTICAL`) first, so this is
	 * the local run's name. Without a slug of either kind the default is not applied.
	 */
	readonly slug?: string;
}

/** The slug `substrat entry` takes for a supervised entry's app (model-emit's `SLUG`). */
const APP_SLUG = /^[a-z][a-z0-9-]*$/;

const withoutComments = (src: string): string => src.replace(/\/\*[\s\S]*?\*\/|(^|[^:])\/\/.*$/gm, '$1');

/**
 * The keys of an operation's `input: z.object({ … })`, read off its text; null when it declares
 * none that way. Call arguments are dropped first, so `z.string().min(1, { message })` adds no key.
 */
function inputKeys(block: string): string[] | null {
	const start = /\binput\s*:\s*z\.object\(\s*\{/.exec(block);
	if (!start) return null;
	let body = block.slice(start.index + start[0].length);
	for (let prev = ''; prev !== body; ) [prev, body] = [body, body.replace(/\([^()]*\)/g, '()')];
	const end = body.indexOf('}');
	if (end === -1) return null;
	return [...body.slice(0, end).matchAll(/(?:^|[,{\s])['"]?(\w+)['"]?\s*:/g)].map((m) => m[1]!);
}

/**
 * The declaration this build's files bear out, or null while they do not yet: no model, no
 * operation bag, no provision module, or no owner role in it. Read off the source text, as the
 * lay reads the model; `substrat entry` is what judges it, against the modules themselves.
 */
export async function deriveEntryDeclaration(ws: Workspace, dir: string): Promise<EntryDeclaration | null> {
	const read = (file: string) => ws.readFile(`${dir}/${file}`).catch(() => '');
	const model = withoutComments(await read('spec/model.ts'));
	const operations = [...model.matchAll(/export\s+const\s+(\w+)\s*=\s*defineOperations\b/g)].map((m) => m[1]!);
	const provision = withoutComments(await read('src/provision.ts'));
	const ownerRole =
		/\bOWNER_ROLE_KEY\b\s*(?::\s*[\w.]+\s*)?=\s*['"]([^'"]+)['"]/.exec(provision)?.[1] ??
		/\bROLES\b[^=]*=\s*\[[\s\S]*?\bkey\s*:\s*['"]([^'"]+)['"]/.exec(provision)?.[1];
	if (operations.length === 0 || !ownerRole) return null;
	// Only a join the door can run: one whose whole input is the person's display name, which is
	// all the door sends (and all `substrat entry` admits). Any other join is left undeclared, and
	// the hosted-join gate says what it must take.
	const join = /['"]([a-z][a-z0-9-]*\/(?:join|sign-up))['"]\s*:/.exec(model);
	const block = join ? model.slice(join.index, join.index + 800).split(/\n\s*['"][a-z][a-z0-9-]*\/[a-z0-9-]+['"]\s*:/)[0]! : '';
	const has = async (file: string) => await ws.exists(`${dir}/${file}`);
	return {
		out: ENTRY_OUT,
		model: 'spec/model.ts',
		operations,
		ownerRole,
		...(join && inputKeys(block)?.join() === 'displayName' ? { join: join[1]! } : {}),
		...((await has('src/world.ts')) ? { world: 'src/world.ts' } : {}),
		attachments: true,
		...((await has(ENTRY_ROUTES)) ? { routes: ENTRY_ROUTES } : {}),
		...((await has(ENTRY_DOOR)) ? { door: ENTRY_DOOR } : {}),
	};
}

type Pkg = { substrat?: { entry?: unknown; runtimeNeeds?: { entry?: unknown } } & Record<string, unknown> } & Record<string, unknown>;

async function readPkg(ws: Workspace, dir: string): Promise<Pkg | null> {
	try {
		return JSON.parse(await ws.readFile(`${dir}/package.json`)) as Pkg;
	} catch {
		return null;
	}
}

/** `substrat.entry` from the build's package.json, when it declares one. */
export async function declaredEntry(ws: Workspace, dir: string): Promise<Partial<EntryDeclaration> | null> {
	const entry = (await readPkg(ws, dir))?.substrat?.entry;
	return entry && typeof entry === 'object' ? (entry as Partial<EntryDeclaration>) : null;
}

/**
 * Write `substrat.entry` once, when the build has decided what it names, and point
 * `runtimeNeeds.entry` at the emitted file. True when it wrote. A project that already declares
 * one is the build's, and a project with a hand-written `src/worker.ts` keeps it.
 */
export async function declareProjectEntry(ws: Workspace, dir: string, opts: DeclareEntryOptions = {}): Promise<boolean> {
	const pkg = await readPkg(ws, dir);
	if (!pkg?.substrat || pkg.substrat.entry !== undefined || (await ws.exists(`${dir}/src/worker.ts`))) return false;
	const derived = await deriveEntryDeclaration(ws, dir);
	if (!derived) return false;
	const declaredSlug = typeof pkg.substrat.slug === 'string' && pkg.substrat.slug ? pkg.substrat.slug : undefined;
	const slug = declaredSlug ?? (opts.slug && APP_SLUG.test(opts.slug) ? opts.slug : undefined);
	const supervised = opts.supervisedScopes === true && slug !== undefined;
	const entry: EntryDeclaration = supervised ? { ...derived, scopes: 'new-supervised' } : derived;
	const runtimeNeeds = { ...(pkg.substrat.runtimeNeeds ?? {}), entry: ENTRY_OUT };
	pkg.substrat = { ...pkg.substrat, ...(supervised && !declaredSlug ? { slug } : {}), entry, runtimeNeeds };
	await ws.writeFile(`${dir}/package.json`, `${JSON.stringify(pkg, null, 2)}\n`);
	return true;
}

export type EntryEmitStatus = 'emitted' | 'absent' | 'failed' | 'unavailable';

/**
 * Run `substrat entry` over the build: write the entry, or with `check` say whether it is
 * current. `absent` when the project declares none. Never throws: a failure is the gate's.
 */
export async function emitProjectEntry(
	ws: Workspace,
	dir: string,
	opts: { readonly check?: boolean } = {},
): Promise<{ status: EntryEmitStatus; output: string }> {
	try {
		if ((await declaredEntry(ws, dir)) === null) return { status: 'absent', output: '' };
		if (!(await ws.hasTool(ENTRY_EMITTER_PATH))) return { status: 'unavailable', output: '' };
		const r = await ws.exec(entryCommand(dir, opts.check));
		const output = [r.stdout.trimEnd(), r.stderr.trimEnd()].filter(Boolean).join('\n').slice(-4_000);
		return { status: r.exitCode === 0 ? 'emitted' : 'failed', output };
	} catch (e) {
		return { status: 'failed', output: e instanceof Error ? e.message : String(e) };
	}
}

/** The bare tool call, so a ContainerWorkspace re-points it at the toolchain. */
export const entryCommand = (dir: string, check = false): string =>
	`node ${ENTRY_EMITTER_PATH} entry ${JSON.stringify(dir)}${check ? ' --check' : ''}`;

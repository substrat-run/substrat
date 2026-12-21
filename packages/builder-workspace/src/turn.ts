/**
 * The turn loop — builder-studio.md §3, §4.2, §4.6.
 *
 * This is where behaviour that must hold in BOTH run modes lives: above the
 * `Workspace` seam, so neither implementation can drift. Commit-per-turn is the
 * load-bearing example (§4.2).
 *
 * Two git modes, decided by where the vertical's repo boundary sits:
 *
 * - **Project mode** (the default, §4.6): the vertical directory contains its
 *   OWN `.git` — a separate repository, gitignored by any surrounding checkout.
 *   This is the local materialization of D-52's repo-per-vertical: the studio's
 *   commits can never touch anyone else's history because the repo boundary IS
 *   the project. `git add -A` inside it is safe by construction.
 *
 * - **Legacy scoped mode**: the vertical lives inside a larger repo (demos/*).
 *   Commits are then path-scoped, because the tree may hold unrelated work.
 *   Kept for running the gates over monorepo demos; new projects never use it.
 */
import {
	declaresPermissions,
	PERMISSION_EMITTER_PATH,
	runGates,
	runInstall,
	type GateResult,
	type GateRun,
	type GateSpec,
} from './gates.js';
import { emitProjectModel, type ModelEmitResult } from './model.js';
import { declareProjectClient, emitProjectClient } from './client.js';
import { type DeclareEntryOptions, declareProjectEntry, emitProjectEntry } from './entry.js';
import { emitProjectMigrations } from './migrations.js';
import { isDependencyPath } from './snapshot.js';
import type { Workspace } from './workspace.js';

const BOT_NAME = 'Substrat Builder Studio';
const BOT_EMAIL = 'builder@substrat.run';

/** A project's own ignores — build noise, never source. The list `npm create substrat` writes. */
export const PROJECT_GITIGNORE = ['node_modules/', 'dist/', '*.sqlite', '*.sqlite-*', '*.db', '.data/', '*.log', '.DS_Store', ''].join('\n');

/** Where git commands run and what they may stage. */
interface GitCtx {
	/** cwd for git, relative to the workspace root. */
	readonly cwd: string;
	/** pathspec for staging/status: '.' in project mode, the dir in scoped mode. */
	readonly scope: string;
	readonly mode: 'project' | 'scoped';
}

async function gitCtx(ws: Workspace, verticalDir: string): Promise<GitCtx> {
	if (await ws.exists(`${verticalDir}/.git`)) {
		return { cwd: verticalDir, scope: '.', mode: 'project' };
	}
	return { cwd: '.', scope: verticalDir, mode: 'scoped' };
}

export interface EnsureRepoResult {
	readonly mode: 'project' | 'scoped';
	/** Set when a fresh repo was initialised this call. */
	readonly initialized: boolean;
}

/**
 * Makes the vertical directory a self-contained git repository, initialising one
 * on first use. Refuses to nest a repo inside files the PARENT repo tracks —
 * a tracked directory (demos/todo) is monorepo territory and gets scoped
 * mode, never a nested repo that would shadow tracked files.
 */
export async function ensureVerticalRepo(
	ws: Workspace,
	verticalDir: string,
): Promise<EnsureRepoResult> {
	if (await ws.exists(`${verticalDir}/.git`)) return { mode: 'project', initialized: false };

	// Tracked by a surrounding repo? Then it is not ours to convert.
	const tracked = await ws.exec(`git ls-files -- ${JSON.stringify(verticalDir)}`);
	if (tracked.exitCode === 0 && tracked.stdout.trim() !== '') {
		return { mode: 'scoped', initialized: false };
	}

	await ws.mkdir(verticalDir, { recursive: true });
	const init = await ws.exec('git init -q', { cwd: verticalDir });
	if (init.exitCode !== 0) {
		throw new Error(`git init failed in ${verticalDir}: ${init.stderr || init.stdout}`);
	}
	await ws.writeFile(`${verticalDir}/.gitignore`, PROJECT_GITIGNORE);
	await ws.exec(
		`git -c user.name='${BOT_NAME}' -c user.email='${BOT_EMAIL}' add -A && ` +
			`git -c user.name='${BOT_NAME}' -c user.email='${BOT_EMAIL}' commit -q -m 'studio: project created'`,
		{ cwd: verticalDir },
	);
	return { mode: 'project', initialized: true };
}

/** Working-tree changes for the vertical, whichever mode its repo is in. */
export async function changedFiles(ws: Workspace, verticalDir?: string): Promise<string[]> {
	const ctx = verticalDir ? await gitCtx(ws, verticalDir) : { cwd: '.', scope: '.', mode: 'scoped' as const };
	const { stdout, exitCode } = await ws.exec(
		`git status --porcelain -- ${JSON.stringify(ctx.scope)}`,
		{ cwd: ctx.cwd },
	);
	if (exitCode !== 0) return [];
	return stdout
		.split('\n')
		.map((l) => l.slice(3).trim())
		.filter((f) => f && !isDependencyPath(f));
}

/**
 * Changes outside the vertical that the studio must leave alone. Only meaningful
 * in scoped mode — a project repo cannot contain foreign work by construction,
 * which is the whole point of §4.6's separate-repo model.
 */
export async function foreignChanges(ws: Workspace, verticalDir: string): Promise<string[]> {
	const ctx = await gitCtx(ws, verticalDir);
	if (ctx.mode === 'project') return [];
	const all = await changedFiles(ws);
	const mine = new Set(await changedFiles(ws, verticalDir));
	return all.filter((f) => !mine.has(f));
}

export interface CommitOptions {
	readonly message: string;
	readonly verticalDir: string;
	readonly authorName?: string;
	readonly authorEmail?: string;
}

/**
 * Commits the turn. In project mode this commits everything in the project repo;
 * in scoped mode only the vertical's path. Never amends, never force-pushes:
 * the repo is the durable tier (§2) and history is append-only.
 */
export async function commitTurn(ws: Workspace, opts: CommitOptions): Promise<string | null> {
	const ctx = await gitCtx(ws, opts.verticalDir);
	// A hosted project is a clone of a repository nobody initialised here, so it may have no
	// ignores at all. Its first turn after an install would otherwise commit node_modules,
	// and a push that size is refused by the remote: every turn after it fails to save.
	if (ctx.mode === 'project' && !(await ws.exists(`${opts.verticalDir}/.gitignore`))) {
		await ws.writeFile(`${opts.verticalDir}/.gitignore`, PROJECT_GITIGNORE);
	}
	const files = await changedFiles(ws, opts.verticalDir);
	if (files.length === 0) return null;

	const name = opts.authorName ?? BOT_NAME;
	const email = opts.authorEmail ?? BOT_EMAIL;

	// Dependencies are never staged, whatever the project's ignores say (a scoped GitHub
	// directory is not ours to write a .gitignore into).
	await ws.exec(`git add -- ${JSON.stringify(ctx.scope)} ':(exclude,glob)**/node_modules/**'`, { cwd: ctx.cwd });
	const message = opts.message.replace(/'/g, "'\\''");
	const commit = await ws.exec(
		`git -c user.name='${name}' -c user.email='${email}' commit -q -m '${message}'`,
		{ cwd: ctx.cwd },
	);
	if (commit.exitCode !== 0) {
		throw new Error(`commit failed (${commit.exitCode}): ${commit.stderr || commit.stdout}`);
	}

	const rev = await ws.exec('git rev-parse HEAD', { cwd: ctx.cwd });
	return rev.exitCode === 0 ? rev.stdout.trim() : null;
}

export interface TurnResult {
	readonly gates: GateRun;
	readonly commit: string | null;
	readonly changedFiles: readonly string[];
	/** What became of `model.json` this turn (#684) — `absent` before the model phase. */
	readonly model: ModelEmitResult;
}

export interface RunTurnOptions {
	readonly verticalDir: string;
	readonly message: string;
	readonly gates?: readonly GateSpec[];
	/**
	 * Commit even when gates are red. Defaults to true: a red turn is exactly the
	 * state you most want recoverable (§4.2 — an uncommitted red tree is lost on
	 * container sleep). The verdict goes in the commit trailer instead.
	 */
	readonly commitOnRed?: boolean;
	readonly onGateResult?: Parameters<typeof runGates>[3];
	/** What the host's environment decides for the entry it declares (`declareProjectEntry`). */
	readonly entry?: DeclareEntryOptions;
}

const PERMISSIONS_ARTIFACT = 'PERMISSIONS.md';

/** Render the project's PERMISSIONS.md when it may be stale; `changed` only when its bytes moved. */
async function renderPermissions(
	ws: Workspace,
	verticalDir: string,
	written: readonly string[],
): Promise<'changed' | 'unchanged' | 'not-rendered'> {
	if (!(await declaresPermissions(ws, verticalDir)) || !(await ws.hasTool(PERMISSION_EMITTER_PATH))) {
		return 'not-rendered';
	}
	const path = `${verticalDir}/${PERMISSIONS_ARTIFACT}`;
	const before = (await ws.exists(path)) ? await ws.readFile(path) : null;
	const inputsMoved = written.some(
		(f) => f === 'package.json' || f.endsWith('/package.json') || /(^|\/)(src\/|spec\/model\.ts$)/.test(f),
	);
	if (before !== null && !inputsMoved) return 'unchanged';
	const r = await ws.exec(`pnpm exec tsx ${PERMISSION_EMITTER_PATH} --root ${JSON.stringify(verticalDir)}`);
	if (r.exitCode !== 0) return 'not-rendered';
	const after = (await ws.exists(path)) ? await ws.readFile(path) : null;
	return after !== before ? 'changed' : 'unchanged';
}

/** Run the gates, then commit. Call after every generator turn. */
export async function runTurn(ws: Workspace, opts: RunTurnOptions): Promise<TurnResult> {
	const written = await changedFiles(ws, opts.verticalDir);

	// Host-owned install (gates.ts runInstall): run it when this turn touched a
	// package manifest, or when the vertical has one but its deps were never
	// installed (a fresh workspace member — the warm image predates it). Runs at
	// the WORKSPACE root so workspace:* deps link, or in the vertical when it has
	// its own workspace file. Skipped entirely otherwise, so interview and
	// chat-only turns never pay for it.
	const touchedManifest = written.some((f) => f === 'package.json' || f.endsWith('/package.json'));
	const missingDeps =
		(await ws.exists(`${opts.verticalDir}/package.json`)) &&
		!(await ws.exists(`${opts.verticalDir}/node_modules`));
	let install: GateResult | null = null;
	if (touchedManifest || missingDeps) {
		install = await runInstall(ws, opts.verticalDir);
		opts.onGateResult?.(install);
	}

	// Re-emit `model.json` (#684) — AFTER the install, because emitting it means
	// importing the project's `spec/model.ts`, which needs its `workspace:*` deps
	// linked; the scaffold turn that first writes both would otherwise never get an
	// artifact. No-op until the model phase has written that file, and deterministic
	// after it, so a turn that changed no entity leaves the artifact untouched.
	const model = await emitProjectModel(ws, opts.verticalDir);
	// The migrations follow the same model: appended to journal.json when an entity changed, and
	// re-rendered into src/migrations.generated.ts, so a build never writes the model's DDL. Only
	// from a model that emitted: the journal must never record one the model-emit gate refused.
	const migrations =
		model.status === 'emitted' ? await emitProjectMigrations(ws, opts.verticalDir) : { status: 'absent' as const, output: '' };
	// Re-render PERMISSIONS.md beside it, for the same reason: the permission
	// checkpoint is a person reading that file's diff in the turn's commit, and a
	// generated project had no way to produce it — the renderer lives in the
	// toolchain, out of the model's reach. The studio is the file's producer, as
	// it is model.json's, so overwriting it is the point; the gate's --check after
	// this proves only that the surface still RENDERS (exit 2: a module that will
	// not load, a reserved key), not that nobody edited the file. Rendered only
	// when what it reads may have moved (package.json or src/), or it is missing.
	const permissions = await renderPermissions(ws, opts.verticalDir, written);
	// The worker entry, generated (#3591): declared once the turn has left the model and the
	// provision module it names, then re-emitted from the declaration after every turn, so the
	// entry follows whatever the build changed there. The `entry` gate is the same call, `--check`.
	const declared = await declareProjectEntry(ws, opts.verticalDir, opts.entry);
	const entry = await emitProjectEntry(ws, opts.verticalDir);
	// The app's browser client, generated the same way (#4361 step 6): declared once the model and
	// app/ exist, re-emitted after every turn so the screens call what the model declares. The
	// `client` gate is the same call, `--check`.
	const clientDeclared = await declareProjectClient(ws, opts.verticalDir);
	const client = await emitProjectClient(ws, opts.verticalDir);
	// Re-read the tree: the emit may have written the artifact, and a turn whose
	// ONLY change is the artifact still has to commit it — an uncommitted one never
	// reaches the snapshot the Model tab reads, and dies with the container.
	const files =
		model.status === 'emitted' ||
		migrations.status === 'emitted' ||
		permissions === 'changed' ||
		declared ||
		entry.status === 'emitted' ||
		clientDeclared ||
		client.status === 'emitted'
			? await changedFiles(ws, opts.verticalDir)
			: written;

	// The shared runner owns the verdict, including on direct gate rechecks.
	// Reuse this turn's emission so it does not import the model a second time.
	const gateRun = await runGates(ws, opts.verticalDir, opts.gates, opts.onGateResult, model);
	const gates: GateRun = {
		results: [...(install ? [install] : []), ...gateRun.results],
		ok: gateRun.ok && (!install || install.status === 'passed'),
		durationMs: gateRun.durationMs + (install?.durationMs ?? 0),
	};

	const shouldCommit = files.length > 0 && (gates.ok || (opts.commitOnRed ?? true));
	const trailer = gates.ok ? 'gates: green' : 'gates: red';
	const commit = shouldCommit
		? await commitTurn(ws, {
				message: `${opts.message}\n\n${trailer}`,
				verticalDir: opts.verticalDir,
			})
		: null;

	return { gates, commit, changedFiles: files, model };
}

/** True when the workspace root itself is a git repo (scoped-mode precondition). */
export async function isGitRepo(ws: Workspace): Promise<boolean> {
	const { exitCode } = await ws.exec('git rev-parse --is-inside-work-tree');
	return exitCode === 0;
}

/**
 * A cheap project map for the generator's per-turn context: file list, recent
 * commits, last diffstat. Costs three git commands; saves the model from
 * re-discovering the project with list_files/read_file every turn (the
 * "it starts by indexing everything" cost). Volatile by nature — hosts place it
 * after the prompt-cache breakpoints, never inside the stable prefix.
 */
export async function workspaceBrief(ws: Workspace, verticalDir: string): Promise<string> {
	const ctx = (await ws.exists(`${verticalDir}/.git`))
		? { cwd: verticalDir, scope: '.' }
		: { cwd: '.', scope: verticalDir };
	const run = async (cmd: string): Promise<string> =>
		(await ws.exec(cmd, { cwd: ctx.cwd })).stdout.trim();
	const files = await run(`git ls-files -- ${JSON.stringify(ctx.scope)}`);
	const log = await run('git log --oneline -3');
	const diff = await run('git diff --stat HEAD~1..HEAD 2>/dev/null || true');
	return [
		`Files:\n${files || '(none yet — fresh project)'}`,
		`Recent commits:\n${log || '(none)'}`,
		...(diff ? [`Changed last turn:\n${diff}`] : []),
	].join('\n\n');
}

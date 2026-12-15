/**
 * The model's tools ARE the `Workspace` methods — builder-studio.md §5.3.
 *
 * This is the choice that makes "any LLM" work without weakening the §3 seam:
 * because every tool routes through `Workspace`, the generator behaves identically
 * over `LocalWorkspace` and `ContainerWorkspace`, and **no provider credential ever
 * enters the sandbox** — §10's "no real secrets in the image" holds by construction
 * rather than by care, since the model runs on our side and only its tool calls
 * cross the boundary.
 *
 * Tool descriptions are prescriptive about *when* to call, not just what the tool
 * does: that is worth real accuracy on current models and costs nothing here.
 */
import { tool } from 'ai';
import { z } from 'zod';
import type { Workspace } from '@substrat-run/builder-workspace';
import { applyEdit } from './edit.js';
import type { BuildEvent } from './events.js';

export interface WorkspaceToolOptions {
	readonly workspace: Workspace;
	/** Called for every observable side effect, so the UI sees work as it happens. */
	readonly emit: (e: BuildEvent) => void;
	/** Commands the model may not run — enforced here, not by prompting. */
	readonly denyCommand?: (cmd: string) => string | null;
	/**
	 * Paths the model may not write this turn — enforced here, not by prompting.
	 * The hosts use this to make the phase ladder mechanical: interview turns may
	 * write only spec/**, so "code before the approved concept" cannot happen.
	 */
	readonly denyWrite?: (path: string) => string | null;
	/**
	 * Offer edit_file (strict search/replace, edit.ts). Off by default — the
	 * host declares it per model (builder-harness.md H1, format-per-model).
	 */
	readonly editTool?: boolean;
	/** Offer check_model over this checker (GeneratorInput.checkModel). */
	readonly checkModel?: () => Promise<string>;
	/** Offer read_reference/list_reference over these read-only workspaces (GeneratorInput.references). */
	readonly references?: Readonly<Record<string, Workspace>>;
}

/**
 * A reference's package.json as a project outside this repo can install it: its `workspace:`
 * and `catalog:` versions resolve only here, so they become `latest`, which the project's
 * lockfile then pins. `private` and the name stay for the model to edit.
 */
export function standalonePackageJson(text: string): string {
	return text.replace(/"(workspace|catalog):[^"]*"/g, '"latest"');
}

/**
 * Commands refused regardless of prompt. Not a security boundary in mode A (§10 —
 * there is no isolation there), but it stops the most common ways an agent
 * destroys a session's own history or escapes the workspace by shelling out.
 */
const DEFAULT_DENY: Array<[RegExp, string]> = [
	[/\bgit\s+push\b/, 'pushing is the studio\'s job, not the model\'s'],
	[/\bgit\s+(reset|rebase|checkout)\s+.*--hard\b/, 'destroys the durable tier (§2)'],
	[/\bgit\s+commit\b/, 'commit-per-turn is owned by the turn loop (§3)'],
	[/\brm\s+-rf\s+\/(?!\w)/, 'refusing to remove the filesystem root'],
	[/\bcurl\b|\bwget\b/, 'no network from the tool surface; declare deps in package.json'],
	// Accident-guard, not a jail (mode A has no isolation, §10): the file tools
	// are path-confined to the project, so the shell should not casually be the
	// way around them. The container makes this real in hosted mode.
	[/\.\.\//, 'paths above the project are out of bounds — everything you need is in the project and the skills'],
	// Patching a dependency is never the answer to a type error, and in this
	// workspace it is not even local: a studio project is a pnpm workspace
	// MEMBER, so `pnpm patch-commit` writes `patchedDependencies` into the
	// monorepo's own pnpm-workspace.yaml and a patch file at its root. Observed
	// doing exactly that — rewriting the workspace file and patching zod's type
	// declarations — while chasing errors from a `tsc` invocation that had
	// bypassed the project's tsconfig.
	[
		/\bpnpm\s+patch(-commit)?\b|\byarn\s+patch\b/,
		'never patch a dependency — a type error in a library is a signal you are ' +
			'calling it wrongly or typechecking wrongly (use `tsc -p tsconfig.json`), ' +
			'and a patch here would rewrite the whole workspace',
	],
	// The same escape by the other door: these operate on the workspace ROOT
	// regardless of where they are run from.
	[
		/\bpnpm\s+(-w|--workspace-root)\b/,
		'workspace-root commands reach outside this project — work inside the project only',
	],
	// Editing an installed dependency in place: same intent as patching, and it
	// survives until the next install, which makes the resulting bug untraceable.
	[
		// No `[^|]` fences here: a sed script is full of pipes (`s|a|b|`), and a
		// pattern that stopped at the first one matched nothing at all.
		/\bsed\s+-i\b[\s\S]*node_modules|\b(rm|mv|cp)\b[^;&]*node_modules\//,
		'node_modules is installed output, not source — never edit or remove it by hand',
	],
];

/**
 * The default `run_command` guard, as a pure decision: the refusal reason, or
 * null when the command is allowed. Exported so the deny-list can be tested
 * without RUNNING anything — asserting "allowed" by executing `pnpm install`
 * in a scratch dir spends seconds on process spawns that prove nothing about
 * the guard, and turns a unit test into a timing bet it eventually loses.
 */
export function defaultDenyCommand(cmd: string): string | null {
	for (const [re, why] of DEFAULT_DENY) if (re.test(cmd)) return why;
	return null;
}

/** Cap what one read can cost: head + tail with an honest gap marker. */
function capRead(content: string): string {
	const CAP = 24_000;
	if (content.length <= CAP) return content;
	return (
		content.slice(0, CAP / 2) +
		`\n\n…[${content.length - CAP} chars omitted — re-read a narrower file or use run_command with grep]…\n\n` +
		content.slice(-CAP / 2)
	);
}

/** Interview discipline, enforced (see ask_user): the prompt already says 4. */
export const MAX_QUESTIONS_PER_TURN = 4;

/** Case/whitespace/punctuation-insensitive key for duplicate detection. */
function normalizeQuestion(s: string): string {
	return s
		.toLowerCase()
		.replace(/[^\p{L}\p{N}]+/gu, ' ')
		.trim();
}

/** Each tool reports back as it finishes, a throw included: `tool-call` says it began, this says how it went. */
function timed<T extends object>(emit: WorkspaceToolOptions['emit'], tools: T): T {
	type Run = (...args: unknown[]) => Promise<unknown>;
	for (const [name, t] of Object.entries(tools) as [string, { execute?: Run }][]) {
		const run = t.execute;
		if (!run) continue;
		t.execute = async (...args) => {
			const started = Date.now();
			let ok = false;
			try {
				const out = await run(...args);
				ok = !(typeof out === 'string' && /^(ERROR|REFUSED|FAILED|CANNOT CHECK)\b/.test(out));
				return out;
			} finally {
				emit({ type: 'tool-result', tool: name, ms: Date.now() - started, ok });
			}
		};
	}
	return tools;
}

export function workspaceTools(opts: WorkspaceToolOptions) {
	const { workspace: ws, emit } = opts;
	const deny = opts.denyCommand ?? defaultDenyCommand;
	// Per-generator-pass question ledger (workspaceTools is built once per run).
	// Survives mid-turn provider retries — already-executed calls are not re-run
	// on resume — and resets on the next pass, which is a NEW conversation turn.
	const askedQuestions = new Set<string>();
	const askedHeaders = new Set<string>();

	/**
	 * Strict search/replace over one file (edit.ts — aider's pipeline: exact,
	 * uniform-indent-shift, `...` elision; NO fuzzy apply). Failures return a
	 * structured reflection the model corrects from; the gates would not catch
	 * a fuzzily-misplaced edit until turn end, so guessing is never worth it.
	 */
	const editFile = tool({
		description:
			'Replace an exact section of an EXISTING file. Preferred over write_file for any small change to a file — never re-emit a whole file to change a few lines. oldString must match the current file contents exactly (every space, tab, indent, blank line); it must match exactly once unless replaceAll is true. A line containing only "..." in BOTH oldString and newString stands for an unchanged middle section. Read the file first if you have not seen its current contents this session.',
		inputSchema: z.object({
			path: z.string().describe('Path relative to the workspace root'),
			oldString: z.string().describe('The exact current text to replace'),
			newString: z.string().describe('The replacement text'),
			replaceAll: z
				.boolean()
				.optional()
				.describe('Replace every occurrence instead of requiring a unique match'),
		}),
		execute: async ({ path, oldString, newString, replaceAll }) => {
			const refusal = opts.denyWrite?.(path);
			if (refusal) return `REFUSED: ${refusal}`;
			let content: string;
			try {
				content = await ws.readFile(path);
			} catch {
				return `ERROR: ${path} does not exist — edit_file changes existing files; use write_file to create one.`;
			}
			const outcome = applyEdit(path, content, oldString, newString, {
				...(replaceAll !== undefined ? { replaceAll } : {}),
			});
			if (!outcome.ok) return `FAILED: ${outcome.reflection}`;
			try {
				await ws.writeFile(path, outcome.content);
			} catch (err) {
				return `ERROR: ${err instanceof Error ? err.message : String(err)}`;
			}
			emit({ type: 'file-written', path, bytes: outcome.content.length });
			return `edited ${path}: ${outcome.replaced} replacement${outcome.replaced === 1 ? '' : 's'} (${outcome.strategy}); file is now ${outcome.content.length} bytes`;
		},
	});

	const checkModelTool = (check: () => Promise<string>) =>
		tool({
			description:
				'Check spec/model.ts exactly as the model gate will at the end of your turn: the same compile, the same loader and the same table emitter, every problem at once with its remedy. Call it after writing or editing spec/model.ts and fix EVERYTHING it reports, then call it again — end the turn only once it answers "ok". A repair turn costs far more than a check. "CANNOT CHECK" or "ERROR" means the checker itself did not run: stop calling it, say so, and end the turn.',
			inputSchema: z.object({}),
			execute: async () => {
				emit({ type: 'tool-call', tool: 'check_model', summary: 'spec/model.ts' });
				try {
					return await check();
				} catch (err) {
					return `ERROR: the checker did not run — ${err instanceof Error ? err.message : String(err)}`;
				}
			},
		});

	const referenceTools = (refs: Readonly<Record<string, Workspace>>) => {
		const names = Object.keys(refs) as [string, ...string[]];
		const which = z.enum(names).describe(`Which reference: ${names.join(' or ')}`);
		const open = (name: string): Workspace => refs[name]!;
		return {
			read_reference: tool({
				description:
					`Read a file from a REFERENCE app (${names.join(', ')}) — complete, working Substrat projects compiled against the platform on every change, so their code is correct for the platform version you build on. The skills say which reference shows what. Read the matching file BEFORE writing one you have not written this session, and copy its shape with your domain's names. Never grep node_modules type declarations for an API a reference already shows in use. Read-only.`,
				inputSchema: z.object({
					reference: which,
					path: z.string().describe('Path inside that reference, e.g. src/seed.ts'),
				}),
				execute: async ({ reference, path }) => {
					emit({ type: 'tool-call', tool: 'read_reference', summary: `${reference}:${path}` });
					try {
						return capRead(await open(reference).readFile(path));
					} catch (err) {
						return `ERROR: ${err instanceof Error ? err.message : String(err)}`;
					}
				},
			}),
			copy_reference: tool({
				description:
					'Copy a file or a whole directory from a REFERENCE into the project in one call, instead of reading it and writing it back. Use it for anything you would keep mostly as it is, then edit the copies. node_modules and dist are left out, and workspace:/catalog: versions in a package.json become "latest".',
				inputSchema: z.object({
					reference: which,
					from: z.string().describe('File or directory inside that reference; "." is all of it'),
					to: z.string().describe('Where it lands, relative to the workspace root, e.g. app'),
				}),
				execute: async ({ reference, from, to }) => {
					emit({ type: 'tool-call', tool: 'copy_reference', summary: `${reference}:${from} → ${to}` });
					try {
						const source = open(reference);
						const copied: string[] = [];
						const refused: string[] = [];
						const copy = async (src: string, dest: string): Promise<void> => {
							const refusal = opts.denyWrite?.(dest);
							if (refusal) {
								refused.push(`${dest}: ${refusal}`);
								return;
							}
							const read = await source.readFile(src);
							const content = src.endsWith('package.json') ? standalonePackageJson(read) : read;
							await ws.writeFile(dest, content);
							emit({ type: 'file-written', path: dest, bytes: content.length });
							copied.push(dest);
						};
						const walk = async (dir: string, dest: string): Promise<void> => {
							for (const entry of await source.listFiles(dir)) {
								const name = entry.replace(/\/$/, '');
								if (name === 'node_modules' || name === 'dist') continue;
								const src = dir === '.' ? name : `${dir}/${name}`;
								if (entry.endsWith('/')) await walk(src, `${dest}/${name}`);
								else await copy(src, `${dest}/${name}`);
							}
						};
						const isDirectory = await source.listFiles(from).then(() => true, () => false);
						if (isDirectory) await walk(from.replace(/\/$/, ''), to.replace(/\/$/, ''));
						else await copy(from, to);
						return [`copied ${copied.length} file(s):`, ...copied, ...refused.map((r) => `REFUSED ${r}`)].join('\n');
					} catch (err) {
						return `ERROR: ${err instanceof Error ? err.message : String(err)}`;
					}
				},
			}),
			list_reference: tool({
				description: 'List a directory of a REFERENCE app (see read_reference). Start with "." and "src".',
				inputSchema: z.object({
					reference: which,
					path: z.string().describe('Directory inside that reference'),
				}),
				execute: async ({ reference, path }) => {
					emit({ type: 'tool-call', tool: 'list_reference', summary: `${reference}:${path}` });
					try {
						const entries = await open(reference).listFiles(path);
						return entries.length ? entries.join('\n') : '(empty)';
					} catch (err) {
						return `ERROR: ${err instanceof Error ? err.message : String(err)}`;
					}
				},
			}),
		};
	};

	return timed(emit, {
		...(opts.editTool ? { edit_file: editFile } : {}),
		...(opts.references && Object.keys(opts.references).length ? referenceTools(opts.references) : {}),
		...(opts.checkModel ? { check_model: checkModelTool(opts.checkModel) } : {}),
		read_file: tool({
			description:
				'Read a UTF-8 file from the workspace. Call this before editing any file you have not already read this session — never guess a file\'s current contents.',
			inputSchema: z.object({
				path: z.string().describe('Path relative to the workspace root, e.g. demos/foo/src/module.ts'),
			}),
			execute: async ({ path }) => {
				emit({ type: 'tool-call', tool: 'read_file', summary: path });
				try {
					return capRead(await ws.readFile(path));
				} catch (err) {
					return `ERROR: ${err instanceof Error ? err.message : String(err)}`;
				}
			},
		}),

		write_file: tool({
			description:
				'Create or overwrite a file with the full content given. Parent directories are created automatically. Use this for new files and for whole-file rewrites; for a small change to a large file, read it first and write it back complete.',
			inputSchema: z.object({
				path: z.string().describe('Path relative to the workspace root'),
				content: z.string().describe('The complete file content'),
			}),
			execute: async ({ path, content }) => {
				const refusal = opts.denyWrite?.(path);
				if (refusal) return `REFUSED: ${refusal}`;
				try {
					await ws.writeFile(path, content);
					emit({ type: 'file-written', path, bytes: content.length });
					return `wrote ${path} (${content.length} bytes)`;
				} catch (err) {
					return `ERROR: ${err instanceof Error ? err.message : String(err)}`;
				}
			},
		}),

		list_files: tool({
			description:
				'List the entries of a directory. Directories are suffixed with "/". Call this to orient before assuming a layout.',
			inputSchema: z.object({ path: z.string().describe('Directory relative to the workspace root') }),
			execute: async ({ path }) => {
				emit({ type: 'tool-call', tool: 'list_files', summary: path });
				try {
					const entries = await ws.listFiles(path);
					return entries.length ? entries.join('\n') : '(empty)';
				} catch (err) {
					return `ERROR: ${err instanceof Error ? err.message : String(err)}`;
				}
			},
		}),

		propose_plan: tool({
			description:
				'Declare the build plan BEFORE writing any file, on substantial build turns only (initial scaffold, a new feature — never a trivial edit). List every file you intend to create or edit, packages you will add, and 3-4 assumptions the plan commits to, each phrased as assumption + one-shot alternative and ordered by reversal cost (surface shape and permission model first; styling never). The concept interview handles domain questions — assumptions cover BUILD defaults only: UI-or-API-only, app skin (React+Vite served by the API is the platform default), portal surface, seed world, which published modules to compose.',
			inputSchema: z.object({
				summary: z.string().describe('One sentence: what this turn builds'),
				files: z
					.array(z.object({ path: z.string(), action: z.enum(['create', 'edit']) }))
					.describe('Every file this turn will touch, in rough order'),
				dependencies: z.array(z.string()).describe('Packages to add; empty if none'),
				assumptions: z
					.array(
						z.object({
							id: z.string().describe('short-kebab id, e.g. "app-skin"'),
							category: z
								.enum(['surface', 'roles', 'seed', 'engines', 'stack', 'other'])
								.describe('"engines" is the category for which published modules to compose'),
							assumption: z.string().describe('What you assumed, stated as a commitment'),
							alternative: z.string().describe('The one-shot reversal the builder can queue'),
							reversalCost: z.enum(['high', 'medium', 'low']),
						}),
					)
					.max(4)
					.describe('3-4, ordered most-expensive-to-reverse first; [] on trivial turns'),
			}),
			execute: async ({ summary, files, dependencies, assumptions }) => {
				emit({ type: 'plan', summary, files, dependencies, assumptions });
				return 'Plan shown to the builder. Execute it now — do not wait for approval; queued alternatives arrive as a later message.';
			},
		}),

		set_project_name: tool({
			description:
				'Propose a short product name for this project. Call ONCE, at the moment the builder agrees to the concept — never before, never on later turns. 1-3 words, the product\'s name as a user would say it (e.g. "Fältservice", "Invoice Radar"), not a description. The studio may ignore it if the builder already named the project themselves.',
			inputSchema: z.object({
				name: z.string().min(2).max(48).describe('The proposed product name'),
			}),
			execute: async ({ name }) => {
				emit({ type: 'project-named', name });
				return 'Name proposed to the studio.';
			},
		}),

		ask_user: tool({
			description:
				'Ask the builder ONE question and offer 2–5 concrete options to choose from. This is the ONLY way to ask — numbered options written into prose text render as an unclickable wall. One question per call; if 2–4 answers are genuinely coupled, make one call per question in the same turn and the UI shows them as tabs, answered together. The UI always adds a free-text "Other" answer, so never include an "Other"/"Custom" option yourself. When done asking, END YOUR TURN and wait — all answers arrive as the next user message.',
			inputSchema: z.object({
				question: z.string().describe('One question, plainly phrased'),
				options: z
					.array(z.string())
					.min(2)
					.max(5)
					.describe('Concrete answers the builder can pick; the UI adds free-text automatically'),
				header: z
					.string()
					.max(24)
					.optional()
					.describe('Short tab label (1–3 words, e.g. "Sharing", "Task detail") shown when several questions share a turn'),
			}),
			execute: async ({ question, options, header }) => {
				// Mechanical guards, because the prompt-level ones are ignored under
				// pressure (observed: a fast interview model asking 11 questions in
				// one turn, three of them duplicates). Refusals — not truncation — so
				// the model learns WHY inside the same turn.
				const key = normalizeQuestion(question);
				const tab = header ? normalizeQuestion(header) : null;
				if (askedQuestions.has(key) || (tab !== null && askedHeaders.has(tab))) {
					return 'REFUSED: you already asked this question this turn. Do not re-ask — end your turn now; every answer arrives together in the next user message.';
				}
				if (askedQuestions.size >= MAX_QUESTIONS_PER_TURN) {
					return `REFUSED: question limit reached (${MAX_QUESTIONS_PER_TURN} per turn). End your turn now and wait for the answers; ask any remaining questions next turn.`;
				}
				askedQuestions.add(key);
				if (tab !== null) askedHeaders.add(tab);
				emit({ type: 'question', question, options, ...(header ? { header } : {}) });
				return 'Question shown to the builder. Call ask_user again ONLY for a tightly-coupled follow-up (max 4 per turn); otherwise end your turn now — answers arrive together as the next message.';
			},
		}),

		run_command: tool({
			description:
				'Run a shell command in the workspace root and return its exit code, stdout and stderr. Use it for typechecking, tests and lint tools. Do not use it to commit, push, or fetch from the network.',
			inputSchema: z.object({
				cmd: z.string().describe('The command line, e.g. "pnpm -r typecheck"'),
				cwd: z.string().optional().describe('Optional subdirectory, relative to the workspace root'),
			}),
			execute: async ({ cmd, cwd }) => {
				const refusal = deny(cmd);
				if (refusal) return `REFUSED: ${refusal}`;
				const r = await ws.exec(cmd, cwd ? { cwd } : undefined);
				emit({ type: 'command', cmd, exitCode: r.exitCode });
				const body = [r.stdout.trimEnd(), r.stderr.trimEnd()].filter(Boolean).join('\n');
				// Success output is confirmation, not information — a passing vitest
				// run's chatter would be re-billed on every later step of the turn.
				// Failures keep a real tail; both caps are tail-biased because build
				// tools put the verdict last.
				const cap = r.exitCode === 0 ? 1_500 : 8_000;
				const kept = body.slice(-cap);
				return `exit ${r.exitCode}\n${body.length > cap ? `…[${body.length - cap} chars omitted]…\n` : ''}${kept}`;
			},
		}),
	});
}

export type WorkspaceTools = ReturnType<typeof workspaceTools>;

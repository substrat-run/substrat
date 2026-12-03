/**
 * A project's own checks, run by the platform build (#2956).
 *
 * The generated workflow's `Gate the push` step runs whichever of `typecheck`, `test` and
 * `lint:boundaries` the package declares, but only on a GitHub runner, so an Artifacts project or a
 * `substrat push` from a laptop released without them. The build container holds the source,
 * installed (D-66), so the same scripts can run there: after the install and the workspace build,
 * as the same unprivileged user, in the same container.
 *
 * This first slice is opt-in, by the project, in its own package.json:
 *
 * - `"substrat": { "checks": "run" }` runs the declared scripts after the build runner has written
 *   the release and before it is collected. The first that fails, or runs past its limit, stops the
 *   release with a sentence naming it, and the build's record keeps its output. The version records
 *   `origin.checks: { status: 'passed', ran }`, or `{ status: 'none' }` when the package declares
 *   none of the three.
 * - `"substrat": { "checks": { "skip": "<why>" } }` runs nothing and records the skip and its reason
 *   on the version. A project whose tests need a secret or a service keeps its own workflow: the
 *   container holds no credentials, by design.
 * - Absent, nothing runs and the version records nothing: the default is what it was.
 *
 * Deliberately not decided here, and why it is opt-in: a failed check is the tenant's work, and the
 * build meter (#2946) counts successful builds only, so a failing test run costs the tenant nothing;
 * a passing one is in the build's minutes like the rest of the build. The default for a project that
 * says nothing waits on that rule.
 *
 * Each check runs as one sandbox command under coreutils `timeout`, set below the sandbox's own
 * per-command cap (`BUILD_COMMAND_TIMEOUT_MS`) and inside what is left of the build's lifetime, so a
 * check that runs too long is answered with its name and its limit rather than as a lost command.
 */
import { PROJECT_CHECK_SCRIPTS, projectChecksDeclaration, type VersionOrigin } from '@substrat-run/contracts';
import { BUILD_COMMAND_TIMEOUT_MS, BuildLifetimeExpired } from './build-queue.js';
import { SourceBuildError } from './problem.js';
import { RELEASE_DIR } from './release-files.js';
import { shellQuote } from './repositories.js';

export type ProjectChecksVerdict = NonNullable<VersionOrigin['checks']>;

/** What a project asked of the build, read from its package.json before any of its code runs. */
export type ProjectChecksPlan =
	| { kind: 'off' }
	| { kind: 'skip'; reason: string }
	| { kind: 'run'; scripts: string[] };

/**
 * Room left between a check's own limit and the end of the sandbox command that runs it: the
 * `timeout` grace before KILL, and the answer's way back. A check's limit is the per-command cap
 * less this, or what is left of the build less this, whichever is shorter.
 */
export const CHECK_MARGIN_MS = 60_000;
/** Seconds `timeout` waits after TERM before it sends KILL. */
export const CHECK_KILL_GRACE_S = 10;
/** The longest one check may run: under the sandbox's per-command cap by `CHECK_MARGIN_MS`. */
export const PROJECT_CHECK_LIMIT_MS = BUILD_COMMAND_TIMEOUT_MS - CHECK_MARGIN_MS;

const SKIP_HINT = 'declare `"substrat": { "checks": { "skip": "<why>" } }` in the package.json and run it in the project\'s own workflow';

/** A check that stopped the release. Not a command failure, so the record's output tail follows the sentence. */
export class ProjectCheckFailed extends SourceBuildError {}

/**
 * The plan a package.json declares. `text` is the file, or null when there is none (the build fails
 * on that later, in its own words). A declaration the build does not understand is refused, never
 * read as off: a project that asked for its checks must not release without them by a typo.
 */
export function projectChecksPlan(text: string | null): ProjectChecksPlan {
	if (text === null) return { kind: 'off' };
	let pkg: { substrat?: { checks?: unknown }; scripts?: Record<string, unknown> };
	try {
		pkg = JSON.parse(text) as typeof pkg;
	} catch {
		return { kind: 'off' };
	}
	const declared = pkg?.substrat?.checks;
	if (declared === undefined) return { kind: 'off' };
	const parsed = projectChecksDeclaration.safeParse(declared);
	if (!parsed.success) {
		throw new ProjectCheckFailed('the package.json\'s `substrat.checks` is not understood: write `"run"` to have the platform build run the project\'s checks, or `{ "skip": "<why>" }` to record that it does not (#2956)');
	}
	if (parsed.data !== 'run') return { kind: 'skip', reason: parsed.data.skip };
	const scripts = pkg.scripts ?? {};
	return { kind: 'run', scripts: PROJECT_CHECK_SCRIPTS.filter((s) => typeof scripts[s] === 'string' && (scripts[s] as string).trim() !== '') };
}

/** The limit the next check gets: `PROJECT_CHECK_LIMIT_MS`, or what is left of the build less the margin. */
export function checkLimitMs(deadline: number, now: number): number {
	const limit = Math.min(PROJECT_CHECK_LIMIT_MS, deadline - now - CHECK_MARGIN_MS);
	if (limit < 1000) throw new BuildLifetimeExpired();
	return limit;
}

/** The sandbox command one check runs as: the build user, the package's directory, under `timeout`. */
export function checkCommand(dir: string, script: string, limitMs: number): string {
	const inner = `cd ${shellQuote(dir)} && timeout -k ${CHECK_KILL_GRACE_S}s ${Math.floor(limitMs / 1000)}s pnpm run ${shellQuote(script)}`;
	return `su -s /bin/sh substrat-build -c ${shellQuote(inner)}`;
}

/**
 * The script a recorded `checkCommand` ran, or null for any other command: how a build's record,
 * which keeps commands and exit codes, is read back as the checks that ran (check-runs.ts).
 */
export function checkScriptOf(command: string): string | null {
	for (const script of PROJECT_CHECK_SCRIPTS) {
		if (command.includes(`pnpm run ${shellQuote(script)}`.replace(/'/g, `'"'"'`))) return script;
	}
	return null;
}

/**
 * Run as root before the checks: the release the runner wrote, and the directory that holds it,
 * are no longer the build user's, so a check cannot change what is collected. Hygiene rather than
 * a boundary: the project's code already ran inside the runner before the release was written.
 */
export const SEAL_RELEASE = `chown root:root /build && chmod 755 /build && chown -R root:root ${RELEASE_DIR} && chmod -R go-w ${RELEASE_DIR}`;

/** `timeout`'s exit when it stopped the command, and the KILL's when TERM was not enough. */
const STOPPED_EXITS = new Set([124, 137]);

const seconds = (ms: number): string => `${Math.floor(ms / 1000)}-second`;

/**
 * Runs the plan and answers the verdict the version records, or undefined for a project that asked
 * for nothing. Stops at the first check that fails or runs past its limit, with a sentence naming
 * it; the checks after it do not run. `exec` runs one sandbox command and answers its exit code.
 */
export async function runProjectChecks(
	plan: ProjectChecksPlan,
	opts: { dir: string; deadline: number; exec: (command: string) => Promise<{ exitCode: number }>; now?: () => number },
): Promise<ProjectChecksVerdict | undefined> {
	if (plan.kind === 'off') return undefined;
	if (plan.kind === 'skip') return { status: 'skipped', reason: plan.reason };
	if (plan.scripts.length === 0) return { status: 'none' };
	const now = opts.now ?? Date.now;
	for (const script of plan.scripts) {
		const limit = checkLimitMs(opts.deadline, now());
		const started = now();
		const { exitCode } = await opts.exec(checkCommand(opts.dir, script, limit));
		if (exitCode === 0) continue;
		if (STOPPED_EXITS.has(exitCode) && now() - started >= limit) {
			throw new ProjectCheckFailed(`the project's \`${script}\` script ran past its ${seconds(limit)} limit in the platform build, so the release was stopped (#2956): make it faster, or ${SKIP_HINT}`);
		}
		throw new ProjectCheckFailed(`the project's \`${script}\` script failed in the platform build (exit ${exitCode}), so the release was stopped (#2956). A check that needs a secret or a service cannot pass here: ${SKIP_HINT}`);
	}
	return { status: 'passed', ran: [...plan.scripts] };
}
